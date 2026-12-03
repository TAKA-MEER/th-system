"""
test_slam_no_return_node.py
===========================
8-g P11 — 本物の `slam_toolbox` が `/scan_slam` の跳ね返りの無い向きを
空きとして書くことを縛る結合試験（launch_testing）。
正本は docs/plan/detailed/DetailedDesign-measure.md §6.9「跳ね返りの無い向き」。

構成: 生の `/scan` → 本物の `lidar_filter` → `/scan_slam` → 本物の
`slam_toolbox`（sim の slam_params。max_laser_range 10.0）。試験側が
`/system/state`（AUTO_MEASURE）と `odom→base_link` の移動 TF を出す
（静止では slam_toolbox がポーズグラフにスキャンを足さず地図が育たない
ため。調査で確認）。

合成スキャン（360 光線、壁は 3 m）:
- 0° 方向 ±25°: inf（跳ね返り無し。死角の外）
- 40°〜70°: inf（registry の死角 45.9..61.5° を内包。死角は置き換えられない）
- それ以外: 3.0 m の壁

確かめること（/map）:
  a. 0° 方向の通り道（2 m）が空き（0）になる
  b. 0° 方向の端点付近（9.5〜12.5 m）に塞がり（100）が出ない
  c. 死角の向き（55°）の通り道は不明（-1）のまま

注意（launch_testing の挙動）: ノードはファイル単位で共有されるため、
メソッド同士の状態に頼らない。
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

from geometry_msgs.msg import TransformStamped
from nav_msgs.msg import OccupancyGrid
from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
                       QoSReliabilityPolicy, qos_profile_sensor_data)
from sensor_msgs.msg import LaserScan
from tf2_msgs.msg import TFMessage
from tf2_ros import Buffer, TransformListener
from rclpy.time import Time
from th_system_msgs.msg import SystemState

_THIS_DIR = os.path.dirname(__file__)
_LAUNCH_DIR = os.path.abspath(os.path.join(
    _THIS_DIR, '..', '..', 'th_bringup', 'launch'))
if _LAUNCH_DIR not in sys.path:
    sys.path.insert(0, _LAUNCH_DIR)
import params_generation as pg  # noqa: E402

_GEN_DIR = None
N_BEAMS = 360
WALL_M = 3.0

_LATCHED = QoSProfile(
    depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
    durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
    history=QoSHistoryPolicy.KEEP_LAST)


def _generated_yaml(name):
    global _GEN_DIR
    if _GEN_DIR is None:
        _GEN_DIR = tempfile.mkdtemp(prefix='slam_no_return_test_gen_')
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
    tf = launch_ros.actions.Node(
        package='tf2_ros', executable='static_transform_publisher', name='laser_tf',
        arguments=['0', '0', '0', '0', '0', '0', 'base_link', 'laser_link'],
        output='screen')
    lidar_filter = launch_ros.actions.Node(
        package='th_perception', executable='lidar_filter.py', name='lidar_filter',
        parameters=[os.path.join(
            _LAUNCH_DIR, '..', 'config', 'perception_params.yaml'),
            _generated_yaml('lidar_filter.yaml')],
        output='screen')
    slam = launch_ros.actions.Node(
        package='slam_toolbox', executable='async_slam_toolbox_node',
        name='slam_toolbox',
        parameters=[
            os.path.join(_LAUNCH_DIR, '..', 'config', 'slam_params_sim.yaml'),
            {'use_sim_time': False, 'scan_topic': '/scan_slam',
             'map_update_interval': 0.5, 'minimum_time_interval': 0.0,
             'transform_timeout': 1.0, 'do_loop_closing': False}],
        output='screen')
    return launch.LaunchDescription([
        tf, lidar_filter, slam,
        launch_testing.actions.ReadyToTest(),
    ]), {}


def _make_scan():
    msg = LaserScan()
    msg.header.frame_id = 'laser_link'
    msg.angle_min = -math.pi
    msg.angle_max = math.pi
    msg.angle_increment = 2 * math.pi / N_BEAMS
    msg.range_min = 0.2
    msg.range_max = 12.0
    ranges = []
    for i in range(N_BEAMS):
        ang = -180.0 + i  # 度
        if abs(ang) <= 25.0 or 40.0 <= ang <= 70.0:
            ranges.append(float('inf'))
        else:
            ranges.append(WALL_M)
    msg.ranges = ranges
    return msg


def _cell(m, dist, ang_rad):
    ox, oy = m.info.origin.position.x, m.info.origin.position.y
    x = dist * math.cos(ang_rad)
    y = dist * math.sin(ang_rad)
    cx = int((x - ox) / m.info.resolution)
    cy = int((y - oy) / m.info.resolution)
    if 0 <= cx < m.info.width and 0 <= cy < m.info.height:
        return int(m.data[cy * m.info.width + cx])
    return None


class TestSlamNoReturnNode(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        rclpy.init()

    @classmethod
    def tearDownClass(cls):
        rclpy.shutdown()

    def setUp(self):
        self.node = rclpy.create_node('test_slam_no_return_client')
        self.pub_scan = self.node.create_publisher(LaserScan, '/scan', 10)
        self.pub_state = self.node.create_publisher(SystemState, '/system/state', _LATCHED)
        self.pub_tf = self.node.create_publisher(TFMessage, '/tf', 10)
        self._map = None
        self.node.create_subscription(
            OccupancyGrid, '/map', self._on_map, _LATCHED)
        self._tf_buffer = Buffer()
        self._tf_listener = TransformListener(self._tf_buffer, self.node)
        self._boot0 = time.monotonic()
        # TF はクラス全体で時計を共有する（メソッド間でロボットが跳ばない）。
        if getattr(type(self), '_tf_t0', None) is None:
            type(self)._tf_t0 = time.monotonic()
        self._mode_fn = lambda: 'AUTO_MEASURE'
        self._scan_timer = self.node.create_timer(0.1, self._publish_scan)
        self._state_timer = self.node.create_timer(0.2, self._publish_state)
        self._tf_timer = self.node.create_timer(0.1, self._publish_tf)

    def tearDown(self):
        for t in (self._scan_timer, self._state_timer, self._tf_timer):
            self.node.destroy_timer(t)
        self.node.destroy_node()

    def _on_map(self, m):
        self._map = m

    def _publish_scan(self):
        msg = _make_scan()
        msg.header.stamp = self.node.get_clock().now().to_msg()
        self.pub_scan.publish(msg)

    def _publish_state(self):
        msg = SystemState()
        msg.mode = self._mode_fn()
        self.pub_state.publish(msg)

    def _publish_tf(self):
        ts = TransformStamped()
        ts.header.frame_id = 'odom'
        ts.child_frame_id = 'base_link'
        ts.header.stamp = self.node.get_clock().now().to_msg()
        ts.transform.translation.x = 0.05 * (time.monotonic() - type(self)._tf_t0)
        ts.transform.rotation.w = 1.0
        self.pub_tf.publish(TFMessage(transforms=[ts]))

    def _spin(self, duration=0.3):
        deadline = time.time() + duration
        while time.time() < deadline:
            rclpy.spin_once(self.node, timeout_sec=0.05)

    def _robot_in_map(self):
        try:
            tf = self._tf_buffer.lookup_transform('map', 'base_link', Time())
        except Exception:
            return None
        t = tf.transform.translation
        return (t.x, t.y)

    def _cell_from_robot(self, m, dist, ang_rad):
        pos = self._robot_in_map()
        if pos is None:
            return None
        x = pos[0] + dist * math.cos(ang_rad)
        y = pos[1] + dist * math.sin(ang_rad)
        cx = int((x - m.info.origin.position.x) / m.info.resolution)
        cy = int((y - m.info.origin.position.y) / m.info.resolution)
        if 0 <= cx < m.info.width and 0 <= cy < m.info.height:
            return int(m.data[cy * m.info.width + cx])
        return None

    def test_a_idle_stays_unknown(self):
        # IDLE のままでは跳ね返りの無い向きは不明のまま（置き換えが効かない）。
        # まず壁の向き（90°・2 m）が空きになるまで待つ（地図が育っている証明）。
        self._mode_fn = lambda: 'IDLE'
        deadline = time.time() + 40.0
        wall_free = False
        while time.time() < deadline:
            self._spin(0.3)
            if self._map is not None and self._cell_from_robot(
                    self._map, 2.0, math.pi / 2) == 0:
                wall_free = True
                break
        assert wall_free, '壁の向き（90°・2 m）が空きにならない（地図が育っていない）'
        assert self._cell_from_robot(self._map, 2.0, 0.0) == -1, (
            'IDLE のまま跳ね返りの無い向きが空きになった（置き換えが効いている）')
        assert self._cell_from_robot(self._map, 2.0, math.radians(55.0)) == -1, (
            '死角の向きが空きになった')

    def test_b_idle_first_then_auto_measure(self):
        # 最初の 10 秒は IDLE、そのあと AUTO_MEASURE。slam が最初のスキャンで
        # range_max を覚えても、12.5 の光線で空きが書かれること（range_max は
        # モードに関わらず上げっぱなし）。
        self._mode_fn = lambda: (
            'IDLE' if time.monotonic() - self._boot0 < 10.0 else 'AUTO_MEASURE')
        deadline = time.time() + 60.0
        found = False
        while time.time() < deadline:
            self._spin(0.3)
            if self._map is not None and self._cell_from_robot(self._map, 2.0, 0.0) == 0:
                found = True
                break
        assert found, (
            'IDLE のあと AUTO_MEASURE になっても跳ね返りの無い向き（0°・2 m）が'
            '空きにならない（最初のスキャンで range_max が固まった疑い）')
        assert self._cell_from_robot(self._map, 2.0, math.radians(55.0)) == -1, (
            '死角の向きが空きになった（死角まで置き換えている）')

    def test_no_return_direction_becomes_free_without_occupied_endpoint(self):
        # /map の 0° 方向（ロボットから 2 m 先）が空きになるまで待つ。
        deadline = time.time() + 40.0
        found = False
        while time.time() < deadline:
            self._spin(0.3)
            if self._map is not None and self._cell_from_robot(self._map, 2.0, 0.0) == 0:
                found = True
                break
        assert found, '/map の跳ね返りの無い向き（0°・2 m）が空きにならない'
        m = self._map
        # 跳ね返りの無い向き（ロボットから ±20°・1.5〜12 m）に塞がりが
        # 出ない（地図の外＝None は許す。塞がりだけ禁じる）。置き換え値が
        # max_laser_range 以下だと端点が塞がりになる（変異チェックで縛る）。
        pos = self._robot_in_map()
        assert pos is not None
        bad = []
        for cy in range(m.info.height):
            for cx in range(m.info.width):
                if int(m.data[cy * m.info.width + cx]) != 100:
                    continue
                x = m.info.origin.position.x + (cx + 0.5) * m.info.resolution
                y = m.info.origin.position.y + (cy + 0.5) * m.info.resolution
                dx, dy = x - pos[0], y - pos[1]
                dist = math.hypot(dx, dy)
                if 1.5 <= dist <= 12.0 and abs(math.degrees(math.atan2(dy, dx))) <= 20.0:
                    bad.append((round(dist, 2), round(math.degrees(math.atan2(dy, dx)), 1)))
        assert not bad, f'端点に塞がりが出た（max_laser_range 以下への置き換え疑い）: {bad[:5]}'
        # 死角の向き（55°）は不明のまま。
        assert self._cell_from_robot(m, 2.0, math.radians(55.0)) == -1, (
            '死角の向きが空きになった（死角まで置き換えている）')


if __name__ == '__main__':
    unittest.main()
