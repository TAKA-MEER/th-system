"""
test_slam_scan_node.py
======================
8-g P11 — 本物の `lidar_filter` が `/scan_slam`（地図作り専用）を出すことを
縛る試験（launch_testing）。正本は
docs/plan/detailed/DetailedDesign-measure.md §6.9「跳ね返りの無い向き」。

起動は「生成 yaml を先に渡す」本番の経路（test_adjust_node.py と同じ）。
`/system/state` は本物の state_manager ではなく試験側が直接出す
（lidar_filter は mode 文字列だけを見るため）。

  a. `AUTO_MEASURE` の間: `/scan_slam` の跳ね返りの無い光線が置き換わり、
     死角は inf のまま、`range_min` 未満・0 は変えず、有限は変えない。
     `/scan_filtered` は変わらない
  b. `IDLE` では置き換わらない
  c. `/system/state` が古い（3 秒以上受信なし）なら置き換えない

注意（launch_testing の挙動）: ノードはファイル単位で共有されるため、
メソッド同士の状態に頼らない（各メソッドが自分の前提を作る）。
"""
import math
import os
import sys
import tempfile
import time
import unittest

import pytest
import rclpy

import launch
import launch_ros.actions
import launch_testing
import launch_testing.actions

from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
                       QoSReliabilityPolicy, qos_profile_sensor_data)
from rcl_interfaces.msg import Parameter as ParameterMsg
from rcl_interfaces.msg import ParameterType, ParameterValue
from rcl_interfaces.srv import SetParameters
from sensor_msgs.msg import LaserScan
from th_system_msgs.msg import SystemState

_THIS_DIR = os.path.dirname(__file__)
_LAUNCH_DIR = os.path.abspath(os.path.join(
    _THIS_DIR, '..', '..', 'th_bringup', 'launch'))
if _LAUNCH_DIR not in sys.path:
    sys.path.insert(0, _LAUNCH_DIR)
import params_generation as pg  # noqa: E402

_GEN_DIR = None
N_BEAMS = 360
FREE_M = 12.5  # registry の no_return_free_range_m
# registry の blind_angle_ranges（前左 +45.9..+61.5° を含む）。
BLIND_RANGES = [-132.8, -117.5, -59.5, -38.9, 45.9, 61.5, 130.3, 143.5]
BLIND_NEAR_I = 235    # 55°: 死角内・0.4 m（近い点なので除く）
BLIND_FAR_I = 236     # 56°: 死角内・3.0 m（本物の検出なので残す）
BLIND_EDGE_I = 237    # 57°: 死角内・ちょうど 0.7 m（除く）
BLIND_OVER_I = 238    # 58°: 死角内・0.71 m（残す）


def _near(a, b):
    # LaserScan.ranges は float32。0.4 などは == で比べられない。
    return abs(a - b) < 1e-5


_LATCHED = QoSProfile(
    depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
    durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
    history=QoSHistoryPolicy.KEEP_LAST)


def _generated_yaml(name):
    global _GEN_DIR
    if _GEN_DIR is None:
        _GEN_DIR = tempfile.mkdtemp(prefix='slam_scan_test_gen_')
        out_dir = os.path.join(_GEN_DIR, 'generated')
        pg.run_generation(
            stage=4, sim=False, nodes=list(pg.REGISTRY_NODES), out_dir=out_dir,
            registry_path=os.path.join(
                _THIS_DIR, '..', '..', 'th_params', 'config', 'registry.yaml'),
            calib_dir=os.path.join(_GEN_DIR, 'no_calib'),
            overrides_path=os.path.join(_GEN_DIR, 'no_overrides.yaml'))
    return os.path.join(_GEN_DIR, 'generated', name)


@pytest.mark.launch_test
def generate_test_description():
    lidar_filter = launch_ros.actions.Node(
        package='th_perception', executable='lidar_filter.py', name='lidar_filter',
        parameters=[os.path.join(
            _LAUNCH_DIR, '..', 'config', 'perception_params.yaml'),
            _generated_yaml('lidar_filter.yaml')],
        output='screen')
    return launch.LaunchDescription([
        lidar_filter,
        launch_testing.actions.ReadyToTest(),
    ]), {}


def _make_scan():
    """360 光線の合成スキャン。添字 i の角度は -180 + i（度）。

    - i=180 (0°): inf（死角の外の跳ね返り無し）
    - i=230 (50°): inf（registry の死角 45.9..61.5° の内側）
    - i=235 (55°): 0.4（死角内の近い点。0.7 m 以下なので除く）
    - i=236 (56°): 3.0（死角内でも遠い点。本物の検出なので残す）
    - i=237 (57°): 0.7（死角内・境界ちょうど。同じ値も除く）
    - i=238 (58°): 0.71（死角内・境界より上。残す）
    - i=90 (-90°): 3.0（有限）
    - i=100 (-80°): 0.0
    - i=110 (-70°): 0.1（range_min 0.2 未満）
    - i=150 (-30°): 20.0（range_max 12 超え。死角 -38.9° の外）
    - i=160 (-20°): NaN（死角の外）
    """
    msg = LaserScan()
    msg.header.frame_id = 'laser_link'
    msg.angle_min = -math.pi
    msg.angle_max = math.pi
    msg.angle_increment = 2 * math.pi / N_BEAMS
    msg.range_min = 0.2
    msg.range_max = 12.0
    ranges = [3.0] * N_BEAMS
    ranges[180] = float('inf')
    ranges[230] = float('inf')
    ranges[BLIND_NEAR_I] = 0.4
    ranges[BLIND_FAR_I] = 3.0
    ranges[BLIND_EDGE_I] = 0.7
    ranges[BLIND_OVER_I] = 0.71
    ranges[100] = 0.0
    ranges[110] = 0.1
    ranges[150] = 20.0
    ranges[160] = float('nan')
    msg.ranges = ranges
    return msg


class TestSlamScanNode(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        rclpy.init()

    @classmethod
    def tearDownClass(cls):
        rclpy.shutdown()

    def setUp(self):
        self.node = rclpy.create_node('test_slam_scan_client')
        self.pub_scan = self.node.create_publisher(LaserScan, '/scan', 10)
        self.pub_state = self.node.create_publisher(SystemState, '/system/state', _LATCHED)
        self._slam = []
        self._filtered = []
        self.node.create_subscription(
            LaserScan, '/scan_slam', self._slam.append, qos_profile_sensor_data)
        self.node.create_subscription(
            LaserScan, '/scan_filtered', self._filtered.append, qos_profile_sensor_data)
        self._mode = 'AUTO_MEASURE'
        self._publish_state = True
        self._scan_timer = self.node.create_timer(0.1, self._publish_scan)
        self._state_timer = self.node.create_timer(0.2, self._publish_state_msg)

    def tearDown(self):
        self.node.destroy_timer(self._scan_timer)
        self.node.destroy_timer(self._state_timer)
        self.node.destroy_node()

    def _publish_scan(self):
        msg = _make_scan()
        msg.header.stamp = self.node.get_clock().now().to_msg()
        self.pub_scan.publish(msg)

    def _publish_state_msg(self):
        if not self._publish_state:
            return
        msg = SystemState()
        msg.mode = self._mode
        self.pub_state.publish(msg)

    def _spin(self, duration=0.3):
        deadline = time.time() + duration
        while time.time() < deadline:
            rclpy.spin_once(self.node, timeout_sec=0.05)

    def _wait_slam(self, pred, timeout=8.0):
        deadline = time.time() + timeout
        while time.time() < deadline:
            self._spin(0.2)
            if self._slam and pred(self._slam[-1]):
                return self._slam[-1]
        return None

    def _wait_filtered(self, pred, timeout=8.0):
        deadline = time.time() + timeout
        while time.time() < deadline:
            self._spin(0.2)
            if self._filtered and pred(self._filtered[-1]):
                return self._filtered[-1]
        return None

    def _set_param(self, name, value):
        cli = self.node.create_client(SetParameters, '/lidar_filter/set_parameters')
        try:
            assert cli.wait_for_service(timeout_sec=10.0), 'set_parameters が無い'
            req = SetParameters.Request()
            pm = ParameterMsg()
            pm.name = name
            if isinstance(value, list):
                pm.value = ParameterValue(
                    type=ParameterType.PARAMETER_DOUBLE_ARRAY,
                    double_array_value=[float(v) for v in value])
            else:
                pm.value = ParameterValue(
                    type=ParameterType.PARAMETER_DOUBLE, double_value=float(value))
            req.parameters.append(pm)
            future = cli.call_async(req)
            deadline = time.time() + 5.0
            while time.time() < deadline and not future.done():
                self._spin(0.05)
            result = future.result().results[0]
            assert result.successful, result.reason
        finally:
            self.node.destroy_client(cli)

    def test_auto_measure_replaces_no_return_blind_stays_inf_filtered_unchanged(self):
        self._mode = 'AUTO_MEASURE'
        msg = self._wait_slam(lambda m: m.ranges[180] == FREE_M)
        assert msg is not None, '/scan_slam で跳ね返りの無い光線が置き換わらない'
        assert msg.ranges[230] == float('inf'), '死角の跳ね返り無しが置き換わった'
        assert msg.ranges[BLIND_NEAR_I] == float('inf'), (
            '死角内の近い点が残った（/scan_slam は /scan_filtered と同じ中身）')
        assert msg.ranges[BLIND_FAR_I] == 3.0, (
            '死角内でも遠い点が消えた（柱より遠くに見えた点は本物の検出）')
        assert msg.ranges[BLIND_EDGE_I] == float('inf'), '死角内の 0.7 m ちょうどが残った'
        assert _near(msg.ranges[BLIND_OVER_I], 0.71), '死角内の 0.71 m が消えた'
        assert msg.ranges[90] == 3.0, '有限の光線が変わった'
        assert msg.ranges[100] == 0.0, '0 の光線が変わった'
        assert abs(msg.ranges[110] - 0.1) < 1e-6, 'range_min 未満の光線が変わった'
        assert msg.ranges[150] == FREE_M, 'range_max 超えが置き換わらない'
        assert msg.range_max == 13.5, '/scan_slam の range_max が上がっていない'
        assert math.isnan(msg.ranges[160]) is False and msg.ranges[160] == FREE_M, (
            'NaN が置き換わらない')
        # /scan_filtered は変わらない（置き換え前と同じ）。
        deadline = time.time() + 5.0
        while time.time() < deadline and not self._filtered:
            self._spin(0.2)
        assert self._filtered, '/scan_filtered が出ない'
        f = self._filtered[-1]
        assert f.ranges[180] == float('inf'), '/scan_filtered まで置き換わった'
        assert f.ranges[150] == 20.0, '/scan_filtered の range_max 超えが変わった'
        assert f.ranges[BLIND_NEAR_I] == float('inf'), '/scan_filtered の近い点が残った'
        assert f.ranges[BLIND_FAR_I] == 3.0, '/scan_filtered の遠い点が消えた'
        assert f.ranges[BLIND_EDGE_I] == float('inf'), '/scan_filtered の 0.7 m が残った'
        assert _near(f.ranges[BLIND_OVER_I], 0.71), '/scan_filtered の 0.71 m が消えた'

    def test_live_set_parameters_changes_distance_and_angles(self):
        # 実行中の set_parameters で距離も死角も変えられる（WebUI 設定パネル）。
        self._mode = 'IDLE'
        try:
            self._set_param('blind_max_range_m', 0.2)
            f = self._wait_filtered(lambda m: _near(m.ranges[BLIND_NEAR_I], 0.4))
            assert f is not None, '距離の上限を 0.2 にしても 0.4 m の点が消えたまま'
            assert _near(f.ranges[BLIND_EDGE_I], 0.7), '0.2 の上限で 0.7 m の点が消えた'
            self._set_param('blind_max_range_m', 0.7)
            f = self._wait_filtered(lambda m: m.ranges[BLIND_NEAR_I] == float('inf'))
            assert f is not None, '距離の上限を 0.7 に戻しても近い点が消えない'
            self._set_param('blind_angle_ranges', [])
            f = self._wait_filtered(lambda m: _near(m.ranges[BLIND_NEAR_I], 0.4))
            assert f is not None, '死角の角度を空にしても点が消えたまま'
            self._set_param('blind_angle_ranges', BLIND_RANGES)
            f = self._wait_filtered(lambda m: m.ranges[BLIND_NEAR_I] == float('inf'))
            assert f is not None, '死角の角度を戻しても近い点が消えない'
            assert f.ranges[BLIND_FAR_I] == 3.0
        finally:
            self._set_param('blind_max_range_m', 0.7)
            self._set_param('blind_angle_ranges', BLIND_RANGES)

    def test_idle_does_not_replace(self):
        self._mode = 'IDLE'
        # 前のメソッドの AUTO_MEASURE が残っている。IDLE が届いたあとの
        # メッセージだけを見る（クリアしてから 1 秒待つ）。
        self._slam.clear()
        self._spin(1.0)
        msg = self._wait_slam(lambda m: True, timeout=5.0)
        assert msg is not None, '/scan_slam が出ない'
        assert msg.ranges[180] == float('inf'), 'IDLE でも置き換わった'
        # range_max はモードに関わらず上げっぱなし（slam は最初の 1 枚で覚える）
        assert msg.range_max == 13.5, 'IDLE でも /scan_slam の range_max が上がっていない'
        # 効いていない間は range_max 超えの有限値だけ inf に戻す
        assert msg.ranges[150] == float('inf'), 'IDLE で range_max 超えが inf になっていない'
        assert math.isnan(msg.ranges[160]), 'IDLE で NaN が変わった'
        assert msg.ranges[90] == 3.0, 'IDLE で有限の光線が変わった'
        assert msg.ranges[230] == float('inf'), 'IDLE で死角が変わった'
        assert msg.ranges[BLIND_NEAR_I] == float('inf'), 'IDLE で死角の近い点が残った'
        assert msg.ranges[BLIND_FAR_I] == 3.0, 'IDLE で死角の遠い点が消えた'

    def test_stale_state_does_not_replace(self):
        self._mode = 'AUTO_MEASURE'
        msg = self._wait_slam(lambda m: m.ranges[180] == FREE_M)
        assert msg is not None, '鮮度内では置き換わらない'
        # /system/state を止め、鮮度（3 秒）を過ぎる。
        self._publish_state = False
        self._slam.clear()
        self._spin(4.0)
        assert self._slam, '/scan_slam が出ない'
        assert self._slam[-1].ranges[180] == float('inf'), (
            '/system/state が古いのに置き換わった（鮮度を見ていない）')


if __name__ == '__main__':
    unittest.main()
