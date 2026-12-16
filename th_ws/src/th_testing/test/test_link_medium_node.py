"""
test_link_medium_node.py — connectivity_checker の pc_link（F-69）のノード試験。

本物の connectivity_checker を生成 yaml 先渡しで起動し、偽の route・sysfs を
パラメータで渡して `/system/link_status` の `pc_link` が wired／wireless になること、
ファイルが無くても null で link_status が出続けることを確かめる。
"""
import json
import os
import sys
import tempfile
import time
import unittest

import pytest
import rclpy
from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
                       QoSReliabilityPolicy)

import launch
import launch_ros.actions
import launch_testing
import launch_testing.actions

from std_msgs.msg import String

_THIS_DIR = os.path.dirname(os.path.abspath(__file__))
_LAUNCH_DIR = os.path.abspath(os.path.join(_THIS_DIR, '..', '..', 'th_bringup', 'launch'))
if _LAUNCH_DIR not in sys.path:
    sys.path.insert(0, _LAUNCH_DIR)
import params_generation as pg  # noqa: E402

_GEN_DIR = tempfile.mkdtemp(prefix='link_medium_test_gen_')
_ROUTE_FILE = os.path.join(_GEN_DIR, 'route')
_SYSFS = os.path.join(_GEN_DIR, 'sysfs_net')
_HEADER = "Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT\n"


def _route(iface):
    # 192.168.5.0/24（dest 0005A8C0・mask 00FFFFFF。/proc/net/route の逆順表記）
    return _HEADER + f"{iface}\t0005A8C0\t00000000\t0003\t0\t0\t0000\t00FFFFFF\t0\t0\t0\n"


def _generated_yaml(name):
    out_dir = os.path.join(_GEN_DIR, 'generated')
    pg.run_generation(
        stage=4, sim=False, nodes=list(pg.REGISTRY_NODES), out_dir=out_dir,
        registry_path=os.path.join(
            _THIS_DIR, '..', '..', 'th_params', 'config', 'registry.yaml'),
        calib_dir=os.path.join(_GEN_DIR, 'no_calib'),
        overrides_path=os.path.join(_GEN_DIR, 'no_overrides.yaml'))
    return os.path.join(out_dir, name)


def _set_operstate(iface, state):
    os.makedirs(os.path.join(_SYSFS, iface), exist_ok=True)
    with open(os.path.join(_SYSFS, iface, 'operstate'), 'w', encoding='utf-8') as f:
        f.write(state + '\n')


def _write_fakes():
    os.makedirs(os.path.join(_SYSFS, 'wlan0', 'wireless'), exist_ok=True)
    os.makedirs(os.path.join(_SYSFS, 'br0'), exist_ok=True)
    _set_operstate('br0', 'up')
    _set_operstate('wlan0', 'up')
    with open(_ROUTE_FILE, 'w', encoding='utf-8') as f:
        f.write(_route('br0'))


@pytest.mark.launch_test
def generate_test_description():
    _write_fakes()
    node = launch_ros.actions.Node(
        package='th_state',
        executable='connectivity_checker.py',
        name='connectivity_checker',
        parameters=[_generated_yaml('connectivity_checker.yaml'), {
            'sim': False,  # sim=True は up を出さない（test_link_medium_sim_node.py）
            'pc_link_route_file': _ROUTE_FILE,
            'pc_link_sysfs_net_dir': _SYSFS,
        }],
        output='screen',
    )
    return launch.LaunchDescription([
        node,
        launch_testing.actions.ReadyToTest(),
    ]), {'connectivity_checker': node}


class TestLinkMediumNode(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        rclpy.init()

    @classmethod
    def tearDownClass(cls):
        rclpy.shutdown()

    def setUp(self):
        self.node = rclpy.create_node('test_link_medium_client')
        self.history = []
        qos = QoSProfile(
            depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
            durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
            history=QoSHistoryPolicy.KEEP_LAST)
        self.node.create_subscription(String, '/system/link_status',
                                      self.history.append, qos)

    def tearDown(self):
        self.node.destroy_node()

    def _spin(self, duration=0.3):
        deadline = time.time() + duration
        while time.time() < deadline:
            rclpy.spin_once(self.node, timeout_sec=0.05)

    def _payloads(self):
        out = []
        for m in self.history:
            try:
                out.append(json.loads(m.data))
            except ValueError:
                pass
        return out

    def _wait_for(self, pred, timeout=15.0):
        deadline = time.time() + timeout
        while time.time() < deadline:
            self._spin(0.3)
            payloads = self._payloads()
            values = [p.get('pc_link') for p in payloads]
            if any(pred(v) for v in values):
                return payloads
        self.fail(f'条件に合う pc_link が来ない（直近: {[p.get("pc_link") for p in self._payloads()[-3:]]}）')

    def test_pc_link_wired_wireless_then_missing(self):
        # 1) br0（無線でない）への /24 経路 → wired
        with open(_ROUTE_FILE, 'w', encoding='utf-8') as f:
            f.write(_route('br0'))
        self._wait_for(lambda v: v == {'medium': 'wired', 'iface': 'br0', 'up': True})

        # 2) wlan0（wireless の印あり）への /24 経路に書き換える → wireless
        with open(_ROUTE_FILE, 'w', encoding='utf-8') as f:
            f.write(_route('wlan0'))
        self._wait_for(lambda v: v == {'medium': 'wireless', 'iface': 'wlan0', 'up': True})

        # 2b) 口が落ちる（operstate=down）→ up が false・medium は null（#36）
        _set_operstate('wlan0', 'down')
        self._wait_for(lambda v: v == {'medium': None, 'iface': None, 'up': False})
        _set_operstate('wlan0', 'up')

        # 2c) 既定の経路（別の無線）だけ → up が false（#36）
        with open(_ROUTE_FILE, 'w', encoding='utf-8') as f:
            f.write(_HEADER + "wlan0\t00000000\t00000000\t0003\t0\t0\t0258\t00000000\t0\t0\t0\n")
        self._wait_for(lambda v: v == {'medium': None, 'iface': None, 'up': False})

        # 3) ファイルを消しても null になり、link_status 自体は出続ける
        before = len(self.history)
        os.remove(_ROUTE_FILE)
        payloads = self._wait_for(lambda v: v == {'medium': None, 'iface': None, 'up': None})
        assert any('items' in p for p in payloads)
        self._spin(2.5)
        assert len(self.history) > before, 'ファイルが無いと link_status が止まった'


if __name__ == '__main__':
    unittest.main()
