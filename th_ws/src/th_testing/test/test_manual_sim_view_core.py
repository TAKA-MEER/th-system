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
import socket
import sys
import time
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
        assert core.origin_allowed('http://localhost:30000', 'localhost:30001', False)
        assert core.origin_allowed('http://127.0.0.1:30000', '127.0.0.1:30001', False)
        assert not core.origin_allowed('http://example.com:30000', 'localhost:30001', False)
        assert not core.origin_allowed(None, 'localhost:30001', False)
        assert not core.origin_allowed('not-a-url', 'localhost:30001', False)

    def test_origin_allowed_lan_matches_host(self):
        assert core.origin_allowed('http://192.168.1.5:30000', '192.168.1.5:30001', True)
        assert not core.origin_allowed('http://10.0.0.9:30000', '192.168.1.5:30001', True)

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

    def test_low_box_and_desk_names(self):
        models = {'sim_low_1': [0, 0, 0.09, 0], 'sim_low_2': [0, 0, -5.0, 0],
                  'sim_desk_1': [0, 0, -5.0, 0], 'sim_desk_2': [1, 1, 0.0, 0]}
        assert core.find_free_low_box(models) == 'sim_low_2'
        assert core.find_free_desk(models) == 'sim_desk_1'
        assert core.is_low_box_name('sim_low_3')
        assert not core.is_low_box_name('sim_low_4')
        assert core.is_desk_name('sim_desk_2')
        assert not core.is_desk_name('sim_desk_3')
        # 「物を消す」は箱・低い箱・机のどれでも消せる。
        for name in ('sim_box_1', 'sim_low_1', 'sim_desk_1'):
            assert core.is_removable_object_name(name), name
        assert not core.is_removable_object_name('inspector')

    def test_desk_min_robot_distance_is_one_meter(self):
        # 机は機体の中心から 1.0 m 以内には置けない（§7.3）。
        with pytest.raises(ValueError):
            core.validate_point(
                {'x': 1.0, 'y': 0.0}, BOUND, [0.0, 0.0],
                min_robot_dist_m=core.DESK_ROBOT_MIN_DIST_M)
        assert core.validate_point(
            {'x': 1.01, 'y': 0.0}, BOUND, [0.0, 0.0],
            min_robot_dist_m=core.DESK_ROBOT_MIN_DIST_M) == (1.01, 0.0)


class TestDepthMode:
    def test_resolve_accepts_only_new_valid_value_when_available(self):
        assert core.resolve_depth_request(
            {'mode': 'on'}, 'off', True) == 'on'
        assert core.resolve_depth_request(
            {'mode': 'avoid'}, 'on', True) == 'avoid'

    def test_resolve_rejects_bad_same_and_unavailable(self):
        for msg, current, available in (
                ({'mode': 'bogus'}, 'off', True),
                ({'mode': ''}, 'off', True),
                ({'mode': 1}, 'off', True),
                ({}, 'off', True),
                (None, 'off', True),
                ('on', 'off', True),
                ({'mode': 'on'}, 'on', True),     # いまと同じ値
                ({'mode': 'avoid'}, 'avoid', True),
                ({'mode': 'on'}, 'off', False),   # 使えない像（§7.4）
                ({'mode': 'off'}, 'on', False)):
            assert core.resolve_depth_request(msg, current, available) is None, (
                msg, current, available)

    def test_normalize_depth_mode(self):
        assert core.normalize_depth_mode('avoid') == 'avoid'
        assert core.normalize_depth_mode('bogus') == 'off'
        assert core.normalize_depth_mode(None) == 'off'

    def test_status_depth_mode_only_when_given(self):
        # depth_mode を渡さなければキーは付かない（既定の形を保つ）。
        plain = core.build_status_message({'mode': 'IDLE'}, 1.0)
        assert 'depth_mode' not in plain
        with_mode = core.build_status_message(
            {'mode': 'IDLE'}, 1.0, depth_mode='on')
        assert with_mode['depth_mode'] == 'on'


class TestPoseHistory:
    def test_pose_at_picks_nearest_stamp(self):
        history = core.PoseHistory()
        history.add(1.0, [0.0, 0.0, 0.0])
        history.add(1.2, [1.0, 0.0, 0.0])
        assert history.pose_at(1.05) == [0.0, 0.0, 0.0]
        assert history.pose_at(1.15) == [1.0, 0.0, 0.0]
        assert history.pose_at(5.0) == [1.0, 0.0, 0.0]

    def test_empty_history_returns_none(self):
        assert core.PoseHistory().pose_at(1.0) is None

    def test_window_drops_old_poses_but_keeps_boundary(self):
        history = core.PoseHistory(window_s=2.0)
        history.add(0.0, [0.0, 0.0, 0.0])
        history.add(1.0, [1.0, 0.0, 0.0])
        history.add(2.0, [2.0, 0.0, 0.0])
        # 2 秒前（ちょうど cutoff）の姿勢は残す。
        assert history.pose_at(0.0) == [0.0, 0.0, 0.0]
        history.add(2.5, [2.5, 0.0, 0.0])
        # 0 秒の姿勢は窓の外へ落ちる。
        assert history.pose_at(0.0) == [1.0, 0.0, 0.0]
        assert len(history) == 3


def _cloud_bytes(points, point_step=32, offsets=(0, 4, 8), datatype=7):
    import struct as _struct
    fields = [{'name': name, 'offset': offset, 'datatype': datatype,
               'count': 1}
              for name, offset in zip(('x', 'y', 'z'), offsets)]
    data = bytearray()
    for point in points:
        row = bytearray(point_step)
        for value, offset in zip(point, offsets):
            _struct.pack_into('<f', row, offset, value)
        data += row
    return {'data': bytes(data), 'point_step': point_step, 'fields': fields,
            'width': len(points), 'height': 1, 'is_bigendian': False}


class TestPointCloudAndTransform:
    def test_read_pointcloud2_uses_step_and_offsets(self):
        # 余分な詰め物（point_step 32・offset ずらし）を読めること。
        cloud = _cloud_bytes([(1.0, 2.0, 0.5), (3.0, 4.0, 0.25)],
                             point_step=32, offsets=(4, 12, 20))
        points = core.read_pointcloud2(cloud)
        assert points == [[1.0, 2.0, 0.5], [3.0, 4.0, 0.25]]

    def test_read_pointcloud2_drops_non_finite_and_survives_broken(self):
        cloud = _cloud_bytes([(1.0, 2.0, 0.5),
                              (float('nan'), 0.0, 0.0),
                              (float('inf'), 1.0, 1.0)])
        assert core.read_pointcloud2(cloud) == [[1.0, 2.0, 0.5]]
        # 途中で切れた data・壊れた dict でも落ちない。
        broken = dict(cloud)
        broken['data'] = cloud['data'][:10]
        assert core.read_pointcloud2(broken) == []
        assert core.read_pointcloud2(None) == []
        assert core.read_pointcloud2({'data': b'', 'point_step': 0}) == []
        missing_z = _cloud_bytes([(1.0, 2.0, 3.0)])
        missing_z['fields'] = missing_z['fields'][:2]
        assert core.read_pointcloud2(missing_z) == []

    def test_transform_uses_pose_at_capture_time(self):
        # 走行中の姿勢（stamp の時刻）で直す。いまの姿勢で直すとずれる。
        history = core.PoseHistory()
        history.add(1.0, [0.0, 0.0, 0.0])      # 撮った時刻の姿勢
        history.add(2.0, [10.0, 0.0, 0.0])     # いまの姿勢（使わない）
        pose = history.pose_at(1.0)
        world = core.depth_points_to_world([[1.0, 0.0, 0.5]], pose)
        assert world == [[1.0, 0.0, 0.5]]
        # yaw 90° では前方 1 m が +y 側になる。
        rotated = core.depth_points_to_world(
            [[1.0, 0.0, 0.5]], [1.0, 2.0, math.pi / 2])
        assert rotated[0][0] == pytest.approx(1.0)
        assert rotated[0][1] == pytest.approx(3.0)
        assert rotated[0][2] == pytest.approx(0.5)

    def test_depth_message_zero_points_and_cap(self):
        msg = core.build_depth_message(1.5, [])
        assert msg == {'type': 'depth', 't': 1.5, 'p': []}
        many = [[float(i), 0.0, 0.0] for i in range(3000)]
        msg = core.build_depth_message(1.5, many)
        # 先頭で切らず、全体から間引く。
        assert 0 < len(msg['p']) <= core.DEPTH_MAX_POINTS
        assert msg['p'][0][0] == 0.0 and msg['p'][-1][0] > 2990.0

    def test_should_send_depth_interval(self):
        assert core.should_send_depth(None, 1.0)
        assert not core.should_send_depth(1.0, 1.1)
        assert core.should_send_depth(1.0, 1.21)

    def test_pose_message_includes_low_boxes_and_desks(self):
        models = {
            'th_robot': [0.0, 0.0, 0.0, 0.0],
            'sim_low_1': [1.0, 2.0, 0.09, 0.0],
            'sim_low_2': [0.0, 0.0, -5.0, 0.0],
            'sim_desk_2': [3.0, 4.0, 0.0, 0.0],
        }
        msg = core.build_pose_message(1.0, models, None, None)
        assert msg['boxes'] == [['sim_low_1', 1.0, 2.0],
                                ['sim_desk_2', 3.0, 4.0]]


def _stub_module(name, **attrs):
    module = types.ModuleType(name)
    for key, value in attrs.items():
        setattr(module, key, value)
    return module


# ── 実物の .msg と同じ項目だけを持つ偽型（__slots__ つき）──────────
# 項目違い（header の参照や req.name の代入）は AttributeError で落ちる。

class _Vec3:
    __slots__ = ('x', 'y', 'z')

    def __init__(self, x=0.0, y=0.0, z=0.0):
        self.x, self.y, self.z = x, y, z


class _Quat:
    __slots__ = ('x', 'y', 'z', 'w')

    def __init__(self, x=0.0, y=0.0, z=0.0, w=1.0):
        self.x, self.y, self.z, self.w = x, y, z, w


class _Pose:
    __slots__ = ('position', 'orientation')

    def __init__(self, position=None, orientation=None):
        self.position = position or _Vec3()
        self.orientation = orientation or _Quat()


class _ModelStates:
    # gazebo_msgs/ModelStates（humble）: name[], pose[], twist[] だけ。header 無し。
    __slots__ = ('name', 'pose', 'twist')

    def __init__(self, name=None, pose=None):
        self.name = list(name or [])
        self.pose = list(pose or [])
        self.twist = []


class _EntityState:
    __slots__ = ('name', 'pose', 'reference_frame')

    def __init__(self):
        self.name = ''
        self.pose = _Pose()
        self.reference_frame = ''


class _SetEntityStateRequest:
    __slots__ = ('state',)

    def __init__(self):
        self.state = _EntityState()


class _SetEntityState:
    Request = _SetEntityStateRequest


class _Twist:
    __slots__ = ('linear', 'angular')

    def __init__(self):
        self.linear = _Vec3()
        self.angular = _Vec3()


class _Stamp:
    __slots__ = ('sec', 'nanosec')

    def __init__(self, sec=0, nanosec=0):
        self.sec, self.nanosec = sec, nanosec


class _Header:
    __slots__ = ('stamp', 'frame_id')

    def __init__(self):
        self.stamp = _Stamp()
        self.frame_id = ''


class _LaserScan:
    __slots__ = ('header', 'angle_min', 'angle_increment', 'ranges',
                 'range_min', 'range_max')

    def __init__(self):
        self.header = _Header()
        self.angle_min = 0.0
        self.angle_increment = 0.0
        self.ranges = []
        self.range_min = 0.0
        self.range_max = 0.0


class _PointField:
    __slots__ = ('name', 'offset', 'datatype', 'count')

    def __init__(self, name='', offset=0, datatype=7, count=1):
        self.name, self.offset, self.datatype, self.count = (
            name, offset, datatype, count)


class _PointCloud2:
    __slots__ = ('header', 'height', 'width', 'fields', 'is_bigendian',
                 'point_step', 'row_step', 'data', 'is_dense')

    def __init__(self):
        self.header = _Header()
        self.height = 0
        self.width = 0
        self.fields = []
        self.is_bigendian = False
        self.point_step = 0
        self.row_step = 0
        self.data = b''
        self.is_dense = True


class _SystemState:
    __slots__ = ('mode', 'state', 'estop_ui', 'estop_hw')

    def __init__(self, mode='', state='', estop_ui=False, estop_hw=False):
        self.mode, self.state = mode, state
        self.estop_ui, self.estop_hw = estop_ui, estop_hw


class _FakeClock:
    def __init__(self):
        self.ns = 0

    def now(self):
        return self

    @property
    def nanoseconds(self):  # rclpy の Time.nanoseconds はプロパティ。
        return self.ns


class _FakeLogger:
    def __init__(self):
        self.warnings = []

    def warn(self, msg):
        self.warnings.append(msg)

    def info(self, msg):
        pass


class _FakeClient:
    def __init__(self, srv_type, name):
        self.srv_type, self.name = srv_type, name
        self.calls = []

    def service_is_ready(self):
        return True

    def call_async(self, req):
        self.calls.append(req)
        return None


class _Enum:
    RELIABLE = 'RELIABLE'
    TRANSIENT_LOCAL = 'TRANSIENT_LOCAL'
    KEEP_LAST = 'KEEP_LAST'
    VOLATILE = 'VOLATILE'


class _QoSProfile:
    def __init__(self, **kwargs):
        self.__dict__.update(kwargs)


class _ParameterAlreadyDeclared(Exception):
    pass


class _FakeNode:
    def __init__(self, name=None):
        self._name = name
        self._clock = _FakeClock()
        self._logger = _FakeLogger()
        self.subscriptions = {}   # topic -> (msg_type, callback, qos)
        self.timers = []
        self.clients = []
        # 実物の Node は use_sim_time を自分で宣言済み。
        self.declared = {'use_sim_time': False}

    def declare_parameter(self, name, value):
        if name in self.declared:
            raise _ParameterAlreadyDeclared(name)
        self.declared[name] = value

    def create_subscription(self, msg_type, topic, callback, qos, **kwargs):
        self.subscriptions[topic] = (msg_type, callback, qos)
        return object()

    def create_timer(self, period, callback):
        self.timers.append((period, callback))
        return object()

    def create_client(self, srv_type, name):
        client = _FakeClient(srv_type, name)
        self.clients.append(client)
        return client

    def get_logger(self):
        return self._logger

    def get_clock(self):
        return self._clock

    def destroy_node(self):
        pass


@contextlib.contextmanager
def _server_module():
    """rclpy 等を実物の項目だけを持つ偽型でスタブし、server を import する。"""
    FakeNode = _FakeNode
    saved = {}

    def install(name, module):
        saved[name] = sys.modules.get(name)
        sys.modules[name] = module

    import threading as _threading

    _state = {
        'init_args': None,
        'queue': [],  # spin が配る [(topic, msg), ...]
        'shutdown': _threading.Event(),
        'delivered': _threading.Event(),
    }

    def _fake_init(args=None, **kwargs):
        _state['init_args'] = list(args) if args is not None else None

    def _fake_spin(node):
        _state['node'] = node
        _shutdown = _threading.Event()
        _state['current_shutdown'] = _shutdown
        for topic, msg in list(_state['queue']):
            node.subscriptions[topic][1](msg)
        _state['delivered'].set()
        _shutdown.wait(timeout=60)

    def _fake_remove_ros_args(args=None):
        # rclpy.utilities.remove_ros_args の最小再現（--ros-args 以降を落とす）。
        values = list(sys.argv[1:] if args is None else args)
        out = []
        for value in values:
            if value == '--ros-args':
                break
            out.append(value)
        return out

    def _fake_shutdown():
        current = _state.get('current_shutdown')
        if current is not None:
            current.set()
        _state['shutdown'].set()

    install('rclpy', _stub_module('rclpy', init=_fake_init, spin=_fake_spin,
                                  shutdown=_fake_shutdown))
    sys.modules['rclpy']._state = _state
    install('rclpy.utilities', _stub_module(
        'rclpy.utilities', remove_ros_args=_fake_remove_ros_args))
    install('rclpy.node', _stub_module('rclpy.node', Node=FakeNode))
    install('rclpy.qos', _stub_module(
        'rclpy.qos',
        qos_profile_sensor_data=object(),
        QoSProfile=_QoSProfile,
        QoSReliabilityPolicy=_Enum,
        QoSDurabilityPolicy=_Enum,
        QoSHistoryPolicy=_Enum))
    install('gazebo_msgs', _stub_module('gazebo_msgs'))
    install('gazebo_msgs.msg', _stub_module('gazebo_msgs.msg',
                                            ModelStates=_ModelStates))
    install('gazebo_msgs.srv', _stub_module('gazebo_msgs.srv',
                                            SetEntityState=_SetEntityState))
    install('geometry_msgs', _stub_module('geometry_msgs'))
    install('geometry_msgs.msg', _stub_module('geometry_msgs.msg', Twist=_Twist))
    install('sensor_msgs', _stub_module('sensor_msgs'))
    install('sensor_msgs.msg', _stub_module(
        'sensor_msgs.msg', LaserScan=_LaserScan, PointCloud2=_PointCloud2))
    install('th_system_msgs', _stub_module('th_system_msgs'))
    install('th_system_msgs.msg', _stub_module('th_system_msgs.msg',
                                               SystemState=_SystemState))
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


def _model(name, x, y):
    return _Pose(position=_Vec3(x, y, 0.0), orientation=_Quat())


@pytest.fixture()
def node_and_server():
    with _server_module() as server:
        node = server.SimViewNode('')
        sent = []
        node.broadcast = lambda msg: sent.append(msg)
        yield server, node, sent


class TestNodeWithRealMsgShapes:
    def test_fake_node_rejects_redeclaring_use_sim_time(self):
        # 実物の Node と同じく二重宣言で落ちる（サーバ側は宣言しないことの対）。
        node = _FakeNode('test')
        with pytest.raises(_ParameterAlreadyDeclared):
            node.declare_parameter('use_sim_time', True)
        node.declare_parameter('something_else', 1)

    def test_on_models_broadcasts_static_pose_but_not_duplicate_time(
            self, node_and_server):
        _server, node, sent = node_and_server
        callback = node.subscriptions['/gazebo/model_states'][1]
        msg = _ModelStates(['th_robot', 'inspector'],
                           [_model('th_robot', 1.0, 2.0),
                            _model('inspector', 3.0, 4.0)])
        node._clock.ns = 1_000_000_000
        callback(msg)  # header が無い型でも落ちない
        assert len(sent) == 1
        assert sent[0]['robot'] == [1.0, 2.0, 0.0]
        assert node._latest_pose is not None
        # 同じ sim 時刻の再送は配信しない。
        callback(msg)
        assert len(sent) == 1
        # 静止したままでも時刻が進めば配信する（途切れと区別する）。
        node._clock.ns = 1_020_000_000
        callback(msg)
        assert len(sent) == 2

    def test_on_models_without_robot_sends_nothing(self, node_and_server):
        _server, node, sent = node_and_server
        callback = node.subscriptions['/gazebo/model_states'][1]
        node._clock.ns = 2_000_000_000
        callback(_ModelStates(['inspector'], [_model('inspector', 0.0, 0.0)]))
        assert sent == []
        assert node._latest_pose is None

    def test_box_put_uses_state_name(self, node_and_server):
        _server, node, _sent = node_and_server
        callback = node.subscriptions['/gazebo/model_states'][1]
        node._clock.ns = 1_000_000_000
        callback(_ModelStates(['th_robot'], [_model('th_robot', 0.0, 0.0)]))
        node.enqueue_incoming({'type': 'box_put', 'x': 2.0, 'y': 2.0})
        node._person_timer()
        client = node.clients[0]
        assert len(client.calls) == 1
        req = client.calls[0]
        assert not hasattr(req, 'name')  # Request に name 項目は無い。
        assert req.state.name == 'sim_box_1'
        assert (req.state.pose.position.x, req.state.pose.position.y,
                req.state.pose.position.z) == (2.0, 2.0, 0.3)
        assert req.state.reference_frame == 'world'

    def test_person_goto_then_walks_through_node(self, node_and_server):
        _server, node, _sent = node_and_server
        node.enqueue_incoming(
            {'type': 'person_goto', 'x': 1.0, 'y': 0.0, 'speed': 1.0})
        node._person_timer()
        assert node._person.moving
        node._person_timer()  # 歩行して inspector を動かす。
        client = node.clients[0]
        assert client.calls
        assert client.calls[-1].state.name == 'inspector'
        assert client.calls[-1].state.pose.position.x > 0.0

    def test_state_broadcast_only_on_change_and_latched_qos(
            self, node_and_server):
        _server, node, sent = node_and_server
        node._http_ready = True
        _msg_type, callback, qos = node.subscriptions['/system/state']
        assert qos.durability == 'TRANSIENT_LOCAL'
        callback(_SystemState(mode='IDLE', state='NONE'))
        callback(_SystemState(mode='IDLE', state='NONE'))
        assert len(sent) == 1
        callback(_SystemState(mode='MANUAL', state='NONE'))
        assert len(sent) == 2
        assert sent[-1]['mode'] == 'MANUAL'

    def test_spin_guard_exits_when_spin_dies(self, node_and_server):
        server, _node, _sent = node_and_server
        import threading

        class _Exit(Exception):
            pass

        def always_exit(code):
            raise _Exit(code)

        def boom():
            raise RuntimeError('callback が死んだ')

        with pytest.raises(_Exit):
            server._spin_guard(boom, threading.Event(), exit_fn=always_exit)
        # 通常終了中は落とさない。
        shut = threading.Event()
        shut.set()
        server._spin_guard(boom, shut, exit_fn=always_exit)

    def test_tcp_nodelay_helper(self, node_and_server):
        server, _node, _sent = node_and_server
        calls = []

        class _Sock:
            def setsockopt(self, *args):
                calls.append(args)

        class _Transport:
            def get_extra_info(self, key):
                return _Sock() if key == 'socket' else None

        ws = types.SimpleNamespace(transport=_Transport())
        assert server._enable_tcp_nodelay(ws) is True
        level, optname, value = calls[0]
        assert optname == 1 and value == 1  # TCP_NODELAY

    def test_depth_in_send_order_and_subscribed(self, node_and_server):
        server, node, _sent = node_and_server
        # 送信の種類に depth を足したとき ClientSession._ORDER に無いと捨てられる。
        assert 'depth' in server.ClientSession._ORDER
        assert '/depth_camera/obstacles' in node.subscriptions

    def _cloud_msg(self, stamp_s, points):
        import struct as _struct
        msg = _PointCloud2()
        msg.header.stamp = _Stamp(sec=int(stamp_s),
                                  nanosec=int((stamp_s % 1) * 1e9))
        msg.point_step = 12
        msg.row_step = 12 * len(points)
        msg.width = len(points)
        msg.height = 1
        msg.fields = [_PointField('x', 0), _PointField('y', 4),
                      _PointField('z', 8)]
        data = bytearray()
        for point in points:
            data += _struct.pack('<fff', *point)
        msg.data = bytes(data)
        return msg

    def test_depth_converted_with_capture_pose_and_throttled(
            self, node_and_server):
        _server, node, sent = node_and_server
        node._pose_history.add(1.0, [0.0, 0.0, 0.0])   # 撮った時刻の姿勢
        node._pose_history.add(2.0, [10.0, 0.0, 0.0])  # いまの姿勢（使わない）
        callback = node.subscriptions['/depth_camera/obstacles'][1]
        callback(self._cloud_msg(1.0, [(1.0, 0.0, 0.5)]))
        node._sim_t = 2.0
        node._depth_timer()
        assert sent[-1]['type'] == 'depth'
        assert sent[-1]['p'] == [[1.0, 0.0, 0.5]]
        # 新しい点が来なければ送り直さない（画面が途絶に気づけるように）。
        node._sim_t = 5.0
        node._depth_timer()
        assert len(sent) == 1
        node._depth_sent_t = 2.0
        # 5 Hz の間隔内は送らない。
        callback(self._cloud_msg(2.0, [(2.0, 0.0, 0.5)]))
        node._sim_t = 2.1
        node._depth_timer()
        assert len(sent) == 1
        # 間隔が空けば最新が送られる（姿勢は撮った時刻・2.0 秒のもの）。
        node._sim_t = 2.25
        node._depth_timer()
        assert len(sent) == 2
        assert sent[-1]['p'] == [[12.0, 0.0, 0.5]]

    def test_depth_mode_request_writes_file_and_marks_restart(
            self, node_and_server, tmp_path):
        _server, node, _sent = node_and_server
        request_file = tmp_path / 'depth_request.txt'
        import threading
        event = threading.Event()
        node._depth_request_file = str(request_file)
        node._restart_event = event
        node._depth_available = True
        node._depth_mode = 'off'
        node.enqueue_incoming({'type': 'depth_mode', 'mode': 'on'})
        node._person_timer()
        assert request_file.read_text(encoding='utf-8') == 'on'
        assert node.depth_restart_requested is True
        assert event.is_set()

    def test_depth_mode_request_rejections_do_not_write(
            self, node_and_server, tmp_path):
        _server, node, _sent = node_and_server
        request_file = tmp_path / 'depth_request.txt'
        node._depth_request_file = str(request_file)
        node._depth_available = True
        node._depth_mode = 'off'
        for bad in ({'type': 'depth_mode', 'mode': 'bogus'},
                    {'type': 'depth_mode', 'mode': 'off'},   # いまと同じ
                    {'type': 'depth_mode'}):
            node.enqueue_incoming(bad)
        node._person_timer()
        assert not request_file.exists()
        assert node.depth_restart_requested is False
        # 使えない像では受け付けない。
        node._depth_available = False
        node.enqueue_incoming({'type': 'depth_mode', 'mode': 'on'})
        node._person_timer()
        assert not request_file.exists()
        assert node.depth_restart_requested is False

    def test_status_includes_depth_mode(self, node_and_server):
        _server, node, _sent = node_and_server
        node._depth_mode = 'avoid'
        msg = node._status_message()
        assert msg['depth_mode'] == 'avoid'

    def test_low_box_and_desk_put_and_clear(self, node_and_server):
        _server, node, _sent = node_and_server
        # 机の最小距離の判定には機体の位置がいる。
        callback = node.subscriptions['/gazebo/model_states'][1]
        node._clock.ns = 1_000_000_000
        callback(_ModelStates(['th_robot'], [_model('th_robot', 0.0, 0.0)]))
        node.enqueue_incoming({'type': 'low_box_put', 'x': 2.0, 'y': 2.0})
        node._person_timer()
        client = node.clients[0]
        req = client.calls[-1]
        assert req.state.name == 'sim_low_1'
        assert (req.state.pose.position.x, req.state.pose.position.y,
                req.state.pose.position.z) == (2.0, 2.0, 0.09)
        node.enqueue_incoming({'type': 'desk_put', 'x': 2.0, 'y': -2.0})
        node._person_timer()
        req = client.calls[-1]
        assert req.state.name == 'sim_desk_1'
        assert req.state.pose.position.z == 0.0
        # 机は機体（原点）から 1.0 m 以内には置けない。
        before = len(client.calls)
        node.enqueue_incoming({'type': 'desk_put', 'x': 0.5, 'y': 0.0})
        node._person_timer()
        assert len(client.calls) == before
        # 「物を消す」は机も消せる。
        node.enqueue_incoming({'type': 'box_remove', 'id': 'sim_desk_1'})
        node._person_timer()
        assert client.calls[-1].state.name == 'sim_desk_1'
        assert client.calls[-1].state.pose.position.z == -5.0
        # 「物を全部消す」は箱・低い箱・机を全部床下へ戻す。
        before = len(client.calls)
        node.enqueue_incoming({'type': 'box_clear'})
        node._person_timer()
        cleared = {call.state.name for call in client.calls[before:]}
        assert cleared == ({f'sim_box_{i}' for i in range(1, 7)}
                           | {f'sim_low_{i}' for i in range(1, 4)}
                           | {f'sim_desk_{i}' for i in range(1, 3)})


class _FakeWs:
    def __init__(self, delay=0.0, fail=False):
        self.sent = []
        self.closed_code = None
        self._delay = delay
        self._fail = fail

    async def send(self, text):
        if self._delay:
            import asyncio
            await asyncio.sleep(self._delay)
        if self._fail:
            raise ConnectionError('切れた')
        self.sent.append(text)

    async def close(self, code=None, reason=None):
        self.closed_code = code if code is not None else 1000


class TestClientSession:
    def test_slow_client_gets_latest_only_and_failure_closes(self):
        import asyncio

        async def scenario(server):
            # 溜まっている間に置き換わるものは最新だけが届く。
            ws = _FakeWs()
            session = server.ClientSession(ws)
            task = asyncio.create_task(session.run())
            session.offer('pose', {'type': 'pose', 't': 1})
            session.offer('pose', {'type': 'pose', 't': 2})
            await asyncio.sleep(0.05)
            assert [json.loads(s)['t'] for s in ws.sent] == [2]
            session.request_close()
            await task

            # 送信中に置き換わったものは次に最新だけが届く。
            ws2 = _FakeWs(delay=0.1)
            session2 = server.ClientSession(ws2)
            task2 = asyncio.create_task(session2.run())
            session2.offer('pose', {'type': 'pose', 't': 1})
            await asyncio.sleep(0.02)
            session2.offer('pose', {'type': 'pose', 't': 2})
            session2.offer('pose', {'type': 'pose', 't': 3})
            await asyncio.sleep(0.3)
            assert [json.loads(s)['t'] for s in ws2.sent] == [1, 3]
            session2.request_close()
            await task2

            # 失敗したら接続を閉じる（画面は再接続する）。
            ws3 = _FakeWs(fail=True)
            session3 = server.ClientSession(ws3)
            task3 = asyncio.create_task(session3.run())
            session3.offer('pose', {'type': 'pose', 't': 1})
            await asyncio.sleep(0.05)
            assert session3.closed
            assert ws3.closed_code == 1011
            await task3

        with _server_module() as server:
            asyncio.run(scenario(server))

    def test_add_client_sends_status_and_latest_pose(self):
        import asyncio

        async def scenario(server, node):
            node._state = {'mode': 'IDLE', 'state': 'NONE',
                           'estop_ui': False, 'estop_hw': False}
            node._latest_pose = {'type': 'pose', 't': 7,
                                 'robot': [0, 0, 0], 'person': [0, 0, 0],
                                 'boxes': [], 'cmd': [0, 0], 'vel': [0, 0]}
            node._loop = asyncio.get_running_loop()
            ws = _FakeWs()
            session = node.add_client(ws)
            await asyncio.sleep(0.05)
            kinds = [json.loads(s)['type'] for s in ws.sent]
            assert 'status' in kinds and 'pose' in kinds
            node.remove_client(ws)
            assert session.closed
            await asyncio.sleep(0.02)

        with _server_module() as server:
            node = server.SimViewNode('')
            asyncio.run(scenario(server, node))


class TestMainEndToEnd:
    """main() を起動から WebSocket の pose 受信まで偽 rclpy で一度通す。

    関数単体の試験では、container_entry.sh が渡す `--ros-args` のような
    実走でしか出ない問題がすり抜けたため、entry の並びそのもので通す。
    """

    def _entry_tail_tokens(self):
        entry_path = os.path.join(_VIEWER_DIR, 'container_entry.sh')
        text = open(entry_path, encoding='utf-8').read()
        import re
        args_def = re.search(r'SERVER_ARGS=\(([^)]*)\)', text)
        assert args_def, 'SERVER_ARGS の定義が見つからない'
        for needle in ('--scene-dir', '--web-dir', '--webui-dist'):
            assert needle in args_def.group(1)
        tail = re.search(
            r'sim_view_server\.py"\s+\"\$\{SERVER_ARGS\[@\]\}\"\s+\\\n'
            r'\s*(--ros-args[^\n&]*)', text)
        assert tail, 'entry の sim_view_server 起動行が見つからない'
        return tail.group(1).split()

    def test_entry_argv_shape(self):
        assert self._entry_tail_tokens() == [
            '--ros-args', '-p', 'use_sim_time:=true']

    def test_unknown_arg_is_error_and_init_not_called(self):
        with _server_module() as server:
            state = server.rclpy._state
            with pytest.raises(SystemExit) as exc:
                server.main(['--bogus'])
            assert exc.value.code == 2
            assert state['init_args'] is None

    def test_main_startup_to_pose_with_fake_rclpy(self, tmp_path):
        import asyncio
        import threading
        import urllib.request

        import websockets

        # 空きポートを3つ確保してから使う（実走中の既定ポートには触らない）。
        _socks = []
        _ports = []
        try:
            for _i in range(3):
                _sock = socket.socket()
                _sock.bind(('127.0.0.1', 0))
                _socks.append(_sock)
                _ports.append(_sock.getsockname()[1])
        finally:
            for _sock in _socks:
                _sock.close()
        viewer_port, webui_port, ws_port = _ports

        scene_dir = tmp_path / 'scene'
        scene_dir.mkdir()
        web_dir = tmp_path / 'web'
        web_dir.mkdir()
        (web_dir / 'index.html').write_text('<html>viewer</html>', encoding='utf-8')
        dist_dir = tmp_path / 'dist'
        dist_dir.mkdir()
        (dist_dir / 'index.html').write_text('<html>webui</html>', encoding='utf-8')
        argv = (['--scene-dir', str(scene_dir), '--web-dir', str(web_dir),
                 '--webui-dist', str(dist_dir),
                 '--viewer-port', str(viewer_port),
                 '--webui-port', str(webui_port),
                 '--ws-port', str(ws_port)]
                + self._entry_tail_tokens())

        # LAN 側の自IP（--bind 0.0.0.0 のとき LAN Origin が拒否される確認に使う）。
        lan_ip = None
        try:
            udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            udp.connect(('8.8.8.8', 80))
            lan_ip = udp.getsockname()[0]
            udp.close()
            if lan_ip.startswith('127.'):
                lan_ip = None
        except OSError:
            lan_ip = None
        assert lan_ip, 'LAN IP を特定できないため --bind の確認ができない'

        with _server_module() as server:
            state = server.rclpy._state
            scan = _LaserScan()
            scan.ranges = [1.0, 2.0]
            state['queue'] = [
                ('/gazebo/model_states', _ModelStates(
                    ['th_robot', 'inspector'],
                    [_model('th_robot', 1.0, 2.0),
                     _model('inspector', 3.0, 4.0)])),
                ('/system/state', _SystemState(mode='IDLE', state='NONE')),
                ('/scan', scan),
            ]

            # 実際に bind されたアドレスを見るため、サーバ生成を捕まえる。
            captured_http = []
            captured_ws = []
            _real_start_http = server.start_http_server

            def _capturing_start_http(handler, host, port):
                srv = _real_start_http(handler, host, port)
                captured_http.append((host, port, srv.socket.getsockname()))
                return srv

            _real_ws_serve = server.ws_serve

            def _capturing_ws_serve(handler, host, port, **kwargs):
                captured_ws.append((host, port))
                return _real_ws_serve(handler, host, port, **kwargs)

            server.start_http_server = _capturing_start_http
            server.ws_serve = _capturing_ws_serve

            def start_phase(lan, bind=None):
                captured_http.clear()
                captured_ws.clear()
                # --lan / --bind は entry の並び（--ros-args の前）に入れる。
                extra = (['--lan'] if lan else []) \
                    + (['--bind', bind] if bind else [])
                phase_argv = argv[:-3] + extra + argv[-3:]
                stop = threading.Event()
                result = {}

                def target():
                    try:
                        result['code'] = server.main(
                            phase_argv, shutdown_event=stop)
                    except BaseException as e:  # noqa: BLE001 - 試験側で見る。
                        result['error'] = e

                thread = threading.Thread(target=target, daemon=True)
                thread.start()
                # HTTP が上がるまで待つ（main の起動の途中を実地で見る）。
                deadline = time.monotonic() + 10
                while True:
                    try:
                        with urllib.request.urlopen(
                                f'http://127.0.0.1:{viewer_port}/config.json',
                                timeout=2) as resp:
                            assert resp.status == 200
                        break
                    except Exception:
                        if time.monotonic() > deadline:
                            stop.set()
                            thread.join(timeout=10)
                            raise AssertionError(
                                f'HTTP が上がりませんでした: {result}')
                        time.sleep(0.1)
                assert state['delivered'].wait(timeout=10)
                return phase_argv, stop, result, thread

            def stop_phase(stop, result, thread):
                stop.set()
                thread.join(timeout=10)
                assert not thread.is_alive(), 'main() が止まらなかった'
                assert 'error' not in result, result.get('error')
                assert result.get('code') == 0

            async def collect_pose_to(url):
                async with websockets.connect(
                        url,
                        additional_headers={
                            'Origin': f'http://localhost:{viewer_port}'}) as ws:
                    while True:
                        raw = await asyncio.wait_for(ws.recv(), timeout=10)
                        msg = json.loads(raw)
                        if msg.get('type') == 'pose':
                            return msg

            # ── 第1相: --lan なし（127.0.0.1 だけで待ち、Origin を検査する）──
            phase_argv, stop, result, thread = start_phase(lan=False)
            try:
                pose = asyncio.run(
                    collect_pose_to(f'ws://127.0.0.1:{ws_port}'))
                assert pose['robot'] == [1.0, 2.0, 0.0]
                assert pose['person'] == [3.0, 4.0, 0.0]
                # rclpy.init には元の引数（--ros-args つき）が渡っている。
                assert state['init_args'] == phase_argv

                # 許可しない Origin と Origin なしは 1008 で閉じられ、
                # pose も操作（box_put）も効かないこと。
                async def evil_checks():
                    outcomes = {}
                    for label, headers in (
                            ('evil', {'Origin': 'http://evil.example'}),
                            ('none', None)):
                        try:
                            async with websockets.connect(
                                    f'ws://127.0.0.1:{ws_port}',
                                    additional_headers=headers,
                                    open_timeout=5) as ws:
                                try:
                                    await ws.send(json.dumps(
                                        {'type': 'box_put', 'x': 2, 'y': 2}))
                                except Exception:
                                    pass
                                raw = await asyncio.wait_for(ws.recv(), timeout=3)
                                outcomes[label] = ('msg', raw)
                        except websockets.exceptions.ConnectionClosed as e:
                            code = e.rcvd.code if e.rcvd is not None else None
                            outcomes[label] = ('closed', code)
                    return outcomes

                outcomes = asyncio.run(evil_checks())
                assert outcomes['evil'] == ('closed', 1008), outcomes
                assert outcomes['none'] == ('closed', 1008), outcomes
                node = state.get('node')
                assert node is not None
                assert node.clients[0].calls == [], (
                    '許可しない Origin の box_put が効いている')

                # --lan なしでは HTTP 2つと ws の3つとも 127.0.0.1 で待つこと。
                assert captured_http and all(
                    host == '127.0.0.1' and sockname[0] == '127.0.0.1'
                    for host, _port, sockname in captured_http), captured_http
                assert captured_ws == [('127.0.0.1', ws_port)], captured_ws
            finally:
                stop_phase(stop, result, thread)

            # ── 第2相: --lan のみ（待ち受けは変わらず 127.0.0.1 のまま）──
            # --lan は Origin 検査と config.json の lan にだけ効き、
            # bind アドレスは --bind が決める。
            phase_argv2, stop2, result2, thread2 = start_phase(lan=True)
            try:
                pose2 = asyncio.run(
                    collect_pose_to(f'ws://127.0.0.1:{ws_port}'))
                assert pose2['robot'] == [1.0, 2.0, 0.0]
                assert state['init_args'] == phase_argv2
                assert captured_http and all(
                    host == '127.0.0.1' and sockname[0] == '127.0.0.1'
                    for host, _port, sockname in captured_http), captured_http
                assert captured_ws == [('127.0.0.1', ws_port)], captured_ws
            finally:
                stop_phase(stop2, result2, thread2)

            # ── 第3相: --bind 0.0.0.0（--lan なし）──
            # 待ち受けは広がるが、LAN の Origin は拒否され（--bind では緩めない）、
            # config.json の lan も False のままであること。
            _argv3, stop3, result3, thread3 = start_phase(
                lan=False, bind='0.0.0.0')
            try:
                assert captured_http and all(
                    host == '0.0.0.0' and sockname[0] == '0.0.0.0'
                    for host, _port, sockname in captured_http), captured_http
                assert captured_ws == [('0.0.0.0', ws_port)], captured_ws
                with urllib.request.urlopen(
                        f'http://127.0.0.1:{viewer_port}/config.json',
                        timeout=3) as resp:
                    assert json.loads(resp.read())['lan'] is False

                async def lan_origin_check():
                    # Host（接続先の LAN IP）と Origin の LAN ホストが一致する形で
                    # 接続する（--lan なら通ってしまう条件をそのまま作る）。
                    try:
                        async with websockets.connect(
                                f'ws://{lan_ip}:{ws_port}',
                                additional_headers={
                                    'Origin': f'http://{lan_ip}:'
                                              f'{viewer_port}'},
                                open_timeout=5) as ws:
                            raw = await asyncio.wait_for(ws.recv(), timeout=3)
                            return ('msg', raw)
                    except websockets.exceptions.ConnectionClosed as e:
                        return ('closed',
                                e.rcvd.code if e.rcvd is not None else None)

                assert asyncio.run(lan_origin_check()) == ('closed', 1008)
            finally:
                stop_phase(stop3, result3, thread3)


class TestStaticServerWiring:
    def test_source_uses_websockets_asyncio_and_rclpy_thread(self):
        src = open(_SERVER_PATH, encoding='utf-8').read()
        assert 'from websockets.asyncio.server import serve' in src
        assert 'rclpy.spin' in src
        assert 'threading.Thread' in src
        assert 'declare_parameter' not in src  # use_sim_time を二重宣言しない。
        with _server_module() as server:
            defaults = {server.VIEWER_HTTP_PORT, server.WEBSOCKET_PORT,
                        server.WEBUI_HTTP_PORT}
            assert len(defaults) == 3
            assert all(0 < p < 65536 for p in defaults)
        assert 'origin_allowed' in src
        assert '_pose_timer' not in src  # pose は受信駆動（ポーリングしない）。
        assert 'call_soon_threadsafe' in src
        assert 'TCP_NODELAY' in src
        assert 'TRANSIENT_LOCAL' in src
        assert '_spin_guard' in src
        assert 'msg.header' not in src.split('def _on_scan')[0].split(
            'def _on_models')[1]  # ModelStates に header は無い。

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
