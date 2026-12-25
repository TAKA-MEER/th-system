"""test_depth_obstacles_node.py — 本物の depth_obstacles を起動して入出力を縛る（launch_testing）。

パラメータは本番と同じく、registry から生成した yaml を渡す。
仕様: docs/plan/detailed/DetailedDesign-depthcamera.md §4.2
"""
import json
import os
import sys
import tempfile
import time
import unittest
from array import array

os.environ.setdefault('ROS_DOMAIN_ID', '77')

import launch
import launch_ros.actions
import launch_testing.actions
import numpy as np
import pytest
import rclpy
from geometry_msgs.msg import TransformStamped
from rclpy.qos import qos_profile_sensor_data
from sensor_msgs.msg import CameraInfo, Image, PointCloud2
from sensor_msgs_py import point_cloud2
from std_msgs.msg import String
from tf2_ros import StaticTransformBroadcaster

_DIR = os.path.dirname(__file__)
_LAUNCH = os.path.abspath(os.path.join(_DIR, '..', '..', 'th_bringup', 'launch'))
for _p in (_DIR, _LAUNCH):
    if _p not in sys.path:
        sys.path.insert(0, _p)
import params_generation as pg  # noqa: E402
from _depth_scene import F, H, K, R0, T0, TABLE, W, WALL_FAR, render  # noqa: E402


def _generated():
    gen = tempfile.mkdtemp(prefix='depth_obst_gen_')
    out = os.path.join(gen, 'generated')
    pg.run_generation(
        stage=4, sim=False, nodes=list(pg.REGISTRY_NODES), out_dir=out,
        registry_path=os.path.join(_DIR, '..', '..', 'th_params', 'config', 'registry.yaml'),
        calib_dir=os.path.join(gen, 'no_calib'),
        overrides_path=os.path.join(gen, 'no_overrides.yaml'))
    return os.path.join(out, 'depth_obstacles.yaml')


@pytest.mark.launch_test
def generate_test_description():
    return launch.LaunchDescription([
        launch_ros.actions.Node(
            package='th_perception', executable='depth_obstacles.py',
            name='depth_obstacles', output='screen', parameters=[_generated()]),
        launch_testing.actions.ReadyToTest(),
    ])


def _quat(r):
    w = np.sqrt(max(0., 1 + np.trace(r))) / 2
    return ((r[2, 1] - r[1, 2]) / (4 * w), (r[0, 2] - r[2, 0]) / (4 * w),
            (r[1, 0] - r[0, 1]) / (4 * w), w)


class TestDepthObstacles(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        rclpy.init()
        cls.n = rclpy.create_node('t_depth_obstacles')
        cls.pts, cls.st = [], []
        # どちらの QoS の受け手にも届くこと（点群は RELIABLE で受ける）
        cls.s1 = cls.n.create_subscription(
            PointCloud2, '/depth_camera/obstacles', cls.pts.append, 10)
        cls.s2 = cls.n.create_subscription(
            String, '/depth_camera/status', lambda m: cls.st.append(json.loads(m.data)), 10)
        cls.pd = cls.n.create_publisher(Image, '/depth_camera/depth', 5)
        cls.pi = cls.n.create_publisher(CameraInfo, '/depth_camera/camera_info', 5)
        end = time.monotonic() + 20
        while time.monotonic() < end and not (
                cls.pd.get_subscription_count() and cls.pi.get_subscription_count()
                and cls.n.count_publishers('/depth_camera/obstacles')):
            rclpy.spin_once(cls.n, timeout_sec=.1)
        cls._spin(1.0)

    @classmethod
    def tearDownClass(cls):
        cls.n.destroy_node()
        rclpy.shutdown()

    @classmethod
    def _spin(cls, sec):
        end = time.monotonic() + sec
        while time.monotonic() < end:
            rclpy.spin_once(cls.n, timeout_sec=.01)

    @classmethod
    def _img(cls, mm, sec=100, enc='16UC1'):
        m = Image()
        m.header.stamp.sec = sec
        m.header.frame_id = 'depth_optical_frame'
        m.height, m.width = mm.shape
        m.encoding, m.step = enc, mm.shape[1] * 2
        m.data = array('B', mm.astype('<u2').tobytes())
        return m

    @classmethod
    def _info(cls):
        m = CameraInfo()
        m.header.frame_id = 'depth_optical_frame'
        m.width, m.height = W, H
        m.k = [F, 0., K[2], 0., F, K[3], 0., 0., 1.]
        return m

    def _send(self, mm, sec):
        self.pts.clear()
        self.st.clear()
        self.pi.publish(self._info())
        self.pd.publish(self._img(mm, sec))
        end = time.monotonic() + 3
        while time.monotonic() < end and not (self.pts and self.st):
            rclpy.spin_once(self.n, timeout_sec=.05)
        self.assertTrue(self.pts and self.st, '結果が届かない')
        return self.pts[-1], self.st[-1]

    def test_1_silent_until_everything_is_known(self):
        # 何も来ない → 黙る。深度だけ来て camera_info・TF が無い間も黙る（落ちない）
        self._spin(1.0)
        for i in range(5):
            self.pd.publish(self._img(render((TABLE,)), 10 + i))
            self._spin(.1)
        self.pi.publish(self._info())
        self._spin(1.0)
        self.assertEqual((len(self.pts), len(self.st)), (0, 0))

    def test_2_table_in_base_footprint(self):
        t = TransformStamped()
        t.header.frame_id, t.child_frame_id = 'base_footprint', 'depth_optical_frame'
        (t.transform.translation.x, t.transform.translation.y,
         t.transform.translation.z) = map(float, T0)
        q = t.transform.rotation
        q.x, q.y, q.z, q.w = map(float, _quat(R0))
        type(self).br = StaticTransformBroadcaster(self.n)
        self.br.sendTransform(t)
        self._spin(1.5)
        # 前に送った深度で古い時刻の結果が出ていてもよい。ここからの 1 枚を見る
        c, s = self._send(render((TABLE, WALL_FAR), 2.5), 200)
        self.assertEqual((c.header.frame_id, c.header.stamp.sec), ('base_footprint', 200))
        self.assertEqual([f.name for f in c.fields], ['x', 'y', 'z'])
        p = np.array([[a[0], a[1], a[2]] for a in point_cloud2.read_points(
            c, field_names=('x', 'y', 'z'))])
        self.assertGreater(len(p), 10)
        self.assertLess(np.abs(p[:, 2] - .68).max(), .08)
        self.assertGreater(p[:, 0].min(), 1.7)
        self.assertLess(p[:, 0].max(), 2.7)
        self.assertTrue(s['floor_ok'])
        self.assertAlmostEqual(s['pitch_deg'], 2.5, delta=.4)
        self.assertAlmostEqual(s['roll_deg'], 0., delta=.4)
        self.assertEqual(s['points'], len(p))
        self.assertGreater(s['process_ms'], 0.)

    def test_3_empty_cloud_when_clear(self):
        c, s = self._send(render((WALL_FAR,)), 201)
        self.assertEqual((c.width * c.height, len(c.data), s['points']), (0, 0, 0))

    def test_4_uses_latest_and_survives_bad_input(self):
        # 形・型の違う画像は捨てる。落ちない
        self.pts.clear()
        self.pd.publish(self._img(np.zeros((10, 10), np.uint16), 300))
        self.pd.publish(self._img(render(()), 301, enc='32FC1'))
        self._spin(1.0)
        self.assertEqual(len(self.pts), 0)
        c, _ = self._send(render((TABLE,)), 302)
        self.assertEqual(c.header.stamp.sec, 302)
