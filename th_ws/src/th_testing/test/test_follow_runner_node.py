"""
test_follow_runner_node.py — follow_runner 本体の launch_testing（WP-TRANSIT-03 B・§6）。

本物の follow_runner を生成 yaml 先渡しで起動し、/system/state・
/person/targets・/scan_filtered・/odom を偽装して配線を見る:
  SELECT で沈黙／PAUSE で沈黙／CONFIRM は回るだけ（v=0）／RUN で前進／
  is_lost で即停止し短い間は evt を出さず stale を過ぎれば保険で 1 回／
  データ途絶で停止＋evt.target_lost 1 回
  （CONFIRM・PAUSE でも）／入った時点で既に is_lost なら入室時に evt 1 回／
  同じ stamp の再送は鮮度を更新しない／スキャン途絶で停止／state 途絶で停止／
  laser→base の TF 変換（回転+平行移動）で手前の障害物が効く・脚は効かない。

生成 yaml を先に渡してから dict で上書きする（CLAUDE.md「ノード試験は
生成 yaml を先に渡す」）。rclpy 要＝ホスト除外（CLAUDE.md の一覧に載せる）。
"""
import math
import os
import sys
import tempfile
import time
import unittest

import pytest
import rclpy
from rcl_interfaces.srv import SetParameters
from rclpy.parameter import Parameter
from geometry_msgs.msg import Point, Quaternion, Twist
from nav_msgs.msg import Odometry, Path
from sensor_msgs.msg import LaserScan

import launch
import launch_ros.actions
import launch_testing
import launch_testing.actions
from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
                       QoSReliabilityPolicy, qos_profile_sensor_data)

from th_system_msgs.msg import (FollowHold, PersonTargets, RouteStatus, StateEffect,
                                StateEvent, SystemState)

_THIS_DIR = os.path.dirname(os.path.abspath(__file__))
_LAUNCH_DIR = os.path.join(_THIS_DIR, '..', '..', 'th_bringup', 'launch')
if _LAUNCH_DIR not in sys.path:
    sys.path.insert(0, _LAUNCH_DIR)
import params_generation as pg  # noqa: E402

_GEN_DIR = None


def _generated_yaml(name):
    global _GEN_DIR
    if _GEN_DIR is None:
        _GEN_DIR = tempfile.mkdtemp(prefix='follow_runner_test_gen_')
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
_ANGLE_MIN = -math.pi
_ANGLE_INC = 2.0 * math.pi / _N_BEAMS


@pytest.mark.launch_test
def generate_test_description():
    # laser_link は base_link から x=0.25 前方・yaw=+90°（変換の試験用）。
    tf = launch_ros.actions.Node(
        package='tf2_ros', executable='static_transform_publisher', name='laser_tf',
        arguments=['0.25', '0', '0', '1.5707963', '0', '0', 'base_link', 'laser_link'],
        output='screen')
    runner = launch_ros.actions.Node(
        package='th_planning',
        executable='follow_runner.py',
        name='follow_runner',
        parameters=[_generated_yaml('follow_runner.yaml'), {
            'follow_target_stale_ms': 800,
            'state_stale_ms': 800,
            'obstacle_stop_distance_m.v_max': 0.9,
            'follow_avoid_clearance_m': 0.10,
        }],
        output='screen',
    )
    return launch.LaunchDescription([
        tf, runner,
        launch_testing.actions.ReadyToTest(),
    ]), {'follow_runner': runner}


_STATE_QOS = QoSProfile(
    depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
    durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
    history=QoSHistoryPolicy.KEEP_LAST)


class TestFollowRunnerNode(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        rclpy.init()

    @classmethod
    def tearDownClass(cls):
        rclpy.shutdown()

    def setUp(self):
        self.node = rclpy.create_node('test_follow_runner_node_client')
        self._cmds = []
        self._events = []
        self.node.create_subscription(Twist, '/cmd_vel_behavior', self._cmds.append, 10)
        self._trails = []
        self._paths = []
        path_qos = QoSProfile(depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
                              history=QoSHistoryPolicy.KEEP_LAST)
        self.node.create_subscription(Path, '/follow/trail', self._trails.append, path_qos)
        self.node.create_subscription(Path, '/follow/path', self._paths.append, path_qos)
        self._holds = []
        self.node.create_subscription(FollowHold, '/follow/hold', self._holds.append, path_qos)
        self.node.create_subscription(StateEvent, '/system/event', self._events.append, 10)
        self.pub_state = self.node.create_publisher(SystemState, '/system/state', _STATE_QOS)
        self.pub_targets = self.node.create_publisher(PersonTargets, '/person/targets', 10)
        self.pub_scan = self.node.create_publisher(
            LaserScan, '/scan_filtered', qos_profile_sensor_data)
        self.pub_odom = self.node.create_publisher(Odometry, '/odom', 10)
        self.pub_effect = self.node.create_publisher(StateEffect, '/system/effect', 10)

        self._mode_state = ('FOLLOW', 'SELECT')
        self._state_on = True
        self._scan_on = True
        self._scan_ranges = [math.inf] * _N_BEAMS
        self._scan_frame = 'laser_link'
        self._person_xy = (2.0, 0.0)
        self._stamp_seq = 0
        self._fixed_stamp = None
        self._odom_pose = (0.0, 0.0, 0.0)
        self._state_timer = self.node.create_timer(0.1, self._publish_state)
        self._odom_timer = self.node.create_timer(0.05, self._publish_odom)
        self._scan_timer = self.node.create_timer(0.05, self._publish_scan)
        self._targets_timer = self.node.create_timer(0.1, self._publish_targets)
        self._targets_override = None
        # 前の試験が送信をやめたあと、対象の途絶で正しく出た evt が遅れて届く
        # ことがある（stale 800ms）。SELECT が行き渡ってから捨てる。
        self._spin(1.2)
        self._events.clear()
        self._cmds.clear()

    def tearDown(self):
        for tname in ('_state_timer', '_odom_timer', '_scan_timer', '_targets_timer'):
            timer = getattr(self, tname, None)
            if timer is not None:
                timer.cancel()
                self.node.destroy_timer(timer)
        self.node.destroy_node()

    # ── ヘルパー ──────────────────────────────────────────
    def _spin(self, duration=0.2):
        deadline = time.time() + duration
        while time.time() < deadline:
            rclpy.spin_once(self.node, timeout_sec=0.05)

    def _publish_state(self):
        if not self._state_on:
            return
        msg = SystemState()
        msg.mode, msg.state = self._mode_state
        msg.speed_limit = 'v_max'
        self.pub_state.publish(msg)

    def _publish_odom(self):
        msg = Odometry()
        msg.header.stamp = self.node.get_clock().now().to_msg()
        msg.header.frame_id = 'odom'
        x, y, yaw = self._odom_pose
        msg.pose.pose.position.x = x
        msg.pose.pose.position.y = y
        msg.pose.pose.orientation = Quaternion(
            x=0.0, y=0.0, z=math.sin(yaw / 2.0), w=math.cos(yaw / 2.0))
        self.pub_odom.publish(msg)

    def _publish_scan(self):
        if not self._scan_on:
            return
        msg = LaserScan()
        msg.header.stamp = self.node.get_clock().now().to_msg()
        msg.header.frame_id = self._scan_frame
        msg.angle_min = _ANGLE_MIN
        msg.angle_increment = _ANGLE_INC
        msg.angle_max = _ANGLE_MIN + _ANGLE_INC * (_N_BEAMS - 1)
        msg.range_min = 0.05
        msg.range_max = 40.0
        msg.ranges = list(self._scan_ranges)
        self.pub_scan.publish(msg)

    def _target_message(self, selected_index=0, is_lost=False):
        msg = PersonTargets()
        stamp = self._fixed_stamp or self.node.get_clock().now().to_msg()
        msg.header.stamp = stamp
        msg.header.frame_id = 'base_link'
        p = Point()
        p.x, p.y = self._person_xy
        msg.candidates.append(p)
        msg.selected_index = selected_index
        msg.confidence = 0.0 if is_lost else 0.9
        msg.is_lost = is_lost
        msg.lost_reason = 'DETECTION_LOST' if is_lost else ''
        return msg

    def _publish_targets(self, is_lost=False):
        self._stamp_seq += 1
        if self._targets_override is not None:
            self._targets_override()
            return
        self.pub_targets.publish(self._target_message(
            selected_index=-1 if is_lost else 0, is_lost=is_lost))

    def _set_state(self, mode, state):
        self._mode_state = (mode, state)
        self._publish_state()
        self._spin(0.3)

    def _lost_events(self):
        return [e for e in self._events
                if e.event == 'evt.target_lost' and e.source_node == 'follow_runner']

    def _wait_cmd(self, pred, timeout, what):
        deadline = time.time() + timeout
        while time.time() < deadline:
            self._spin(0.1)
            hit = [c for c in self._cmds if pred(c)]
            if hit:
                return hit[-1]
        tail = [(round(c.linear.x, 4), round(c.angular.z, 4)) for c in self._cmds[-6:]]
        raise AssertionError(
            f'{what} を満たす /cmd_vel_behavior が {timeout}s 来ない '
            f'(受信 {len(self._cmds)} 件, 末尾 {tail})')

    def _to_running(self, person=(2.0, 0.0)):
        self._person_xy = person
        self._set_state('FOLLOW', 'CONFIRM')
        self._spin(0.5)
        self._set_state('FOLLOW', 'RUN')
        self._cmds.clear()
        return self._wait_cmd(lambda c: c.linear.x > 0.02, 5.0, '前進')

    # ── 本体 ──────────────────────────────────────────────
    def test_a_select_and_pause_are_silent(self):
        self._cmds.clear()
        self._set_state('FOLLOW', 'SELECT')
        self._spin(1.0)
        assert self._cmds == [], f'SELECT で指令が出た: {self._cmds}'
        self._to_running()
        self._set_state('FOLLOW', 'PAUSE')
        # ランプで 0 に落ちてから沈黙する。
        self._wait_cmd(lambda c: c.linear.x == 0.0 and c.angular.z == 0.0, 5.0, '停止')
        self._cmds.clear()
        self._spin(1.0)
        assert self._cmds == [], f'PAUSE で指令が出続けた: {self._cmds}'

    def test_a2_other_modes_are_silent(self):
        # 状態名が同じでも FOLLOW 以外では指令も evt も出さない。
        for mode, state in (('MANUAL', 'RUN'), ('MANUAL', 'PAUSE'),
                            ('TEACH_FOLLOW', 'RUN')):
            self._set_state(mode, state)
            self._cmds.clear()
            self._spin(0.8)
            assert self._cmds == [], f'{mode}/{state} で指令が出た'

    def test_c2_run_uses_robot_pose(self):
        # 機体が原点に居ないとき（位置・向きとも）、正面の対象へまっすぐ進む。
        self._odom_pose = (5.0, 3.0, math.pi / 2.0)
        self._spin(0.5)
        self._to_running((2.0, 0.0))
        self._spin(1.0)
        assert all(abs(c.angular.z) < 0.05 for c in self._cmds), \
            '正面の対象なのに旋回した（odom 座標への変換が誤り）'

    def test_b_confirm_rotates_only(self):
        self._person_xy = (1.0, 1.0)
        self._set_state('FOLLOW', 'CONFIRM')
        self._cmds.clear()
        self._spin(1.5)
        assert self._cmds, 'CONFIRM で指令が来ない'
        assert all(c.linear.x == 0.0 for c in self._cmds), 'CONFIRM で前進した'
        assert any(c.angular.z > 0.05 for c in self._cmds), 'CONFIRM で旋回しない'

    def test_c_run_moves_forward(self):
        self._to_running((2.0, 0.0))

    def test_follow_paths_publish_and_clear_when_follow_exits(self):
        self._to_running((2.0, 0.0))
        deadline = time.time() + 4.0
        while time.time() < deadline and (not self._trails or not self._paths):
            self._spin(0.1)
        assert self._trails and self._trails[-1].header.frame_id == 'odom'
        assert self._trails[-1].poses
        assert self._paths and self._paths[-1].header.frame_id == 'base_link'
        assert self._paths[-1].poses
        self._set_state('IDLE', 'NONE')
        deadline = time.time() + 3.0
        while time.time() < deadline and not (
                self._trails and not self._trails[-1].poses
                and self._paths and not self._paths[-1].poses):
            self._spin(0.1)
        assert not self._trails[-1].poses and not self._paths[-1].poses

    def test_band_obstacle_changes_path_and_still_moves(self):
        self._scan_frame = 'base_link'
        self._to_running((2.0, 0.0))
        # 3-point cluster at (0.60, +0.30) in base_link. It blocks d=0 but is
        # avoidable inside the ±0.10m band; the physical command remains forward.
        ranges = [math.inf] * _N_BEAMS
        mid = round((math.atan2(0.30, 0.60) - _ANGLE_MIN) / _ANGLE_INC)
        for index in (mid - 1, mid, mid + 1):
            ranges[index] = math.hypot(0.60, 0.30)
        self._scan_ranges = ranges
        self._paths.clear()
        self._cmds.clear()
        deadline = time.time() + 5.0
        while time.time() < deadline and not any(c.linear.x > 0.02 for c in self._cmds):
            self._spin(0.1)
        assert any(c.linear.x > 0.02 for c in self._cmds), '帯内障害物を避けて前進しない'
        deadline = time.time() + 3.0
        while time.time() < deadline and not (
                self._paths and any(abs(p.pose.position.y) > 1e-6
                                    for p in self._paths[-1].poses)):
            self._spin(0.1)
        assert self._paths and self._paths[-1].header.frame_id == 'base_link'
        lateral = [p.pose.position.y for p in self._paths[-1].poses]
        assert lateral and any(abs(y) > 0.05 for y in lateral), lateral
        assert all(abs(y) <= 0.1 + 1e-6 for y in lateral), lateral

    def test_d_is_lost_stops_and_insurance_emits_once_after_stale(self):
        # #61/#62: 設計変更。従来は「is_lost の evt は bridge の担当で
        # follow_runner は出さない」前提だったが、bridge の evt を取りこぼすと
        # 選び直しへ移らないまま走り出すため、stale を過ぎた保険を足した。
        # ここでは bridge の代役（試験の publish）しか evt を出さない条件で、
        # 保険がちょうど 1 回だけ出すことを縛る。短い is_lost では出さない
        # ことは test_d2 が縛る。
        self._to_running((2.0, 0.0))
        self._targets_timer.cancel()
        self._events.clear()
        self._publish_targets(is_lost=True)
        self._wait_cmd(lambda c: c.linear.x == 0.0 and c.angular.z == 0.0, 5.0, 'is_lost 停止')
        deadline = time.time() + 4.0
        while time.time() < deadline and not self._lost_events():
            self._spin(0.1)
        self._spin(1.2)  # 見失い続けても保険は 1 回だけ
        assert len(self._lost_events()) == 1, \
            f'保険の evt が {len(self._lost_events())} 回（1 回だけのはず）'

    def test_d2_short_is_lost_does_not_emit(self):
        # follow_target_stale_ms（800ms）より短い is_lost では evt を出さない。
        self._to_running((2.0, 0.0))
        self._targets_timer.cancel()
        self._events.clear()
        self._publish_targets(is_lost=True)
        self._spin(0.3)
        # 見え直したあとは対象を送り続ける（0.1 秒周期のタイマーを作り直す）。
        # 1 回送ったきり 1.5 秒待つと、そちらの途絶（800ms）で正しく evt が
        # 出てしまい、本試験の対象（短い is_lost）とは無関係に落ちる。
        # 作り直したタイマーは self._targets_timer に入れるので tearDown で片付く。
        self._publish_targets(is_lost=False)
        old_timer = self._targets_timer
        old_timer.cancel()
        self.node.destroy_timer(old_timer)
        self._targets_timer = self.node.create_timer(0.1, self._publish_targets)
        self._spin(1.5)
        assert self._lost_events() == [], \
            f'短い is_lost で evt が出た: {self._lost_events()}'
        self._wait_cmd(lambda c: c.linear.x > 0.02, 3.0, '見え直したあとの前進')

        # 2 回目の短い見失いでも evt を出さない。is_lost=False に戻ったら
        # 保険の起点（_lost_since_ms）は計り直されるはずで、計り直さない
        # 実装だと起点が 1 回目の見失いのままになり、2 回目で即座に出る。
        self._targets_timer.cancel()
        self._publish_targets(is_lost=True)
        self._spin(0.3)
        assert self._lost_events() == [], \
            f'2 回目の短い is_lost で evt が出た（起点が計り直されていない）: {self._lost_events()}'
        # 見え直して周期送信を再開する（タイマーの片付けは tearDown のまま）。
        self._publish_targets(is_lost=False)
        old_timer = self._targets_timer
        old_timer.cancel()
        self.node.destroy_timer(old_timer)
        self._targets_timer = self.node.create_timer(0.1, self._publish_targets)
        self._spin(1.0)
        assert self._lost_events() == [], \
            f'見え直したあと evt が出た: {self._lost_events()}'
        self._wait_cmd(lambda c: c.linear.x > 0.02, 3.0, '2 回目の見え直し後の前進')

    def test_e_target_outage_stops_and_emits_once(self):
        self._to_running((2.0, 0.0))
        self._targets_timer.cancel()
        self._events.clear()
        self._wait_cmd(lambda c: c.linear.x == 0.0 and c.angular.z == 0.0, 6.0, '途絶停止')
        deadline = time.time() + 5.0
        while time.time() < deadline and not self._lost_events():
            self._spin(0.1)
        self._spin(1.2)
        assert len(self._lost_events()) == 1, \
            f'evt.target_lost が {len(self._lost_events())} 回（1 回だけのはず）'

    def test_f_scan_outage_stops(self):
        self._to_running((2.0, 0.0))
        self._scan_on = False
        self._wait_cmd(lambda c: c.linear.x == 0.0 and c.angular.z == 0.0, 5.0, 'スキャン途絶停止')

    def test_g_state_outage_stops(self):
        self._to_running((2.0, 0.0))
        self._state_on = False
        self._wait_cmd(lambda c: c.linear.x == 0.0 and c.angular.z == 0.0, 6.0, 'state 途絶停止')

    def test_h_same_stamp_resend_does_not_refresh(self):
        self._to_running((2.0, 0.0))
        self._fixed_stamp = self.node.get_clock().now().to_msg()
        self._events.clear()
        self._spin(1.8)  # 同じ stamp を送り続けても鮮度が更新されない
        assert len(self._lost_events()) == 1, \
            '同じ stamp の再送で鮮度が更新された（evt が出ない）'
        last = self._cmds[-1] if self._cmds else None
        assert last is not None and last.linear.x == 0.0 and last.angular.z == 0.0

    def test_i_same_stamp_is_lost_stops_run(self):
        self._to_running((2.0, 0.0))
        self._targets_timer.cancel()
        self._fixed_stamp = self.node.get_clock().now().to_msg()
        self.pub_targets.publish(self._target_message(is_lost=False))
        self._spin(0.3)
        self.pub_targets.publish(self._target_message(is_lost=True))
        self._wait_cmd(lambda c: c.linear.x == 0.0 and c.angular.z == 0.0,
                       5.0, '同一 stamp の is_lost 停止')
        # 途絶の判定（800ms）で遅れて止まったのではないこと（上の即停止で縛る）。
        # #61/#62 の保険で、stale を過ぎれば evt がちょうど 1 回出る。
        # 同一 stamp の is_lost を読み捨てると _last_is_lost が立たず、
        # この保険の経路では出ない（途絶側の evt は別経路で出るため、
        # 即停止の速さとあわせて見る）。
        self._spin(1.2)
        assert len(self._lost_events()) == 1, \
            f"同一 stamp の is_lost で保険の evt が {len(self._lost_events())} 回（1 回のはず）"
        self.pub_targets.publish(self._target_message(is_lost=False))
        self._spin(0.3)
        assert not any(c.linear.x > 0.02 for c in self._cmds[-6:]), \
            '同一 stamp の is_lost=False が is_lost=True を解除した'
        self._fixed_stamp = None
        self._targets_timer.reset()

    def test_j_older_stamp_is_lost_still_stops(self):
        self._to_running((2.0, 0.0))
        self._targets_timer.cancel()
        self.pub_targets.publish(self._target_message())
        self._spin(0.2)
        lost = self._target_message(is_lost=True)
        lost.header.stamp.sec = 1
        lost.header.stamp.nanosec = 0
        self.pub_targets.publish(lost)
        self._wait_cmd(lambda c: c.linear.x == 0.0 and c.angular.z == 0.0,
                       3.0, '古い stamp の is_lost 停止')
        self._spin(1.2)
        # #61/#62 の保険で stale を過ぎればちょうど 1 回（即停止は上で縛る）。
        assert len(self._lost_events()) == 1, \
            f"古い stamp の is_lost で保険の evt が {len(self._lost_events())} 回（1 回のはず）"

    def test_j_same_stamp_invalid_then_valid_refreshes_once(self):
        self._to_running((2.0, 0.0))
        def publish_invalid_then_valid():
            stamp = self.node.get_clock().now().to_msg()
            first = self._target_message(selected_index=-1)
            first.header.stamp = stamp
            self.pub_targets.publish(first)
            second = self._target_message(selected_index=0)
            second.header.stamp = stamp
            self.pub_targets.publish(second)
        self._targets_override = publish_invalid_then_valid
        self._spin(1.5)  # 同 stamp の invalid→valid を繰り返し、鮮度が保たれる
        self._targets_override = None
        self._targets_timer.reset()
        self._wait_cmd(lambda c: c.linear.x > 0.02, 2.0,
                       '同一 stamp の2通目有効対象で走行継続')

    def test_i2_pause_keeps_recording_trail(self):
        # 一時停止中に対象が角を曲がっても、再開後は通った跡をたどる（近道しない）。
        self._to_running((2.0, 0.0))
        self._set_state('FOLLOW', 'PAUSE')
        # 機体を飛ばす間は対象を送らない（飛ぶ前後の位置が混ざると、実際には
        # 無い点が軌跡に入る）。途絶の判定（800 ms）より短く止める。
        self._targets_override = lambda: None
        self._spin(0.15)
        self._odom_pose = (2.0, 0.0, 0.0)
        self._person_xy = (0.1, 0.0)
        self._spin(0.25)
        self._targets_override = None
        self._spin(0.5)
        # odom 座標で (2.1,0) → (4.0,0) → (4.0,2.0) と歩く
        walk = [(0.2 * i, 0.0) for i in range(1, 11)]
        walk += [(2.0, 0.2 * i) for i in range(1, 11)]
        for xy in walk:
            self._person_xy = xy
            self._spin(0.15)
        self._set_state('FOLLOW', 'RUN')
        self._cmds.clear()
        self._wait_cmd(lambda c: c.linear.x > 0.1, 5.0, '再開後の前進')
        assert all(abs(c.angular.z) < 0.1 for c in self._cmds), \
            '一時停止中の軌跡が記録されず、対象へ斜めに近道した'

    def test_i_pause_outage_emits_once(self):
        self._to_running((2.0, 0.0))
        self._set_state('FOLLOW', 'PAUSE')
        self._targets_timer.cancel()
        self._events.clear()
        deadline = time.time() + 5.0
        while time.time() < deadline and not self._lost_events():
            self._spin(0.1)
        self._spin(1.0)
        assert len(self._lost_events()) == 1, \
            f'PAUSE 途絶の evt が {len(self._lost_events())} 回（1 回だけのはず）'

    def test_j_entry_already_lost_emits_once(self):
        # ESTOP の間に見失った（bridge の evt は捨てられる）。PAUSE に戻った時点で出す。
        self._targets_timer.cancel()
        self._publish_targets(is_lost=True)
        self._set_state('ESTOP', 'NONE')
        self._spin(0.5)
        self._events.clear()
        self._set_state('FOLLOW', 'PAUSE')
        deadline = time.time() + 4.0
        while time.time() < deadline and not self._lost_events():
            self._spin(0.1)
        self._spin(0.8)
        assert len(self._lost_events()) == 1, \
            f'入室時の evt が {len(self._lost_events())} 回（1 回だけのはず）'

    def test_k_after_lost_select_does_not_reemit(self):
        self._to_running((2.0, 0.0))
        self._targets_timer.cancel()
        self._events.clear()
        deadline = time.time() + 5.0
        while time.time() < deadline and not self._lost_events():
            self._spin(0.1)
        assert len(self._lost_events()) == 1
        self._set_state('FOLLOW', 'SELECT')
        self._spin(1.5)
        assert len(self._lost_events()) == 1, 'SELECT に落ちたあと evt を出し直した'

    # ── 教示（追従）の選び直し（WP-TRANSIT-04）─────────────
    def _tracker_effect(self, name):
        self.pub_effect.publish(StateEffect(
            name=name, dest='person_tracker', args_json='{}'))

    def test_o_teach_reselect_restarts_outage_wait(self):
        """一時停止が長く続いたあとに選び直しても、検出が届く前に途絶とみなさない。"""
        self._person_xy = (2.0, 0.0)
        self._set_state('TEACH_FOLLOW', 'PAUSE')
        self._spin(1.5)                       # 途絶の待ち時間（800 ms）より長く居る
        self._targets_timer.cancel()
        self._spin(0.2)
        self._events.clear()
        self._tracker_effect('set_target')
        self._spin(0.5)
        assert self._lost_events() == [], '選び直した直後に evt.target_lost が出た'
        # 選び直した人がそのまま見えなければ、待ち時間のあとで 1 回だけ出す。
        self._spin(1.5)
        assert len(self._lost_events()) == 1, \
            f'選び直した人が見えないのに evt が {len(self._lost_events())} 回'

    def test_p_teach_clear_selection_does_not_reemit(self):
        """選択を外しただけ（見失って一時停止）では evt.target_lost を重ねない。"""
        self._set_state('TEACH_FOLLOW', 'PAUSE')
        self._spin(0.5)
        self._targets_timer.cancel()
        self._spin(0.2)
        self._events.clear()
        self._tracker_effect('clear_selection')
        self._spin(1.8)
        assert self._lost_events() == [], '選択を外したあとに evt.target_lost を重ねた'

    def test_q_teach_stops_when_record_status_dies(self):
        """記録中に /route/status が途絶えたら、記録の無いまま走り続けない。"""
        pub = self.node.create_publisher(RouteStatus, '/route/status', 10)
        timer = self.node.create_timer(0.1, lambda: pub.publish(RouteStatus(points=5)))
        try:
            self._person_xy = (2.0, 0.0)
            self._set_state('TEACH_FOLLOW', 'REC')
            self._wait_cmd(lambda c: c.linear.x > 0.02, 8.0, '記録中の前進')
            timer.cancel()
            self._spin(2.2)                   # follow_record_stale_ms = 1500
            self._cmds.clear()
            self._spin(0.5)
            assert self._cmds, '止まるときは 0 を出し続けるはず'
            assert all(c.linear.x == 0.0 for c in self._cmds), \
                '/route/status が途絶えたのに走り続けた'
            assert self._lost_events() == [], '人は見えているのに evt.target_lost が出た'
        finally:
            self.node.destroy_timer(timer)
            self.node.destroy_publisher(pub)

    def test_q2_teach_rec_needs_new_record_status(self):
        """前の記録の /route/status では走り出さない（REC に入った後の分だけ数える）。"""
        pub = self.node.create_publisher(RouteStatus, '/route/status', 10)
        timer = self.node.create_timer(0.1, lambda: pub.publish(RouteStatus(points=5)))
        try:
            self._person_xy = (2.0, 0.0)
            self._set_state('TEACH_FOLLOW', 'REC')
            self._wait_cmd(lambda c: c.linear.x > 0.02, 8.0, '記録中の前進')
            self._set_state('TEACH_FOLLOW', 'SAVED')
            timer.cancel()
            self._spin(0.3)
            self._set_state('TEACH_FOLLOW', 'ROUTE_SEL')
            self._cmds.clear()
            self._set_state('TEACH_FOLLOW', 'REC')
            self._spin(0.5)                   # follow_record_stale_ms（1500）より短い
            assert all(c.linear.x == 0.0 for c in self._cmds), \
                '前の記録の点数で、新しい記録が始まる前に走り出した'
        finally:
            self.node.destroy_timer(timer)
            self.node.destroy_publisher(pub)

    def test_r_teach_rec_rechecks_lost(self):
        """見失ったまま再開されたら、もう一度 evt.target_lost を出して止まらせる。"""
        self._targets_override = lambda: self.pub_targets.publish(
            self._target_message(selected_index=-1, is_lost=True))
        self._set_state('TEACH_FOLLOW', 'PAUSE')
        self._spin(1.2)
        self._events.clear()
        self._set_state('TEACH_FOLLOW', 'REC')
        self._spin(0.5)
        assert len(self._lost_events()) == 1, \
            f'見失ったままの再開で evt が {len(self._lost_events())} 回（1 回のはず）'

    def test_l_entry_with_stale_snapshot_emits_once(self):
        # IDLE の間に受けた対象が陳腐化した状態で CONFIRM に入る: 入室時に出す。
        # （一度も受けていない場合も同じ入室判定で、鮮度待ちなしに 1 回だけ出す。）
        self._set_state('IDLE', 'NONE')
        self._targets_timer.cancel()
        self._spin(1.2)  # stale 時間（800ms）を過ぎさせる。IDLE では出さない。
        assert self._lost_events() == [], 'IDLE で evt を出した'
        self._events.clear()
        self._set_state('FOLLOW', 'CONFIRM')
        deadline = time.time() + 4.0
        while time.time() < deadline and not self._lost_events():
            self._spin(0.1)
        self._spin(0.8)
        assert len(self._lost_events()) == 1, \
            f'入室時の evt が {len(self._lost_events())} 回（1 回だけのはず）'

    # ── 止まった理由 /follow/hold（D147・D148）─────────────
    def _cluster(self, x, y):
        ranges = [math.inf] * _N_BEAMS
        mid = round((math.atan2(y, x) - _ANGLE_MIN) / _ANGLE_INC)
        for index in (mid - 1, mid, mid + 1):
            ranges[index % _N_BEAMS] = math.hypot(x, y)
        return ranges

    def _wait_hold(self, pred, what, timeout=5.0):
        start = len(self._holds)
        deadline = time.time() + timeout
        while time.time() < deadline:
            self._spin(0.05)
            for msg in self._holds[start:]:
                if pred(msg):
                    return msg
        tail = [(m.reason, len(m.points)) for m in self._holds[-8:]]
        raise AssertionError(f'{what} の /follow/hold が来ない（末尾 {tail}）')

    def test_s_hold_obstacle_points_in_base_link_then_clears(self):
        # 機体は原点に居ない（位置も向きも）。laser→base は 0.25 m 前・+90°。
        self._odom_pose = (5.0, 3.0, math.pi / 2.0)
        self._spin(0.3)
        self._to_running((2.0, 0.0))
        ranges = [math.inf] * _N_BEAMS
        for idx in (89, 90, 91):           # laser の -90° 付近 → base の正面
            ranges[idx] = 0.5
        self._scan_ranges = ranges
        msg = self._wait_hold(lambda m: m.reason == 'obstacle' and m.points, '物で停止')
        assert msg.header.frame_id == 'base_link'
        assert msg.header.stamp.sec > 0
        assert len(msg.points) == 3
        for p in msg.points:
            assert abs(p.x - 0.75) < 0.01 and abs(p.y) < 0.02, (p.x, p.y)
        self._scan_ranges = [math.inf] * _N_BEAMS
        cleared = self._wait_hold(lambda m: m.reason == '', 'どけたあと')
        assert list(cleared.points) == []
        # 塞がりが解けて待つ間（0.5 秒）は obstacle のままで点は空。
        waiting = [m for m in self._holds if m.reason == 'obstacle' and not m.points]
        assert waiting, '待つ間の obstacle が無い'

    def test_s2_hold_person_close_without_points(self):
        self._person_xy = (1.0, 0.0)
        self._set_state('FOLLOW', 'CONFIRM')
        self._set_state('FOLLOW', 'RUN')
        msg = self._wait_hold(lambda m: m.reason == 'person_close', '人に近づいて停止')
        assert list(msg.points) == []

    def test_s3_hold_rate_and_single_release_on_pause_and_mode_change(self):
        for leave in (('FOLLOW', 'PAUSE'), ('IDLE', 'NONE')):
            self._scan_frame = 'base_link'
            self._scan_ranges = [math.inf] * _N_BEAMS
            self._set_state('FOLLOW', 'SELECT')
            self._to_running((2.0, 0.0))
            self._scan_ranges = self._cluster(0.6, 0.0)
            self._wait_hold(lambda m: m.reason == 'obstacle', '物で停止')
            start = len(self._holds)
            self._spin(2.0)
            n = len(self._holds) - start
            assert 7 <= n <= 13, f'2 秒で {n} 通（5 Hz のはず）'
            start = len(self._holds)
            self._set_state(*leave)
            self._spin(1.0)
            after = [m.reason for m in self._holds[start:]]
            released = [r for r in after if r == '']
            assert len(released) == 1 and after[-1] == '', f'{leave}: {after}'
            start = len(self._holds)
            self._spin(1.0)
            assert self._holds[start:] == [], f'{leave} のあとも出続けた'

    def test_s4_hold_confirm_and_lost_target_are_empty(self):
        self._scan_frame = 'base_link'
        self._scan_ranges = self._cluster(0.6, 0.0)
        self._set_state('FOLLOW', 'CONFIRM')
        self._holds.clear()
        self._spin(1.0)
        assert self._holds and all(m.reason == '' for m in self._holds)
        self._set_state('FOLLOW', 'RUN')
        self._wait_hold(lambda m: m.reason == 'obstacle', '物で停止')
        self._targets_override = lambda: self.pub_targets.publish(
            self._target_message(selected_index=-1, is_lost=True))
        msg = self._wait_hold(lambda m: m.reason == '', '対象の途絶')
        assert list(msg.points) == []
        start = len(self._holds)
        self._spin(0.6)
        assert all(m.reason == '' for m in self._holds[start:])

    def test_s5_hold_teach_record_waiting_is_empty(self):
        self._scan_frame = 'base_link'
        self._scan_ranges = self._cluster(0.6, 0.0)
        pub = self.node.create_publisher(RouteStatus, '/route/status', 10)
        timer = None
        try:
            self._set_state('TEACH_FOLLOW', 'REC')
            self._holds.clear()
            self._spin(1.0)
            assert self._holds and all(m.reason == '' for m in self._holds), \
                [m.reason for m in self._holds]
            timer = self.node.create_timer(
                0.1, lambda: pub.publish(RouteStatus(points=5)))
            self._wait_hold(lambda m: m.reason == 'obstacle' and m.points,
                            '記録中に物で停止', 8.0)
            # 記録の確認が途絶えたら、古い理由を残さない。
            timer.cancel()
            self._wait_hold(lambda m: m.reason == '', '記録の確認の途絶', 4.0)
        finally:
            if timer is not None:
                self.node.destroy_timer(timer)
            self.node.destroy_publisher(pub)

    def test_s6_hold_reason_change_does_not_wait_for_period(self):
        # 5 Hz の発行の直後に物を置く。待たずに出すなら次の制御周期（50 ms）
        # あたりで届き、前の 1 通との間隔は 0.2 秒より短い。
        self._scan_frame = 'base_link'
        self._to_running((2.0, 0.0))
        self._scan_timer.cancel()

        def stamp(m):
            return m.header.stamp.sec + m.header.stamp.nanosec * 1e-9

        def feed(ranges, pred, what):
            self._scan_ranges = ranges
            start = len(self._holds)
            deadline = time.time() + 5.0
            last_pub = 0.0
            while time.time() < deadline:
                if time.time() - last_pub >= 0.02:
                    self._publish_scan()
                    last_pub = time.time()
                rclpy.spin_once(self.node, timeout_sec=0.005)
                for i in range(start, len(self._holds)):
                    if pred(self._holds[i]):
                        return i
            raise AssertionError(f'{what} が来ない')

        clear = [math.inf] * _N_BEAMS
        gaps = []
        for _ in range(5):
            feed(clear, lambda m: m.reason == '', '空き')
            feed(clear, lambda m: m.reason == '', '空きの周期の 1 通')
            i = feed(self._cluster(0.6, 0.0), lambda m: m.reason == 'obstacle', '停止')
            gaps.append(stamp(self._holds[i]) - stamp(self._holds[i - 1]))
        assert sum(g < 0.17 for g in gaps) >= 3, gaps

    def _set_stop_distance(self, value):
        cli = self.node.create_client(SetParameters, '/follow_runner/set_parameters')
        assert cli.wait_for_service(timeout_sec=5.0)
        req = SetParameters.Request(parameters=[Parameter(
            'obstacle_stop_distance_m.v_max', value=float(value)).to_parameter_msg()])
        fut = cli.call_async(req)
        deadline = time.time() + 3.0
        while time.time() < deadline and not fut.done():
            self._spin(0.05)
        assert fut.done() and fut.result().results[0].successful
        self.node.destroy_client(cli)

    def test_n_invalid_obstacle_stop_distance_stops_and_is_silent(self):
        try:
            for bad in (float('nan'), 0.0):
                self._set_stop_distance(0.9)
                self._to_running((2.0, 0.0))
                self._set_stop_distance(bad)
                self._wait_cmd(lambda c: c.linear.x == 0.0 and c.angular.z == 0.0,
                               5.0, f'停止距離 {bad} で停止')
                self._cmds.clear()
                self._spin(0.5)
                # 0 を出し続けると Nav2（優先度が低い側）をふさぐ
                assert self._cmds == [], f'停止距離 {bad} で指令が出続けた'
        finally:
            self._set_stop_distance(0.9)

    def test_m_scan_tf_conversion_and_leg_exclusion(self):
        # laser→base: 転回 + 0.25m 前方平行移動の TF がある。
        # 人の脚（変換後 range=2.0m・person と同位置）では止まらない。
        self._to_running((2.0, 0.0))
        ranges = [math.inf] * _N_BEAMS
        for idx in (89, 90, 91):  # laser 角 -88..-92° → base 前方・range 約 2.0
            ranges[idx] = 1.75
        self._scan_ranges = ranges
        self._cmds.clear()
        self._spin(1.0)
        assert any(c.linear.x > 0.02 for c in self._cmds), '人の脚で止まった'
        # 手前の障害物（変換後 0.75m）では止まる。生成値 0.7249m では止まらない
        # 距離なので、'.v_max' の上書き 0.9m が届いていることも縛る。
        ranges = [math.inf] * _N_BEAMS
        for idx in (89, 90, 91):
            ranges[idx] = 0.5
        self._scan_ranges = ranges
        self._wait_cmd(lambda c: c.linear.x == 0.0 and c.angular.z == 0.0, 5.0, '手前障害物で停止')


if __name__ == '__main__':
    unittest.main()
