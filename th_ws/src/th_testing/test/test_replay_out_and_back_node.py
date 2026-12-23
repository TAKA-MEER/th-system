"""test_replay_out_and_back_node.py — 行って戻る経路の順再生（#83）のノード試験。

本物の state_manager＋route_recorder＋replay_runner を launch_testing で
立ち上げ、/cmd_vel_behavior を一輪車モデルで積分して /odom を返す閉ループで
0.7 m 行って戻る経路を順再生する。始点で at_end にならず、先端の近くで
止まってから並進 0 で回り（途中の一時停止・再開を挟む）、戻って
/route/status の arrived が立つことを確かめる。

rclpy 要＝ホスト除外（CLAUDE.md の ROS 試験一覧に載せる）。TIMEOUT 180。
"""
import json
import math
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

_ROUTE_ID = 'out_and_back_route'
_ROUTES_DIR = tempfile.mkdtemp(prefix='replay_out_and_back_')


def _write_route():
    # 5 cm 間隔で 0.7 m 行って戻る
    pts = [[0.05 * i, 0.0, 0.0] for i in range(14)]
    pts += [[0.05 * i, 0.0, math.pi] for i in range(14, -1, -1)]
    d = {'id': _ROUTE_ID, 'name': _ROUTE_ID, 'generation': 1, 'length_m': 1.4,
         'point_count': len(pts), 'start_yaw': 0.0, 'recorded_at_ms': 1,
         'frame_id': 'odom', 'map_session_id': '', 'points': pts}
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
        parameters=[{'routes_dir': _ROUTES_DIR, 'status_period_ms': 100}],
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


class TestReplayOutAndBackNode(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        rclpy.init()

    @classmethod
    def tearDownClass(cls):
        rclpy.shutdown()

    def setUp(self):
        self._pose = [0.0, 0.0, 0.0]
        self._cmd = (0.0, 0.0)
        self._trace = []          # (v, w, x, y, yaw)
        self._last_tick = None
        self.node = rclpy.create_node('test_replay_out_and_back')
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
                                      self._on_cmd, 10)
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

    def _on_cmd(self, msg):
        self._cmds.append(msg)
        self._cmd = (msg.linear.x, msg.angular.z)
        self._trace.append((msg.linear.x, msg.angular.z, *self._pose))

    def _publish_odom(self):
        now = time.monotonic()
        dt = 0.0 if self._last_tick is None else min(now - self._last_tick, 0.1)
        self._last_tick = now
        v, w = self._cmd
        x, y, yaw = self._pose
        x += v * math.cos(yaw) * dt
        y += v * math.sin(yaw) * dt
        yaw = math.atan2(math.sin(yaw + w * dt), math.cos(yaw + w * dt))
        self._pose = [x, y, yaw]
        msg = Odometry()
        msg.header.frame_id = 'odom'
        msg.child_frame_id = 'base_link'
        msg.pose.pose.position.x = x
        msg.pose.pose.position.y = y
        msg.pose.pose.orientation = Quaternion(
            x=0.0, y=0.0, z=math.sin(yaw / 2.0), w=math.cos(yaw / 2.0))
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

    def _spin_until(self, pred, timeout, what):
        deadline = time.time() + timeout
        while time.time() < deadline:
            rclpy.spin_once(self.node, timeout_sec=0.02)
            if pred():
                return
        raise AssertionError(
            f'{what} にならない（pose={self._pose} cmd={self._cmd}）')

    def test_10_out_and_back(self):
        self._enter_replay_ready()
        # 地図の無い経路は選んだ時点の機体に合わせて置き直されるので、
        # 位置の基準は配信された経路から取る。
        self._spin_until(lambda: self._paths and self._paths[-1].poses, 10.0,
                         'プレビュー')
        poses = self._paths[-1].poses
        start = (poses[0].pose.position.x, poses[0].pose.position.y)
        tip = max(((p.pose.position.x, p.pose.position.y) for p in poses),
                  key=lambda q: math.dist(q, start))
        self.assertAlmostEqual(math.dist(tip, start), 0.7, delta=0.01)
        axis = math.atan2(tip[1] - start[1], tip[0] - start[0])
        st = self._wait_status(lambda s: s.current.id == _ROUTE_ID,
                               what='経路の status')
        self.assertFalse(st.at_end, '始点で at_end が立った')
        # D139: 走る前の残りは行きと帰りを合わせた全長
        self._wait_status(lambda s: abs(s.remaining_m - 1.4) < 0.05,
                          what='全長の残り')

        self._trace.clear()
        self._statuses.clear()
        res = self._trigger('ui.run')
        assert res.accepted, f'始点から走れない: {res.reject_reason_key}'
        assert self._wait_state('REPLAY', 'RUN')

        # 走り出して先端の近くまで行き、並進 0 で回り始める
        self._spin_until(
            lambda: self._cmd[0] == 0.0 and abs(self._cmd[1]) > 0.2,
            30.0, '先端でのその場旋回')
        self.assertLessEqual(math.dist(self._pose[:2], tip), 0.25,
                             f'先端から離れた所で回った: {self._pose}')

        # 回っている途中で一時停止して再開する
        res = self._trigger('ui.stop')
        assert res.accepted
        assert self._wait_state('REPLAY', 'PAUSE')
        self._spin_until(lambda: self._cmd == (0.0, 0.0), 5.0, '停止')
        res = self._trigger('ui.run')
        assert res.accepted, f'再開が拒否された: {res.reject_reason_key}'
        assert self._wait_state('REPLAY', 'RUN')

        self._spin_until(lambda: any(s.arrived for s in self._statuses), 40.0,
                         'arrived')
        # D139: 行きから帰りまで、残りは増えない（先端で帰りの区間と取り違えない）
        values = []
        for s in self._statuses:
            values.append(s.remaining_m)
            if s.arrived:
                break
        self.assertGreater(len(values), 20, '残りの標本が少ない')
        self.assertGreaterEqual(min(values), 0.0, f'残りが分からない: {values}')
        lowest = values[0]
        for value in values:
            self.assertLessEqual(value, lowest + 0.05, f'残りが増えた: {values}')
            lowest = min(lowest, value)
        self.assertAlmostEqual(values[0], 1.4, delta=0.05)
        self.assertTrue(any(0.3 < v < 0.6 for v in values), f'帰りが無い: {values}')
        self.assertEqual(values[-1], 0.0)
        self.assertLessEqual(math.dist(self._pose[:2], start), 0.25,
                             f'始点へ戻っていない: {self._pose}')

        self.assertGreaterEqual(min(t[0] for t in self._trace), 0.0, '後退した')
        farthest = max(math.dist(t[2:4], start) for t in self._trace)
        self.assertGreaterEqual(farthest, 0.45, '先端の近くまで行っていない')
        self.assertLessEqual(farthest, 0.95, '先端を行き過ぎた')
        # 回り終わって再び走り出したときは帰りの向きを向いている
        # （途中で追従へ戻ると弧を描く）
        spin = next(i for i, t in enumerate(self._trace)
                    if t[0] == 0.0 and abs(t[1]) > 0.2)
        go = next(t for t in self._trace[spin:] if t[0] > 0.02)
        diff = go[4] - (axis + math.pi)
        err = abs(math.atan2(math.sin(diff), math.cos(diff)))
        self.assertLess(err, 0.5, f'向きが揃う前に走り出した: {err:.2f} rad')
        # その場旋回は並進が止まってから（減速している間に旋回を強めない）
        for prev, cur in zip(self._trace, self._trace[1:]):
            if 0.0 < cur[0] < prev[0]:
                self.assertLess(abs(cur[1]) - abs(prev[1]), 0.05,
                                f'止まる前に回り始めた: {prev} {cur}')
        side = max(abs(-(t[2] - start[0]) * math.sin(axis)
                       + (t[3] - start[1]) * math.cos(axis))
                   for t in self._trace)
        self.assertLessEqual(side, 0.15, '経路から横に外れた')


if __name__ == '__main__':
    unittest.main()
