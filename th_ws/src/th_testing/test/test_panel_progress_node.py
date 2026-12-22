"""
test_panel_progress_node.py — 着いた配電盤の記録と「次の配電盤」の配線
（Spec-webui §3.11。D126・D127）の launch_testing 試験。決め方そのものは
test_panel_progress_core.py。

本番の pin_registrar を起動し、/map_session/status・/system/state・
/onsite/panel_goal・TF(map→base_link) を流して /onsite/panel_progress と
venue/panel_progress.yaml を見る。再起動は respawn（プロセスを落として起こし直す）。
"""

from __future__ import annotations

import datetime
import os
import signal
import tempfile
import threading
import time
import unittest

import launch
import launch_ros.actions
import launch_testing
import launch_testing.actions
import pytest
import rclpy
import tf2_ros
import yaml
from geometry_msgs.msg import TransformStamped
from rclpy.executors import SingleThreadedExecutor
from rclpy.qos import (DurabilityPolicy, HistoryPolicy, QoSProfile,
                       ReliabilityPolicy)

from th_system_msgs.msg import (MapSessionStatus, PanelArrival, PanelProgress,
                                SystemState)
from th_system_msgs.srv import EditPin

_TH_TESTING_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
_WS_ROOT = os.path.abspath(os.path.join(_TH_TESTING_ROOT, '..', '..'))


def _find_generated_dir() -> str:
    for path in (os.environ.get('TH_GENERATED_DIR', ''), '/root/th_data/generated',
                 os.path.join(_WS_ROOT, 'data', 'generated')):
        if path and os.path.isdir(path):
            return path
    pytest.fail('生成パラメータ置き場が見つからない。')


_GENERATED = _find_generated_dir()
_VENUE_DIR = tempfile.mkdtemp(prefix='progress_venue_')
_PINS = os.path.join(_VENUE_DIR, 'pins.yaml')
_PROGRESS = os.path.join(_VENUE_DIR, 'panel_progress.yaml')
_AWAY = (50.0, 50.0)


def _write_pins():
    os.makedirs(_VENUE_DIR, exist_ok=True)
    pins = [{'id': 'home', 'name': '', 'kind': 'HOME',
             'pose': {'x': 0.0, 'y': 0.0, 'yaw': 0.0}, 'registered_at': 0}]
    for i in (1, 2, 3):
        pins.append({'id': f'panel_{i}', 'name': '', 'kind': 'PANEL',
                     'pose': {'x': 10.0 * i, 'y': 0.0, 'yaw': 0.0},
                     'registered_at': 0})
    with open(_PINS, 'w', encoding='utf-8') as f:
        yaml.safe_dump({'pins': pins, 'map_instance_id': ''}, f)


_write_pins()


def _tl_qos(depth=1) -> QoSProfile:
    return QoSProfile(depth=depth, reliability=ReliabilityPolicy.RELIABLE,
                      durability=DurabilityPolicy.TRANSIENT_LOCAL,
                      history=HistoryPolicy.KEEP_LAST)


@pytest.mark.launch_test
def generate_test_description():
    registrar = launch_ros.actions.Node(
        package='th_onsite', executable='pin_registrar.py', name='pin_registrar',
        parameters=[os.path.join(_GENERATED, 'pin_registrar.yaml'),
                    {'venue_dir': _VENUE_DIR}],
        respawn=True, respawn_delay=0.5, output='screen')
    return launch.LaunchDescription([
        registrar, launch_testing.actions.ReadyToTest(),
    ]), {'pin_registrar': registrar}


class TestPanelProgressNode(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        rclpy.init()
        cls.node = rclpy.create_node('panel_progress_client')
        cls.lock = threading.Lock()
        cls.progress = None
        cls.pose = _AWAY
        cls.pub_venue = cls.node.create_publisher(
            MapSessionStatus, '/map_session/status', _tl_qos())
        cls.pub_state = cls.node.create_publisher(
            SystemState, '/system/state', _tl_qos())
        cls.pub_goal = cls.node.create_publisher(
            PanelArrival, '/onsite/panel_goal', _tl_qos())
        cls.node.create_subscription(
            PanelProgress, '/onsite/panel_progress', cls._on_progress, _tl_qos())
        cls.tf = tf2_ros.TransformBroadcaster(cls.node)
        cls.node.create_timer(0.1, cls._send_tf)
        cls.executor = SingleThreadedExecutor()
        cls.executor.add_node(cls.node)
        cls.thread = threading.Thread(target=cls.executor.spin, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.executor.shutdown()
        cls.thread.join(timeout=5.0)
        cls.node.destroy_node()
        rclpy.shutdown()

    @classmethod
    def _on_progress(cls, msg):
        with cls.lock:
            cls.progress = msg

    @classmethod
    def _send_tf(cls):
        t = TransformStamped()
        t.header.stamp = cls.node.get_clock().now().to_msg()
        t.header.frame_id = 'map'
        t.child_frame_id = 'base_link'
        t.transform.translation.x, t.transform.translation.y = cls.pose
        t.transform.rotation.w = 1.0
        cls.tf.sendTransform(t)

    # ── 道具 ──
    def set_venue(self, mode, iid):
        m = MapSessionStatus()
        m.slot = 'VENUE'
        m.mode = mode
        m.instance_id = iid
        self.pub_venue.publish(m)
        time.sleep(0.3)

    def set_state(self, mode, state):
        m = SystemState()
        m.mode = mode
        m.state = state
        self.pub_state.publish(m)
        time.sleep(0.3)

    def set_goal(self, pid):
        m = PanelArrival()
        m.panel_id = pid
        self.pub_goal.publish(m)
        time.sleep(0.2)

    def stand(self, xy, seconds=2.0):
        type(self).pose = (float(xy[0]), float(xy[1]))
        time.sleep(seconds)

    def wait_for(self, pred, what, timeout=15.0):
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            with self.lock:
                p = self.progress
            if p is not None and pred(p):
                return p
            time.sleep(0.05)
        self.fail(f'{what}: 届かない。最後の値={self.progress}')

    def restart(self, proc_info, registrar):
        """pin_registrar を落とし、respawn した新しいプロセスを待つ。"""
        pid = proc_info[registrar].pid
        os.kill(pid, signal.SIGINT)
        end = time.monotonic() + 20.0
        while proc_info[registrar].pid == pid:
            if time.monotonic() > end:
                self.fail('pin_registrar が起き直さない')
            time.sleep(0.05)
        # 新しいプロセスが出す前に、古いプロセスの値を捨てる（新しい値は変化した
        # ときしか出ないので、後から捨てると起動直後の 1 通を失う）。
        with self.lock:
            type(self).progress = None

    def fresh(self, proc_info, registrar, progress_text=None):
        """記録ファイルを入れ替えて起こし直し、会場地図を開いた待機場所の状態にする。"""
        type(self).pose = _AWAY
        self.set_goal('')
        self.set_venue('UNLOADED', 'boot')
        self.set_state('AT_HOME', 'IDLE_H')
        _write_pins()
        if os.path.exists(_PROGRESS):
            os.remove(_PROGRESS)
        if progress_text is not None:
            with open(_PROGRESS, 'w', encoding='utf-8') as f:
                f.write(progress_text)
        self.restart(proc_info, registrar)
        self.wait_for(lambda p: True, '起動直後の値')
        self.set_venue('LOCALIZING', 'm1')

    def saved(self):
        with open(_PROGRESS, encoding='utf-8') as f:
            return yaml.safe_load(f)

    def nav_arrive(self, pid, x):
        self.set_state('PANEL_NAV', 'NAV')
        self.set_goal(pid)
        self.stand((x, 0.0), 0.5)
        self.set_state('PANEL_NAV', 'ALIGN')
        self.set_state('AT_PANEL', 'IDLE_P')
        self.set_goal('')

    # ── 試験 ──
    def test_a_arrival_is_recorded_and_survives_restart(self, proc_info, pin_registrar):
        self.fresh(proc_info, pin_registrar)
        self.wait_for(lambda p: p.next_id == 'panel_1', '最初は 1 番')
        self.nav_arrive('panel_2', 20.0)
        p = self.wait_for(lambda p: list(p.visited_ids) == ['panel_2'], '到着の記録')
        self.wait_for(lambda p: (p.next_kind, p.next_id) == ('PANEL', 'panel_3'), '次は 3 番')
        self.assertEqual(p.last_id, 'panel_2')
        self.assertEqual(self.saved()['visited'], ['panel_2'])
        # ノードを起こし直しても残る（同じ地図を開き直しても消えない）。
        self.restart(proc_info, pin_registrar)
        self.wait_for(lambda p: list(p.visited_ids) == ['panel_2'], '再起動後も残る')
        self.assertEqual(self.saved()['visited'], ['panel_2'])
        # 会場地図は待機場所で開くので、起き直ったときに待機場所で止まっていても
        # 「着いた」と数えず、続きの番号（2026-12-23）。待機場所へは数えないモードで
        # 戻しておく（古いプロセスに着いたと数えさせない）。
        self.set_state('MANUAL', 'RUN')
        self.stand((0.0, 0.0), 1.0)
        self.restart(proc_info, pin_registrar)
        self.set_state('AT_HOME', 'IDLE_H')
        time.sleep(2.5)                        # 待機場所で 1 秒より長く止まっている
        self.wait_for(lambda p: (p.next_kind, p.next_id, p.last_id)
                      == ('PANEL', 'panel_3', 'panel_2'), '待機場所で開き直すと続き')
        self.assertEqual(self.saved()['last'], 'panel_2')
        # 離れて戻って止まれば、着いたと数えて 1 番から。灰色は残る。
        self.stand(_AWAY, 1.0)
        self.stand((0.0, 0.0), 2.5)
        self.wait_for(lambda p: (p.next_id, p.last_id) == ('panel_1', ''),
                      '戻ってきたら 1 番')
        self.assertEqual(self.saved()['visited'], ['panel_2'])

    def test_b_another_map_clears(self, proc_info, pin_registrar):
        self.fresh(proc_info, pin_registrar)
        self.nav_arrive('panel_1', 10.0)
        self.wait_for(lambda p: list(p.visited_ids) == ['panel_1'], '到着の記録')
        self.set_venue('UNLOADED', 'teach')
        self.wait_for(lambda p: list(p.visited_ids) == ['panel_1'], '開いていない値では消さない')
        self.set_venue('LOCALIZING', 'm2')
        self.wait_for(lambda p: list(p.visited_ids) == [], '別の地図で消える')
        self.assertEqual(self.saved()['visited'], [])

    def test_c_passing_by_does_not_count(self, proc_info, pin_registrar):
        self.fresh(proc_info, pin_registrar)
        self.set_state('PANEL_NAV', 'NAV')
        self.set_goal('panel_3')
        self.stand((20.1, 0.0), 2.5)          # 移動中に横を通る（止まっていても数えない）
        self.set_state('PANEL_NAV', 'PAUSE')
        self.stand((20.1, 0.0), 2.0)          # 途中の一時停止も数えない
        self.set_state('AT_HOME', 'IDLE_H')   # 中断
        self.set_goal('')
        self.assertEqual(list(self.progress.visited_ids), [])
        # 対照: 手動で離れて、盤の前で止まれば数える（位置の経路が生きている）。
        self.stand(_AWAY, 1.0)
        self.stand((20.1, 0.0), 2.5)
        self.wait_for(lambda p: list(p.visited_ids) == ['panel_2'], '手動で来て止まれば数える')

    def test_d_broken_file_starts_empty(self, proc_info, pin_registrar):
        self.fresh(proc_info, pin_registrar, progress_text=':::[ broken')
        self.wait_for(lambda p: list(p.visited_ids) == [] and p.next_id == 'panel_1',
                      '壊れたファイルでも起動する')
        self.nav_arrive('panel_1', 10.0)
        self.wait_for(lambda p: list(p.visited_ids) == ['panel_1'], '起動後は普通に記録する')
        self.assertEqual(self.saved()['visited'], ['panel_1'])

    def test_e_yesterday_is_cleared(self, proc_info, pin_registrar):
        yesterday = (datetime.date.today() - datetime.timedelta(days=1)).isoformat()
        text = yaml.safe_dump({'visited': ['panel_1'], 'last': 'panel_1', 'heading': '',
                               'map_instance_id': 'm1', 'date': yesterday,
                               'order': ['panel_1', 'panel_2', 'panel_3']})
        self.fresh(proc_info, pin_registrar, progress_text=text)
        self.wait_for(lambda p: list(p.visited_ids) == [] and p.last_id == '', '日付で消える')
        self.assertEqual(self.saved()['date'], datetime.date.today().isoformat())

    def test_f_deleting_a_pin_drops_its_record(self, proc_info, pin_registrar):
        self.fresh(proc_info, pin_registrar)
        self.nav_arrive('panel_2', 20.0)
        self.wait_for(lambda p: list(p.visited_ids) == ['panel_2'], '到着の記録')
        cli = self.node.create_client(EditPin, '/onsite/edit_pin')
        try:
            self.assertTrue(cli.wait_for_service(timeout_sec=10.0))
            req = EditPin.Request()
            req.id = 'panel_2'
            req.is_delete = True
            fut = cli.call_async(req)
            end = time.monotonic() + 8.0
            while not fut.done() and time.monotonic() < end:
                time.sleep(0.05)
            self.assertTrue(fut.done() and fut.result().success)
        finally:
            self.node.destroy_client(cli)
        self.wait_for(lambda p: list(p.visited_ids) == [] and p.next_id == 'panel_3',
                      '消した盤の次へ')
