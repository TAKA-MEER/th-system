"""sim_viewer の歩行判定と実 WebSocket サーバの HTTP 応答試験。"""
import asyncio
import contextlib
import importlib.util
import json
import math
import queue
import random
import socket
import sys
import threading
import time
import types
import urllib.request

import pytest
import websockets

VIEWER_DIR = __import__('pathlib').Path(__file__).resolve().parents[1]
CORE_PATH = VIEWER_DIR / 'sim_view_core.py'
SERVER_PATH = VIEWER_DIR / 'sim_view_server.py'

_spec = importlib.util.spec_from_file_location('sim_view_core_under_test', CORE_PATH)
core = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(core)


def _box(center=(2.0, 0.0), size=(1.0, 1.0), yaw=0.0):
    return {'kind': 'box', 'size': [size[0], size[1], 2.0],
            'pose': [center[0], center[1], 1.0, 0.0, 0.0, yaw]}


def _cylinder(center=(2.0, 0.0), radius=0.3, length=2.0):
    return {'kind': 'cylinder', 'radius': radius, 'length': length,
            'pose': [center[0], center[1], 1.0, 0.0, 0.0, 0.0]}


def _local_to_world(center, yaw, lx, ly):
    c, s = math.cos(yaw), math.sin(yaw)
    return (center[0] + lx * c - ly * s, center[1] + lx * s + ly * c)


def _walk_until_stopped(motion, primitives=None, robot_xy=None,
                        dt=0.05, limit=1000):
    for _ in range(limit):
        motion.step(dt, primitives=primitives, robot_xy=robot_xy)
        if not motion.moving:
            return
    raise AssertionError('歩き終わりませんでした')


def _old_point_in_obstacle(x, y, primitives, radius_m=core.PERSON_RADIUS_M):
    """直す前（HEAD）の point_in_obstacle の式をそのまま写したもの。"""
    for prim in primitives or []:
        pose = prim.get('pose') or [0, 0, 0, 0, 0, 0]
        z = float(pose[2]) if len(pose) > 2 else 0.0
        dx, dy = x - float(pose[0]), y - float(pose[1])
        if prim.get('kind') == 'cylinder':
            half = float(prim.get('length', 0.0)) / 2.0
            if z + half <= 0.0 or z - half >= 1.7:
                continue
            reach = float(prim.get('radius', 0.0)) + radius_m
            if dx * dx + dy * dy < reach * reach:
                return True
        elif prim.get('kind') == 'box':
            size = prim.get('size') or [0.0, 0.0, 0.0]
            if z + size[2] / 2.0 <= 0.0 or z - size[2] / 2.0 >= 1.7:
                continue
            yaw = float(pose[5]) if len(pose) > 5 else 0.0
            lx = dx * math.cos(yaw) + dy * math.sin(yaw)
            ly = -dx * math.sin(yaw) + dy * math.cos(yaw)
            if (abs(lx) < size[0] / 2.0 + radius_m
                    and abs(ly) < size[1] / 2.0 + radius_m):
                return True
    return False


class TestPointInObstacle:
    def test_matches_old_formula_on_random_points(self):
        primitives = [
            _box(center=(2.0, 0.0), size=(1.0, 1.5)),
            _box(center=(-1.0, 1.5), size=(0.8, 0.6), yaw=0.7),
            _cylinder(center=(0.0, -1.0), radius=0.4),
            {'kind': 'box', 'size': [10.0, 0.2, 2.0],
             'pose': [0.0, 3.0, 1.0, 0.0, 0.0, 0.0]},
            # 高さが重ならない箱（どちらの式も無視する）。
            {'kind': 'box', 'size': [2.0, 2.0, 2.0],
             'pose': [2.0, 0.0, -2.0, 0.0, 0.0, 0.0]},
            {'kind': 'box', 'size': [2.0, 2.0, 2.0],
             'pose': [2.0, 0.0, 4.0, 0.0, 0.0, 0.0]},
        ]
        rng = random.Random(20261217)
        points = [(rng.uniform(-4.0, 4.0), rng.uniform(-4.0, 4.0))
                  for _ in range(2000)]
        # 境界ちょうども足す（半径 0.25 なので箱の外縁は ±0.75）。
        points += [(2.0 + 0.75, 0.0), (2.0 - 0.75, 0.0),
                   (2.0, 0.75), (2.0, -0.75),
                   (2.0 + 0.7499, 0.0), (2.0, 0.7499)]
        for x, y in points:
            assert (core.point_in_obstacle(x, y, primitives)
                    == _old_point_in_obstacle(x, y, primitives)), (x, y)
        # 境界は外側（旧式の厳密な < と同じ）。1 m 角の箱で確かめる。
        unit = [_box()]
        assert not core.point_in_obstacle(2.75, 0.0, unit)
        assert not core.point_in_obstacle(2.0, 0.75, unit)
        assert core.point_in_obstacle(2.7499, 0.0, unit)
        assert core.point_in_obstacle(2.0, 0.7499, unit)


class TestPersonWalkObstacles:
    def test_box_to_the_side_does_not_block_walk(self):
        # 1 m 角の箱が (5,0) にあっても、x か y の範囲がそろうだけでは止まらない。
        primitives = [_box(center=(5.0, 0.0), size=(1.0, 1.0))]
        motion = core.PersonMotion()
        motion.set_pose([0.0, -2.0, 0.0])
        motion.set_target(0.0, 2.0, 1.0)
        _walk_until_stopped(motion, primitives)
        assert motion.pose[1] == pytest.approx(2.0)
        assert motion.stop_reason is None

        motion = core.PersonMotion()
        motion.set_pose([0.0, 0.0, 0.0])
        motion.set_target(3.0, 0.0, 1.0)
        _walk_until_stopped(motion, primitives)
        assert motion.pose[0] == pytest.approx(3.0)
        assert motion.stop_reason is None

    def test_entering_box_from_outside_stops_at_edge(self):
        primitives = [_box()]
        motion = core.PersonMotion()
        motion.set_pose([1.0, 0.0, 0.0])
        motion.set_target(3.0, 0.0, 1.0)
        _walk_until_stopped(motion, primitives)
        assert 1.2 - 1e-9 <= motion.pose[0] <= 1.25 + 1e-9
        assert motion.stop_reason == '障害物があるので止まりました'

    def test_exiting_box_towards_near_side_is_allowed(self):
        primitives = [_box()]
        motion = core.PersonMotion()
        motion.set_pose([1.9, 0.0, 0.0])
        motion.set_target(1.0, 0.0, 1.0)
        _walk_until_stopped(motion, primitives)
        assert motion.pose[:2] == pytest.approx([1.0, 0.0])
        assert motion.stop_reason is None

    def test_going_deeper_into_box_is_blocked(self):
        primitives = [_box()]
        motion = core.PersonMotion()
        motion.set_pose([1.9, 0.0, 0.0])
        motion.set_target(2.5, 0.0, 1.0)
        motion.step(0.05, primitives=primitives)
        assert motion.pose[:2] == pytest.approx([1.9, 0.0])
        assert not motion.moving
        assert motion.stop_reason == '障害物があるので止まりました'

    def test_rotated_box_behaves_the_same(self):
        center, yaw = (3.0, 0.0), math.pi / 4.0
        primitives = [_box(center=center, size=(1.0, 1.0), yaw=yaw)]
        inside = _local_to_world(center, yaw, 0.4, 0.0)
        near_out = _local_to_world(center, yaw, 1.0, 0.0)
        deeper = _local_to_world(center, yaw, -1.0, 0.0)
        outside = _local_to_world(center, yaw, -1.0, 0.0)
        center_world = _local_to_world(center, yaw, 0.0, 0.0)

        # 外から入る一歩は止まる。
        motion = core.PersonMotion()
        motion.set_pose([outside[0], outside[1], 0.0])
        motion.set_target(center_world[0], center_world[1], 0.5)
        _walk_until_stopped(motion, primitives)
        assert motion.stop_reason == '障害物があるので止まりました'
        assert motion.pose[:2] != pytest.approx(list(center_world))

        # 中から近い側へ抜けられる。
        motion = core.PersonMotion()
        motion.set_pose([inside[0], inside[1], 0.0])
        motion.set_target(near_out[0], near_out[1], 1.0)
        _walk_until_stopped(motion, primitives)
        assert motion.pose[:2] == pytest.approx(list(near_out))
        assert motion.stop_reason is None

        # 奥へは進めない。
        motion = core.PersonMotion()
        motion.set_pose([inside[0], inside[1], 0.0])
        motion.set_target(deeper[0], deeper[1], 1.0)
        motion.step(0.05, primitives=primitives)
        assert motion.pose[:2] == pytest.approx(list(inside))
        assert motion.stop_reason == '障害物があるので止まりました'

    def test_cylinder_behaves_the_same(self):
        primitives = [_cylinder(center=(2.0, 0.0), radius=0.3)]
        # 外から入る一歩は手前（reach = 0.3 + 0.25 = 0.55）で止まる。
        motion = core.PersonMotion()
        motion.set_pose([1.4, 0.0, 0.0])
        motion.set_target(2.0, 0.0, 1.0)
        _walk_until_stopped(motion, primitives)
        assert 1.4 < motion.pose[0] <= 1.45 + 1e-9
        assert motion.stop_reason == '障害物があるので止まりました'

        # 中から近い側（外側）へ抜けられる。
        motion = core.PersonMotion()
        motion.set_pose([2.3, 0.0, 0.0])
        motion.set_target(3.0, 0.0, 1.0)
        _walk_until_stopped(motion, primitives)
        assert motion.pose[:2] == pytest.approx([3.0, 0.0])
        assert motion.stop_reason is None

        # 中心へ向かう（奥へ進む）のは止まる。
        motion = core.PersonMotion()
        motion.set_pose([2.3, 0.0, 0.0])
        motion.set_target(2.0, 0.0, 1.0)
        motion.step(0.05, primitives=primitives)
        assert motion.pose[:2] == pytest.approx([2.3, 0.0])
        assert motion.stop_reason == '障害物があるので止まりました'

    def test_long_wall_can_be_walked_along(self):
        primitives = [_box(center=(0.0, 0.0), size=(0.2, 10.0))]
        motion = core.PersonMotion()
        motion.set_pose([0.5, 0.0, 0.0])
        motion.set_target(0.5, 5.0, 1.0)
        _walk_until_stopped(motion, primitives)
        assert motion.pose[:2] == pytest.approx([0.5, 5.0])
        assert motion.stop_reason is None


class TestPersonWalkNearRobot:
    def test_at_half_meter_away_is_allowed(self):
        motion = core.PersonMotion()
        motion.set_pose([0.5, 0.0, 0.0])
        motion.set_target(2.0, 0.0, 1.0)
        motion.step(0.05, robot_xy=[0.0, 0.0])
        assert motion.pose[:2] == pytest.approx([0.55, 0.0])
        assert motion.moving
        assert motion.stop_reason is None

    def test_at_half_meter_toward_is_blocked(self):
        motion = core.PersonMotion()
        motion.set_pose([0.5, 0.0, 0.0])
        motion.set_target(0.0, 0.0, 1.0)
        motion.step(0.05, robot_xy=[0.0, 0.0])
        assert motion.pose[:2] == pytest.approx([0.5, 0.0])
        assert not motion.moving
        assert motion.stop_reason == '機体が近いので止まりました'

    def test_at_half_meter_lateral_moves_when_distance_grows(self):
        motion = core.PersonMotion()
        motion.set_pose([0.5, 0.0, 0.0])
        motion.set_target(0.5, 1.0, 1.0)
        motion.step(0.05, robot_xy=[0.0, 0.0])
        assert motion.pose[:2] == pytest.approx([0.5, 0.05])
        assert motion.moving
        assert motion.stop_reason is None

    def test_approach_from_seventy_centimeters_stops(self):
        motion = core.PersonMotion()
        motion.set_pose([0.7, 0.0, 0.0])
        motion.set_target(0.0, 0.0, 2.0)
        motion.step(0.1, robot_xy=[0.0, 0.0])
        assert motion.pose[:2] == pytest.approx([0.7, 0.0])
        assert not motion.moving
        assert motion.stop_reason == '機体が近いので止まりました'

    def test_walking_away_past_clearance_continues(self):
        motion = core.PersonMotion()
        motion.set_pose([0.5, 0.0, 0.0])
        motion.set_target(2.0, 0.0, 1.0)
        motion.step(0.2, robot_xy=[0.0, 0.0])
        assert motion.pose[0] == pytest.approx(0.7)
        motion.step(0.2, robot_xy=[0.0, 0.0])
        assert motion.pose[0] == pytest.approx(0.9)
        assert motion.moving


class _Node:
    def attach_loop(self, loop):
        self.loop = loop

    def add_client(self, websocket):
        self.task = asyncio.get_running_loop().create_task(
            websocket.send(json.dumps({'type': 'ready'})))
        return object()

    def enqueue_incoming(self, message):
        pass

    def remove_client(self, websocket):
        return None


@contextlib.contextmanager
def _server_module():
    """ROS の import 時依存だけをスタブし、実 websockets サーバを使う。"""
    saved = {}

    def install(name, module):
        saved[name] = sys.modules.get(name)
        sys.modules[name] = module

    def module(name, **attrs):
        value = types.ModuleType(name)
        for key, item in attrs.items():
            setattr(value, key, item)
        return value

    class Enum:
        RELIABLE = 'RELIABLE'
        TRANSIENT_LOCAL = 'TRANSIENT_LOCAL'
        KEEP_LAST = 'KEEP_LAST'

    install('rclpy', module('rclpy'))
    install('rclpy.node', module('rclpy.node', Node=object))
    install('rclpy.utilities', module('rclpy.utilities', remove_ros_args=lambda args: args))
    install('rclpy.qos', module(
        'rclpy.qos', QoSDurabilityPolicy=Enum, QoSHistoryPolicy=Enum,
        QoSProfile=object, QoSReliabilityPolicy=Enum,
        qos_profile_sensor_data=object()))
    for name in ('gazebo_msgs', 'geometry_msgs', 'sensor_msgs', 'th_system_msgs'):
        install(name, module(name))
    install('gazebo_msgs.msg', module('gazebo_msgs.msg', ModelStates=object))
    install('gazebo_msgs.srv', module('gazebo_msgs.srv', SetEntityState=object))
    install('geometry_msgs.msg', module('geometry_msgs.msg', Twist=object))
    install('sensor_msgs.msg', module(
        'sensor_msgs.msg', LaserScan=object, PointCloud2=object))
    install('th_system_msgs.msg', module('th_system_msgs.msg', SystemState=object))
    try:
        spec = importlib.util.spec_from_file_location('sim_view_server_under_test', SERVER_PATH)
        server = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(server)
        yield server
    finally:
        for name, previous in saved.items():
            if previous is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = previous


def _unused_port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]


def _raw_http_get(port, host_header):
    """Host に変な値を入れて生の HTTP 応答を受け取る。"""
    with socket.create_connection(('127.0.0.1', port), timeout=5) as sock:
        request = (f'GET / HTTP/1.1\r\nHost: {host_header}\r\n'
                   'Connection: close\r\n\r\n')
        sock.sendall(request.encode('utf-8'))
        chunks = []
        while True:
            chunk = sock.recv(4096)
            if not chunk:
                break
            chunks.append(chunk)
    return b''.join(chunks)


class TestMeasurementFallbackOnRealServer:
    def test_http_fallback_and_websocket_origin_policy(self):
        with _server_module() as server:
            port = _unused_port()
            shutdown = threading.Event()
            node = _Node()
            args = types.SimpleNamespace(lan=False, ws_port=port, webui_port=5179)

            async def scenario():
                task = asyncio.create_task(
                    server._main_async(args, node, shutdown))
                try:
                    url = f'http://127.0.0.1:{port}/'
                    deadline = time.monotonic() + 5
                    while True:
                        if task.done():
                            task.result()  # サーバが先に落ちたらその例外を出す。
                        try:
                            response = await asyncio.to_thread(
                                urllib.request.urlopen, url, timeout=1)
                            break
                        except Exception:
                            if time.monotonic() > deadline:
                                raise
                            await asyncio.sleep(0.02)
                    with response:
                        body = response.read()
                        assert response.status == 200
                        assert response.headers.get_content_type() == 'text/html'
                        assert response.headers.get_content_charset() == 'utf-8'
                        page = body.decode('utf-8')
                        assert 'シミュレーションには測定機能の画面がありません' in page
                        assert '操作画面へ戻る' in page
                        assert 'http://127.0.0.1:5179/' in page

                    # 変な Host の値が生の HTML にならない。
                    raw = await asyncio.to_thread(
                        _raw_http_get, port,
                        'evil.example"><script>alert(1)</script>')
                    text = raw.decode('utf-8', errors='replace')
                    assert text.startswith('HTTP/1.1 200')
                    assert '<script>' not in text
                    assert 'http://localhost:5179/' in text

                    async with websockets.connect(
                            f'ws://127.0.0.1:{port}/',
                            additional_headers={
                                'Origin': f'http://localhost:{port}'}) as ws:
                        assert json.loads(await ws.recv()) == {'type': 'ready'}
                    with pytest.raises(
                            websockets.exceptions.ConnectionClosed) as closed:
                        async with websockets.connect(
                                f'ws://127.0.0.1:{port}/',
                                additional_headers={
                                    'Origin': 'http://evil.example'}) as ws:
                            await asyncio.wait_for(ws.recv(), timeout=3)
                    assert closed.value.rcvd.code == 1008
                finally:
                    shutdown.set()
                    if not task.done():
                        await asyncio.wait_for(task, timeout=5)
                    if task.done():
                        task.result()

            asyncio.run(asyncio.wait_for(scenario(), timeout=20))

    def test_host_header_is_not_inserted_as_html(self):
        with _server_module() as server:
            class Request:
                method = 'GET'
                headers = {'Host': 'evil.example\"><script>alert(1)</script>'}

            response = server._measure_unavailable_response(None, Request(), 5173)
            page = response.body.decode('utf-8')
            assert '<script>' not in page
            assert 'http://localhost:5173/' in page

    @pytest.mark.parametrize('host, expected', [
        ('[abc', 'http://localhost:5173/'),
        ('localhost:99999', 'http://localhost:5173/'),
        ('', 'http://localhost:5173/'),
        ('[::1]:8091', 'http://[::1]:5173/'),
    ])
    def test_broken_host_header_falls_back_without_error(self, host, expected):
        with _server_module() as server:
            class Request:
                method = 'GET'
                headers = {'Host': host}

            response = server._measure_unavailable_response(
                None, Request(), 5173)
            assert response.status_code == 200
            assert expected in response.body.decode('utf-8')

    def test_client_session_sends_notice(self):
        with _server_module() as server:
            sent = []

            class FakeWebSocket:
                async def send(self, data):
                    sent.append(json.loads(data))

                async def close(self, **kwargs):
                    pass

            async def scenario():
                session = server.ClientSession(FakeWebSocket())
                task = asyncio.ensure_future(session.run())
                session.offer('notice', {'type': 'notice', 'text': 'x'})
                for _ in range(100):
                    if sent:
                        break
                    await asyncio.sleep(0.01)
                session.request_close()
                await asyncio.wait_for(task, timeout=2)

            asyncio.run(scenario())
            assert sent == [{'type': 'notice', 'text': 'x'}]

    def test_websocket_upgrade_is_not_replaced_with_html(self):
        with _server_module() as server:
            class Request:
                method = 'GET'
                headers = {'Upgrade': 'websocket', 'Host': 'localhost:8091'}

            assert server._measure_unavailable_response(None, Request(), 5173) is None


class TestViewerConfig:
    """引数が config.json（報告のフォームに書く値）まで届くことを、実サーバで見る。"""

    def _fetch_config(self, tmp_path, extra_args):
        with _server_module() as server:
            stopped = threading.Event()
            server.rclpy.init = lambda args=None: None
            server.rclpy.spin = lambda node: stopped.wait()
            server.rclpy.shutdown = stopped.set

            class FakeNode(_Node):
                def __init__(self, scene_dir, lan=False, **kwargs):
                    pass

                def set_http_ready(self):
                    pass

                def destroy_node(self):
                    pass

            server.SimViewNode = FakeNode
            port = _unused_port()
            shutdown = threading.Event()
            thread = threading.Thread(target=server.main, kwargs={
                'argv': ['--web-dir', str(tmp_path), '--webui-dist',
                         str(tmp_path / 'none'), '--viewer-port', str(port),
                         '--ws-port', str(_unused_port())] + extra_args,
                'shutdown_event': shutdown}, daemon=True)
            thread.start()
            try:
                deadline = time.monotonic() + 5
                while True:
                    try:
                        with urllib.request.urlopen(
                                f'http://127.0.0.1:{port}/config.json',
                                timeout=1) as response:
                            return json.loads(response.read())
                    except OSError:
                        if time.monotonic() > deadline:
                            raise
                        time.sleep(0.02)
            finally:
                shutdown.set()
                thread.join(timeout=10)
                assert not thread.is_alive()

    def test_report_values_reach_config_json(self, tmp_path):
        config = self._fetch_config(tmp_path, [
            '--commit', 'abc1234', '--log-name', '20261217-090000.log',
            '--default-scene'])
        assert config['commit'] == 'abc1234'
        assert config['log'] == '20261217-090000.log'
        assert config['default_scene'] is True
        assert config['lan'] is False
        assert len(config['bounds']) == 4

    def test_scene_is_not_default_unless_told(self, tmp_path):
        config = self._fetch_config(tmp_path, ['--commit', '', '--log-name', ''])
        assert config['default_scene'] is False
        assert config['commit'] == '' and config['log'] == ''


class TestPersonTimerNoticeWiring:
    def _make_node(self, server):
        node = object.__new__(server.SimViewNode)
        node._person = core.PersonMotion()
        node._person_hidden = False
        node._person_saved_base_z = None
        node._primitives = [_box(center=(2.0, 0.0), size=(1.0, 1.0))]
        node._incoming = queue.Queue()
        node._lock = threading.Lock()
        node._models = {'th_robot': [0.0, 0.0, 0.0, 0.0]}
        node._bounds = (-6.0, 6.0, -4.0, 4.0)
        node._set_entity = lambda *args, **kwargs: None
        notices = []
        node.broadcast = lambda message: notices.append(message)
        return node, notices

    def test_notice_is_sent_once_per_stop_and_not_when_arriving(self):
        with _server_module() as server:
            node, notices = self._make_node(server)

            # 箱の中から奥へ進もうとして止まる → 1 回だけ notice。
            node._person.set_pose([1.9, 0.0, 0.0])
            node._person.set_target(2.5, 0.0, 1.0)
            node._person_timer()
            assert len(notices) == 1
            assert notices[0]['type'] == 'notice'
            assert notices[0]['text'] == '障害物があるので止まりました'
            assert not node._person.moving

            # 止まったあと毎周期は送らない。
            for _ in range(5):
                node._person_timer()
            assert len(notices) == 1

            # 押し直して離れられる向きなら notice は出ない。
            node._person.set_pose([1.9, 0.0, 0.0])
            node._person.set_target(1.0, 0.0, 1.0)
            for _ in range(3):
                node._person_timer()
            assert len(notices) == 1

            # もう一度押して動けなければ、また 1 回送る。
            node._person.set_target(2.5, 0.0, 1.0)
            node._person_timer()
            assert len(notices) == 2

            # 最後まで歩き切ったときは送らない。
            node._person.set_pose([10.0, 0.0, 0.0])
            node._person.set_target(10.02, 0.0, 1.0)
            node._person_timer()
            assert not node._person.moving
            assert len(notices) == 2


class TestPersonHide:
    @staticmethod
    def _make_node(server):
        node = object.__new__(server.SimViewNode)
        node._person = core.PersonMotion()
        node._person_hidden = False
        node._person_saved_base_z = None
        node._primitives = []
        node._incoming = queue.Queue()
        node._lock = threading.Lock()
        node._models = {
            'th_robot': [0.0, 0.0, 0.0, 0.0],
            # 既存ワールドの inspector は中心が 0.9 m 浮いている。
            'inspector': [1.0, 2.0, 0.9, 0.0],
        }
        node._bounds = (-6.0, 6.0, -4.0, 4.0)
        calls = []
        node._set_entity = lambda *args: calls.append(args)
        warnings = []

        class _Logger:
            def warn(self, text):
                warnings.append(text)

        node.get_logger = lambda: _Logger()
        node.broadcast = lambda message: None
        return node, calls, warnings

    def _drain(self, node):
        node._person_timer()

    def test_hide_moves_person_underground_and_stops_walking(self):
        with _server_module() as server:
            node, calls, _warnings = self._make_node(server)
            node._person.set_pose([1.0, 2.0, 0.4])
            node._person.set_target(4.0, 2.0, 1.0)
            assert node._person.moving
            node.enqueue_incoming({'type': 'person_hide'})
            self._drain(node)
            assert not node._person.moving
            assert node._person_hidden is True
            assert calls[-1] == ('inspector', 1.0, 2.0, -5.0, 0.4)

    def test_place_returns_person_to_original_height(self):
        with _server_module() as server:
            node, calls, _warnings = self._make_node(server)
            node._person.set_pose([1.0, 2.0, 0.4])
            node.enqueue_incoming({'type': 'person_hide'})
            self._drain(node)
            assert calls[-1][3] == -5.0
            # 床下の姿勢が _on_models から届いても、元の高さで置き直せる。
            node._models['inspector'] = [1.0, 2.0, -5.0, 0.0]
            node.enqueue_incoming({'type': 'person_place', 'x': 3.0, 'y': 1.0})
            self._drain(node)
            assert node._person_hidden is False
            assert node._person.pose[:2] == pytest.approx([3.0, 1.0])
            assert calls[-1] == ('inspector', 3.0, 1.0, 0.9, 0.4)

    def test_goto_while_hidden_is_rejected(self):
        with _server_module() as server:
            node, calls, warnings = self._make_node(server)
            node.enqueue_incoming({'type': 'person_hide'})
            self._drain(node)
            before = len(calls)
            node.enqueue_incoming(
                {'type': 'person_goto', 'x': 3.0, 'y': 1.0, 'speed': 1.0})
            self._drain(node)
            assert not node._person.moving
            assert len(calls) == before
            assert warnings and '人を置く' in warnings[-1]

    def test_broken_inputs_do_not_raise(self):
        with _server_module() as server:
            node, calls, warnings = self._make_node(server)
            node._person.set_pose([1.0, 2.0, 0.0])
            node.enqueue_incoming({'type': 'person_hide'})
            self._drain(node)
            before = len(calls)
            for bad in (
                    None, 'x', 123, [], {},
                    {'type': 'person_place', 'x': 'bad', 'y': 0},
                    {'type': 'person_place', 'x': float('inf'), 'y': 0},
                    {'type': 'person_hide', 'extra': 'ignored'},
                    {'type': 'person_goto', 'x': 999, 'y': 0, 'speed': 1}):
                node.enqueue_incoming(bad)
            self._drain(node)
            # 壊れた person_place は捨てられ、人を消したまま。
            assert node._person_hidden is True
            assert [call[0] for call in calls[before:]] == ['inspector']
            assert calls[before:] == [('inspector', 1.0, 2.0, -5.0, 0.0)]
            assert len(warnings) >= 2
