"""
test_estimator_crash_node.py — 推定が落ちてすぐ起き直った場合（Spec-safety §3.5.0 D）。

本物の slam_control・localization_health・safety_monitor・state_manager を起動し、
推定はコマンドラインの名前だけ同じ代役のプロセス（sleep の写し）にする。
map→odom は試験が出し続ける（起き直りが速く A・C には掛からない、いちばん
厳しい場合）。起こし直し（launch の respawn の代わり）と、計画的な読み直しで
slam_control が呼ぶ slam_toolbox のサービスも試験が持つ。

  a. 監視外で落ちても立たない。3 秒以内に走り出したら止まる。解除できる
  b. 計画的な破棄・読み直しでは立たない
  c. 読み直しの直後に落ちたら立つ（restarting の保留より優先）
  d. 0.3 秒で起き直っても立つ。解除して元のモードへ戻れる

注意: slam_control の計画的な kill は名前の一致するプロセスを全部落とすため、
本物の推定が動いている場所では試験を始めない（下の setUpClass）。
"""
import json
import os
import shutil
import signal
import subprocess
import tempfile
import time
import unittest

import pytest
import rclpy
import tf2_ros

import launch
import launch_ros.actions
import launch_testing
import launch_testing.actions

from geometry_msgs.msg import TransformStamped
from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
                       QoSReliabilityPolicy)
from slam_toolbox.srv import DeserializePoseGraph
from std_msgs.msg import Bool, UInt32
from std_srvs.srv import SetBool, Trigger
from th_system_msgs.msg import (FaultStatus, LocalizationHealth, RouteInfo,
                                RouteList, StateEvent, SystemState)
from th_system_msgs.srv import OpenMapSession, UiTrigger

SLAM_EXECUTABLE = 'map_and_localization_slam_toolbox_node'
HOLD_S = 3.0
POST_GRACE_MS = 1500

_WS_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..'))
_TMP = tempfile.mkdtemp(prefix='estimator_crash_')


def _generated_yaml(node: str) -> str:
    for d in (os.environ.get('TH_GENERATED_DIR', ''), '/root/th_data/generated',
              os.path.join(_WS_ROOT, 'data', 'generated')):
        path = os.path.join(d, f'{node}.yaml') if d else ''
        if path and os.path.exists(path):
            return path
    raise FileNotFoundError(f'生成 yaml {node}.yaml が見つからない')


@pytest.mark.launch_test
def generate_test_description():
    nodes = [
        launch_ros.actions.Node(
            package='th_config_manager', executable='slam_control.py',
            name='slam_control', output='screen',
            parameters=[_generated_yaml('slam_control'), {
                'startup_mapping': True,
                'map_dir': _TMP,
                'venue_map_dir': os.path.join(_TMP, 'venue'),
            }]),
        launch_ros.actions.Node(
            package='th_state', executable='localization_health.py',
            name='localization_health', output='screen',
            parameters=[_generated_yaml('localization_health'), {
                'localization_warmup_ms': 1000,
                'localization_expected_nodes': ['slam_control'],
                'localization_post_restart_grace_ms': POST_GRACE_MS,
            }]),
        launch_ros.actions.Node(
            package='th_safety', executable='safety_monitor',
            name='safety_monitor', output='screen',
            parameters=[_generated_yaml('safety_monitor'), {
                'startup_grace_sec': 1,
                'check_period_ms': 50,
                'enabled_targets': ['localization'],
            }]),
        launch_ros.actions.Node(
            package='th_state', executable='state_manager.py',
            name='state_manager', output='screen',
            parameters=[_generated_yaml('state_manager'), {
                'link_wait_timeout_ms': 60_000,
                'screen_stale_ms': 60_000,
            }]),
    ]
    return launch.LaunchDescription(
        nodes + [launch_testing.actions.ReadyToTest()]), {}


_LATCHED = QoSProfile(
    depth=1,
    reliability=QoSReliabilityPolicy.RELIABLE,
    durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
    history=QoSHistoryPolicy.KEEP_LAST)


class Estimator:
    """代役のプロセスと、launch の respawn の代わり。"""

    def __init__(self):
        self.exe = os.path.join(_TMP, SLAM_EXECUTABLE)
        shutil.copy(shutil.which('sleep'), self.exe)
        self.delay = 0.3
        self.proc = None
        self.dead_since = None
        self.start()

    def start(self):
        self.proc = subprocess.Popen([self.exe, '600'])
        self.dead_since = None

    def tick(self):
        if self.proc.poll() is None:
            return
        if self.dead_since is None:
            self.dead_since = time.time()
        elif time.time() - self.dead_since >= self.delay:
            self.start()

    def crash(self):
        self.proc.send_signal(signal.SIGKILL)

    def stop(self):
        self.proc.kill()
        self.proc.wait()


def _foreign_estimators():
    found = []
    for entry in os.listdir('/proc'):
        if not entry.isdigit():
            continue
        try:
            with open(f'/proc/{entry}/cmdline', 'rb') as f:
                if SLAM_EXECUTABLE.encode() in f.read():
                    found.append(int(entry))
        except OSError:
            pass
    return found


class TestEstimatorCrashNode(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        assert not _foreign_estimators(), \
            '別の推定が動いている（この試験は計画的な kill で止めてしまう）'
        rclpy.init()
        node = cls.node = rclpy.create_node('test_estimator_crash')
        cls.estimator = Estimator()
        cls.states, cls.faults, cls.health, cls.counts = [], [], [], []
        node.create_subscription(SystemState, '/system/state',
                                 cls.states.append, _LATCHED)
        node.create_subscription(FaultStatus, '/safety/fault',
                                 cls.faults.append, 10)
        node.create_subscription(LocalizationHealth,
                                 '/safety/localization_health',
                                 cls.health.append, 10)
        node.create_subscription(UInt32, '/slam_control/estimator_crashes',
                                 lambda m: cls.counts.append(m.data), _LATCHED)
        cls.pub_event = node.create_publisher(StateEvent, '/system/event', 10)
        cls.pub_ui_estop = node.create_publisher(Bool, '/safety/estop_ui', 10)
        cls.pub_hw = node.create_publisher(Bool, '/safety/estop_hw', 10)
        # REPLAY の入口は教示済みの経路が 1 本要る。
        cls.pub_routes = node.create_publisher(RouteList, '/route/catalog',
                                               _LATCHED)
        cls.pub_routes.publish(RouteList(routes=[RouteInfo(id='r1')]))
        node.create_service(
            SetBool, '/slam_toolbox/set_localization_mode',
            lambda req, res: SetBool.Response(success=True))
        node.create_service(
            DeserializePoseGraph, '/slam_toolbox/deserialize_map',
            lambda req, res: res)
        cls.cli_trigger = node.create_client(UiTrigger, '/system/trigger')
        cls.cli_open = node.create_client(OpenMapSession, '/map_session/open')
        cls.cli_discard = node.create_client(Trigger,
                                             '/slam_control/discard_map')
        tf = tf2_ros.TransformBroadcaster(node)

        def publish_tf():
            t = TransformStamped()
            t.header.stamp = node.get_clock().now().to_msg()
            t.header.frame_id = 'map'
            t.child_frame_id = 'odom'
            t.transform.rotation.w = 1.0
            tf.sendTransform(t)

        node.create_timer(0.1, publish_tf)
        node.create_timer(0.1, lambda: cls.pub_hw.publish(Bool(data=False)))
        for ext in ('.posegraph', '.data'):
            with open(os.path.join(_TMP, 'r1' + ext), 'w') as f:
                f.write('x')

    @classmethod
    def tearDownClass(cls):
        cls.estimator.stop()
        cls.node.destroy_node()
        rclpy.shutdown()
        shutil.rmtree(_TMP, ignore_errors=True)

    # ── ヘルパー ──────────────────────────────────────────────
    def _spin(self, duration: float):
        deadline = time.time() + duration
        while time.time() < deadline:
            rclpy.spin_once(self.node, timeout_sec=0.02)
            self.estimator.tick()

    def _wait(self, pred, timeout: float, what: str):
        deadline = time.time() + timeout
        while not pred():
            assert time.time() < deadline, f'{what} にならない（{self._snap()}）'
            self._spin(0.05)

    def _snap(self):
        state = self.states[-1] if self.states else None
        health = self.health[-1] if self.health else None
        return (f'mode={state and state.mode} state={state and state.state} '
                f'health={health and (health.ok, health.reason)} '
                f'count={self.counts[-1:]}')

    def _mode(self):
        return self.states[-1].mode if self.states else None

    def _count(self):
        return self.counts[-1] if self.counts else None

    def _lost_since(self, mark: int) -> bool:
        return any(f.active and f.fault_type == 'LOCALIZATION_LOST'
                   for f in self.faults[mark:])

    def _call(self, client, request, timeout: float = 30.0):
        assert client.wait_for_service(timeout_sec=10.0), client.srv_name
        future = client.call_async(request)
        self._wait(future.done, timeout, f'{client.srv_name} の応答')
        return future.result()

    def _trigger(self, trigger: str, arg: dict = None):
        req = UiTrigger.Request()
        req.trigger = trigger
        req.arg_json = json.dumps(arg) if arg else ''
        req.requester = 'test'
        return self._call(self.cli_trigger, req, 5.0)

    def _enter_replay(self):
        res = self._trigger('ui.enter_mode', {'mode': 'REPLAY'})
        assert res.accepted, f'REPLAY に入れない: {res.reject_reason_key}'
        self._wait(lambda: self._mode() == 'REPLAY', 5.0, 'REPLAY')

    def _recover_to_replay(self):
        """非常停止から出られること: 理由が消える → 解除 → 「戻る」。"""
        self._wait(lambda: self.faults and not self.faults[-1].active,
                   HOLD_S + 5.0, 'フォルトの解消')
        self.pub_ui_estop.publish(Bool(data=True))
        self._spin(0.5)
        self.pub_ui_estop.publish(Bool(data=False))
        self._spin(0.5)
        res = self._trigger('ui.resume_yes')
        assert res.accepted, f'「戻る」が拒否された: {res.reject_reason_key}'
        self._wait(lambda: self._mode() == 'REPLAY', 5.0, 'REPLAY への復帰')

    def _reload(self):
        req = OpenMapSession.Request()
        req.slot, req.mode, req.session_id = 'ROUTE', 'reload', 'r1'
        req.has_initial_pose = True
        res = self._call(self.cli_open, req, 60.0)
        assert res.success, res.message

    def _wait_healthy(self):
        """保留・猶予・D の保持がすべて明けて、監視中の ok に戻る。"""
        self._wait(lambda: self.health and self.health[-1].ok
                   and self.health[-1].reason == '', 15.0, 'health ok')

    # ── 本体（名前順に実行し、状態を引き継ぐ）────────────────────
    def test_a_unmonitored_crash_then_start_within_hold(self):
        msg = StateEvent()
        msg.event, msg.source_node = 'evt.link_ok', 'test'

        def idle():
            if self._mode() == 'INIT':
                self.pub_event.publish(msg)
                self._spin(0.3)
            return self._mode() == 'IDLE'

        self._wait(idle, 30.0, 'IDLE')
        self._wait(lambda: self.health and self.health[-1].reason == 'inactive'
                   and self.counts, 20.0, '監視外の健全性')
        self._spin(2.0)   # 起動猶予と、代役を覚えるまで
        assert self._count() == 0
        mark = len(self.faults)
        self.estimator.crash()
        self._wait(lambda: self._count() == 1, 3.0, '落ちた回数 1')
        self._spin(1.0)
        assert not self._lost_since(mark), '監視外なのに LOCALIZATION_LOST'
        self._enter_replay()
        self._wait(lambda: self._mode() == 'ESTOP', 1.5, '走り出してすぐの ESTOP')
        assert self._lost_since(mark)
        self._recover_to_replay()

    def test_b_planned_discard_and_reload_do_not_fault(self):
        # 破棄は停止中だけ。IDLE で破棄して、すぐ監視するモードへ入る。
        res = self._trigger('ui.finish')
        assert res.accepted, f'IDLE へ戻れない: {res.reject_reason_key}'
        self._wait(lambda: self._mode() == 'IDLE', 5.0, 'IDLE')
        before, mark = self._count(), len(self.faults)
        old = self.estimator.proc
        res = self._call(self.cli_discard, Trigger.Request())
        assert res.success, res.message
        self._wait(lambda: self.estimator.proc is not old, 10.0, '起き直り')
        self._enter_replay()
        self._spin(HOLD_S + 0.5)
        assert self._count() == before, '破棄を落ちと数えた'
        assert not self._lost_since(mark)

        health_mark = len(self.health)
        old = self.estimator.proc
        self._reload()
        assert self.estimator.proc is not old, '読み直しで代役が入れ替わっていない'
        self._spin(POST_GRACE_MS / 1000.0 + HOLD_S)
        assert any(h.reason == 'restarting' for h in self.health[health_mark:])
        assert self._count() == before, '読み直しを落ちと数えた'
        assert not self._lost_since(mark)

    def test_c_crash_right_after_planned_reload(self):
        self._wait_healthy()
        before, mark = self._count(), len(self.faults)
        self._reload()
        health_mark = len(self.health)
        self.estimator.crash()
        self._wait(lambda: self._mode() == 'ESTOP', 3.0, 'ESTOP')
        assert self._lost_since(mark)
        assert self._count() == before + 1
        assert any(not h.ok and h.reason == 'restarted'
                   for h in self.health[health_mark:])
        self._recover_to_replay()

    def test_d_fast_respawn_faults_and_releases(self):
        self._wait_healthy()
        before, mark = self._count(), len(self.faults)
        health_mark = len(self.health)
        old = self.estimator.proc
        started = time.time()
        self.estimator.crash()
        self._wait(lambda: self._mode() == 'ESTOP', 3.0, 'ESTOP')
        assert self.estimator.proc is not old, '代役が起き直っていない'
        assert self._lost_since(mark)
        self._recover_to_replay()
        assert time.time() - started >= HOLD_S - 0.5, '保持が短すぎる'
        assert self._count() == before + 1, '1 回の落ちは 1 だけ増える'
        reasons = {h.reason for h in self.health[health_mark:] if not h.ok}
        assert reasons == {'restarted'}, reasons
