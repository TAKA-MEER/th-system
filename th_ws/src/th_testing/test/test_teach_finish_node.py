"""
test_teach_finish_node.py
=========================
D112（SM-3.1.1-10）の launch_testing（state_manager＋route_recorder の本番の経路）。
教示の「終了」は保存の確認待ち FINISH で止まり（記録は保持）、W-4 の答えで初めて終わる:
  やめる（ui.finish_cancel）→ PAUSE。記録は残り、続きの保存でファイルになる
  保存して終了（ui.save）  → IDLE。経路ファイルができる
  破棄して終了（ui.discard）→ IDLE。経路ファイルができない
ただし教示（手動）で一度も倒していなければ、FINISH を通らず（確認の窓を出さず）IDLE へ
抜ける。「作り直す」で選んだ元の経路は変わらない。
旧挙動（ui.finish で先に IDLE）に戻すと、FINISH を待つ箇所で赤くなる。

rclpy 要＝ホスト除外（CLAUDE.md の除外一覧に載せる）。

教示中に非常停止 → 解除 → 戻る、の流れで「記録中」表示と実際の記録が一致すること。
旧挙動（モードを出た瞬間に自動保存して閉じる）では、戻って PAUSE →「はい」→ REC
へ進んでも recorder が閉じたままなので点が増えず、「記録中」なのに記録していない
状態になった。route_recorder は明示の finalize/discard でのみ閉じるため、復帰後は
続きから点が増えることを、FSM の状態（REC）と /route/status の点数で縛る。

rclpy 要＝ホスト除外（CLAUDE.md の除外一覧に載せる）。TIMEOUT 120。
"""
import json
import os
import time
import unittest

import pytest
import rclpy

import launch
import launch_ros.actions
import launch_testing
import launch_testing.actions

from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
                       QoSReliabilityPolicy)

from nav_msgs.msg import Odometry
from std_msgs.msg import Bool
from th_system_msgs.msg import StateEffect, StateEvent, SystemState, RouteStatus
from th_system_msgs.srv import UiTrigger


JOG_LEASE_MS = 600_000   # REC の間に満了させない（満了は test_teach_lease_node.py）
LINK_WAIT_TIMEOUT_MS = 60_000
UI_ACTIVE_WINDOW_S = 5
SCREEN_STALE_MS = 60_000

ROUTE_IDS = ('test_teach_finish_cancel', 'test_teach_finish_save', 'test_teach_finish_discard',
             'test_teach_elapsed_a', 'test_teach_elapsed_b',
             'test_teach_untilted_orig', 'test_teach_untilted_next',
             'test_teach_after_estop', 'test_teach_after_carry')


@pytest.mark.launch_test
def generate_test_description():
    state_manager = launch_ros.actions.Node(
        package='th_state',
        executable='state_manager.py',
        name='state_manager',
        parameters=[{
            'jog_lease_ms': JOG_LEASE_MS,
            'link_wait_timeout_ms': LINK_WAIT_TIMEOUT_MS,
            'ui_active_window_s': UI_ACTIVE_WINDOW_S,
            'screen_stale_ms': SCREEN_STALE_MS,
            # 止まりきるまで待つぶん保存が SAVING に残る（D162）。締め切りは生成 yaml の代わり。
            'teach_save_timeout_ms': 60_000,
        }],
        output='screen',
    )
    route_recorder = launch_ros.actions.Node(
        package='th_planning',
        executable='route_recorder.py',
        name='route_recorder',
        parameters=[{
            # 途中経過 .wip を書かせない（この試験ではファイルを作らない）。
            'autosave_period_ms': 0,
            # /map_session/open を用意しないので、地図の作り直しが「接続できない」で
            # 2 秒かかる。その分が記録の用意の時間になる。
            'use_map_frame': True,
        }],
        output='screen',
    )
    return launch.LaunchDescription([
        state_manager,
        route_recorder,
        launch_testing.actions.ReadyToTest(),
    ]), {}


_STATE_QOS = QoSProfile(
    depth=1,
    reliability=QoSReliabilityPolicy.RELIABLE,
    durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
    history=QoSHistoryPolicy.KEEP_LAST)


def _odom_msg(x: float) -> Odometry:
    msg = Odometry()
    msg.header.frame_id = 'odom'
    msg.child_frame_id = 'base_link'
    msg.pose.pose.position.x = float(x)
    msg.pose.pose.position.y = 0.0
    msg.pose.pose.orientation.w = 1.0
    return msg


class TestTeachFinishNode(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        rclpy.init()

    @classmethod
    def tearDownClass(cls):
        rclpy.shutdown()

    def setUp(self):
        self.node = rclpy.create_node('test_teach_finish_client')
        self._state_history = []
        self.node.create_subscription(
            SystemState, '/system/state', self._state_history.append, _STATE_QOS)
        self._status_history = []
        self.node.create_subscription(
            RouteStatus, '/route/status', self._status_history.append, 10)
        self._effect_history = []
        self.node.create_subscription(
            StateEffect, '/system/effect', self._effect_history.append, 10)
        self.pub_event = self.node.create_publisher(StateEvent, '/system/event', 10)
        self.pub_odom = self.node.create_publisher(Odometry, '/odom', 10)
        self.pub_ui_estop = self.node.create_publisher(Bool, '/safety/estop_ui', 10)
        self.pub_hw_estop = self.node.create_publisher(Bool, '/safety/estop_hw', 10)
        self.cli_trigger = self.node.create_client(UiTrigger, '/system/trigger')
        assert self.cli_trigger.wait_for_service(timeout_sec=10.0), \
            'state_manager が起動していない'
        self._x = 0.0

    def tearDown(self):
        # 試験で作った経路ファイルが残らないように掃除する（.json は作らない
        # はずだが、変異時はできるので全部消す）。
        routes_dir = '/root/th_data/routes'
        for rid in ROUTE_IDS:
            for ext in ('.json', '.wip', '.prev', '.pgm', '.yaml'):
                path = os.path.join(routes_dir, rid + ext)
                try:
                    if os.path.exists(path):
                        os.remove(path)
                except OSError:
                    pass
        self.node.destroy_node()

    # ── ヘルパー ──────────────────────────────────────────
    # True の間は、待つ間も止まったままの /odom を流す（odom が途切れると
    # 記録が途切れとして凍結され、一時停止などの操作を受け付けなくなる）。
    # D162: 保存は車輪の実測で止まりきるのを待つので、実機と同じく /odom を流し続ける。
    _hold_still = True

    def _spin(self, duration: float = 0.2):
        deadline = time.time() + duration
        while time.time() < deadline:
            if self._hold_still:
                self.pub_odom.publish(_odom_msg(self._x))
            rclpy.spin_once(self.node, timeout_sec=0.05)

    def _trigger(self, trigger: str, arg: dict = None) -> object:
        req = UiTrigger.Request()
        req.trigger = trigger
        req.arg_json = json.dumps(arg) if arg else ''
        req.requester = 'test'
        future = self.cli_trigger.call_async(req)
        rclpy.spin_until_future_complete(self.node, future, timeout_sec=3.0)
        return future.result()

    def _publish_event(self, event: str):
        msg = StateEvent()
        msg.event = event
        msg.source_node = 'test'
        msg.arg_json = ''
        self.pub_event.publish(msg)
        self._spin(0.3)

    def _wait_state(self, mode: str, state: str, timeout: float = 5.0) -> bool:
        deadline = time.time() + timeout
        while time.time() < deadline:
            self._spin(0.1)
            if self._state_history and \
                    (self._state_history[-1].mode, self._state_history[-1].state) == (mode, state):
                return True
        return False

    def _feed_odom(self, steps: int, dx: float = 0.15, rate_hz: float = 20.0):
        """x を dx ずつ進めながら /odom を流す（間引き 0.10 m を超える刻み）。"""
        period = 1.0 / rate_hz
        for _ in range(steps):
            self._x += dx
            self.pub_odom.publish(_odom_msg(self._x))
            time.sleep(period)
        self._spin(0.8)  # sample(10Hz)＋status(2Hz) の反映待ち

    def _latest_points(self) -> int:
        self._spin(0.6)
        assert self._status_history, '/route/status を1件も受信していない'
        return int(self._status_history[-1].points)

    # ── 本体 ──────────────────────────────────────────────
    def _to_recording(self, route_id: str):
        """IDLE まで進め、教示（手動）で記録を始めて点を積む。"""
        # 前の試験から続けて来たときは既に IDLE（transient_local で最後の状態が届く）。
        self._spin(1.0)
        if not self._state_history or self._state_history[-1].mode == 'INIT':
            assert self._wait_state('INIT', 'CHECK', timeout=10.0)
            self._publish_event('evt.link_ok')
        assert self._wait_state('IDLE', 'NONE'), 'IDLE に進まない'
        res = self._trigger('ui.enter_mode', {'mode': 'TEACH_MANUAL'})
        assert res.accepted, f'TEACH_MANUAL に入れない: {res.reject_reason_key}'
        assert self._wait_state('TEACH_MANUAL', 'ROUTE_SEL')
        res = self._trigger('ui.route_select', {'new': True, 'id': route_id})
        assert res.accepted, f'記録開始できない: {res.reject_reason_key}'
        assert self._wait_state('TEACH_MANUAL', 'PAUSE')
        self._tilt()
        self._feed_odom(20)
        points = self._latest_points()
        assert points >= 5, f'記録中に点が増えない: {points}'
        return points

    def _tilt(self, mode: str = 'TEACH_MANUAL'):
        """教示（手動）は PAUSE で始まる（D162・SM-3.1.2-012）。用意ができるのを
        待ってスティックを倒し、REC にする。"""
        deadline = time.time() + 30.0
        while time.time() < deadline:
            res = self._trigger('ui.jog.hold')
            if res.accepted:
                break
            assert res.reject_reason_key == 'teach_preparing', res.reject_reason_key
            self._spin(0.2)
        assert self._wait_state(mode, 'REC'), 'スティックで REC に入らない'

    def _finish_waits(self):
        """「終了」で IDLE へ移らず FINISH で止まり、W-4 を出す effect が出ること。"""
        n_effects = len(self._effect_history)
        res = self._trigger('ui.finish')
        assert res.accepted, f'「終了」が拒否された: {res.reject_reason_key}'
        assert self._wait_state('TEACH_MANUAL', 'FINISH'), \
            '「終了」で FINISH に入らない（先に IDLE へ移っている旧挙動）'
        self._spin(0.3)
        names = [e.name for e in self._effect_history[n_effects:]]
        assert 'ask_save_if_unsaved' in names, f'W-4 を出す effect が出ていない: {names}'

    def _latest_elapsed(self) -> float:
        self._spin(0.6)
        assert self._status_history, '/route/status を1件も受信していない'
        return float(self._status_history[-1].elapsed_sec)

    def _route_json(self, rid):
        return f'/root/th_data/routes/{rid}.json'

    def test_a_cancel_keeps_recording(self):
        rid = ROUTE_IDS[0]
        points = self._to_recording(rid)
        self._finish_waits()
        # 待っている間は記録を積まない（止めたまま保持）。止まりきるまでの区間
        #（D162・SM-3.1.2-165）が終わってから動かす。
        for _ in range(20):
            self.pub_odom.publish(_odom_msg(self._x))
            self._spin(0.05)
        self._feed_odom(10)
        assert self._latest_points() == points, 'FINISH 中に点が増えた'
        assert not os.path.exists(self._route_json(rid)), 'まだ保存していないのに .json がある'
        # スティックは拒否（記録を黙って再開しない）。
        res = self._trigger('ui.jog.hold')
        assert not res.accepted and res.reject_reason_key == 'teach_finish_pending', \
            f'FINISH 中のスティックを受けた: {res.accepted} {res.reject_reason_key}'
        assert self._wait_state('TEACH_MANUAL', 'FINISH')
        # 「やめる」→ PAUSE。IDLE へは行かず、記録も保存も破棄もされない。
        res = self._trigger('ui.finish_cancel')
        assert res.accepted, f'「やめる」が拒否された: {res.reject_reason_key}'
        assert self._wait_state('TEACH_MANUAL', 'PAUSE'), 'PAUSE へ戻らない'
        assert not os.path.exists(self._route_json(rid))
        assert self._latest_points() == points, '「やめる」で記録が消えた／変わった'
        # 続けられる: スティックで REC に戻り、点が増える。
        res = self._trigger('ui.jog.hold')
        assert res.accepted, f'PAUSE からスティックで記録に戻れない: {res.reject_reason_key}'
        assert self._wait_state('TEACH_MANUAL', 'REC'), 'REC に戻らない'
        self._feed_odom(20)
        assert self._latest_points() > points, '「やめる」のあと記録が続かない'
        # 次の試験のため、保存して IDLE へ戻しておく。
        self._finish_waits()
        res = self._trigger('ui.save')
        assert res.accepted
        assert self._wait_state('IDLE', 'NONE')

    def test_b_save_goes_idle_and_writes_route(self):
        rid = ROUTE_IDS[1]
        self._to_recording(rid)
        self._finish_waits()
        res = self._trigger('ui.save')
        assert res.accepted, f'「保存して終了」が拒否された: {res.reject_reason_key}'
        assert self._wait_state('IDLE', 'NONE'), '保存しても IDLE へ移らない'
        self._spin(1.0)
        assert os.path.exists(self._route_json(rid)), '保存したのに経路ファイルができない'

    def test_d_elapsed_counts_only_recording(self):
        """#54: elapsed_sec は REC の間だけ進む（PAUSE・FINISH では止まり、
        再開で続きから数え、新しい記録は 0 から）。壁時計の経過を載せると赤くなる。"""
        self._to_recording(ROUTE_IDS[3])
        e1 = self._latest_elapsed()
        assert e1 > 0.3, f'REC 中なのに経過時間が進んでいない: {e1}'
        self._spin(1.6)
        e2 = self._latest_elapsed()
        assert e2 > e1 + 0.8, f'REC 中に経過時間が増えていない: {e1} → {e2}'

        # 一時停止（PAUSE）では進まない。
        res = self._trigger('ui.stop')
        assert res.accepted, f'一時停止できない: {res.reject_reason_key}'
        assert self._wait_state('TEACH_MANUAL', 'PAUSE')
        self._spin(0.8)
        e_pause1 = self._latest_elapsed()
        self._spin(2.5)
        e_pause2 = self._latest_elapsed()
        assert e_pause2 <= e_pause1 + 0.35, \
            f'PAUSE 中に経過時間が進んだ: {e_pause1} → {e_pause2}'

        # 再開すると続きから数える（止めていた時間が足されていない）。
        res = self._trigger('ui.jog.hold')
        assert res.accepted, f'再開できない: {res.reject_reason_key}'
        assert self._wait_state('TEACH_MANUAL', 'REC')
        self._spin(1.2)
        e_resumed = self._latest_elapsed()
        assert e_resumed > e_pause2 + 0.3, f'再開後に続きから数えていない: {e_pause2} → {e_resumed}'
        assert e_resumed < e_pause2 + 2.0, \
            f'止めていた時間が足されている: {e_pause2} → {e_resumed}'

        # 「終了」の確認待ち（FINISH）でも進まない。
        self._finish_waits()
        self._spin(0.8)
        e_fin1 = self._latest_elapsed()
        self._spin(2.0)
        e_fin2 = self._latest_elapsed()
        assert e_fin2 <= e_fin1 + 0.35, f'FINISH 中に経過時間が進んだ: {e_fin1} → {e_fin2}'

        # 「やめる」→ PAUSE → 再開でも、FINISH の時間は足されない。
        res = self._trigger('ui.finish_cancel')
        assert res.accepted, f'「やめる」が拒否された: {res.reject_reason_key}'
        assert self._wait_state('TEACH_MANUAL', 'PAUSE')
        res = self._trigger('ui.jog.hold')
        assert res.accepted, f'再開できない: {res.reject_reason_key}'
        assert self._wait_state('TEACH_MANUAL', 'REC')
        self._spin(1.2)
        e_fin_resumed = self._latest_elapsed()
        assert e_fin_resumed > e_fin2 + 0.3, \
            f'FINISH のあと続きから数えていない: {e_fin2} → {e_fin_resumed}'
        assert e_fin_resumed < e_fin2 + 2.0, \
            f'FINISH の時間が足されている: {e_fin2} → {e_fin_resumed}'

        # 保存して IDLE へ。次の新しい記録は 0 から。
        self._finish_waits()
        res = self._trigger('ui.save')
        assert res.accepted
        assert self._wait_state('IDLE', 'NONE')
        assert self._wait_state('IDLE', 'NONE')
        res = self._trigger('ui.enter_mode', {'mode': 'TEACH_MANUAL'})
        assert res.accepted, f'TEACH_MANUAL に入れない: {res.reject_reason_key}'
        assert self._wait_state('TEACH_MANUAL', 'ROUTE_SEL')
        res = self._trigger('ui.route_select', {'new': True, 'id': ROUTE_IDS[4]})
        assert res.accepted, f'記録開始できない: {res.reject_reason_key}'
        assert self._wait_state('TEACH_MANUAL', 'PAUSE')
        self._tilt()
        e_new = self._latest_elapsed()
        assert e_new < 1.0, f'新しい記録が 0 からでない: {e_new}'
        # 破棄して IDLE へ戻す（次の試験・後片付け）。
        self._finish_waits()
        res = self._trigger('ui.discard')
        assert res.accepted
        assert self._wait_state('IDLE', 'NONE')

    def test_c_discard_goes_idle_without_file(self):
        rid = ROUTE_IDS[2]
        self._to_recording(rid)
        self._finish_waits()
        res = self._trigger('ui.discard')
        assert res.accepted, f'「破棄して終了」が拒否された: {res.reject_reason_key}'
        assert self._wait_state('IDLE', 'NONE'), '破棄しても IDLE へ移らない'
        self._spin(1.0)
        assert not os.path.exists(self._route_json(rid)), '破棄したのに経路ファイルができた'

    # ── 一度も倒していない「終了」（SM-3.1.1-10） ──────────
    def _select_untilted(self, arg: dict):
        """経路を選んで、倒さないまま PAUSE にする。"""
        res = self._trigger('ui.enter_mode', {'mode': 'TEACH_MANUAL'})
        assert res.accepted, f'TEACH_MANUAL に入れない: {res.reject_reason_key}'
        assert self._wait_state('TEACH_MANUAL', 'ROUTE_SEL')
        deadline = time.time() + 10.0
        while time.time() < deadline:   # 経路の一覧が届くまでは選べない
            res = self._trigger('ui.route_select', arg)
            if res.accepted:
                break
            self._spin(0.3)
        assert res.accepted, f'記録開始できない: {res.reject_reason_key}'
        assert self._wait_state('TEACH_MANUAL', 'PAUSE')

    def _finish_untilted(self):
        """「終了」が FINISH を通らず、確認の窓を出さず、破棄して IDLE へ抜けること。"""
        n_states, n_effects = len(self._state_history), len(self._effect_history)
        res = self._trigger('ui.finish')
        assert res.accepted, f'「終了」が拒否された: {res.reject_reason_key}'
        assert self._wait_state('IDLE', 'NONE'), '倒していないのに IDLE へ抜けない'
        self._spin(3.0)   # 地図の作り直し（接続できず 2 秒）を待つ start_record があれば追い越す
        states = [s.state for s in self._state_history[n_states:]]
        assert 'FINISH' not in states, f'確認待ちを通った: {states}'
        names = [e.name for e in self._effect_history[n_effects:]]
        assert 'discard_route' in names, names
        assert not [n for n in names if n.startswith('ask_save')], f'保存の窓を出した: {names}'
        assert self._latest_points() == 0, '抜けたあとに記録が開いている'

    def test_e_untilted_finish_leaves_without_asking(self):
        rid, next_rid = ROUTE_IDS[5], ROUTE_IDS[6]
        # 元の経路を 1 本作る。
        self._to_recording(rid)
        self._finish_waits()
        assert self._trigger('ui.save').accepted
        assert self._wait_state('IDLE', 'NONE')
        with open(self._route_json(rid), 'rb') as f:
            original = f.read()

        # 「作り直す」で元の経路を選び、用意の途中で／用意ができてから、倒さずに終了する。
        for wait_ready in (False, True):
            self._select_untilted({'id': rid})
            if wait_ready:
                deadline = time.time() + 30.0
                while self._state_history[-1].record_preparing and time.time() < deadline:
                    self._spin(0.2)
                assert not self._state_history[-1].record_preparing, '用意が終わらない'
                assert self._latest_points() == 1
            else:
                self._spin(0.2)
                assert self._state_history[-1].record_preparing, '試験の前提: まだ用意中'
            self._finish_untilted()
            assert os.path.exists(self._route_json(rid)), '元の経路が消えた'
            with open(self._route_json(rid), 'rb') as f:
                assert f.read() == original, '元の経路が書き換わった'
            assert not os.path.exists(f'/root/th_data/routes/{rid}.prev'), '旧版へ退避した'

        # 一度倒せば、その場で動かなくても（手を離した PAUSE からでも）確認の窓が出る。
        self._select_untilted({'new': True, 'id': next_rid})
        self._tilt()
        assert self._trigger('ui.stop').accepted
        assert self._wait_state('TEACH_MANUAL', 'PAUSE')
        self._finish_waits()
        assert self._trigger('ui.discard').accepted
        assert self._wait_state('IDLE', 'NONE')

        # 続けて新しい教示を始め、記録して保存できる。走らせて手を離した PAUSE から終了する。
        self._to_recording(next_rid)
        assert self._trigger('ui.stop').accepted
        assert self._wait_state('TEACH_MANUAL', 'PAUSE')
        self._finish_waits()
        assert self._trigger('ui.save').accepted
        assert self._wait_state('IDLE', 'NONE')
        assert os.path.exists(self._route_json(next_rid))

    def test_f_recorded_route_survives_estop_and_carry(self):
        """倒して記録したあと非常停止・手押しを挟んでも「未走行」に戻らない。戻った PAUSE の
        「終了」は確認の窓を出し、記録は残って保存できる。"""
        for rid, pub, mode, resume in (
                (ROUTE_IDS[7], self.pub_ui_estop, 'ESTOP', 'ui.resume_yes'),
                (ROUTE_IDS[8], self.pub_hw_estop, 'CARRY', 'ui.carry_resume')):
            points = self._to_recording(rid)
            pub.publish(Bool(data=True))
            assert self._wait_state(mode, 'NONE'), f'{mode} に入らない'
            pub.publish(Bool(data=False))
            self._spin(0.5)
            res = self._trigger(resume)
            assert res.accepted, f'{mode} から戻れない: {res.reject_reason_key}'
            assert self._wait_state('TEACH_MANUAL', 'PAUSE'), 'PAUSE へ戻らない'
            self._finish_waits()
            assert self._latest_points() >= points, f'{mode} を挟んで記録が消えた'
            res = self._trigger('ui.save')
            assert res.accepted, f'{mode} のあと保存できない: {res.reject_reason_key}'
            assert self._wait_state('IDLE', 'NONE')
            assert os.path.exists(self._route_json(rid)), f'{mode} のあと経路ファイルができない'
