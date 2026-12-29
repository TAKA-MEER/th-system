"""
test_teach_save_wait_node.py
============================
教示の保存は書き出しが終わるまで抜けられない（2026-12-15・SM-3.1.2-016・-151〜-155）。
**本物の state_manager と route_recorder** を起動し、`/map_session/open` の代役（応答を数秒
遅らせる・pgm/yaml を作る／作らない）と map→base_link の TF を試験側が出して、map フレームで
記録させる（地図の保存を待つ本番の経路。routes_dir は一時ディレクトリ）。

  a. 「保存」→ SAVING に留まり、代役が応答するまで SAVED にならない。応答後 SAVED（JSON・saved=true）
  b. SAVING 中の「終了」→ SAVING_EXIT。応答まで IDLE にならず、応答後に IDLE。JSON がある
  c. 「終了」→「保存して終了」も同じ（SAVING_EXIT）。pgm/yaml が無いなら IDLE に行かず SAVED
     （地図の画像を残せなかった警告 map_save_failed を /route/status に載せる）
  d. 書き出しの失敗（保存先をファイルにして書けなくする）→ SAVING なら PAUSE、SAVING_EXIT なら
     FINISH。記録は残り、直して保存し直すと成功する
  e. SAVING 中のスティック・走行は拒否（teach_saving）。状態不変
  f. SAVING 中に UI 非常停止 → その間に保存が終わる → 解除して「戻る」→ 結果どおり SAVED
     （出し直しを縛る）

旧挙動（「保存」で即 SAVED、「保存して終了」で即 IDLE）に戻すと a・b・c が、route_recorder の
例外捕捉・出し直しを外すと d・f が赤くなる。

rclpy 要＝ホスト除外（CLAUDE.md の除外一覧に載せる）。
"""
import json
import os
import shutil
import sys
import tempfile
import threading
import time
import unittest

import pytest
import rclpy
from rclpy.executors import MultiThreadedExecutor

import launch
import launch_ros.actions
import launch_testing
import launch_testing.actions

from geometry_msgs.msg import TransformStamped
from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
                       QoSReliabilityPolicy)
from std_msgs.msg import Bool
from tf2_ros import TransformBroadcaster

from th_system_msgs.msg import RouteStatus, StateEffect, StateEvent, SystemState
from th_system_msgs.srv import OpenMapSession, UiTrigger


# 長くする: ここは保存の試験で、REC の間に満了させない（満了は test_teach_lease_node.py）。
JOG_LEASE_MS = 600_000
LINK_WAIT_TIMEOUT_MS = 120_000
UI_ACTIVE_WINDOW_S = 5
SCREEN_STALE_MS = 120_000

# route_recorder の routes_dir（launch の記述と試験本体で同じ値を使う）。
ROUTES_DIR = tempfile.mkdtemp(prefix='teach_save_wait_routes_')

# 本番の経路（registry → 生成 yaml → ノード）を通すため、生成 yaml を先に渡してから
# 試験に要る値だけ dict で上書きする（型の食い違いを dict が隠さない。CLAUDE.md の環境の癖）。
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
        _GEN_DIR = tempfile.mkdtemp(prefix='teach_save_wait_gen_')
        out_dir = os.path.join(_GEN_DIR, 'generated')
        pg.run_generation(
            stage=4, sim=False, nodes=list(pg.REGISTRY_NODES), out_dir=out_dir,
            registry_path=os.path.join(
                _THIS_DIR, '..', '..', 'th_params', 'config', 'registry.yaml'),
            calib_dir=os.path.join(_GEN_DIR, 'no_calib'),
            overrides_path=os.path.join(_GEN_DIR, 'no_overrides.yaml'))
    return os.path.join(_GEN_DIR, 'generated', name)


@pytest.mark.launch_test
def generate_test_description():
    state_manager = launch_ros.actions.Node(
        package='th_state',
        executable='state_manager.py',
        name='state_manager',
        parameters=[_generated_yaml('state_manager.yaml'), {
            'jog_lease_ms': JOG_LEASE_MS,
            'link_wait_timeout_ms': LINK_WAIT_TIMEOUT_MS,
            'ui_active_window_s': UI_ACTIVE_WINDOW_S,
            'screen_stale_ms': SCREEN_STALE_MS,
        }],
        output='screen',
    )
    route_recorder = launch_ros.actions.Node(
        package='th_planning',
        executable='route_recorder.py',
        name='route_recorder',
        parameters=[_generated_yaml('route_recorder.yaml'), {
            'routes_dir': ROUTES_DIR,
            'use_map_frame': True,        # map フレームで記録＝保存で地図の保存を待つ
            'autosave_period_ms': 0,
            'status_period_ms': 200,
        }],
        output='screen',
    )
    return launch.LaunchDescription([
        state_manager,
        route_recorder,
        launch_testing.actions.ReadyToTest(),
    ]), {}


_STATE_QOS = QoSProfile(
    depth=1,
    reliability=QoSReliabilityPolicy.RELIABLE,
    durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
    history=QoSHistoryPolicy.KEEP_LAST)


class _Fake:
    """`/map_session/open` の代役と map→base_link の TF（別スレッドの executor で回す）。

    service は `delay_s` 秒待ってから応答する（待っている間も試験本体は spin できる）。
    mode=save のとき `write_files` なら pgm/yaml を routes_dir に作る。
    """

    def __init__(self):
        self.node = rclpy.create_node('fake_map_session_and_tf')
        self.delay_s = 0.0
        self.write_files = True
        self.x = 0.0
        self.save_calls = 0
        self.save_done = 0
        self._tf = TransformBroadcaster(self.node)
        self.node.create_service(OpenMapSession, '/map_session/open', self._on_open)
        self.node.create_timer(0.05, self._publish_tf)
        # service の応答待ち（sleep）とタイマ（TF）を両立するため、executor は複数本にする。
        self._exec = MultiThreadedExecutor(num_threads=3)
        self._exec.add_node(self.node)
        self._thread = threading.Thread(target=self._exec.spin, daemon=True)
        self._thread.start()

    def _publish_tf(self):
        t = TransformStamped()
        t.header.stamp = self.node.get_clock().now().to_msg()
        t.header.frame_id = 'map'
        t.child_frame_id = 'base_link'
        t.transform.translation.x = float(self.x)
        t.transform.rotation.w = 1.0
        self._tf.sendTransform(t)

    def _on_open(self, request, response):
        if request.mode == 'save':
            self.save_calls += 1
            time.sleep(self.delay_s)
            if self.write_files:
                base = os.path.join(ROUTES_DIR, request.session_id)
                for ext in ('.pgm', '.yaml'):
                    try:
                        with open(base + ext, 'w') as f:
                            f.write('x')
                    except OSError:
                        pass
            self.save_done += 1
        response.success = True
        response.message = ''
        return response

    def close(self):
        self._exec.shutdown()
        self.node.destroy_node()


class TestTeachSaveWaitNode(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        rclpy.init()
        cls.fake = _Fake()

    @classmethod
    def tearDownClass(cls):
        cls.fake.close()
        rclpy.shutdown()
        shutil.rmtree(ROUTES_DIR, ignore_errors=True)

    def setUp(self):
        self.node = rclpy.create_node('test_teach_save_wait_client')
        self._state_history = []
        self.node.create_subscription(
            SystemState, '/system/state', self._state_history.append, _STATE_QOS)
        # SAVING_EXIT などの一瞬の状態は /system/state（depth 1）では取りこぼす。失敗の
        # 戻りは /system/effect の guide（depth 10）と state.since の変化で見る。
        self._effects = []
        self.node.create_subscription(
            StateEffect, '/system/effect', self._effects.append, 10)
        self._status_history = []
        self.node.create_subscription(
            RouteStatus, '/route/status', self._status_history.append, 10)
        self.pub_event = self.node.create_publisher(StateEvent, '/system/event', 10)
        self.pub_ui_estop = self.node.create_publisher(Bool, '/safety/estop_ui', 10)
        self.cli_trigger = self.node.create_client(UiTrigger, '/system/trigger')
        assert self.cli_trigger.wait_for_service(timeout_sec=10.0), \
            'state_manager が起動していない'
        self.fake.delay_s = 0.0
        self.fake.write_files = True

    def tearDown(self):
        # 失敗した試験が保存先を壊したまま残さない。
        if os.path.isfile(ROUTES_DIR) or os.path.isdir(ROUTES_DIR + '.real'):
            if os.path.isfile(ROUTES_DIR):
                os.remove(ROUTES_DIR)
            if os.path.isdir(ROUTES_DIR + '.real'):
                os.rename(ROUTES_DIR + '.real', ROUTES_DIR)
        self.node.destroy_node()

    # ── ヘルパー ──────────────────────────────────────────
    def _spin(self, duration: float = 0.2):
        deadline = time.time() + duration
        while time.time() < deadline:
            rclpy.spin_once(self.node, timeout_sec=0.05)

    def _trigger(self, trigger: str, arg: dict = None):
        req = UiTrigger.Request()
        req.trigger = trigger
        req.arg_json = json.dumps(arg) if arg else ''
        req.requester = 'test'
        future = self.cli_trigger.call_async(req)
        rclpy.spin_until_future_complete(self.node, future, timeout_sec=5.0)
        return future.result()

    def _publish_event(self, event: str):
        msg = StateEvent()
        msg.event = event
        msg.source_node = 'test'
        msg.arg_json = ''
        self.pub_event.publish(msg)
        self._spin(0.3)

    def _tilt(self, mode: str = 'TEACH_MANUAL'):
        """教示（手動）は PAUSE で始まる（D162・SM-3.1.2-012）。用意ができるのを
        待ってスティックを倒し、REC にする。"""
        deadline = time.time() + 30.0
        while time.time() < deadline:
            res = self._trigger('ui.jog.hold')
            if res.accepted:
                break
            assert res.reject_reason_key == 'teach_preparing', res.reject_reason_key
            self._spin(0.2)
        assert self._wait_state(mode, 'REC'), 'スティックで REC に入らない'

    def _cur(self):
        s = self._state_history[-1] if self._state_history else None
        return (s.mode, s.state) if s else (None, None)

    def _wait_state(self, mode: str, state: str, timeout: float = 8.0) -> bool:
        deadline = time.time() + timeout
        while time.time() < deadline:
            self._spin(0.1)
            if self._cur() == (mode, state):
                return True
        return False

    def _stays(self, mode: str, state: str, duration: float) -> bool:
        """duration の間、ずっと (mode, state) のままか。"""
        deadline = time.time() + duration
        while time.time() < deadline:
            self._spin(0.1)
            if self._cur() != (mode, state):
                return False
        return True

    def _drive(self, steps: int, dx: float = 0.15):
        for _ in range(steps):
            self.fake.x += dx
            time.sleep(0.05)
        self._spin(0.6)

    def _points(self) -> int:
        self._spin(0.6)
        assert self._status_history, '/route/status を 1 件も受信していない'
        return int(self._status_history[-1].points)

    def _route_json(self, rid):
        return os.path.join(ROUTES_DIR, rid + '.json')

    def _to_recording(self, rid: str, mode: str = 'TEACH_MANUAL'):
        """IDLE まで進め、教示（手動）で記録を始めて点を積む。"""
        self._spin(1.0)
        if not self._state_history or self._state_history[-1].mode == 'INIT':
            assert self._wait_state('INIT', 'CHECK', timeout=10.0)
            self._publish_event('evt.link_ok')
        # 前の試験が教示の途中で止まっていたら IDLE へ戻す（1 件の失敗が後続を巻き込まない）。
        for _ in range(6):
            mode_, state_ = self._cur()
            if mode_ not in ('TEACH_MANUAL', 'TEACH_FOLLOW'):
                break
            if state_ in ('SAVING', 'SAVING_EXIT'):
                self._spin(1.0)
            elif state_ == 'FINISH':
                self._trigger('ui.discard')
            else:
                self._trigger('ui.finish')
            self._spin(0.6)
        assert self._wait_state('IDLE', 'NONE'), f'IDLE に進まない: {self._cur()}'
        res = self._trigger('ui.enter_mode', {'mode': mode})
        assert res.accepted, f'{mode} に入れない: {res.reject_reason_key}'
        assert self._wait_state(mode, 'ROUTE_SEL')
        res = self._trigger('ui.route_select', {'new': True, 'id': rid})
        assert res.accepted, f'記録開始できない: {res.reject_reason_key}'
        if mode == 'TEACH_MANUAL':
            assert self._wait_state(mode, 'PAUSE')
            self._tilt(mode)
        assert self._wait_state(mode, 'REC')
        self._drive(20)
        points = self._points()
        assert points >= 5, f'記録中に点が増えない: {points}'
        return points

    # ── a ────────────────────────────────────────────────
    def test_a_save_waits_in_saving_until_written(self):
        rid = 'save_wait_a'
        self._to_recording(rid)
        self.fake.delay_s = 3.0
        calls0 = self.fake.save_done
        res = self._trigger('ui.save')
        assert res.accepted, f'「保存」が拒否された: {res.reject_reason_key}'
        assert self._wait_state('TEACH_MANUAL', 'SAVING'), '「保存」で SAVING に入らない'
        # 代役が応答するまで SAVED にならない（旧挙動は即 SAVED）。
        assert self._stays('TEACH_MANUAL', 'SAVING', 1.5), \
            f'書き出しの途中で SAVING を抜けた: {self._cur()}'
        assert self.fake.save_done == calls0, '代役がまだ応答していないはず'
        assert self._wait_state('TEACH_MANUAL', 'SAVED', timeout=10.0), \
            f'書き出しが終わっても SAVED にならない: {self._cur()}'
        assert os.path.exists(self._route_json(rid)), '保存したのに経路ファイルができない'
        assert self._status_history[-1].saved is True, 'saved=true が出ていない'
        assert self._status_history[-1].map_save_failed is False

    # ── b ────────────────────────────────────────────────
    def test_b_finish_during_saving_waits_then_idle(self):
        rid = 'save_wait_b'
        self._to_recording(rid)
        self.fake.delay_s = 3.0
        assert self._trigger('ui.save').accepted
        assert self._wait_state('TEACH_MANUAL', 'SAVING')
        res = self._trigger('ui.finish')
        assert res.accepted, f'保存中の「終了」が拒否された: {res.reject_reason_key}'
        assert self._wait_state('TEACH_MANUAL', 'SAVING_EXIT'), \
            f'保存中の「終了」で SAVING_EXIT に入らない: {self._cur()}'
        assert self._stays('TEACH_MANUAL', 'SAVING_EXIT', 1.5), \
            f'書き出しの途中で抜けた（旧挙動は IDLE）: {self._cur()}'
        assert self._wait_state('IDLE', 'NONE', timeout=10.0), \
            f'書き出しが終わっても IDLE へ抜けない: {self._cur()}'
        assert os.path.exists(self._route_json(rid)), 'IDLE へ抜けたのに経路ファイルが無い'

    # ── c ────────────────────────────────────────────────
    def test_c_finish_save_waits_then_idle(self):
        rid = 'save_wait_c'
        self._to_recording(rid)
        self.fake.delay_s = 3.0
        res = self._trigger('ui.finish')
        assert res.accepted
        assert self._wait_state('TEACH_MANUAL', 'FINISH')
        res = self._trigger('ui.save')
        assert res.accepted, f'「保存して終了」が拒否された: {res.reject_reason_key}'
        assert self._wait_state('TEACH_MANUAL', 'SAVING_EXIT')
        assert self._stays('TEACH_MANUAL', 'SAVING_EXIT', 1.5), \
            f'「保存して終了」が書き出しを待たずに抜けた: {self._cur()}'
        assert self._wait_state('IDLE', 'NONE', timeout=10.0)
        assert os.path.exists(self._route_json(rid))

    def test_c2_finish_save_without_map_stays_saved_with_warning(self):
        rid = 'save_wait_c2'
        self._to_recording(rid)
        self.fake.write_files = False        # pgm/yaml を作らない（地図の画像を残せない）
        assert self._trigger('ui.finish').accepted
        assert self._wait_state('TEACH_MANUAL', 'FINISH')
        assert self._trigger('ui.save').accepted
        assert self._wait_state('TEACH_MANUAL', 'SAVED', timeout=10.0), \
            f'地図の画像が無いのに IDLE へ抜けた／止まった: {self._cur()}'
        assert self._stays('TEACH_MANUAL', 'SAVED', 1.0), '警告を見せずに抜けた'
        self._spin(0.6)
        assert os.path.exists(self._route_json(rid)), '経路は保存できているはず'
        assert self._status_history[-1].map_save_failed is True, \
            'map_save_failed が /route/status に載っていない'
        # 次の試験のため、IDLE へ戻す。
        assert self._trigger('ui.finish').accepted
        assert self._wait_state('IDLE', 'NONE')

    # ── d ────────────────────────────────────────────────
    def _break_routes_dir(self):
        """保存先をファイルにして書けなくする（root で走るので権限では失敗しない）。"""
        self._saved_dir = ROUTES_DIR + '.real'
        os.rename(ROUTES_DIR, self._saved_dir)
        with open(ROUTES_DIR, 'w') as f:
            f.write('not a directory')

    def _fix_routes_dir(self):
        if os.path.isfile(ROUTES_DIR):
            os.remove(ROUTES_DIR)
        if os.path.isdir(self._saved_dir):
            os.rename(self._saved_dir, ROUTES_DIR)

    def test_d_write_failure_returns_with_record_and_can_retry(self):
        rid = 'save_wait_d'
        points = self._to_recording(rid)
        self._break_routes_dir()
        try:
            res = self._trigger('ui.save')
            assert res.accepted
            # 保存できていないのに SAVED にしない。SAVING から PAUSE へ戻る。
            assert self._wait_state('TEACH_MANUAL', 'PAUSE', timeout=10.0), \
                f'書き出しに失敗したのに PAUSE へ戻らない: {self._cur()}'
            assert self._points() >= points, '失敗で記録が消えた'
        finally:
            self._fix_routes_dir()
        # 直して保存し直すと成功する（記録は閉じていない）。
        assert self._trigger('ui.save').accepted
        assert self._wait_state('TEACH_MANUAL', 'SAVED', timeout=10.0), \
            f'保存し直しても SAVED にならない: {self._cur()}'
        assert os.path.exists(self._route_json(rid))

    def test_d2_write_failure_in_saving_exit_returns_to_finish(self):
        rid = 'save_wait_d2'
        points = self._to_recording(rid)
        assert self._trigger('ui.finish').accepted
        assert self._wait_state('TEACH_MANUAL', 'FINISH')
        since0 = self._state_history[-1].since
        n_eff = len(self._effects)
        self._break_routes_dir()
        try:
            assert self._trigger('ui.save').accepted
            # 失敗すると FINISH に入り直す（SAVING_EXIT は一瞬で見えないことがある）。
            # 入り直した証拠は guide（teach_save_failed）と since の変化。IDLE へは行かない。
            deadline = time.time() + 10.0
            while time.time() < deadline:
                self._spin(0.2)
                keys = [json.loads(e.args_json).get('key') for e in self._effects[n_eff:]
                        if e.name == 'guide']
                if 'teach_save_failed' in keys:
                    break
            assert 'teach_save_failed' in keys, f'失敗の案内が出ていない: {keys}'
            self._spin(1.0)
            last = self._state_history[-1]
            assert (last.mode, last.state) == ('TEACH_MANUAL', 'FINISH'), \
                f'失敗したのに FINISH へ戻らない（IDLE へ抜けた?）: {self._cur()}'
            assert (last.since.sec, last.since.nanosec) != (since0.sec, since0.nanosec), \
                '「保存して終了」で FINISH に入り直していない（since が同じ）'
            assert self._cur() == ('TEACH_MANUAL', 'FINISH'), \
                f'失敗したのに FINISH へ戻らない（IDLE へ抜けた?）: {self._cur()}'
            assert self._points() >= points, '失敗で記録が消えた'
        finally:
            self._fix_routes_dir()
        assert self._trigger('ui.save').accepted
        assert self._wait_state('IDLE', 'NONE', timeout=10.0), \
            f'保存し直しても IDLE へ抜けない: {self._cur()}'
        assert os.path.exists(self._route_json(rid))

    # ── e ────────────────────────────────────────────────
    def test_e_saving_rejects_jog_and_run(self):
        rid = 'save_wait_e'
        self._to_recording(rid)
        self.fake.delay_s = 3.0
        assert self._trigger('ui.save').accepted
        assert self._wait_state('TEACH_MANUAL', 'SAVING')
        for trig in ('ui.jog.hold', 'ui.run'):
            res = self._trigger(trig)
            assert not res.accepted and res.reject_reason_key == 'teach_saving', \
                f'{trig}: 保存中に受けた/理由が違う: {res.accepted} {res.reject_reason_key}'
            assert self._cur() == ('TEACH_MANUAL', 'SAVING'), \
                f'{trig}: 拒否したのに状態が変わった: {self._cur()}'
        assert self._wait_state('TEACH_MANUAL', 'SAVED', timeout=10.0)
        # 次の試験のため、IDLE へ戻す。
        assert self._trigger('ui.finish').accepted
        assert self._wait_state('IDLE', 'NONE')

    # ── f ────────────────────────────────────────────────
    def test_f_result_while_estop_is_redelivered_after_return(self):
        rid = 'save_wait_f'
        self._to_recording(rid)
        self.fake.delay_s = 3.0
        calls0 = self.fake.save_done
        assert self._trigger('ui.save').accepted
        assert self._wait_state('TEACH_MANUAL', 'SAVING')
        self.pub_ui_estop.publish(Bool(data=True))
        assert self._wait_state('ESTOP', 'NONE'), 'ESTOP に入らない'
        # 押している間に書き出しが終わる（結果の事象は ESTOP 中の FSM には届かない）。
        # 経路の JSON は地図の保存より先にできるので、代役の応答が済んだことで終わりを見る。
        deadline = time.time() + 10.0
        while time.time() < deadline and self.fake.save_done == calls0:
            self._spin(0.2)
        assert self.fake.save_done > calls0, '非常停止中も書き出しは続くはず'
        assert os.path.exists(self._route_json(rid))
        self._spin(1.5)
        assert self._cur() == ('ESTOP', 'NONE')
        self.pub_ui_estop.publish(Bool(data=False))
        self._spin(0.5)
        res = self._trigger('ui.resume_yes')
        assert res.accepted, f'「戻る」が拒否された: {res.reject_reason_key}'
        # 押下前の状態 SAVING へ戻り、出し直された結果で SAVED になる。
        assert self._wait_state('TEACH_MANUAL', 'SAVED', timeout=10.0), \
            f'戻っても結果が届かず SAVING に閉じ込められた: {self._cur()}'
        assert self._trigger('ui.finish').accepted
        assert self._wait_state('IDLE', 'NONE')

    # ── g〜j: W-4 の経路名（ask_save_if_unsaved の route_id）の出どころ ──────
    # state_manager は教示で選んだ経路 id を持ち、ask_save_if_unsaved に route_id として添える。
    # 保存の失敗では残し（FINISH の W-4 に経路名が出る）、保存の成功か破棄で空に戻す。
    # 観測点は /system/effect（depth 10）。操作の直前までの件数を覚え、その操作で出た effect だけを見る。
    def _ask_save_args(self, n0: int, timeout: float = 5.0):
        """n0 件目以降に届いた最初の ask_save_if_unsaved の args（届かなければ試験を落とす）。"""
        deadline = time.time() + timeout
        while time.time() < deadline:
            self._spin(0.1)
            for e in self._effects[n0:]:
                if e.name == 'ask_save_if_unsaved':
                    return json.loads(e.args_json or '{}')
        self.fail('ask_save_if_unsaved の effect が届かない')

    def test_g_failed_save_keeps_route_id_for_w4(self):
        rid = 'save_wait_g'
        self._to_recording(rid)
        self._break_routes_dir()
        try:
            assert self._trigger('ui.save').accepted
            assert self._wait_state('TEACH_MANUAL', 'PAUSE', timeout=10.0), self._cur()
            n0 = len(self._effects)
            assert self._trigger('ui.finish').accepted
            assert self._wait_state('TEACH_MANUAL', 'FINISH')
            args = self._ask_save_args(n0)
            assert args.get('route_id') == rid, \
                f'保存に失敗したのに W-4 の経路名が消えた: {args}'
        finally:
            self._fix_routes_dir()
        assert self._trigger('ui.save').accepted
        assert self._wait_state('IDLE', 'NONE', timeout=10.0), self._cur()
        assert os.path.exists(self._route_json(rid))

    def test_h_saved_clears_route_id(self):
        rid = 'save_wait_h'
        self._to_recording(rid)
        assert self._trigger('ui.save').accepted
        assert self._wait_state('TEACH_MANUAL', 'SAVED', timeout=10.0), self._cur()
        n0 = len(self._effects)
        assert self._trigger('ui.finish').accepted
        args = self._ask_save_args(n0)
        assert 'route_id' not in args, f'保存済みなのに古い経路名が出る: {args}'
        assert self._wait_state('IDLE', 'NONE')

    def test_i_saved_no_map_clears_route_id(self):
        rid = 'save_wait_i'
        self._to_recording(rid)
        self.fake.write_files = False
        assert self._trigger('ui.save').accepted
        assert self._wait_state('TEACH_MANUAL', 'SAVED', timeout=10.0), self._cur()
        self._spin(0.5)
        assert self._status_history[-1].map_save_failed is True
        n0 = len(self._effects)
        assert self._trigger('ui.finish').accepted
        args = self._ask_save_args(n0)
        assert 'route_id' not in args, f'地図なしの保存済みで古い経路名が出る: {args}'
        assert self._wait_state('IDLE', 'NONE')

    def test_j_save_exit_then_next_teach_has_no_stale_route_id(self):
        rid = 'save_wait_j'
        self._to_recording(rid)
        assert self._trigger('ui.finish').accepted
        assert self._wait_state('TEACH_MANUAL', 'FINISH')
        assert self._trigger('ui.save').accepted
        assert self._wait_state('IDLE', 'NONE', timeout=10.0), self._cur()
        # 次の教示に入るだけ（経路は選ばない）。ROUTE_SEL の「終了」は C-08 を通る。
        res = self._trigger('ui.enter_mode', {'mode': 'TEACH_MANUAL'})
        assert res.accepted, res.reject_reason_key
        assert self._wait_state('TEACH_MANUAL', 'ROUTE_SEL')
        n0 = len(self._effects)
        assert self._trigger('ui.finish').accepted
        args = self._ask_save_args(n0)
        assert 'route_id' not in args, f'保存して終了のあと古い経路名が出る: {args}'
        assert self._wait_state('IDLE', 'NONE')

    def test_k_record_broken_idle_save_clears_route_id(self):
        """記録の連続性切れで IDLE へ抜けたあと、IDLE の W-4「保存」（finalize_route）。
        route_recorder は教示系以外では結果の事象を返さないので、受理の時点で経路名を空にする。"""
        rid = 'save_wait_k'
        self._to_recording(rid)
        n0 = len(self._effects)
        self._publish_event('evt.record_broken')
        assert self._wait_state('IDLE', 'NONE'), f'record_broken で IDLE へ抜けない: {self._cur()}'
        deadline = time.time() + 5.0
        asks = []
        while time.time() < deadline and not asks:
            self._spin(0.1)
            asks = [e for e in self._effects[n0:] if e.name == 'ask_save']
        assert asks, 'ask_save の effect が届かない'
        assert json.loads(asks[0].args_json or '{}').get('route_id') == rid, \
            f'ask_save に経路名が載らない: {asks[0].args_json}'
        assert self._trigger('ui.save').accepted      # T-IDLE-01（IDLE の W-4「保存」）
        deadline = time.time() + 10.0
        while time.time() < deadline and not os.path.exists(self._route_json(rid)):
            self._spin(0.2)
        assert os.path.exists(self._route_json(rid)), 'IDLE の「保存」で経路ファイルができない'
        res = self._trigger('ui.enter_mode', {'mode': 'TEACH_MANUAL'})
        assert res.accepted, res.reject_reason_key
        assert self._wait_state('TEACH_MANUAL', 'ROUTE_SEL')
        n1 = len(self._effects)
        assert self._trigger('ui.finish').accepted
        args = self._ask_save_args(n1)
        assert 'route_id' not in args, f'IDLE で保存したのに古い経路名が出る: {args}'
        assert self._wait_state('IDLE', 'NONE')
