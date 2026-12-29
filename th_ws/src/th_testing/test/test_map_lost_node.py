"""
test_map_lost_node.py — 推定が落ちたあとの教示再生と試験準備の保存
（SM-3.1.2-166・-167）。

本物の slam_control・localization_health・safety_monitor・state_manager・
route_recorder・replay_runner を起動する。推定の代役のプロセスは
test_estimator_crash_node、合成の地図・スキャン・経路は
test_replay_direction_node のものを使う。slam_toolbox のサービス・TF は試験が持つ。

  a. 経路をまだ開いていないときに、経路を開いている途中で落ちる → 開くのは失敗し、
     経路の地図を失った印が立つ → 開き直すと下りる
     再生中に落ちて 0.3 秒で起き直る → 非常停止 → 戻る → 再開も向きの変更も
     拒否され速度指令が出ない → 読み直しに失敗しても拒否のまま →
     経路を選び直すと走れる
  a2. 位置を探している間に経路の地図を失っていれば、そこから経路を選び直せる
     （失っていなければ拒否。SM-3.1.2-103）
  c. 本物の pin_registrar: 2 点指示の登録の途中で落ちる → ピンを立てずに MAPPING
     → 登録・登録し直しは拒否・pins.yaml は変わらない・改名はできる
  b. 会場地図を作っている最中に落ちる → 保存は画面からも効果からもサービスからも
     拒否され、保存してあるファイルが 1 バイトも変わらない → 続きから再開で
     保存できる → もう一度落ちても、破棄して作り直せば保存できる

rclpy・numpy・scipy が要る（ホストでは走らない）。
"""
import json
import math
import os
import shutil
import tempfile
import time
import unittest

import pytest
import rclpy

import launch
import launch_ros.actions
import launch_testing
import launch_testing.actions

from geometry_msgs.msg import Point, TransformStamped, Twist
from rclpy.qos import qos_profile_sensor_data
from sensor_msgs.msg import LaserScan
from slam_toolbox.srv import DeserializePoseGraph, SaveMap, SerializePoseGraph
from std_msgs.msg import Bool, String
from std_srvs.srv import SetBool, Trigger
from tf2_msgs.msg import TFMessage
from th_system_msgs.msg import (MapSessionStatus, PersonStatus, PersonTargets,
                                Pin, PinList, RouteList, RouteStatus,
                                StateEffect, StateEvent, SystemState)
from th_system_msgs.srv import (EditPin, OpenMapSession, RegisterPin,
                                TwoPointPress, UiTrigger)

import test_estimator_crash_node as crash
import test_replay_direction_node as world

_VENUE = tempfile.mkdtemp(prefix='map_lost_venue_')
# pin_registrar の置き場（試験 b が _VENUE の pins.yaml を自分で書くので分ける）
_PINS = tempfile.mkdtemp(prefix='map_lost_pins_')
_LATCHED = world._LATCHED

for _id in ('dir-a',):
    for _ext in ('.posegraph', '.data'):
        with open(os.path.join(world._ROUTES_DIR, _id + _ext), 'w') as _f:
            _f.write('x' * 100)


@pytest.mark.launch_test
def generate_test_description():
    gen = crash._generated_yaml
    nodes = [
        launch_ros.actions.Node(
            package='th_config_manager', executable='slam_control.py',
            name='slam_control', output='screen',
            parameters=[gen('slam_control'), {
                'startup_mapping': True,
                'map_dir': world._ROUTES_DIR,
                'venue_map_dir': _VENUE,
            }]),
        launch_ros.actions.Node(
            package='th_onsite', executable='pin_registrar.py',
            name='pin_registrar', output='screen',
            parameters=[gen('pin_registrar'), {'venue_dir': _PINS}]),
        launch_ros.actions.Node(
            package='th_state', executable='localization_health.py',
            name='localization_health', output='screen',
            parameters=[gen('localization_health'), {
                'localization_warmup_ms': 1000,
                'localization_expected_nodes': ['slam_control'],
                'localization_post_restart_grace_ms': crash.POST_GRACE_MS,
            }]),
        launch_ros.actions.Node(
            package='th_safety', executable='safety_monitor',
            name='safety_monitor', output='screen',
            parameters=[gen('safety_monitor'), {
                'startup_grace_sec': 1,
                'check_period_ms': 50,
                'enabled_targets': ['localization'],
            }]),
        launch_ros.actions.Node(
            package='th_state', executable='state_manager.py',
            name='state_manager', output='screen',
            parameters=[gen('state_manager'), {
                'link_wait_timeout_ms': 60_000,
                'screen_stale_ms': 600_000,
            }]),
        launch_ros.actions.Node(
            package='th_planning', executable='route_recorder.py',
            name='route_recorder', output='screen',
            parameters=[{'routes_dir': world._ROUTES_DIR,
                         'autosave_period_ms': 0}]),
        launch_ros.actions.Node(
            package='th_planning', executable='replay_runner.py',
            name='replay_runner', output='screen',
            parameters=[{'routes_dir': world._ROUTES_DIR,
                         'use_map_frame': True,
                         'map_session_id': world._SESSION,
                         'localize_wait_s': 3.0,
                         'replay_speed_default_ratio': 1.0,
                         'search_radius_m': 3.0, 'widen_radius_m': 5.0}]),
    ]
    return launch.LaunchDescription(
        nodes + [launch_testing.actions.ReadyToTest()]), {}


class TestMapLostNode(unittest.TestCase):

    # 合成のスキャンは教示再生の向きの試験と同じ作り
    _publish_scan = world.TestReplayDirectionNode._publish_scan

    @classmethod
    def setUpClass(cls):
        assert not crash._foreign_estimators(), \
            '別の推定が動いている（この試験は計画的な kill で止めてしまう）'
        rclpy.init()
        # 代役は 1 つを通しで使う（試験の間で作り直すと落ちに数えられる）
        cls.estimator = crash.Estimator()

    @classmethod
    def tearDownClass(cls):
        cls.estimator.stop()
        rclpy.shutdown()
        shutil.rmtree(_VENUE, ignore_errors=True)
        shutil.rmtree(_PINS, ignore_errors=True)

    def setUp(self):
        node = self.node = rclpy.create_node('test_map_lost')
        self.world = 'distinct'
        self.true = [world._START[0], world._START[1], 0.0]
        self.cmd = (0.0, 0.0)
        self.cmd_at = 0.0
        self.cmd_log = []
        self.states, self.sessions, self.results, self.events = [], [], [], []
        self.status = self.catalog = None
        self._last_step = time.time()
        self.crash_on_deserialize = False

        node.create_subscription(SystemState, '/system/state',
                                 self.states.append, _LATCHED)
        node.create_subscription(MapSessionStatus, '/map_session/status',
                                 self.sessions.append, _LATCHED)
        node.create_subscription(RouteStatus, '/route/status',
                                 lambda m: setattr(self, 'status', m), 10)
        node.create_subscription(RouteList, '/route/catalog',
                                 lambda m: setattr(self, 'catalog', m), _LATCHED)
        node.create_subscription(Twist, '/cmd_vel_behavior', self._on_cmd, 50)
        node.create_subscription(String, '/slam_control/last_result',
                                 lambda m: self.results.append(m.data), _LATCHED)
        node.create_subscription(StateEvent, '/system/event',
                                 lambda m: self.events.append(m.event), 10)
        self.pub_event = node.create_publisher(StateEvent, '/system/event', 10)
        self.pub_effect = node.create_publisher(StateEffect, '/system/effect', 10)
        self.pub_ui_estop = node.create_publisher(Bool, '/safety/estop_ui', 10)
        self.pub_hw = node.create_publisher(Bool, '/safety/estop_hw', 10)
        self.pub_pins = node.create_publisher(PinList, '/onsite/pins', _LATCHED)
        self.pub_scan = node.create_publisher(LaserScan, '/scan',
                                              qos_profile_sensor_data)
        self.pub_tf = node.create_publisher(TFMessage, '/tf', 100)

        node.create_service(SetBool, '/slam_toolbox/set_localization_mode',
                            lambda req, res: SetBool.Response(success=True))
        node.create_service(DeserializePoseGraph,
                            '/slam_toolbox/deserialize_map', self._deserialize)
        node.create_service(SerializePoseGraph,
                            '/slam_toolbox/serialize_map', self._serialize)
        node.create_service(SaveMap, '/slam_toolbox/save_map',
                            lambda req, res: res)
        node.create_timer(0.05, self._step)
        node.create_timer(0.1, lambda: self.pub_hw.publish(Bool(data=False)))
        node.create_timer(0.2, self._publish_scan)
        self.cli = node.create_client(UiTrigger, '/system/trigger')
        self.cli_open = node.create_client(OpenMapSession, '/map_session/open')
        self.cli_mapping = node.create_client(SetBool,
                                              '/slam_control/set_mapping')
        self.cli_discard = node.create_client(Trigger,
                                              '/slam_control/discard_map')
        assert self.cli.wait_for_service(timeout_sec=20.0)
        self._spin(1.0)

        def idle():
            if self._state() and self._state()[0] == 'PREP':
                self._trigger('ui.finish')   # 前の試験が試験準備の中で終わる
            if self._state() and self._state()[0] == 'INIT':
                ev = StateEvent()
                ev.event, ev.source_node = 'evt.link_ok', 'test'
                self.pub_event.publish(ev)
                self._spin(0.3)
            return self._state() == ('IDLE', 'NONE')

        self._until(idle, 30.0, 'IDLE')

    def tearDown(self):
        self.node.destroy_node()

    # ── 代役 ──────────────────────────────────────────────
    def _on_cmd(self, msg):
        self.cmd = (msg.linear.x, msg.angular.z)
        self.cmd_at = time.time()
        self.cmd_log.append((time.time(), msg.linear.x, msg.angular.z))

    def _deserialize(self, req, res):
        if self.crash_on_deserialize and req.filename:
            self.crash_on_deserialize = False
            self.estimator.crash()
            self.estimator.proc.wait()
        if req.filename and req.initial_pose is not None:
            self.true = [req.initial_pose.x, req.initial_pose.y,
                         req.initial_pose.theta]
        return res

    def _serialize(self, req, res):
        body = f'graph {time.time()}'.ljust(200)
        for ext in ('.posegraph', '.data'):
            with open(req.filename + ext, 'w') as f:
                f.write(body)
        return res

    def _step(self):
        now = time.time()
        dt = min(0.2, now - self._last_step)
        self._last_step = now
        v, w = self.cmd if now - self.cmd_at < 0.3 else (0.0, 0.0)
        self.true[0] += v * math.cos(self.true[2]) * dt
        self.true[1] += v * math.sin(self.true[2]) * dt
        self.true[2] += w * dt
        stamp = self.node.get_clock().now().to_msg()
        identity = TransformStamped()
        identity.header.stamp = stamp
        identity.header.frame_id, identity.child_frame_id = 'map', 'odom'
        identity.transform.rotation.w = 1.0
        pose = TransformStamped()
        pose.header.stamp = stamp
        pose.header.frame_id, pose.child_frame_id = 'odom', 'base_link'
        pose.transform.translation.x = float(self.true[0])
        pose.transform.translation.y = float(self.true[1])
        pose.transform.rotation.z = math.sin(self.true[2] / 2.0)
        pose.transform.rotation.w = math.cos(self.true[2] / 2.0)
        self.pub_tf.publish(TFMessage(transforms=[identity, pose]))

    # ── ヘルパー ──────────────────────────────────────────
    def _spin(self, duration):
        deadline = time.time() + duration
        while time.time() < deadline:
            rclpy.spin_once(self.node, timeout_sec=0.02)
            self.estimator.tick()

    def _state(self):
        return (self.states[-1].mode, self.states[-1].state) if self.states else None

    def _session(self):
        return self.sessions[-1] if self.sessions else None

    def _until(self, pred, timeout, what):
        deadline = time.time() + timeout
        while not pred():
            session = self._session()
            assert time.time() < deadline, (
                f'{what} にならない（state={self._state()} session={session} '
                f'status={self.status} true={self.true}）')
            self._spin(0.05)

    def _call(self, client, request, timeout=30.0):
        assert client.wait_for_service(timeout_sec=10.0), client.srv_name
        future = client.call_async(request)
        self._until(future.done, timeout, f'{client.srv_name} の応答')
        return future.result()

    def _trigger(self, trigger, arg=None):
        req = UiTrigger.Request()
        req.trigger = trigger
        req.arg_json = json.dumps(arg) if arg else ''
        req.requester = 'test'
        return self._call(self.cli, req, 5.0)

    def _ok(self, trigger, arg=None):
        res = self._trigger(trigger, arg)
        assert res.accepted, f'{trigger} が拒否された: {res.reject_reason_key}'

    def _refused(self, trigger, key, arg=None):
        res = self._trigger(trigger, arg)
        assert not res.accepted and res.reject_reason_key == key, \
            f'{trigger}: accepted={res.accepted} key={res.reject_reason_key}'

    def _assert_still(self, duration=1.5):
        start = time.time()
        self._spin(duration + 1.2)
        moving = [c for c in self.cmd_log
                  if c[0] > start + 1.2 and (abs(c[1]) > 1e-9 or abs(c[2]) > 1e-9)]
        assert not moving, f'動かないはずが速度指令が出た: {moving[:3]}'

    def _crash(self):
        old = self.estimator.proc
        self.estimator.crash()
        self._until(lambda: self.estimator.proc is not old, 10.0, '起き直り')

    def _recover(self, mode):
        self._until(lambda: self._state()[0] == 'ESTOP', 3.0, 'ESTOP')
        self._spin(crash.HOLD_S + 1.0)
        self.pub_ui_estop.publish(Bool(data=True))
        self._spin(0.5)
        self.pub_ui_estop.publish(Bool(data=False))
        self._spin(0.5)
        self._ok('ui.resume_yes')
        self._until(lambda: self._state()[0] == mode, 5.0, f'{mode} への復帰')

    def _select(self):
        self.true = [world._START[0], world._START[1], 0.0]
        self._spin(0.6)
        self.status = None
        self._ok('ui.route_select', {'id': 'dir-a'})

    def _ready(self):
        self._until(lambda: self._state() == ('REPLAY', 'READY')
                    and self.status is not None
                    and self.status.direction_decided, 60.0, 'READY')

    def _crash_while_opening_route(self):
        """何も開いていないときに、経路を開いている途中で落ちる。"""
        req = OpenMapSession.Request()
        req.slot, req.mode, req.session_id = 'ROUTE', 'reload', 'dir-a'
        assert self._session() is None or not self._session().route_map_lost
        old = self.estimator.proc
        self.crash_on_deserialize = True
        res = self._call(self.cli_open, req, 60.0)
        assert not res.success, '落ちたのに開けたことになった'
        self._until(lambda: self._session() is not None
                    and self._session().route_map_lost, 3.0, 'route_map_lost')
        self._until(lambda: self.estimator.proc is not old, 10.0, '起き直り')
        self._spin(3.0)
        if self._state()[0] == 'ESTOP':
            self._recover('IDLE')
        assert self._session().route_map_lost, '開き直す前に下りた'
        res = self._call(self.cli_open, req, 60.0)
        assert res.success, res.message
        self._until(lambda: not self._session().route_map_lost, 5.0,
                    '開き直しで下りる')

    # ── a. 教示再生 ───────────────────────────────────────
    def test_a_replay_refuses_to_resume_until_route_reselected(self):
        self._until(lambda: self.catalog is not None
                    and any(r.id == 'dir-a' for r in self.catalog.routes),
                    10.0, 'catalog')
        self._crash_while_opening_route()
        self._ok('ui.enter_mode', {'mode': 'REPLAY'})
        self._until(lambda: self._state() == ('REPLAY', 'ROUTE_SEL'), 5.0,
                    'ROUTE_SEL')
        self._select()
        self._ready()
        # 計画的な読み直しは「失った」にしない
        assert not self._session().route_map_lost
        self._ok('ui.run')
        self._until(lambda: self.true[0] > 2.5, 30.0, '走り出す')

        self._crash()
        self._until(lambda: self._session().route_map_lost, 3.0,
                    'route_map_lost')
        self._recover('REPLAY')
        assert self._state() == ('REPLAY', 'PAUSE'), self._state()
        self._refused('ui.run', 'replay_map_lost')
        self._refused('ui.replay_direction', 'replay_map_lost',
                      {'reverse': True})
        self._assert_still()

        # 読み直しに失敗したら拒否のまま
        data = os.path.join(world._ROUTES_DIR, 'dir-a.data')
        os.rename(data, data + '.away')
        try:
            self._select()
            self._spin(6.0)
            assert self._session().route_map_lost, '失敗した読み直しで下りた'
            assert self._state()[1] != 'RUN'
            self._assert_still(0.5)
        finally:
            os.rename(data + '.away', data)

        # 経路を選び直すと走れる
        if self._state()[1] not in ('PAUSE', 'READY'):
            self._ok('ui.finish')
            self._until(lambda: self._state() == ('IDLE', 'NONE'), 5.0, 'IDLE')
            self._ok('ui.enter_mode', {'mode': 'REPLAY'})
            self._until(lambda: self._state() == ('REPLAY', 'ROUTE_SEL'), 5.0,
                        'ROUTE_SEL')
            assert self._session().route_map_lost
        self._select()
        self._until(lambda: not self._session().route_map_lost, 30.0,
                    '読み直しで下りる')
        self._ready()
        x = self.true[0]
        self._ok('ui.run')
        self._until(lambda: self.true[0] > x + 0.5, 30.0, '走れる')
        self._ok('ui.stop')
        self._until(lambda: self._state() == ('REPLAY', 'PAUSE'), 5.0, 'PAUSE')
        self._ok('ui.finish')
        self._until(lambda: self._state() == ('IDLE', 'NONE'), 5.0, 'IDLE')

    # ── b. 試験準備 ───────────────────────────────────────
    def _venue_files(self):
        found = {}
        for name in sorted(os.listdir(_VENUE)):
            with open(os.path.join(_VENUE, name), 'rb') as f:
                found[name] = f.read()
        return found

    def _commit_effect(self):
        mark = len(self.results)
        effect = StateEffect()
        effect.dest, effect.name = 'map_session', 'commit_venue_map'
        self.pub_effect.publish(effect)
        return mark

    def _save_ok(self):
        before = self._venue_files()
        mark = len(self.events)
        self._ok('ui.save')
        self._until(lambda: 'evt.venue_map_saved' in self.events[mark:], 15.0,
                    '保存の成功')
        assert self._venue_files()['map.posegraph'] != before.get('map.posegraph')

    def _mapping(self):
        res = self._call(self.cli_mapping, SetBool.Request(data=True))
        assert res.success, res.message
        self._spin(1.0)

    def _enter_prep(self):
        self._ok('ui.enter_mode', {'mode': 'PREP'})
        self._until(lambda: self._state() == ('PREP', 'MAPPING'), 5.0, 'PREP')

    def test_b_prep_refuses_to_save_after_crash(self):
        self._enter_prep()
        self._mapping()
        self._save_ok()
        self._until(lambda: self._state() == ('PREP', 'SAVED'), 5.0, 'SAVED')
        with open(os.path.join(_VENUE, 'map.instance_id')) as f:
            saved_id = f.read().strip()
        with open(os.path.join(_VENUE, 'pins.yaml'), 'w') as f:
            f.write(f'map_instance_id: {saved_id}\n')
        home = Pin(id='home', name='home', kind='HOME')
        home.pose.orientation.w = 1.0
        self.pub_pins.publish(PinList(pins=[home], map_instance_id=saved_id))
        self._ok('ui.finish')
        self._until(lambda: self._state() == ('IDLE', 'NONE'), 5.0, 'IDLE')
        self._enter_prep()
        self._mapping()

        files = self._venue_files()
        # 落ちた直後（見張りの周期より前）の保存も、書く前に数えて断る
        self.estimator.crash()
        self.estimator.proc.wait()
        mark, events = self._commit_effect(), len(self.events)
        self._until(lambda: any('commit_venue_map' in r
                                for r in self.results[mark:]), 10.0, '保存の結果')
        assert any(r.startswith('NG') for r in self.results[mark:]), self.results
        assert self._venue_files() == files, '落ちた直後の保存で書き換わった'
        self._until(lambda: self._session().venue_map_lost, 5.0, 'venue_map_lost')

        self._refused('ui.save', 'venue_mapping_lost')
        self._refused('ui.return_home', 'venue_mapping_lost')
        mark = self._commit_effect()
        self._until(lambda: any('commit_venue_map' in r
                                for r in self.results[mark:]), 10.0, '保存の結果')
        req = OpenMapSession.Request()
        req.slot, req.mode, req.session_id = 'VENUE', 'save', 'venue'
        res = self._call(self.cli_open, req)
        assert not res.success, 'サービス経路で保存できた'
        self._spin(1.0)
        assert 'evt.venue_map_save_failed' not in self.events[events:], \
            '二重に知らせた'
        assert self._venue_files() == files, '保存してある物が書き換わった'

        # 続きから再開 → 保存できる
        req.mode = 'resume'
        res = self._call(self.cli_open, req, 60.0)
        assert res.success, res.message
        self._until(lambda: not self._session().venue_map_lost, 5.0, '印が下りる')
        self._save_ok()

        # もう一度落ちても、破棄して作り直せば保存できる
        self._spin(2.0)
        self._crash()
        self._until(lambda: self._session().venue_map_lost, 5.0, 'venue_map_lost')
        self._refused('ui.save', 'venue_mapping_lost')
        self._ok('ui.finish')
        self._until(lambda: self._state() == ('IDLE', 'NONE'), 5.0, 'IDLE')
        old = self.estimator.proc
        res = self._call(self.cli_discard, Trigger.Request())
        assert res.success, res.message
        self._until(lambda: self.estimator.proc is not old, 10.0, '起き直り')
        self._until(lambda: not self._session().venue_map_lost, 5.0, '印が下りる')
        self._spin(3.0)
        self._enter_prep()
        self._mapping()
        self._save_ok()

    # ── a2. 位置を探している間の選び直し ──────────────────
    def test_a2_reselect_while_localizing_after_map_lost(self):
        self._until(lambda: self.catalog is not None
                    and any(r.id == 'dir-a' for r in self.catalog.routes),
                    10.0, 'catalog')
        self._ok('ui.enter_mode', {'mode': 'REPLAY'})
        self._until(lambda: self._state() == ('REPLAY', 'ROUTE_SEL'), 5.0,
                    'ROUTE_SEL')
        self._select()
        # 失っていない LOCALIZE では選び直せない
        self._until(lambda: self._state() == ('REPLAY', 'LOCALIZE'), 5.0,
                    'LOCALIZE')
        res = self._trigger('ui.route_select', {'id': 'dir-a'})
        assert not res.accepted, '失っていないのに選び直せた'
        self._ready()

        self._crash()
        self._until(lambda: self._session().route_map_lost, 3.0,
                    'route_map_lost')
        self._recover('REPLAY')
        data = os.path.join(world._ROUTES_DIR, 'dir-a.data')
        os.rename(data, data + '.away')
        try:
            self._select()
            self._spin(8.0)
            assert self._state() == ('REPLAY', 'LOCALIZE'), self._state()
            assert self._session().route_map_lost
        finally:
            os.rename(data + '.away', data)

        self._select()   # LOCALIZE のまま選び直す
        self._until(lambda: not self._session().route_map_lost, 30.0,
                    '読み直しで下りる')
        self._ready()
        assert self.status.current.id == 'dir-a', self.status
        x = self.true[0]
        self._ok('ui.run')
        self._until(lambda: self.true[0] > x + 0.5, 30.0, '走れる')
        self._ok('ui.stop')
        self._until(lambda: self._state() == ('REPLAY', 'PAUSE'), 5.0, 'PAUSE')
        self._ok('ui.finish')
        self._until(lambda: self._state() == ('IDLE', 'NONE'), 5.0, 'IDLE')

    # ── c. 試験準備の登録 ─────────────────────────────────
    def _pins_file(self):
        with open(os.path.join(_PINS, 'pins.yaml'), 'rb') as f:
            return f.read()

    def _person(self, x):
        self.pub_targets.publish(PersonTargets(
            candidates=[Point(x=x, y=0.0, z=0.0)], selected_index=0,
            confidence=0.9, is_lost=False, lost_reason=''))
        status = PersonStatus()
        status.position.x, status.confidence = x, 0.9
        self.pub_person.publish(status)

    def test_c_prep_refuses_to_register_after_crash(self):
        node = self.node
        guides = []
        node.create_subscription(
            StateEffect, '/system/effect',
            lambda m: guides.append(json.loads(m.args_json or '{}'))
            if m.name == 'guide' else None, 10)
        self.pub_targets = node.create_publisher(PersonTargets,
                                                 '/person/targets', 1)
        self.pub_person = node.create_publisher(PersonStatus,
                                                '/person/status', 10)
        register = node.create_client(RegisterPin, '/onsite/register_pin')
        edit = node.create_client(EditPin, '/onsite/edit_pin')
        two = node.create_client(TwoPointPress, '/onsite/two_point')

        def reg(method, kind='PANEL'):
            return self._call(register, RegisterPin.Request(
                kind=kind, method=method, tap1_x=2.0, tap1_y=2.0,
                tap2_x=3.0, tap2_y=2.0))

        self._enter_prep()
        self._mapping()
        assert reg('ROBOT_POSE', 'HOME').success
        res = reg('ROBOT_POSE')
        assert res.success, res.message
        panel = res.pin.id

        node.create_timer(0.2, lambda: self._person(1.0))
        self._spin(1.0)
        self._ok('ui.register', {'kind': 'PANEL'})
        self._until(lambda: self._state() == ('PREP', 'REGISTER'), 5.0,
                    'REGISTER')
        self._spin(0.5)
        res = self._call(two, TwoPointPress.Request(purpose='PANEL', index=1))
        assert res.accepted, res.reject_reason_key
        before = self._pins_file()

        self._crash()
        self._until(lambda: self._session().venue_map_lost, 5.0,
                    'venue_map_lost')
        self._spin(2.0)
        if self._state()[0] == 'ESTOP':
            self._recover('PREP')
        self._until(lambda: self._state() == ('PREP', 'MAPPING'), 8.0,
                    'ピンを立てずに MAPPING')
        assert any(g.get('key') == 'register_rejected'
                   and g.get('detail') == 'venue_mapping_lost'
                   for g in guides), guides

        self._refused('ui.register', 'venue_mapping_lost', {'kind': 'PANEL'})
        for method in ('ROBOT_POSE', 'MAP_TAP', 'TWO_POINT'):
            assert not reg(method).success, method
        res = self._call(two, TwoPointPress.Request(purpose='PANEL', index=2))
        assert not res.accepted and \
            res.reject_reason_key == 'venue_mapping_lost'
        res = self._call(edit, EditPin.Request(
            id=panel, update_pose=True, x=4.0, y=4.0))
        assert not res.success, res.message
        self._spin(1.0)
        assert self._pins_file() == before, 'pins.yaml が変わった'

        res = self._call(edit, EditPin.Request(id=panel, new_name='renamed'))
        assert res.success, res.message
        assert b'renamed' in self._pins_file()

        self._ok('ui.finish')
        self._until(lambda: self._state() == ('IDLE', 'NONE'), 5.0, 'IDLE')
        old = self.estimator.proc
        res = self._call(self.cli_discard, Trigger.Request())
        assert res.success, res.message
        self._until(lambda: self.estimator.proc is not old, 10.0, '起き直り')
