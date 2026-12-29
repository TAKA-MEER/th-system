"""
test_teach_save_timeout_node.py
===============================
教示の保存の締め切り teach_save_timeout_ms（2026-12-15・SM-3.1.2-152）。
route_recorder を**起動しない**構成で、書き出しの結果が返らなくても保存中に閉じ込められない:
  - SAVING（「保存」）→ 締め切りで PAUSE。guide（teach_save_failed）が出る
  - SAVING_EXIT（「保存して終了」）→ 締め切りで FINISH
  - SAVING → SAVING_EXIT（保存中の「終了」）では計り直さない（SAVING に入った時刻から数える）
生成 yaml を先に渡してから締め切りだけ短く上書きする（registry → 生成 yaml → ノードの経路を通す）。

rclpy 要＝ホスト除外（CLAUDE.md の除外一覧に載せる）。
"""
import json
import os
import sys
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
from th_system_msgs.msg import StateEffect, StateEvent, SystemState
from th_system_msgs.srv import UiTrigger

_THIS_DIR = os.path.dirname(__file__)
_LAUNCH_DIR = os.path.abspath(os.path.join(
    _THIS_DIR, '..', '..', 'th_bringup', 'launch'))
if _LAUNCH_DIR not in sys.path:
    sys.path.insert(0, _LAUNCH_DIR)
import params_generation as pg  # noqa: E402

_GEN_DIR = None


def _generated_yaml(name):
    global _GEN_DIR
    if _GEN_DIR is None:
        _GEN_DIR = tempfile.mkdtemp(prefix='teach_save_timeout_gen_')
        out_dir = os.path.join(_GEN_DIR, 'generated')
        pg.run_generation(
            stage=4, sim=False, nodes=list(pg.REGISTRY_NODES), out_dir=out_dir,
            registry_path=os.path.join(
                _THIS_DIR, '..', '..', 'th_params', 'config', 'registry.yaml'),
            calib_dir=os.path.join(_GEN_DIR, 'no_calib'),
            overrides_path=os.path.join(_GEN_DIR, 'no_overrides.yaml'))
    return os.path.join(_GEN_DIR, 'generated', name)


SAVE_TIMEOUT_MS = 4000

_STATE_QOS = QoSProfile(
    depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
    durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
    history=QoSHistoryPolicy.KEEP_LAST)


@pytest.mark.launch_test
def generate_test_description():
    state_manager = launch_ros.actions.Node(
        package='th_state', executable='state_manager.py', name='state_manager',
        parameters=[_generated_yaml('state_manager.yaml'), {
            'link_wait_timeout_ms': 120_000,
            'screen_stale_ms': 120_000,
            'teach_save_timeout_ms': SAVE_TIMEOUT_MS,
            'jog_lease_ms': 600_000,   # REC の間に満了させない
        }],
        output='screen')
    return launch.LaunchDescription([
        state_manager,
        launch_testing.actions.ReadyToTest(),
    ]), {}


class TestTeachSaveTimeoutNode(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        rclpy.init()

    @classmethod
    def tearDownClass(cls):
        rclpy.shutdown()

    def setUp(self):
        self.node = rclpy.create_node('test_teach_save_timeout_client')
        self._states = []
        self.node.create_subscription(
            SystemState, '/system/state', self._states.append, _STATE_QOS)
        self._effects = []
        self.node.create_subscription(StateEffect, '/system/effect', self._effects.append, 10)
        self.pub_event = self.node.create_publisher(StateEvent, '/system/event', 10)
        self.cli = self.node.create_client(UiTrigger, '/system/trigger')
        assert self.cli.wait_for_service(timeout_sec=10.0), 'state_manager が起動していない'

    def tearDown(self):
        self.node.destroy_node()

    def _spin(self, duration=0.2):
        end = time.time() + duration
        while time.time() < end:
            rclpy.spin_once(self.node, timeout_sec=0.05)

    def _trigger(self, trigger, arg=None):
        req = UiTrigger.Request()
        req.trigger = trigger
        req.arg_json = json.dumps(arg) if arg else ''
        req.requester = 'test'
        fut = self.cli.call_async(req)
        rclpy.spin_until_future_complete(self.node, fut, timeout_sec=5.0)
        return fut.result()

    def _cur(self):
        s = self._states[-1] if self._states else None
        return (s.mode, s.state) if s else (None, None)

    def _wait(self, mode, state, timeout=8.0):
        end = time.time() + timeout
        while time.time() < end:
            self._spin(0.05)
            if self._cur() == (mode, state):
                return True
        return False

    def _start_record_args(self, n0):
        end = time.time() + 5.0
        while time.time() < end:
            self._spin(0.05)
            for e in self._effects[n0:]:
                if e.name == 'start_record':
                    return json.loads(e.args_json)
        self.fail('start_record の effect が届かない')

    def _to_rec(self, rid):
        self._spin(1.0)
        if not self._states or self._states[-1].mode == 'INIT':
            assert self._wait('INIT', 'CHECK', 10.0)
            ev = StateEvent()
            ev.event = 'evt.link_ok'
            ev.source_node = 'test'
            self.pub_event.publish(ev)
        # 前の試験が教示の途中で止まっていたら、IDLE へ戻す（記録は破棄する）。
        for _ in range(3):
            mode, state = self._cur()
            if mode != 'TEACH_MANUAL':
                break
            if state == 'FINISH':
                assert self._trigger('ui.discard').accepted
            else:
                assert self._trigger('ui.finish').accepted
            self._spin(0.5)
        assert self._wait('IDLE', 'NONE'), self._cur()
        assert self._trigger('ui.enter_mode', {'mode': 'TEACH_MANUAL'}).accepted
        assert self._wait('TEACH_MANUAL', 'ROUTE_SEL')
        n = len(self._effects)
        assert self._trigger('ui.route_select', {'new': True, 'id': rid}).accepted
        assert self._wait('TEACH_MANUAL', 'PAUSE')
        # route_recorder は起動しないので「記録の用意ができた」を試験が返す（D162）。
        args = self._start_record_args(n)
        ev = StateEvent()
        ev.event = 'evt.record_ready'
        ev.source_node = 'test'
        ev.arg_json = json.dumps({'prep_seq': args['prep_seq']})
        self.pub_event.publish(ev)
        self._spin(0.5)
        assert self._trigger('ui.jog.hold').accepted
        assert self._wait('TEACH_MANUAL', 'REC')

    def test_a_saving_times_out_to_pause_with_guide(self):
        self._to_rec('timeout_a')
        n = len(self._effects)
        t0 = time.time()
        assert self._trigger('ui.save').accepted
        assert self._wait('TEACH_MANUAL', 'SAVING')
        self._spin(SAVE_TIMEOUT_MS / 1000.0 - 1.5)
        assert self._cur() == ('TEACH_MANUAL', 'SAVING'), '締め切りの前に抜けた'
        assert self._wait('TEACH_MANUAL', 'PAUSE', timeout=6.0), \
            f'締め切りを過ぎても SAVING から出ない: {self._cur()}'
        assert time.time() - t0 >= SAVE_TIMEOUT_MS / 1000.0 - 0.5, '締め切りより早く抜けた'
        guides = [json.loads(e.args_json).get('key') for e in self._effects[n:]
                  if e.name == 'guide']
        assert 'teach_save_failed' in guides, f'失敗の案内が出ていない: {guides}'

    def test_b_saving_exit_times_out_to_finish(self):
        self._to_rec('timeout_b')
        assert self._trigger('ui.finish').accepted
        assert self._wait('TEACH_MANUAL', 'FINISH')
        assert self._trigger('ui.save').accepted
        assert self._wait('TEACH_MANUAL', 'SAVING_EXIT')
        assert self._wait('TEACH_MANUAL', 'FINISH', timeout=SAVE_TIMEOUT_MS / 1000.0 + 3.0), \
            f'締め切りを過ぎても SAVING_EXIT から出ない: {self._cur()}'
        # 記録は残っている（W-4 を出し直せる）: 破棄で IDLE へ戻して後始末。
        assert self._trigger('ui.discard').accepted
        assert self._wait('IDLE', 'NONE')

    def test_c_saving_to_saving_exit_does_not_restart_timer(self):
        self._to_rec('timeout_c')
        t0 = time.time()
        assert self._trigger('ui.save').accepted
        assert self._wait('TEACH_MANUAL', 'SAVING')
        self._spin(2.0)
        assert self._trigger('ui.finish').accepted
        assert self._wait('TEACH_MANUAL', 'SAVING_EXIT')
        # SAVING に入ってから SAVE_TIMEOUT_MS で FINISH へ。計り直すと t0+2+4 になる。
        assert self._wait('TEACH_MANUAL', 'FINISH', timeout=SAVE_TIMEOUT_MS / 1000.0 + 3.0)
        elapsed = time.time() - t0
        assert elapsed < SAVE_TIMEOUT_MS / 1000.0 + 1.6, \
            f'SAVING_EXIT に入ったときに締め切りを計り直している（{elapsed:.1f}s）'
        assert self._trigger('ui.discard').accepted
        assert self._wait('IDLE', 'NONE')
