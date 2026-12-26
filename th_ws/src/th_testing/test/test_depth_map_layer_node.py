"""test_depth_map_layer_node.py — 本物の planner_server・controller_server に DepthMapLayer を載せて縛る。

設定は実機の nav2_params.yaml に add_depth_map_layer を掛けた物。会場地図・TF・3D 地図は試験側が出す。
仕様: DetailedDesign-depthcamera.md §6（launch_testing）
"""
import math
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
import yaml
from geometry_msgs.msg import PoseStamped, TransformStamped
from lifecycle_msgs.msg import Transition
from lifecycle_msgs.srv import ChangeState
from map_msgs.msg import OccupancyGridUpdate
from nav2_msgs.action import ComputePathToPose
from nav2_msgs.srv import ClearEntireCostmap
from nav_msgs.msg import OccupancyGrid
from rclpy.action import ActionClient
from rclpy.qos import QoSDurabilityPolicy, QoSProfile
from sensor_msgs.msg import PointCloud2, PointField
from tf2_ros import TransformBroadcaster

_SRC = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
sys.path.insert(0, os.path.join(_SRC, 'th_bringup', 'launch'))
import params_generation as pg  # noqa: E402

_LATCHED = QoSProfile(depth=1, durability=QoSDurabilityPolicy.TRANSIENT_LOCAL)
ODOM = (.7, -.4, .5)                    # map → odom（局所の costmap は odom で持つ）
BAR = [(3., y, .7) for y in np.arange(-1., 1.01, .05)]


def _params():
    with open(os.path.join(_SRC, 'th_bringup', 'config', 'nav2_params.yaml'), encoding='utf-8') as f:
        doc = pg.add_depth_map_layer(yaml.safe_load(f))
    p = os.path.join(tempfile.mkdtemp(prefix='depth_layer_'), 'nav2.yaml')
    with open(p, 'w', encoding='utf-8') as f:
        yaml.safe_dump(doc, f)
    return p


@pytest.mark.launch_test
def generate_test_description():
    p = _params()
    return launch.LaunchDescription([
        launch_ros.actions.Node(package='nav2_planner', executable='planner_server',
                                name='planner_server', output='screen', parameters=[p]),
        launch_ros.actions.Node(package='nav2_controller', executable='controller_server',
                                name='controller_server', output='screen', parameters=[p],
                                remappings=[('cmd_vel', '/cmd_vel_nav')]),
        launch_testing.actions.ReadyToTest()])


class TestLayer(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        rclpy.init()
        n = cls.n = rclpy.create_node('t_depth_layer')
        cls.g = {}
        for k in ('global', 'local'):
            n.create_subscription(OccupancyGrid, f'/{k}_costmap/costmap',
                                  lambda m, k=k: cls.g.__setitem__(k, m), _LATCHED)
            # 局所は always_send_full_costmap が無いので、変わった所だけが届く
            n.create_subscription(OccupancyGridUpdate, f'/{k}_costmap/costmap_updates',
                                  lambda m, k=k: cls._patch(k, m), 10)
        cls.pm = n.create_publisher(OccupancyGrid, '/map', _LATCHED)
        cls.pc = n.create_publisher(PointCloud2, '/depth_map/obstacles', _LATCHED)
        cls.tf = TransformBroadcaster(n)
        cls.robot = (0., 0., 0.)
        n.create_timer(.05, cls._tick)
        m = OccupancyGrid()
        m.header.frame_id = 'map'
        m.info.resolution, m.info.width, m.info.height = .05, 160, 120
        m.info.origin.position.x, m.info.origin.position.y = -2., -3.
        m.info.origin.orientation.w = 1.
        m.data = array('b', bytes(160 * 120))
        cls.pm.publish(m)
        for tid in (Transition.TRANSITION_CONFIGURE, Transition.TRANSITION_ACTIVATE):
            for name in ('planner_server', 'controller_server'):
                req = ChangeState.Request()
                req.transition.id = tid
                r = cls._call(ChangeState, f'/{name}/change_state', req)
                assert r is not None and r.success, f'{name}: 遷移 {tid} に失敗'

    @classmethod
    def tearDownClass(cls):
        cls.n.destroy_node()
        rclpy.shutdown()

    @classmethod
    def _patch(cls, k, u):
        m = cls.g.get(k)
        if m is None:
            return
        g = np.array(m.data, np.int8).reshape(m.info.height, m.info.width)
        g[u.y:u.y + u.height, u.x:u.x + u.width] = np.array(u.data, np.int8).reshape(u.height, u.width)
        m.data = array('b', g.tobytes())

    @classmethod
    def _tick(cls):
        # base_link を map で robot に置くための odom → base_link を逆算する
        ox, oy, oa = ODOM
        x, y, a = cls.robot
        dx, dy = x - ox, y - oy
        rel = (dx * math.cos(oa) + dy * math.sin(oa), -dx * math.sin(oa) + dy * math.cos(oa), a - oa)
        for p, c, (tx, ty, ta) in (('map', 'odom', ODOM), ('odom', 'base_link', rel)):
            t = TransformStamped()
            t.header.stamp = cls.n.get_clock().now().to_msg()
            t.header.frame_id, t.child_frame_id = p, c
            t.transform.translation.x, t.transform.translation.y = tx, ty
            t.transform.rotation.z, t.transform.rotation.w = math.sin(ta / 2), math.cos(ta / 2)
            cls.tf.sendTransform(t)

    @classmethod
    def _spin(cls, sec):
        end = time.monotonic() + sec
        while time.monotonic() < end:
            rclpy.spin_once(cls.n, timeout_sec=.02)

    @classmethod
    def _wait(cls, f, sec=40.):
        end = time.monotonic() + sec
        while not f.done() and time.monotonic() < end:
            rclpy.spin_once(cls.n, timeout_sec=.02)
        return f.result() if f.done() else None

    @classmethod
    def _call(cls, typ, name, req):
        c = cls.n.create_client(typ, name)
        end = time.monotonic() + 40
        while not c.service_is_ready() and time.monotonic() < end:
            rclpy.spin_once(cls.n, timeout_sec=.05)
        return cls._wait(c.call_async(req))

    def _cloud(self, pts, wait=3.):
        a = np.zeros((len(pts), 4), '<f4')
        if len(pts):
            a[:, :3] = pts
        m = PointCloud2(height=1, width=len(pts), point_step=16, row_step=16 * len(pts), is_dense=True)
        m.header.frame_id = 'map'
        m.header.stamp = self.n.get_clock().now().to_msg()
        m.fields = [PointField(name=k, offset=4 * i, datatype=PointField.FLOAT32, count=1)
                    for i, k in enumerate(('x', 'y', 'z', 'rgb'))]
        m.data = array('B', a.tobytes())
        self.pc.publish(m)
        self._spin(wait)

    def _cost(self, which, x, y):
        """map の (x, y) の値。局所は odom に直して読む。前後 1 マスの最大。"""
        m = self.g[which]
        if m.header.frame_id == 'odom':
            ox, oy, oa = ODOM
            dx, dy = x - ox, y - oy
            x, y = dx * math.cos(oa) + dy * math.sin(oa), -dx * math.sin(oa) + dy * math.cos(oa)
        i = int((x - m.info.origin.position.x) / m.info.resolution)
        j = int((y - m.info.origin.position.y) / m.info.resolution)
        g = np.array(m.data, np.int16).reshape(m.info.height, m.info.width)
        return int(g[j - 1:j + 2, i - 1:i + 2].max())

    def _plan(self):
        c = ActionClient(self.n, ComputePathToPose, '/compute_path_to_pose')
        self.assertTrue(c.wait_for_server(timeout_sec=20))
        g = ComputePathToPose.Goal(use_start=False, planner_id='GridBased')
        g.goal = PoseStamped()
        g.goal.header.frame_id = 'map'
        g.goal.pose.position.x, g.goal.pose.orientation.w = 5., 1.
        h = self._wait(c.send_goal_async(g))
        self.assertTrue(h and h.accepted)
        r = self._wait(h.get_result_async())
        self.assertIsNotNone(r)
        return np.array([(p.pose.position.x, p.pose.position.y) for p in r.result.path.poses])

    def test_1_straight_without_a_cloud(self):
        # 3D 地図が届いていなくても Nav2 は今までどおり動く
        self._spin(3.)
        self.assertEqual(self._cost('global', 3., 0.), 0)
        p = self._plan()
        self.assertGreater(len(p), 20)
        self.assertLess(np.abs(p[:, 1]).max(), .2)

    def test_2_avoids_and_survives_clearing(self):
        self._cloud(BAR)
        self.assertEqual(self._cost('global', 3., 0.), 100)
        p = self._plan()
        near = p[np.abs(p[:, 0] - 3.) < .1]
        self.assertGreater(len(near), 0)
        self.assertGreater(np.abs(near[:, 1]).min(), 1.27)       # 端 1.0 ＋ 機体の半分
        for k in ('global', 'local'):
            self.assertIsNotNone(self._call(
                ClearEntireCostmap, f'/{k}_costmap/clear_entirely_{k}_costmap', ClearEntireCostmap.Request()))
        self._spin(3.)
        self.assertEqual(self._cost('global', 3., 0.), 100, '記録の消去で 3D 地図まで消えた')

    def test_3_removed_points_disappear(self):
        self._cloud([])
        self.assertEqual(self._cost('global', 3., 0.), 0)
        self.assertLess(np.abs(self._plan()[:, 1]).max(), .2)

    def test_4_local_costmap_uses_the_right_place(self):
        self._cloud([(1.2, y, .7) for y in np.arange(-.3, .31, .05)])
        self.assertEqual(self._cost('local', 1.2, 0.), 100)
        self.assertLess(self._cost('local', -1.2, 0.), 50)

    def test_5_points_under_the_robot_do_not_trap_it(self):
        self._cloud([(0., 0., .5), (.1, .1, .5), (3., 0., .5)])
        for k in ('global', 'local'):
            self.assertLess(self._cost(k, 0., 0.), 99, k)
        type(self).robot = (1.5, 1.5, 0.)
        self._spin(3.)
        self.assertEqual(self._cost('global', 0., 0.), 100)      # 離れたら戻る
        type(self).robot = (0., 0., 0.)
