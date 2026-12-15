"""test_manual_sim_view_core.py — sim_view_core / sim_view_server の試験。

純コアの判断（入力検証・人の歩行・配信メッセージ・RTF・Origin・静的配信の
パス検査）をホストで縛る。サーバ本体は rclpy 等をスタブして import し、
実際の HTTP 配信を通して確かめる（ROS の起動はしない）。
"""
import contextlib
import importlib.util
import json
import math
import os
import sys
import types
import urllib.error
import urllib.request

import pytest

_TEST_DIR = os.path.dirname(os.path.abspath(__file__))
_TH_WS = os.path.abspath(os.path.join(_TEST_DIR, '..', '..', '..'))
_VIEWER_DIR = os.path.join(_TH_WS, 'sim_viewer')
_CORE_PATH = os.path.join(_VIEWER_DIR, 'sim_view_core.py')
_SERVER_PATH = os.path.join(_VIEWER_DIR, 'sim_view_server.py')

if not os.path.exists(_CORE_PATH):
    pytest.skip('sim_viewer/sim_view_core.py が無い（ホストで実行すること）',
                allow_module_level=True)

_spec = importlib.util.spec_from_file_location('manual_sim_view_core', _CORE_PATH)
core = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(core)

BOUND = (-6.0, 6.0, -4.0, 4.0)
BOX_WALL = [{'model': 'wall', 'kind': 'box', 'size': [1.0, 1.0, 2.0],
             'pose': [2.0, 0.0, 1.0, 0.0, 0.0, 0.0], 'color': [0, 0, 0, 1]}]


class TestValidation:
    def test_goto_clamps_speed(self):
        assert core.validate_goto(
            {'x': 1, 'y': 2, 'speed': 99}, BOUND) == (1.0, 2.0, 2.0)
        assert core.validate_goto(
            {'x': 1, 'y': 2, 'speed': 0.01}, BOUND)[2] == pytest.approx(0.1)

    def test_goto_rejects_non_finite_and_out_of_bounds(self):
        for bad in ({'x': float('inf'), 'y': 0, 'speed': 1},
                    {'x': 0, 'y': '1', 'speed': 1},
                    {'x': 100, 'y': 0, 'speed': 1},
                    {'x': 0, 'y': -100, 'speed': 1}):
            with pytest.raises(ValueError):
                core.validate_goto(bad, BOUND)

    def test_place_rejects_near_robot_and_in_obstacle(self):
        with pytest.raises(ValueError):
            core.validate_point({'x': 0.3, 'y': 0.0}, BOUND, [0.0, 0.0])
        with pytest.raises(ValueError):
            core.validate_point({'x': 2.0, 'y': 0.0}, BOUND, [0.0, 0.0],
                                primitives=BOX_WALL)
        assert core.validate_point({'x': 3.0, 'y': 0.0}, BOUND, [0.0, 0.0],
                                   primitives=BOX_WALL) == (3.0, 0.0)


class TestPersonMotion:
    def test_walks_straight_to_target(self):
        motion = core.PersonMotion()
        motion.set_pose([0.0, 0.0, 0.0])
        motion.set_target(1.0, 0.0, 1.0)
        for _ in range(30):
            motion.step(0.05)
        assert motion.pose[0] == pytest.approx(1.0)
        assert not motion.moving

    def test_stops_before_obstacle(self):
        motion = core.PersonMotion()
        motion.set_pose([0.0, 0.0, 0.0])
        motion.set_target(4.0, 0.0, 1.0)
        # 箱の手前（箱の左端 1.5 − 半径 0.25 = 1.25 付近）で止まる。
        for _ in range(200):
            motion.step(0.05, primitives=BOX_WALL)
            if not motion.moving:
                break
        assert not motion.moving
        assert motion.pose[0] < 1.5

    def test_stops_before_robot(self):
        motion = core.PersonMotion()
        motion.set_pose([-2.0, 0.0, 0.0])
        motion.set_target(2.0, 0.0, 2.0)
        for _ in range(100):
            motion.step(0.05, robot_xy=[0.0, 0.0])
            if not motion.moving:
                break
        assert not motion.moving
        assert motion.pose[0] < -0.5


class TestMessages:
    def test_pose_message_filters_underground_boxes(self):
        models = {
            'th_robot': [1.0, 2.0, 0.1, 0.3],
            'inspector': [3.0, 4.0, 0.0, -0.2],
            'sim_box_1': [0.0, 0.0, -5.0, 0.0],
            'sim_box_2': [5.0, 6.0, 0.3, 0.0],
        }
        msg = core.build_pose_message(1.5, models, [0.2, 0.1], [0.2, 0.0])
        assert msg['robot'] == [1.0, 2.0, pytest.approx(0.3)]
        assert msg['person'] == [3.0, 4.0, pytest.approx(-0.2)]
        assert msg['boxes'] == [['sim_box_2', 5.0, 6.0]]
        assert msg['cmd'] == [0.2, 0.1]

    def test_pose_message_defaults_when_models_missing(self):
        msg = core.build_pose_message(0.0, {}, None, None)
        assert msg['robot'] == [0.0, 0.0, 0.0]
        assert msg['boxes'] == []

    def test_scan_invalid_points_become_null(self):
        scan = {'t': 1.0, 'angle_min': -1.0, 'angle_increment': 0.01,
                'ranges': [1.0, float('inf'), 0.05, 20.0],
                'range_min': 0.1, 'range_max': 10.0}
        msg = core.build_scan_message(scan, [1.0, 2.0, 0.5])
        assert msg['r'] == [1.0, None, None, None]
        assert msg['a0'] == -1.0
        assert msg['pose'] == [1.0, 2.0, 0.5]

    def test_velocity_from_poses(self):
        vel = core.velocity_from_poses([0.0, 0.0, 0.0], [1.0, 0.0, 0.5], 2.0)
        assert vel == [pytest.approx(0.5), pytest.approx(0.25)]
        assert core.velocity_from_poses([0, 0, 0], [1, 0, 0], 0.0) == [0.0, 0.0]

    def test_rtf_tracker(self):
        tracker = core.RtfTracker(window_s=1.0)
        assert tracker.update(0.0, 0.0) is None
        assert tracker.update(0.5, 0.5) is None  # まだ1秒未満
        value = tracker.update(1.0, 2.0)
        assert value == pytest.approx(0.5)

    def test_status_message(self):
        msg = core.build_status_message(
            {'mode': 'IDLE', 'state': 'NONE', 'estop_ui': True}, 0.98)
        assert msg == {'type': 'status', 'mode': 'IDLE', 'state': 'NONE',
                       'estop': True, 'rtf': pytest.approx(0.98)}


class TestOriginAndPaths:
    def test_origin_allowed_localhost_only_by_default(self):
        assert core.origin_allowed('http://localhost:8090', 'localhost:8091', False)
        assert core.origin_allowed('http://127.0.0.1:8090', '127.0.0.1:8091', False)
        assert not core.origin_allowed('http://example.com:8090', 'localhost:8091', False)
        assert not core.origin_allowed(None, 'localhost:8091', False)
        assert not core.origin_allowed('not-a-url', 'localhost:8091', False)

    def test_origin_allowed_lan_matches_host(self):
        assert core.origin_allowed('http://192.168.1.5:8090', '192.168.1.5:8091', True)
        assert not core.origin_allowed('http://10.0.0.9:8090', '192.168.1.5:8091', True)

    def test_safe_join_stays_inside_root(self, tmp_path):
        root = str(tmp_path)
        inside = core.safe_join(root, '/web/app.js')
        assert inside is not None
        assert os.path.commonpath([inside, root]) == os.path.abspath(root)
        assert core.safe_join(root, '/../secret.txt') is None
        assert core.safe_join(root, '/%2e%2e/%2e%2e/etc/passwd') is None

    def test_mime_types(self):
        assert core.mime_for('app.js').startswith('text/javascript')
        assert core.mime_for('scene.glb') == 'model/gltf-binary'
        assert core.mime_for('primitives.json').startswith('application/json')

    def test_find_free_box_and_box_name(self):
        models = {'sim_box_1': [0, 0, -5.0, 0], 'sim_box_2': [1, 1, 0.3, 0]}
        # 床下の箱が空き箱として最初に返る。
        assert core.find_free_box(models) == 'sim_box_1'
        assert core.is_box_name('sim_box_6')
        assert not core.is_box_name('sim_box_7')
        assert not core.is_box_name('inspector')


def _stub_module(name, **attrs):
    module = types.ModuleType(name)
    for key, value in attrs.items():
        setattr(module, key, value)
    return module


@contextlib.contextmanager
def _server_module():
    """rclpy 等をスタブして sim_view_server を import する（復元付き）。"""
    class FakeNode:
        def __init__(self, *args, **kwargs):
            pass

    saved = {}

    def install(name, module):
        saved[name] = sys.modules.get(name)
        sys.modules[name] = module

    install('rclpy', _stub_module('rclpy', init=lambda *a: None,
                                  spin=lambda *a: None,
                                  shutdown=lambda *a: None))
    install('rclpy.node', _stub_module('rclpy.node', Node=FakeNode))
    install('rclpy.qos', _stub_module('rclpy.qos',
                                      qos_profile_sensor_data=object()))
    install('gazebo_msgs', _stub_module('gazebo_msgs'))
    install('gazebo_msgs.msg', _stub_module('gazebo_msgs.msg',
                                            ModelStates=object))
    install('gazebo_msgs.srv', _stub_module('gazebo_msgs.srv',
                                            SetEntityState=object))
    install('geometry_msgs', _stub_module('geometry_msgs'))
    install('geometry_msgs.msg', _stub_module('geometry_msgs.msg', Twist=object))
    install('sensor_msgs', _stub_module('sensor_msgs'))
    install('sensor_msgs.msg', _stub_module('sensor_msgs.msg', LaserScan=object))
    install('th_system_msgs', _stub_module('th_system_msgs'))
    install('th_system_msgs.msg', _stub_module('th_system_msgs.msg',
                                               SystemState=object))
    try:
        spec = importlib.util.spec_from_file_location(
            'manual_sim_view_server', _SERVER_PATH)
        module = importlib.util.module_from_spec(spec)
        # sim_view_core は実物を指すよう差し替えてから実行する。
        sys.modules.setdefault('sim_view_core', core)
        spec.loader.exec_module(module)
        yield module
    finally:
        for name, old in saved.items():
            if old is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = old


class TestStaticServerWiring:
    def test_source_uses_websockets_asyncio_and_rclpy_thread(self):
        src = open(_SERVER_PATH, encoding='utf-8').read()
        assert 'from websockets.asyncio.server import serve' in src
        assert 'rclpy.spin' in src
        assert 'threading.Thread' in src
        assert '8090' in src and '8091' in src and '5173' in src
        assert 'origin_allowed' in src

    def test_no_cmd_vel_publisher_created(self):
        src = open(_SERVER_PATH, encoding='utf-8').read()
        assert 'create_publisher' not in src

    def test_http_serves_viewer_scene_and_blocks_traversal(self, tmp_path):
        web = tmp_path / 'web'
        web.mkdir()
        (web / 'index.html').write_text('<html>viewer</html>', encoding='utf-8')
        (web / 'app.js').write_text('console.log(1)', encoding='utf-8')
        scene = tmp_path / 'scene'
        scene.mkdir()
        (scene / 'primitives.json').write_text('{"primitives": []}',
                                                encoding='utf-8')
        (scene / 'scene.glb').write_bytes(b'glTF\x00\x00')
        secret = tmp_path / 'secret.txt'
        secret.write_text('秘密', encoding='utf-8')

        with _server_module() as server:
            handler = server.make_static_handler(
                str(web), scene_dir=str(scene), config={'bounds': [0, 1]})
            httpd = server.start_http_server(handler, '127.0.0.1', 0)
            port = httpd.server_address[1]
            try:
                def get(path):
                    with urllib.request.urlopen(
                            f'http://127.0.0.1:{port}{path}', timeout=5) as r:
                        return r.status, r.headers.get_content_type(), r.read()

                assert get('/')[2] == b'<html>viewer</html>'
                status, ctype, _body = get('/app.js')
                assert status == 200 and ctype == 'text/javascript'
                assert get('/primitives.json')[2] == b'{"primitives": []}'
                status, ctype, body = get('/scene.glb')
                assert ctype == 'model/gltf-binary' and body.startswith(b'glTF')
                config = json.loads(get('/config.json')[2])
                assert config == {'bounds': [0, 1]}
                with pytest.raises(urllib.error.HTTPError) as exc:
                    get('/../secret.txt')
                assert exc.value.code in (403, 404)
            finally:
                httpd.shutdown()
