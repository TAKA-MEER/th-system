"""
test_teach_follow_chain_node.py
===============================
教示（追従）TEACH_FOLLOW TEACH_FOLLOW の一連の流れ（WP-TRANSIT-04）の
launch_testing。本物の state_manager + follow_runner + route_recorder +
twist_mux + obstacle_limiter を生成 yaml 先渡しで起動し、`/map_session/open`
の代役（reset の応答を遅らせる・save で pgm/yaml を作る）と map→base_link
の TF を試験側が出して、map フレームで記録させる。本番の経路で次を縛る:

  1. 対象未選択で「開始」→ no_target_selected で拒否され ROUTE_SEL のまま
  2. 選択 → 「向く」CONFIRM は旋回だけ（/cmd_vel_behavior の v は一度も非 0）→
     開始で REC になり前進し、記録点が増える
  3. 地図リセットが遅れている間は REC でも前進しない（記録の門）
  4. 見失い → PAUSE・選択解除の effect・記録点は減らない／対象なしでは再開できない→
     選び直して再開すると記録点が増える
  5. PAUSE →「向く」CONFIRM_PAUSE →「停止」で PAUSE（その間記録は増えない）。
     CONFIRM でスティック（jog）→ PAUSE でなく ROUTE_SEL
  6. 保存 → SAVED で止まり、経路 JSON ができる

生成 yaml を先に渡してから dict で上書きする。rclpy 要＝ホスト除外
（CLAUDE.md の一覧に載せる）。
"""
import json
import math
import os
import shutil
import sys
import tempfile
import threading
import time
import unittest

import pytest
import rclpy
from rclpy.executors import MultiThreadedExecutor

import launch
import launch_ros.actions
import launch_testing
import launch_testing.actions

from geometry_msgs.msg import Point, Quaternion, TransformStamped, Twist
from nav_msgs.msg import Odometry
from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
                       QoSReliabilityPolicy, qos_profile_sensor_data)
from sensor_msgs.msg import LaserScan
from std_msgs.msg import Bool
from tf2_ros import TransformBroadcaster

from th_system_msgs.msg import (ActiveScreen, PersonTargets, RouteStatus,
                                StateEffect, StateEvent, SystemState)
from th_system_msgs.srv import OpenMapSession, UiTrigger

_THIS_DIR = os.path.dirname(os.path.abspath(__file__))
_LAUNCH_DIR = os.path.join(_THIS_DIR, '..', '..', 'th_bringup', 'launch')
if _LAUNCH_DIR not in sys.path:
    sys.path.insert(0, _LAUNCH_DIR)
import params_generation as pg  # noqa: E402

# follow_runner の _on_targets は rclpy.Time の減算で鮮度を見る（本番の経路）。
# 試験側 _Fake は rclpy.init 前に作らない（setUpClass で rclpy.init してから）。
ROUTES_DIR = tempfile.mkdtemp(prefix='teach_follow_chain_routes_')

# 擬似走行の 1 ステップ（0.05 m／0.05 s ＝ 1 m/s。実際は spin の分だけ遅い）。
# route_recorder は 1 サンプル（100 ms）で route_jump_m（0.5 m）を超える移動を
# 記録の連続性切れ（evt.record_broken）にするので、それより十分に遅く動かす。
_DRIVE_STEP_S = 0.05
_DRIVE_DX_M = 0.05

_N_BEAMS = 360
_STATE_QOS = QoSProfile(
    depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
    durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
    history=QoSHistoryPolicy.KEEP_LAST)

_GEN_DIR = None


def _generated_yaml(name):
    global _GEN_DIR
    if _GEN_DIR is None:
        _GEN_DIR = tempfile.mkdtemp(prefix='teach_follow_chain_gen_')
        env = dict(os.environ)
        env['PYTHONPATH'] = os.pathsep.join(
            [os.path.join(_THIS_DIR, '..', '..', 'th_params')] + sys.path)
        pg.run_generation(
            stage=4, sim=False, nodes=list(pg.REGISTRY_NODES),
            out_dir=os.path.join(_GEN_DIR, 'generated'), env=env,
            registry_path=os.path.join(
                _THIS_DIR, '..', '..', 'th_params', 'config', 'registry.yaml'),
            calib_dir=os.path.join(_GEN_DIR, 'no_calib'),
            overrides_path=os.path.join(_GEN_DIR, 'no_overrides.yaml'))
    return os.path.join(_GEN_DIR, 'generated', name)


@pytest.mark.launch_test
def generate_test_description():
    tf = launch_ros.actions.Node(
        package='tf2_ros', executable='static_transform_publisher', name='laser_tf',
        arguments=['0', '0', '0', '0', '0', '0', 'base_link', 'laser_link'],
        output='screen')
    state_manager = launch_ros.actions.Node(
        package='th_state', executable='state_manager.py', name='state_manager',
        parameters=[_generated_yaml('state_manager.yaml'), {
            'jog_lease_ms': 300,
            'link_wait_timeout_ms': 120000,
            'ui_active_window_s': 5,
            'screen_stale_ms': 120000,
        }], output='screen')
    follow = launch_ros.actions.Node(
        package='th_planning', executable='follow_runner.py', name='follow_runner',
        parameters=[_generated_yaml('follow_runner.yaml'), {
            'follow_target_stale_ms': 800,
            'state_stale_ms': 800,
        }], output='screen')
    recorder = launch_ros.actions.Node(
        package='th_planning', executable='route_recorder.py', name='route_recorder',
        parameters=[_generated_yaml('route_recorder.yaml'), {
            'routes_dir': ROUTES_DIR,
            'use_map_frame': True,
            'autosave_period_ms': 0,
            'status_period_ms': 200,
        }], output='screen')
    mux = launch_ros.actions.Node(
        package='twist_mux', executable='twist_mux', name='twist_mux',
        parameters=[_generated_yaml('twist_mux.yaml')],
        remappings=[('cmd_vel_out', '/cmd_vel_muxed')], output='screen')
    limiter = launch_ros.actions.Node(
        package='th_safety', executable='obstacle_limiter', name='obstacle_limiter',
        parameters=[_generated_yaml('obstacle_limiter.yaml'), {
            'v_slow': 0.35, 'v_reverse': 0.25, 'v_jog_panel': 0.12,
        }], output='screen')
    return launch.LaunchDescription([
        tf, state_manager, follow, recorder, mux, limiter,
        launch_testing.actions.ReadyToTest(),
    ]), {}


class _Fake:
    """`/map_session/open` の代役と map→base_link の TF（別スレッドの executor）。

    mode='reset' は release イベントが来るまで応答を止める（記録開始の遅延）。
    mode='save' は pgm/yaml を routes_dir に作ってから応答する。
    """

    def __init__(self):
        self.node = rclpy.create_node('fake_map_session_and_tf_follow')
        self.release = threading.Event()
        self.release.set()
        self.x = 0.0
        self.reset_calls = 0
        self._tf = TransformBroadcaster(self.node)
        self.node.create_service(OpenMapSession, '/map_session/open', self._on_open)
        self.node.create_timer(0.05, self._publish_tf)
        self._exec = MultiThreadedExecutor(num_threads=3)
        self._exec.add_node(self.node)
        self._thread = threading.Thread(target=self._exec.spin, daemon=True)
        self._thread.start()

    def _publish_tf(self):
        t = TransformStamped()
        t.header.stamp = self.node.get_clock().now().to_msg()
        t.header.frame_id = 'map'
        t.child_frame_id = 'base_link'
        t.transform.translation.x = float(self.x)
        t.transform.rotation.w = 1.0
        self._tf.sendTransform(t)

    def _on_open(self, request, response):
        if request.mode == 'reset':
            self.reset_calls += 1
            self.release.wait(timeout=30.0)
        elif request.mode == 'save':
            base = os.path.join(ROUTES_DIR, request.session_id)
            for ext in ('.pgm', '.yaml'):
                try:
                    with open(base + ext, 'w') as f:
                        f.write('x')
                except OSError:
                    pass
        response.success = True
        response.message = ''
        return response

    def close(self):
        self._exec.shutdown()
        self.node.destroy_node()


class TestTeachFollowChainNode(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        rclpy.init()
        cls.fake = _Fake()

    @classmethod
    def tearDownClass(cls):
        cls.fake.close()
        rclpy.shutdown()
        shutil.rmtree(ROUTES_DIR, ignore_errors=True)

    def setUp(self):
        self.node = rclpy.create_node('test_teach_follow_chain_client')
        self._states = []
        self._effects = []
        self._status = []
        self._behavior = []
        self._events = []
        self.node.create_subscription(SystemState, '/system/state', self._states.append, _STATE_QOS)
        self.node.create_subscription(StateEffect, '/system/effect', self._effects.append, 10)
        self.node.create_subscription(RouteStatus, '/route/status', self._status.append, 10)
        self.node.create_subscription(Twist, '/cmd_vel_behavior', self._behavior.append, 50)
        self.node.create_subscription(StateEvent, '/system/event', self._events.append, 10)
        self.pub_event = self.node.create_publisher(StateEvent, '/system/event', 10)
        self.pub_screen = self.node.create_publisher(ActiveScreen, '/ui/active_screen', 5)
        self.pub_estop = self.node.create_publisher(Bool, '/safety/estop', 1)
        self.pub_lock = self.node.create_publisher(Bool, '/safety/fault_lock', 1)
        self.pub_estop_ui = self.node.create_publisher(Bool, '/safety/estop_ui', 10)
        self.pub_scan = self.node.create_publisher(LaserScan, '/scan', qos_profile_sensor_data)
        self.pub_scan_filtered = self.node.create_publisher(
            LaserScan, '/scan_filtered', qos_profile_sensor_data)
        self.pub_odom = self.node.create_publisher(Odometry, '/odom', 10)
        self.pub_targets = self.node.create_publisher(PersonTargets, '/person/targets', 10)
        self.cli_trigger = self.node.create_client(UiTrigger, '/system/trigger')
        assert self.cli_trigger.wait_for_service(timeout_sec=15.0)
        # 試験ごとの初期値（前の試験の残りを持ち越さない）。ただし擬似機体の
        # 位置は 0 に戻さない: route_recorder の連続性判定は REC 外でも走り、
        # 後方への飛びを jump でラッチする。ラッチ中は教示系モードで
        # evt.record_broken を出し続けるので、次の TEACH_FOLLOW 入口が
        # T-TEACH-06 で即 IDLE へ弾かれる。位置は前の試験の続きから（等倍で）。
        self.fake.release.set()
        self._odom_x = self.fake.x
        self._person_xy = (2.0, 0.0)
        self._selected = -1
        self._is_lost = False
        self._timer = self.node.create_timer(0.05, self._publish_inputs)
        self._spin(0.5)

    def tearDown(self):
        timer = getattr(self, '_timer', None)
        if timer is not None:
            timer.cancel()
            self.node.destroy_timer(timer)
        self.fake.release.set()
        self.node.destroy_node()

    # ── ヘルパー ──────────────────────────────────────────
    def _spin(self, duration=0.2):
        deadline = time.time() + duration
        while time.time() < deadline:
            rclpy.spin_once(self.node, timeout_sec=0.05)

    def _publish_inputs(self):
        self.pub_estop.publish(Bool(data=False))
        self.pub_lock.publish(Bool(data=False))
        self.pub_estop_ui.publish(Bool(data=False))
        scan = LaserScan()
        scan.header.stamp = self.node.get_clock().now().to_msg()
        scan.header.frame_id = 'laser_link'
        scan.angle_min = -math.pi
        scan.angle_increment = 2.0 * math.pi / _N_BEAMS
        scan.angle_max = scan.angle_min + scan.angle_increment * (_N_BEAMS - 1)
        scan.range_min = 0.05
        scan.range_max = 40.0
        scan.ranges = [30.0] * _N_BEAMS
        self.pub_scan.publish(scan)
        self.pub_scan_filtered.publish(scan)
        self.pub_screen.publish(ActiveScreen(
            screen_id='S-12', client_id='teach-follow-chain-test',
            interacting=True, last_input=self.node.get_clock().now().to_msg()))
        odom = Odometry()
        odom.header.stamp = self.node.get_clock().now().to_msg()
        odom.header.frame_id = 'odom'
        odom.pose.pose.position.x = float(self._odom_x)
        odom.pose.pose.orientation = Quaternion(x=0.0, y=0.0, z=0.0, w=1.0)
        self.pub_odom.publish(odom)
        tg = PersonTargets()
        tg.header.stamp = self.node.get_clock().now().to_msg()
        tg.header.frame_id = 'base_link'
        p = Point()
        p.x, p.y = self._person_xy
        tg.candidates.append(p)
        tg.selected_index = int(self._selected)
        tg.confidence = 0.9
        tg.is_lost = bool(self._is_lost)
        self.pub_targets.publish(tg)

    def _cur(self):
        if not self._states:
            return (None, None)
        return (self._states[-1].mode, self._states[-1].state)

    def _trigger(self, trigger, arg=None):
        req = UiTrigger.Request()
        req.trigger = trigger
        req.arg_json = json.dumps(arg) if arg else ''
        req.requester = 'test'
        fut = self.cli_trigger.call_async(req)
        rclpy.spin_until_future_complete(self.node, fut, timeout_sec=5.0)
        return fut.result()

    def _publish_event(self, event, source):
        ev = StateEvent()
        ev.header.stamp = self.node.get_clock().now().to_msg()
        ev.event = event
        ev.source_node = source
        ev.arg_json = '{}'
        self.pub_event.publish(ev)
        self._spin(0.3)

    def _wait_state(self, mode, state=None, timeout=10.0):
        deadline = time.time() + timeout
        while time.time() < deadline:
            self._spin(0.1)
            if self._states:
                last = self._states[-1]
                if last.mode == mode and (state is None or last.state == state):
                    return last
        raise AssertionError(
            f'({mode}, {state}) が {timeout}s 来ない。最新: {self._cur()}')

    def _stays(self, mode, state, duration):
        deadline = time.time() + duration
        while time.time() < deadline:
            self._spin(0.1)
            if self._cur() != (mode, state):
                return False
        return True

    def _points(self):
        self._spin(0.6)
        assert self._status, '/route/status を 1 件も受信していない'
        return int(self._status[-1].points)

    def _drive(self, steps=25, dx=_DRIVE_DX_M):
        for _ in range(steps):
            self.fake.x += dx
            self._odom_x = self.fake.x
            time.sleep(_DRIVE_STEP_S)
            self._spin(_DRIVE_STEP_S)

    def _wait_behavior(self, pred, timeout, what, since=0):
        deadline = time.time() + timeout
        while time.time() < deadline:
            self._spin(0.1)
            hit = [c for c in self._behavior[since:] if pred(c)]
            if hit:
                return hit[-1]
        raise AssertionError(f'{what} を満たす /cmd_vel_behavior が来ない')

    def _to_idle(self):
        self._spin(1.0)
        if not self._states or self._cur() == ('INIT', 'CHECK'):
            self._publish_event('evt.link_ok', 'connectivity_checker')
        for _ in range(6):
            mode, state = self._cur()
            if mode not in ('TEACH_MANUAL', 'TEACH_FOLLOW'):
                break
            if state in ('SAVING', 'SAVING_EXIT'):
                self._spin(1.0)
            elif state == 'FINISH':
                self._trigger('ui.discard')
            else:
                self._trigger('ui.finish')
            self._spin(0.6)
        self._wait_state('IDLE', 'NONE')

    def _enter_teach(self):
        self._to_idle()
        res = self._trigger('ui.enter_mode', {'mode': 'TEACH_FOLLOW'})
        assert res.accepted, f'TEACH_FOLLOW に入れない: {res.reject_reason_key}'
        self._wait_state('TEACH_FOLLOW', 'ROUTE_SEL')

    def _select_target(self, index=0):
        res = self._trigger('ui.select_target', {'index': index})
        assert res.accepted, f'select_target が拒否された: {res.reject_reason_key}'

    def _start_recording(self, rid):
        """ROUTE_SEL・選択済みから「開始」して REC で前進し始めるまで。"""
        res = self._trigger('ui.route_select', {'new': True, 'id': rid})
        assert res.accepted, f'記録開始できない: {res.reject_reason_key}'
        self._wait_state('TEACH_FOLLOW', 'REC')
        self._wait_behavior(lambda c: c.linear.x > 0.02, 8.0, 'REC 前進')

    # ── 1. 対象未選択では開始できない ─────────────────────
    def test_1_route_select_without_target_rejected(self):
        self._enter_teach()
        assert self._selected == -1
        res = self._trigger('ui.route_select', {'new': True, 'id': 'follow_tf_1'})
        assert not res.accepted and res.reject_reason_key == 'no_target_selected', \
            f'対象なし開始が拒否されていない: accepted={res.accepted} reason={res.reject_reason_key}'
        marker = len(self._behavior)
        self._spin(1.0)
        assert self._cur() == ('TEACH_FOLLOW', 'ROUTE_SEL'), \
            f'拒否されたのに状態が変わった: {self._cur()}'
        assert all(c.linear.x == 0.0 for c in self._behavior[marker:]), \
            '対象なしで前進した'

    # ── 2. 向く→開始→前進・記録 ──────────────────────────
    def test_2_confirm_rotates_only_then_rec_moves(self):
        self._enter_teach()
        self._selected = 0
        self._spin(0.5)
        self._person_xy = (1.0, 1.0)
        self._select_target(0)
        res = self._trigger('ui.confirm')
        assert res.accepted, f'「向く」が拒否された: {res.reject_reason_key}'
        self._wait_state('TEACH_FOLLOW', 'CONFIRM')
        marker = len(self._behavior)
        self._spin(1.5)
        window = self._behavior[marker:]
        assert window, 'CONFIRM で /cmd_vel_behavior が来ない'
        assert all(c.linear.x == 0.0 for c in window), \
            'CONFIRM で前進した（旋回だけのはず）'
        assert any(abs(c.angular.z) > 0.02 for c in window), \
            'CONFIRM で旋回していない'
        # 人を正面へ移して開始 → REC で前進し、記録点が増える。
        self._person_xy = (2.0, 0.0)
        self._start_recording('follow_tf_2')
        points0 = self._points()
        self._drive()
        points1 = self._points()
        assert points1 > points0, f'記録中に点が増えない: {points0} → {points1}'

    # ── 3. 地図リセット中は走らない ───────────────────────
    def test_3_rec_waits_for_record_start(self):
        self.fake.release.clear()
        calls0 = self.fake.reset_calls
        self._enter_teach()
        self._selected = 0
        self._spin(0.5)
        res = self._trigger('ui.route_select', {'new': True, 'id': 'follow_tf_3'})
        assert res.accepted, f'記録開始できない: {res.reject_reason_key}'
        self._wait_state('TEACH_FOLLOW', 'REC')
        deadline = time.time() + 5.0
        while self.fake.reset_calls <= calls0 and time.time() < deadline:
            self._spin(0.1)
        assert self.fake.reset_calls > calls0, '地図リセットが始まっていない'
        marker = len(self._behavior)
        self._spin(2.0)
        assert self._cur() == ('TEACH_FOLLOW', 'REC')
        assert all(c.linear.x == 0.0 for c in self._behavior[marker:]), \
            '記録が始まる前に前進した（地図リセット中の走行）'
        # リセット完了 → 記録が始まり、前進する。
        self.fake.release.set()
        self._wait_behavior(lambda c: c.linear.x > 0.02, 8.0, 'リセット後の前進', since=marker)

    # ── 4. 見失い → 停止 → 選び直して再開 ────────────────
    def test_4_target_lost_pauses_then_reselect_resumes(self):
        self._enter_teach()
        self._selected = 0
        self._spin(0.5)
        self._start_recording('follow_tf_4')
        self._drive(15)
        points_rec = self._points()
        assert points_rec >= 2, f'記録が始まっていない: {points_rec}'
        # 見失い（bridge の evt.target_lost と is_lost の両方）。
        eff_marker = len(self._effects)
        self._is_lost = True
        self._selected = -1
        self._publish_event('evt.target_lost', 'person_tracker_bridge')
        self._wait_state('TEACH_FOLLOW', 'PAUSE')
        cleared = [e for e in self._effects[eff_marker:]
                   if e.name == 'clear_selection' and e.dest == 'person_tracker']
        assert cleared, '見失いで選択解除（clear_selection）の effect が出ていない'
        points_pause = self._points()
        assert points_pause >= points_rec, \
            f'見失いで記録点が減った: {points_rec} → {points_pause}'
        marker = len(self._behavior)
        self._spin(1.0)
        assert all(c.linear.x == 0.0 for c in self._behavior[marker:]), \
            'PAUSE でも前進し続けている'
        # 対象なしでは「再開」できない。
        res = self._trigger('ui.run')
        assert not res.accepted and res.reject_reason_key == 'no_target_selected', \
            f'対象なし再開が拒否されていない: accepted={res.accepted} reason={res.reject_reason_key}'
        assert self._cur() == ('TEACH_FOLLOW', 'PAUSE')
        # 選び直して再開 → 前進し、記録点が増える。選び直す人物は別の場所にいる
        # （左前方）ので、軌跡が破棄されていれば新しい人物へ向く旋回が出る。
        # 破棄されていないと古い軌跡のまま直進し、この旋回は出ない。
        self._is_lost = False
        self._selected = 0
        self._person_xy = (1.2, 1.6)
        self._spin(0.4)
        self._select_target(0)
        marker2 = len(self._behavior)
        res = self._trigger('ui.run')
        assert res.accepted, f'再開が拒否された: {res.reject_reason_key}'
        self._wait_state('TEACH_FOLLOW', 'REC')
        self._wait_behavior(lambda c: abs(c.angular.z) > 0.03, 8.0,
                            '選び直した人物への旋回', since=marker2)
        self._wait_behavior(lambda c: c.linear.x > 0.02, 8.0, '再開後の前進', since=marker2)
        self._drive(15)
        points2 = self._points()
        assert points2 > points_pause, \
            f'再開後に記録点が増えない: {points_pause} → {points2}'

    # ── 5. PAUSE→向く→一時停止→停止→PAUSE ───────────────
    def test_5_pause_confirm_pause_stop(self):
        self._enter_teach()
        self._selected = 0
        self._spin(0.5)
        self._start_recording('follow_tf_5')
        res = self._trigger('ui.stop')
        assert res.accepted, f'「停止」が拒否された: {res.reject_reason_key}'
        self._wait_state('TEACH_FOLLOW', 'PAUSE')
        points_pause = self._points()
        self._person_xy = (1.0, 1.0)
        res = self._trigger('ui.confirm')
        assert res.accepted, f'「向く」が拒否された: {res.reject_reason_key}'
        self._wait_state('TEACH_FOLLOW', 'CONFIRM_PAUSE')
        marker = len(self._behavior)
        self._spin(1.5)
        assert all(c.linear.x == 0.0 for c in self._behavior[marker:]), \
            'CONFIRM_PAUSE で前進した'
        assert self._points() == points_pause, \
            f'CONFIRM_PAUSE の間に記録点が増えた: {points_pause} → {self._points()}'
        res = self._trigger('ui.stop')
        assert res.accepted, f'CONFIRM_PAUSE の「停止」が拒否された: {res.reject_reason_key}'
        self._wait_state('TEACH_FOLLOW', 'PAUSE')
        assert self._points() == points_pause, '停止後に記録点が変わった'

    # ── 5b. CONFIRM でスティック → ROUTE_SEL ─────────────
    def test_5b_confirm_stick_goes_route_sel_not_pause(self):
        self._enter_teach()
        self._selected = 0
        self._spin(0.5)
        self._person_xy = (1.0, 1.0)
        self._select_target(0)
        res = self._trigger('ui.confirm')
        assert res.accepted, f'「向く」が拒否された: {res.reject_reason_key}'
        self._wait_state('TEACH_FOLLOW', 'CONFIRM')
        eff_marker = len(self._effects)
        res = self._trigger('ui.jog.hold')
        assert res.accepted, f'スティックが拒否された: {res.reject_reason_key}'
        self._wait_state('TEACH_FOLLOW', 'ROUTE_SEL')
        self._spin(1.0)
        assert self._cur() == ('TEACH_FOLLOW', 'ROUTE_SEL'), \
            f'CONFIRM のスティックで PAUSE になった: {self._cur()}'
        assert not any(e.name == 'face_target' for e in self._effects[eff_marker:]), \
            'CONFIRM→ROUTE_SEL で face_target が出た'

    # ── 6. 保存 ──────────────────────────────────────────
    def test_6_save_stops_and_writes_route(self):
        self._enter_teach()
        self._selected = 0
        self._spin(0.5)
        self._start_recording('follow_tf_6')
        self._drive(10)
        res = self._trigger('ui.save')
        assert res.accepted, f'「保存」が拒否された: {res.reject_reason_key}'
        self._wait_state('TEACH_FOLLOW', 'SAVED', timeout=10.0)
        assert os.path.exists(os.path.join(ROUTES_DIR, 'follow_tf_6.json')), \
            '保存したのに経路ファイルができない'
        marker = len(self._behavior)
        self._spin(1.0)
        assert all(c.linear.x == 0.0 for c in self._behavior[marker:]), \
            'SAVED でも前進している'


    # ── 7. evt なしで見失い → PAUSE・evt は合計 1 回・見え直しても出ない ──
    def test_7_lost_without_event_pauses_once_and_stays(self):
        # #61/#62: REC 中に is_lost=True を流し続けるだけで、evt.target_lost は
        # 試験側からは出さない。follow_runner の保険で PAUSE へ移り、
        # 見失ったままの間 evt は合計 1 回で、見え直しても走り出さない。
        self._enter_teach()
        self._selected = 0
        self._spin(0.5)
        self._start_recording('follow_tf_7')
        self._drive(10)
        ev_marker = len(self._events)
        self._is_lost = True
        self._selected = -1
        # evt.target_lost は誰も出さない（_publish_event を呼ばない）。
        self._wait_state('TEACH_FOLLOW', 'PAUSE', timeout=10.0)
        self._spin(1.5)
        lost = [e for e in self._events[ev_marker:]
                if e.event == 'evt.target_lost' and e.source_node == 'follow_runner']
        assert len(lost) == 1, \
            f'見失ったままの PAUSE で evt.target_lost が {len(lost)} 回（合計 1 回のはず）'
        assert self._cur() == ('TEACH_FOLLOW', 'PAUSE')
        # 見え直しても、選び直して「開始」し直していないので走り出さない。
        beh_marker = len(self._behavior)
        self._is_lost = False
        self._selected = 0
        self._spin(2.0)
        assert self._cur() == ('TEACH_FOLLOW', 'PAUSE'), \
            f'見え直したら PAUSE を抜けた: {self._cur()}'
        assert all(c.linear.x == 0.0 for c in self._behavior[beh_marker:]), \
            '見え直しただけで前進した（選び直していない）'


if __name__ == '__main__':
    unittest.main()
