"""
test_auto_brake_limiter_node.py
===============================
1b-15 SG-B10: 手動走行の自動ブレーキ ON/OFF を、obstacle_limiter（C++）の
ノード本体を実際に起動して縛る launch_testing。

純関数（gtest の ObstacleLimiterCoreAutoBrake）が固くても、/system/state.auto_brake の
購読・鮮度・LimiterStatus への出力は呼び出し側の数行で壊れうる。

前方 0.6 m に障害物を置き、手動走行（MANUAL・ジョイ新鮮）が 0.8 m/s を指令する。
  a. ON  → 減速する（v_allow）。接近警告は出ない
  b. OFF → 減速しない（0.8 のまま）。接近警告が出る
  c. OFF でも /system/state が途絶えたら止まる（ON に倒れる）。警告は出ない
  d. OFF でも非常停止（/safety/estop）は 0
  e. OFF でもフォルトロック（/safety/fault_lock）は 0
  f. OFF でも自律系（FOLLOW）は減速する・警告は出ない（無効化不可）
  g. OFF でもゾーン NA は減速する・警告は出ない
  h. OFF で障害物が遠いと警告は出ない
  n・o. 指令が途絶えた（スティックを離したあと）でも警告・距離が出る
  i〜m. 止まっているとき（指令 0。Spec-safety §2.1・2026-11-12）: 横・後ろの障害物で警告と距離が出る／
     死角だけなら出ない／ON なら出ない／動いている間だけ approach_warning_moving が立つ
  p〜r. 死角の向きでも blind_max_range_m より遠い点は本物の検出（#30。Spec-safety §2.3.1）。
     起動時の読み取りと、走らせたままの変更の両方を見る

注意（CLAUDE.md の既知の癖）: 試験は TestCase のメソッドにする。
メソッドは名前順に走り、前の試験の状態を引き継ぐので、各メソッドは冒頭で自分の前提を作る。
"""
import math
import os
import time
import unittest

import pytest
import rclpy
from geometry_msgs.msg import Twist
from rcl_interfaces.srv import SetParameters
from rclpy.parameter import Parameter
from rclpy.qos import (QoSDurabilityPolicy, QoSProfile, QoSReliabilityPolicy,
                        qos_profile_sensor_data)
from sensor_msgs.msg import LaserScan
from std_msgs.msg import Bool

import launch
import launch_ros.actions
import launch_testing
import launch_testing.actions

from th_system_msgs.msg import LimiterStatus, SystemState


V_MAX = 1.0
CMD_LINEAR_X = 0.8
FLOOR_M = 0.4
BRAKE_ACCEL = 1.0
NEAR_M = 0.6
FAR_M = 30.0
V_ALLOW_NEAR = math.sqrt(2.0 * BRAKE_ACCEL * (NEAR_M - FLOOR_M))   # 約 0.632
PUB_HZ = 20.0
N_BEAMS = 360
BLIND_MAX_RANGE_M = 0.7   # 死角として除く距離の上限（#30）
BODY_HALF_M = 0.275   # registry の body_length_m / body_width_m（0.55）の半分


def _generated_yaml(node):
    """本番と同じ生成 yaml を先に渡す（CLAUDE.md「rclcpp/rclpy の型」の落とし穴）。
    body_length_m / body_width_m がここから来ることを、試験でも本番の経路で確かめる。"""
    ws_root = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..'))
    for d in (os.environ.get('TH_GENERATED_DIR', ''), '/root/th_data/generated',
              os.path.join(ws_root, 'data', 'generated')):
        path = os.path.join(d, f'{node}.yaml') if d else ''
        if path and os.path.exists(path):
            return path
    return None


_GENERATED = _generated_yaml('obstacle_limiter')


@pytest.mark.launch_test
def generate_test_description():
    tf = launch_ros.actions.Node(
        package='tf2_ros',
        executable='static_transform_publisher',
        name='laser_tf',
        arguments=['0', '0', '0', '0', '0', '0', 'base_link', 'laser_link'],
        output='screen',
    )
    limiter = launch_ros.actions.Node(
        package='th_safety',
        executable='obstacle_limiter',
        name='obstacle_limiter',
        parameters=[p for p in [_GENERATED, {
            'obstacle_floor_distance_m': FLOOR_M,
            'hysteresis_band_m': 0.1,
            'brake_accel_mps2': BRAKE_ACCEL,
            'obstacle_min_points': 1,
            'v_max': V_MAX,
            'blind_angle_ranges': [75.0, 105.0],   # 真横（+90 度）が死角
            'blind_max_range_m': BLIND_MAX_RANGE_M,
        }] if p is not None],
        output='screen',
    )
    return launch.LaunchDescription([
        tf, limiter,
        launch_testing.actions.ReadyToTest(),
    ]), {'obstacle_limiter': limiter}


class TestAutoBrakeLimiterNode(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        rclpy.init()
        cls.node = rclpy.create_node('test_auto_brake_limiter_node')
        n = cls.node
        cls.status = None
        n.create_subscription(LimiterStatus, '/safety/limiter_status',
                              lambda m: setattr(cls, 'status', m), qos_profile_sensor_data)
        cls.pub_muxed = n.create_publisher(Twist, '/cmd_vel_muxed', 1)
        cls.pub_manual = n.create_publisher(Twist, '/cmd_vel_manual', 1)
        cls.pub_scan = n.create_publisher(LaserScan, '/scan', qos_profile_sensor_data)
        latched = QoSProfile(depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
                             durability=QoSDurabilityPolicy.TRANSIENT_LOCAL)
        cls.pub_state = n.create_publisher(SystemState, '/system/state', latched)
        cls.pub_estop = n.create_publisher(Bool, '/safety/estop', 1)
        cls.pub_lock = n.create_publisher(Bool, '/safety/fault_lock', 1)

        cls._reset_inputs()
        cls._timer = n.create_timer(1.0 / PUB_HZ, cls._publish)

    @classmethod
    def _reset_inputs(cls):
        cls.mode = 'MANUAL'
        cls.zone = 'OUT'
        cls.auto_brake = True
        cls.obstacle_m = NEAR_M
        cls.obstacle_deg = 0.0   # 障害物の向き（0=正面）
        cls.cmd_x = CMD_LINEAR_X
        cls.publish_cmd = True   # False: 指令を一切送らない（スティックを離したあと）
        cls.estop = False
        cls.fault_lock = False
        cls.publish_state = True

    @classmethod
    def tearDownClass(cls):
        cls.node.destroy_node()
        rclpy.shutdown()

    def setUp(self):
        type(self)._reset_inputs()

    # ── 送信 ──────────────────────────────────────────────
    @classmethod
    def _publish(cls):
        cmd = Twist()
        cmd.linear.x = cls.cmd_x
        if cls.publish_cmd:
            cls.pub_muxed.publish(cmd)
            cls.pub_manual.publish(cmd)

        scan = LaserScan()
        scan.header.stamp = cls.node.get_clock().now().to_msg()
        scan.header.frame_id = 'laser_link'
        scan.angle_min = -math.pi
        scan.angle_increment = 2.0 * math.pi / N_BEAMS
        scan.angle_max = scan.angle_min + scan.angle_increment * (N_BEAMS - 1)
        scan.range_min = 0.05
        scan.range_max = 40.0
        ranges = [FAR_M] * N_BEAMS
        # obstacle_deg（既定は正面）の ± 3 度に障害物。
        center = int(round((math.radians(cls.obstacle_deg) - scan.angle_min)
                           / scan.angle_increment))
        for i in range(center - 3, center + 4):
            ranges[i % N_BEAMS] = cls.obstacle_m
        scan.ranges = ranges
        cls.pub_scan.publish(scan)

        if cls.publish_state:
            st = SystemState()
            st.mode = cls.mode
            st.state = 'NONE'
            st.zone = cls.zone
            st.auto_brake = cls.auto_brake
            st.speed_limit = 'v_max'
            cls.pub_state.publish(st)
        cls.pub_estop.publish(Bool(data=cls.estop))
        cls.pub_lock.publish(Bool(data=cls.fault_lock))

    # ── 待ち ──────────────────────────────────────────────
    def _spin(self, duration):
        deadline = time.time() + duration
        while time.time() < deadline:
            rclpy.spin_once(self.node, timeout_sec=0.05)

    def _wait(self, pred, timeout=3.0):
        deadline = time.time() + timeout
        while time.time() < deadline:
            rclpy.spin_once(self.node, timeout_sec=0.05)
            if self.status is not None and pred(self.status):
                return True
        return False

    def _settle(self, pred, what):
        assert self._wait(lambda s: True, 20.0), 'limiter_status が来ない'
        assert self._wait(pred, 4.0), f'{what}: out={self.status.out_linear} ' \
            f'warn={self.status.approach_warning} class={self.status.source_class}'
        self._spin(0.5)  # 一瞬だけ満たした偶然を除く（続けて成り立つこと）
        assert pred(self.status), f'{what}（続かない）: out={self.status.out_linear} ' \
            f'warn={self.status.approach_warning}'

    def _set_blind_max_range(self, value):
        cli = self.node.create_client(SetParameters, '/obstacle_limiter/set_parameters')
        assert cli.wait_for_service(timeout_sec=10.0), 'set_parameters が見つからない'
        req = SetParameters.Request()
        req.parameters = [Parameter('blind_max_range_m', value=value).to_parameter_msg()]
        fut = cli.call_async(req)
        rclpy.spin_until_future_complete(self.node, fut, timeout_sec=5.0)
        assert fut.result() is not None, 'set_parameters の返事が無い'
        self.node.destroy_client(cli)
        return fut.result().results[0]

    # ── 試験 ──────────────────────────────────────────────
    def test_a_on_decelerates_without_warning(self):
        self._settle(lambda s: s.source_class == 'MANUAL'
                     and abs(s.out_linear - V_ALLOW_NEAR) < 1e-2
                     and not s.approach_warning,
                     'ON で減速（v_allow）しない／警告が出た')

    def test_b_off_keeps_speed_and_warns(self):
        type(self).auto_brake = False
        self._settle(lambda s: s.source_class == 'MANUAL'
                     and abs(s.out_linear - CMD_LINEAR_X) < 1e-3
                     and s.approach_warning,
                     'OFF で減速した／警告が出ない')
        # 画面に出す距離は機体の外形（前面）から。判定用の距離は変えない（A-17）。
        assert abs(self.status.approach_distance_m - NEAR_M) < 1e-3, (
            f'判定用の距離が変わった: {self.status.approach_distance_m}')
        assert abs(self.status.approach_clearance_m - (NEAR_M - BODY_HALF_M)) < 1e-3, (
            f'外形からの距離が違う: {self.status.approach_clearance_m}')

    def test_c_off_with_stale_state_falls_back(self):
        type(self).auto_brake = False
        self._settle(lambda s: abs(s.out_linear - CMD_LINEAR_X) < 1e-3, 'OFF の前提')
        type(self).publish_state = False   # /system/state の発行者が居なくなった
        assert self._wait(lambda s: s.out_linear == 0.0 and not s.approach_warning, 5.0), (
            f'/system/state が途絶えても OFF のまま動いた: {self.status.out_linear}')

    def test_d_off_estop_still_stops(self):
        type(self).auto_brake = False
        self._settle(lambda s: abs(s.out_linear - CMD_LINEAR_X) < 1e-3, 'OFF の前提')
        type(self).estop = True
        assert self._wait(lambda s: s.out_linear == 0.0 and s.action == 'STOP', 2.0), (
            f'OFF で非常停止が効かない: {self.status.out_linear}')

    def test_e_off_fault_lock_still_stops(self):
        type(self).auto_brake = False
        self._settle(lambda s: abs(s.out_linear - CMD_LINEAR_X) < 1e-3, 'OFF の前提')
        type(self).fault_lock = True
        assert self._wait(lambda s: s.out_linear == 0.0 and s.action == 'STOP', 2.0), (
            f'OFF でフォルトロックが効かない: {self.status.out_linear}')

    def test_f_off_does_not_relax_autonomous(self):
        type(self).auto_brake = False
        type(self).mode = 'FOLLOW'
        self._settle(lambda s: s.source_class == 'AUTO'
                     and abs(s.out_linear - V_ALLOW_NEAR) < 1e-2
                     and not s.approach_warning,
                     'AUTO が auto_brake=false で緩んだ')

    def test_g_off_does_not_relax_zone_na(self):
        type(self).auto_brake = False
        type(self).zone = 'NA'
        self._settle(lambda s: abs(s.out_linear - V_ALLOW_NEAR) < 1e-2
                     and not s.approach_warning,
                     'ゾーン NA が auto_brake=false で緩んだ')

    def test_h_off_far_obstacle_no_warning(self):
        type(self).auto_brake = False
        type(self).obstacle_m = FAR_M
        self._settle(lambda s: abs(s.out_linear - CMD_LINEAR_X) < 1e-3
                     and not s.approach_warning,
                     '遠いのに警告が出た')

    # ── 止まっているとき（指令 0）の接近警告 ─────────────────
    def test_i_stopped_side_obstacle_warns_with_distance(self):
        type(self).auto_brake = False
        type(self).cmd_x = 0.0
        type(self).obstacle_deg = -90.0
        self._settle(lambda s: s.approach_warning
                     and abs(s.approach_distance_m - NEAR_M) < 1e-3
                     and abs(s.approach_clearance_m - (NEAR_M - BODY_HALF_M)) < 1e-3
                     and not s.approach_warning_moving
                     and s.nearest_obstacle_m > 20.0,
                     '止まっているのに横の障害物で警告・外形からの距離が出ない')

    def test_j_stopped_rear_obstacle_warns(self):
        type(self).auto_brake = False
        type(self).cmd_x = 0.0
        type(self).obstacle_deg = 180.0
        self._settle(lambda s: s.approach_warning
                     and abs(s.approach_distance_m - NEAR_M) < 1e-3
                     and not s.approach_warning_moving,
                     '止まっているのに後ろの障害物で警告が出ない')

    def test_k_stopped_blind_sector_only_no_warning(self):
        type(self).auto_brake = False
        type(self).cmd_x = 0.0
        type(self).obstacle_deg = 90.0    # 死角（75〜105 度）の中だけ
        self._settle(lambda s: s.source_class == 'MANUAL' and not s.approach_warning,
                     '死角だけの障害物で警告が出た')

    def test_l_stopped_on_no_warning(self):
        type(self).auto_brake = True
        type(self).cmd_x = 0.0
        type(self).obstacle_deg = -90.0
        self._settle(lambda s: s.source_class == 'MANUAL' and not s.approach_warning,
                     'ON のとき止まっていて警告が出た')

    def test_n_released_stick_silent_command_still_warns(self):
        """実機の「止まっている」: スティックを離すと指令が途絶える（ZERO_STALE）。
        その間も警告と距離は出る。出力は 0 のまま、警告音用の moving は立たない。"""
        type(self).auto_brake = False
        type(self).obstacle_deg = -90.0
        type(self).publish_cmd = False
        self._settle(lambda s: s.action == 'ZERO_STALE' and s.out_linear == 0.0
                     and s.approach_warning and not s.approach_warning_moving
                     and abs(s.approach_distance_m - NEAR_M) < 1e-3
                     and abs(s.approach_clearance_m - (NEAR_M - BODY_HALF_M)) < 1e-3,
                     '指令が途絶えると警告・距離が消えた')

    def test_o_silent_command_on_no_warning(self):
        type(self).auto_brake = True
        type(self).publish_cmd = False
        type(self).obstacle_deg = -90.0
        self._settle(lambda s: s.action == 'ZERO_STALE' and not s.approach_warning,
                     'ON で指令途絶のとき警告が出た')

    def test_m_moving_warning_flag_for_sound(self):
        type(self).auto_brake = False
        self._settle(lambda s: s.approach_warning and s.approach_warning_moving
                     and abs(s.approach_distance_m - NEAR_M) < 1e-3,
                     '動いているのに音用の警告が立たない')

    # ── 死角の向きの点は、距離の上限より近いものだけ除く（#30） ──
    def _stopped_in_blind(self, obstacle_m):
        type(self).auto_brake = False
        type(self).cmd_x = 0.0
        type(self).obstacle_deg = 90.0    # 死角（75〜105 度）の中
        type(self).obstacle_m = obstacle_m

    def test_p_blind_sector_near_point_is_ignored(self):
        self._stopped_in_blind(0.5)
        self._settle(lambda s: s.source_class == 'MANUAL' and not s.approach_warning
                     and s.approach_distance_m > 20.0,
                     '死角の近い点（0.5 m）が接近距離に出た')

    def test_q_blind_sector_far_point_is_reported(self):
        self._stopped_in_blind(0.8)
        self._settle(lambda s: s.approach_warning
                     and abs(s.approach_distance_m - 0.8) < 1e-3,
                     '死角の向きの遠い点（0.8 m）が接近距離に出ない')

    def test_r_blind_max_range_can_change_while_running(self):
        self._stopped_in_blind(0.5)
        self._settle(lambda s: s.approach_distance_m > 20.0, '変える前の前提')
        res = self._set_blind_max_range(0.3)
        assert res.successful, res.reason
        try:
            self._settle(lambda s: s.approach_warning
                         and abs(s.approach_distance_m - 0.5) < 1e-3,
                         '0.3 m に変えたのに、死角の 0.5 m の点が出ない')
            # 有限でない値は受け付けず、直前の値のまま使う
            assert not self._set_blind_max_range(float('nan')).successful
            self._settle(lambda s: abs(s.approach_distance_m - 0.5) < 1e-3,
                         '断った値で動きが変わった')
        finally:
            assert self._set_blind_max_range(BLIND_MAX_RANGE_M).successful


if __name__ == '__main__':
    unittest.main()

    # ── 障害物で減速中（LimiterStatus.slowing。#50）──────────────
    def test_s_slowing_true_while_braking_then_false_when_clear(self):
        """自動ブレーキ ON で減速する距離（0.6 m。v_allow=0.632 < 指令 0.8・上限 1.0）に障害物を
        置いて前進の指令を流すと slowing が立つ。障害物を遠ざけると（0.8 に戻る）落ちる。"""
        self._settle(lambda s: abs(s.out_linear - V_ALLOW_NEAR) < 1e-2 and s.slowing,
                     '障害物で減速しているのに slowing が立たない')
        type(self).obstacle_m = FAR_M
        self._settle(lambda s: abs(s.out_linear - CMD_LINEAR_X) < 1e-3 and not s.slowing,
                     '障害物が去ったのに slowing が落ちない')

    def test_t_slowing_false_when_auto_brake_off(self):
        """自動ブレーキ OFF（手動系）は減速しない（out=0.8）ので slowing は立たない。"""
        type(self).auto_brake = False
        self._settle(lambda s: abs(s.out_linear - CMD_LINEAR_X) < 1e-3 and not s.slowing,
                     'OFF なのに slowing が立った')
