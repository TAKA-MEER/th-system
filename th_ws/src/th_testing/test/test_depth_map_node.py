"""test_depth_map_node.py — 本物の depth_map を起動して入出力を縛る（launch_testing）。

パラメータは registry から生成した yaml を渡す。slam_control・slam_toolbox は試験側が代わりに出す。
仕様: Spec-onsite.md §4.0.4・DetailedDesign-depthcamera.md §5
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
from geometry_msgs.msg import Point, TransformStamped
from rclpy.qos import QoSDurabilityPolicy, QoSProfile
from sensor_msgs.msg import CameraInfo, Image, PointCloud2
from std_msgs.msg import String
from tf2_ros import StaticTransformBroadcaster, TransformBroadcaster
from th_system_msgs.msg import MapSessionStatus, PersonTargets, VenueMapInfo
from visualization_msgs.msg import Marker, MarkerArray

_DIR = os.path.dirname(__file__)
_LAUNCH = os.path.abspath(os.path.join(_DIR, '..', '..', 'th_bringup', 'launch'))
for _p in (_DIR, _LAUNCH):
    if _p not in sys.path:
        sys.path.insert(0, _p)
import params_generation as pg  # noqa: E402
from _depth_scene import F, H, K, R0, T0, TABLE, W, WALL_FAR, off_box, render  # noqa: E402

_ROOT = tempfile.mkdtemp(prefix='depth_map_')
_FILE = os.path.join(_ROOT, 'venue', 'map.depth.npz')
os.makedirs(os.path.dirname(_FILE))
_LATCHED = QoSProfile(depth=1, durability=QoSDurabilityPolicy.TRANSIENT_LOCAL)


def _generated():
    out = os.path.join(_ROOT, 'generated')
    pg.run_generation(
        stage=4, sim=False, nodes=list(pg.REGISTRY_NODES), out_dir=out,
        registry_path=os.path.join(_DIR, '..', '..', 'th_params', 'config', 'registry.yaml'),
        calib_dir=os.path.join(_ROOT, 'no_calib'),
        overrides_path=os.path.join(_ROOT, 'no_overrides.yaml'))
    return os.path.join(out, 'depth_map.yaml')


@pytest.mark.launch_test
def generate_test_description():
    return launch.LaunchDescription([
        launch_ros.actions.Node(
            package='th_perception', executable='depth_map.py', name='depth_map',
            output='screen',
            parameters=[_generated(), {'venue_map_dir': os.path.dirname(_FILE)}]),
        launch_testing.actions.ReadyToTest(),
    ])


def _quat(r):
    w = np.sqrt(max(0., 1 + np.trace(r))) / 2
    return ((r[2, 1] - r[1, 2]) / (4 * w), (r[0, 2] - r[2, 0]) / (4 * w),
            (r[1, 0] - r[0, 1]) / (4 * w), w)


class TestDepthMap(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        rclpy.init()
        n = cls.n = rclpy.create_node('t_depth_map')
        cls.pts, cls.st = [], []
        n.create_subscription(PointCloud2, '/depth_map/obstacles', cls.pts.append, _LATCHED)
        n.create_subscription(
            String, '/depth_map/status', lambda m: cls.st.append(json.loads(m.data)), _LATCHED)
        cls.pd = n.create_publisher(Image, '/depth_camera/depth', 5)
        cls.pc = n.create_publisher(Image, '/depth_camera/color', 5)
        cls.pi = n.create_publisher(CameraInfo, '/depth_camera/camera_info', 5)
        cls.ps = n.create_publisher(MapSessionStatus, '/map_session/status', _LATCHED)
        cls.pv = n.create_publisher(VenueMapInfo, '/map_session/venue_map', _LATCHED)
        cls.pp = n.create_publisher(PersonTargets, '/person/targets', 1)
        cls.people = []
        cls.pg = n.create_publisher(MarkerArray, '/slam_toolbox/graph_visualization', 10)
        cls.stf, cls.tf = StaticTransformBroadcaster(n), TransformBroadcaster(n)
        t = cls._tf('base_footprint', 'depth_optical_frame', T0, _quat(R0))
        cls.stf.sendTransform([t, cls._tf('base_footprint', 'base_link', (0., 0., .1))])
        cls.at = (0., 0.)
        end = time.monotonic() + 20
        while time.monotonic() < end and not (
                all(p.get_subscription_count() for p in (cls.pd, cls.pc, cls.pi, cls.ps, cls.pv, cls.pg, cls.pp))
                and n.count_publishers('/depth_map/obstacles')):
            rclpy.spin_once(n, timeout_sec=.1)
        cls._spin(1.0)

    @classmethod
    def tearDownClass(cls):
        cls.n.destroy_node()
        rclpy.shutdown()

    @classmethod
    def _tf(cls, a, b, xyz, q=(0., 0., 0., 1.)):
        t = TransformStamped()
        t.header.stamp = cls.n.get_clock().now().to_msg()
        t.header.frame_id, t.child_frame_id = a, b
        t.transform.translation.x, t.transform.translation.y, t.transform.translation.z = map(float, xyz)
        r = t.transform.rotation
        r.x, r.y, r.z, r.w = map(float, q)
        return t

    @classmethod
    def _spin(cls, sec):
        end = time.monotonic() + sec
        while time.monotonic() < end:
            rclpy.spin_once(cls.n, timeout_sec=.01)

    def _status(self, iid, mode):
        m = MapSessionStatus(slot='VENUE', session_id='venue', mode=mode, instance_id=iid)
        m.header.stamp = self.n.get_clock().now().to_msg()
        self.ps.publish(m)
        self._spin(.3)

    def _venue(self, sec, iid):
        m = VenueMapInfo(exists=bool(sec), instance_id=iid)
        m.saved_at.sec = sec
        self.pv.publish(m)
        self._spin(.7)

    def _graph(self, nodes, stamp=None):
        a = MarkerArray()
        for i, (x, y) in nodes.items():
            m = Marker(ns='slam_toolbox', id=i, type=Marker.SPHERE)
            m.header.frame_id = 'map'
            m.header.stamp = stamp or self.n.get_clock().now().to_msg()
            m.pose.position.x, m.pose.position.y = float(x), float(y)
            a.markers.append(m)
        for i in range(3):          # 本物と同じく、線の印（番号が重なる）も混ざる
            e = Marker(ns='slam_toolbox_edges', id=i, type=Marker.LINE_LIST)
            e.header = a.markers[0].header
            a.markers.append(e)
        self.pg.publish(a)
        self._spin(.3)

    def _see(self, boxes, sec=2.0, tf=True):
        """0.1 秒ごとに深度・色・位置を流す。"""
        mm = render(tuple(boxes) + (WALL_FAR,))
        info = CameraInfo(width=W, height=H)
        info.k = [F, 0., K[2], 0., F, K[3], 0., 0., 1.]
        for _ in range(int(sec * 10)):
            now = self.n.get_clock().now().to_msg()
            d = Image(height=H, width=W, encoding='16UC1', step=W * 2)
            c = Image(height=H, width=W, encoding='rgb8', step=W * 3)
            d.data = array('B', mm.astype('<u2').tobytes())
            c.data = array('B', bytes((200, 100, 50)) * (H * W))
            for m in (info, c, d):
                m.header.stamp, m.header.frame_id = now, 'depth_optical_frame'
            if tf:
                self.tf.sendTransform(self._tf('map', 'base_footprint', (*self.at, -.1)))   # 本物と同じく、map の z=0 は床ではない
            if self.people:             # base_link は base_footprint の真上（x・y・向きは同じ）
                t = PersonTargets(is_lost=True, selected_index=-1)
                t.header.stamp, t.header.frame_id = now, 'base_link'
                t.candidates = [Point(x=float(x), y=float(y)) for x, y in self.people]
                self.pp.publish(t)
            self.pi.publish(info)
            self.pc.publish(c)
            self.pd.publish(d)
            self._spin(.1)
        self._spin(1.3)             # 出力は毎秒 1 回まで

    def _cloud(self):
        m = self.pts[-1]
        self.assertEqual(m.header.frame_id, 'map')
        self.assertEqual([f.name for f in m.fields], ['x', 'y', 'z', 'rgb'])
        a = np.frombuffer(bytes(m.data), np.uint8).reshape(-1, m.point_step)
        return a[:, :12].copy().view('<f4').reshape(-1, 3), a[:, 12:15]

    def test_1_nothing_without_a_map(self):
        self._venue(0, '')
        self._status('i1', 'UNLOADED')
        self._see([TABLE], 1.0)
        self.assertTrue(not self.pts or self.pts[-1].width == 0)

    def test_2_map_save_and_correction(self):
        self.at = (1., 2.)
        self._status('i1', 'MAPPING')
        self._see([TABLE], .5, tf=False)
        self.assertTrue(not self.pts or self.pts[-1].width == 0, '位置が無いのに積んだ')
        self._graph({0: (0., 0.), 1: (.5, 1.), 2: (1., 2.)})
        self._see([TABLE])
        p, c = self._cloud()
        here = tuple(np.array(TABLE) + [1., 2., 0.])
        self.assertGreater(len(p), 10)
        self.assertLess(off_box(p, here).max(), .07)
        self.assertAlmostEqual(float(np.median(p[:, 2])), .67, delta=.03)   # 床から測った高さ
        self.assertTrue(np.all(c == (50, 100, 200)))      # PointCloud2 の rgb は B・G・R の順
        self._graph({0: (0., 0.), 1: (.5, 1.), 2: (1., 2.)})
        # 地図を切り替える前の通知が遅れて届いても、補正とみなさない
        old = self.n.get_clock().now().to_msg()
        old.sec -= 60
        self._graph({0: (3., 3.)}, old)
        self._graph({0: (0., .3), 1: (.5, 1.3), 2: (1., 2.3)})
        self._spin(1.3)
        p, _ = self._cloud()
        self.assertLess(off_box(p, tuple(np.array(here) + [0, .3, 0])).max(), .09)
        self.assertGreater(len(p), 10)
        self.assertFalse(os.path.exists(_FILE))
        self._venue(1000, 'i1')
        self.assertTrue(os.path.exists(_FILE))
        self._spin(1.2)
        self.assertEqual(self.st[-1]['file'], 'saved')

    def test_3_open_uses_the_file_and_clears_for_the_day(self):
        raw = open(_FILE, 'rb').read()
        self._status('i2', 'UNLOADED')
        self._spin(1.3)
        self.assertEqual(self.pts[-1].width, 0)
        self._status('i1', 'LOCALIZING')
        self._spin(1.3)
        s = self.st[-1]
        self.assertEqual((s['file'], s['mode'], s['instance_id']), ('loaded', 'LOCALIZING', 'i1'))
        self.assertGreater(s['points'], 10)
        self.assertEqual(s['stored'], s['points'])
        self.assertEqual(self.pts[-1].width, s['points'])
        self.at = (1., 2.3)
        self._see([])
        s = self.st[-1]
        self.assertEqual((s['points'], s['stored']), (0, 0))
        self.assertGreater(s['cleared'], 10)
        self._venue(2000, 'i1')
        self.assertEqual(open(_FILE, 'rb').read(), raw)

    def test_4_other_map_does_not_use_the_file(self):
        self._status('i3', 'MAPPING')
        self._spin(1.3)
        s = self.st[-1]
        self.assertEqual((s['file'], s['points']), ('mismatch', 0))

    def test_5_unseen_floor_frames_are_not_used(self):
        # 目の前が壁で床が見えない枚は、置く所が確かでないので使わない
        self._see([((.7, -2., 0.), (.8, 2., 2.5))], 1.5)
        self.assertEqual(self.st[-1]['points'], 0)

    def test_6_people_are_not_added(self):
        # 天板の手前の角に 2 人。選んだ人がいなくても（is_lost）、見つけた全員の周りを積まない
        self.at = (1., 2.)
        type(self).people = [(1.8, .6), (1.8, -.6)]
        self._status('i6', 'MAPPING')
        self._see([TABLE])
        p, _ = self._cloud()
        self.assertGreater(len(p), 3)
        for x, y in self.people:
            self.assertGreater(np.hypot(p[:, 0] - 1. - x, p[:, 1] - 2. - y).min(), .42)
        # 見つからなくなって 1 秒たてば積む
        type(self).people = []
        self._see([TABLE], 3.)
        q, _ = self._cloud()
        self.assertLess(np.hypot(q[:, 0] - 2.8, q[:, 1] - 2.6).min(), .15)
        self.assertGreater(len(q), len(p))
        self.assertIs(self.st[-1]['planning'], False)
