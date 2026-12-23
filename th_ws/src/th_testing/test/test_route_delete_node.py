"""test_route_delete_node.py — 経路の削除と元に戻すを本物の route_recorder で縛る（D114・D158）。

route_recorder を launch_testing で立ち上げ、実サービス・実トピックで見る:
- 起動時の片付け（移し終えていた分は消す。移している途中の分は一覧へ戻す）
- 一覧の形の絵（/route/catalog）と、選んだ 1 件の地図（/route/preview）
- 削除は戻せる所へ移すだけ。非常停止・手押しを挟んでも戻せる。2 件消して 2 件戻る
- 教示再生を終えた時点で完全に消す。.prev・.wip・ほかの経路は残る
- id の検査・使用中の拒否（D114 のまま）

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

from th_system_msgs.msg import (RouteList, RouteStatus, StateEffect,
                                SystemState)
from th_system_msgs.srv import DeleteRoute, GetRoutePreview, RestoreRoute

_ROUTES_DIR = tempfile.mkdtemp(prefix='route_delete_')
_TRASH = os.path.join(_ROUTES_DIR, '.trash')
_MOVED = ['.json', '.pgm', '.yaml', '.posegraph', '.data']


def _path(name):
    return os.path.join(_ROUTES_DIR, name)


def _write(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'wb') as f:
        f.write(data)


def _route_dict(route_id, frame='map', points=100):
    return {'id': route_id, 'name': route_id, 'generation': 1, 'start_yaw': 0.0,
            'recorded_at_ms': 1234, 'frame_id': frame, 'map_session_id': 's',
            'points': [[i * 0.1, 0.5, 0.0] for i in range(points)]}


def _write_route(route_id, frame='map', points=100):
    _write(_path(route_id + '.json'),
           json.dumps(_route_dict(route_id, frame, points)).encode())
    # 左上が壁の 4x2 の地図。
    _write(_path(route_id + '.pgm'),
           b'P5\n4 2\n255\n' + bytes([0, 254, 254, 205, 254, 254, 254, 205]))
    _write(_path(route_id + '.yaml'),
           b'image: x.pgm\nresolution: 0.05\norigin: [-1.0, -2.0, 0.0]\n'
           b'negate: 0\noccupied_thresh: 0.65\nfree_thresh: 0.25\n')
    _write(_path(route_id + '.posegraph'), (route_id + ' graph').encode())
    _write(_path(route_id + '.data'), (route_id + ' data').encode())


def _bytes(route_id):
    out = {}
    for s in _MOVED:
        with open(_path(route_id + s), 'rb') as f:
            out[s] = f.read()
    return out


def _manifest_entry(seq, route_id, state, files):
    entry = os.path.join(_TRASH, f'{seq:08d}')
    _write(os.path.join(entry, '_manifest.trash'),
           json.dumps({'id': route_id, 'files': files, 'state': state}).encode())
    return entry


@pytest.mark.launch_test
def generate_test_description():
    # 起動前: 一覧に載る経路と、前回の起動が残した 2 種類の戻せるもの。
    _write_route('del_me')
    done = _manifest_entry(1, 'old_done', 'done', ['old_done.json'])
    _write(os.path.join(done, 'old_done.json'),
           json.dumps(_route_dict('old_done')).encode())
    half = _manifest_entry(2, 'half', 'moving', ['half.json', 'half.data'])
    _write(os.path.join(half, 'half.json'),
           json.dumps(_route_dict('half')).encode())
    _write(_path('half.data'), b'half data')   # まだ移していなかった分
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


class TestRouteDeleteNode(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        rclpy.init()
        cls.node = rclpy.create_node('test_route_delete')
        cls.catalogs = []
        cls.trashes = []
        cls.node.create_subscription(RouteList, '/route/catalog',
                                     cls.catalogs.append, _CATALOG_QOS)
        cls.node.create_subscription(RouteList, '/route/trash',
                                     cls.trashes.append, _CATALOG_QOS)
        cls.pub_status = cls.node.create_publisher(
            RouteStatus, '/route/status', _STATUS_QOS)
        # recorder が使用中判定と完全に消す判定に読む /system/state（transient_local）。
        cls.pub_sysstate = cls.node.create_publisher(
            SystemState, '/system/state', _CATALOG_QOS)
        cls.pub_effect = cls.node.create_publisher(
            StateEffect, '/system/effect', 10)
        cls.cli = cls.node.create_client(DeleteRoute, '/route/delete')
        cls.cli_restore = cls.node.create_client(RestoreRoute, '/route/restore')
        cls.cli_preview = cls.node.create_client(GetRoutePreview, '/route/preview')
        for cli in (cls.cli, cls.cli_restore, cls.cli_preview):
            assert cli.wait_for_service(timeout_sec=30.0), cli.srv_name

    @classmethod
    def tearDownClass(cls):
        cls.node.destroy_node()
        rclpy.shutdown()

    # ── ヘルパー ──────────────────────────────────────────
    def _spin(self, sec=1.0):
        end = time.time() + sec
        while time.time() < end:
            rclpy.spin_once(self.node, timeout_sec=0.05)

    def _until(self, pred, what, timeout=10.0):
        end = time.time() + timeout
        while time.time() < end:
            rclpy.spin_once(self.node, timeout_sec=0.05)
            if pred():
                return
        raise AssertionError(what)

    def _request(self, client, request):
        fut = client.call_async(request)
        self._until(fut.done, f'{client.srv_name} が応答しない', 15.0)
        return fut.result()

    def _call(self, route_id):
        return self._request(self.cli, DeleteRoute.Request(id=route_id))

    def _restore(self, route_id):
        return self._request(self.cli_restore, RestoreRoute.Request(id=route_id))

    def _preview(self, route_id):
        return self._request(self.cli_preview, GetRoutePreview.Request(id=route_id))

    def _send_state(self, mode, state, prev_mode=''):
        self.pub_sysstate.publish(
            SystemState(mode=mode, state=state, prev_mode=prev_mode))
        self._spin(1.0)

    def _ids(self, lists):
        return [r.id for r in lists[-1].routes] if lists else None

    def _wait_lists(self, catalog_has=(), catalog_lacks=(), trash=None):
        def ok():
            cat, tr = self._ids(self.catalogs), self._ids(self.trashes)
            if cat is None or tr is None:
                return False
            return (set(catalog_has) <= set(cat)
                    and not set(catalog_lacks) & set(cat)
                    and (trash is None or tr == list(trash)))
        self._until(ok, f'catalog={self._ids(self.catalogs)} '
                        f'trash={self._ids(self.trashes)} が期待にならない')

    def _end_session(self):
        """前の試験の戻せるものを、教示再生を終えて消しておく。"""
        self._send_state('REPLAY', 'ROUTE_SEL')
        self._send_state('IDLE', 'NONE')
        self._wait_lists(trash=[])

    # ── 試験 ──────────────────────────────────────────────
    def test_00_startup_cleans_up(self):
        self._wait_lists(catalog_has=['del_me', 'half'],
                         catalog_lacks=['old_done'], trash=[])
        assert os.listdir(_TRASH) == []
        assert os.path.exists(_path('half.json'))
        assert not os.path.exists(_path('old_done.json'))

    def test_10_catalog_has_shape(self):
        self._wait_lists(catalog_has=['del_me'])
        info = next(r for r in self.catalogs[-1].routes if r.id == 'del_me')
        assert 2 <= len(info.preview_x) <= 40
        assert len(info.preview_x) == len(info.preview_y)
        assert info.preview_x[0] == 0.0 and abs(info.preview_x[-1] - 9.9) < 1e-5

    def test_15_preview_reads_path_and_picture(self):
        _write_route('long', points=1000)
        _write_route('odom_route', frame='odom')
        before = _bytes('long')
        res = self._preview('long')
        assert res.success, res.message
        assert len(res.path_x) == 400 == len(res.path_y)
        assert res.path_x[0] == 0.0 and abs(res.path_x[-1] - 99.9) < 1e-4
        assert (res.picture.width, res.picture.height) == (4, 2)
        assert bytes(res.picture.png[:8]) == b'\x89PNG\r\n\x1a\n'
        assert (res.picture.origin_x, res.picture.origin_y) == (-1.0, -2.0)
        assert _bytes('long') == before
        res = self._preview('odom_route')
        assert res.success and len(res.picture.png) == 0 and len(res.path_x) == 100
        for bad in ['', 'missing', '../del_me']:
            assert self._preview(bad).success is False, bad

    def test_20_estop_and_carry_keep_the_trash(self):
        _write_route('keep_me')
        _write(_path('keep_me.prev'), b'prev')
        _write(_path('keep_me.wip'), b'wip')
        before = _bytes('keep_me')
        self._end_session()
        self._send_state('REPLAY', 'ROUTE_SEL')
        assert self._call('keep_me').success
        self._wait_lists(catalog_lacks=['keep_me'], trash=['keep_me'])
        for s in _MOVED:
            assert not os.path.exists(_path('keep_me' + s)), s
        entry = self.trashes[-1].routes[0]
        assert entry.name == 'keep_me' and len(entry.preview_x) > 1
        self._send_state('ESTOP', 'NONE', 'REPLAY')
        self._send_state('CARRY', 'NONE', 'REPLAY')
        self._send_state('REPLAY', 'PAUSE')
        assert self._ids(self.trashes) == ['keep_me']
        res = self._restore('keep_me')
        assert res.success and res.id == 'keep_me', res.message
        self._wait_lists(catalog_has=['keep_me'], trash=[])
        assert _bytes('keep_me') == before
        for s, data in (('.prev', b'prev'), ('.wip', b'wip')):
            with open(_path('keep_me' + s), 'rb') as f:
                assert f.read() == data

    def test_25_two_deletes_two_restores(self):
        _write_route('one')
        _write_route('two')
        before = {r: _bytes(r) for r in ('one', 'two')}
        self._end_session()
        self._send_state('REPLAY', 'ROUTE_SEL')
        assert self._call('one').success
        assert self._call('two').success
        self._wait_lists(catalog_lacks=['one', 'two'], trash=['two', 'one'])
        res = self._restore('one')
        assert res.success is False and res.message and res.id == ''
        assert self._ids(self.trashes) == ['two', 'one']
        assert self._restore('two').success
        self._wait_lists(catalog_has=['two'], trash=['one'])
        assert self._restore('one').success
        self._wait_lists(catalog_has=['one', 'two'], trash=[])
        assert {r: _bytes(r) for r in ('one', 'two')} == before
        assert self._restore('one').success is False

    def test_26_restore_does_not_overwrite(self):
        _write_route('again')
        self._end_session()
        self._send_state('REPLAY', 'ROUTE_SEL')
        assert self._call('again').success
        _write_route('again', points=3)   # 同じ名前で録り直した
        before = _bytes('again')
        res = self._restore('again')
        assert res.success is False and res.message
        assert _bytes('again') == before

    def test_27_ending_replay_purges(self):
        for name in ('gone', 'gone2', 'stays'):
            _write_route(name)
        _write(_path('gone.prev'), b'prev')
        _write(_path('gone.wip'), b'wip')
        self._end_session()
        self._send_state('REPLAY', 'ROUTE_SEL')
        assert self._call('gone').success
        self._send_state('IDLE', 'NONE')
        self._wait_lists(trash=[])
        assert os.listdir(_TRASH) == []
        assert self._restore('gone').success is False
        assert os.path.exists(_path('gone.prev'))
        assert os.path.exists(_path('gone.wip'))
        _bytes('stays')
        # 非常停止を経由して終えたときも消える。
        self._send_state('REPLAY', 'ROUTE_SEL')
        assert self._call('gone2').success
        self._send_state('ESTOP', 'NONE', 'REPLAY')
        assert self._ids(self.trashes) == ['gone2']
        self._send_state('IDLE', 'NONE')
        self._wait_lists(trash=[])
        assert os.listdir(_TRASH) == []

    def _has_picture(self, lists, route_id):
        return next(r.has_picture for r in lists[-1].routes if r.id == route_id)

    def _effect(self, name, **args):
        self.pub_effect.publish(
            StateEffect(name=name, args_json=json.dumps(args)))
        self._spin(1.0)

    def test_28_has_picture_follows_the_files(self):
        """地図の画像の印は削除・元に戻す・録り直し・画像の増減に追う。"""
        for name in ('pic', 'nopgm', 'noyaml', 'other'):
            _write_route(name)
        os.remove(_path('nopgm.pgm'))
        os.remove(_path('noyaml.yaml'))
        self._end_session()
        self._send_state('REPLAY', 'ROUTE_SEL')
        assert self._call('other').success   # 一覧を配り直させる
        self._wait_lists(catalog_has=['pic', 'nopgm', 'noyaml'], trash=['other'])
        assert self._has_picture(self.catalogs, 'pic') is True
        assert self._has_picture(self.catalogs, 'nopgm') is False
        assert self._has_picture(self.catalogs, 'noyaml') is False
        assert self._has_picture(self.trashes, 'other') is True
        assert self._call('pic').success
        self._wait_lists(trash=['pic', 'other'])
        assert self._has_picture(self.trashes, 'pic') is True
        assert self._restore('pic').success
        self._wait_lists(catalog_has=['pic'], trash=['other'])
        assert self._has_picture(self.catalogs, 'pic') is True
        # JSON が変わらなくても、画像が消えた・現れたら次の配り直しで追う。
        os.remove(_path('pic.pgm'))
        _write(_path('nopgm.pgm'), b'x')
        assert self._call('nopgm').success   # nopgm は戻せる側で true になる
        self._wait_lists(catalog_has=['pic'], trash=['nopgm', 'other'])
        assert self._has_picture(self.catalogs, 'pic') is False
        assert self._has_picture(self.trashes, 'nopgm') is True
        # 録り直し（odom で記録＝地図を持たない経路になる）。
        _write_route('redo')
        self._send_state('TEACH_MANUAL', 'ROUTE_SEL')
        self._effect('start_record', route_id='redo')
        self._effect('finalize_route')
        self._wait_lists(catalog_has=['redo'])
        self._until(lambda: self._has_picture(self.catalogs, 'redo') is False,
                    '録り直し後も地図の画像の印が残っている')

    def test_30_bad_ids_are_denied_and_outside_survives(self):
        outside = os.path.join(tempfile.gettempdir(), 'route_delete_outside.json')
        _write(outside, b'keep')
        for bad in ['', 'a/b', '../evil', '..']:
            resp = self._call(bad)
            assert resp.success is False, bad
        resp = self._call('missing_route')
        assert resp.success is False and resp.message != ''
        assert os.path.exists(outside)
        os.remove(outside)

    def _publish_replay_status(self, route_id):
        msg = RouteStatus()
        msg.current.id = route_id
        msg.current.name = route_id
        msg.state = 'RUN'
        for _ in range(5):
            self.pub_status.publish(msg)
            self._spin(0.1)

    def test_35_replay_run_rejects_but_idle_allows(self):
        """A を再生（REPLAY/RUN）に読み込んだときは消せない。待機に戻ったら消せる。"""
        _write_route('route_a')
        self._send_state('REPLAY', 'RUN')
        self._publish_replay_status('route_a')
        resp = self._call('route_a')
        assert resp.success is False and '使われています' in resp.message
        assert os.path.exists(_path('route_a.json'))
        # 待機（IDLE）へ戻る。replay_runner は REPLAY の間しか status を出さないので、
        # 古い current.id が残っていても「使われている」にはしない。
        self._send_state('IDLE', 'NONE')
        resp = self._call('route_a')
        assert resp.success is True
        assert not os.path.exists(_path('route_a.json'))

    def test_36_replay_entry_list_allows_delete(self):
        """REPLAY の入口の一覧（ROUTE_SEL。何も開いていない）では消せる。"""
        _write_route('route_b')
        self._send_state('REPLAY', 'ROUTE_SEL')
        self._publish_replay_status('route_b')
        resp = self._call('route_b')
        assert resp.success is True
