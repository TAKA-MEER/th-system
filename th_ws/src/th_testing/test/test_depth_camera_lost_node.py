"""test_depth_camera_lost_node.py — デプスカメラの途絶（DC-6）を本物の state_manager・connectivity_checker で通す。

registry から生成した yaml を渡して 2 つのノードを同じプロセスに作り、/depth_camera/status を流して止める。
"""
import importlib.util
import json
import os
import sys
import time

import pytest
import rclpy
from ament_index_python.packages import get_package_prefix
from rclpy.executors import SingleThreadedExecutor
from rclpy.parameter import Parameter
from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile, QoSReliabilityPolicy)
from std_msgs.msg import String
from th_system_msgs.msg import StateEffect, StateEvent, SystemState

_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(_DIR, '..', '..', 'th_bringup', 'launch'))
import params_generation as pg  # noqa: E402

_LATCHED = QoSProfile(depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
                      durability=QoSDurabilityPolicy.TRANSIENT_LOCAL, history=QoSHistoryPolicy.KEEP_LAST)


def _load(name):
    path = os.path.join(get_package_prefix('th_state'), 'lib', 'th_state', name + '.py')
    spec = importlib.util.spec_from_file_location(name + '_under_test', path)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


class Bench:
    def __init__(self):
        self.sm = _load('state_manager').StateManager()
        self.cc = _load('connectivity_checker').ConnectivityChecker()
        self.n = rclpy.create_node('t_depth_camera_lost')
        self.pub = self.n.create_publisher(String, '/depth_camera/status', 5)
        self.states, self.link, self.effects, self.events = [], [], [], []
        self.n.create_subscription(SystemState, '/system/state', self.states.append, _LATCHED)
        self.n.create_subscription(String, '/system/link_status',
                                   lambda m: self.link.append(json.loads(m.data)), _LATCHED)
        self.n.create_subscription(StateEffect, '/system/effect', self.effects.append, 10)
        self.n.create_subscription(StateEvent, '/system/event', self.events.append, 10)
        self.ex = SingleThreadedExecutor()
        for x in (self.sm, self.cc, self.n):
            self.ex.add_node(x)

    def spin(self, sec, camera, until=None):
        """sec 秒まわす。camera なら 0.1 秒ごとに 1 枚。until が真になったら、かかった秒を返す。"""
        t0 = time.monotonic()
        nxt = t0
        while time.monotonic() - t0 < sec:
            if camera and time.monotonic() >= nxt:
                self.pub.publish(String(data='{"floor_ok": true}'))
                nxt += .1
            self.ex.spin_once(timeout_sec=.01)
            if until and until():
                return time.monotonic() - t0
        return None

    def put(self, mode, state):
        self.sm.mode, self.sm.state = mode, state
        self.spin(.4, camera=True)

    @property
    def now(self):
        return (self.sm.mode, self.sm.state)


@pytest.fixture(scope='module')
def b(tmp_path_factory):
    out = tmp_path_factory.mktemp('gen')
    pg.run_generation(stage=4, sim=False, nodes=list(pg.REGISTRY_NODES), out_dir=str(out),
                      registry_path=os.path.join(_DIR, '..', '..', 'th_params', 'config', 'registry.yaml'),
                      calib_dir=str(out / 'none'), overrides_path=str(out / 'none.yaml'))
    args = ['--ros-args']
    for f in ('state_manager', 'connectivity_checker'):
        args += ['--params-file', str(out / (f + '.yaml'))]
    rclpy.init(args=args)
    bench = Bench()
    yield bench
    for x in (bench.sm, bench.cc, bench.n):
        x.destroy_node()
    rclpy.shutdown()


def test_1_values_come_from_the_registry(b):
    for node in (b.sm, b.cc):
        assert node.get_parameter('depth_lost_ms').value == 2000
        assert node.get_parameter('depth_back_ms').value == 3000


def test_2_without_a_camera_nothing_happens(b):
    b.sm.mode, b.sm.state = 'FOLLOW', 'RUN'
    b.spin(3.5, camera=False)
    assert b.now == ('FOLLOW', 'RUN')
    assert b.link and all('depth_camera' in p and p['depth_camera'] is None for p in b.link)


def test_3_lost_while_driving_pauses_and_can_resume_without_the_camera(b):
    b.spin(4.5, camera=True)
    assert b.link[-1]['depth_camera']['state'] == 'ok'
    assert b.link[-1]['depth_camera']['age_ms'] < 1000
    assert b.now == ('FOLLOW', 'RUN')
    b.effects.clear()
    took = b.spin(5., camera=False, until=lambda: b.now == ('FOLLOW', 'PAUSE'))
    assert took is not None and 1.5 < took < 2.8, took
    b.spin(1.5, camera=False)
    assert b.states[-1].pause_reason == 'depth_camera_lost'
    assert b.states[-1].speed_limit == 'stop'
    assert any(e.name == 'open_window' for e in b.effects)
    assert b.link[-1]['depth_camera']['state'] == 'lost'
    assert not b.sm._fault_active                                # フォルトではない
    # 途絶えたまま走り直しても、もう一度は止めない
    b.sm.mode, b.sm.state = 'FOLLOW', 'RUN'
    b.spin(3., camera=False)
    assert b.now == ('FOLLOW', 'RUN')


def test_4_return_does_not_start_driving_and_arms_again(b):
    b.sm.mode, b.sm.state = 'FOLLOW', 'PAUSE'
    b.spin(4.5, camera=True)
    assert b.now == ('FOLLOW', 'PAUSE')
    assert b.link[-1]['depth_camera']['state'] == 'ok'
    b.put('REPLAY', 'RUN')
    assert b.spin(4., camera=False, until=lambda: b.now == ('REPLAY', 'PAUSE')) is not None


def test_5_manual_driving_is_not_stopped(b):
    # 教示（手動）の REC はリース満了で PAUSE に落ちる（SM-3.1.2-165）。ここは映像の話。
    b.sm.set_parameters([Parameter('jog_lease_ms', value=600_000)])
    b.sm.mode, b.sm.state = 'TEACH_MANUAL', 'REC'
    b.spin(4.5, camera=True)
    assert b.link[-1]['depth_camera']['state'] == 'ok'
    b.sm._last_reject_reason_before = b.states[-1].last_reject_reason
    b.spin(3.5, camera=False)
    assert b.now == ('TEACH_MANUAL', 'REC')
    assert b.link[-1]['depth_camera']['state'] == 'lost'
    # 止めないモードでは遷移表へ流さない（拒否の理由を汚さない）
    assert b.states[-1].last_reject_reason == b.sm._last_reject_reason_before


def test_6_link_ok_does_not_wait_for_the_camera(b):
    """疎通の合否の項目に入っていない。"""
    assert set(b.link[-1]['items']) == {'esp32_feedback', 'esp32_loopback', 'lidar', 'nodes'}
