"""test_venue_map_info_node.py — 保存した会場地図の日時・件数・小さな絵（D159）。

SlamControl を rclpy で生成し（インプロセス。slam_toolbox の serialize と SaveMap だけ
代役）、/map_session/venue_map を本物のトピックで受ける。保存は本番の effect
（commit_venue_map）とサービス経路の両方を通す。
rclpy 要＝ホスト除外（CLAUDE.md の ROS 試験一覧に載せる）。
"""
import os
import sys
import time
from types import SimpleNamespace

import pytest
import rclpy
from rclpy.executors import SingleThreadedExecutor
from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
                       QoSReliabilityPolicy)
from slam_toolbox.srv import SaveMap

_TEST_DIR = os.path.dirname(os.path.abspath(__file__))
_CFG = os.path.join(_TEST_DIR, '..', '..', 'th_config_manager')
sys.path.insert(0, _CFG)
sys.path.insert(0, os.path.join(_CFG, 'scripts'))

import slam_control
from slam_control import SlamControl
from std_msgs.msg import Float32
from th_system_msgs.msg import Pin, PinList, StateEffect, VenueMapInfo

_LATCH = QoSProfile(depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
                    durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
                    history=QoSHistoryPolicy.KEEP_LAST)


@pytest.fixture(scope='module', autouse=True)
def _rclpy():
    rclpy.init()
    yield
    rclpy.shutdown()


class _Env:
    def __init__(self, venue, monkeypatch):
        self.venue = venue
        self.base = os.path.join(venue, 'map')
        self.save_fails = False
        self.serialize_fails = False
        self.got = []
        self.slam = SlamControl()
        self.slam._venue_map_dir = venue
        self.slam._cli_save = SimpleNamespace(wait_for_service=lambda **_k: True)
        monkeypatch.setattr(slam_control, 'call_and_wait', self._call)
        monkeypatch.setattr(self.slam, '_serialize', self._serialize)
        monkeypatch.setattr(self.slam, '_stop_only_reject_reason', lambda: None)
        self.node = rclpy.create_node('test_venue_map_info')
        self.node.create_subscription(
            VenueMapInfo, '/map_session/venue_map', self.got.append, _LATCH)
        self.exe = SingleThreadedExecutor()
        self.exe.add_node(self.node)

    def _serialize(self, base):
        if self.serialize_fails:
            return 'disk'
        os.makedirs(os.path.dirname(base), exist_ok=True)
        for ext in ('.posegraph', '.data'):
            with open(base + ext, 'w') as f:
                f.write('g')
        return None

    def _call(self, _node, _client, req, _timeout):
        if self.save_fails:
            return SimpleNamespace(
                result=SaveMap.Response.RESULT_NO_MAP_RECEIEVD), None
        base = req.name.data
        with open(base + '.pgm', 'wb') as f:
            f.write(b'P5\n800 2\n255\n' + bytes([0]) + bytes([254]) * 1599)
        with open(base + '.yaml', 'w') as f:
            f.write('image: map.pgm\nresolution: 0.05\norigin: [-3.0, -4.0, 0.0]\n'
                    'negate: 0\noccupied_thresh: 0.65\nfree_thresh: 0.25\n')
        return SimpleNamespace(result=SaveMap.Response.RESULT_SUCCESS), None

    def latest(self, pred, timeout=5.0):
        end = time.time() + timeout
        while time.time() < end:
            self.exe.spin_once(timeout_sec=0.05)
            if self.got and pred(self.got[-1]):
                return self.got[-1]
        raise AssertionError(f'条件を満たす venue_map が来ない: {self.got[-1:]}')

    def pins(self, n, instance_id):
        self.slam._on_pins(PinList(pins=[Pin(kind='PANEL') for _ in range(n)],
                                   map_instance_id=instance_id))

    def commit(self):
        self.slam._on_effect(StateEffect(dest='map_session', name='commit_venue_map'))

    def close(self):
        self.exe.shutdown()
        self.node.destroy_node()
        self.slam.destroy_node()


@pytest.fixture()
def env(monkeypatch, tmp_path):
    e = _Env(str(tmp_path / 'venue'), monkeypatch)
    e.slam._publish_venue_map_info()   # 空の置き場を指し直した分
    yield e
    e.close()


def test_save_publishes_date_count_picture(env):
    first = env.latest(lambda m: not m.exists)
    assert first.saved_at.sec == 0 and len(first.picture.png) == 0
    before = time.time()
    env.commit()
    msg = env.latest(lambda m: m.exists and len(m.picture.png) > 0)
    assert before - 1 <= msg.saved_at.sec <= time.time() + 1
    assert msg.instance_id == env.slam._instance_id
    assert msg.pin_count == 0
    assert (msg.picture.width, msg.picture.height) == (400, 1)
    assert abs(msg.picture.resolution - 0.1) < 1e-6
    assert (msg.picture.origin_x, msg.picture.origin_y) == (-3.0, -4.0)
    # 同じ世代のピンだけ数える。
    env.pins(6, msg.instance_id)
    env.latest(lambda m: m.pin_count == 6)
    env.pins(6, 'another')
    env.latest(lambda m: m.pin_count == 0)
    # 表示の向き。
    env.slam._on_venue_view_rotation(Float32(data=90.0))
    env.latest(lambda m: m.view_rotation_deg == 90.0)
    # 変わらなければ出し直さない。
    n = len(env.got)
    env.slam._publish_venue_map_info()
    for _ in range(10):
        env.exe.spin_once(timeout_sec=0.05)
    assert len(env.got) == n


def test_failed_save_changes_nothing(env):
    env.commit()
    msg = env.latest(lambda m: m.exists and len(m.picture.png) > 0)
    env.serialize_fails = True
    env.commit()
    for _ in range(20):
        env.exe.spin_once(timeout_sec=0.05)
    assert env.got[-1].saved_at == msg.saved_at
    assert bytes(env.got[-1].picture.png) == bytes(msg.picture.png)


def test_picture_failure_drops_stale_picture(env):
    env.commit()
    env.latest(lambda m: len(m.picture.png) > 0)
    env.save_fails = True
    resp = env.slam._handle_venue_commit(SimpleNamespace(success=None, message=''))
    assert resp.success is True, '画像が書けなくても会場地図の保存は成功'
    msg = env.latest(lambda m: m.exists and len(m.picture.png) == 0)
    assert not os.path.exists(env.base + '.pgm')
    assert msg.saved_at.sec > 0


def test_patch_save_refreshes_picture(env):
    env.save_fails = True
    env.commit()
    env.latest(lambda m: m.exists)
    env.save_fails = False
    assert env.slam._commit_venue_patch() is None
    env.latest(lambda m: len(m.picture.png) > 0)


def test_old_map_without_date(env):
    env._serialize(env.base)
    env.slam._publish_venue_map_info()
    msg = env.latest(lambda m: m.exists)
    assert msg.saved_at.sec == 0 and len(msg.picture.png) == 0
    assert msg.instance_id == ''
