"""test_sim_link_delay_node.py — 本物の sim_link_delay を起動して遅れ・途絶・形を縛る（launch_testing）。

仕様: docs/plan/detailed/DetailedDesign-depthcamera.md §1.1・§2
"""
import os
import time
import unittest
from array import array

os.environ.setdefault('ROS_DOMAIN_ID', '77')

import launch
import launch_ros.actions
import pytest
import launch_testing.actions
import rclpy
from geometry_msgs.msg import Twist
from rcl_interfaces.msg import Parameter, ParameterType, ParameterValue
from rcl_interfaces.srv import SetParameters
from rclpy.qos import qos_profile_sensor_data
from sensor_msgs.msg import CameraInfo, Image, LaserScan


@pytest.mark.launch_test
def generate_test_description():
    return launch.LaunchDescription([
        launch_ros.actions.Node(
            package='th_perception', executable='sim_link_delay.py',
            name='sim_link_delay', output='screen',
            parameters=[{'link_enabled': True, 'depth_enabled': True,
                         'scan_delay_ms': 85.0, 'cmd_delay_ms': 150.0,
                         'depth_delay_ms': 34.0}]),
        launch_testing.actions.ReadyToTest(),
    ])


class TestSimLinkDelay(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        rclpy.init()
        cls.n = rclpy.create_node('t_sim_link_delay')
        cls.got = {}

        def sub(typ, name, qos):
            def cb(m):
                cls.got.setdefault(name, []).append((time.monotonic(), m))
            return cls.n.create_subscription(typ, name, cb, qos)
        cls.subs = [sub(LaserScan, '/scan', qos_profile_sensor_data),
                    sub(Twist, '/sim/cmd_vel', 10),
                    sub(Image, '/depth_camera/depth', qos_profile_sensor_data),
                    sub(Image, '/depth_camera/color', qos_profile_sensor_data),
                    sub(CameraInfo, '/depth_camera/camera_info', qos_profile_sensor_data)]
        p = cls.n.create_publisher
        cls.p_scan = p(LaserScan, '/sim/scan', qos_profile_sensor_data)
        cls.p_cmd = p(Twist, '/cmd_vel', 10)
        cls.p_depth = p(Image, '/sim/depth/image', qos_profile_sensor_data)
        cls.p_color = p(Image, '/sim/depth/color', qos_profile_sensor_data)
        cls.p_info = p(CameraInfo, '/sim/depth/camera_info', qos_profile_sensor_data)
        pubs = (cls.p_scan, cls.p_cmd, cls.p_depth, cls.p_color, cls.p_info)
        end = time.monotonic() + 20
        while time.monotonic() < end and not (
                all(x.get_subscription_count() for x in pubs)
                and all(cls.n.count_publishers(s.topic_name) for s in cls.subs)):
            rclpy.spin_once(cls.n, timeout_sec=0.1)
        cls._spin(1.0)

    @classmethod
    def tearDownClass(cls):
        cls.n.destroy_node()
        rclpy.shutdown()

    @classmethod
    def _spin(cls, sec):
        end = time.monotonic() + sec
        while time.monotonic() < end:
            rclpy.spin_once(cls.n, timeout_sec=0.005)

    def _lags(self, pub, make, topic, key, count=20):
        self.got.pop(topic, None)
        sent = {}
        for i in range(1, count + 1):
            m = make(i)
            sent[i] = time.monotonic()
            pub.publish(m)
            self._spin(0.05)
        self._spin(0.5)
        got = self.got.get(topic, [])
        self.assertGreaterEqual(len(got), count - 2, f'{topic} が届かない')
        lag = sorted(t - sent[key(m)] for t, m in got)
        return lag[len(lag) // 2], lag[0], got

    @staticmethod
    def _stamped(typ, i):
        m = typ()
        m.header.stamp.sec = 1000 + i
        m.header.frame_id = 'f'
        return m

    @staticmethod
    def _i(m):
        return m.header.stamp.sec - 1000

    def _depth(self, i):
        m = self._stamped(Image, i)
        m.width, m.height, m.encoding, m.step = 212, 120, '32FC1', 212 * 4
        m.data = array('B', array('f', [float('nan')] + [1.5] * (212 * 120 - 1)).tobytes())
        return m

    def test_1_scan_delay_and_stamp(self):
        med, low, got = self._lags(
            self.p_scan, lambda i: self._stamped(LaserScan, i), '/scan', self._i)
        self.assertGreaterEqual(low, 0.084)
        self.assertLess(med, 0.105)
        self.assertEqual(got[0][1].header.frame_id, 'f')

    def test_2_cmd_delay(self):
        def make(i):
            m = Twist()
            m.linear.x = float(i)
            return m
        med, low, _ = self._lags(
            self.p_cmd, make, '/sim/cmd_vel', lambda m: int(m.linear.x))
        self.assertGreaterEqual(low, 0.149)
        self.assertLess(med, 0.170)

    def test_3_depth_format_and_delay(self):
        med, low, got = self._lags(
            self.p_depth, self._depth, '/depth_camera/depth', self._i)
        self.assertGreaterEqual(low, 0.033)
        self.assertLess(med, 0.075)
        m = got[-1][1]
        self.assertEqual((m.encoding, m.width, m.height, m.step, m.is_bigendian),
                         ('16UC1', 212, 120, 424, 0))
        z = array('H', bytes(m.data))
        self.assertEqual((len(z), z[0], z[1], z[-1]), (212 * 120, 0, 1500, 1500))

    def test_3b_camera_info_centre_is_corrected(self):
        def make(i):
            m = self._stamped(CameraInfo, i)
            m.width, m.height = 212, 120
            m.k = [111.7, 0., 106.5, 0., 111.7, 60.5, 0., 0., 1.]
            m.p = [111.7, 0., 106.5, 0., 0., 111.7, 60.5, 0., 0., 0., 1., 0.]
            return m
        _, _, got = self._lags(
            self.p_info, make, '/depth_camera/camera_info', self._i)
        m = got[-1][1]
        self.assertEqual((m.k[0], m.k[2], m.k[5], m.p[2], m.p[6]),
                         (111.7, 105.5, 59.5, 105.5, 59.5))

    def test_4_outage_stops_only_depth_and_recovers(self):
        self._set_drop(1.0)
        for x in ('/depth_camera/depth', '/depth_camera/color',
                  '/depth_camera/camera_info', '/scan'):
            self.got.pop(x, None)

        def burst():
            for i in range(1, 11):
                self.p_depth.publish(self._depth(i))
                self.p_color.publish(self._stamped(Image, i))
                self.p_info.publish(self._stamped(CameraInfo, i))
                self.p_scan.publish(self._stamped(LaserScan, i))
                self._spin(0.05)
            self._spin(0.4)
        burst()
        # カメラが切れたら 3 つとも止まる。LiDAR は止まらない
        for x in ('depth', 'color', 'camera_info'):
            self.assertEqual(self.got.get(f'/depth_camera/{x}', []), [], x)
        self.assertGreaterEqual(len(self.got.get('/scan', [])), 8)
        self._set_drop(0.0)
        burst()
        for x in ('depth', 'color', 'camera_info'):
            self.assertGreaterEqual(len(self.got.get(f'/depth_camera/{x}', [])), 8, x)

    def test_5_bad_live_value_is_refused(self):
        self.assertFalse(self._set_drop(1.5))

    def _set_drop(self, v):
        c = self.n.create_client(SetParameters, '/sim_link_delay/set_parameters')
        self.assertTrue(c.wait_for_service(timeout_sec=10))
        f = c.call_async(SetParameters.Request(parameters=[Parameter(
            name='depth_drop_rate', value=ParameterValue(
                type=ParameterType.PARAMETER_DOUBLE, double_value=v))]))
        rclpy.spin_until_future_complete(self.n, f, timeout_sec=10)
        return f.result().results[0].successful
