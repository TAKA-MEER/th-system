"""
test_working_at_home_node.py
============================
2026-12-07（F-66）— 「測定機能へ」を盤前以外でも使えるようにする停止命令を、
本物の `state_manager`＋`measure_link`＋`obstacle_limiter`＋`safety_monitor`＋
`measure_clearance`（＋`measure_adjuster`・`twist_mux`・`lidar_filter`）で縛る試験。
正本は docs/plan/spec/Spec-modes.md（SM-3.1.2-148・-149・-150）と
docs/plan/spec/Spec-onsite.md §7.2。

起動は「生成 yaml を先に渡す」本番の経路（`obstacle_limiter` は既定と違う
上限値にして取り違えを数値で分かるようにした。test_working_stop_node.py と
同じ流儀）。`/cmd_vel_muxed` や `/measure/corner_status` は試験側で偽らない。

  a. `AT_HOME`/`IDLE_H` で「測定機能へ」→ `WORKING`、
     **`safety_monitor` が `STATE_INCONSISTENT` を出さず ESTOP にならない**、
     `meas.done` → `IDLE_H`、`/measure/status.working` true → false
  b. `AT_HOME`/`WORKING` でジョグ（本物の画面と同じ `/ui/active_screen` S-21・
     `/ui/jog_lease`・`/cmd_vel_muxed` 等）→ 拒否、`/cmd_vel` 0 のまま。
     `IDLE_H` なら同じ入力で動く
  c. `AT_HOME`/`WORKING` で測定機能の旋回 → `ADJUST`、`/cmd_vel` の角速度が
     `v_jog_panel` 由来の上限以下で出る、終わって `WORKING`
  d. `AT_HOME`/`WORKING` で UI 非常停止 → 解除 → W-1 が送るのと同じ event で
     `AT_HOME`/`WORKING`
  e. `PANEL_NAV`/`PAUSE` で「測定機能へ」→ `AT_HOME`/`WORKING`。
     `PANEL_NAV`/`NAV` では拒否され状態が変わらない
  f. `AT_HOME`/`WORKING` で腕の範囲の確認に答える（`state_not_accepting`
     にならない）

注意（launch_testing の挙動）: ノードはファイル単位で共有されるため、
メソッド同士の状態に頼らない（各メソッドが自分の前提を作る）。
"""
import json
import math
import os
import sys
import tempfile
import time
import unittest

import pytest
import rclpy
from geometry_msgs.msg import Pose, Twist
from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
                        QoSReliabilityPolicy, qos_profile_sensor_data)
from sensor_msgs.msg import LaserScan
from std_msgs.msg import Bool, String

import launch
import launch_ros.actions
import launch_testing
import launch_testing.actions

from th_system_msgs.msg import (ActiveScreen, FaultStatus, LimiterStatus,
                                MeasureHeartbeat, MeasureResult, MeasureStatus,
                                Pin, PinList, StateEvent, SystemState)
from th_system_msgs.srv import (CheckArmClearance, MeasureCommand, UiTrigger)

# params_generation の取り込み（test_adjust_node.py と同じ流儀）。
_THIS_DIR = os.path.dirname(__file__)
_LAUNCH_DIR = os.path.abspath(os.path.join(
    _THIS_DIR, '..', '..', 'th_bringup', 'launch'))
if _LAUNCH_DIR not in sys.path:
    sys.path.insert(0, _LAUNCH_DIR)
import params_generation as pg  # noqa: E402

_GEN_DIR = None


def _generated_yaml(name):
    global _GEN_DIR
    if _GEN_DIR is None:
        _GEN_DIR = tempfile.mkdtemp(prefix='working_at_home_test_gen_')
        out_dir = os.path.join(_GEN_DIR, 'generated')
        pg.run_generation(
            stage=4, sim=False, nodes=list(pg.REGISTRY_NODES), out_dir=out_dir,
            registry_path=os.path.join(
                _THIS_DIR, '..', '..', 'th_params', 'config', 'registry.yaml'),
            calib_dir=os.path.join(_GEN_DIR, 'no_calib'),
            overrides_path=os.path.join(_GEN_DIR, 'no_overrides.yaml'))
    return os.path.join(_GEN_DIR, 'generated', name)


V_SLOW = 0.35
V_JOG_PANEL = 0.12
W_MAX = 0.6
CMD_LINEAR_X = 0.8
FAR_M = 30.0
N_BEAMS = 360
PUB_HZ = 20.0

_LATCHED = QoSProfile(
    depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
    durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
    history=QoSHistoryPolicy.KEEP_LAST)


@pytest.mark.launch_test
def generate_test_description():
    tf = launch_ros.actions.Node(
        package='tf2_ros', executable='static_transform_publisher', name='laser_tf',
        arguments=['0', '0', '0', '0', '0', '0', 'base_link', 'laser_link'],
        output='screen')
    state_manager = launch_ros.actions.Node(
        package='th_state', executable='state_manager.py', name='state_manager',
        parameters=[_generated_yaml('state_manager.yaml')],
        output='screen')
    measure_link = launch_ros.actions.Node(
        package='th_measure', executable='measure_link.py', name='measure_link',
        parameters=[_generated_yaml('measure_link.yaml')],
        output='screen')
    measure_clearance = launch_ros.actions.Node(
        package='th_measure', executable='measure_clearance.py',
        name='measure_clearance',
        parameters=[_generated_yaml('measure_clearance.yaml')],
        output='screen')
    measure_adjuster = launch_ros.actions.Node(
        package='th_measure', executable='measure_adjuster.py',
        name='measure_adjuster',
        parameters=[_generated_yaml('measure_adjuster.yaml')],
        output='screen')
    limiter = launch_ros.actions.Node(
        package='th_safety', executable='obstacle_limiter', name='obstacle_limiter',
        parameters=[{
            'v_max': 1.0, 'v_slow': V_SLOW, 'v_jog_panel': V_JOG_PANEL,
            'v_reverse': 0.25, 'obstacle_min_points': 1, 'w_max': W_MAX,
        }],
        output='screen')
    safety = launch_ros.actions.Node(
        package='th_safety', executable='safety_monitor', name='safety_monitor',
        parameters=[_generated_yaml('safety_monitor.yaml'), {
            'check_period_ms': 50, 'startup_grace_sec': 1,
            # hold=0 では HoldTimer が無条件 true を返す（update は held(0) >= hold(0)）ため、
            # チェック開始直後から重大フォルトが立ちっぱなしになる。100ms にする。
            'critical_fault_hold_ms': 100,
            'enabled_targets': ['state'],
        }],
        output='screen')
    twist_mux = launch_ros.actions.Node(
        package='twist_mux', executable='twist_mux', name='twist_mux',
        parameters=[{
            'topics': {
                'behavior': {'topic': '/cmd_vel_behavior', 'timeout': 0.5,
                             'priority': 20},
                'nav': {'topic': '/cmd_vel_nav', 'timeout': 0.5, 'priority': 10},
                'manual_joy': {'topic': '/cmd_vel_manual', 'timeout': 1.0,
                               'priority': 30},
            },
            'locks': {
                'estop': {'topic': '/safety/estop', 'timeout': 0.5,
                          'priority': 255},
                'fault': {'topic': '/safety/fault_lock', 'timeout': 0.5,
                          'priority': 254},
            },
        }],
        remappings=[('cmd_vel_out', '/cmd_vel_muxed')],
        output='screen')
    lidar_filter = launch_ros.actions.Node(
        package='th_perception', executable='lidar_filter.py', name='lidar_filter',
        parameters=[os.path.join(
            _LAUNCH_DIR, 'config', 'perception_params.yaml'),
            _generated_yaml('lidar_filter.yaml')],
        output='screen')
    return launch.LaunchDescription([
        tf, lidar_filter, state_manager, measure_link, measure_clearance,
        measure_adjuster, limiter, safety, twist_mux,
        launch_testing.actions.ReadyToTest(),
    ]), {}


class TestWorkingAtHomeNode(unittest.TestCase):

    _cid = 0

    @classmethod
    def setUpClass(cls):
        rclpy.init()

    @classmethod
    def tearDownClass(cls):
        rclpy.shutdown()

    def setUp(self):
        n = self.node = rclpy.create_node('test_working_at_home_client')
        self._states = []
        self._statuses = []
        self._results = []
        self._cmd_vel = []
        self._faults = []
        self.status = None
        n.create_subscription(SystemState, '/system/state', self._states.append, _LATCHED)
        n.create_subscription(MeasureStatus, '/measure/status',
                              self._statuses.append, _LATCHED)
        n.create_subscription(MeasureResult, '/measure/result',
                              self._results.append, 20)
        n.create_subscription(Twist, '/cmd_vel', self._on_cmd_vel, 10)
        n.create_subscription(LimiterStatus, '/safety/limiter_status',
                              lambda m: setattr(self, 'status', m),
                              qos_profile_sensor_data)
        n.create_subscription(FaultStatus, '/safety/fault',
                              lambda m: self._faults.append(m), 5)
        self._last_cmd = None
        self._last_int_t = None
        self._px = self._py = self._yaw = 0.0
        self.pub_event = n.create_publisher(StateEvent, '/system/event', 10)
        self.pub_pins = n.create_publisher(PinList, '/onsite/pins', _LATCHED)
        self.pub_estop_ui = n.create_publisher(Bool, '/safety/estop_ui', 10)
        self.pub_estop_hw = n.create_publisher(Bool, '/safety/estop_hw', 10)
        self.pub_screen = n.create_publisher(ActiveScreen, '/ui/active_screen', 5)
        self.pub_jog = n.create_publisher(String, '/ui/jog_lease', 1)
        self.pub_panel = n.create_publisher(String, '/ui/manual_panel', 1)
        self.pub_muxed = n.create_publisher(Twist, '/cmd_vel_muxed', 1)
        self.pub_manual = n.create_publisher(Twist, '/cmd_vel_manual', 1)
        self.pub_scan = n.create_publisher(LaserScan, '/scan', qos_profile_sensor_data)
        self.pub_estop = n.create_publisher(Bool, '/safety/estop', 1)
        self.pub_lock = n.create_publisher(Bool, '/safety/fault_lock', 1)
        self.pub_hb = n.create_publisher(MeasureHeartbeat, '/measure/heartbeat', 10)
        from tf2_msgs.msg import TFMessage
        self.pub_tf = n.create_publisher(TFMessage, '/tf', 10)
        from nav_msgs.msg import OccupancyGrid
        self.pub_costmap = n.create_publisher(
            OccupancyGrid, '/local_costmap/costmap', _LATCHED)
        self._hb_version = "1"
        self._hb_seq = 0
        self._hb_timer = n.create_timer(0.2, self._publish_hb)
        self.cli_measure = n.create_client(MeasureCommand, '/measure/command')
        self.cli_trigger = n.create_client(UiTrigger, '/system/trigger')
        self.cli_arm = n.create_client(CheckArmClearance, '/measure/check_arm_clearance')
        assert self.cli_measure.wait_for_service(timeout_sec=10.0)
        assert self.cli_trigger.wait_for_service(timeout_sec=10.0)
        assert self.cli_arm.wait_for_service(timeout_sec=10.0)
        self.jog = False
        self._pub_timer = n.create_timer(1.0 / PUB_HZ, self._publish)
        self._spin(0.5)
        self._drive_to_idle()

    def tearDown(self):
        self._hb_version = None
        for timer in (self._hb_timer, self._pub_timer):
            if timer is not None:
                timer.cancel()
                self.node.destroy_timer(timer)
        self._hb_timer = self._pub_timer = None
        self.node.destroy_node()

    # ── /cmd_vel の積分（閉ループ）──────────────────────────────
    def _on_cmd_vel(self, msg):
        self._cmd_vel.append(msg)
        self._last_cmd = msg

    def _integrate(self):
        if self._last_cmd is None:
            return
        now = time.monotonic()
        if self._last_int_t is not None:
            dt = min(0.2, max(0.0, now - self._last_int_t))
            self._yaw += self._last_cmd.angular.z * dt
            self._px += self._last_cmd.linear.x * math.cos(self._yaw) * dt
            self._py += self._last_cmd.linear.x * math.sin(self._yaw) * dt
        self._last_int_t = now

    def _publish_tf(self):
        from geometry_msgs.msg import TransformStamped
        from tf2_msgs.msg import TFMessage
        stamp = self.node.get_clock().now().to_msg()
        transforms = []
        t = TransformStamped()
        t.header.stamp = stamp
        t.header.frame_id = 'odom'
        t.child_frame_id = 'base_link'
        t.transform.translation.x = self._px
        t.transform.translation.y = self._py
        t.transform.rotation.w = math.cos(self._yaw / 2.0)
        t.transform.rotation.z = math.sin(self._yaw / 2.0)
        transforms.append(t)
        t2 = TransformStamped()
        t2.header.stamp = stamp
        t2.header.frame_id = 'map'
        t2.child_frame_id = 'odom'
        t2.transform.rotation.w = 1.0
        transforms.append(t2)
        msg = TFMessage()
        msg.transforms = transforms
        self.pub_tf.publish(msg)

    # ── 入力（実機と同じトピック・型）──────────────────────────
    def _publish(self):
        self._integrate()
        # test_c の ADJUST 相では出さない: twist_mux は manual(30) > behavior(20) のため
        # 常時 0.8 を出すと measure_adjuster の旋回が mux を通らなくなる。
        if getattr(self, '_drive_cmd', True):
            cmd = Twist()
            cmd.linear.x = CMD_LINEAR_X
            self.pub_muxed.publish(cmd)
            self.pub_manual.publish(cmd)
        scan = LaserScan()
        scan.header.stamp = self.node.get_clock().now().to_msg()
        scan.header.frame_id = 'laser_link'
        scan.angle_min = -math.pi
        scan.angle_increment = 2.0 * math.pi / N_BEAMS
        scan.angle_max = scan.angle_min + scan.angle_increment * (N_BEAMS - 1)
        scan.range_min = 0.05
        scan.range_max = 40.0
        scan.ranges = [FAR_M] * N_BEAMS
        self.pub_scan.publish(scan)
        self.pub_estop.publish(Bool(data=False))
        self.pub_lock.publish(Bool(data=False))
        from nav_msgs.msg import OccupancyGrid
        m = OccupancyGrid()
        m.header.frame_id = 'map'
        m.info.resolution = 0.05
        m.info.width = 40
        m.info.height = 40
        m.info.origin.position.x = -1.0
        m.info.origin.position.y = -1.0
        m.info.origin.orientation.w = 1.0
        m.data = [0] * (40 * 40)
        self.pub_costmap.publish(m)
        # 本物の画面（S-21）を開いている端末が居る＝画面由来の上限は v_slow。
        self.pub_screen.publish(ActiveScreen(
            screen_id='S-21', client_id='tablet-working-at-home-test',
            interacting=True,
            last_input=self.node.get_clock().now().to_msg()))
        if self.jog:
            self.pub_jog.publish(String(data='working-at-home-test'))
            self.pub_panel.publish(String(data='working-at-home-test'))
        self._publish_tf()

    def _publish_hb(self):
        if self._hb_version is None:
            return
        self._hb_seq += 1
        msg = MeasureHeartbeat()
        msg.header.stamp = self.node.get_clock().now().to_msg()
        msg.interface_version = self._hb_version
        msg.sender = 'fk-system'
        msg.seq = self._hb_seq
        self.pub_hb.publish(msg)

    # ── ヘルパー ──
    def _spin(self, duration=0.2):
        end = time.time() + duration
        while time.time() < end:
            rclpy.spin_once(self.node, timeout_sec=0.05)

    def _call_trigger(self, trigger, arg=''):
        req = UiTrigger.Request()
        req.trigger = trigger
        req.arg_json = json.dumps(arg) if arg else ''
        req.requester = 'test'
        fut = self.cli_trigger.call_async(req)
        rclpy.spin_until_future_complete(self.node, fut, timeout_sec=5.0)
        assert fut.done(), f'/system/trigger が返らない: {trigger}'
        return fut.result()

    def _next_cid(self):
        type(self)._cid += 1
        return f"wah-{type(self)._cid}"

    def _call_measure(self, command, command_id=None, angle=0.0):
        req = MeasureCommand.Request()
        req.command_id = self._next_cid() if command_id is None else command_id
        req.command = command
        req.angle_rad = float(angle)
        fut = self.cli_measure.call_async(req)
        deadline = time.time() + 5.0
        while not fut.done() and time.time() < deadline:
            rclpy.spin_once(self.node, timeout_sec=0.05)
        assert fut.done(), f'/measure/command が返らない: {command}'
        return fut.result()

    def _latest_state(self):
        self._spin(0.2)
        assert self._states, '/system/state を受信していない'
        return self._states[-1]

    def _latest_status(self):
        self._spin(0.2)
        assert self._statuses, '/measure/status を受信していない'
        return self._statuses[-1]

    def _wait_mode_state(self, mode, state, timeout=10.0):
        end = time.time() + timeout
        while time.time() < end:
            self._spin(0.1)
            if self._states and (self._states[-1].mode, self._states[-1].state) == (mode, state):
                return True
        return False

    def _wait_status_working(self, want, timeout=10.0):
        end = time.time() + timeout
        while time.time() < end:
            self._spin(0.1)
            if self._statuses and self._statuses[-1].working == want:
                return True
        return False

    def _wait_status_link_ok(self, want, timeout=10.0):
        end = time.time() + timeout
        while time.time() < end:
            self._spin(0.1)
            if self._statuses and self._statuses[-1].link_ok == want:
                return True
        return False

    def _drive_to_idle(self):
        """起動直後の INIT/CHECK から IDLE へ出す（connectivity_checker の代役）。"""
        self.pub_estop_hw.publish(Bool(data=False))
        self.pub_estop_ui.publish(Bool(data=False))
        self._spin(0.3)
        if not self._states or self._states[-1].mode != 'INIT':
            return
        deadline = time.time() + 8.0
        while time.time() < deadline:
            msg = StateEvent()
            msg.header.stamp = self.node.get_clock().now().to_msg()
            msg.event = 'evt.link_ok'
            msg.source_node = 'connectivity_checker'
            msg.arg_json = '{}'
            self.pub_event.publish(msg)
            self._spin(0.3)
            if self._states and self._states[-1].mode == 'IDLE':
                return
        assert self._states and self._states[-1].mode == 'IDLE', \
            (self._states[-1].mode, self._states[-1].state) if self._states else 'no state'

    def _event(self, name):
        msg = StateEvent()
        msg.header.stamp = self.node.get_clock().now().to_msg()
        msg.event = name
        msg.source_node = 'test'
        msg.arg_json = '{}'
        self.pub_event.publish(msg)

    def _ensure_idle(self):
        """前の試験の残りを IDLE に戻す（ESTOP・CARRY を含む）。"""
        self.jog = False
        self._spin(0.3)
        st = self._latest_state()
        if (st.mode, st.state) == ('IDLE', 'NONE'):
            return
        if st.mode == 'ESTOP':
            self.pub_estop_ui.publish(Bool(data=False))
            self._spin(0.3)
            self._call_trigger('ui.resume_no')
        elif st.mode == 'CARRY':
            self.pub_estop_hw.publish(Bool(data=False))
            self._spin(0.3)
            self._call_trigger('ui.finish')
        else:
            self._call_trigger('ui.finish')
        assert self._wait_mode_state('IDLE', 'NONE'), \
            (self._states[-1].mode, self._states[-1].state)

    def _go_at_home(self):
        """IDLE → HOME_NAV → AT_HOME / IDLE_H。"""
        self._ensure_idle()
        assert self._wait_status_link_ok(True) is True, 'link_ok にならない'
        res = self._call_trigger('ui.goto', {'kind': 'HOME'})
        assert res.accepted, res.reject_reason_key
        assert self._wait_mode_state('HOME_NAV', 'NAV')
        self._event('evt.arrived')
        assert self._wait_mode_state('AT_HOME', 'IDLE_H')

    def _ensure_working(self):
        """自分の前提を作る: AT_HOME/WORKING（停止命令の間）。"""
        st = self._latest_state()
        if (st.mode, st.state) == ('AT_HOME', 'WORKING'):
            return
        self._go_at_home()
        res = self._call_trigger('ui.working')
        assert res.accepted, res.reject_reason_key
        assert self._wait_mode_state('AT_HOME', 'WORKING')
        assert self._latest_state().working is True

    def _no_state_inconsistent(self):
        return not any(
            f.active and f.fault_type == 'STATE_INCONSISTENT' for f in self._faults)

    # ── 試験 ──
    def test_a_at_home_working_without_state_inconsistent(self):
        """a. AT_HOME/IDLE_H で「測定機能へ」→ WORKING。
        safety_monitor が STATE_INCONSISTENT を出さず ESTOP にならない。
        meas.done → IDLE_H、/measure/status.working true → false。"""
        self._go_at_home()
        self._faults.clear()
        res = self._call_trigger('ui.working')
        assert res.accepted, res.reject_reason_key
        assert self._wait_mode_state('AT_HOME', 'WORKING')
        self._spin(1.5)
        st = self._latest_state()
        assert (st.mode, st.state) == ('AT_HOME', 'WORKING'), (st.mode, st.state)
        assert st.working is True
        assert self._no_state_inconsistent(), \
            [f.fault_type for f in self._faults if f.active]
        assert self._wait_status_working(True) is True
        cid = self._next_cid()
        res = self._call_measure('meas.done', command_id=cid)
        assert res.accepted is True, res.reject_reason
        assert (res.mode, res.state) == ('AT_HOME', 'IDLE_H'), (res.mode, res.state)
        assert self._wait_mode_state('AT_HOME', 'IDLE_H') is True
        assert self._wait_status_working(False) is True
        self._spin(0.5)
        done = [r for r in self._results if r.command_id == cid]
        assert len(done) == 1 and done[0].result == 'DONE', done
        assert self._latest_state().working is False

    def test_b_jog_rejected_in_at_home_working_but_moves_in_idle_h(self):
        """b. AT_HOME/WORKING のジョグは拒否、/cmd_vel 0。
        対照として IDLE_H では同じ入力で /cmd_vel が動く。"""
        self._ensure_working()
        self._cmd_vel.clear()
        self.jog = True
        self._spin(1.5)
        self.jog = False
        st = self._latest_state()
        assert (st.mode, st.state) == ('AT_HOME', 'WORKING'), (st.mode, st.state)
        assert st.last_reject_reason == 'working_in_progress', st.last_reject_reason
        assert st.jog_active is False
        assert self._cmd_vel and all(
            abs(m.linear.x) < 1e-9 and abs(m.angular.z) < 1e-9
            for m in self._cmd_vel), [m.linear.x for m in self._cmd_vel]

        # 対照: IDLE_H では同じ入力でジョグが通り、/cmd_vel が動く。
        res = self._call_trigger('ui.working')
        assert res.accepted, res.reject_reason_key
        assert self._wait_mode_state('AT_HOME', 'IDLE_H') is True
        self._cmd_vel.clear()
        self.jog = True
        assert self._wait_mode_state('AT_HOME', 'PAUSE') is True
        deadline = time.time() + 5.0
        moved = False
        while time.time() < deadline:
            self._spin(0.1)
            if self._cmd_vel and any(abs(m.linear.x) > 1e-3 for m in self._cmd_vel):
                moved = True
                break
        assert moved, '/cmd_vel が動かない（IDLE_H のジョグが通っていない）'
        st = self._latest_state()
        assert st.speed_limit == 'v_slow', st.speed_limit
        self.jog = False
        assert self._wait_mode_state('AT_HOME', 'IDLE_H', timeout=10.0) is True

    def test_c_at_home_adjust_rotates_under_jog_panel_cap(self):
        """c. AT_HOME/WORKING で meas.turn → ADJUST。/cmd_vel の角速度が
        v_jog_panel 由来の上限以下で出る。終わって WORKING。"""
        self._ensure_working()
        cid = self._next_cid()
        self._cmd_vel.clear()
        # 旋回が終わるまで mux 競合を避ける（終わったら残りの試験に影響しないよう戻す）。
        self._drive_cmd = False
        try:
            res = self._call_measure('meas.turn', command_id=cid, angle=1.57)
            assert res.accepted is True, res.reject_reason
            assert self._wait_mode_state('AT_HOME', 'ADJUST') is True
            st_adj = self._latest_state()
            # F-66: AT_HOME の ADJUST 上限は v_jog_panel（adjust_speed_limit）。
            assert st_adj.speed_limit == 'v_jog_panel', st_adj.speed_limit
            deadline = time.time() + 15.0
            while time.time() < deadline:
                self._spin(0.2)
                if (self._states and (self._states[-1].mode, self._states[-1].state)
                        == ('AT_HOME', 'WORKING')):
                    break
            st = self._latest_state()
            assert (st.mode, st.state) == ('AT_HOME', 'WORKING'), (st.mode, st.state)
            ang = [abs(m.angular.z) for m in self._cmd_vel if abs(m.angular.z) > 1e-9]
            assert ang, '/cmd_vel の角速度が出ていない'
            assert max(ang) <= W_MAX + 1e-9, max(ang)
            self._spin(0.5)
            done = [r for r in self._results if r.command_id == cid]
            assert len(done) == 1 and done[0].result == 'DONE', done
        finally:
            self._drive_cmd = True

    def test_d_ui_estop_returns_to_at_home_working_and_idle_h_contrast(self):
        """d. AT_HOME/WORKING で UI 非常停止 → working が true のまま → 解除 →
        W-1 の ui.resume_yes で AT_HOME/WORKING へ。IDLE_H から同じ手順なら IDLE_H へ。"""
        self._ensure_working()
        self.pub_estop_ui.publish(Bool(data=True))
        assert self._wait_mode_state('ESTOP', 'NONE') is True
        self._spin(0.5)
        st = self._latest_state()
        assert st.working is True, 'ESTOP の間 working が外れている'
        assert self._wait_status_working(True) is True
        self.pub_estop_ui.publish(Bool(data=False))
        self._spin(0.5)
        res = self._call_trigger('ui.resume_yes')
        assert res.accepted is True, res.reject_reason_key
        assert self._wait_mode_state('AT_HOME', 'WORKING') is True
        assert self._latest_state().working is True

        # 対照: IDLE_H から同じ手順 → IDLE_H。
        res = self._call_trigger('ui.working')
        assert res.accepted, res.reject_reason_key
        assert self._wait_mode_state('AT_HOME', 'IDLE_H') is True
        assert self._latest_state().working is False
        self.pub_estop_ui.publish(Bool(data=True))
        assert self._wait_mode_state('ESTOP', 'NONE') is True
        self._spin(0.5)
        assert self._latest_state().working is False
        self.pub_estop_ui.publish(Bool(data=False))
        self._spin(0.5)
        res = self._call_trigger('ui.resume_yes')
        assert res.accepted is True, res.reject_reason_key
        assert self._wait_mode_state('AT_HOME', 'IDLE_H') is True

    def test_e_pause_to_working_and_nav_rejected(self):
        """e. PANEL_NAV/PAUSE で「測定機能へ」→ AT_HOME/WORKING。
        PANEL_NAV/NAV では拒否され状態が変わらない。"""
        self._ensure_idle()
        self._hb_version = "1"
        assert self._wait_status_link_ok(True) is True
        pin = Pin(id='p1', name='panel', kind='PANEL', pose=Pose())
        self.pub_pins.publish(PinList(pins=[pin]))
        self._spin(0.4)
        res = self._call_trigger('ui.goto', {'kind': 'PANEL', 'pin_id': 'p1'})
        assert res.accepted, res.reject_reason_key
        assert self._wait_mode_state('PANEL_NAV', 'NAV')
        # NAV では拒否。
        res = self._call_trigger('ui.working')
        assert res.accepted is False, 'NAV で ui.working が通ってしまっている'
        assert res.reject_reason_key == 'measure_needs_stop', res.reject_reason_key
        st = self._latest_state()
        assert (st.mode, st.state) == ('PANEL_NAV', 'NAV'), (st.mode, st.state)
        # PAUSE に落としてから押す → AT_HOME/WORKING。
        res = self._call_trigger('ui.stop')
        assert res.accepted, res.reject_reason_key
        assert self._wait_mode_state('PANEL_NAV', 'PAUSE')
        res = self._call_trigger('ui.working')
        assert res.accepted, res.reject_reason_key
        assert self._wait_mode_state('AT_HOME', 'WORKING')
        assert self._latest_state().working is True

    def test_f_arm_clearance_accepted_in_at_home_working(self):
        """f. AT_HOME/WORKING で腕の範囲の確認に答える（state_not_accepting
        にならない）。"""
        self._ensure_working()
        from geometry_msgs.msg import Point32, Polygon
        req = CheckArmClearance.Request()
        region = Polygon()
        region.points = [Point32(x=0.2, y=0.3, z=0.0), Point32(x=0.4, y=0.3, z=0.0),
                         Point32(x=0.4, y=0.6, z=0.0), Point32(x=0.2, y=0.6, z=0.0)]
        req.region = region
        req.sides = ['LEFT']
        fut = self.cli_arm.call_async(req)
        rclpy.spin_until_future_complete(self.node, fut, timeout_sec=5.0)
        assert fut.done(), '/measure/check_arm_clearance が返らない'
        res = fut.result()
        assert res.accepted is True, res.reject_reason
        assert res.reject_reason != 'state_not_accepting', res.reject_reason


if __name__ == '__main__':
    unittest.main()
