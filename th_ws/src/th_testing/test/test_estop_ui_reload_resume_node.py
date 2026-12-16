"""
test_estop_ui_reload_resume_node.py — #64 の launch_testing。

非常停止中に画面を読み込み直すと `/safety/estop_ui` の true が止まり、
safety_monitor が UI_DISCONNECTED（RECOVERABLE）を立てる（ラッチは保つ）。
解除の false を 1 回送るだけでは UI_DISCONNECTED の解消より先に
state_manager が ui.estop.release を判定するため、従来は C-09 が偽に
なり押下前のモードを捨てて IDLE に落ちていた（読み込み直しなしでは戻る）。

本物の state_manager と本物の safety_monitor を起動し、本番と同じ順序で
縛る: MANUAL/RUN → estop_ui=true を流し続ける → 止めて UI_DISCONNECTED を
立てる → false を 1 回 → ESTOP のまま（prev は MANUAL）→ ui.resume_yes で
MANUAL/PAUSE。

お手本は test_estop_init_link_resume_node.py と test_fault_aggregate_node.py。
生成 yaml を先に渡してから dict で上書きする。関係ないフォルトが立たない
よう、scan / wheel_feedback / limiter_status / estop_hw は試験から流し続ける。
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
from sensor_msgs.msg import LaserScan
from std_msgs.msg import Bool, String
from th_system_msgs.msg import (ActiveFaults, FaultStatus, LimiterStatus,
                                StateEvent, SystemState, WheelFeedback)
from th_system_msgs.srv import UiTrigger

JOG_LEASE_MS = 300
LINK_WAIT_TIMEOUT_MS = 60_000
UI_ACTIVE_WINDOW_S = 5
SCREEN_STALE_MS = 60_000

_WS_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..'))


def _generated_yaml(node: str) -> str:
    for d in (os.environ.get('TH_GENERATED_DIR', ''), '/root/th_data/generated',
              os.path.join(_WS_ROOT, 'data', 'generated')):
        path = os.path.join(d, f'{node}.yaml') if d else ''
        if path and os.path.exists(path):
            return path
    raise FileNotFoundError(f'生成 yaml {node}.yaml が見つからない')


@pytest.mark.launch_test
def generate_test_description():
    safety = launch_ros.actions.Node(
        package='th_safety',
        executable='safety_monitor',
        name='safety_monitor',
        parameters=[_generated_yaml('safety_monitor'), {
            'lidar_timeout_ms': 400,
            'esp32_timeout_ms': 400,
            'limiter_dead_ms': 1500,
            'critical_fault_hold_ms': 100,
            'check_period_ms': 50,
            'startup_grace_sec': 1,
            'enabled_targets': ['lidar', 'esp32', 'limiter'],
        }],
        output='screen',
    )
    state_manager = launch_ros.actions.Node(
        package='th_state',
        executable='state_manager.py',
        name='state_manager',
        parameters=[_generated_yaml('state_manager'), {
            'jog_lease_ms': JOG_LEASE_MS,
            'link_wait_timeout_ms': LINK_WAIT_TIMEOUT_MS,
            'ui_active_window_s': UI_ACTIVE_WINDOW_S,
            'screen_stale_ms': SCREEN_STALE_MS,
        }],
        output='screen',
    )
    return launch.LaunchDescription([
        safety,
        state_manager,
        launch_testing.actions.ReadyToTest(),
    ]), {'safety_monitor': safety, 'state_manager': state_manager}


_STATE_QOS = QoSProfile(
    depth=1,
    reliability=QoSReliabilityPolicy.RELIABLE,
    durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
    history=QoSHistoryPolicy.KEEP_LAST)


def _scan_msg(stamp):
    msg = LaserScan()
    msg.header.stamp = stamp
    msg.angle_min = -3.14
    msg.angle_max = 3.14
    msg.angle_increment = 0.01
    msg.range_min = 0.1
    msg.range_max = 12.0
    msg.ranges = [1.0] * 628
    return msg


class TestEstopUiReloadResumeNode(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        rclpy.init()

    @classmethod
    def tearDownClass(cls):
        rclpy.shutdown()

    def setUp(self):
        self.node = rclpy.create_node('test_estop_ui_reload_resume')
        self._state_history = []
        self.node.create_subscription(
            SystemState, '/system/state', self._state_history.append, _STATE_QOS)
        self._fault_history = []
        self.node.create_subscription(
            FaultStatus, '/safety/fault', self._fault_history.append, 10)
        self._active_faults_history = []
        self.node.create_subscription(
            ActiveFaults, '/safety/active_faults',
            self._active_faults_history.append, _STATE_QOS)
        self._lock_history = []
        self.node.create_subscription(
            Bool, '/safety/fault_lock', self._lock_history.append, 10)

        self.pub_scan = self.node.create_publisher(LaserScan, '/scan', 10)
        self.pub_wf = self.node.create_publisher(WheelFeedback, '/esp32/wheel_feedback', 10)
        self.pub_limiter = self.node.create_publisher(LimiterStatus, '/safety/limiter_status', 10)
        self.pub_hw = self.node.create_publisher(Bool, '/safety/estop_hw', 10)
        self.pub_ui_estop = self.node.create_publisher(Bool, '/safety/estop_ui', 10)
        self.pub_jog = self.node.create_publisher(String, '/ui/jog_lease', 1)
        self.pub_event = self.node.create_publisher(StateEvent, '/system/event', 10)
        self.cli_trigger = self.node.create_client(UiTrigger, '/system/trigger')
        assert self.cli_trigger.wait_for_service(timeout_sec=10.0), \
            'state_manager が起動していない'

        self._timers = []
        self._heartbeat_timer = None
        self._jog_timer = None

    def tearDown(self):
        for t in self._timers:
            t.cancel()
            self.node.destroy_timer(t)
        if self._heartbeat_timer is not None:
            self._heartbeat_timer.cancel()
            self.node.destroy_timer(self._heartbeat_timer)
        self.node.destroy_node()

    # ── ヘルパー ──────────────────────────────────────────────
    def _spin(self, duration: float = 0.2):
        deadline = time.time() + duration
        while time.time() < deadline:
            rclpy.spin_once(self.node, timeout_sec=0.05)

    def _latest(self) -> SystemState:
        self._spin(0.2)
        assert self._state_history, '/system/state を1件も受信していない'
        return self._state_history[-1]

    def _wait_state(self, mode: str, state: str, timeout: float = 10.0) -> bool:
        deadline = time.time() + timeout
        while time.time() < deadline:
            self._spin(0.1)
            if self._state_history:
                cur = self._state_history[-1]
                if (cur.mode, cur.state) == (mode, state):
                    return True
        return False

    def _wait_until(self, pred, timeout: float, what: str) -> bool:
        deadline = time.time() + timeout
        while time.time() < deadline:
            self._spin(0.1)
            if pred():
                return True
        return False

    def _trigger(self, trigger: str, arg: dict = None):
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

    def _start_keepalive(self):
        """関係ないフォルトを立てないための入力（scan / wf / limiter / 物理ボタン）。"""
        def pub():
            self.pub_scan.publish(_scan_msg(self.node.get_clock().now().to_msg()))
            self.pub_wf.publish(WheelFeedback())
            self.pub_limiter.publish(LimiterStatus(alive=True, action='PASS'))
            self.pub_hw.publish(Bool(data=False))
        pub()
        self._timers.append(self.node.create_timer(0.1, pub))

    def _start_jog(self):
        def pub():
            self.pub_jog.publish(String(data='test'))
        pub()
        timer = self.node.create_timer(0.1, pub)
        self._timers.append(timer)
        self._jog_timer = timer

    def _stop_jog(self):
        """ジョグから手を離す（/ui/jog_lease を流し続けるのを止める）。

        流し続けると「戻る」で MANUAL/PAUSE に戻った直後に RUN へ入ってしまい、
        PAUSE に留まることを縛れない（Docker での失敗の原因）。"""
        timer = getattr(self, '_jog_timer', None)
        if timer is not None:
            timer.cancel()
            self.node.destroy_timer(timer)
            if timer in self._timers:
                self._timers.remove(timer)
            self._jog_timer = None

    def _start_ui_heartbeat(self):
        """画面が非常停止中に送り続ける true（2 Hz）。"""
        self.pub_ui_estop.publish(Bool(data=True))
        self._heartbeat_timer = self.node.create_timer(
            0.5, lambda: self.pub_ui_estop.publish(Bool(data=True)))

    def _stop_ui_heartbeat(self):
        """画面の読み込み直し：送るのを止める（ラッチは safety_monitor 側に残る）。"""
        if self._heartbeat_timer is not None:
            self._heartbeat_timer.cancel()
            self.node.destroy_timer(self._heartbeat_timer)
            self._heartbeat_timer = None

    # ── 本体 ──────────────────────────────────────────────
    def test_release_after_reload_returns_to_manual_pause(self):
        self._start_keepalive()
        assert self._wait_state('INIT', 'CHECK'), '起動直後が INIT/CHECK ではない'

        # 疎通 OK → IDLE。フォルトが全部解けたあとでないと入口が拒否されるため、
        # /safety/fault_lock が false に安定するのを待ってから MANUAL に入る。
        self._publish_event('evt.link_ok')
        assert self._wait_state('IDLE', 'NONE'), 'IDLE に進まない'
        assert self._wait_until(
            lambda: bool(self._lock_history) and self._lock_history[-1].data is False,
            10.0, 'fault_lock'), '起動直後のフォルトが解けない（入力が届いていない）'
        self._spin(1.0)

        res = self._trigger('ui.enter_mode', {'mode': 'MANUAL'})
        assert res.accepted, f'MANUAL に入れない: {res.reject_reason_key}'
        self._start_jog()
        assert self._wait_state('MANUAL', 'RUN'), 'MANUAL/RUN に入らない'

        # 画面の非常停止：true を送り続ける → ESTOP（prev は MANUAL/RUN）。
        self._start_ui_heartbeat()
        assert self._wait_state('ESTOP', 'NONE'), 'UI 非常停止で ESTOP に入らない'
        snap = self._latest()
        assert (snap.prev_mode, snap.prev_state) == ('MANUAL', 'RUN'), \
            f'押下前がラッチされていない: {snap.prev_mode}/{snap.prev_state}'
        self._spin(1.0)  # ラッチが確立し、心拍で UI_DISCONNECTED が立たない間

        # ジョグから手を離す。このあと jog_lease_ms を過ぎてから解除するため、
        # リース切れ（jog_active=false）が済んでから次の段階へ進む。
        self._stop_jog()
        self._spin(JOG_LEASE_MS / 1000.0 + 0.7)

        # 画面を読み込み直す：true を止める → UI_DISCONNECTED が立つ（ラッチは保つ）。
        self._stop_ui_heartbeat()
        assert self._wait_until(
            lambda: any(f.active and f.fault_type == 'UI_DISCONNECTED'
                        for f in self._fault_history),
            10.0, 'UI_DISCONNECTED'), \
            '心拍停止後に UI_DISCONNECTED が立たなかった'
        assert self._wait_until(
            lambda: bool(self._active_faults_history)
            and 'UI_DISCONNECTED' in self._active_faults_history[-1].types,
            5.0, 'active_faults'), \
            f'/safety/active_faults に UI_DISCONNECTED が無い: ' \
            f'{[a.types for a in self._active_faults_history[-3:]]}'
        assert self._latest().mode == 'ESTOP', 'UI_DISCONNECTED で ESTOP を離れた'

        # 解除の false を 1 回だけ送る（読み込み直した画面の「解除する」→「確認」）。
        # UI_DISCONNECTED の解消（/safety/fault の active=false）より先に
        # ui.estop.release が判定されても C-09 で残らなければならない（#64）。
        self.pub_ui_estop.publish(Bool(data=False))
        self._spin(1.5)
        snap = self._latest()
        assert (snap.mode, snap.state) == ('ESTOP', 'NONE'), \
            f'解除後に ESTOP を離れた（押下前へ戻れない）: {snap.mode}/{snap.state}'
        assert snap.prev_mode == 'MANUAL', \
            f'解除で prev_mode が捨てられた（IDLE へ落ちたはず）: {snap.prev_mode}'

        # 「戻る」→ MANUAL/PAUSE（勝手に RUN には戻らない）。
        res = None
        deadline = time.time() + 5.0
        while time.time() < deadline:
            res = self._trigger('ui.resume_yes')
            if res.accepted:
                break
            self._spin(0.3)
        assert res is not None and res.accepted, \
            f'「戻る」が拒否された: {res.reject_reason_key if res else None}'
        assert self._wait_state('MANUAL', 'PAUSE'), \
            '「戻る」で MANUAL/PAUSE に戻らない（#64）'
        # 勝手に RUN へ戻らないことまで見る（ジョグは止めてある）。
        pause_idx = len(self._state_history) - 1
        self._spin(1.0)
        snap = self._latest()
        assert (snap.mode, snap.state) == ('MANUAL', 'PAUSE'), \
            f'「戻る」のあと PAUSE に留まらない: {snap.mode}/{snap.state}'
        assert not any((s.mode, s.state) == ('MANUAL', 'RUN')
                       for s in self._state_history[pause_idx:]), \
            '「戻る」のあと勝手に RUN へ戻った'
