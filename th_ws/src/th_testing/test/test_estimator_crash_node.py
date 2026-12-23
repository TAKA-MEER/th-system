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

slam_control 自身の扱い（サービスは試験が持つので、止めない限り見え続ける）:
  e. 会場地図を開いた状態から 0.3 秒で起き直っても、未読込になり、生存世代が
     変わり、モードの再適用が後継へ 1 回だけ届く
  f. 起き直りが遅くても、未読込と生存世代はすぐ変わり、後継が立つまで再適用しない
  g. サービスの途切れが見える普通の落ちでも、扱いは 1 回だけ
  h. 読み直しの最中の落ちは、読み直しを失敗にする（開いたことにしない）
  i. 破棄の起き直りが速くても、再適用が後継へ 1 回届く
  j. 経路地図を開いたまま落ちたあとの「保存」は、経路地図を書き換えない
  k. 破棄のあとも同じ。開き直せばまた保存できる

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
import yaml

import launch
import launch_ros.actions
import launch_testing
import launch_testing.actions

from geometry_msgs.msg import TransformStamped
from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
                       QoSReliabilityPolicy)
from slam_toolbox.srv import (DeserializePoseGraph, SaveMap,
                              SerializePoseGraph)
from std_msgs.msg import Bool, String, UInt32
from std_srvs.srv import SetBool, Trigger
from th_system_msgs.msg import (FaultStatus, LocalizationHealth,
                                MapSessionStatus, RouteInfo, RouteList,
                                StateEffect, StateEvent, SystemState)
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
    # 起動猶予が明けない health をもう 1 つ（猶予の間も restarted を出すことを見る）。
    with open(_generated_yaml('localization_health'), encoding='utf-8') as f:
        warmup_params = next(iter(yaml.safe_load(f).values()))['ros__parameters']
    nodes = [
        launch_ros.actions.Node(
            package='th_state', executable='localization_health.py',
            name='localization_health_warmup', output='screen',
            parameters=[dict(warmup_params, localization_warmup_ms=3_600_000)],
            remappings=[('/safety/localization_health',
                         '/test/warmup_health')]),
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
        cls.warmup_health = []
        node.create_subscription(LocalizationHealth, '/test/warmup_health',
                                 cls.warmup_health.append, 10)
        node.create_subscription(UInt32, '/slam_control/estimator_crashes',
                                 lambda m: cls.counts.append(m.data), _LATCHED)
        cls.pub_event = node.create_publisher(StateEvent, '/system/event', 10)
        cls.pub_ui_estop = node.create_publisher(Bool, '/safety/estop_ui', 10)
        cls.pub_hw = node.create_publisher(Bool, '/safety/estop_hw', 10)
        # REPLAY の入口は教示済みの経路が 1 本要る。
        cls.pub_routes = node.create_publisher(RouteList, '/route/catalog',
                                               _LATCHED)
        cls.pub_routes.publish(RouteList(routes=[RouteInfo(id='r1')]))
        # (enabled, 呼ばれた時点のプロセス, そのとき生きていたか)
        cls.mode_calls = []
        cls.crash_on_deserialize = False
        cls.statuses = []
        node.create_subscription(MapSessionStatus, '/map_session/status',
                                 cls.statuses.append, _LATCHED)

        def set_mode(req, res):
            proc = cls.estimator.proc
            cls.mode_calls.append((req.data, proc, proc.poll() is None))
            return SetBool.Response(success=True)

        def deserialize(req, res):
            if cls.crash_on_deserialize and req.filename:
                cls.crash_on_deserialize = False
                cls.estimator.crash()
                cls.estimator.proc.wait()
            return res

        def open_mode_service():
            cls.srv_mode = node.create_service(
                SetBool, '/slam_toolbox/set_localization_mode', set_mode)

        cls.open_mode_service = staticmethod(open_mode_service)
        open_mode_service()
        node.create_service(
            DeserializePoseGraph, '/slam_toolbox/deserialize_map', deserialize)
        cls.results = []
        node.create_subscription(String, '/slam_control/last_result',
                                 lambda m: cls.results.append(m.data), _LATCHED)
        cls.pub_effect = node.create_publisher(StateEffect, '/system/effect', 10)

        def serialize(req, res):
            for ext in ('.posegraph', '.data'):
                with open(req.filename + ext, 'w') as f:
                    f.write(f'graph of {cls.estimator.proc.pid} {time.time()}')
            return res

        node.create_service(
            SerializePoseGraph, '/slam_toolbox/serialize_map', serialize)
        node.create_service(SaveMap, '/slam_toolbox/save_map',
                            lambda req, res: res)
        os.makedirs(os.path.join(_TMP, 'venue'), exist_ok=True)
        for ext in ('.posegraph', '.data'):
            with open(os.path.join(_TMP, 'venue', 'map' + ext), 'w') as f:
                f.write('x')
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
        self._wait(lambda: any(h.reason == 'restarted'
                               for h in self.warmup_health), 1.0,
                   '起動猶予の間の restarted')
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

    # ── slam_control の「再起動の扱い」────────────────────────
    def _venue_reload(self):
        req = OpenMapSession.Request()
        req.slot, req.mode, req.session_id = 'VENUE', 'reload', 'venue'
        return self._call(self.cli_open, req, 60.0)

    def _status(self):
        return self.statuses[-1] if self.statuses else None

    def _open_venue(self):
        """IDLE で会場地図を開き、生存世代を返す。"""
        if self._mode() != 'IDLE':
            res = self._trigger('ui.finish')
            assert res.accepted, f'IDLE へ戻れない: {res.reject_reason_key}'
        self._wait(lambda: self._mode() == 'IDLE', 5.0, 'IDLE')
        self.estimator.delay = 0.3
        res = self._venue_reload()
        assert res.success, res.message
        self._wait(lambda: self._status().mode == 'LOCALIZING', 3.0, 'LOCALIZING')
        self._spin(1.0)   # 後継を覚える
        return self._status().instance_id

    def _ids_since(self, mark: int, first: str):
        """生存世代の移り変わり（連続する同じ値は 1 つにまとめる）。"""
        ids = [first]
        for m in self.statuses[mark:]:
            if m.instance_id != ids[-1]:
                ids.append(m.instance_id)
        return ids

    def _assert_one_reapply(self, call_mark: int):
        calls = self.mode_calls[call_mark:]
        assert len(calls) == 1, f'再適用が {len(calls)} 回'
        enabled, proc, alive = calls[0]
        assert enabled is True, '地図作成停止（localization）を入れ直していない'
        assert alive and proc is self.estimator.proc, '後継の前に再適用した'

    def test_e_fast_respawn_unloads_venue_map(self):
        first = self._open_venue()
        calls, mark = len(self.mode_calls), len(self.statuses)
        self.estimator.crash()
        self._wait(lambda: self._status().mode == 'UNLOADED'
                   and self._status().instance_id != first, 3.0, '未読込')
        self._wait(lambda: len(self.mode_calls) > calls, 10.0, '再適用')
        self._spin(2.0)
        self._assert_one_reapply(calls)
        assert len(self._ids_since(mark, first)) == 2, '扱いが 1 回でない'
        assert all(m.mode != 'LOCALIZING'
                   for m in self.statuses[-3:]), '開いたままに戻った'

    def test_f_slow_respawn_waits_for_successor(self):
        first = self._open_venue()
        calls, mark = len(self.mode_calls), len(self.statuses)
        self.estimator.delay = 4.0
        old = self.estimator.proc
        self.estimator.crash()
        self._wait(lambda: self._status().mode == 'UNLOADED'
                   and self._status().instance_id != first, 2.0,
                   '起き直り前の未読込')
        self._spin(1.5)
        assert self.estimator.proc is old, '前提: まだ起き直っていない'
        assert len(self.mode_calls) == calls, '後継の前に再適用した'
        self._wait(lambda: len(self.mode_calls) > calls, 15.0, '再適用')
        self._spin(2.0)
        self._assert_one_reapply(calls)
        assert len(self._ids_since(mark, first)) == 2

    def test_g_visible_service_drop_is_handled_once(self):
        first = self._open_venue()
        calls, mark = len(self.mode_calls), len(self.statuses)
        self.estimator.delay = 3.0
        old = self.estimator.proc
        self.node.destroy_service(self.srv_mode)
        self.estimator.crash()
        self._wait(lambda: self.estimator.proc is not old, 10.0, '起き直り')
        self._spin(1.0)
        assert len(self.mode_calls) == calls
        self.open_mode_service()
        self._wait(lambda: len(self.mode_calls) > calls, 10.0, '再適用')
        self._spin(2.0)
        self._assert_one_reapply(calls)
        ids = self._ids_since(mark, first)
        assert len(ids) == 2, f'扱いが 1 回でない: {ids}'

    def test_h_crash_during_venue_reload_is_not_loaded(self):
        self._open_venue()
        mark = len(self.statuses)
        type(self).crash_on_deserialize = True
        res = self._venue_reload()
        assert not res.success, '落ちたのに開けたことになった'
        self._spin(2.0)
        assert self._status().mode == 'UNLOADED', self._status().mode
        assert self.statuses[-1].instance_id != ''
        assert len(self.statuses) > mark

    def test_i_discard_with_fast_respawn_reapplies_once(self):
        first = self._open_venue()
        calls, mark, before = (len(self.mode_calls), len(self.statuses),
                               self._count())
        old = self.estimator.proc
        res = self._call(self.cli_discard, Trigger.Request())
        assert res.success, res.message
        self._wait(lambda: self.estimator.proc is not old, 10.0, '起き直り')
        self._wait(lambda: len(self.mode_calls) > calls, 10.0, '再適用')
        self._spin(2.0)
        self._assert_one_reapply(calls)
        assert self._status().instance_id != first
        assert self._status().mode == 'UNLOADED'
        assert len(self._ids_since(mark, first)) == 2
        assert self._count() == before, '破棄を落ちと数えた'

    # ── 落ちた・破棄したあとの「保存」────────────────────────
    def _route_files(self):
        found = {}
        for name in sorted(os.listdir(_TMP)):
            if name.startswith('r1'):
                with open(os.path.join(_TMP, name), 'rb') as f:
                    found[name] = f.read()
        return found

    def _commit_patch(self) -> str:
        mark = len(self.results)
        effect = StateEffect()
        effect.dest, effect.name = 'map_session', 'commit_map_patch'
        self.pub_effect.publish(effect)
        found = lambda: [r for r in self.results[mark:]
                         if 'commit_map_patch' in r]
        self._wait(found, 10.0, 'commit_map_patch の結果')
        return found()[0]

    def _open_route(self):
        if self._mode() != 'IDLE':
            res = self._trigger('ui.finish')
            assert res.accepted, f'IDLE へ戻れない: {res.reject_reason_key}'
        self._wait(lambda: self._mode() == 'IDLE', 5.0, 'IDLE')
        self.estimator.delay = 0.3
        self._reload()
        self._spin(1.0)

    def _assert_route_map_survives(self, lose_estimator):
        self._open_route()
        before, calls = self._route_files(), len(self.mode_calls)
        old = self.estimator.proc
        lose_estimator()
        self._wait(lambda: self.estimator.proc is not old, 10.0, '起き直り')
        self._wait(lambda: len(self.mode_calls) > calls, 10.0, '再適用')
        self._spin(1.0)
        result = self._commit_patch()
        assert result.startswith('NG') and '開いている地図が無い' in result, result
        assert self._route_files() == before, '経路地図が書き換わった'
        self._open_route()
        result = self._commit_patch()
        assert result.startswith('OK'), result
        assert self._route_files()['r1.posegraph'] != before['r1.posegraph']

    def test_j_patch_after_crash_keeps_route_map(self):
        self._assert_route_map_survives(self.estimator.crash)

    def test_k_patch_after_discard_keeps_route_map(self):
        def discard():
            res = self._call(self.cli_discard, Trigger.Request())
            assert res.success, res.message

        self._assert_route_map_survives(discard)
