"""test_replay_at_end_node.py — 終わりの端での再生拒否（#52）のノード試験。

本物の state_manager＋route_recorder＋replay_runner を launch_testing で
立ち上げる。odom 経路を順再生で読み、機体を終点位置へ移すと
/route/status の at_end=true になり、ui.run が replay_at_end で拒否され
（状態は READY のまま・速度指令なし）、READY から逆再生で選び直すと
at_end=false になって ui.run が通る。走り始めたあとの再開は拒否されない。

rclpy 要＝ホスト除外（CLAUDE.md の ROS 試験一覧に載せる）。TIMEOUT 180。
"""
import json
import os
import tempfile
import time
import unittest

import pytest
import rclpy

import launch
import launch_ros.actions
import launch_testing
import launch_testing.actions

from geometry_msgs.msg import Quaternion, Twist
from nav_msgs.msg import Odometry, Path
from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
                       QoSReliabilityPolicy)

from th_system_msgs.msg import RouteList, RouteStatus, StateEvent, SystemState
from th_system_msgs.srv import UiTrigger

_ROUTE_ID = 'at_end_route'
_ROUTES_DIR = tempfile.mkdtemp(prefix='replay_at_end_')


def _write_route():
    d = {'id': _ROUTE_ID, 'name': _ROUTE_ID, 'generation': 1, 'length_m': 2.0,
         'point_count': 3, 'start_yaw': 0.0, 'recorded_at_ms': 1,
         'frame_id': 'odom', 'map_session_id': '',
         'points': [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [2.0, 0.0, 0.0]]}
    with open(os.path.join(_ROUTES_DIR, _ROUTE_ID + '.json'), 'w',
              encoding='utf-8') as f:
        json.dump(d, f)


_write_route()


@pytest.mark.launch_test
def generate_test_description():
    state_manager = launch_ros.actions.Node(
        package='th_state', executable='state_manager.py', name='state_manager',
        parameters=[{'jog_lease_ms': 300, 'link_wait_timeout_ms': 60_000,
                     'ui_active_window_s': 5, 'screen_stale_ms': 60_000}],
        output='screen')
    route_recorder = launch_ros.actions.Node(
        package='th_planning', executable='route_recorder.py',
        name='route_recorder',
        parameters=[{'routes_dir': _ROUTES_DIR, 'autosave_period_ms': 0}],
        output='screen')
    replay_runner = launch_ros.actions.Node(
        package='th_planning', executable='replay_runner.py',
        name='replay_runner',
        parameters=[{'routes_dir': _ROUTES_DIR}],
        output='screen')
    return launch.LaunchDescription([
        state_manager, route_recorder, replay_runner,
        launch_testing.actions.ReadyToTest(),
    ]), {}


_STATE_QOS = QoSProfile(depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
                        durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
                        history=QoSHistoryPolicy.KEEP_LAST)
_CATALOG_QOS = QoSProfile(depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
                          durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
                          history=QoSHistoryPolicy.KEEP_LAST)


class TestReplayAtEndNode(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        rclpy.init()

    @classmethod
    def tearDownClass(cls):
        rclpy.shutdown()

    def setUp(self):
        self._odom_xy = (0.0, 0.0)
        self.node = rclpy.create_node('test_replay_at_end')
        self._states = []
        self.node.create_subscription(SystemState, '/system/state',
                                      self._states.append, _STATE_QOS)
        self._statuses = []
        self.node.create_subscription(RouteStatus, '/route/status',
                                      self._statuses.append, 10)
        self._catalogs = []
        self.node.create_subscription(RouteList, '/route/catalog',
                                      self._catalogs.append, _CATALOG_QOS)
        self._paths = []
        self.node.create_subscription(Path, '/route/preview',
                                      self._paths.append, 10)
        self._cmds = []
        self.node.create_subscription(Twist, '/cmd_vel_behavior',
                                      self._cmds.append, 10)
        self.pub_event = self.node.create_publisher(StateEvent, '/system/event', 10)
        self.pub_odom = self.node.create_publisher(Odometry, '/odom', 10)
        self._odom_timer = self.node.create_timer(0.05, self._publish_odom)
        self.cli_trigger = self.node.create_client(UiTrigger, '/system/trigger')
        assert self.cli_trigger.wait_for_service(timeout_sec=15.0), \
            'state_manager が起動していない'

    def tearDown(self):
        self.node.destroy_timer(self._odom_timer)
        self.node.destroy_node()

    def _spin(self, duration=0.2):
        deadline = time.time() + duration
        while time.time() < deadline:
            rclpy.spin_once(self.node, timeout_sec=0.05)

    def _publish_odom(self):
        msg = Odometry()
        msg.header.frame_id = 'odom'
        msg.child_frame_id = 'base_link'
        msg.pose.pose.position.x = float(self._odom_xy[0])
        msg.pose.pose.position.y = float(self._odom_xy[1])
        msg.pose.pose.orientation = Quaternion(x=0.0, y=0.0, z=0.0, w=1.0)
        self.pub_odom.publish(msg)

    def _trigger(self, trigger, arg=None):
        req = UiTrigger.Request()
        req.trigger = trigger
        req.arg_json = json.dumps(arg) if arg else ''
        req.requester = 'test'
        fut = self.cli_trigger.call_async(req)
        rclpy.spin_until_future_complete(self.node, fut, timeout_sec=5.0)
        return fut.result()

    def _wait_state(self, mode, state, timeout=10.0):
        deadline = time.time() + timeout
        while time.time() < deadline:
            self._spin(0.1)
            if self._states and (self._states[-1].mode, self._states[-1].state) == (mode, state):
                return True
        return False

    def _wait_status(self, pred, timeout=10.0, what='status'):
        deadline = time.time() + timeout
        while time.time() < deadline:
            self._spin(0.1)
            for s in reversed(self._statuses):
                if pred(s):
                    return s
        raise AssertionError(f'{what} を満たす /route/status が来ない')

    def _wait_catalog_has(self, route_id, timeout=10.0):
        deadline = time.time() + timeout
        while time.time() < deadline:
            self._spin(0.1)
            if self._catalogs and route_id in {r.id for r in self._catalogs[-1].routes}:
                return
        raise AssertionError(f'catalog に {route_id} が出てこない')

    def _enter_replay_ready(self):
        self._spin(1.0)
        if not self._states or self._states[-1].mode == 'INIT':
            assert self._wait_state('INIT', 'CHECK')
            ev = StateEvent(); ev.event = 'evt.link_ok'; ev.source_node = 'test'
            self.pub_event.publish(ev)
        assert self._wait_state('IDLE', 'NONE')
        self._wait_catalog_has(_ROUTE_ID)
        res = self._trigger('ui.enter_mode', {'mode': 'REPLAY'})
        assert res.accepted, f'REPLAY に入れない: {res.reject_reason_key}'
        assert self._wait_state('REPLAY', 'ROUTE_SEL')
        res = self._trigger('ui.route_select', {'id': _ROUTE_ID, 'reverse': False})
        assert res.accepted, f'選べない: {res.reject_reason_key}'
        assert self._wait_state('REPLAY', 'READY')

    def test_10_at_end_rejected_then_reverse_reselect(self):
        self._enter_replay_ready()
        # 機体を終点（2,0）へ移す → at_end=true（順再生・未走行）。
        self._odom_xy = (2.0, 0.0)
        st = self._wait_status(
            lambda s: s.current.id == _ROUTE_ID and s.at_end and not s.reverse,
            what='at_end=true の status')
        self.assertTrue(st.at_end)
        self._cmds.clear()
        res = self._trigger('ui.run')
        assert not res.accepted, '終点での ui.run が受理された'
        self.assertEqual(res.reject_reason_key, 'replay_at_end')
        self._spin(1.0)
        assert (self._states[-1].mode, self._states[-1].state) == ('REPLAY', 'READY'), \
            f'拒否後も READY のままのはず: {self._states[-1].mode}/{self._states[-1].state}'
        nonzero = [c for c in self._cmds
                   if abs(c.linear.x) > 1e-9 or abs(c.angular.z) > 1e-9]
        assert not nonzero, f'拒否されたのに速度指令が出た: {nonzero[:3]}'

        # READY から逆再生で選び直す（同じ経路・逆向き）。
        res = self._trigger('ui.route_select', {'id': _ROUTE_ID, 'reverse': True})
        assert res.accepted, f'READY から選び直せない: {res.reject_reason_key}'
        assert self._wait_state('REPLAY', 'READY')
        st = self._wait_status(
            lambda s: s.current.id == _ROUTE_ID and s.reverse and not s.at_end,
            what='逆再生で at_end=false の status')
        self.assertFalse(st.at_end)

        res = self._trigger('ui.run')
        assert res.accepted, f'逆再生が拒否された: {res.reject_reason_key}'
        assert self._wait_state('REPLAY', 'RUN')
        res = self._trigger('ui.stop')
        assert res.accepted
        assert self._wait_state('REPLAY', 'PAUSE')

        # 走り始めたあとは終わりの近くで止めても再開は拒否されない。
        # 地図の無い経路は選んだ時点の機体に合わせて置き直されるので、終わりの端は
        # 配信された経路の最後の点から取る。動かす前の status（at_end=false）を
        # 拾って通らないよう、移してから数え直す。
        assert self._paths and self._paths[-1].poses, '経路のプレビューが来ない'
        end = self._paths[-1].poses[-1].pose.position
        self._odom_xy = (end.x, end.y)
        self._spin(1.0)
        self._statuses.clear()
        self._spin(1.5)
        assert self._statuses, '/route/status が来ない'
        assert not any(s.at_end for s in self._statuses), '走行後に at_end=true が出た'
        res = self._trigger('ui.run')
        assert res.accepted, f'走行後の再開が拒否された: {res.reject_reason_key}'


if __name__ == '__main__':
    unittest.main()
