"""test_replay_route_close_delete_node.py — 開いている経路の削除（#47）のノード試験。

state_manager＋route_recorder＋replay_runner を launch_testing で立ち上げ、
本物の経路で次を見る（SM-3.1.2-160）:

  経路を開いた REPLAY/PAUSE で ui.route_close → REPLAY/ROUTE_SEL →
  /route/status に古い経路（id・点数・arrived）が残らない →
  /route/delete が成功して一覧から消える → 続けて別の経路を選べる。
  close の間、速度指令は 0 以外にならない。

PAUSE の間は「使われています」で断られること（close の前）も併せて見る。
元に戻すと完全に消す（D158）も本物の state_manager の遷移で見る: 非常停止を挟んでも
戻せて、戻しても再生の途中には戻らない。「終了」と非常停止からの「戻らない」で消える。
既存の「使用中は断る」は test_route_delete_node.py が持つ。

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
from nav_msgs.msg import Odometry
from std_msgs.msg import Bool
from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
                       QoSReliabilityPolicy)

from th_system_msgs.msg import (RouteList, RouteStatus, StateEvent,
                                SystemState)
from th_system_msgs.srv import DeleteRoute, RestoreRoute, UiTrigger

_OPEN_ID = 'close_me'
_NEXT_ID = 'next_route'
_ROUTES_DIR = tempfile.mkdtemp(prefix='route_close_delete_')


def _route_dict(route_id):
    return {'id': route_id, 'name': route_id, 'generation': 1, 'length_m': 2.0,
            'point_count': 3, 'start_yaw': 0.0, 'recorded_at_ms': 1,
            'frame_id': 'odom', 'map_session_id': '',
            'points': [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [2.0, 0.0, 0.0]]}


def _write_route(route_id):
    with open(os.path.join(_ROUTES_DIR, route_id + '.json'), 'w',
              encoding='utf-8') as f:
        json.dump(_route_dict(route_id), f)


# 起動前に置く（recorder は起動時と保存のときしか catalog を出さない）。
_write_route(_OPEN_ID)
_write_route(_NEXT_ID)


@pytest.mark.launch_test
def generate_test_description():
    state_manager = launch_ros.actions.Node(
        package='th_state', executable='state_manager.py', name='state_manager',
        parameters=[{
            'jog_lease_ms': 300,
            'link_wait_timeout_ms': 60_000,
            'ui_active_window_s': 5,
            'screen_stale_ms': 60_000,
        }], output='screen')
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


class TestReplayRouteCloseDeleteNode(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        rclpy.init()

    @classmethod
    def tearDownClass(cls):
        rclpy.shutdown()

    def setUp(self):
        self.node = rclpy.create_node('test_replay_route_close_delete')
        self._states = []
        self.node.create_subscription(SystemState, '/system/state',
                                      self._states.append, _STATE_QOS)
        self._statuses = []
        self.node.create_subscription(RouteStatus, '/route/status',
                                      self._statuses.append, 10)
        self._catalogs = []
        self.node.create_subscription(RouteList, '/route/catalog',
                                      self._catalogs.append, _CATALOG_QOS)
        self._cmds = []
        self.node.create_subscription(
            Twist, '/cmd_vel_behavior', self._cmds.append, 10)
        self.pub_event = self.node.create_publisher(StateEvent, '/system/event', 10)
        self.pub_odom = self.node.create_publisher(Odometry, '/odom', 10)
        self._odom_timer = self.node.create_timer(0.05, self._publish_odom)
        self.cli_trigger = self.node.create_client(UiTrigger, '/system/trigger')
        self.cli_delete = self.node.create_client(DeleteRoute, '/route/delete')
        self.cli_restore = self.node.create_client(RestoreRoute, '/route/restore')
        self._trashes = []
        self.node.create_subscription(RouteList, '/route/trash',
                                      self._trashes.append, _CATALOG_QOS)
        self.pub_ui_estop = self.node.create_publisher(Bool, '/safety/estop_ui', 10)
        assert self.cli_trigger.wait_for_service(timeout_sec=15.0), \
            'state_manager が起動していない'
        assert self.cli_delete.wait_for_service(timeout_sec=15.0), \
            'route_recorder が起動していない'

    def tearDown(self):
        self.node.destroy_timer(self._odom_timer)
        self.node.destroy_node()

    # ── ヘルパー ──────────────────────────────────────────────
    def _spin(self, duration=0.2):
        deadline = time.time() + duration
        while time.time() < deadline:
            rclpy.spin_once(self.node, timeout_sec=0.05)

    def _publish_odom(self):
        msg = Odometry()
        msg.header.frame_id = 'odom'
        msg.child_frame_id = 'base_link'
        msg.pose.pose.position.x = 0.0
        msg.pose.pose.position.y = 0.0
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

    def _delete(self, route_id):
        req = DeleteRoute.Request()
        req.id = route_id
        fut = self.cli_delete.call_async(req)
        rclpy.spin_until_future_complete(self.node, fut, timeout_sec=10.0)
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
            if self._catalogs and route_id in {
                    r.id for r in self._catalogs[-1].routes}:
                return
        raise AssertionError(f'catalog に {route_id} が出てこない')

    def _to_paused_open_route(self):
        """IDLE → REPLAY → 経路を開いて READY → RUN → PAUSE まで進める。"""
        self._spin(1.0)
        if not self._states or self._states[-1].mode == 'INIT':
            assert self._wait_state('INIT', 'CHECK'), 'INIT/CHECK にならない'
            ev = StateEvent()
            ev.event = 'evt.link_ok'
            ev.source_node = 'test'
            self.pub_event.publish(ev)
        assert self._wait_state('IDLE', 'NONE'), 'IDLE に進まない'
        self._wait_catalog_has(_OPEN_ID)
        res = self._trigger('ui.enter_mode', {'mode': 'REPLAY'})
        assert res.accepted, f'REPLAY に入れない: {res.reject_reason_key}'
        assert self._wait_state('REPLAY', 'ROUTE_SEL')
        res = self._trigger('ui.route_select', {'id': _OPEN_ID, 'reverse': False})
        assert res.accepted, f'経路を選べない: {res.reject_reason_key}'
        assert self._wait_state('REPLAY', 'READY'), 'READY（位置合わせ完了）にならない'
        res = self._trigger('ui.run')
        assert res.accepted, f'再生できない: {res.reject_reason_key}'
        assert self._wait_state('REPLAY', 'RUN')
        res = self._trigger('ui.stop')
        assert res.accepted, f'停止できない: {res.reject_reason_key}'
        assert self._wait_state('REPLAY', 'PAUSE')
        st = self._wait_status(
            lambda s: s.current.id == _OPEN_ID and s.points > 0,
            what='開いた経路の status')
        assert st.arrived is False
        # 停止のランプが 0 に落ち着くまで待つ（close 時の速度指令の観測を汚さない）。
        self._spin(2.0)

    # ── 本体 ──────────────────────────────────────────────────
    def test_10_route_close_releases_then_delete_succeeds(self):
        self._to_paused_open_route()

        # close の前は「使われています」で断られる（PAUSE の間は開いている）。
        resp = self._delete(_OPEN_ID)
        assert resp.success is False and '使われています' in resp.message
        assert os.path.exists(os.path.join(_ROUTES_DIR, _OPEN_ID + '.json'))

        # route_close の間は速度指令 0 以外を出さない。
        self._cmds.clear()
        self._statuses.clear()
        res = self._trigger('ui.route_close')
        assert res.accepted, f'ui.route_close が拒否された: {res.reject_reason_key}'
        assert self._wait_state('REPLAY', 'ROUTE_SEL'), \
            'ui.route_close のあと ROUTE_SEL にならない'
        # 手放したあとは古い経路の id・点数・arrived を載せ続けない。
        st = self._wait_status(
            lambda s: s.current.id == '' and s.points == 0 and not s.arrived,
            what='手放したあとの空の status')
        assert st.current.id == ''
        assert st.remaining_m < 0.0, f'手放した経路の残りが出ている: {st.remaining_m}'
        self._spin(1.0)
        nonzero = [c for c in self._cmds
                   if abs(c.linear.x) > 1e-9 or abs(c.angular.z) > 1e-9]
        assert not nonzero, f'route_close で速度指令が出た: {nonzero[:3]}'

        # ROUTE_SEL で削除が成功し、一覧から消える。
        resp = self._delete(_OPEN_ID)
        assert resp.success is True, f'削除できない: {resp.message}'
        assert not os.path.exists(os.path.join(_ROUTES_DIR, _OPEN_ID + '.json'))
        deadline = time.time() + 10.0
        while time.time() < deadline:
            self._spin(0.1)
            if self._catalogs and _OPEN_ID not in {
                    r.id for r in self._catalogs[-1].routes}:
                break
        else:
            raise AssertionError('削除後に catalog から消えない')

        # 続けて別の経路を選べる（従来どおり再生に入れる）。
        res = self._trigger('ui.route_select', {'id': _NEXT_ID, 'reverse': False})
        assert res.accepted, f'別の経路を選べない: {res.reject_reason_key}'
        assert self._wait_state('REPLAY', 'READY'), \
            '別の経路を選んでも READY にならない'

    # ── D158: 元に戻す・完全に消す ─────────────────────────────
    def _restore(self, route_id):
        fut = self.cli_restore.call_async(RestoreRoute.Request(id=route_id))
        rclpy.spin_until_future_complete(self.node, fut, timeout_sec=10.0)
        return fut.result()

    def _wait_trash(self, ids, timeout=10.0):
        deadline = time.time() + timeout
        while time.time() < deadline:
            self._spin(0.1)
            if self._trashes and [r.id for r in self._trashes[-1].routes] == ids:
                return
        raise AssertionError(
            f'/route/trash が {ids} にならない: '
            f'{[r.id for r in self._trashes[-1].routes] if self._trashes else None}')

    def _wait_mode(self, mode, timeout=10.0):
        deadline = time.time() + timeout
        while time.time() < deadline:
            self._spin(0.1)
            if self._states and self._states[-1].mode == mode:
                return
        raise AssertionError(f'{mode} にならない')

    def _press_estop(self):
        self.pub_ui_estop.publish(Bool(data=True))
        self._wait_mode('ESTOP')
        self.pub_ui_estop.publish(Bool(data=False))
        self._spin(1.0)

    def test_20_restore_and_purge_with_real_state_manager(self):
        """test_10 で _OPEN_ID を消し、_NEXT_ID を開いて READY のまま始まる。"""
        self._wait_trash([_OPEN_ID])
        # 非常停止を挟んでも残り、戻れる。
        self._press_estop()
        self._wait_trash([_OPEN_ID])
        res = self._trigger('ui.resume_yes')
        assert res.accepted, res.reject_reason_key
        self._wait_mode('REPLAY')
        self._wait_trash([_OPEN_ID])
        before_mode = (self._states[-1].mode, self._states[-1].state)
        resp = self._restore(_OPEN_ID)
        assert resp.success is True, resp.message
        self._wait_trash([])
        self._wait_catalog_has(_OPEN_ID)
        # 戻しても状態は動かない（再生の途中には戻らない）。
        self._spin(1.0)
        assert (self._states[-1].mode, self._states[-1].state) == before_mode
        # 「終了」で完全に消える。
        assert self._delete(_OPEN_ID).success is True
        res = self._trigger('ui.finish')
        assert res.accepted, res.reject_reason_key
        assert self._wait_state('IDLE', 'NONE')
        self._wait_trash([])
        assert os.listdir(os.path.join(_ROUTES_DIR, '.trash')) == []
        assert self._restore(_OPEN_ID).success is False
        # 非常停止から「戻らない」で終えたときも消える。
        res = self._trigger('ui.enter_mode', {'mode': 'REPLAY'})
        assert res.accepted, res.reject_reason_key
        assert self._wait_state('REPLAY', 'ROUTE_SEL')
        assert self._delete(_NEXT_ID).success is True
        self._press_estop()
        self._wait_trash([_NEXT_ID])
        res = self._trigger('ui.resume_no')
        assert res.accepted, res.reject_reason_key
        assert self._wait_state('IDLE', 'NONE')
        self._wait_trash([])
        assert os.listdir(os.path.join(_ROUTES_DIR, '.trash')) == []


if __name__ == '__main__':
    unittest.main()
