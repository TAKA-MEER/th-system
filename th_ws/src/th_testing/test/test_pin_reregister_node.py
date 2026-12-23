"""
test_pin_reregister_node.py — ピンの再登録（SG-B16・1b-11②）の launch_testing 試験。

登録し直し（D152）は壁の上を拒否し、壁に近ければ新規の登録と同じ 3 択へ進む。

`/onsite/edit_pin` の `update_pose=true` で、同じ id・同じ名前のまま
位置と向きだけが変わること（Spec-onsite.md §2.3）。存在しない id は拒否。
再登録で新しい id を振る変異は赤くなる（id 不変を assert）。

本番ノード（`pin_registrar`）そのものを起動する。`/onsite/pins`
（transient_local）を読んで永続化・配信まで縛る（単なる応答の文字列検査にしない）。
"""

from __future__ import annotations

import math
import os
import threading
import time
import unittest

import launch
import launch_ros.actions
import launch_testing
import launch_testing.actions
import pytest
import rclpy
import yaml
from rclpy.executors import MultiThreadedExecutor
from rclpy.callback_groups import ReentrantCallbackGroup
from rclpy.qos import (DurabilityPolicy, HistoryPolicy, QoSProfile,
                        ReliabilityPolicy)

from geometry_msgs.msg import TransformStamped
from nav_msgs.msg import OccupancyGrid
from std_srvs.srv import Trigger
from th_system_msgs.msg import (MapSessionStatus, PersonStatus, PinList, PinWarning,
                                SystemState)
from th_system_msgs.srv import EditPin, RegisterPin, ResolvePin, TwoPointPress
from tf2_ros import StaticTransformBroadcaster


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
_VENUE_DIR = os.path.join(_WORKTREE_ROOT, '.briefs', 'tmp', 'rereg_venue')
_PIN_ID = 'panel_01'
_PIN_NAME = '盤1'
_OLD_POSE = (1.0, 2.0, 0.5)
_NEW_POSE = (4.0, 5.0, -1.0)


def _prepare_venue_dir() -> None:
    os.makedirs(_VENUE_DIR, exist_ok=True)
    pins = {
        'pins': [{
            'id': _PIN_ID,
            'name': _PIN_NAME,
            'kind': 'PANEL',
            'pose': {'x': _OLD_POSE[0], 'y': _OLD_POSE[1], 'yaw': _OLD_POSE[2]},
            'registered_at': 0,
        }],
        'map_instance_id': 'map-seed',
    }
    with open(os.path.join(_VENUE_DIR, 'pins.yaml'), 'w', encoding='utf-8') as f:
        yaml.safe_dump(pins, f, allow_unicode=True, default_flow_style=False)


_prepare_venue_dir()


def _tl_qos() -> QoSProfile:
    return QoSProfile(depth=1, reliability=ReliabilityPolicy.RELIABLE,
                      durability=DurabilityPolicy.TRANSIENT_LOCAL,
                      history=HistoryPolicy.KEEP_LAST)


@pytest.mark.launch_test
def generate_test_description():
    registrar = launch_ros.actions.Node(
        package='th_onsite',
        executable='pin_registrar.py',
        name='pin_registrar',
        parameters=[os.path.join(_GENERATED, 'pin_registrar.yaml'),
                    {'venue_dir': _VENUE_DIR}],
        output='screen',
    )
    return launch.LaunchDescription([
        registrar,
        launch_testing.actions.ReadyToTest(),
    ]), {'pin_registrar': registrar}


def _yaw_from_msg(pose) -> float:
    q = pose.orientation
    return math.atan2(2.0 * (q.w * q.z + q.x * q.y),
                      1.0 - 2.0 * (q.y * q.y + q.z * q.z))


class TestPinReregister(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        rclpy.init()

    @classmethod
    def tearDownClass(cls):
        rclpy.shutdown()

    def setUp(self):
        _prepare_venue_dir()  # 前試験の変更を消して seeded 状態に戻す
        self.node = rclpy.create_node('rereg_client')
        self._lock = threading.Lock()
        self.pins = []
        cbg = ReentrantCallbackGroup()
        self.node.create_subscription(
            PinList, '/onsite/pins', self._on_pins, _tl_qos(),
            callback_group=cbg)
        self._warnings = []
        self.node.create_subscription(
            PinWarning, '/onsite/pin_warning', self._on_warning, _tl_qos(),
            callback_group=cbg)
        self._executor = MultiThreadedExecutor(num_threads=2)
        self._executor.add_node(self.node)
        self._spin_thread = threading.Thread(target=self._executor.spin,
                                             daemon=True)
        self._spin_thread.start()
        time.sleep(2.0)

    def tearDown(self):
        try:
            self._executor.shutdown()
        except Exception:
            pass
        self._spin_thread.join(timeout=5.0)
        self.node.destroy_node()

    def _on_pins(self, msg: PinList):
        with self._lock:
            self.pins = list(msg.pins)
            self.pins_generation = msg.map_instance_id

    def _on_warning(self, msg: PinWarning):
        with self._lock:
            self._warnings.append(msg)

    def _call_edit(self, **kwargs):
        cli = self.node.create_client(EditPin, '/onsite/edit_pin')
        try:
            if not cli.wait_for_service(timeout_sec=10.0):
                self.fail('/onsite/edit_pin が 10s 待っても現れない')
            req = EditPin.Request()
            req.id = kwargs.get('id', '')
            req.new_name = kwargs.get('new_name', '')
            req.is_delete = kwargs.get('is_delete', False)
            req.update_pose = kwargs.get('update_pose', False)
            req.x = float(kwargs.get('x', 0.0))
            req.y = float(kwargs.get('y', 0.0))
            req.yaw = float(kwargs.get('yaw', 0.0))
            fut = cli.call_async(req)
            deadline = time.monotonic() + 8.0
            while not fut.done() and time.monotonic() < deadline:
                time.sleep(0.05)
            if not fut.done():
                self.fail('/onsite/edit_pin の応答が 8s 来ない')
            return fut.result()
        finally:
            self.node.destroy_client(cli)

    def _wait_pin_pose(self, x, y, yaw, timeout=8.0, kind=None):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            with self._lock:
                pins = list(self.pins)
            for p in pins:
                if (p.kind == kind) if kind else (p.id == _PIN_ID):
                    if (abs(p.pose.position.x - x) < 1e-6
                            and abs(p.pose.position.y - y) < 1e-6
                            and abs(_yaw_from_msg(p.pose) - yaw) < 1e-3):  # 保存時に 3 桁へ丸める
                        return p
            time.sleep(0.05)
        return None

    # ── #74: 離して登録が効かない向き ──────────────────────
    def _publish_fake_map(self):
        """x>=0.9m に壁（占有セル）のある 2m×2m の偽 /map を出す。"""
        pub = self.node.create_publisher(OccupancyGrid, '/map', _tl_qos())
        w = h = 40
        msg = OccupancyGrid()
        msg.info.width = w
        msg.info.height = h
        msg.info.resolution = 0.05
        msg.info.origin.position.x = 0.0
        msg.info.origin.position.y = 0.0
        msg.info.origin.orientation.w = 1.0
        data = [0] * (w * h)
        for j in range(h):
            for i in range(18, w):
                data[j * w + i] = 100
        msg.data = data
        pub.publish(msg)
        time.sleep(0.8)
        self.node.destroy_publisher(pub)

    def _publish_fake_map_thin_wall(self):
        """前方壁 x>=0.9 に加え後ろ（i=8, x 0.40-0.45）に 1 マス幅の壁列。"""
        pub = self.node.create_publisher(OccupancyGrid, '/map', _tl_qos())
        w = h = 40
        msg = OccupancyGrid()
        msg.info.width = w; msg.info.height = h; msg.info.resolution = 0.05
        msg.info.origin.position.x = 0.0; msg.info.origin.position.y = 0.0
        msg.info.origin.orientation.w = 1.0
        data = [0] * (w * h)
        for j in range(h):
            for i in range(18, w):
                data[j * w + i] = 100
            data[j * w + 8] = 100
        msg.data = data
        pub.publish(msg)
        time.sleep(0.8)
        self.node.destroy_publisher(pub)

    def _call_service(self, srv_type, name, req):
        cli = self.node.create_client(srv_type, name)
        try:
            if not cli.wait_for_service(timeout_sec=10.0):
                self.fail(f'{name} が 10s 待っても現れない')
            fut = cli.call_async(req)
            deadline = time.monotonic() + 8.0
            while not fut.done() and time.monotonic() < deadline:
                time.sleep(0.05)
            if not fut.done():
                self.fail(f'{name} の応答が 8s 来ない')
            return fut.result()
        finally:
            self.node.destroy_client(cli)

    def _wait_active_warning(self, timeout=8.0):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            with self._lock:
                actives = [w for w in self._warnings if w.active]
            if actives:
                return actives[-1]
            time.sleep(0.05)
        return None

    def _pin_count(self):
        with self._lock:
            return len(self.pins)

    def _register_map_tap(self, tap1, tap2, kind='HOME'):
        req = RegisterPin.Request()
        req.kind = kind
        req.name = 'test_home'
        req.method = 'MAP_TAP'
        req.tap1_x, req.tap1_y = tap1
        req.tap2_x, req.tap2_y = tap2
        with self._lock:
            self._warnings.clear()  # 前試験の警告を拾わない
        return self._call_service(RegisterPin, '/onsite/register_pin', req)

    def _resolve(self, action):
        req = ResolvePin.Request()
        req.action = action
        return self._call_service(ResolvePin, '/onsite/resolve_pin', req)

    # ── D152: 登録し直しでも、壁の上は拒否し、壁に近ければ 3 択 ──
    # 偽の地図は x>=0.9 が壁（いちばん手前のセル中心 x=0.925）。盤の基準 0.81 m、
    # 待機場所の基準 0.45 m なので、x=0.325（壁から 0.6 m）は盤だけが警告になる。
    _ON_WALL = '壁の上には登録できません。壁の無い所へ動かしてください'
    _NO_PENDING = '処理待ちのピン警告がありません'
    _NEAR = (0.325, 0.5)

    def _new_panel(self, x=-3.0):
        """壁から遠い所に地点のピンを 1 本立て、そのピンを返す。"""
        self._publish_fake_map()
        res = self._register_map_tap((x, 0.5), (x, 1.5), kind='PANEL')
        self.assertTrue(res.success, res.message)
        self.assertIsNotNone(self._wait_until(lambda: self._pin(res.pin.id)))
        return self._pin(res.pin.id)

    def _wait_until(self, fn, timeout=8.0):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            got = fn()
            if got:
                return got
            time.sleep(0.05)
        return None

    def _pin(self, pin_id):
        with self._lock:
            return next((p for p in self.pins if p.id == pin_id), None)

    def _ids(self):
        with self._lock:
            return [p.id for p in self.pins]

    def _snapshot(self, pin_id):
        p = self._pin(pin_id)
        return (p.name, p.pose.position.x, p.pose.position.y,
                _yaw_from_msg(p.pose))

    def _saved(self, pin_id):
        with open(os.path.join(_VENUE_DIR, 'pins.yaml'), encoding='utf-8') as f:
            pins = yaml.safe_load(f)['pins']
        p = next(p for p in pins if p['id'] == pin_id)
        return (p['name'], p['pose']['x'], p['pose']['y'], p['pose']['yaw'])

    def _warning_active(self):
        with self._lock:
            return bool(self._warnings) and self._warnings[-1].active

    def _rereg(self, pin_id, xy, yaw=0.0, new_name=''):
        with self._lock:
            self._warnings.clear()
        return self._call_edit(id=pin_id, update_pose=True, x=xy[0], y=xy[1],
                               yaw=yaw, new_name=new_name)

    def _hold(self, pin_id, yaw=0.0, new_name=''):
        """壁に近い登録し直しを出し、判断待ちになったことを確かめる。"""
        res = self._rereg(pin_id, self._NEAR, yaw, new_name)
        self.assertFalse(res.success, f'壁の近くが警告なしに通った: {res.message}')
        warn = self._wait_active_warning()
        self.assertIsNotNone(warn, '/onsite/pin_warning が出ない')
        return res, warn

    def _assert_not_dropped(self, what):
        """途中の地図タップが受け取った警告を消すので、取り下げの知らせが無いことで見る。"""
        with self._lock:
            self.assertTrue(all(w.active for w in self._warnings), f'{what} で取り下げた')

    def _assert_dropped(self):
        self.assertTrue(self._wait_until(lambda: not self._warning_active()),
                        '判断待ちが取り下げられない')
        res = self._resolve('place')
        self.assertFalse(res.success, '取り下げたはずの判断待ちが通った')
        self.assertEqual(res.message, self._NO_PENDING)

    def _assert_pose(self, pin_id, x, y, yaw, name):
        def ok():
            got = self._snapshot(pin_id)
            return (got[0] == name and abs(got[1] - x) < 1e-6
                    and abs(got[2] - y) < 1e-6 and abs(got[3] - yaw) < 1e-3)
        self.assertTrue(self._wait_until(ok),
                        f'{pin_id}: {self._snapshot(pin_id)} が {(name, x, y, yaw)} でない')
        saved = self._saved(pin_id)
        self.assertEqual(saved[0], name)
        self.assertAlmostEqual(saved[1], x, places=6)
        self.assertAlmostEqual(saved[2], y, places=6)
        self.assertAlmostEqual(saved[3], yaw, places=3)

    def test_a_rereg_without_map_is_accepted(self):
        """地図が無い間は新規の登録と同じ扱い（壁を測れないので止めない）。
        /map を出す試験より先に走る必要がある（名前順で最初）。"""
        res = self._rereg(_PIN_ID, (1.2, 0.5))
        self.assertTrue(res.success, res.message)
        self.assertFalse(self._warning_active())

    def test_b_rereg_on_wall_rejected(self):
        pin = self._new_panel()
        before, ids = self._snapshot(pin.id), self._ids()
        res = self._rereg(pin.id, (1.2, 0.5), new_name='壁の中')
        self.assertFalse(res.success)
        self.assertEqual(res.message, self._ON_WALL)
        time.sleep(0.5)
        self.assertEqual(self._snapshot(pin.id), before, '拒否したのにピンが変わった')
        self.assertEqual(self._ids(), ids)
        self.assertFalse(self._warning_active(), '壁の上は 3 択にしない')
        # 新規の地図タップ登録も同じ文
        res = self._register_map_tap((1.2, 0.5), (1.2, 1.5), kind='PANEL')
        self.assertEqual(res.message, self._ON_WALL)

    def test_b_rereg_near_wall_place_keeps_id_name_order(self):
        pin = self._new_panel()
        self._new_panel(x=-4.0)  # 並びの後ろにもう 1 本
        before, ids = self._snapshot(pin.id), self._ids()
        res, warn = self._hold(pin.id, new_name='新しい名前')
        self.assertEqual(res.message, '壁から 0.60m しかありません。'
                         'このまま登録 / 離して登録 / やめる を選んでください')
        self.assertEqual(warn.kind, 'PANEL')
        self.assertAlmostEqual(warn.min_m, 0.81, places=5)
        self.assertAlmostEqual(warn.nearest_m, 0.6, places=2)
        time.sleep(0.5)
        self.assertEqual(self._snapshot(pin.id), before, '決める前にピンが変わった')
        res = self._resolve('place')
        self.assertTrue(res.success, res.message)
        self._assert_pose(pin.id, 0.325, 0.5, 0.0, '新しい名前')
        self.assertEqual(self._ids(), ids, 'ピンの数か並びが変わった')
        self.assertTrue(self._wait_until(lambda: not self._warning_active()))

    def test_b_rereg_near_wall_retreat(self):
        pin = self._new_panel()
        ids = self._ids()
        _res, warn = self._hold(pin.id)
        self.assertTrue(warn.retreat_ok)
        res = self._resolve('retreat')
        self.assertTrue(res.success, res.message)
        self._assert_pose(pin.id, warn.retreat_x, 0.5, 0.0, pin.name)
        self.assertGreaterEqual(0.925 - warn.retreat_x, 0.81 - 1e-6)
        self.assertEqual(self._ids(), ids)

    def test_b_rereg_near_wall_cancel(self):
        pin = self._new_panel()
        before, ids = self._snapshot(pin.id), self._ids()
        self._hold(pin.id, new_name='やめる名前')
        res = self._resolve('cancel')
        self.assertTrue(res.success, res.message)
        self._assert_dropped()
        self.assertEqual(self._snapshot(pin.id), before)
        self.assertEqual(self._ids(), ids)

    def test_b_rereg_retreat_parallel_refused(self):
        pin = self._new_panel()
        before = self._snapshot(pin.id)
        _res, warn = self._hold(pin.id, yaw=math.pi / 2)
        self.assertFalse(warn.retreat_ok)
        res = self._resolve('retreat')
        self.assertFalse(res.success)
        self.assertEqual(res.message,
                         '下がっても壁から離れません。向きか位置を変えて登録し直してください')
        self.assertEqual(self._snapshot(pin.id), before)
        self.assertTrue(self._resolve('cancel').success)

    def test_b_rereg_retreat_still_near_warns_again_for_same_pin(self):
        pin = self._new_panel()
        ids = self._ids()
        before = self._snapshot(pin.id)
        # 後ろにも壁（x 0.00-0.05）。下がると少し離れるが 0.81 には届かない。
        self._publish_two_wall_map()
        res = self._rereg(pin.id, (0.625, 0.5), new_name='挟まれ')
        self.assertFalse(res.success)
        first = self._wait_active_warning()
        self.assertIsNotNone(first)
        self.assertTrue(first.retreat_ok)
        with self._lock:
            self._warnings.clear()
        res = self._resolve('retreat')
        self.assertFalse(res.success)
        self.assertIn('退避しても壁から', res.message)
        self.assertIsNotNone(self._wait_active_warning())
        self.assertEqual(self._snapshot(pin.id), before)
        res = self._resolve('place')
        self.assertTrue(res.success, res.message)
        self._assert_pose(pin.id, first.retreat_x, 0.5, 0.0, '挟まれ')
        self.assertEqual(self._ids(), ids)

    def test_b_rereg_home_uses_home_threshold(self):
        self._publish_fake_map()
        res = self._register_map_tap((-3.0, 0.5), (-3.0, 1.5), kind='HOME')
        self.assertTrue(res.success, res.message)
        self.assertIsNotNone(self._wait_until(lambda: self._pin(res.pin.id)))
        home, name = res.pin.id, self._pin(res.pin.id).name
        res = self._rereg(home, self._NEAR)
        self.assertTrue(res.success, f'待機場所 0.6 m が拒否された: {res.message}')
        self._assert_pose(home, 0.325, 0.5, 0.0, name)

    def test_b_rename_and_reorder_do_not_judge_walls(self):
        pin = self._new_panel()
        self._new_panel(x=-4.0)
        self._hold(pin.id)
        self.assertTrue(self._resolve('place').success)  # 壁の近くに置く
        for res in (self._call_edit(id=pin.id, new_name='近いまま'),
                    self._call_service(EditPin, '/onsite/edit_pin',
                                       EditPin.Request(id=pin.id, move=1)),
                    self._call_edit(id=pin.id, is_delete=True)):
            self.assertTrue(res.success, res.message)
        self.assertFalse(self._warning_active())

    def test_b_pending_dropped_when_pin_deleted(self):
        pin = self._new_panel()
        ids = self._ids()
        self._hold(pin.id)
        self.assertTrue(self._call_edit(id=pin.id, is_delete=True).success)
        self._assert_dropped()
        self.assertEqual(self._ids(), [i for i in ids if i != pin.id])

    def test_b_pending_survives_deleting_other_pin_and_rename_wins(self):
        pin = self._new_panel()
        other = self._new_panel(x=-4.0)
        self._hold(pin.id, new_name='古い名前')
        self.assertTrue(self._call_edit(id=other.id, is_delete=True).success)
        self.assertTrue(self._call_edit(id=pin.id, new_name='後の名前').success)
        res = self._resolve('place')
        self.assertTrue(res.success, res.message)
        self._assert_pose(pin.id, 0.325, 0.5, 0.0, '後の名前')

    def test_b_pending_dropped_by_new_registration(self):
        pin = self._new_panel()
        before = self._snapshot(pin.id)
        self._hold(pin.id)
        ids = self._ids()
        res = self._register_map_tap((-5.0, 0.5), (-5.0, 1.5), kind='PANEL')
        self.assertTrue(res.success, res.message)
        self._assert_dropped()
        self.assertEqual(self._snapshot(pin.id), before)
        self.assertEqual(self._ids(), ids + [res.pin.id])

    def test_b_pending_dropped_by_other_reregistration(self):
        pin = self._new_panel()
        other = self._new_panel(x=-4.0)
        before = self._snapshot(pin.id)
        self._hold(pin.id)
        self.assertTrue(self._call_edit(id=other.id, update_pose=True,
                                        x=-4.5, y=0.5).success)
        self._assert_dropped()
        self.assertEqual(self._snapshot(pin.id), before)

    def _publish_mode(self, mode, state):
        if not hasattr(self, '_state_pub'):
            self._state_pub = self.node.create_publisher(
                SystemState, '/system/state', _tl_qos())
            self.assertTrue(self._wait_until(
                lambda: self._state_pub.get_subscription_count() > 0))
        msg = SystemState()
        msg.mode, msg.state = mode, state
        for _ in range(3):
            self._state_pub.publish(msg)
            time.sleep(0.1)
        time.sleep(0.3)

    def test_b_pending_dropped_when_mode_changes(self):
        pin = self._new_panel()
        before = self._snapshot(pin.id)
        self._publish_mode('PREP', 'MAPPING')
        self._hold(pin.id)
        self._publish_mode('PREP', 'SAVING')  # 同じモードの中の状態変化では残る
        self.assertTrue(self._warning_active())
        self._publish_mode('IDLE', 'RUN')
        self._assert_dropped()
        self.assertEqual(self._snapshot(pin.id), before)

    def test_b_pending_dropped_when_map_is_replaced(self):
        pin = self._new_panel()
        before = self._snapshot(pin.id)
        self._set_current_map('rereg-A')
        time.sleep(0.3)
        self._hold(pin.id)
        self._set_current_map('rereg-A')
        time.sleep(0.3)
        self.assertTrue(self._warning_active(), '同じ地図の知らせで取り下げた')
        self._set_current_map('rereg-B')
        self._assert_dropped()
        self.assertEqual(self._snapshot(pin.id), before)

    # ── 新しい登録（いまの姿勢・地図タップ）の判断待ちも取り下げる ──
    def _send_robot_tf(self, x, y):
        tf = TransformStamped()
        tf.header.frame_id, tf.child_frame_id = 'map', 'base_link'
        tf.transform.translation.x, tf.transform.translation.y = x, y
        tf.transform.rotation.w = 1.0
        StaticTransformBroadcaster(self.node).sendTransform(tf)
        time.sleep(0.8)

    def _hold_new(self, method):
        """新しい地点のピンを壁の近くに登録しようとして、判断待ちにする。"""
        with self._lock:
            self._warnings.clear()
        if method == 'MAP_TAP':
            res = self._register_map_tap(self._NEAR, (0.725, 0.5), kind='PANEL')
        else:
            res = self._call_service(
                RegisterPin, '/onsite/register_pin',
                RegisterPin.Request(kind='PANEL', method='ROBOT_POSE'))
        self.assertFalse(res.success, f'{method}: 警告なしに登録された')
        self.assertIsNotNone(self._wait_active_warning(), f'{method}: 警告が出ない')

    def test_b_new_pending_dropped_when_mode_changes(self):
        self._publish_fake_map()
        self._send_robot_tf(*self._NEAR)
        for method in ('MAP_TAP', 'ROBOT_POSE'):
            with self.subTest(method=method):
                self._publish_mode('PREP', 'MAPPING')
                self._hold_new(method)
                ids = self._ids()
                self._publish_mode('PREP', 'SAVING')  # モードが同じなら残る
                self.assertTrue(self._warning_active(), 'モードが同じなのに取り下げた')
                self._publish_mode('IDLE', 'RUN')
                self._assert_dropped()
                self.assertEqual(self._ids(), ids, '取り下げたのにピンが増えた')

    def test_b_new_pending_dropped_when_map_is_replaced(self):
        self._publish_fake_map()
        self._send_robot_tf(*self._NEAR)
        for method in ('MAP_TAP', 'ROBOT_POSE'):
            with self.subTest(method=method):
                self._set_current_map(f'{method}-A')
                time.sleep(0.3)
                self._hold_new(method)
                ids = self._ids()
                self._set_current_map(f'{method}-A')
                time.sleep(0.3)
                self.assertTrue(self._warning_active(), '同じ地図の知らせで取り下げた')
                self._set_current_map(f'{method}-B')
                self._assert_dropped()
                self.assertEqual(self._ids(), ids, '取り下げたのにピンが増えた')

    def test_b_new_pending_places_while_nothing_changes(self):
        self._publish_fake_map()
        self._publish_mode('PREP', 'MAPPING')
        self._set_current_map('keep-A')
        time.sleep(0.3)
        self._hold_new('MAP_TAP')
        count = len(self._ids())
        self._publish_mode('PREP', 'MAPPING')
        self._set_current_map('keep-A')
        res = self._resolve('place')
        self.assertTrue(res.success, res.message)
        self.assertTrue(self._wait_until(lambda: len(self._ids()) == count + 1))

    def test_b_two_point_pending_is_not_overwritten(self):
        pin = self._new_panel()
        before = self._snapshot(pin.id)
        self._publish_mode('PREP', 'REGISTER')
        self._set_current_map('two-A')
        time.sleep(0.3)
        tf = TransformStamped()
        tf.header.frame_id, tf.child_frame_id = 'map', 'base_link'
        tf.transform.rotation.w = 1.0
        broadcaster = StaticTransformBroadcaster(self.node)
        broadcaster.sendTransform(tf)
        person = self.node.create_publisher(PersonStatus, '/person/status', 10)
        req = RegisterPin.Request(kind='PANEL', method='TWO_POINT')
        self.assertTrue(self._call_service(
            RegisterPin, '/onsite/register_pin', req).success)
        with self._lock:
            self._warnings.clear()
        for index, x in ((1, 0.325), (2, 0.725)):
            msg = PersonStatus(confidence=0.9, is_lost=False)
            msg.position.x, msg.position.y = x, 0.5
            for _ in range(5):
                person.publish(msg)
                time.sleep(0.1)
            res = self._call_service(
                TwoPointPress, '/onsite/two_point',
                TwoPointPress.Request(purpose='PANEL', index=index))
            self.assertTrue(res.accepted, res.reject_reason_key)
            # D156: ②を壁の警告で保留した返事にも①の点が入る
            self.assertTrue(res.has_point)
            self.assertAlmostEqual(res.x, 0.325, places=5)
            self.assertAlmostEqual(res.y, 0.5, places=5)
        self.assertEqual(res.reject_reason_key, 'pin_close_to_wall')
        self.assertIsNotNone(self._wait_active_warning())
        res = self._call_edit(id=pin.id, update_pose=True, x=-3.5, y=0.5)
        self.assertFalse(res.success)
        self.assertEqual(res.message,
                         '先に、壁の警告が出ている登録をどうするか選んでください')
        res = self._register_map_tap((-5.0, -1.0), (-5.0, 0.0), kind='PANEL')
        self.assertTrue(res.success, res.message)
        time.sleep(0.5)
        self.assertEqual(self._snapshot(pin.id), before)
        # 非常停止・手押しの間は残すが、選んでも成功と返さない
        for mode in ('ESTOP', 'CARRY'):
            self._publish_mode(mode, 'NONE')
            self._assert_not_dropped(mode)
            for action in ('place', 'retreat', 'cancel'):
                res = self._resolve(action)
                self.assertFalse(res.success, f'{mode} で {action} が成功した')
                self.assertIn('非常停止・手押しの間', res.message)
        # REGISTER を出たら取り下げる（以後の選択は失敗）
        self._publish_mode('PREP', 'REGISTER')
        self._assert_not_dropped('REGISTER')
        self._publish_mode('PREP', 'MAPPING')
        self._assert_dropped()

    def _publish_two_wall_map(self):
        """_publish_fake_map の壁に加えて、後ろ（i=0）にも 1 列の壁。"""
        pub = self.node.create_publisher(OccupancyGrid, '/map', _tl_qos())
        w = h = 40
        msg = OccupancyGrid()
        msg.info.width, msg.info.height = w, h
        msg.info.resolution = 0.05
        msg.info.origin.orientation.w = 1.0
        data = [0] * (w * h)
        for j in range(h):
            data[j * w] = 100
            for i in range(18, w):
                data[j * w + i] = 100
        msg.data = data
        pub.publish(msg)
        time.sleep(0.8)
        self.node.destroy_publisher(pub)

    def test_retreat_parallel_to_wall_rejected_but_place_ok(self):
        """壁と平行な向き: retreat_ok=false、retreat は拒否されピンも警告も
        同じまま。place は通る。"""
        self._publish_fake_map()
        before = self._pin_count()
        # tap1=(0.7,0.5) から真上（+y）へ向く＝壁と平行。下がっても離れない。
        res = self._register_map_tap((0.7, 0.5), (0.7, 0.9))
        self.assertFalse(res.success, f'壁近接で警告なしに登録された: {res.message}')
        warn = self._wait_active_warning()
        self.assertIsNotNone(warn, 'PinWarning が出ていない')
        self.assertFalse(warn.retreat_ok, '平行な向きで retreat_ok=true')
        self.assertAlmostEqual(warn.retreat_x, 0.7, places=5)
        self.assertAlmostEqual(warn.retreat_y, 0.45, places=5)

        res = self._resolve('retreat')
        self.assertFalse(res.success, '効かない retreat が受けられた')
        self.assertEqual(res.message,
                         '下がっても壁から離れません。向きか位置を変えて登録し直してください')
        self.assertEqual(self._pin_count(), before, '拒否されたのにピンが増えた')
        warn2 = self._wait_active_warning()
        self.assertIsNotNone(warn2)
        self.assertAlmostEqual(warn2.retreat_x, warn.retreat_x, places=6)
        self.assertAlmostEqual(warn2.retreat_y, warn.retreat_y, places=6)
        self.assertAlmostEqual(warn2.nearest_m, warn.nearest_m, places=6)

        res = self._resolve('place')
        self.assertTrue(res.success, f'place が拒否された: {res.message}')
        # 待機場所は 1 つだけで置き換わるので、件数でなく位置で確かめる。
        self.assertIsNotNone(self._wait_pin_pose(0.7, 0.5, math.pi / 2, kind='HOME'),
                             'place で元の位置 (0.7, 0.5) に登録されていない')

    def test_retreat_facing_wall_ok(self):
        """壁に正対する向き: retreat_ok=true、retreat で退避先に登録される。"""
        self._publish_fake_map()
        # tap1=(0.7,0.5) から +x（壁の方）へ向く。下がれば 0.4m まで離れる。
        res = self._register_map_tap((0.7, 0.5), (1.1, 0.5))
        self.assertFalse(res.success, f'壁近接で警告なしに登録された: {res.message}')
        warn = self._wait_active_warning()
        self.assertIsNotNone(warn, 'PinWarning が出ていない')
        self.assertTrue(warn.retreat_ok, '正対する向きで retreat_ok=false')
        self.assertAlmostEqual(warn.retreat_x, 0.475, places=5)
        self.assertAlmostEqual(warn.retreat_y, 0.5, places=5)

        res = self._resolve('retreat')
        self.assertTrue(res.success, f'retreat が拒否された: {res.message}')
        deadline = time.monotonic() + 8.0
        found = False
        while time.monotonic() < deadline:
            with self._lock:
                found = any(abs(p.pose.position.x - 0.475) < 1e-6
                            and abs(p.pose.position.y - 0.5) < 1e-6
                            for p in self.pins)
            if found:
                break
            time.sleep(0.05)
        self.assertTrue(found, '退避先 (0.475, 0.5) にピンが登録されていない')

    def test_panel_warns_at_06_but_home_passes(self):
        """盤は 0.6m で警告（基準 0.81）、待機場所は 0.6m で通る（基準 0.45）。"""
        self._publish_fake_map()
        # 前方壁中心 0.925 から 0.325 は 0.6m。
        res = self._register_map_tap((0.325, 0.5), (0.725, 0.5), kind='PANEL')
        self.assertFalse(res.success, f'盤 0.6m が警告なしに登録された: {res.message}')
        warn = self._wait_active_warning()
        self.assertIsNotNone(warn, '盤の PinWarning が出ていない')
        self.assertAlmostEqual(warn.min_m, 0.81, places=5)
        self.assertAlmostEqual(warn.nearest_m, 0.6, places=2)
        res = self._resolve('cancel')
        self.assertTrue(res.success, f'cancel が拒否された: {res.message}')
        with self._lock:
            self._warnings.clear()
        res = self._register_map_tap((0.325, 0.5), (0.725, 0.5), kind='HOME')
        self.assertTrue(res.success, f'待機場所 0.6m が拒否された: {res.message}')
        self.assertIsNotNone(self._wait_pin_pose(0.325, 0.5, 0.0, kind='HOME'),
                             '待機場所が元の位置に登録されていない')

    def test_panel_retreat_one_time_reaches_081(self):
        """退避 1 回で盤ピンは 0.81m 以上に登録され、保存位置も基準以上。"""
        self._publish_fake_map()
        res = self._register_map_tap((0.325, 0.5), (0.725, 0.5), kind='PANEL')
        self.assertFalse(res.success)
        warn = self._wait_active_warning()
        self.assertIsNotNone(warn)
        self.assertTrue(warn.retreat_ok)
        res = self._resolve('retreat')
        self.assertTrue(res.success, f'retreat が拒否された: {res.message}')
        deadline = time.monotonic() + 8.0
        pin = None
        while time.monotonic() < deadline:
            with self._lock:
                for p in self.pins:
                    if p.kind == 'PANEL' and abs(p.pose.position.y - 0.5) < 1e-9:
                        pin = p
            if pin is not None:
                break
            time.sleep(0.05)
        self.assertIsNotNone(pin, '退避後に盤ピンが登録されていない')
        # 保存される位置（3桁丸め後）が警告位置ではなく退避位置で、壁中心 0.925 から 0.81 以上
        self.assertAlmostEqual(pin.pose.position.x, warn.retreat_x, places=6)
        self.assertGreaterEqual(0.925 - pin.pose.position.x, 0.81 - 1e-9)

    def test_retreat_does_not_cross_thin_wall(self):
        """後ろの薄い壁（1マス）を越えて退避先が決まらない。"""
        self._publish_fake_map_thin_wall()
        res = self._register_map_tap((0.7, 0.5), (1.1, 0.5), kind='HOME')
        self.assertFalse(res.success, f'壁近接で登録された: {res.message}')
        warn = self._wait_active_warning()
        self.assertIsNotNone(warn, 'PinWarning が出ていない')
        self.assertGreater(warn.retreat_x, 0.45,
                           f'薄い壁を越えた退避先 x={warn.retreat_x}')
        res = self._resolve('cancel')
        self.assertTrue(res.success)

    # ── ピンの世代（位置を決めた地図。続きから再開・S-21 が使う）──
    def _set_current_map(self, instance_id):
        if not hasattr(self, '_status_pub'):
            self._status_pub = self.node.create_publisher(
                MapSessionStatus, '/map_session/status', _tl_qos())
            deadline = time.monotonic() + 8.0
            while (self._status_pub.get_subscription_count() == 0
                   and time.monotonic() < deadline):
                time.sleep(0.05)
        msg = MapSessionStatus()
        msg.slot = 'VENUE'
        msg.mode = 'MAPPING'
        msg.instance_id = instance_id
        for _ in range(5):
            self._status_pub.publish(msg)
            time.sleep(0.1)

    def _assert_generation(self, expected, what):
        path = os.path.join(_VENUE_DIR, 'pins.yaml')
        deadline = time.monotonic() + 5.0
        while time.monotonic() < deadline:
            with open(path, encoding='utf-8') as f:
                saved = (yaml.safe_load(f) or {}).get('map_instance_id')
            with self._lock:
                published = getattr(self, 'pins_generation', None)
            if saved == expected and published == expected:
                return
            time.sleep(0.05)
        self.fail(f'{what}: 世代が {expected!r} でない（保存 {saved!r}・配信 {published!r}）')

    def _ok(self, res):
        self.assertTrue(res.success, res.message)
        return res

    def test_zz_pin_generation_follows_position_only(self):
        # 全部消すところまで通すので、種のピンを使う試験より後に回す（名前順）。
        self._set_current_map('gen-A')
        ids = []
        for x in (-3.0, -4.0):
            res = self._ok(self._register_map_tap((x, -3.0), (x, -2.0), kind='PANEL'))
            ids.append(res.pin.id)
        self._assert_generation('gen-A', '登録')

        # 制御系を起動し直した直後（まっさらな地図の新しい世代）の改名・順番・削除
        self._set_current_map('gen-B')
        res = self._ok(self._call_edit(id=ids[0], new_name='改名'))
        # 画面にそのまま出る文。id を入れない（D150）
        self.assertEqual(res.message, 'ピンを改名しました')
        self._assert_generation('gen-A', '改名')
        req = EditPin.Request(id=ids[1], move=-1)
        self._ok(self._call_service(EditPin, '/onsite/edit_pin', req))
        self._assert_generation('gen-A', '順番')
        res = self._ok(self._call_edit(id=ids[1], is_delete=True))
        self.assertEqual(res.message, 'ピンを削除しました')
        self._assert_generation('gen-A', '1 件の削除')
        self._ok(self._call_edit(id=ids[0], update_pose=True, x=-3.0, y=-3.5))
        self._assert_generation('gen-B', '登録し直し')

        # いまの世代が分からないとき: 配電盤は前の世代のまま、待機場所は ''
        self._set_current_map('')
        self._ok(self._call_edit(id=ids[0], update_pose=True, x=-3.0, y=-3.6))
        self._ok(self._register_map_tap((-5.0, -3.0), (-5.0, -2.0), kind='PANEL'))
        self._assert_generation('gen-B', '世代が分からない配電盤')
        self._ok(self._register_map_tap((-6.0, -3.0), (-6.0, -2.0), kind='HOME'))
        self._assert_generation('', '世代が分からない待機場所')

        self._set_current_map('gen-C')
        req = Trigger.Request()
        self._ok(self._call_service(Trigger, '/onsite/reset_pins', req))
        self._assert_generation('gen-C', '全部消す')

    def test_reregister_keeps_id_and_name(self):
        """再登録で id と名前は変わらず、位置・向きだけ変わる（/onsite/pins で確認）。"""
        res = self._call_edit(id=_PIN_ID, update_pose=True,
                              x=_NEW_POSE[0], y=_NEW_POSE[1], yaw=_NEW_POSE[2])
        self.assertTrue(res.success, f'resuccess のはず: {res.message}')
        self.assertEqual(res.message, 'ピンの位置を登録し直しました')
        pin = self._wait_pin_pose(*_NEW_POSE)
        self.assertIsNotNone(pin, '再登録後の pose が /onsite/pins に載らない')
        self.assertEqual(pin.id, _PIN_ID)  # 新しい id を振る変異はここで赤くなる
        self.assertEqual(pin.name, _PIN_NAME)

    def test_reregister_unknown_id_rejected(self):
        """存在しない id の再登録は拒否。"""
        res = self._call_edit(id='no_such_pin', update_pose=True,
                              x=0.0, y=0.0, yaw=0.0)
        self.assertFalse(res.success)
        self.assertEqual(res.message, 'ピンが見つかりません')
