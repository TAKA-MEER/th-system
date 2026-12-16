"""
test_follow_chain_node.py — FOLLOW の一連の流れ（WP-TRANSIT-03 D・E）の
launch_testing。本物の state_manager + follow_runner + twist_mux +
obstacle_limiter を生成 yaml 先渡しで起動し、次を本番の経路で縛る:

  FOLLOW に入る → 人物追跡が自動で true → OFF は拒否される →
  選択 → ui.confirm で /cmd_vel が旋回だけ（limiter が旋回を潰さない）→
  ui.run で前進 → ui.stop で 0 → ESTOP を挟んでも tracker_enabled は保たれる →
  IDLE に戻ると自動で false。

生成 yaml を先に渡してから dict で上書きする。rclpy 要＝ホスト除外
（CLAUDE.md の一覧に載せる）。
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
from geometry_msgs.msg import Point, Quaternion, Twist
from nav_msgs.msg import Odometry
from sensor_msgs.msg import LaserScan
from std_msgs.msg import Bool

import launch
import launch_ros.actions
import launch_testing
import launch_testing.actions
from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
                       QoSReliabilityPolicy, qos_profile_sensor_data)

from th_system_msgs.msg import (ActiveScreen, PersonTargets, StateEvent,
                                SystemState)
from th_system_msgs.srv import SetFlag, UiTrigger

_THIS_DIR = os.path.dirname(os.path.abspath(__file__))
_LAUNCH_DIR = os.path.join(_THIS_DIR, '..', '..', 'th_bringup', 'launch')
if _LAUNCH_DIR not in sys.path:
    sys.path.insert(0, _LAUNCH_DIR)
import params_generation as pg  # noqa: E402

_GEN_DIR = None


def _generated_yaml(name):
    global _GEN_DIR
    if _GEN_DIR is None:
        _GEN_DIR = tempfile.mkdtemp(prefix='follow_chain_test_gen_')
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


_N_BEAMS = 360
_STATE_QOS = QoSProfile(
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
        parameters=[_generated_yaml('state_manager.yaml'), {
            'screen_stale_ms': 60000,
        }], output='screen')
    follow = launch_ros.actions.Node(
        package='th_planning', executable='follow_runner.py', name='follow_runner',
        parameters=[_generated_yaml('follow_runner.yaml'), {
            'follow_target_stale_ms': 800,
            'state_stale_ms': 800,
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
        tf, state_manager, follow, mux, limiter,
        launch_testing.actions.ReadyToTest(),
    ]), {}


class TestFollowChainNode(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        rclpy.init()

    @classmethod
    def tearDownClass(cls):
        rclpy.shutdown()

    def setUp(self):
        self.node = rclpy.create_node('test_follow_chain_client')
        self._states = []
        self._cmd_vel = []
        self._cmd_vel_times = []  # _cmd_vel と対で行く受信時刻（単調時計）
        self._behavior = []
        self.node.create_subscription(SystemState, '/system/state', self._states.append, _STATE_QOS)
        self.node.create_subscription(Twist, '/cmd_vel', self._on_cmd_vel, 10)
        self.node.create_subscription(Twist, '/cmd_vel_behavior', self._behavior.append, 10)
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
        self.cli_set_flag = self.node.create_client(SetFlag, '/system/set_flag')
        assert self.cli_trigger.wait_for_service(timeout_sec=15.0)
        assert self.cli_set_flag.wait_for_service(timeout_sec=15.0)
        self._person_xy = (1.0, 1.0)
        self._target_is_lost = False
        self._estop_ui_on = False
        self._timer = self.node.create_timer(0.05, self._publish_inputs)
        self._spin(0.5)
        self._drive_to_idle()

    def tearDown(self):
        for timer in (getattr(self, '_timer', None),):
            if timer is not None:
                timer.cancel()
                self.node.destroy_timer(timer)
        self.node.destroy_node()

    # ── ヘルパー ──────────────────────────────────────────
    def _on_cmd_vel(self, msg):
        self._cmd_vel.append(msg)
        self._cmd_vel_times.append(time.monotonic())

    def _clear_cmd_vel(self):
        self._cmd_vel.clear()
        self._cmd_vel_times.clear()

    def _spin(self, duration=0.2):
        deadline = time.time() + duration
        while time.time() < deadline:
            rclpy.spin_once(self.node, timeout_sec=0.05)

    def _publish_inputs(self):
        self.pub_estop.publish(Bool(data=bool(self._estop_ui_on)))
        self.pub_lock.publish(Bool(data=False))
        self.pub_estop_ui.publish(Bool(data=bool(self._estop_ui_on)))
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
            screen_id='S-10', client_id='follow-chain-test',
            interacting=True, last_input=self.node.get_clock().now().to_msg()))
        odom = Odometry()
        odom.header.stamp = self.node.get_clock().now().to_msg()
        odom.header.frame_id = 'odom'
        odom.pose.pose.orientation = Quaternion(x=0.0, y=0.0, z=0.0, w=1.0)
        self.pub_odom.publish(odom)
        tg = PersonTargets()
        tg.header.stamp = self.node.get_clock().now().to_msg()
        tg.header.frame_id = 'base_link'
        p = Point()
        p.x, p.y = self._person_xy
        if self._target_is_lost:
            # relay の見失い時と同じ形（候補なし・選択なし・is_lost）。
            tg.selected_index = -1
            tg.confidence = 0.0
            tg.is_lost = True
            tg.lost_reason = 'DETECTION_LOST'
        else:
            tg.candidates.append(p)
            tg.selected_index = 0
            tg.confidence = 0.9
            tg.is_lost = False
        self.pub_targets.publish(tg)

    def _drive_to_idle(self):
        deadline = time.time() + 10.0
        while time.time() < deadline:
            if self._states and self._states[-1].mode == 'IDLE':
                return
            ev = StateEvent()
            ev.header.stamp = self.node.get_clock().now().to_msg()
            ev.event = 'evt.link_ok'
            ev.source_node = 'connectivity_checker'
            ev.arg_json = '{}'
            self.pub_event.publish(ev)
            self._spin(0.3)
        assert self._states and self._states[-1].mode == 'IDLE', \
            (self._states[-1].mode if self._states else 'no state')

    def _trigger(self, trigger, arg=None):
        req = UiTrigger.Request()
        req.trigger = trigger
        req.arg_json = json.dumps(arg) if arg else ''
        req.requester = 'test'
        fut = self.cli_trigger.call_async(req)
        rclpy.spin_until_future_complete(self.node, fut, timeout_sec=5.0)
        return fut.result()

    def _set_flag(self, flag, value):
        req = SetFlag.Request()
        req.flag = flag
        req.value = bool(value)
        fut = self.cli_set_flag.call_async(req)
        rclpy.spin_until_future_complete(self.node, fut, timeout_sec=5.0)
        return fut.result()

    def _wait_state(self, mode, state=None, timeout=8.0):
        deadline = time.time() + timeout
        while time.time() < deadline:
            self._spin(0.1)
            if self._states:
                last = self._states[-1]
                if last.mode == mode and (state is None or last.state == state):
                    return last
        raise AssertionError(
            f'({mode}, {state}) が {timeout}s 来ない。最新: '
            f'{[(s.mode, s.state) for s in self._states[-3:]]}')

    def _wait_cmd(self, pred, timeout, what):
        deadline = time.time() + timeout
        while time.time() < deadline:
            self._spin(0.1)
            hit = [c for c in self._cmd_vel if pred(c)]
            if hit:
                return hit[-1]
        raise AssertionError(f'{what} を満たす /cmd_vel が来ない（受信 {len(self._cmd_vel)}）')

    # ── 本体 ──────────────────────────────────────────────
    def test_follow_full_chain(self):
        # IDLE では tracker OFF（既定停止）。
        assert self._states[-1].mode == 'IDLE'
        assert not self._states[-1].tracker_enabled

        # FOLLOW に入る → 自動で tracker ON。
        res = self._trigger('ui.enter_mode', {'mode': 'FOLLOW'})
        assert res.accepted, f'FOLLOW に入れない: {res.reject_reason_key}'
        st = self._wait_state('FOLLOW', 'SELECT')
        assert st.tracker_enabled, 'FOLLOW 入室で tracker_enabled が true になっていない'

        # 全状態で OFF は拒否される。
        res = self._set_flag('tracker_enabled', False)
        assert not res.accepted and res.reject_reason_key == 'tracker_required', \
            f'FOLLOW で OFF が拒否されていない: accepted={res.accepted} reason={res.reject_reason_key}'
        self._spin(0.5)
        assert self._states[-1].tracker_enabled

        # 選択 → 確認（旋回だけ。limiter が CONFIRM の旋回を潰さない）。
        res = self._trigger('ui.select_target', {'index': 0})
        assert res.accepted, f'select_target が拒否された: {res.reject_reason_key}'
        res = self._trigger('ui.confirm')
        assert res.accepted, f'confirm が拒否された: {res.reject_reason_key}'
        self._wait_state('FOLLOW', 'CONFIRM')
        self._clear_cmd_vel()
        self._spin(1.5)
        assert self._cmd_vel, 'CONFIRM で /cmd_vel が来ない（limiter が出していない）'
        assert all(c.linear.x == 0.0 for c in self._cmd_vel), 'CONFIRM で前進した'
        assert any(abs(c.angular.z) > 0.02 for c in self._cmd_vel), \
            'CONFIRM の旋回が limiter で潰された（w が全部 0）'

        # 人を正面へ移して RUN → 前進。
        self._person_xy = (2.0, 0.0)
        res = self._trigger('ui.run')
        assert res.accepted, f'run が拒否された: {res.reject_reason_key}'
        self._wait_state('FOLLOW', 'RUN')
        self._clear_cmd_vel()
        self._wait_cmd(lambda c: c.linear.x > 0.02, 6.0, 'RUN 前進')

        # 停止 → PAUSE で 0。
        res = self._trigger('ui.stop')
        assert res.accepted, f'stop が拒否された: {res.reject_reason_key}'
        self._wait_state('FOLLOW', 'PAUSE')
        # limiter のランプダウンが済んで 0 が来てから見る（立下り途中を拾わない）。
        self._clear_cmd_vel()
        self._wait_cmd(lambda c: c.linear.x == 0.0 and c.angular.z == 0.0,
                       6.0, 'PAUSE の 0')
        self._clear_cmd_vel()
        self._spin(1.0)
        assert self._cmd_vel and all(
            c.linear.x == 0.0 and c.angular.z == 0.0 for c in self._cmd_vel), \
            'PAUSE で /cmd_vel が 0 になっていない'

        # PAUSE で対象を見失うと SELECT に戻る（T-FOLLOW-06・§6 で PAUSE を加えた）。
        ev = StateEvent()
        ev.header.stamp = self.node.get_clock().now().to_msg()
        ev.event = 'evt.target_lost'
        ev.source_node = 'person_tracker_bridge'
        ev.arg_json = '{}'
        self.pub_event.publish(ev)
        st = self._wait_state('FOLLOW', 'SELECT')
        assert st.tracker_enabled

        # ESTOP を挟んでも tracker_enabled は保たれる（自動停止しない・自動起動も壊さない）。
        self._estop_ui_on = True
        st = self._wait_state('ESTOP')
        assert st.tracker_enabled, 'ESTOP で tracker_enabled が落ちた'
        self._estop_ui_on = False
        self._spin(0.5)
        res = self._trigger('ui.resume_yes')
        assert res.accepted, f'ESTOP 復帰が拒否された: {res.reject_reason_key}'
        st = self._wait_state('FOLLOW')
        assert st.tracker_enabled, 'ESTOP 復帰後に tracker_enabled が落ちた'

        # IDLE に戻ると自動で OFF。
        res = self._trigger('ui.finish')
        assert res.accepted, f'finish が拒否された: {res.reject_reason_key}'
        st = self._wait_state('IDLE')
        assert not st.tracker_enabled, 'IDLE 復帰で tracker_enabled が自動停止していない'


    def test_lost_without_event_stays_in_select(self):
        # #61/#62: 走行中に is_lost=True を流し続け、evt.target_lost は誰も
        # 出さない条件で、follow_runner の保険が FOLLOW/SELECT へ移すこと、
        # そのあと見え直しても（選び直していないのに）走り出さないことを縛る。
        res = self._trigger('ui.enter_mode', {'mode': 'FOLLOW'})
        assert res.accepted, f'FOLLOW に入れない: {res.reject_reason_key}'
        self._wait_state('FOLLOW', 'SELECT')
        res = self._trigger('ui.select_target', {'index': 0})
        assert res.accepted, f'select_target が拒否された: {res.reject_reason_key}'
        res = self._trigger('ui.confirm')
        assert res.accepted, f'confirm が拒否された: {res.reject_reason_key}'
        self._wait_state('FOLLOW', 'CONFIRM')
        self._person_xy = (2.0, 0.0)
        res = self._trigger('ui.run')
        assert res.accepted, f'run が拒否された: {res.reject_reason_key}'
        self._wait_state('FOLLOW', 'RUN')
        self._wait_cmd(lambda c: c.linear.x > 0.02, 6.0, 'RUN 前進')

        # evt は出さない。is_lost を流し続けるだけ。
        self._target_is_lost = True
        self._wait_state('FOLLOW', 'SELECT', timeout=10.0)
        st_marker = len(self._states)

        # SELECT に移った直後は obstacle_limiter の減速の残りが /cmd_vel に残る。
        # 見失ったまま、/cmd_vel が 0 に落ち着く（直近 0.5 秒がすべて 0）のを
        # 最大 5 秒待ってから測り直す。0 にならなければここで落とす。
        deadline = time.monotonic() + 5.0
        settled = False
        while time.monotonic() < deadline:
            self._spin(0.1)
            now = time.monotonic()
            recent = [c for t, c in zip(self._cmd_vel_times, self._cmd_vel)
                      if now - t <= 0.5]
            if recent and all(c.linear.x == 0.0 and c.angular.z == 0.0 for c in recent):
                settled = True
                break
        if not settled:
            pairs = list(zip(self._cmd_vel_times, self._cmd_vel))
            sample = pairs[:5] + pairs[-5:] if len(pairs) > 10 else pairs
            t0 = pairs[0][0] if pairs else 0.0
            listing = ', '.join(
                f'{t - t0:.2f}s v={c.linear.x:.3f} w={c.angular.z:.3f}'
                for t, c in sample)
            raise AssertionError(
                f'SELECT 移行後も /cmd_vel が 0 に落ち着かない（5 秒待ち）'
                f'。最初と最後の値: [{listing}]')

        # 見え直しても選び直していないので走り出さない（2 秒以上見る）。
        self._target_is_lost = False
        beh_marker = len(self._behavior)
        vel_marker = len(self._cmd_vel)
        self._spin(2.5)
        assert (self._states[-1].mode, self._states[-1].state) == ('FOLLOW', 'SELECT'), \
            f"見え直したら SELECT を抜けた: {_state_summary(self._states)}"
        assert all((s.mode, s.state) == ('FOLLOW', 'SELECT')
                   for s in self._states[st_marker:]), \
            'SELECT へ移ったあと状態が SELECT でなくなった'
        assert all(c.linear.x == 0.0 and c.angular.z == 0.0
                   for c in self._behavior[beh_marker:]), \
            '/cmd_vel_behavior が 0 でなくなった（選び直していないのに再開した）'
        assert all(c.linear.x == 0.0 and c.angular.z == 0.0
                   for c in self._cmd_vel[vel_marker:]), \
            '/cmd_vel が 0 でなくなった（選び直していないのに再開した）'
        res = self._trigger('ui.finish')
        assert res.accepted, f'finish が拒否された: {res.reject_reason_key}'
        self._wait_state('IDLE')


def _state_summary(states):
    return [(s.mode, s.state) for s in states[-3:]]


if __name__ == '__main__':
    unittest.main()
