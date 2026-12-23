"""
test_pin_reregister_node.py — ピンの再登録（SG-B16・1b-11②）の launch_testing 試験。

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

from nav_msgs.msg import OccupancyGrid
from std_srvs.srv import Trigger
from th_system_msgs.msg import MapSessionStatus, PinList, PinWarning
from th_system_msgs.srv import EditPin, RegisterPin, ResolvePin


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
