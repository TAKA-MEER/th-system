"""test_teach_lease_node.py — 教示（手動）は手を離したら一時停止、倒したら続き（D162）。

本物の state_manager＋route_recorder＋replay_runner を launch_testing で起動し、
試験が車輪の代役になって動く（SM-3.1.2-012・-013・-015・-165）。

代役の機体: 倒している間は /ui/jog_lease を 10 Hz で送り、指令の速さで走る。離すと
指令のタイムアウト分（COAST_S）はそのまま走り、そこから DECEL でゆっくり減速する
（リースの満了より後まで動く）。姿勢と実測の速さを /odom に出す。

  1. 経路を選ぶと PAUSE。用意の間のスティックは拒否（teach_preparing・record_preparing）。
     倒す前の「保存」「保存して終了」は拒否（teach_not_started）
  2. 倒す・離すを 5 回（止まりきる前の倒し直し・リースの一瞬の途切れを含む）。経路は
     1 本で、実際の動きと合う（飛び・重複・逆戻りが無い。端は止まった所）。
     PAUSE の間は経過時間が進まない
  3. 倒したまま「保存」: 止まってから書き出す（止まるまでの分も入る）。二重に押しても 1 回
  4. 保存した経路を replay_runner が読んで走り切る

route_recorder は use_map_frame=True にして /map_session/open を用意しない。教示の
入口の地図の作り直しが「接続できない」で 2 秒かかる分が、記録の用意の時間になる
（記録は odom の座標系になる）。

用意の途中の取りやめと取り違えも見る: 用意の途中で破棄した start_record は記録を
開かない。前の教示の通番の evt.record_ready では用意中が解けない。非常停止中に
届いた正しい通番の返事は受ける。

rclpy 要＝ホスト除外（CLAUDE.md の ROS 試験一覧に載せる）。
"""
import json
import math
import os
import tempfile
import time
import unittest

import pytest
import rclpy

import launch
import launch_ros.actions
import launch_testing
import launch_testing.actions

from geometry_msgs.msg import Quaternion, Twist
from nav_msgs.msg import Odometry
from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
                       QoSReliabilityPolicy)
from std_msgs.msg import Bool, String

from th_system_msgs.msg import (RouteList, RouteStatus, StateEffect, StateEvent,
                                SystemState)
from th_system_msgs.srv import UiTrigger

_ROUTES_DIR = tempfile.mkdtemp(prefix='teach_lease_routes_')
_ROUTE_ID = 'teach_lease_route'

JOG_LEASE_MS = 400
COAST_S = 0.5        # 離してから減速が始まるまで（指令のタイムアウト分）
SPEED = 0.3
DECEL = 0.2          # m/s^2（1.5 秒かけて止まる）


@pytest.mark.launch_test
def generate_test_description():
    state_manager = launch_ros.actions.Node(
        package='th_state', executable='state_manager.py', name='state_manager',
        parameters=[{'jog_lease_ms': JOG_LEASE_MS, 'link_wait_timeout_ms': 120_000,
                     'ui_active_window_s': 5, 'screen_stale_ms': 120_000,
                     'teach_save_timeout_ms': 60_000}],
        output='screen')
    route_recorder = launch_ros.actions.Node(
        package='th_planning', executable='route_recorder.py',
        name='route_recorder',
        parameters=[{'routes_dir': _ROUTES_DIR, 'autosave_period_ms': 0,
                     'status_period_ms': 100, 'use_map_frame': True}],
        output='screen')
    replay_runner = launch_ros.actions.Node(
        package='th_planning', executable='replay_runner.py',
        name='replay_runner',
        parameters=[{'routes_dir': _ROUTES_DIR, 'status_period_ms': 100}],
        output='screen')
    return launch.LaunchDescription([
        state_manager, route_recorder, replay_runner,
        launch_testing.actions.ReadyToTest(),
    ]), {}


_LATCHED = QoSProfile(depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
                      durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
                      history=QoSHistoryPolicy.KEEP_LAST)


def _seg_dist(p, a, b):
    ax, ay = a
    dx, dy = b[0] - ax, b[1] - ay
    n = dx * dx + dy * dy
    t = 0.0 if n == 0 else max(0.0, min(1.0, ((p[0] - ax) * dx + (p[1] - ay) * dy) / n))
    return math.hypot(p[0] - ax - t * dx, p[1] - ay - t * dy)


class TestTeachLeaseNode(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        rclpy.init()

    @classmethod
    def tearDownClass(cls):
        rclpy.shutdown()

    def setUp(self):
        self.node = rclpy.create_node('test_teach_lease_client')
        self._pose = [0.0, 0.0, 0.0]
        self._v = 0.0
        self._w = 0.0
        self._held = False
        self._released_at = None
        self._frozen = False        # True の間は指令で動かない（試験が姿勢を置く）
        self._replay_cmd = None     # 再生の指令で動かす間は (v, w)
        self._trace = [(0.0, 0.0)]  # 実際に通った所
        self._last_tick = None
        self._states = []
        self._statuses = []
        self._catalogs = []
        self.node.create_subscription(SystemState, '/system/state',
                                      self._states.append, _LATCHED)
        self.node.create_subscription(RouteStatus, '/route/status',
                                      self._statuses.append, 10)
        self.node.create_subscription(RouteList, '/route/catalog',
                                      self._catalogs.append, _LATCHED)
        self.node.create_subscription(Twist, '/cmd_vel_behavior', self._on_cmd, 10)
        self.pub_event = self.node.create_publisher(StateEvent, '/system/event', 10)
        self._events = []
        self._effects = []
        self.node.create_subscription(StateEvent, '/system/event', self._events.append, 50)
        self.node.create_subscription(StateEffect, '/system/effect', self._effects.append, 50)
        self.pub_estop = self.node.create_publisher(Bool, '/safety/estop_ui', 10)
        self.pub_odom = self.node.create_publisher(Odometry, '/odom', 10)
        self.pub_jog = self.node.create_publisher(String, '/ui/jog_lease', 10)
        self.node.create_timer(0.05, self._tick)
        self.node.create_timer(0.1, self._send_lease)
        self.cli_trigger = self.node.create_client(UiTrigger, '/system/trigger')
        assert self.cli_trigger.wait_for_service(timeout_sec=15.0), \
            'state_manager が起動していない'

    def tearDown(self):
        self.node.destroy_node()

    # ── 代役の機体 ────────────────────────────────────────
    def _tick(self):
        now = time.monotonic()
        dt = 0.0 if self._last_tick is None else min(now - self._last_tick, 0.1)
        self._last_tick = now
        if self._frozen:
            self._v = self._w = 0.0
        elif self._replay_cmd is not None:
            self._v, self._w = self._replay_cmd
        elif self._held:
            self._v = SPEED
        elif self._released_at is not None and now - self._released_at >= COAST_S:
            self._v = max(0.0, self._v - DECEL * dt)
            self._w = 0.0 if self._v == 0.0 else self._w
        x, y, yaw = self._pose
        x += self._v * math.cos(yaw) * dt
        y += self._v * math.sin(yaw) * dt
        yaw = math.atan2(math.sin(yaw + self._w * dt), math.cos(yaw + self._w * dt))
        self._pose = [x, y, yaw]
        self._trace.append((x, y))
        msg = Odometry()
        msg.header.frame_id = 'odom'
        msg.child_frame_id = 'base_link'
        msg.pose.pose.position.x = x
        msg.pose.pose.position.y = y
        msg.pose.pose.orientation = Quaternion(
            x=0.0, y=0.0, z=math.sin(yaw / 2.0), w=math.cos(yaw / 2.0))
        msg.twist.twist.linear.x = self._v
        msg.twist.twist.angular.z = self._w
        self.pub_odom.publish(msg)

    def _send_lease(self):
        if self._held:
            self.pub_jog.publish(String(data='test'))

    def _hold(self, w=0.0):
        self._held = True
        self._released_at = None
        self._w = w

    def _release(self):
        self._held = False
        self._released_at = time.monotonic()

    def _on_cmd(self, msg):
        if self._replay_cmd is not None:
            self._replay_cmd = (msg.linear.x, msg.angular.z)

    # ── ヘルパー ──────────────────────────────────────────
    def _spin(self, duration=0.2):
        deadline = time.time() + duration
        while time.time() < deadline:
            rclpy.spin_once(self.node, timeout_sec=0.01)

    def _trigger(self, trigger, arg=None):
        req = UiTrigger.Request()
        req.trigger = trigger
        req.arg_json = json.dumps(arg) if arg else ''
        req.requester = 'test'
        fut = self.cli_trigger.call_async(req)
        rclpy.spin_until_future_complete(self.node, fut, timeout_sec=5.0)
        return fut.result()

    def _cur(self):
        s = self._states[-1] if self._states else None
        return (s.mode, s.state) if s else (None, None)

    def _wait_state(self, mode, state, timeout=10.0):
        deadline = time.time() + timeout
        while time.time() < deadline:
            self._spin(0.05)
            if self._cur() == (mode, state):
                return True
        return False

    def _wait_until(self, pred, timeout, what):
        deadline = time.time() + timeout
        while time.time() < deadline:
            self._spin(0.05)
            if pred():
                return
        raise AssertionError(f'{what} にならない（state={self._cur()} pose={self._pose}）')

    def _status(self):
        self._spin(0.3)
        assert self._statuses, '/route/status が来ない'
        return self._statuses[-1]

    def _route(self):
        with open(os.path.join(_ROUTES_DIR, _ROUTE_ID + '.json'),
                  encoding='utf-8') as f:
            return json.load(f)

    def _rest(self):
        """離して、止まりきるまで待つ。"""
        self._release()
        self._wait_until(lambda: self._v == 0.0, 6.0, '停止')
        self._spin(0.8)

    # ── 用意の通番 ──
    def _prep_seqs(self):
        """start_record に添えられた通番（出た順）。"""
        return [json.loads(e.args_json)['prep_seq'] for e in self._effects
                if e.name == 'start_record']

    def _ready_seqs(self):
        """/system/event に出た evt.record_ready の通番。"""
        return [json.loads(e.arg_json)['prep_seq'] for e in self._events
                if e.event == 'evt.record_ready']

    def _publish_ready(self, seq):
        ev = StateEvent()
        ev.event = 'evt.record_ready'
        ev.source_node = 'test'
        ev.arg_json = json.dumps({'prep_seq': seq})
        self.pub_event.publish(ev)

    def _discard_while_preparing(self):
        """用意の途中で破棄する。待っていた start_record は記録を開かない。"""
        assert self._trigger('ui.enter_mode', {'mode': 'TEACH_MANUAL'}).accepted
        assert self._wait_state('TEACH_MANUAL', 'ROUTE_SEL')
        assert self._trigger('ui.route_select',
                             {'new': True, 'id': _ROUTE_ID + '_discarded'}).accepted
        assert self._wait_state('TEACH_MANUAL', 'PAUSE')
        assert self._trigger('ui.finish').accepted
        assert self._wait_state('TEACH_MANUAL', 'FINISH')
        self.assertTrue(self._states[-1].record_preparing, '試験の前提: まだ用意中')
        assert self._trigger('ui.discard').accepted
        assert self._wait_state('IDLE', 'NONE')
        self._spin(4.0)   # 地図の作り直し（2 秒）が終わるまで
        self.assertEqual(len(self._prep_seqs()), 1)
        self.assertNotIn(self._prep_seqs()[0], self._ready_seqs(),
                         '破棄した教示の記録を開いた')

    # ── 本体 ──────────────────────────────────────────────
    def test_teach_by_stick(self):
        self._spin(1.0)
        assert self._wait_state('INIT', 'CHECK')
        ev = StateEvent()
        ev.event = 'evt.link_ok'
        ev.source_node = 'test'
        self.pub_event.publish(ev)
        assert self._wait_state('IDLE', 'NONE')

        self._discard_while_preparing()

        # ── 1. 用意の間と、倒す前 ──────────────────────
        assert self._trigger('ui.enter_mode', {'mode': 'TEACH_MANUAL'}).accepted
        assert self._wait_state('TEACH_MANUAL', 'ROUTE_SEL')
        assert self._trigger('ui.route_select', {'new': True, 'id': _ROUTE_ID}).accepted
        assert self._wait_state('TEACH_MANUAL', 'PAUSE'), '経路を選んだら PAUSE のはず'
        self._spin(0.2)
        self.assertTrue(self._states[-1].record_preparing, '用意中の印が無い')
        res = self._trigger('ui.jog.hold')
        self.assertFalse(res.accepted, '用意の前のスティックを受けた')
        self.assertEqual(res.reject_reason_key, 'teach_preparing')
        self.assertEqual(self._cur(), ('TEACH_MANUAL', 'PAUSE'))

        # 前の教示への返事（通番違い）では用意中が解けない
        old_seq, seq = self._prep_seqs()
        self.assertNotEqual(old_seq, seq)
        self._publish_ready(old_seq)
        self._spin(0.3)
        self.assertTrue(self._states[-1].record_preparing, '通番違いの返事で用意中が解けた')
        self.assertNotIn(seq, self._ready_seqs(), '試験の前提: 本物の返事はまだ')

        # 本物の返事が非常停止中に届いても受ける。戻った最初の状態で用意中が解けている
        #（route_recorder の出し直しを待たない）。
        self.pub_estop.publish(Bool(data=True))
        assert self._wait_state('ESTOP', 'NONE'), '非常停止に入らない'
        self._wait_until(lambda: seq in self._ready_seqs(), 15.0, '非常停止中の用意の返事')
        self._spin(0.5)
        self.pub_estop.publish(Bool(data=False))
        self._spin(0.5)
        mark = len(self._states)
        res = self._trigger('ui.resume_yes')
        self.assertTrue(res.accepted, res.reject_reason_key)
        assert self._wait_state('TEACH_MANUAL', 'PAUSE')
        first = next(m for m in self._states[mark:] if m.mode == 'TEACH_MANUAL')
        self.assertFalse(first.record_preparing, '非常停止中に届いた返事を捨てた')

        self._wait_until(lambda: not self._states[-1].record_preparing, 30.0, '用意の完了')
        st = self._status()
        self.assertEqual(st.points, 1)
        self.assertEqual(st.elapsed_sec, 0.0, '倒す前に経過時間が進んだ')

        res = self._trigger('ui.save')
        self.assertFalse(res.accepted, '一度も倒していないのに保存できた')
        self.assertEqual(res.reject_reason_key, 'teach_not_started')
        assert self._trigger('ui.finish').accepted
        assert self._wait_state('TEACH_MANUAL', 'FINISH')
        res = self._trigger('ui.save')
        self.assertFalse(res.accepted, '一度も倒していないのに保存して終了できた')
        self.assertEqual(res.reject_reason_key, 'teach_not_started')
        assert self._trigger('ui.finish_cancel').accepted
        assert self._wait_state('TEACH_MANUAL', 'PAUSE')

        # 倒す前に手で押して動かした分は経路に入れない（始点は倒した所）。
        for _ in range(3):
            self._pose[0] += 0.1
            self._spin(0.2)
        start = tuple(self._pose[:2])
        self._trace = [start]

        # ── 2. 倒す・離すを 5 回 ────────────────────────
        def pulse(seconds, w=0.0):
            self._hold(w)
            assert self._wait_state('TEACH_MANUAL', 'REC', 3.0), \
                '倒しても REC に入らない'
            self._spin(seconds)

        # 間引き（0.10 m）より短い 0.08 m だけ動いて止まる。止まった所は
        # 終端として経路に足される（SM-3.1.2-165）。
        self._frozen = True
        pulse(0.3)
        self._pose[0] += 0.08
        self._spin(0.4)
        self._rest()
        self._frozen = False
        nudged = tuple(self._pose[:2])

        pulse(1.2)
        self._release()
        assert self._wait_state('TEACH_MANUAL', 'PAUSE', 3.0), '離しても PAUSE にならない'
        self.assertGreater(self._v, 0.0, '代役はまだ動いているはず（試験の前提）')
        self._rest()
        e1 = self._status().elapsed_sec
        self.assertGreater(e1, 0.5)
        self._spin(1.5)
        self.assertAlmostEqual(self._status().elapsed_sec, e1, delta=0.05,
                               msg='PAUSE の間に経過時間が進んだ')

        pulse(1.0, w=0.4)
        # 止まりきる前に倒し直す
        self._release()
        assert self._wait_state('TEACH_MANUAL', 'PAUSE', 3.0)
        self._spin(0.3)
        self.assertGreater(self._v, 0.0)
        pulse(0.8)
        # 一瞬だけリースが途切れる（満了して、走ったまま戻る）
        self._release()
        assert self._wait_state('TEACH_MANUAL', 'PAUSE', 3.0)
        pulse(0.8, w=-0.3)
        self._rest()
        pulse(1.0)
        self._rest()
        self.assertEqual(self._cur(), ('TEACH_MANUAL', 'PAUSE'))
        # 保存の前に終点の位置を確かめる（離して止まった所）。
        stopped = tuple(self._pose[:2])
        self.assertGreater(self._status().points, 10)
        e2 = self._status().elapsed_sec

        # ── 3. 倒したまま「保存」 ───────────────────────
        pulse(1.0)
        self.assertGreater(self._status().elapsed_sec, e2)
        before_save = tuple(self._pose[:2])
        assert self._trigger('ui.save').accepted
        self.assertFalse(self._trigger('ui.save').accepted, '二度目の保存を受けた')
        assert self._wait_state('TEACH_MANUAL', 'SAVING', 3.0)
        self._release()   # 保存中は jog_gate が指令を通さないので減速する
        assert self._wait_state('TEACH_MANUAL', 'SAVED', 15.0), '保存できない'
        self.assertEqual(self._v, 0.0, '止まりきる前に保存し終えた')
        end = tuple(self._pose[:2])
        self.assertGreater(math.dist(before_save, end), 0.2, '試験の前提（惰走）')

        route = self._route()
        pts = [(p[0], p[1]) for p in route['points']]
        trace = self._trace
        self.assertLess(math.dist(pts[0], start), 0.04,
                        f'始点が倒した所でない: {pts[0]} {start}')
        self.assertLess(math.dist(pts[-1], end), 0.06,
                        f'終点が止まった所でない: {pts[-1]} {end}')
        self.assertLess(min(math.dist(p, stopped) for p in pts), 0.06,
                        '離して止まった所が経路に無い（止まりきるまでを残していない）')
        self.assertLess(min(math.dist(p, nudged) for p in pts), 0.01,
                        '短く動いて止まった所が経路に足されていない')
        for a, b in zip(pts, pts[1:]):
            d = math.dist(a, b)
            self.assertGreater(d, 0.035, f'重複した点: {a} {b}')
            self.assertLess(d, 0.2, f'飛び: {a} {b}')
        # 通った順に並んでいる（逆戻りしない）・通った所の上にある
        index = 0
        for p in pts:
            near = [i for i in range(index, len(trace)) if math.dist(p, trace[i]) < 0.03]
            self.assertTrue(near, f'経路の点が通った所に無いか、順が戻っている: {p}')
            index = near[0]
        # 通った所はすべて経路の近くにある（欠けた区間が無い）
        for q in trace:
            d = min(_seg_dist(q, a, b) for a, b in zip(pts, pts[1:]))
            self.assertLess(d, 0.08, f'経路に無い区間がある: {q}')

        # ── 4. 再生 ─────────────────────────────────────
        assert self._trigger('ui.finish').accepted
        assert self._wait_state('IDLE', 'NONE')

        # 次の教示は「まだ倒していない」から始まる（前の教示で倒した印を持ち越さない）
        assert self._trigger('ui.enter_mode', {'mode': 'TEACH_MANUAL'}).accepted
        assert self._wait_state('TEACH_MANUAL', 'ROUTE_SEL')
        assert self._trigger('ui.route_select',
                             {'new': True, 'id': _ROUTE_ID + '_second'}).accepted
        assert self._wait_state('TEACH_MANUAL', 'PAUSE')
        self._wait_until(lambda: not self._states[-1].record_preparing, 30.0, '2 回目の用意')
        res = self._trigger('ui.save')
        self.assertFalse(res.accepted, '2 回目の教示で一度も倒さずに保存できた')
        self.assertEqual(res.reject_reason_key, 'teach_not_started')
        assert self._trigger('ui.finish').accepted
        assert self._wait_state('TEACH_MANUAL', 'FINISH')
        assert self._trigger('ui.discard').accepted
        assert self._wait_state('IDLE', 'NONE')
        self._pose = [0.0, 0.0, 0.0]
        self._replay_cmd = (0.0, 0.0)
        self._wait_until(
            lambda: self._catalogs and _ROUTE_ID in
            {r.id for r in self._catalogs[-1].routes}, 10.0, '経路の一覧')
        assert self._trigger('ui.enter_mode', {'mode': 'REPLAY'}).accepted
        assert self._wait_state('REPLAY', 'ROUTE_SEL')
        res = self._trigger('ui.route_select', {'id': _ROUTE_ID, 'reverse': False})
        self.assertTrue(res.accepted, res.reject_reason_key)
        assert self._wait_state('REPLAY', 'READY', 20.0)
        self._statuses.clear()
        res = self._trigger('ui.run')
        self.assertTrue(res.accepted, res.reject_reason_key)
        self._wait_until(lambda: any(s.arrived for s in self._statuses), 90.0, '到着')
        self.assertLess(
            math.dist(self._pose[:2], (end[0] - start[0], end[1] - start[1])), 0.4,
            '再生が終点に着いていない')


if __name__ == '__main__':
    unittest.main()
