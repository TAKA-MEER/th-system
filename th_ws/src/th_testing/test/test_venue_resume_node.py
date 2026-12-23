"""
test_venue_resume_node.py
=========================
試験準備の「続きから再開」（Spec-onsite.md §2）を、本物の slam_toolbox
（bringup と同じ map_and_localization_slam_toolbox_node・slam_params.yaml）と
本物の slam_control・pin_registrar で通しで確かめる（launch_testing）。

世界は長い廊下の合成スキャン（レンジ 4 m）。待機場所の左側を作って保存し、
制御系の起動し直し（地図の破棄→slam_toolbox の作り直し＝生存世代が変わる）の
あとで「続きから再開」し、右側を書き足して保存する。odom はわざとずらす
（起動し直すと odom は地図と一致しない）。

確かめること:
  a. 開き直したあとの保存に、前の範囲（左の端の箱）と足した範囲（右の端の箱）の
     両方がある（開いてから地図作成の形が効いていること）
  b. 続きの自己位置が待機場所の姿勢から始まる
  c. 持っている地図のときは slam_toolbox を作り直さない
  d. 壊れた地図ファイルは失敗を返し、地図作成を始めず、保存してあるファイルに触らない

rclpy・numpy が要るためホストでは走らない（Docker のみ）。
"""
import math
import os
import signal
import tempfile
import time
import unittest

import numpy as np
import pytest
import rclpy
import yaml

import launch
import launch_ros.actions
import launch_testing
import launch_testing.actions

from geometry_msgs.msg import TransformStamped
from nav_msgs.msg import OccupancyGrid
from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
                       QoSReliabilityPolicy)
from rclpy.time import Time
from sensor_msgs.msg import LaserScan
from std_msgs.msg import Bool
from std_srvs.srv import Trigger
from tf2_msgs.msg import TFMessage
from tf2_ros import Buffer, TransformListener
from th_system_msgs.msg import MapSessionStatus, PinList, SystemState
from th_system_msgs.srv import OpenMapSession, RegisterPin

_THIS_DIR = os.path.dirname(os.path.abspath(__file__))
_BRINGUP = os.path.join(_THIS_DIR, '..', '..', 'th_bringup')

# launch の記述とテスト本体は同じプロセスなので、ここで作った場所を共有する。
_ROOT = tempfile.mkdtemp(prefix='venue_resume_')
_VENUE_DIR = os.path.join(_ROOT, 'venue')
_BASE = os.path.join(_VENUE_DIR, 'map')
os.makedirs(_VENUE_DIR, exist_ok=True)

N_BEAMS = 360
RANGE_M = 4.0
HOME = (-0.5, 0.3, 0.0)
# 起動し直したあとの odom（地図の座標と一致しない）
ODOM_OFFSET = (5.0, 3.0, 0.7)
LEFT_ONLY = (-6.7, 1.2)     # 左の端の箱（1 回目にしか見えない）
RIGHT_ONLY = (7.6, -1.2)    # 右の端の箱（続きでしか見えない）

_LATCHED = QoSProfile(
    depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
    durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
    history=QoSHistoryPolicy.KEEP_LAST)


def _rect(x0, y0, w, h):
    x1, y1 = x0 + w, y0 + h
    return [(x0, y0, x1, y0), (x1, y0, x1, y1), (x1, y1, x0, y1), (x0, y1, x0, y0)]


_SEGS = np.array(
    _rect(-9, -2, 18, 4)
    + [s for box in [
        (-7.3, 1.2, 0.6, 0.8), (-6.0, -2, 0.4, 0.9), (-4.1, 1.5, 0.9, 0.5),
        (-2.4, -2, 0.5, 0.6), (-0.9, 1.3, 0.3, 0.7), (1.4, -2, 0.8, 0.7),
        (2.9, 1.4, 0.4, 0.6), (4.8, -2, 0.3, 1.0), (6.0, 1.1, 0.7, 0.9),
        (7.4, -2, 0.5, 0.8)] for s in _rect(*box)], float)


def _raycast(x, y, yaw):
    a = np.linspace(-math.pi, math.pi, N_BEAMS, endpoint=False) + yaw
    dx, dy = np.cos(a)[:, None], np.sin(a)[:, None]
    ex, ey = _SEGS[:, 2] - _SEGS[:, 0], _SEGS[:, 3] - _SEGS[:, 1]
    den = dx * ey - dy * ex
    with np.errstate(divide='ignore', invalid='ignore'):
        t = ((_SEGS[:, 0] - x) * ey - (_SEGS[:, 1] - y) * ex) / den
        u = ((_SEGS[:, 0] - x) * dy - (_SEGS[:, 1] - y) * dx) / den
    t = np.where((np.abs(den) > 1e-9) & (t > 0) & (u >= 0) & (u <= 1), t, np.inf)
    return [float(v) if v <= RANGE_M else float('inf') for v in t.min(axis=1)]


@pytest.mark.launch_test
def generate_test_description():
    tf = launch_ros.actions.Node(
        package='tf2_ros', executable='static_transform_publisher', name='laser_tf',
        arguments=['0', '0', '0', '0', '0', '0', 'base_link', 'laser_link'])
    slam = launch_ros.actions.Node(
        package='slam_toolbox',
        executable='map_and_localization_slam_toolbox_node',
        name='slam_toolbox',
        parameters=[
            os.path.join(_BRINGUP, 'config', 'slam_params.yaml'),
            {'use_sim_time': False, 'scan_topic': '/scan',
             'max_laser_range': RANGE_M, 'minimum_time_interval': 0.0,
             'map_update_interval': 0.5}],
        respawn=True, respawn_delay=2.0, output='screen')
    slam_control = launch_ros.actions.Node(
        package='th_config_manager', executable='slam_control.py',
        name='slam_control',
        parameters=[{'startup_mapping': True, 'venue_map_dir': _VENUE_DIR,
                     'map_dir': os.path.join(_ROOT, 'routes')}],
        output='screen')
    registrar = launch_ros.actions.Node(
        package='th_onsite', executable='pin_registrar.py', name='pin_registrar',
        parameters=[{'venue_dir': _VENUE_DIR}], output='screen',
        respawn=True, respawn_delay=1.0)
    return launch.LaunchDescription([
        tf, slam, slam_control, registrar,
        launch_testing.actions.ReadyToTest(),
    ]), {}


class TestVenueResume(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        rclpy.init()

    @classmethod
    def tearDownClass(cls):
        rclpy.shutdown()

    def setUp(self):
        self.node = rclpy.create_node('test_venue_resume_client')
        self.pub_scan = self.node.create_publisher(LaserScan, '/scan', 10)
        self.pub_state = self.node.create_publisher(SystemState, '/system/state', _LATCHED)
        self.pub_tf = self.node.create_publisher(TFMessage, '/tf', 10)
        self.status = None
        self.pins = None
        self.map = None
        self.mapping = None
        self.node.create_subscription(
            MapSessionStatus, '/map_session/status',
            lambda m: setattr(self, 'status', m), _LATCHED)
        self.node.create_subscription(
            PinList, '/onsite/pins', lambda m: setattr(self, 'pins', m), _LATCHED)
        self.node.create_subscription(
            OccupancyGrid, '/map', lambda m: setattr(self, 'map', m), _LATCHED)
        self.node.create_subscription(
            Bool, '/slam_control/mapping_active',
            lambda m: setattr(self, 'mapping', m.data), _LATCHED)
        self.tf_buffer = Buffer()
        self.tf_listener = TransformListener(self.tf_buffer, self.node)
        self.odom_offset = (0.0, 0.0, 0.0)
        self.robot = HOME
        # state と TF・スキャンは、サービスの応答を待つ間も流し続ける。
        self.node.create_timer(0.2, self._publish_state)
        self.node.create_timer(0.1, self._publish_robot)
        self.open_cli = self.node.create_client(OpenMapSession, '/map_session/open')
        self.discard_cli = self.node.create_client(Trigger, '/slam_control/discard_map')
        self.register_cli = self.node.create_client(RegisterPin, '/onsite/register_pin')

    def tearDown(self):
        self.node.destroy_node()

    # ── 流すもの ────────────────────────────────────────
    def _publish_state(self):
        msg = SystemState()
        msg.mode = 'PREP'
        msg.state = 'MAPPING'
        self.pub_state.publish(msg)

    def _publish_robot(self):
        x, y, yaw = self.robot
        ox, oy, oa = self.odom_offset
        now = self.node.get_clock().now().to_msg()
        t = TransformStamped()
        t.header.stamp = now
        t.header.frame_id = 'odom'
        t.child_frame_id = 'base_link'
        t.transform.translation.x = ox + math.cos(oa) * x - math.sin(oa) * y
        t.transform.translation.y = oy + math.sin(oa) * x + math.cos(oa) * y
        t.transform.rotation.z = math.sin((yaw + oa) / 2.0)
        t.transform.rotation.w = math.cos((yaw + oa) / 2.0)
        self.pub_tf.publish(TFMessage(transforms=[t]))
        scan = LaserScan()
        scan.header.stamp = now
        scan.header.frame_id = 'laser_link'
        scan.angle_min = -math.pi
        scan.angle_increment = 2 * math.pi / N_BEAMS
        scan.angle_max = math.pi - scan.angle_increment
        scan.range_min = 0.2
        scan.range_max = 12.0
        scan.ranges = _raycast(x, y, yaw)
        self.pub_scan.publish(scan)

    # ── 道具 ────────────────────────────────────────────
    def _spin(self, duration):
        end = time.monotonic() + duration
        while time.monotonic() < end:
            rclpy.spin_once(self.node, timeout_sec=0.02)

    def _wait(self, cond, what, timeout=60.0):
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            rclpy.spin_once(self.node, timeout_sec=0.02)
            if cond():
                return
        self.fail(f'{timeout:.0f}秒待っても {what} にならない')

    def _call(self, cli, req, timeout=180.0):
        self.assertTrue(cli.wait_for_service(timeout_sec=60.0), cli.srv_name)
        future = cli.call_async(req)
        self._wait(future.done, f'{cli.srv_name} の応答', timeout)
        return future.result()

    def _open(self, mode):
        req = OpenMapSession.Request()
        req.slot, req.session_id, req.mode = 'VENUE', 'venue', mode
        return self._call(self.open_cli, req)

    def _drive(self, *points):
        for (x0, y0), (x1, y1) in zip(points, points[1:]):
            steps = max(1, int(math.hypot(x1 - x0, y1 - y0) / 0.1))
            for i in range(steps + 1):
                self.robot = (x0 + (x1 - x0) * i / steps,
                              y0 + (y1 - y0) * i / steps, 0.0)
                self._spin(0.12)
        self._spin(1.0)

    def _restart_control(self):
        """制御系の起動し直しに当たる。生存世代が変わり、pin_registrar も立ち上げ直す。"""
        before = self.status.instance_id
        res = self._call(self.discard_cli, Trigger.Request())
        self.assertTrue(res.success, res.message)
        self._wait(lambda: self.status.instance_id != before
                   and self.mapping is False, '破棄後の新しい生存世代')
        self._spin(1.0)
        self.pins = None
        killed = 0
        for entry in os.listdir('/proc'):
            if not entry.isdigit() or int(entry) == os.getpid():
                continue
            try:
                with open(f'/proc/{entry}/cmdline', 'rb') as f:
                    argv = f.read().split(b'\0')
            except OSError:
                continue
            if any(a.endswith(b'/pin_registrar.py') for a in argv):
                os.kill(int(entry), signal.SIGTERM)
                killed += 1
        self.assertGreater(killed, 0, 'pin_registrar が見つからない')
        # 世代の通知を受けたあとまで待つ（起動直後の 1 通目だけを見ない）。
        self._spin(8.0)
        self.assertIsNotNone(self.pins, '立ち上げ直した pin_registrar の /onsite/pins が無い')

    def _map_pose(self):
        tf = self.tf_buffer.lookup_transform('map', 'base_link', Time())
        return (tf.transform.translation.x, tf.transform.translation.y)

    def _occupied_near(self, point, radius=0.3):
        m = self.map
        grid = np.array(m.data, dtype=np.int8).reshape(m.info.height, m.info.width)
        cx = int((point[0] - m.info.origin.position.x) / m.info.resolution)
        cy = int((point[1] - m.info.origin.position.y) / m.info.resolution)
        k = int(radius / m.info.resolution)
        sub = grid[max(cy - k, 0):max(cy + k + 1, 0), max(cx - k, 0):max(cx + k + 1, 0)]
        return int((sub > 50).sum())

    def _saved_bytes(self):
        out = {}
        for name in ('map.posegraph', 'map.data', 'map.instance_id', 'pins.yaml'):
            with open(os.path.join(_VENUE_DIR, name), 'rb') as f:
                out[name] = f.read()
        return out

    # ── 本体 ────────────────────────────────────────────
    def test_resume_keeps_saved_area_and_adds_new_area(self):
        self._wait(lambda: self.status is not None and self.status.mode == 'MAPPING',
                   '起動直後の地図作成中')
        self._spin(3.0)
        # 1 日目: 左側を作り、待機場所を登録して保存する。
        self._drive(HOME[:2], (-4.5, 0.0), HOME[:2])
        req = RegisterPin.Request()
        req.kind, req.method = 'HOME', 'ROBOT_POSE'
        res = self._call(self.register_cli, req)
        self.assertTrue(res.success, res.message)
        res = self._open('save')
        self.assertTrue(res.success, res.message)
        first_id = self.status.instance_id
        with open(os.path.join(_VENUE_DIR, 'pins.yaml'), encoding='utf-8') as f:
            self.assertEqual(yaml.safe_load(f)['map_instance_id'], first_id)

        # 持っている地図なら開き直さない（生存世代も地図も変わらない）。
        res = self._open('resume')
        self.assertTrue(res.success, res.message)
        self.assertIn('のまま', res.message)

        # 起動し直し。odom は地図と一致しなくなる。機体は待機場所に置く。
        self.odom_offset = ODOM_OFFSET
        self.robot = HOME
        self._restart_control()
        self.assertNotEqual(self.status.instance_id, first_id)
        self.assertEqual(self.pins.map_instance_id, first_id,
                         'ピンの生存世代がいまの地図の値に書き換わった')

        res = self._open('resume')
        self.assertTrue(res.success, res.message)
        self._wait(lambda: self.status.mode == 'MAPPING'
                   and self.status.instance_id == first_id and self.status.dirty
                   and self.mapping is True, '再開後の地図作成中（前の世代・未保存）', 10.0)
        self._spin(2.0)
        x, y = self._map_pose()
        self.assertLess(math.hypot(x - HOME[0], y - HOME[1]), 0.15,
                        f'待機場所の姿勢から始まっていない: {(x, y)}')

        # 右側を書き足して保存し、起動し直して開き直す。
        self._drive(HOME[:2], (5.2, 0.0))
        res = self._open('save')
        self.assertTrue(res.success, res.message)
        self._drive((5.2, 0.0), HOME[:2])
        self._restart_control()
        self.map = None
        res = self._open('reload')
        self.assertTrue(res.success, res.message)
        self._wait(lambda: self.map is not None
                   and self._occupied_near(LEFT_ONLY) > 0
                   and self._occupied_near(RIGHT_ONLY) > 0,
                   '保存した地図に左（前の範囲）と右（足した範囲）の両方がある', 30.0)

        # 壊れた地図ファイル: slam_toolbox は応答を返すが読めていない。
        with open(_BASE + '.posegraph', 'rb') as f:
            good = f.read()
        with open(_BASE + '.posegraph', 'wb') as f:
            f.write(good[:len(good) // 2])
        self._restart_control()
        before = self._saved_bytes()
        res = self._open('resume')
        self.assertFalse(res.success, '壊れた地図で続きから始まった')
        self._spin(3.0)
        self.assertFalse(self.mapping, '開けないのに地図作成を始めた')
        self.assertNotEqual(self.status.mode, 'MAPPING')
        self.assertEqual(self._saved_bytes(), before, '保存してあるファイルを書き換えた')
        self.assertEqual(
            [n for n in os.listdir(_VENUE_DIR) if 'resume_check' in n], [],
            '確かめ用のファイルが残った')

        # 失敗したあと（空の地図を持つ）に、もう一度押しても「続ける」にならない。
        res = self._open('resume')
        self.assertFalse(res.success, '空の地図のまま続きから始まった')


if __name__ == '__main__':
    unittest.main()
