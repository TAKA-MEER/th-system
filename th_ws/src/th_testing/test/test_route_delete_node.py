"""test_route_delete_node.py — /route/delete を本物で起動して縛る（D114）。

route_recorder を launch_testing で立ち上げ、実サービスを呼ぶ:
- 存在する経路（JSON＋地図画像）の削除が成功し、ファイルが消えて一覧（/route/catalog）
  からも消える
- パス区切り・`..`・空は拒否され、routes_dir の外のファイルは残る
- 再生中・教示中として /route/status で見せた経路は拒否される
- 無い id は success:false

rclpy 要＝ホスト除外（CLAUDE.md の除外一覧に載せる）。TIMEOUT 150。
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

from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
                       QoSReliabilityPolicy)

from th_system_msgs.msg import RouteList, RouteStatus, SystemState
from th_system_msgs.srv import DeleteRoute

_ROUTES_DIR = tempfile.mkdtemp(prefix='route_delete_')


@pytest.mark.launch_test
def generate_test_description():
    # 起動時に catalog に載ってほしい経路は起動前に置く（recorder は起動時と
    # 保存のときしか catalog を出さない。外部から書いたファイルは自動で拾わない）。
    _write_route('del_me')
    node = launch_ros.actions.Node(
        package='th_planning', executable='route_recorder.py',
        name='route_recorder',
        parameters=[{'routes_dir': _ROUTES_DIR, 'autosave_period_ms': 0}],
        output='screen')
    return launch.LaunchDescription([
        node, launch_testing.actions.ReadyToTest(),
    ]), {'node': node}


_CATALOG_QOS = QoSProfile(depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
                          durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
                          history=QoSHistoryPolicy.KEEP_LAST)
_STATUS_QOS = QoSProfile(depth=10, reliability=QoSReliabilityPolicy.RELIABLE,
                         history=QoSHistoryPolicy.KEEP_LAST)


def _route_dict(route_id):
    return {'id': route_id, 'name': route_id, 'generation': 1, 'length_m': 1.0,
            'point_count': 2, 'start_yaw': 0.0, 'recorded_at_ms': 1,
            'frame_id': 'odom', 'map_session_id': '',
            'points': [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0]]}


def _write_route(route_id):
    with open(os.path.join(_ROUTES_DIR, route_id + '.json'), 'w',
              encoding='utf-8') as f:
        json.dump(_route_dict(route_id), f)
    for suffix in ['.pgm', '.yaml', '.posegraph', '.data']:
        with open(os.path.join(_ROUTES_DIR, route_id + suffix), 'w',
                  encoding='utf-8') as f:
            f.write('x')


class TestRouteDeleteNode(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        rclpy.init()
        cls.node = rclpy.create_node('test_route_delete')
        cls.catalogs = []
        cls.node.create_subscription(RouteList, '/route/catalog',
                                     cls.catalogs.append, _CATALOG_QOS)
        cls.pub_status = cls.node.create_publisher(
            RouteStatus, '/route/status', _STATUS_QOS)
        # recorder が DeleteRoute の使用中判定に読む /system/state（transient_local）。
        cls.pub_sysstate = cls.node.create_publisher(
            SystemState, '/system/state', _CATALOG_QOS)
        cls.cli = cls.node.create_client(DeleteRoute, '/route/delete')
        assert cls.cli.wait_for_service(timeout_sec=30.0), '/route/delete 未起動'

    @classmethod
    def tearDownClass(cls):
        cls.node.destroy_node()
        rclpy.shutdown()

    def _call(self, route_id):
        req = DeleteRoute.Request()
        req.id = route_id
        fut = self.cli.call_async(req)
        end = time.time() + 15
        while time.time() < end and not fut.done():
            rclpy.spin_once(self.node, timeout_sec=0.1)
        assert fut.done(), 'DeleteRoute が応答しない'
        return fut.result()

    def _catalog_ids(self, want_id=None, timeout=10.0):
        end = time.time() + timeout
        while time.time() < end:
            rclpy.spin_once(self.node, timeout_sec=0.1)
            if self.catalogs:
                ids = {r.id for r in self.catalogs[-1].routes}
                if want_id is None or want_id in ids:
                    return ids
        raise AssertionError('catalog が近づかない')

    def test_10_delete_removes_files_and_catalog_entry(self):
        # del_me は generate_test_description で起動前に置いたもの（削除済みなら作り直す）。
        _write_route('del_me')
        # 起動時にその経路を含む catalog が 1 回は届く（ recorder は起動時に latch 発行）。
        self._catalog_ids('del_me')
        before = len(self.catalogs)
        resp = self._call('del_me')
        assert resp.success is True
        for suffix in ['.json', '.pgm', '.yaml', '.posegraph', '.data']:
            assert not os.path.exists(
                os.path.join(_ROUTES_DIR, 'del_me' + suffix)), suffix
        # 成功直後に catalog が作り直される（一覧から消える）。
        end = time.time() + 10
        while time.time() < end:
            rclpy.spin_once(self.node, timeout_sec=0.1)
            if len(self.catalogs) > before and 'del_me' not in {
                    r.id for r in self.catalogs[-1].routes}:
                break
        else:
            raise AssertionError('削除後に catalog から消えない')

    def test_20_bad_ids_are_denied_and_outside_survives(self):
        outside = os.path.join(tempfile.gettempdir(), 'route_delete_outside.json')
        with open(outside, 'w', encoding='utf-8') as f:
            f.write('keep')
        for bad in ['', 'a/b', '../evil', '..']:
            resp = self._call(bad)
            assert resp.success is False, bad
        resp = self._call('missing_route')
        assert resp.success is False and resp.message != ''
        assert os.path.exists(outside)
        os.remove(outside)

    def test_30_in_use_route_is_denied(self):
        """再生中（REPLAY/RUN）にその経路を読み込んでいる間は拒否する。"""
        _write_route('in_use')
        # 待機に戻ったあとの残留 status で拒否してはいけない（D114 差し戻し）
        self._send_state('IDLE', 'NONE')
        msg = RouteStatus()
        msg.current.id = 'in_use'
        msg.current.name = 'in_use'
        self.pub_status.publish(msg)
        self._send_state('REPLAY', 'RUN')
        # 購読が追いつく少し待つ
        for _ in range(30):
            rclpy.spin_once(self.node, timeout_sec=0.1)
        resp = self._call('in_use')
        assert resp.success is False and '使われています' in resp.message
        assert os.path.exists(os.path.join(_ROUTES_DIR, 'in_use.json'))

    def _send_state(self, mode, state):
        msg = SystemState()
        msg.mode = mode
        msg.state = state
        self.pub_sysstate.publish(msg)
        # 購読の反映を待つ（2Hz 相当の猶予）
        for _ in range(30):
            rclpy.spin_once(self.node, timeout_sec=0.1)

    def _publish_replay_status(self, route_id):
        msg = RouteStatus()
        msg.current.id = route_id
        msg.current.name = route_id
        msg.state = 'RUN'
        for _ in range(5):
            self.pub_status.publish(msg)
            rclpy.spin_once(self.node, timeout_sec=0.1)

    def test_35_replay_run_rejects_but_idle_allows(self):
        """A を再生（REPLAY/RUN）に読み込んだときは消せない。待機に戻ったら消せる。"""
        _write_route('route_a')
        self._send_state('REPLAY', 'RUN')
        self._publish_replay_status('route_a')
        resp = self._call('route_a')
        assert resp.success is False and '使われています' in resp.message
        # 待機（IDLE）へ戻る。replay_runner は REPLAY の間しか status を出さないので、
        # 古い current.id が残っていても「使われている」にはしない。
        self._send_state('IDLE', 'NONE')
        resp = self._call('route_a')
        assert resp.success is True
        assert not os.path.exists(os.path.join(_ROUTES_DIR, 'route_a.json'))

    def test_36_replay_entry_list_allows_delete(self):
        """REPLAY の入口の一覧（ROUTE_SEL。何も開いていない）では消せる。"""
        _write_route('route_b')
        self._send_state('REPLAY', 'ROUTE_SEL')
        self._publish_replay_status('route_b')
        resp = self._call('route_b')
        assert resp.success is True

    def test_40_other_route_deletes(self):
        # 使用中と別の経路は削除できる（拒否が id で決まる）
        _write_route('free_one')
        resp = self._call('free_one')
        assert resp.success is True
        assert not os.path.exists(os.path.join(_ROUTES_DIR, 'free_one.json'))
