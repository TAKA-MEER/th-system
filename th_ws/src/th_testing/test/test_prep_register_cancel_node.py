"""
test_prep_register_cancel_node.py — 試験準備の登録の途中の「やめる」（SM-3.1.2-147・T-PREP-21。D110）。

PREP/REGISTER で ui.cancel を送ると、ピンを立てずに PREP/MAPPING へ戻る。途中の 1 点目は捨てる
（続けて 2 点目を押しても受け付けない）。本物の state_manager と pin_registrar を起動し、
/system/trigger（画面と同じ入口）→ /system/effect → pin_registrar の経路を通す。
ピンの数は pin_registrar が出す /onsite/pins（transient_local）で数える。

  a: 1 点目を記録 →「やめる」→ MAPPING。2 点目は no_pending で拒否、ピンは増えない。
  b: 対照。「やめる」を押さずに 2 点目まで押すとピンが 1 本増える（この仕掛けで
     ピンが立つことを確かめ、a の「増えない」が空振りでないことを示す）。

変異: transitions.yaml の T-PREP-21 を消す → a が赤（ui.cancel が拒否される）／
T-PREP-21 の reject_register を外す → a が赤（2 点目が受け付けられる）。

d〜j: 壁の警告の判断待ち（2 点指示）が古いまま残らないこと。k〜m は①だけ押した段階の地図の世代。壁は x >= 3.0 の地図を流し、
①を (2.8, 0) に記録して警告を出す（他の試験の (1, 0) は壁から遠い）。
"""
import json
import os
import time
import unittest

import pytest
import rclpy
import yaml
from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
                       QoSReliabilityPolicy)

import launch
import launch_ros.actions
import launch_testing
import launch_testing.actions

from geometry_msgs.msg import Point, TransformStamped
from nav_msgs.msg import OccupancyGrid
from std_msgs.msg import Bool
from th_system_msgs.msg import (FaultStatus, MapSessionStatus, PersonStatus,
                                PersonTargets, PinList, PinWarning, StateEffect,
                                SystemState)
from th_system_msgs.srv import ResolvePin, TwoPointPress, UiTrigger
from tf2_ros import StaticTransformBroadcaster

_LATCHED = QoSProfile(
    depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
    durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
    history=QoSHistoryPolicy.KEEP_LAST)

_TH_TESTING_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
_WS_ROOT = os.path.abspath(os.path.join(_TH_TESTING_ROOT, '..', '..'))
_WORKTREE_ROOT = os.path.abspath(os.path.join(_WS_ROOT, '..'))


def _find_generated_dir() -> str:
    candidates = [
        os.environ.get('TH_GENERATED_DIR', ''),
        '/root/th_data/generated',
        os.path.join(_WS_ROOT, 'data', 'generated'),
    ]
    for path in candidates:
        if path and os.path.isdir(path):
            return path
    pytest.fail('生成パラメータ置き場が見つからない。')


_GENERATED = _find_generated_dir()
_VENUE_DIR = os.path.join(_WORKTREE_ROOT, '.briefs', 'tmp', 'reg_cancel_venue')


def _prepare_venue_dir() -> None:
    os.makedirs(_VENUE_DIR, exist_ok=True)
    with open(os.path.join(_VENUE_DIR, 'pins.yaml'), 'w', encoding='utf-8') as f:
        yaml.safe_dump({'pins': [], 'map_instance_id': ''}, f)


_prepare_venue_dir()


@pytest.mark.launch_test
def generate_test_description():
    state_manager = launch_ros.actions.Node(
        package='th_state', executable='state_manager.py', name='state_manager',
        parameters=[{'link_wait_timeout_ms': 600_000, 'screen_stale_ms': 600_000,
                     'ui_active_window_s': 5, 'jog_lease_ms': 1200}],
        output='screen')
    registrar = launch_ros.actions.Node(
        package='th_onsite', executable='pin_registrar.py', name='pin_registrar',
        parameters=[os.path.join(_GENERATED, 'pin_registrar.yaml'),
                    {'venue_dir': _VENUE_DIR}],
        output='screen')
    return launch.LaunchDescription([
        state_manager, registrar, launch_testing.actions.ReadyToTest(),
    ]), {}


class TestPrepRegisterCancel(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        rclpy.init()

    @classmethod
    def tearDownClass(cls):
        rclpy.shutdown()

    def setUp(self):
        self.node = rclpy.create_node('test_prep_register_cancel_client')
        self._states = []
        self._pins = None
        self._pin_msgs = []
        self._warning = None
        self._guides = []
        self.node.create_subscription(PinWarning, '/onsite/pin_warning',
                                      self._on_warning, _LATCHED)
        self.node.create_subscription(StateEffect, '/system/effect', self._on_effect, 10)
        self.pub_map = self.node.create_publisher(OccupancyGrid, '/map', _LATCHED)
        self.pub_session = self.node.create_publisher(
            MapSessionStatus, '/map_session/status', _LATCHED)
        self.cli_resolve = self.node.create_client(ResolvePin, '/onsite/resolve_pin')
        self.node.create_subscription(SystemState, '/system/state', self._states.append, _LATCHED)
        self.node.create_subscription(PinList, '/onsite/pins', self._on_pins, _LATCHED)
        self.pub_fault = self.node.create_publisher(FaultStatus, '/safety/fault', 5)
        self.pub_hw = self.node.create_publisher(Bool, '/safety/estop_hw', 10)
        self.pub_targets = self.node.create_publisher(PersonTargets, '/person/targets', 1)
        self.pub_person = self.node.create_publisher(PersonStatus, '/person/status', 10)
        # pin_registrar が対象を map 座標へ直すための map→base_link（原点・無回転）。
        self._tf = StaticTransformBroadcaster(self.node)
        t = TransformStamped()
        t.header.stamp = self.node.get_clock().now().to_msg()
        t.header.frame_id = 'map'
        t.child_frame_id = 'base_link'
        t.transform.rotation.w = 1.0
        self._tf.sendTransform(t)
        self.cli = self.node.create_client(UiTrigger, '/system/trigger')
        self.cli_two = self.node.create_client(TwoPointPress, '/onsite/two_point')
        assert self.cli.wait_for_service(timeout_sec=15.0), 'state_manager 未起動'
        assert self.cli_two.wait_for_service(timeout_sec=15.0), 'pin_registrar 未起動'
        self.pub_fault.publish(FaultStatus(active=False, fault_type='', severity=''))
        self.pub_hw.publish(Bool(data=False))
        self._person(1.0, 0.0)
        self._spin(0.5)
        self._trigger('ui.finish')
        assert self._wait('IDLE', 'NONE')
        res = self._trigger('ui.enter_mode', {'mode': 'PREP'})
        assert res.accepted, res.reject_reason_key
        assert self._wait('PREP', 'MAPPING')
        # /onsite/pins は起動時に 1 回出る（transient_local）。数え始めの値を取る。
        end = time.time() + 8.0
        while self._pins is None and time.time() < end:
            self._spin(0.1)
        assert self._pins is not None, '/onsite/pins が届かない'

    def tearDown(self):
        self._trigger('ui.finish')
        self.node.destroy_node()

    def _on_pins(self, msg):
        self._pins = len(msg.pins)
        self._pin_msgs = list(msg.pins)

    def _on_warning(self, msg):
        self._warning = msg.active

    def _on_effect(self, msg):
        if msg.name == 'guide':
            self._guides.append(json.loads(msg.args_json or '{}'))

    def _spin(self, d=0.2):
        end = time.time() + d
        while time.time() < end:
            rclpy.spin_once(self.node, timeout_sec=0.05)

    def _person(self, x, y):
        """登録の対象（state_manager は /person/targets、pin_registrar は /person/status を見る）。"""
        self.pub_targets.publish(PersonTargets(
            candidates=[Point(x=x, y=y, z=0.0)], selected_index=0, confidence=0.9,
            is_lost=False, lost_reason=''))
        st = PersonStatus()
        st.position.x = x
        st.position.y = y
        st.confidence = 0.9
        st.is_lost = False
        st.lost_reason = ''
        self.pub_person.publish(st)
        self._spin(0.4)

    def _call(self, cli, req):
        fut = cli.call_async(req)
        end = time.time() + 6.0
        while time.time() < end and not fut.done():
            self._spin(0.02)
        assert fut.done(), f'{cli.srv_name} の応答が来ない'
        return fut.result()

    def _trigger(self, trigger, arg=None):
        req = UiTrigger.Request()
        req.trigger = trigger
        req.arg_json = json.dumps(arg) if arg else ''
        req.requester = 'test'
        return self._call(self.cli, req)

    def _press(self, index):
        req = TwoPointPress.Request()
        req.purpose = 'HOME'
        req.index = index
        return self._call(self.cli_two, req)

    def _ms(self):
        self._spin(0.2)
        return (self._states[-1].mode, self._states[-1].state) if self._states else None

    def _wait(self, mode, state, timeout=8.0):
        end = time.time() + timeout
        while time.time() < end:
            if self._ms() == (mode, state):
                return True
        return False

    def _start_register(self):
        res = self._trigger('ui.register', {'kind': 'HOME'})
        assert res.accepted, res.reject_reason_key
        assert self._wait('PREP', 'REGISTER'), f'REGISTER へ入らない ({self._ms()})'
        self._spin(0.5)   # begin_two_point が pin_registrar に届くまで
        res = self._press(1)
        assert res.accepted, f'1 点目が記録されない: {res.reject_reason_key}'
        # D156: 返事の位置は記録した点（機体は原点・無回転なので対象の位置のまま）
        self._assert_point(res, 1.0, 0.0)
        return res

    def _assert_point(self, res, x, y):
        assert res.has_point, '記録した点が返っていない'
        assert abs(res.x - x) < 1e-6 and abs(res.y - y) < 1e-6, f'({res.x}, {res.y})'

    def _assert_no_point(self, res):
        assert not res.has_point and res.x == 0.0 and res.y == 0.0, \
            f'拒否なのに点がある ({res.has_point}, {res.x}, {res.y})'

    def test_a_cancel_returns_to_mapping_without_pin(self):
        before = self._pins
        self._start_register()

        res = self._trigger('ui.cancel')
        assert res.accepted, f'登録の途中の「やめる」が拒否された: {res.reject_reason_key}'
        assert self._wait('PREP', 'MAPPING'), f'MAPPING へ戻らない ({self._ms()})'

        # 途中の 1 点目は捨ててある: 続けて 2 点目を押しても受け付けない。
        self._spin(0.5)
        self._person(2.0, 0.0)
        res = self._press(2)
        assert not res.accepted, 'やめたのに 2 点目が受け付けられた（1 点目が残っている）'
        assert res.reject_reason_key == 'no_pending', res.reject_reason_key
        self._assert_no_point(res)

        self._spin(1.5)
        assert self._pins == before, f'やめたのにピンが増えた ({before} → {self._pins})'
        assert self._ms() == ('PREP', 'MAPPING')

    def test_b_control_without_cancel_places_pin(self):
        before = self._pins
        self._start_register()
        self._person(2.0, 0.0)
        res = self._press(2)
        assert res.accepted, f'2 点目が受け付けられない: {res.reject_reason_key}'
        # ②の返事も①の点（②の点 (2, 0) ではない）
        self._assert_point(res, 1.0, 0.0)
        assert self._wait('PREP', 'MAPPING'), f'登録で MAPPING へ戻らない ({self._ms()})'
        end = time.time() + 6.0
        while self._pins == before and time.time() < end:
            self._spin(0.1)
        assert self._pins == before + 1, f'対照でピンが立たない ({before} → {self._pins})'

    # ── 壁の警告の判断待ち（2 点指示）──
    def _publish_wall_map(self):
        msg = OccupancyGrid()
        msg.info.width, msg.info.height = 80, 80
        msg.info.resolution = 0.05
        msg.info.origin.position.y = -2.0
        msg.info.origin.orientation.w = 1.0
        msg.data = [100 if i >= 60 else 0 for j in range(80) for i in range(80)]
        self.pub_map.publish(msg)
        self._spin(0.5)

    def _session(self, instance_id):
        msg = MapSessionStatus()
        msg.slot, msg.mode, msg.instance_id = 'VENUE', 'MAPPING', instance_id
        self.pub_session.publish(msg)
        self._spin(0.8)

    def _resolve(self, action):
        req = ResolvePin.Request()
        req.action = action
        return self._call(self.cli_resolve, req)

    def _wait_warning(self, active, timeout=6.0):
        end = time.time() + timeout
        while self._warning is not active and time.time() < end:
            self._spin(0.1)
        return self._warning is active

    def _hold_warning(self):
        self._publish_wall_map()
        self._person(2.8, 0.0)
        res = self._trigger('ui.register', {'kind': 'HOME'})
        assert res.accepted, res.reject_reason_key
        assert self._wait('PREP', 'REGISTER'), self._ms()
        self._spin(0.5)
        assert self._press(1).accepted
        self._person(2.0, 0.0)
        res = self._press(2)
        assert res.reject_reason_key == 'pin_close_to_wall', res.reject_reason_key
        assert self._wait_warning(True), '壁の警告が出ない'
        self._spin(1.0)   # 状態の知らせ（周期配信）では消えない
        assert self._warning is True, 'REGISTER のままなのに取り下げた'

    def _home_xs(self):
        return sorted(round(p.pose.position.x, 2) for p in self._pin_msgs if p.kind == 'HOME')

    def _assert_no_pending(self):
        assert self._wait_warning(False), '判断待ちの警告が残っている'
        for action in ('place', 'retreat', 'cancel'):
            res = self._resolve(action)
            assert not res.success, f'取り下げたのに {action} が成功した: {res.message}'

    def _estop(self):
        res = self._trigger('ui.estop.press')
        assert res.accepted, res.reject_reason_key
        assert self._wait('ESTOP', 'NONE'), self._ms()
        self._spin(0.5)
        assert self._warning is True, '非常停止で取り下げた'
        res = self._resolve('place')
        assert not res.success, f'非常停止中の「このまま登録」が成功した: {res.message}'
        assert self._warning is True

    def test_d_estop_resume_yes_keeps_pending(self):
        self._hold_warning()
        self._estop()
        res = self._trigger('ui.resume_yes')
        assert res.accepted, res.reject_reason_key
        assert self._wait('PREP', 'REGISTER'), self._ms()
        self._spin(1.0)
        assert self._warning is True, '「はい」で戻ったのに取り下げた'
        res = self._resolve('place')
        assert res.success, res.message
        assert self._wait('PREP', 'MAPPING'), self._ms()
        self._spin(1.0)
        assert 2.8 in self._home_xs(), f'ピンが立たない: {self._home_xs()}'

    def test_e_estop_resume_no_drops_pending(self):
        self._hold_warning()
        self._estop()
        res = self._trigger('ui.resume_no')
        assert res.accepted, res.reject_reason_key
        assert self._wait('IDLE', 'NONE'), self._ms()
        self._assert_no_pending()

    def test_f_finish_drops_pending(self):
        self._hold_warning()
        res = self._trigger('ui.finish')
        assert res.accepted, res.reject_reason_key
        assert self._wait('IDLE', 'NONE'), self._ms()
        self._assert_no_pending()

    def _assert_venue_rejection(self):
        assert self._wait('PREP', 'MAPPING'), f'REGISTER から抜けない ({self._ms()})'
        self._spin(0.5)
        rejected = [g.get('detail') for g in self._guides
                    if g.get('key') == 'register_rejected']
        assert rejected == ['map_changed'], self._guides

    def test_g_map_generation_change_rejects_register(self):
        self._session('two-g1')
        self._hold_warning()
        before = self._home_xs()
        self._session('two-g1')   # 同じ世代の知らせでは残る
        assert self._warning is True
        self._session('two-g2')
        self._assert_venue_rejection()
        self._assert_no_pending()
        assert self._home_xs() == before

    def test_h_map_change_during_estop_rejects_after_resume(self):
        self._session('two-h1')
        self._hold_warning()
        self._estop()
        self._session('two-h2')
        self._assert_no_pending()
        assert self._ms() == ('ESTOP', 'NONE')
        res = self._trigger('ui.resume_yes')
        assert res.accepted, res.reject_reason_key
        self._assert_venue_rejection()
        # 断り終えたあとの新しい登録は、また断られない
        res = self._trigger('ui.register', {'kind': 'HOME'})
        assert res.accepted, res.reject_reason_key
        assert self._wait('PREP', 'REGISTER'), self._ms()
        self._spin(2.0)
        assert self._ms() == ('PREP', 'REGISTER'), self._ms()

    # ── ①だけ押した段階の地図の世代 ──
    def _first_point_only(self, instance_id):
        self._session(instance_id)
        self._publish_wall_map()
        self._start_register()
        self._spin(0.5)

    def _assert_still_registering(self):
        assert self._ms() == ('PREP', 'REGISTER'), f'打ち切った ({self._ms()})'
        assert not self._guides or all(g.get('key') != 'register_rejected'
                                       for g in self._guides), self._guides

    def test_k_map_change_after_first_point_rejects_register(self):
        before = self._home_xs()
        self._first_point_only('two-k1')
        self._session('two-k1')   # 同じ世代の知らせでは打ち切らない
        self._assert_still_registering()
        self._session('two-k2')
        self._assert_venue_rejection()
        self._person(2.0, 0.0)
        res = self._press(2)
        assert res.reject_reason_key == 'no_pending', res.reject_reason_key
        self._spin(1.0)
        assert self._home_xs() == before

    def test_l_map_change_after_first_point_during_estop(self):
        self._first_point_only('two-l1')
        res = self._trigger('ui.estop.press')
        assert res.accepted, res.reject_reason_key
        assert self._wait('ESTOP', 'NONE'), self._ms()
        self._spin(0.5)
        self._session('two-l2')
        assert self._ms() == ('ESTOP', 'NONE')
        res = self._trigger('ui.resume_yes')
        assert res.accepted, res.reject_reason_key
        self._assert_venue_rejection()

    def test_m_map_change_before_first_point_keeps_register(self):
        self._session('two-m1')
        self._publish_wall_map()
        self._person(1.0, 0.0)
        res = self._trigger('ui.register', {'kind': 'HOME'})
        assert res.accepted, res.reject_reason_key
        assert self._wait('PREP', 'REGISTER'), self._ms()
        self._spin(0.5)
        self._session('two-m2')
        self._assert_still_registering()
        assert self._press(1).accepted
        self._person(2.0, 0.0)
        res = self._press(2)
        assert res.accepted and res.reject_reason_key == '', res.reject_reason_key
        assert self._wait('PREP', 'MAPPING'), self._ms()

    def test_i_rejected_second_press_drops_pending(self):
        self._hold_warning()
        self._person(2.75, 0.0)
        res = self._press(2)
        assert res.reject_reason_key == 'two_point_too_close', res.reject_reason_key
        assert self._wait('PREP', 'MAPPING'), self._ms()
        self._assert_no_pending()

    def test_j_accepted_second_press_still_places_pin(self):
        self._hold_warning()
        # ①を壁から遠くへ取り直して②まで通すと、古い警告は消えてピンは立つ
        self._person(1.0, 0.0)
        assert self._press(1).accepted
        self._person(2.0, 0.0)
        res = self._press(2)
        assert res.accepted and res.reject_reason_key == '', res.reject_reason_key
        assert self._wait('PREP', 'MAPPING'), self._ms()
        self._assert_no_pending()
        self._spin(1.0)
        assert 1.0 in self._home_xs(), f'ピンが立たない: {self._home_xs()}'

    def test_c_too_close_has_no_point(self):
        self._start_register()
        self._person(1.05, 0.0)
        res = self._press(2)
        assert res.reject_reason_key == 'two_point_too_close', res.reject_reason_key
        self._assert_no_point(res)

