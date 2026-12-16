"""
test_manual_jog_lease_node.py
=============================
#43（SM-3.1.2-011）: 手動走行でスティックを離したら一時停止中へ戻る。

本物の state_manager だけを起動し、実機と同じ入口（`/ui/jog_lease` のリース）で
MANUAL に入って `/system/state` を見る。MANUAL ではジョグ介入（`jog_active`）は
立たない（スティック自体が走行操作）。以前はリース満了が一度も出ず、離しても
RUN のまま残っていた。

  a. リースを流し続けている間（2 秒）は RUN のままで `jog_active` は偽
  b. 流し止めると `jog_lease_ms`＋1 秒以内に PAUSE へ戻る
  c. 流し直すと RUN に戻る（`jog_active` は依然として偽）
  d. PAUSE の間は満了で状態が揺れない（RUN に入った直後に古い時刻で満了しない）

rclpy 要＝ホストでは回さない（Docker で回す）。
"""
import json
import time
import unittest

import pytest
import rclpy
from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
                        QoSReliabilityPolicy)
from std_msgs.msg import Bool, String

import launch
import launch_ros.actions
import launch_testing
import launch_testing.actions

from th_system_msgs.msg import FaultStatus, SystemState
from th_system_msgs.srv import UiTrigger

JOG_LEASE_MS = 600
LEASE_PERIOD_S = 0.2  # 実機の WebUI がリースを送る間隔（0.2 秒）

_LATCHED = QoSProfile(
    depth=1,
    reliability=QoSReliabilityPolicy.RELIABLE,
    durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
    history=QoSHistoryPolicy.KEEP_LAST)


@pytest.mark.launch_test
def generate_test_description():
    state_manager = launch_ros.actions.Node(
        package='th_state', executable='state_manager.py', name='state_manager',
        parameters=[{
            'jog_lease_ms': JOG_LEASE_MS,
            'link_wait_timeout_ms': 60_000,
            'ui_active_window_s': 5,
            'screen_stale_ms': 60_000,
        }],
        output='screen')
    return launch.LaunchDescription([
        state_manager, launch_testing.actions.ReadyToTest(),
    ]), {}


class TestManualJogLeaseNode(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        rclpy.init()

    @classmethod
    def tearDownClass(cls):
        rclpy.shutdown()

    def setUp(self):
        self.jog = False
        n = self.node = rclpy.create_node('test_manual_jog_lease_client')
        self.hist = []
        n.create_subscription(SystemState, '/system/state', self.hist.append, _LATCHED)
        self.pub_fault = n.create_publisher(FaultStatus, '/safety/fault', 5)
        self.pub_hw = n.create_publisher(Bool, '/safety/estop_hw', 10)
        self.pub_jog = n.create_publisher(String, '/ui/jog_lease', 1)
        self.cli_trigger = n.create_client(UiTrigger, '/system/trigger')
        assert self.cli_trigger.wait_for_service(timeout_sec=10.0), 'state_manager が起動していない'
        self.timer = n.create_timer(LEASE_PERIOD_S, self._publish_lease)
        self._spin(0.5)
        self.pub_fault.publish(FaultStatus(active=False, fault_type='', severity=''))
        self.pub_hw.publish(Bool(data=False))
        self._spin(0.3)
        self._trigger('ui.finish')
        assert self._wait_mode('IDLE', 'NONE'), 'IDLE に戻らない'

    def tearDown(self):
        self.jog = False
        self._trigger('ui.finish')
        self.node.destroy_node()

    def _publish_lease(self):
        if self.jog:
            self.pub_jog.publish(String(data='manual-lease-test'))

    def _spin(self, duration=0.2):
        end = time.time() + duration
        while time.time() < end:
            rclpy.spin_once(self.node, timeout_sec=0.05)

    def _trigger(self, trigger, arg=None):
        req = UiTrigger.Request()
        req.trigger = trigger
        req.arg_json = json.dumps(arg) if arg else ''
        req.requester = 'test'
        fut = self.cli_trigger.call_async(req)
        rclpy.spin_until_future_complete(self.node, fut, timeout_sec=3.0)
        return fut.result()

    def _wait_mode(self, mode, state=None, timeout=4.0):
        end = time.time() + timeout
        while time.time() < end:
            self._spin(0.1)
            if self.hist and self.hist[-1].mode == mode and (
                    state is None or self.hist[-1].state == state):
                return True
        return False

    def _go_manual(self):
        res = self._trigger('ui.enter_mode', {'mode': 'MANUAL'})
        assert res.accepted, res.reject_reason_key
        assert self._wait_mode('MANUAL'), 'MANUAL に入らない'

    def _manual_snapshots(self):
        return [s for s in self.hist if s.mode == 'MANUAL']

    def test_lease_expiry_pauses_and_regrip_resumes(self):
        self._go_manual()
        self.assertEqual(self.hist[-1].state, 'PAUSE')

        # a+c: 握り続けている間は RUN のまま、jog_active は立たない。
        self.jog = True
        assert self._wait_mode('MANUAL', 'RUN'), 'リースで RUN に入らない'
        self._spin(2.0)
        snap = self.hist[-1]
        assert (snap.mode, snap.state) == ('MANUAL', 'RUN'), \
            f'握り続けているのに RUN を外れた ({snap.mode}/{snap.state})'
        assert not any(s.jog_active for s in self._manual_snapshots()), \
            'MANUAL で jog_active が立った（自動ブレーキ・設定拒否の判定が変わる）'

        # b: 離すと jog_lease_ms＋1 秒以内に PAUSE へ戻る。
        self.jog = False
        assert self._wait_mode('MANUAL', 'PAUSE',
                                timeout=JOG_LEASE_MS / 1000.0 + 1.0), \
            'リース満了から jog_lease_ms＋1 秒以内に PAUSE へ戻らない'

        # c: 握り直すと RUN に戻る。
        self.jog = True
        assert self._wait_mode('MANUAL', 'RUN'), '握り直しても RUN に戻らない'
        assert not self.hist[-1].jog_active, 'MANUAL で jog_active が立った'

    def test_pause_does_not_expire_and_run_entry_is_fresh(self):
        self._go_manual()
        # d: PAUSE のままリース満了の時間を過ぎても PAUSE のままでいる。
        self._spin(JOG_LEASE_MS / 1000.0 + 0.5)
        snap = self.hist[-1]
        assert (snap.mode, snap.state) == ('MANUAL', 'PAUSE'), \
            f'PAUSE で状態が揺れた ({snap.mode}/{snap.state})'
        # RUN に入った直後に古い時刻で満了せず、1 周期待っても RUN のまま。
        self.jog = True
        assert self._wait_mode('MANUAL', 'RUN'), 'リースで RUN に入らない'
        self._spin(0.3)
        assert self.hist[-1].state == 'RUN', 'RUN に入った直後に満了して PAUSE へ落ちた'


if __name__ == '__main__':
    unittest.main()
