"""test_depth_brake_node.py — 本物の depth_obstacles と depth_brake を起動して縛る（launch_testing）。

低い箱へ近づく機体を合成の深度・TF・/cmd_vel で作る。パラメータは registry から生成した yaml。
仕様: docs/plan/detailed/DetailedDesign-depthcamera.md §7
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
from geometry_msgs.msg import Point, TransformStamped, Twist, Vector3
from rclpy.duration import Duration
from rclpy.qos import QoSDurabilityPolicy, QoSProfile, qos_profile_sensor_data
from sensor_msgs.msg import CameraInfo, Image, PointCloud2
from std_msgs.msg import Float32, String
from tf2_ros import StaticTransformBroadcaster, TransformBroadcaster
from th_system_msgs.msg import LimiterStatus, PersonTargets, SystemState

_DIR = os.path.dirname(__file__)
_LAUNCH = os.path.abspath(os.path.join(_DIR, '..', '..', 'th_bringup', 'launch'))
for _p in (_DIR, _LAUNCH):
    if _p not in sys.path:
        sys.path.insert(0, _p)
import params_generation as pg  # noqa: E402
from _depth_scene import F, H, K, LOW_BOX, R0, T0, W, WALL_FAR, render  # noqa: E402

_ROOT = tempfile.mkdtemp(prefix='depth_brake_')
_LOG = os.path.join(_ROOT, 'log', 'events.jsonl')
_LATCHED = QoSProfile(depth=1, durability=QoSDurabilityPolicy.TRANSIENT_LOCAL)


def _generated(name):
    out = os.path.join(_ROOT, 'generated')
    pg.run_generation(
        stage=4, sim=False, nodes=list(pg.REGISTRY_NODES), out_dir=out,
        registry_path=os.path.join(_DIR, '..', '..', 'th_params', 'config', 'registry.yaml'),
        calib_dir=os.path.join(_ROOT, 'no_calib'),
        overrides_path=os.path.join(_ROOT, 'no_overrides.yaml'))
    return os.path.join(out, name + '.yaml')


@pytest.mark.launch_test
def generate_test_description():
    return launch.LaunchDescription([
        launch_ros.actions.Node(
            package='th_perception', executable='depth_obstacles.py', name='depth_obstacles',
            output='screen', parameters=[_generated('depth_obstacles')]),
        launch_ros.actions.Node(
            package='th_perception', executable='depth_brake.py', name='depth_brake',
            output='screen',
            parameters=[_generated('depth_brake'), {'log_dir': os.path.dirname(_LOG)}]),
        launch_testing.actions.ReadyToTest(),
    ])


def _quat(r):
    w = np.sqrt(max(0., 1 + np.trace(r))) / 2
    return ((r[2, 1] - r[1, 2]) / (4 * w), (r[0, 2] - r[2, 0]) / (4 * w),
            (r[1, 0] - r[0, 1]) / (4 * w), w)


def _events():
    if not os.path.exists(_LOG):
        return []
    with open(_LOG, encoding='utf-8') as f:
        return [json.loads(x) for x in f]


class TestDepthBrake(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        rclpy.init()
        n = cls.n = rclpy.create_node('t_depth_brake')
        cls.st = []
        n.create_subscription(String, '/depth_camera/brake', lambda m: cls.st.append(json.loads(m.data)), 10)
        cls.top = []
        n.create_subscription(PointCloud2, '/depth_camera/obstacles', cls._cloud, 10)
        cls.ph = n.create_publisher(Float32, '/robot/height', _LATCHED)
        cls.pd = n.create_publisher(Image, '/depth_camera/depth', 5)
        cls.pi = n.create_publisher(CameraInfo, '/depth_camera/camera_info', 5)
        cls.pv = n.create_publisher(Twist, '/cmd_vel', 10)
        cls.pl = n.create_publisher(LimiterStatus, '/safety/limiter_status', qos_profile_sensor_data)
        cls.ps = n.create_publisher(SystemState, '/system/state', _LATCHED)
        cls.pp = n.create_publisher(PersonTargets, '/person/targets', 1)
        cls.stf, cls.tf = StaticTransformBroadcaster(n), TransformBroadcaster(n)
        cls.stf.sendTransform([cls._tf('base_footprint', 'depth_optical_frame', T0, _quat(R0)),
                               cls._tf('base_footprint', 'base_link', (0., 0., .1))])
        cls.people, cls.lidar = [], float('inf')
        end = time.monotonic() + 20
        while time.monotonic() < end and not (
                all(p.get_subscription_count() for p in (cls.pi, cls.pv, cls.pl, cls.ps, cls.pp))
                and cls.pd.get_subscription_count() >= 2
                and n.count_publishers('/depth_camera/brake')):
            rclpy.spin_once(n, timeout_sec=.1)
        cls.ps.publish(SystemState(mode='MANUAL', state='RUN', auto_brake=True))
        cls._spin(1.)

    @classmethod
    def _cloud(cls, m):
        z = np.frombuffer(bytes(m.data), '<f4').reshape(-1, 3)[:, 2]
        cls.top.append(float(z.max()) if len(z) else 0.)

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
            rclpy.spin_once(cls.n, timeout_sec=.005)

    def _run(self, x0, x1, v, boxes, sec=None, camera=True, cmd=None, lag=0.):
        """odom の x0 → x1 を速さ v で動く。boxes は odom の座標。毎秒 10 枚。"""
        n = round((sec if sec else abs(x1 - x0) / abs(v)) * 10)
        self.st.clear()
        for i in range(n + 1):
            x = x0 + (x1 - x0) * i / n
            now = self.n.get_clock().now().to_msg()
            # 本物と同じく odom の z=0 は床ではない
            m = self._tf('odom', 'base_footprint', (x - v * lag, 0., -.1))
            m.header.stamp = (self.n.get_clock().now() - Duration(seconds=lag)).to_msg()
            self.tf.sendTransform(m)
            t = Twist()
            t.linear.x = float(v if cmd is None else cmd)
            self.pv.publish(t)
            self.pl.publish(LimiterStatus(alive=True, action='PASS', nearest_obstacle_m=float(self.lidar)))
            if self.people:
                p = PersonTargets(is_lost=True, selected_index=-1)
                p.header.stamp, p.header.frame_id = now, 'base_link'
                p.candidates = [Point(x=a - x, y=b) for a, b in self.people]
                self.pp.publish(p)
            if camera:
                mm = render([((lo[0] - x, *lo[1:]), (hi[0] - x, *hi[1:])) for lo, hi in (*boxes, WALL_FAR)])
                info = CameraInfo(width=W, height=H)
                info.k = [F, 0., K[2], 0., F, K[3], 0., 0., 1.]
                d = Image(height=H, width=W, encoding='16UC1', step=W * 2)
                d.data = array('B', mm.astype('<u2').tobytes())
                for m in (info, d):
                    m.header.stamp, m.header.frame_id = now, 'depth_optical_frame'
                self.pi.publish(info)
                self.pd.publish(d)
            self._spin(.1)

    def _states(self):
        return [s['state'] for s in self.st]

    def test_1_silent_without_a_camera(self):
        self._run(0., .5, .5, [], camera=False)
        self.assertEqual(self.st, [])

    def test_2_low_box_is_remembered_after_it_leaves_the_view(self):
        self._run(0., 1.2, .5, [LOW_BOX])
        self.assertTrue(self.st and all(s['camera_ok'] for s in self.st[-3:]))
        self.assertEqual(set(self._states()), {'NONE'}, '遠いうちから警告した')
        self.assertGreater(self.st[-1]['remembered'], 3)
        self._run(1.2, 1.5, .5, [LOW_BOX])
        last = self.st[-1]
        self.assertEqual((last['state'], last['direction'], last['source']), ('STOP', 'forward', 'remembered'))
        self.assertAlmostEqual(last['distance_m'], .5, delta=.08)
        self.assertAlmostEqual(last['clearance_m'], .5 - .275, delta=.08)
        self.assertIn('SLOW', self._states())

    def test_3_event_is_written_when_it_ends(self):
        self._run(1.5, 1.5, 0., [LOW_BOX], sec=1.2)
        self.assertEqual(self.st[-1]['state'], 'NONE')
        e = _events()
        self.assertEqual(len(e), 1)
        self.assertEqual((e[0]['state'], e[0]['mode'], e[0]['auto_brake']), ('STOP', 'MANUAL', True))
        self.assertAlmostEqual(e[0]['started_at'], time.time(), delta=10)
        self.assertGreater(e[0]['watched_m'], .8)
        self.assertEqual(self.st[-1]['count'], 1)

    def test_4_left_to_the_lidar(self):
        # 走り出しは /cmd_vel が先に届き、LiDAR の距離は前の値（無し）のまま
        self._run(1.5, 1.5, 0., [LOW_BOX], sec=.8)
        before = self.st[-1]['count']
        self.pv.publish(Twist(linear=Vector3(x=.3)))
        self._spin(.12)
        type(self).lidar = .5
        self._run(1.5, 1.5, .3, [LOW_BOX], sec=1.)
        type(self).lidar = float('inf')
        self.assertEqual(self.st[-1]['count'], before, '走り出しの一瞬に反応した')
        self.assertEqual(set(self._states()), {'NONE'}, self.st)

    def test_5_camera_lost_is_not_a_fault_and_not_a_warning(self):
        self._run(1.5, 1.5, .3, [LOW_BOX], sec=2., camera=False)
        self.assertFalse(self.st[-1]['camera_ok'])
        self.assertEqual(self.st[-1]['state'], 'NONE')

    def test_6_things_near_person_candidates_are_remembered(self):
        # 人物検出の候補の多くは人ではない。低い箱が候補になっても、視野の下に入った後まで覚えて警告する
        self._run(-3., -3., 0., [], sec=1.)
        box = ((-1.0, -.2, 0.), (-.7, .2, .18))
        type(self).people = [(-.85, 0.)]
        self._run(-3., -1.55, .5, [box])
        type(self).people = []
        self.assertIn('SLOW', self._states())
        self.assertEqual(self.st[-1]['source'], 'remembered')

    def test_7_position_arriving_later_than_the_picture(self):
        # 実機の位置は無線で約 150 ms 遅れる。次の点群に置き換わって待ち続けると、見えていない扱いになる
        self._run(-3., -3., 0., [], sec=1.5, lag=.2)
        self.assertTrue(all(s['camera_ok'] for s in self.st[-2:]))
        table = ((-1.0, -.6, .66), (-.2, .6, .70))
        self._run(-3., -1.55, .5, [table], lag=.2)
        self.assertTrue(all(s['camera_ok'] for s in self.st))
        self.assertEqual(self.st[-1]['state'], 'SLOW')       # 位置が 10 cm 手前のままなので

    def test_8_never_publishes_a_velocity(self):
        info = self.n.get_publisher_names_and_types_by_node('depth_brake', '/')
        names = {k for k, _ in info}
        self.assertIn('/depth_camera/brake', names)
        self.assertEqual({k for k, t in info if 'geometry_msgs/msg/Twist' in t}, set())
        self.assertLessEqual(names, {'/depth_camera/brake', '/rosout', '/parameter_events'})

    def test_9_robot_height_decides_whether_a_beam_matters(self):
        # 下端 2.3 m の梁。機体が 2.0 m なら下を通れる。高さを上げたら、もう見えていなくても覚えていた分で警告する
        beam = ((-6., -2., 2.3), (-5.7, 2., 2.5))
        self._run(-8., -8., 0., [beam], sec=1.5)
        self.assertLess(self.top[-1], 2.0)
        self._run(-8., -6.55, .5, [beam])
        self.assertEqual(set(self._states()), {'NONE'})
        for bad in (9., float('nan'), 0.):
            self.ph.publish(Float32(data=bad))
            self._spin(.1)
        self._run(-6.55, -6.53, .1, [beam])
        self.assertEqual(set(self._states()), {'NONE'}, 'だめな高さを使った')
        self.ph.publish(Float32(data=3.))
        self._spin(.3)
        self._run(-6.53, -6.48, .3, [beam], sec=.6)
        self.assertIn(self.st[-1]['state'], ('SLOW', 'STOP'))
        self.assertEqual(self.st[-1]['source'], 'remembered')
        self._run(-8., -8., 0., [beam], sec=1.)
        self.assertGreater(self.top[-1], 2.2)       # いま見えている点も同じ高さで切る
        self.ph.publish(Float32(data=2.))
        self._spin(.3)
        self._run(-8., -8., 0., [beam], sec=.6)
        self.assertLess(self.top[-1], 2.0)
