"""test_replay_direction_node.py — 教示再生の向き（D130）のノード試験。

本物の state_manager＋route_recorder＋replay_runner を launch_testing で起動する。
テスト側が「実機の代わり」になる:
  - 合成の地図（pgm）と、機体の真の位置から作る /scan
  - /map_session/open の代役（渡された初期姿勢を記録し、機体の推定位置にする）
  - map→base_link TF（推定位置）。/cmd_vel_behavior を積分して真の位置と
    推定位置の両方を動かす

地図は 2 枚。'distinct' は両端の部屋の形が違う。'sym' は点対称の部屋で、始点側に
だけ小さな柱を地図へ足してある（終点にいる機体を始点側と取り違える＝
「判定が間違っていた」を必ず作るため）。

rclpy・numpy・scipy 要＝ホスト除外（CLAUDE.md の ROS 試験一覧に載せる）。
"""
import importlib.util
import json
import math
import os
import tempfile
import time
import unittest
from types import SimpleNamespace

import numpy as np
import pytest
import rclpy

import launch
import launch_ros.actions
import launch_testing
import launch_testing.actions

from ament_index_python.packages import get_package_prefix
from geometry_msgs.msg import TransformStamped, Twist
from nav_msgs.msg import Odometry
from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
                       QoSReliabilityPolicy, qos_profile_sensor_data)
from sensor_msgs.msg import LaserScan
from tf2_msgs.msg import TFMessage

from th_system_msgs.msg import (MapSessionStatus, RouteList, RouteStatus,
                                StateEffect, StateEvent, SystemState)
from th_system_msgs.srv import OpenMapSession, UiTrigger

_RES = 0.05
_SESSION = 'dir-sess'
_N = 360
_AMIN = -math.pi
_AINC = 2.0 * math.pi / _N
_START = (1.7, 2.5)
_END = (7.3, 2.5)
_ROUTES_DIR = tempfile.mkdtemp(prefix='replay_direction_')


def _box(grid, x0, y0, x1, y1, value=True):
    grid[int(round(y0 / _RES)):int(round(y1 / _RES)),
         int(round(x0 / _RES)):int(round(x1 / _RES))] = value


def _world(rects):
    """rects の和が床。床の外周 2 セルを壁にする。"""
    free = np.zeros((100, 180), dtype=bool)
    for r in rects:
        _box(free, *r)
    grow = free.copy()
    for _ in range(2):
        g = grow.copy()
        g[1:] |= grow[:-1]
        g[:-1] |= grow[1:]
        g[:, 1:] |= grow[:, :-1]
        g[:, :-1] |= grow[:, 1:]
        grow = g
    return grow & ~free


_WORLDS = {
    'distinct': _world([(0.5, 0.5, 3.0, 4.5), (3.0, 1.8, 6.0, 3.2),
                        (6.0, 1.2, 8.6, 3.4)]),
    'sym': _world([(0.5, 0.5, 3.0, 4.5), (3.0, 1.8, 6.0, 3.2),
                   (6.0, 0.5, 8.5, 4.5)]),
}
_box(_WORLDS['distinct'], 0.8, 3.7, 1.4, 4.2)
# 'sym' の地図にだけ足す柱（始点側）。実際の部屋（scan の元）には無い。
_SYM_MAP = _WORLDS['sym'].copy()
_box(_SYM_MAP, 0.55, 0.55, 0.9, 0.9)


def _write_route(route_id, occ, xy):
    img = np.full(occ.shape, 254, dtype=np.uint8)
    img[occ] = 0
    base = os.path.join(_ROUTES_DIR, route_id)
    with open(base + '.pgm', 'wb') as f:
        f.write(b'P5\n%d %d\n255\n' % (occ.shape[1], occ.shape[0]))
        f.write(img[::-1].tobytes())
    with open(base + '.yaml', 'w', encoding='utf-8') as f:
        f.write('image: %s.pgm\nresolution: 0.050000\n'
                'origin: [0.000000, 0.000000, 0.000000]\n'
                'negate: 0\noccupied_thresh: 0.65\nfree_thresh: 0.196\n' % route_id)
    points = []
    for (ax, ay), (bx, by) in zip(xy, xy[1:]):
        yaw = math.atan2(by - ay, bx - ax)
        n = int(math.ceil(math.hypot(bx - ax, by - ay) / 0.1))
        points += [[ax + (bx - ax) * i / n, ay + (by - ay) * i / n, yaw]
                   for i in range(n)]
    points.append([xy[-1][0], xy[-1][1], points[-1][2]])
    with open(base + '.json', 'w', encoding='utf-8') as f:
        json.dump({'id': route_id, 'name': route_id, 'generation': 1,
                   'length_m': 5.6, 'point_count': len(points),
                   'start_yaw': points[0][2], 'recorded_at_ms': 0,
                   'frame_id': 'map', 'map_session_id': _SESSION,
                   'points': points}, f)


_write_route('dir-a', _WORLDS['distinct'], [_START, _END])
_write_route('dir-sym', _SYM_MAP, [_START, _END])
# 行って戻る（始点と終点が近い）
_write_route('dir-fold', _WORLDS['distinct'],
             [_START, (5.0, 2.5), (_START[0], 2.55)])
_WORLD_OF = {'dir-a': 'distinct', 'dir-sym': 'sym', 'dir-fold': 'distinct'}


@pytest.mark.launch_test
def generate_test_description():
    state_manager = launch_ros.actions.Node(
        package='th_state', executable='state_manager.py', name='state_manager',
        parameters=[{'jog_lease_ms': 300, 'link_wait_timeout_ms': 60_000,
                     'ui_active_window_s': 5, 'screen_stale_ms': 600_000}],
        output='screen')
    route_recorder = launch_ros.actions.Node(
        package='th_planning', executable='route_recorder.py',
        name='route_recorder',
        parameters=[{'routes_dir': _ROUTES_DIR, 'autosave_period_ms': 0}],
        output='screen')
    replay_runner = launch_ros.actions.Node(
        package='th_planning', executable='replay_runner.py', name='replay_runner',
        parameters=[{'routes_dir': _ROUTES_DIR, 'use_map_frame': True,
                     'map_session_id': _SESSION, 'localize_wait_s': 3.0,
                     'replay_speed_default_ratio': 1.0,
                     'search_radius_m': 3.0, 'widen_radius_m': 5.0}],
        output='screen')
    return launch.LaunchDescription([
        state_manager, route_recorder, replay_runner,
        launch_testing.actions.ReadyToTest(),
    ]), {}


_LATCHED = QoSProfile(depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
                      durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
                      history=QoSHistoryPolicy.KEEP_LAST)


class TestReplayDirectionNode(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        rclpy.init()

    @classmethod
    def tearDownClass(cls):
        rclpy.shutdown()

    def setUp(self):
        self.world = 'distinct'
        self.true = [_START[0], _START[1], 0.0]
        self.est = None              # 代役の open が入れる推定位置
        self.opens = []
        self.open_ok = True
        self.cmd = (0.0, 0.0)
        self.cmd_at = 0.0
        self.cmd_log = []
        self.states = []
        self.statuses = []
        self.status = None
        self.catalog = None

        node = self.node = rclpy.create_node('test_replay_direction')
        node.create_subscription(SystemState, '/system/state',
                                 self.states.append, _LATCHED)
        node.create_subscription(RouteStatus, '/route/status', self._on_status, 10)
        node.create_subscription(RouteList, '/route/catalog',
                                 lambda m: setattr(self, 'catalog', m), _LATCHED)
        node.create_subscription(Twist, '/cmd_vel_behavior', self._on_cmd, 50)
        self.pub_event = node.create_publisher(StateEvent, '/system/event', 10)
        self.pub_scan = node.create_publisher(LaserScan, '/scan',
                                              qos_profile_sensor_data)
        self.pub_tf = node.create_publisher(TFMessage, '/tf', 100)
        self.pub_odom = node.create_publisher(Odometry, '/odom', 10)
        node.create_service(OpenMapSession, '/map_session/open', self._on_open)
        self._last_step = time.time()
        node.create_timer(0.05, self._step)
        node.create_timer(0.2, self._publish_scan)
        self.cli = node.create_client(UiTrigger, '/system/trigger')
        assert self.cli.wait_for_service(timeout_sec=15.0)
        self._spin(1.0)
        if not self.states or self.states[-1].mode == 'INIT':
            self._wait_state('INIT', 'CHECK')
            ev = StateEvent()
            ev.event = 'evt.link_ok'
            ev.source_node = 'test'
            self.pub_event.publish(ev)
        self._wait_state('IDLE', 'NONE')
        self._spin_until(lambda: self.catalog is not None
                         and len(self.catalog.routes) >= 3, 10.0, 'catalog')

    def tearDown(self):
        if self.states and self.states[-1].mode == 'ESTOP':
            self._trigger('ui.estop.release')
            self._trigger('ui.resume_yes')
            self._spin(1.0)
        if self.states and self.states[-1].mode == 'REPLAY':
            self._trigger('ui.finish')
            self._spin(0.5)
        self.node.destroy_node()
        # D139: 向きが未定の status には残りを載せない（受け取った全部で）。
        bad = [s for s in self.statuses
               if not s.direction_decided and s.remaining_m >= 0.0]
        assert not bad, f'向きが未定なのに残りがある: {bad[0]}'

    # ── 代役 ──────────────────────────────────────────────
    def _on_status(self, msg):
        self.status = msg
        self.statuses.append(msg)

    def _on_cmd(self, msg):
        self.cmd = (msg.linear.x, msg.angular.z)
        self.cmd_at = time.time()
        self.cmd_log.append((time.time(), msg.linear.x, msg.angular.z))

    def _on_open(self, request, response):
        self.opens.append((request.initial_x, request.initial_y,
                           request.initial_yaw))
        response.success = self.open_ok
        response.message = 'stub' if self.open_ok else 'stub failure'
        if self.open_ok:
            self.est = [request.initial_x, request.initial_y, request.initial_yaw]
        return response

    def _step(self):
        now = time.time()
        dt = min(0.2, now - self._last_step)
        self._last_step = now
        v, w = self.cmd if now - self.cmd_at < 0.3 else (0.0, 0.0)
        for pose in (self.true, self.est):
            if pose is None:
                continue
            pose[0] += v * math.cos(pose[2]) * dt
            pose[1] += v * math.sin(pose[2]) * dt
            pose[2] += w * dt
        pose = self.est or self.true
        tf = TransformStamped()
        tf.header.stamp = self.node.get_clock().now().to_msg()
        tf.header.frame_id = 'map'
        tf.child_frame_id = 'base_link'
        tf.transform.translation.x = float(pose[0])
        tf.transform.translation.y = float(pose[1])
        tf.transform.rotation.z = math.sin(pose[2] / 2.0)
        tf.transform.rotation.w = math.cos(pose[2] / 2.0)
        self.pub_tf.publish(TFMessage(transforms=[tf]))
        odom = Odometry()
        odom.pose.pose.position.x = float(pose[0])
        odom.pose.pose.position.y = float(pose[1])
        self.pub_odom.publish(odom)

    def _publish_scan(self):
        occ = _WORLDS[self.world]
        x, y, yaw = self.true
        ang = _AMIN + np.arange(_N) * _AINC
        dx, dy = np.cos(ang + yaw), np.sin(ang + yaw)
        rng = np.full(_N, np.inf)
        alive = np.ones(_N, dtype=bool)
        d = 0.0
        while alive.any() and d < 12.0:
            d += _RES * 0.5
            gx = np.floor((x + dx * d) / _RES).astype(int)
            gy = np.floor((y + dy * d) / _RES).astype(int)
            oob = (gx < 0) | (gx >= occ.shape[1]) | (gy < 0) | (gy >= occ.shape[0])
            hit = np.zeros(_N, dtype=bool)
            inb = alive & ~oob
            hit[inb] = occ[gy[inb], gx[inb]]
            rng[hit] = d
            alive &= ~hit & ~oob
        msg = LaserScan()
        msg.header.frame_id = 'base_link'
        msg.header.stamp = self.node.get_clock().now().to_msg()
        msg.angle_min = _AMIN
        msg.angle_max = _AMIN + (_N - 1) * _AINC
        msg.angle_increment = _AINC
        msg.range_min = 0.1
        msg.range_max = 40.0
        msg.ranges = [float(v) for v in rng]
        self.pub_scan.publish(msg)

    # ── ヘルパー ──────────────────────────────────────────
    def _spin(self, duration):
        deadline = time.time() + duration
        while time.time() < deadline:
            rclpy.spin_once(self.node, timeout_sec=0.02)

    def _spin_until(self, pred, timeout, what):
        deadline = time.time() + timeout
        while time.time() < deadline:
            rclpy.spin_once(self.node, timeout_sec=0.02)
            if pred():
                return
        st = self.states[-1] if self.states else None
        raise AssertionError(
            f'{what} にならない（state={st and (st.mode, st.state)} '
            f'status={self.status} true={self.true}）')

    def _state(self):
        return (self.states[-1].mode, self.states[-1].state) if self.states else None

    def _wait_state(self, mode, state, timeout=30.0):
        self._spin_until(lambda: self._state() == (mode, state), timeout,
                         f'{mode}/{state}')

    def _wait_status(self, pred, what, timeout=10.0):
        self._spin_until(lambda: self.status is not None and pred(self.status),
                         timeout, what)
        return self.status

    def _trigger(self, trigger, arg=None):
        req = UiTrigger.Request()
        req.trigger = trigger
        req.arg_json = json.dumps(arg) if arg else ''
        req.requester = 'test'
        fut = self.cli.call_async(req)
        rclpy.spin_until_future_complete(self.node, fut, timeout_sec=5.0)
        return fut.result()

    def _ok(self, trigger, arg=None):
        res = self._trigger(trigger, arg)
        assert res.accepted, f'{trigger} {arg} が拒否された: {res.reject_reason_key}'
        return res

    def _open(self, route_id, at, yaw=0.0):
        self.world = _WORLD_OF[route_id]
        self.true = [at[0], at[1], yaw]
        self.est = None
        self.opens.clear()
        self._spin(0.6)     # 新しい位置の /scan を届ける
        self._ok('ui.enter_mode', {'mode': 'REPLAY'})
        self._wait_state('REPLAY', 'ROUTE_SEL')
        self._ok('ui.route_select', {'id': route_id})

    def _ready(self, route_id, at, yaw=0.0):
        self._open(route_id, at, yaw)
        self._wait_state('REPLAY', 'READY', 60.0)
        return self._wait_status(
            lambda s: s.current.id == route_id and s.direction_decided,
            '向きが決まった status')

    def _assert_near(self, pose, xy, tol, what):
        d = math.hypot(pose[0] - xy[0], pose[1] - xy[1])
        assert d < tol, f'{what}: {pose[:2]} が {xy} から {d:.2f} m'

    def _assert_still(self, duration=1.5):
        # 着いた直後・停止直後の減速（0.45 m/s から 0.5 m/s2 で約 1 s）は数えない。
        start = time.time()
        self._spin(duration + 1.2)
        moving = [c for c in self.cmd_log
                  if c[0] > start + 1.2 and (abs(c[1]) > 1e-9 or abs(c[2]) > 1e-9)]
        assert not moving, f'動かないはずが速度指令が出た: {moving[:3]}'

    def _run_to_arrival(self):
        self._ok('ui.run')
        self._wait_state('REPLAY', 'RUN')
        self._wait_state('REPLAY', 'PAUSE', 60.0)

    # ── 本体 ──────────────────────────────────────────────
    def test_05_status_in_the_middle_of_load_route_has_no_remaining(self):
        """経路の読み込みの途中（点列は新しく、向きは未定）の status。

        状態のタイマは読み込み（effect）と別のスレッドで動くので、この瞬間に
        割り込める。受信を待つ形では踏めないので、読み込みの途中で status を
        出させる。ノードはこの場で作り、spin しない（配信は控えへ向ける）。
        """
        path = os.path.join(get_package_prefix('th_planning'),
                            'lib', 'th_planning', 'replay_runner.py')
        spec = importlib.util.spec_from_file_location('replay_runner_probe', path)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        routes = tempfile.mkdtemp(prefix='replay_probe_')
        with open(os.path.join(routes, 'probe.json'), 'w', encoding='utf-8') as f:
            json.dump({'id': 'probe', 'name': 'probe', 'generation': 1,
                       'length_m': 1.0, 'point_count': 2, 'start_yaw': 0.0,
                       'recorded_at_ms': 0, 'frame_id': 'odom',
                       'map_session_id': '',
                       'points': [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0]]}, f)
        node = mod.ReplayRunner()
        try:
            seen = []
            for name in ('_pub_status', '_pub_preview', '_pub_event',
                         '_pub_localizing'):
                setattr(node, name, SimpleNamespace(publish=lambda m: None))
            node._pub_status = SimpleNamespace(publish=seen.append)
            node._routes_dir = routes
            node._mode, node._state = 'REPLAY', 'LOCALIZE'
            node._raw_sample = ((0.0, 0.0, 0.0), node._now_ms())
            # load_route の途中（向きを決める前）で呼ばれる所へ割り込む。
            node._set_localizing = lambda value: node._status_timer()
            effect = StateEffect()
            effect.name = 'load_route'
            effect.args_json = json.dumps({'route_id': 'probe'})
            node._on_effect(effect)
            middle = [s for s in seen if not s.direction_decided]
            assert middle and middle[0].points == 2, f'途中を踏めていない: {seen}'
            assert all(s.remaining_m < 0.0 for s in middle), middle[0]
            # 読み込み終わりの status には残りが載る（割り込みの形が正しい）。
            assert seen[-1].direction_decided and seen[-1].remaining_m > 0.5, seen[-1]
        finally:
            node.destroy_node()

    def test_10_at_end_selects_start_and_arrival_flips_without_moving(self):
        st = self._ready('dir-a', _END, math.pi)
        assert st.reverse and st.robot_end == 'end' and st.direction_note == '', st
        assert not st.at_end
        assert len(self.opens) == 1, self.opens
        self._assert_near(self.opens[0], _END, 0.3, '読み直しの姿勢')
        # D139: 残りは向かう端まで（終点にいて始点へ＝経路の全長）。
        self._wait_status(lambda s: abs(s.remaining_m - (_END[0] - _START[0])) < 0.3,
                          '始点まで全長の残り')

        self._run_to_arrival()
        self._assert_near(self.true, _START, 0.4, '始点に着く')
        st = self._wait_status(lambda s: s.arrived and not s.reverse,
                               '着いたら「終点へ」')
        assert not st.at_end and st.robot_end == ''
        assert st.arrived_end == 'start', st
        assert st.remaining_m == 0.0, st
        self._assert_still(2.0)

        # 着いた端へ向かう向きを選び直すと再生は断る。
        self._ok('ui.replay_direction', {'reverse': True})
        st = self._wait_status(lambda s: s.reverse and s.at_end, '始点にいます')
        assert st.arrived_end == 'start', st
        res = self._trigger('ui.run')
        assert not res.accepted and res.reject_reason_key == 'replay_at_end'
        self._assert_still(1.0)
        assert self._state() == ('REPLAY', 'PAUSE')
        assert len(self.opens) == 1, '走行後は位置を探し直さない'

        # 反対向きに戻して「再生」で帰れる。
        self._ok('ui.replay_direction', {'reverse': False})
        self._wait_status(lambda s: not s.reverse and not s.at_end, '終点へ')
        self._run_to_arrival()
        self._assert_near(self.true, _END, 0.4, '終点へ戻る')
        self._wait_status(lambda s: s.arrived and s.reverse, '着いたら「始点へ」')

    def _carry_to(self, x, y):
        """手で運んだ: 機体の真の位置と推定位置を一緒に動かす（向きはそのまま）。"""
        for pose in (self.true, self.est):
            pose[0], pose[1] = x, y

    def test_15_carried_off_route_after_arrival_does_not_start(self):
        self._ready('dir-a', _END, math.pi)
        self._run_to_arrival()
        self._wait_status(lambda s: s.arrived and not s.reverse, '着いて「終点へ」')
        self._spin(1.5)

        # 経路から約 2.2 m（resume_max_dist_m の 2.0 m より遠く）へ運んで「再生」。
        self._carry_to(0.6, 4.4)
        self._spin(0.5)
        self._ok('ui.run')
        self._wait_state('REPLAY', 'RUN')
        self.cmd_log.clear()
        self._wait_status(lambda s: s.localize_quality == 'off_route', 'off_route')
        self._spin(2.0)
        assert self.cmd_log, '指令が 1 つも届いていない（観測できていない）'
        moving = [c for c in self.cmd_log if abs(c[1]) > 1e-9 or abs(c[2]) > 1e-9]
        assert not moving, f'経路から離れたまま走り出した: {moving[:3]}'
        assert self.status.localize_quality == 'off_route', self.status

        # 経路の近くへ戻すと、確度が戻り、終点へ走り出す。
        self._carry_to(1.7, 2.6)
        self._wait_status(lambda s: s.localize_quality == 'high', '確度が戻る')
        self._spin_until(lambda: self.true[0] > 3.0, 30.0, '終点へ走り出す')

    def test_25_resume_midway_is_not_stopped_by_the_off_route_check(self):
        self._ready('dir-a', _START)
        self._ok('ui.run')
        self._spin_until(lambda: self.true[0] > 3.5, 30.0, '途中まで走る')
        self._ok('ui.stop')
        self._wait_state('REPLAY', 'PAUSE')
        self._spin(1.5)
        # 向きを変えていない途中の再開は、離れていても止めない（今までの動き）。
        self._carry_to(self.true[0], 4.8)
        self._spin(0.5)
        self.cmd_log.clear()
        self._ok('ui.run')
        self._spin_until(
            lambda: any(abs(c[1]) > 1e-9 or abs(c[2]) > 1e-9 for c in self.cmd_log),
            10.0, '再開して指令が出る')
        assert self.status.localize_quality != 'off_route', self.status

    def test_17_lost_map_stops_output_even_while_run(self):
        """SM-3.1.2-166: 経路の地図を失ったら、RUN のままでも速度を出さない。

        state_manager の拒否だけでは走っている最中は止まらないので、
        replay_runner 自身の確かめを縛る（非常停止を出すノードは起動していない）。
        slam_control の代わりに試験が /map_session/status を出す。
        """
        pub = self.node.create_publisher(MapSessionStatus,
                                         '/map_session/status', _LATCHED)

        def lost(value):
            pub.publish(MapSessionStatus(slot='VENUE', mode='UNLOADED',
                                         route_map_lost=value))
            self._spin(0.3)

        self._ready('dir-a', _START)
        self._ok('ui.run')
        self._spin_until(lambda: self.true[0] > 2.5, 30.0, '走り出す')
        lost(True)
        self._assert_still(1.5)
        assert self._state() == ('REPLAY', 'RUN'), self._state()
        self._ok('ui.stop')
        self._wait_state('REPLAY', 'PAUSE')
        for trigger, arg in (('ui.run', None),
                             ('ui.replay_direction', {'reverse': True})):
            res = self._trigger(trigger, arg)
            assert not res.accepted and res.reject_reason_key == 'replay_map_lost', \
                (trigger, res.accepted, res.reject_reason_key)
        self._assert_still(0.5)
        lost(False)
        x = self.true[0]
        self._ok('ui.run')
        self._spin_until(lambda: self.true[0] > x + 0.5, 30.0, '読み直し後に走る')

    def test_20_turn_back_midway_and_keep_it_through_estop(self):
        st = self._ready('dir-a', _START)
        assert not st.reverse and st.robot_end == 'start', st
        self._ok('ui.run')
        self._spin_until(lambda: self.true[0] > 3.5, 30.0, '途中まで走る')

        res = self._trigger('ui.replay_direction', {'reverse': True})
        assert not res.accepted, 'RUN 中の向きの切り替えが通った'
        self._spin(0.5)
        assert not self.status.reverse

        self._ok('ui.stop')
        self._wait_state('REPLAY', 'PAUSE')
        self._spin(1.5)
        self._wait_status(
            lambda s: abs(s.remaining_m - (_END[0] - self.true[0])) < 0.3,
            '一時停止中の終点までの残り')
        self._ok('ui.replay_direction', {'reverse': True})
        assert self._state() == ('REPLAY', 'PAUSE')
        self._wait_status(lambda s: s.reverse, '始点へ')
        self._wait_status(
            lambda s: s.reverse
            and abs(s.remaining_m - (self.true[0] - _START[0])) < 0.3,
            '向きを変えたあとの始点までの残り')
        self._assert_still(1.5)
        assert len(self.opens) == 1, '途中の切り替えは位置を探し直さない'

        turned_x, turned_yaw = self.true[0], self.true[2]
        self.cmd_log.clear()
        self._ok('ui.run')
        self._spin_until(lambda: self.true[0] < turned_x - 0.5, 30.0, '引き返す')
        moving = [c for c in self.cmd_log if abs(c[1]) > 1e-9 or abs(c[2]) > 1e-9]
        assert abs(moving[0][1]) < 1e-9, f'向きを変える前に進んだ: {moving[:3]}'
        assert abs(math.cos(self.true[2] - turned_yaw) + 1.0) < 0.2

        self._ok('ui.estop.press')
        self._spin(0.5)
        self._ok('ui.estop.release')
        self._ok('ui.resume_yes')
        self._wait_state('REPLAY', 'PAUSE')
        self._spin(1.0)
        assert self.status.reverse, '再開で古い向きに戻った'
        self._wait_status(
            lambda s: abs(s.remaining_m - (self.true[0] - _START[0])) < 0.4,
            '再開の読み込み直しのあとの残り')
        self._run_to_arrival()
        self._assert_near(self.true, _START, 0.4, '引き返して始点に着く')

    def test_30_wrong_side_is_corrected_by_relocalizing(self):
        st = self._ready('dir-sym', _END, math.pi)
        # そっくりな端: 始点側と取り違え、注意を出す。
        assert not st.reverse and st.robot_end == 'start', st
        assert st.direction_note == 'ambiguous', st
        self._assert_near(self.opens[0], _START, 0.3, '取り違えた読み直し')
        self._assert_still(0.5)

        self._ok('ui.replay_direction', {'reverse': True})
        self._wait_state('REPLAY', 'READY', 60.0)
        st = self._wait_status(lambda s: s.reverse and s.robot_end == 'end',
                               '反対の端で位置と向きが変わる')
        assert st.direction_note == '' and not st.at_end
        assert len(self.opens) == 2, self.opens
        self._assert_near(self.opens[1], _END, 0.3, '探し直した姿勢')

        # もう一度の取り違え直しの探索中に非常停止 → 再開しても向きは保つ
        # （画面からの最初の選択には向きが無いので、機体の値を控えていないと
        #   始点側と決め直して逆向きになる）。
        self._ok('ui.replay_direction', {'reverse': False})
        self._wait_state('REPLAY', 'LOCALIZE')
        self._wait_status(lambda s: s.localize_quality != 'searching'
                          or s.remaining_m < 0.0, '探す間の残り')
        assert not (self.status.localize_quality == 'searching'
                    and self.status.remaining_m >= 0.0), self.status
        self._ok('ui.estop.press')
        self._spin(0.3)
        self._ok('ui.estop.release')
        self._ok('ui.resume_yes')
        self._wait_state('REPLAY', 'READY', 60.0)
        self._spin(1.0)
        assert self.status.reverse, '再開の読み込みで向きを決め直した'

    def test_40_correction_that_does_not_match_keeps_position_and_direction(self):
        st = self._ready('dir-a', _START)
        assert not st.reverse and st.robot_end == 'start', st
        self._ok('ui.replay_direction', {'reverse': True})
        self._wait_status(lambda s: s.direction_note == 'opposite_failed',
                          '反対の端では合いません', 60.0)
        self._wait_state('REPLAY', 'READY', 60.0)
        st = self.status
        assert not st.reverse and st.direction_decided, st
        assert st.localize_quality in ('high', 'low_margin'), st
        assert len(self.opens) == 1, f'合わないのに読み直した: {self.opens}'
        self._assert_still(1.0)
        self._ok('ui.run')
        self._spin_until(lambda: self.true[0] > 3.0, 30.0, '元の向き（終点へ）で走る')
        self._ok('ui.stop')

    def test_50_reload_failure_in_correction_does_not_become_ready(self):
        self._ready('dir-sym', _END, math.pi)
        self.open_ok = False
        self._ok('ui.replay_direction', {'reverse': True})
        self._wait_status(lambda s: s.localize_quality == 'failed',
                          '読み直し失敗', 60.0)
        self.states.clear()
        self._spin(3.0)
        assert not any(s.state == 'READY' for s in self.states), '元の位置で READY'
        assert self._state() in (None, ('REPLAY', 'LOCALIZE'))
        assert not self.status.direction_decided and self.status.robot_end == ''
        self.open_ok = True

    def test_60_out_and_back_route_does_not_switch(self):
        st = self._ready('dir-fold', _START)
        assert not st.reverse and st.robot_end == '', st
        self._run_to_arrival()
        self._spin(1.5)
        st = self.status
        assert st.arrived and not st.reverse and not st.at_end, st
        self._assert_still(1.0)
        self._ok('ui.run')
        self._spin_until(lambda: self.true[0] > 3.0, 30.0, '同じ経路をもう一度')
        self._ok('ui.stop')

    def test_70_leaving_during_search_discards_it(self):
        self._open('dir-a', _END)
        self._wait_state('REPLAY', 'LOCALIZE')
        self._ok('ui.finish')
        self._wait_state('IDLE', 'NONE')
        self._spin(8.0)
        assert not self.opens, f'抜けた後に地図を読み直した: {self.opens}'
        assert self._state() == ('IDLE', 'NONE')
        # 入り直して普通に決まる。
        st = self._ready('dir-a', _START)
        assert not st.reverse


if __name__ == '__main__':
    unittest.main()
