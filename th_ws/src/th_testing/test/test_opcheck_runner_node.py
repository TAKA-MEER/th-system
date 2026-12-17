"""
test_opcheck_runner_node.py
============================
WP-MAINT-01 §4-2 — opcheck_runner ノードの振る舞い試験（Docker launch テスト）。

`th_maintenance/check_core.py` の純粋関数は test_opcheck_core.py が縛るが、
ここでは「本番の経路」（/system/state を見て OPCHECK のときだけ動く・
MOTOR のデッドマン・/system/event への evt.check_result 発行）が実際に
配線されているかを、ノードを実際に起動して確かめる（お手本は
test_runaway_freshness_node.py / test_localization_mode_gate_node.py。
ソースの文字列検査だけでは配線の欠落がすり抜けるため）。

state_manager は起動しない。opcheck_runner は `/system/state` を見て
mode==OPCHECK のときだけ動く「ノード側でも二重に確認」の実装なので、
テスト側が `/system/state`（TRANSIENT_LOCAL・state_manager と同じ QoS）を
直接出せば FSM 無しで全項目を操作できる（brief §3 の要件そのもの）。

検証する4点（brief §4-2）:
  a. OPCHECK 以外のモードでは /opcheck/run_item を受け付けない・
     /cmd_vel_behavior に何も出さない
  b. MOTOR: 「押している」を送っている間は /cmd_vel_behavior に v_check の
     指令が出て、送るのをやめたら opcheck_deadman_timeout_s 以内に 0 になる
  c. MOTOR: 偽の /esp32/wheel_cmd_speed・/esp32/wheel_feedback を流し、
     符号逆で evt.check_result が NG になる
  d. OPCHECK を抜けたら（/system/state を IDLE に）即座に指令が 0 になる

変異チェック（WP-MAINT-01 §4-3。実装管理担当が別途 opcheck_runner.py を
一時的に壊して実行する）:
  ① デッドマンの途絶判定を消す → test_b_motor_hold_and_deadman_release が赤
  ② OPCHECK 以外でも動くようにする → test_a_rejects_outside_opcheck が赤
  ③ judge_motor の符号判定を消す → test_c_motor_sign_mismatch_emits_ng が赤

2026-09-25 追加（実装管理担当の穴指摘 §1-3。opcheck_runner_gates ブランチ）:
  e/f. 実行中の項目が MOTOR のとき以外は /opcheck/motor_hold を送っても
       /cmd_vel_behavior に一切出ない（LIST 一覧中・ESTOP 項目中）
  g. NG のあと FSM が送る record_result effect（state_manager は本テストでは
     起動しないため直接 /system/effect に publish して模擬する）で項目が閉じ、
     別の項目を開始できる
  h. 最終判定（OK/NG/WARN）のあと、次の項目が始まるまで /opcheck/status が
     UNKNOWN に戻らない
  i. MOTOR で最終判定（evt.check_result）を出した直後、record_result が
     届く前（＝self._item がまだ "MOTOR" のまま）でも motor_hold は無視する
     （実装管理担当の決定・残存 window を塞ぐ追加修正）

 追加の変異チェック:
   ④ _on_motor_hold() と _sync_command() 両方の「項目が MOTOR か」の判定を
      消す → test_e_motor_hold_ignored_in_list / test_f_motor_hold_ignored_during_estop_item
      が赤
   ⑤ _on_effect() の record_result 受信時の _close_item() 呼び出しを消す →
      test_g_record_result_effect_closes_item_for_next_check が赤
   ⑥ _on_motor_hold() / _sync_command() の self._final_sent 判定を消す →
      test_i_motor_hold_ignored_after_final_verdict_before_record_result が赤

 2026-10-05 追加（1b-8・SG-B4。ESTOP 項目の確定タイミング）:
   m. 離→押→離で OK。押した時点では確定しない
   n. 押したまま離さないと NG(stuck_release) で確定する
 2026-10-05 追加（1b-8・SG-B5。IMU NG の行き先）:
   o. IMU の NG は next_screen=imu_calib のまま（repair 書き換え禁止）
 2026-10-05 追加（brief-a13・SG-A13。MOTOR は 4 方向すべてで OK）:
   p. 前進だけで離しても確定しない（UNKNOWN のまま）
   q. 4 方向とも正常で初めて OK（3 方向まで確定しない）
   r. 左右入れ替えは前進が通って旋回で NG（理由に LEFT を含む）
   s. 1 方向だけ符号逆なら即 NG（理由に BACK を含む）

 追加の変異チェック:
   ⑦ _note_estop() の初回 return／_update_estop_verdict() の確定条件を外して
      押下時に確定するように戻す → test_m_estop_press_then_release_ok が赤
   ⑧ _estop_tick() の押し続け NG を消す →
      test_n_estop_stuck_pressed_emits_ng が赤
   ⑨ _publish_final() の IMU NG→repair 書き換えを戻す →
      test_o_imu_ng_routes_to_imu_calib が赤
   ⑩ _maybe_finalize_motor() を最初の解放で確定する元に戻す →
      test_p/q/r が赤
   ⑪ 方向集計から 1 方向（RIGHT）を落とす → test_q が赤（3 方向で確定する）
   ⑫ 旋回（LEFT/RIGHT）の符号比較を外す（常に OK 扱い）→ test_r が赤
"""
import json
import math
import os
import time
import unittest

import pytest
import rclpy
from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
                       QoSReliabilityPolicy, qos_profile_sensor_data)

import launch
import launch_ros.actions
import launch_testing
import launch_testing.actions

from geometry_msgs.msg import Twist
from sensor_msgs.msg import Imu, LaserScan
from std_msgs.msg import Bool, String, UInt8
from th_system_msgs.msg import (CheckStatus, StateEffect, StateEvent,
                                SystemState, WheelFeedback)
from th_system_msgs.srv import RunCheck


# テストを速く安定させるための短縮値。既定値（registry.yaml）とは別に
# launch の parameters= で上書きする（test_state_manager_node.py の
# JOG_LEASE_MS と同じやり方）。
DEADMAN_S = 0.4
V_CHECK = 0.05
MOTOR_DEADBAND = 0.02
MOTOR_FOLLOW_MIN_RATIO = 0.5

# state_manager.py の state_qos と同じ（depth 1・RELIABLE・TRANSIENT_LOCAL・
# KEEP_LAST）。opcheck_runner の /system/state 購読もこれに合わせてある
# （合わせないと1件も届かない。CLAUDE.md の既知の罠）。
_STATE_QOS = QoSProfile(
    depth=1,
    reliability=QoSReliabilityPolicy.RELIABLE,
    durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
    history=QoSHistoryPolicy.KEEP_LAST)


# 本番の bringup と同じ生成 yaml を先に読ませ、上の短縮値は dict で後から
# 上書きする。2026-10-02 に生成 yaml の scan_stale_ms（整数）と宣言（実数）の
# 型ずれで本番だけ起動に失敗していたのに、dict だけ渡すこの試験は緑のままだった。
_WS_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..'))


def _generated_yaml(node: str) -> str:
    for d in (os.environ.get('TH_GENERATED_DIR', ''), '/root/th_data/generated',
              os.path.join(_WS_ROOT, 'data', 'generated')):
        path = os.path.join(d, f'{node}.yaml') if d else ''
        if path and os.path.exists(path):
            return path
    raise FileNotFoundError(f'生成 yaml {node}.yaml が見つからない')


@pytest.mark.launch_test
def generate_test_description():
    opcheck_runner = launch_ros.actions.Node(
        package='th_maintenance',
        executable='opcheck_runner.py',
        name='opcheck_runner',
        parameters=[_generated_yaml('opcheck_runner'), {
            'opcheck_deadman_timeout_s': DEADMAN_S,
            'v_check': V_CHECK,
            'motor_deadband_mps': MOTOR_DEADBAND,
            'motor_follow_min_ratio': MOTOR_FOLLOW_MIN_RATIO,
            # j 用の死角マスク（実角度）。a〜i は LIDAR 項目を使わないので
            # 影響しない
            'blind_angle_ranges': [10.0, 20.0, 100.0, 110.0,
                                   190.0, 200.0, 280.0, 290.0],
            'opcheck_blind_near_m': 0.45,
        }],
        output='screen',
    )
    return launch.LaunchDescription([
        opcheck_runner,
        launch_testing.actions.ReadyToTest(),
    ]), {'opcheck_runner': opcheck_runner}


class TestOpcheckRunnerNode(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        rclpy.init()

    @classmethod
    def tearDownClass(cls):
        rclpy.shutdown()

    def setUp(self):
        self.node = rclpy.create_node('test_opcheck_runner_client')

        self._cmd: list[Twist] = []
        self.node.create_subscription(
            Twist, '/cmd_vel_behavior', self._cmd.append, 10)
        self._status: list[CheckStatus] = []
        self.node.create_subscription(
            CheckStatus, '/opcheck/status', self._status.append, 10)
        self._events: list[StateEvent] = []
        self.node.create_subscription(
            StateEvent, '/system/event', self._events.append, 10)

        self.pub_state = self.node.create_publisher(
            SystemState, '/system/state', _STATE_QOS)
        self.pub_hold = self.node.create_publisher(
            String, '/opcheck/motor_hold', 10)
        self.pub_estop_hw = self.node.create_publisher(
            Bool, '/safety/estop_hw', 10)
        self.pub_imu = self.node.create_publisher(
            Imu, '/esp32/imu_data', 10)
        self.pub_imu_calib = self.node.create_publisher(
            UInt8, '/esp32/imu_calib_status', 10)
        # state_manager が実際に送る effect（record_result 等）を模擬するための
        # publisher。本テストでは state_manager を起動しないため、FSM が
        # T-OPC-02/03 で送る record_result を直接 /system/effect に流す。
        self.pub_effect = self.node.create_publisher(
            StateEffect, '/system/effect', 10)
        self.pub_wheel_cmd = self.node.create_publisher(
            WheelFeedback, '/esp32/wheel_cmd_speed', 10)
        self.pub_wheel_fb = self.node.create_publisher(
            WheelFeedback, '/esp32/wheel_feedback', 10)
        self.pub_scan = self.node.create_publisher(
            LaserScan, '/scan', qos_profile_sensor_data)

        self.cli_run = self.node.create_client(RunCheck, '/opcheck/run_item')
        assert self.cli_run.wait_for_service(timeout_sec=5.0), \
            'opcheck_runner が起動していない'

        # 前のテストの残留状態を消す（mode を OPCHECK 以外にすると opcheck_runner
        # は _on_state() で実行中の項目を自動中断・停止する。test_state_manager_node
        # の _reset_to_idle() と同じ考え方）。
        self._set_mode('IDLE', 'NONE')
        self._publish_hold('NONE')
        self._cmd.clear()
        self._status.clear()
        self._events.clear()

    def tearDown(self):
        self.node.destroy_node()

    # ── ヘルパー ──────────────────────────────────────────────
    def _spin(self, duration: float = 0.1):
        deadline = time.time() + duration
        while time.time() < deadline:
            rclpy.spin_once(self.node, timeout_sec=0.05)

    def _set_mode(self, mode: str, state: str = 'LIST'):
        msg = SystemState()
        msg.header.stamp = self.node.get_clock().now().to_msg()
        msg.mode = mode
        msg.state = state
        self.pub_state.publish(msg)
        self._spin(0.2)

    def _run_item(self, item: str):
        req = RunCheck.Request()
        req.item = item
        future = self.cli_run.call_async(req)
        rclpy.spin_until_future_complete(self.node, future, timeout_sec=3.0)
        return future.result()

    def _publish_hold(self, value: str):
        self.pub_hold.publish(String(data=value))
        self._spin(0.1)

    def _publish_estop(self, pressed: bool):
        self.pub_estop_hw.publish(Bool(data=pressed))
        self._spin(0.15)

    def _estop_events(self):
        return [e for e in self._events
                if e.event == 'evt.check_result'
                and json.loads(e.arg_json).get('item') == 'ESTOP']

    def _motor_events(self):
        return [e for e in self._events
                if e.event == 'evt.check_result'
                and json.loads(e.arg_json).get('item') == 'MOTOR']

    # 方向ごとの指令（差動。LEFT/RIGHT は超信地旋回）。
    _DIR_CMDS = {
        'FORWARD': (V_CHECK, V_CHECK),
        'BACK': (-V_CHECK, -V_CHECK),
        'LEFT': (-V_CHECK, V_CHECK),
        'RIGHT': (V_CHECK, -V_CHECK),
    }

    def _motor_dir_ok(self, direction: str, swap: bool = False, repeats: int = 2):
        """1 方向を正常に実施する（離すまで）。swap=True で左右の実測を入れ替える。"""
        cmd_l, cmd_r = self._DIR_CMDS[direction]
        meas_l, meas_r = (cmd_r, cmd_l) if swap else (cmd_l, cmd_r)
        self._publish_hold(direction)
        for _ in range(repeats):
            self._publish_wheel(cmd_l=cmd_l, cmd_r=cmd_r,
                                meas_l=meas_l, meas_r=meas_r)
        self._publish_hold('NONE')

    def _publish_wheel(self, cmd_l: float, cmd_r: float, meas_l: float, meas_r: float):
        cmd = WheelFeedback()
        cmd.header.stamp = self.node.get_clock().now().to_msg()
        cmd.left_speed = cmd_l
        cmd.right_speed = cmd_r
        self.pub_wheel_cmd.publish(cmd)
        fb = WheelFeedback()
        fb.header.stamp = self.node.get_clock().now().to_msg()
        fb.left_speed = meas_l
        fb.right_speed = meas_r
        self.pub_wheel_fb.publish(fb)
        self._spin(0.05)

    def _publish_effect(self, name: str, args: dict, dest: str = 'opcheck_runner'):
        eff = StateEffect()
        eff.header.stamp = self.node.get_clock().now().to_msg()
        eff.dest = dest
        eff.name = name
        eff.args_json = json.dumps(args)
        self.pub_effect.publish(eff)
        self._spin(0.15)

    def _wait_for_event(self, event: str, timeout: float = 3.0):
        deadline = time.time() + timeout
        while time.time() < deadline:
            self._spin(0.05)
            hit = [e for e in self._events if e.event == event]
            if hit:
                return hit
        return []

    # ════════════════════════════════════════════════════════
    # a. OPCHECK 以外のモードでは動かない
    # ════════════════════════════════════════════════════════
    def test_a_rejects_outside_opcheck(self):
        self._set_mode('IDLE', 'NONE')
        res = self._run_item('MOTOR')
        assert res.started is False, \
            'OPCHECK 以外のモードで /opcheck/run_item が受理された（②の標的）'

        self._cmd.clear()
        self._publish_hold('FORWARD')
        self._spin(DEADMAN_S + 0.2)
        assert not self._cmd, \
            'OPCHECK 以外のモードで /cmd_vel_behavior に指令が出た（②の標的）'
        self._publish_hold('NONE')

    # ════════════════════════════════════════════════════════
    # b. MOTOR: 押している間だけ動く。デッドマンで自動停止する
    # ════════════════════════════════════════════════════════
    def test_b_motor_hold_and_deadman_release(self):
        self._set_mode('OPCHECK', 'LIST')
        res = self._run_item('MOTOR')
        assert res.started, res.message

        self._cmd.clear()
        self._publish_hold('FORWARD')
        # デッドマン窓の内側（押し続けている状態を模擬）: v_check の指令が出る。
        self._spin(DEADMAN_S * 0.5)
        assert self._cmd, '押下中に /cmd_vel_behavior へ何も出なかった'
        last = self._cmd[-1]
        assert abs(last.linear.x - V_CHECK) < 1e-6, \
            f'FORWARD 中の指令が v_check と違う: {last.linear.x}'

        # 送るのをやめる（画面が離れた/途絶した想定）。deadman_timeout を
        # 超えた時点で 0 になっているはず（①の標的）。
        self._cmd.clear()
        self._spin(DEADMAN_S + 0.3)
        assert self._cmd, 'デッドマン経過後に /cmd_vel_behavior へ停止指令が出なかった'
        assert abs(self._cmd[-1].linear.x) < 1e-9 and abs(self._cmd[-1].angular.z) < 1e-9, \
            f'デッドマン経過後も指令が 0 になっていない: {self._cmd[-1]}'

    # ════════════════════════════════════════════════════════
    # c. MOTOR: 符号逆で evt.check_result が NG になる
    # ════════════════════════════════════════════════════════
    def test_c_motor_sign_mismatch_emits_ng(self):
        self._set_mode('OPCHECK', 'LIST')
        res = self._run_item('MOTOR')
        assert res.started, res.message

        self._events.clear()
        self._publish_hold('FORWARD')
        # 指令は前進（cmd_l/cmd_r 正）なのに、左だけ実測が逆符号（③の標的:
        # judge_motor の符号判定が無いと OK になってしまう）。
        self._publish_wheel(cmd_l=V_CHECK, cmd_r=V_CHECK,
                            meas_l=-V_CHECK, meas_r=V_CHECK)
        self._publish_hold('NONE')  # 離した扱いで即時に判定を確定させる

        hits = self._wait_for_event('evt.check_result', timeout=3.0)
        assert hits, 'evt.check_result が一度も出なかった'
        args = json.loads(hits[-1].arg_json)
        assert args.get('item') == 'MOTOR'
        assert args.get('result') == 'NG', \
            f'符号逆なのに NG にならなかった: {args}（③の標的）'

    # ════════════════════════════════════════════════════════
    # d. OPCHECK を抜けたら即座に指令が 0 になる
    # ════════════════════════════════════════════════════════
    def test_d_leaving_opcheck_halts_immediately(self):
        self._set_mode('OPCHECK', 'LIST')
        res = self._run_item('MOTOR')
        assert res.started, res.message

        self._publish_hold('FORWARD')
        self._spin(DEADMAN_S * 0.3)
        assert self._cmd and abs(self._cmd[-1].linear.x - V_CHECK) < 1e-6, \
            '押下中に v_check の指令が出ていない（前提が崩れている）'

        self._cmd.clear()
        self._set_mode('IDLE', 'NONE')
        assert self._cmd, 'OPCHECK を抜けても /cmd_vel_behavior に停止指令が出なかった'
        assert abs(self._cmd[-1].linear.x) < 1e-9 and abs(self._cmd[-1].angular.z) < 1e-9, \
            f'OPCHECK を抜けた直後の指令が 0 になっていない: {self._cmd[-1]}'
        self._publish_hold('NONE')

    # ════════════════════════════════════════════════════════
    # e. LIST 一覧中（実行中の項目が無い）は motor_hold を無視する
    # ════════════════════════════════════════════════════════
    def test_e_motor_hold_ignored_in_list(self):
        """実行中の項目が無い（LIST）のに /opcheck/motor_hold を送り続けても
        /cmd_vel_behavior に一度も出ない（①の標的: 修正前は項目を見ていな
        かったため OPCHECK モードでさえあれば動いてしまっていた）。"""
        self._set_mode('OPCHECK', 'LIST')
        self._cmd.clear()

        deadline = time.time() + DEADMAN_S * 2.0
        while time.time() < deadline:
            self._publish_hold('FORWARD')
            self._spin(0.05)
        self._publish_hold('NONE')

        assert not self._cmd, \
            f'項目未実行（LIST）なのに /cmd_vel_behavior に出た（①の標的）: {self._cmd}'

    # ════════════════════════════════════════════════════════
    # f. ESTOP 項目の実行中は motor_hold を無視する
    # ════════════════════════════════════════════════════════
    def test_f_motor_hold_ignored_during_estop_item(self):
        """ESTOP 項目の実行中に motor_hold(FORWARD) を送り続けても
        /cmd_vel_behavior に一度も出ない（①の標的）。"""
        self._set_mode('OPCHECK', 'LIST')
        res = self._run_item('ESTOP')
        assert res.started, res.message

        self._cmd.clear()
        deadline = time.time() + DEADMAN_S * 2.0
        while time.time() < deadline:
            self._publish_hold('FORWARD')
            self._spin(0.05)
        self._publish_hold('NONE')

        assert not self._cmd, \
            f'ESTOP 項目中なのに /cmd_vel_behavior に出た（①の標的）: {self._cmd}'

    # ════════════════════════════════════════════════════════
    # g. record_result effect（T-OPC-02/03 が送る）で項目が閉じ、
    #    別の項目を開始できる
    # ════════════════════════════════════════════════════════
    def test_g_record_result_effect_closes_item_for_next_check(self):
        """MOTOR で NG を出したあと、state_manager が送る record_result effect
        で項目が閉じ、別項目（IMU）を開始できる（②の標的: 修正前は T-OPC-02/03
        に record_result effect が無く、self._item が残ったまま以後すべての
        run_item が拒否され続けた）。"""
        self._set_mode('OPCHECK', 'LIST')
        res = self._run_item('MOTOR')
        assert res.started, res.message

        self._events.clear()
        self._publish_hold('FORWARD')
        self._publish_wheel(cmd_l=V_CHECK, cmd_r=V_CHECK,
                            meas_l=-V_CHECK, meas_r=V_CHECK)
        self._publish_hold('NONE')
        hits = self._wait_for_event('evt.check_result', timeout=3.0)
        assert hits, 'evt.check_result が出なかった（前提が崩れている）'
        args = json.loads(hits[-1].arg_json)
        assert args.get('item') == 'MOTOR' and args.get('result') == 'NG', args

        # record_result が届く前は、まだ MOTOR が実行中扱いのまま。
        res = self._run_item('IMU')
        assert res.started is False, \
            'record_result 前なのに別項目が受理された（前提が崩れている）'

        # 実運用では state_manager の T-OPC-03（NG・非校正）がこれを送る。
        self._publish_effect('record_result', {'item': 'MOTOR', 'result': 'NG'})

        res = self._run_item('IMU')
        assert res.started, \
            f'record_result のあとも別項目を開始できない（②の標的）: {res.message}'

    # ════════════════════════════════════════════════════════
    # h. 最終判定のあと /opcheck/status が UNKNOWN に戻らない
    # ════════════════════════════════════════════════════════
    def test_h_status_stays_final_after_verdict(self):
        """最終判定（OK/NG/WARN）が出たら、次の項目が始まるまで
        /opcheck/status が UNKNOWN に戻らない（③の標的: 修正前は
        _monitor_tick() が 10Hz で無条件に UNKNOWN を出し続けていた。
        さらに record_result で項目を閉じる _close_item() 自体も
        UNKNOWN を出していた）。"""
        self._set_mode('OPCHECK', 'LIST')
        res = self._run_item('MOTOR')
        assert res.started, res.message

        self._status.clear()
        # 4 方向とも符号一致・追従良好 → OK 判定になるはず
        # （brief-a13・SG-A13: 1 方向だけでは確定しない）。
        for direction in ('FORWARD', 'BACK', 'LEFT', 'RIGHT'):
            self._motor_dir_ok(direction)

        final_index = None
        deadline = time.time() + 3.0
        while time.time() < deadline and final_index is None:
            self._spin(0.05)
            for i, st in enumerate(self._status):
                if st.result != 'UNKNOWN':
                    final_index = i
                    break
        assert final_index is not None, '最終判定の CheckStatus が一度も出なかった'
        assert self._status[final_index].result == 'OK', \
            f'OK になるはずが {self._status[final_index]}'

        # monitor_tick は 10Hz なので、その数周期分待って UNKNOWN が
        # 再発しないことを確かめる。
        self._spin(0.6)
        after = self._status[final_index + 1:]
        assert not any(st.result == 'UNKNOWN' for st in after), \
            f'最終判定のあと UNKNOWN に戻った（③の標的）: {[s.result for s in after]}'

        # record_result effect で項目を閉じても UNKNOWN が出ないこと
        # （_close_item() 自体が UNKNOWN を出していた分もここで検出する）。
        self._publish_effect('record_result', {'item': 'MOTOR', 'result': 'OK'})
        self._spin(0.3)
        after2 = self._status[final_index + 1:]
        assert not any(st.result == 'UNKNOWN' for st in after2), (
            'record_result で項目を閉じたあと UNKNOWN が出た（③の標的・'
            f'_close_item()）: {[s.result for s in after2]}')

    # ════════════════════════════════════════════════════════
    # i. MOTOR の最終判定後・record_result 到着前の残存 window を塞ぐ
    #    （実装管理担当の決定・2026-09-25 追加）
    # ════════════════════════════════════════════════════════
    def test_i_motor_hold_ignored_after_final_verdict_before_record_result(self):
        """MOTOR で NG（符号逆）を出した直後、record_result effect が届く前
        （state_manager を起動しない本テストでは effect は一切来ない）に
        motor_hold(FORWARD) を送り続けても /cmd_vel_behavior に非ゼロが
        出ない。

        修正前は「実行中の項目が MOTOR か」だけをゲートにしていたため、
        evt.check_result を出したあと record_result が FSM から届いて
        項目が閉じるまでの間（ROS の配送遅延ぶん）は self._item がまだ
        "MOTOR" のままで、この短い window の間だけ FORWARD が通ってしまう
        穴が残っていた。
        """
        self._set_mode('OPCHECK', 'LIST')
        res = self._run_item('MOTOR')
        assert res.started, res.message

        self._events.clear()
        self._publish_hold('FORWARD')
        self._publish_wheel(cmd_l=V_CHECK, cmd_r=V_CHECK,
                            meas_l=-V_CHECK, meas_r=V_CHECK)
        self._publish_hold('NONE')
        hits = self._wait_for_event('evt.check_result', timeout=3.0)
        assert hits, '前提が崩れている: evt.check_result が出なかった'
        args = json.loads(hits[-1].arg_json)
        assert args.get('item') == 'MOTOR' and args.get('result') == 'NG', \
            f'前提が崩れている: MOTOR NG が出なかった: {args}'

        # record_result はここでは一切 publish しない
        # （state_manager を起動しない単体試験の想定どおり）。
        # この「最終判定は出たがまだ閉じていない」状態で FORWARD を送り続ける。
        self._cmd.clear()
        deadline = time.time() + DEADMAN_S * 2.0
        while time.time() < deadline:
            self._publish_hold('FORWARD')
            self._spin(0.05)
        self._publish_hold('NONE')

        assert not self._cmd, (
            'MOTOR の最終判定後・record_result 到着前なのに /cmd_vel_behavior '
            f'に出た（残存 window の標的）: {self._cmd}')

    # ── ヘルパー（j 用） ──────────────────────────────────
    # ════════════════════════════════════════════════════════
    # a2. 機器が無い項目でも判定が出る（2026-10-04）。出ないと項目から抜けられない。
    #     名前を a2 にして、/scan を流す j より先に走らせる（「一度も届かない」経路）。
    # ════════════════════════════════════════════════════════
    def test_a2_lidar_without_scan_emits_no_data(self):
        self._set_mode('OPCHECK', 'LIST')
        res = self._run_item('LIDAR')
        assert res.started, res.message
        hits = [e for e in self._wait_for_event('evt.check_result', timeout=6.0)
                if json.loads(e.arg_json).get('item') == 'LIDAR']
        assert hits, '/scan が一度も届かないのに LIDAR の判定が出ない（項目から抜けられない）'
        assert json.loads(hits[-1].arg_json).get('result') == 'NG'
        assert any(st.item == 'LIDAR' and st.result == 'NG' and st.detail == 'no_data'
                   for st in self._status), [(s.item, s.result, s.detail) for s in self._status]
        self._publish_effect('record_result', {'item': 'LIDAR', 'result': 'NG'})

    def test_k_estop_without_hw_emits_no_data(self):
        # このテストは /safety/estop_hw を一切出さない（ESP32 未接続と同じ）
        self._set_mode('OPCHECK', 'LIST')
        res = self._run_item('ESTOP')
        assert res.started, res.message
        hits = [e for e in self._wait_for_event('evt.check_result', timeout=6.0)
                if json.loads(e.arg_json).get('item') == 'ESTOP']
        assert hits, '/safety/estop_hw が届かないのに ESTOP の判定が出ない（項目から抜けられない）'
        assert json.loads(hits[-1].arg_json).get('result') == 'NG'
        self._publish_effect('record_result', {'item': 'ESTOP', 'result': 'NG'})

    # ════════════════════════════════════════════════════════
    # l. 別の項目へ切り替え（T-OPC-10: abort_check → start_monitor）。
    #    前の項目（MOTOR）の押下はもう効かない。
    # ════════════════════════════════════════════════════════
    def test_l_switch_item_by_abort_then_start(self):
        self._set_mode('OPCHECK', 'RUNNING_CHECK')
        self._publish_effect('start_monitor', {'item': 'MOTOR'})
        self._publish_effect('abort_check', {})
        self._publish_effect('start_monitor', {'item': 'IMU'})
        self._spin(0.3)
        assert any(st.item == 'IMU' for st in self._status), \
            f'切り替え後に IMU が始まっていない: {[(s.item, s.detail) for s in self._status]}'
        self._cmd.clear()
        self._publish_hold('FORWARD')
        self._spin(0.3)
        assert not any(abs(c.linear.x) > 0 for c in self._cmd), \
            '切り替え後も前の項目（MOTOR）の押下で指令が出た'
        self._publish_hold('NONE')

    def _publish_band_scan(self, person_m=None):
        # angle_min=-π（実機と同じ）の 360 ビームに、実角度 10..20° の
        # 近距離帯（=`blind_angle_ranges` どおり）を置く
        msg = LaserScan()
        msg.header.stamp = self.node.get_clock().now().to_msg()
        msg.header.frame_id = 'laser_link'
        msg.angle_min = -math.pi
        msg.angle_max = math.pi
        msg.angle_increment = 2.0 * math.pi / 360.0
        msg.range_min = 0.05
        msg.range_max = 12.0
        msg.ranges = [5.0] * 360
        for band in self._BANDS:
            i0 = int(round(band[0] + 180.0)) % 360
            for d in range(int(round(band[1] - band[0]))):
                msg.ranges[(i0 + d) % 360] = 0.3
        if person_m is not None:   # 死角の設定の外（実角度 60..80°）に人が立った
            for i in range(240, 260):
                msg.ranges[i] = person_m
        self.pub_scan.publish(msg)

    _BANDS = ((10.0, 20.0), (100.0, 110.0), (190.0, 200.0), (280.0, 290.0))

    def _publish_sparse_scan(self, offset_deg=0.0):
        """2026-11-10 T-14 の実機形: 各帯に 1 フレーム 3 本だけ近距離を置く。"""
        k = getattr(self, '_sparse_k', 0)
        self._sparse_k = k + 1
        msg = LaserScan()
        msg.header.stamp = self.node.get_clock().now().to_msg()
        msg.header.frame_id = 'laser_link'
        msg.angle_min = -math.pi
        msg.angle_max = math.pi
        msg.angle_increment = 2.0 * math.pi / 360.0
        msg.range_min = 0.05
        msg.range_max = 12.0
        msg.ranges = [5.0] * 360
        for b0, b1 in self._BANDS:
            i0 = int(round(b0 + offset_deg + 180.0))
            for j in range(3):
                msg.ranges[(i0 + (k * 3 + j) % 10) % 360] = 0.3
        self.pub_scan.publish(msg)

    def _drive_sparse_lidar(self, offset_deg, timeout=6.0):
        self._set_mode('OPCHECK', 'LIST')
        res = self._run_item('LIDAR')
        assert res.started, res.message
        self._events.clear()
        self._status.clear()
        deadline = time.time() + timeout
        while time.time() < deadline:
            self._publish_sparse_scan(offset_deg)
            self._spin(0.1)
            hits = [e for e in self._events
                    if e.event == 'evt.check_result'
                    and json.loads(e.arg_json).get('item') == 'LIDAR']
            if hits:
                return json.loads(hits[-1].arg_json)
        raise AssertionError('LIDAR 項目の evt.check_result が出なかった')

    # ════════════════════════════════════════════════════════
    # j. LIDAR: angle_min=-π でも実角度で比べる（本番の経路）
    # ════════════════════════════════════════════════════════
    def test_j_lidar_blind_compared_in_real_angles(self):
        """実角度どおりの帯なら LIDAR 項目が OK になる。

        ノード側で `angle_min` を渡し忘れる変異では推定帯が (190, 200) 扱いに
        なり `blind_mismatch` の NG が出る（＝この試験が赤になる）。
        """
        self._set_mode('OPCHECK', 'LIST')
        res = self._run_item('LIDAR')
        assert res.started, res.message

        self._events.clear()
        deadline = time.time() + 4.0
        hits = []
        while time.time() < deadline:
            self._publish_band_scan()
            self._spin(0.1)
            hits = [e for e in self._events
                    if e.event == 'evt.check_result'
                    and json.loads(e.arg_json).get('item') == 'LIDAR']
            if hits:
                break
        assert hits, 'LIDAR 項目の evt.check_result が出なかった'
        args = json.loads(hits[-1].arg_json)
        assert args.get('result') == 'OK', \
            f'実角度どおりの帯なのに LIDAR が OK にならなかった: {args}'

    def test_j2_sparse_bands_ok(self):
        """4 帯に 1 フレーム 3 本ずつ（実機 2026-11-10 と同じ疎さ）でも OK。"""
        args = self._drive_sparse_lidar(0.0)
        assert args.get('result') == 'OK', args

    def test_j3_sparse_shifted_10deg_is_ng(self):
        """マスクを 10° 外へずらすと NG。ノードが 1 フレームしか集めない変異では
        各帯が幅 5° 未満で消えて OK になり、この試験が赤くなる（T-14）。"""
        args = self._drive_sparse_lidar(10.0)
        assert args.get('result') == 'NG', args

    def _judge_lidar_with_person(self, person_m, timeout=6.0):
        self._set_mode('OPCHECK', 'LIST')
        res = self._run_item('LIDAR')
        assert res.started, res.message
        self._events.clear()
        self._status.clear()
        deadline = time.time() + timeout
        while time.time() < deadline:
            self._publish_band_scan(person_m)
            self._spin(0.1)
            hits = [e for e in self._events
                    if e.event == 'evt.check_result'
                    and json.loads(e.arg_json).get('item') == 'LIDAR']
            if hits:
                return json.loads(hits[-1].arg_json), [
                    st.detail for st in self._status if st.item == 'LIDAR']
        raise AssertionError('LIDAR 項目の evt.check_result が出なかった')

    def test_j4_person_within_near_range_is_ng(self):
        """死角の外 0.35 m に人が立つと、写り込みとして NG（#30）。"""
        args, details = self._judge_lidar_with_person(0.35)
        assert args.get('result') == 'NG', args
        assert 'blind_mismatch' in details, details

    def test_j5_person_outside_near_range_is_ok(self):
        """0.5 m なら写り込みとみなさない。ノードが `opcheck_blind_near_m` を渡さず
        校正の 0.6 m を使う変異で赤になる（#30）。"""
        args, details = self._judge_lidar_with_person(0.5)
        assert args.get('result') == 'OK', (args, details)

    # ════════════════════════════════════════════════════════
    # m. ESTOP: 離→押→離で OK。押した時点では確定しない（SG-B4）
    # ════════════════════════════════════════════════════════
    def test_m_estop_press_then_release_ok(self):
        """手順どおり「押す → 離す」と操作すると OK になる。

        本番の経路（ノードを起動し /safety/estop_hw に実メッセージを流す）。
        修正前は押した瞬間に NG(stuck_release) で確定して REPAIR へ移り、
        後から来る解除は誰も見ない（SG-B4 の標的: 下の early が NG で赤）。
        """
        self._set_mode('OPCHECK', 'LIST')
        res = self._run_item('ESTOP')
        assert res.started, res.message

        self._events.clear()
        self._status.clear()
        self._publish_estop(False)
        self._publish_estop(True)
        self._spin(0.6)
        early = self._estop_events()
        assert not early, \
            f'解除前に ESTOP の判定が確定した（SG-B4 の標的）: ' \
            f'{[e.arg_json for e in early]}'

        self._publish_estop(False)
        hits = [e for e in self._wait_for_event('evt.check_result', timeout=3.0)
                if json.loads(e.arg_json).get('item') == 'ESTOP']
        assert hits, '離→押→離なのに ESTOP の判定が出なかった'
        args = json.loads(hits[-1].arg_json)
        assert args.get('result') == 'OK', \
            f'離→押→離なのに OK にならなかった: {args}'
        self._publish_effect('record_result', {'item': 'ESTOP', 'result': 'OK'})

    # ════════════════════════════════════════════════════════
    # n. ESTOP: 押したまま離さないと NG(stuck_release)（SG-B4）
    # ════════════════════════════════════════════════════════
    def test_n_estop_stuck_pressed_emits_ng(self):
        """押したまま離さないと NG(stuck_release) で確定する。

        ストリームは生かしたまま pressed=True を送り続ける（途絶すると
        別経路の no_data になる）。押してすぐは確定せず、一定時間の押し続け
        で NG になる。修正前は押した瞬間に NG なので前半で赤になる。
        """
        self._set_mode('OPCHECK', 'LIST')
        res = self._run_item('ESTOP')
        assert res.started, res.message

        self._events.clear()
        self._status.clear()
        self._publish_estop(False)
        # 押し続け（5 秒は確定しないはず）。
        deadline = time.time() + 5.0
        while time.time() < deadline:
            self._publish_estop(True)
        early = self._estop_events()
        assert not early, \
            f'押してすぐに ESTOP の判定が確定した（SG-B4 の標的）: ' \
            f'{[e.arg_json for e in early]}'

        # 押し続けると NG(stuck_release) で確定する（30 s 押し続け＋余裕）。
        deadline = time.time() + 30.0
        hits = []
        while time.time() < deadline:
            self._publish_estop(True)
            hits = self._estop_events()
            if hits:
                break
        assert hits, '押したまま 30 s 経っても ESTOP の判定が出ない'
        args = json.loads(hits[-1].arg_json)
        assert args.get('result') == 'NG', \
            f'押したままなのに NG にならなかった: {args}'
        assert any(st.item == 'ESTOP' and st.result == 'NG'
                   and st.detail == 'stuck_release' for st in self._status), \
            [(s.item, s.result, s.detail) for s in self._status]
        self._publish_effect('record_result', {'item': 'ESTOP', 'result': 'NG'})

    # ════════════════════════════════════════════════════════
    # o. IMU: NG でも行き先は IMU 校正（repair 書き換えの禁止・SG-B5）
    # ════════════════════════════════════════════════════════
    def test_o_imu_ng_routes_to_imu_calib(self):
        """IMU の NG は next_screen=imu_calib のまま（repair に書き換えない）。

        spec（Spec-checks.md §2.3・§2.4 #3）と FSM（T-OPC-02・LIST＋校正導線）
        どおり。修正前は runner が NG を repair に書き換え、FSM は LIST に戻す
        ため故障診断にも校正にも行けなかった（SG-B5 の標的）。
        """
        self._set_mode('OPCHECK', 'LIST')
        res = self._run_item('IMU')
        assert res.started, res.message

        self._events.clear()
        self._status.clear()
        # 静止バイアス 0.5 rad/s（許容 0.2 超え）→ NG(bias_too_large)。
        deadline = time.time() + 4.0
        while time.time() < deadline:
            msg = Imu()
            msg.header.stamp = self.node.get_clock().now().to_msg()
            msg.angular_velocity.z = 0.5
            self.pub_imu.publish(msg)
            self._spin(0.05)

        hits = [e for e in self._events
                if e.event == 'evt.check_result'
                and json.loads(e.arg_json).get('item') == 'IMU']
        assert hits, 'IMU 項目の evt.check_result が出なかった'
        assert json.loads(hits[-1].arg_json).get('result') == 'NG', \
            f'バイアス過大なのに NG にならない: {hits[-1].arg_json}'
        assert any(st.item == 'IMU' and st.result == 'NG'
                   and st.next_screen == 'imu_calib' for st in self._status), \
            [(s.item, s.result, s.detail, s.next_screen) for s in self._status]
        self._publish_effect('record_result', {'item': 'IMU', 'result': 'NG'})

    # ════════════════════════════════════════════════════════
    # p. MOTOR: 前進だけで離しても確定しない（SG-A13）
    # ════════════════════════════════════════════════════════
    def test_p_forward_only_does_not_finalize(self):
        """前進だけ実施して離しても evt.check_result は出ない。

        修正前は最初の解放で確定（OK）する（SG-A13 の標的）。
        """
        self._set_mode('OPCHECK', 'LIST')
        res = self._run_item('MOTOR')
        assert res.started, res.message

        self._events.clear()
        self._status.clear()
        self._motor_dir_ok('FORWARD')
        self._spin(0.5)
        assert not self._motor_events(), \
            '前進だけで MOTOR の判定が確定した（SG-A13 の標的）'
        motor_status = [st for st in self._status if st.item == 'MOTOR']
        assert motor_status, '/opcheck/status に MOTOR が一度も出ない'
        assert motor_status[-1].result == 'UNKNOWN', \
            f'前進だけで最終判定になった: {motor_status[-1].result}'

    # ════════════════════════════════════════════════════════
    # q. MOTOR: 4 方向とも正常で初めて OK（SG-A13）
    # ════════════════════════════════════════════════════════
    def test_q_all_four_dirs_ok(self):
        """4 方向すべて正常に実施して初めて OK が確定する。"""
        self._set_mode('OPCHECK', 'LIST')
        res = self._run_item('MOTOR')
        assert res.started, res.message

        self._events.clear()
        for direction in ('FORWARD', 'BACK', 'LEFT'):
            self._motor_dir_ok(direction)
            self._spin(0.2)
            assert not self._motor_events(), \
                f'{direction} までで MOTOR の判定が確定した（SG-A13 の標的）'
        self._motor_dir_ok('RIGHT')
        hits = [e for e in self._wait_for_event('evt.check_result', timeout=3.0)
                if json.loads(e.arg_json).get('item') == 'MOTOR']
        assert hits, '4 方向とも正常なのに MOTOR の判定が出ない'
        assert json.loads(hits[-1].arg_json).get('result') == 'OK', \
            f'4 方向とも正常なのに OK にならない: {hits[-1].arg_json}'
        self._publish_effect('record_result', {'item': 'MOTOR', 'result': 'OK'})

    # ════════════════════════════════════════════════════════
    # q2. MOTOR: 実測が指令に遅れて追従する機体でも OK（2026-10-10 T-8 実機）
    # ════════════════════════════════════════════════════════
    def test_q2_lagging_feedback_all_four_dirs_ok(self):
        """押下直後は指令が出ているのに実測がまだ 0（本物の機体の遅れ）。
        この立ち上がりを符号違い・追従不足にしてはいけない。LEFT を含む 4 方向で OK。"""
        self._set_mode('OPCHECK', 'LIST')
        res = self._run_item('MOTOR')
        assert res.started, res.message

        self._events.clear()
        for direction in ('FORWARD', 'BACK', 'LEFT', 'RIGHT'):
            cmd_l, cmd_r = self._DIR_CMDS[direction]
            self._publish_hold(direction)
            # 実測 0 のサンプルが先に何個か届き、その後で追従する
            for frac in (0.0, 0.0, 0.0, 0.2, 0.6, 1.0, 1.0):
                # 画面は押している間 hold を送り続ける（デッドマンで離し扱いにしない）
                self.pub_hold.publish(String(data=direction))
                self._publish_wheel(cmd_l=cmd_l, cmd_r=cmd_r,
                                    meas_l=cmd_l * frac, meas_r=cmd_r * frac)
            self._publish_hold('NONE')
            self._spin(0.2)
        hits = [e for e in self._wait_for_event('evt.check_result', timeout=3.0)
                if json.loads(e.arg_json).get('item') == 'MOTOR']
        assert hits, '遅れのある正常な機体で MOTOR の判定が出ない'
        assert json.loads(hits[-1].arg_json).get('result') == 'OK', \
            f'遅れのある正常な機体が NG になった: {hits[-1].arg_json}'
        self._publish_effect('record_result', {'item': 'MOTOR', 'result': 'OK'})

    # ════════════════════════════════════════════════════════
    # r. MOTOR: 左右入れ替えは旋回で NG（SG-A13）
    # ════════════════════════════════════════════════════════
    def test_r_swapped_wheels_ng_on_turn(self):
        """左右の実測が入れ替わっていると、前進は通るが旋回で NG になる。

        前進・後退だけでは入れ替わりが見えないことの裏返し（SG-A13 の核心）。
        """
        self._set_mode('OPCHECK', 'LIST')
        res = self._run_item('MOTOR')
        assert res.started, res.message

        self._events.clear()
        self._status.clear()
        # 入れ替えでも前進は合う（左右同値のため）。確定もしない。
        self._motor_dir_ok('FORWARD', swap=True)
        self._spin(0.3)
        assert not self._motor_events(), \
            '入れ替えなのに前進の時点で確定した（SG-A13 の標的）'
        # 左旋回で符号が逆になる → その場で NG（理由に方向を含む）。
        self._motor_dir_ok('LEFT', swap=True)
        hits = [e for e in self._wait_for_event('evt.check_result', timeout=3.0)
                if json.loads(e.arg_json).get('item') == 'MOTOR']
        assert hits, '旋回で符号が逆なのに MOTOR の判定が出ない'
        assert json.loads(hits[-1].arg_json).get('result') == 'NG', \
            f'入れ替えの旋回なのに NG にならない: {hits[-1].arg_json}'
        assert any(st.item == 'MOTOR' and st.result == 'NG' and 'LEFT' in st.detail
                   for st in self._status), \
            [(s.item, s.result, s.detail) for s in self._status]
        self._publish_effect('record_result', {'item': 'MOTOR', 'result': 'NG'})

    # ════════════════════════════════════════════════════════
    # s. MOTOR: 1 方向だけ符号が逆なら即 NG（SG-A13）
    # ════════════════════════════════════════════════════════
    def test_s_single_dir_sign_ng(self):
        """1 方向だけ符号が逆なら、他が未実施でもその場で NG（理由に方向を含む）。"""
        self._set_mode('OPCHECK', 'LIST')
        res = self._run_item('MOTOR')
        assert res.started, res.message

        self._events.clear()
        self._status.clear()
        cmd_l, cmd_r = self._DIR_CMDS['BACK']
        self._publish_hold('BACK')
        self._publish_wheel(cmd_l=cmd_l, cmd_r=cmd_r,
                            meas_l=-cmd_l, meas_r=cmd_r)
        self._publish_hold('NONE')
        hits = [e for e in self._wait_for_event('evt.check_result', timeout=3.0)
                if json.loads(e.arg_json).get('item') == 'MOTOR']
        assert hits, '符号逆なのに MOTOR の判定が出ない'
        assert json.loads(hits[-1].arg_json).get('result') == 'NG', \
            f'符号逆なのに NG にならない: {hits[-1].arg_json}'
        assert any(st.item == 'MOTOR' and st.result == 'NG' and 'BACK' in st.detail
                   for st in self._status), \
            [(s.item, s.result, s.detail) for s in self._status]
        self._publish_effect('record_result', {'item': 'MOTOR', 'result': 'NG'})

    # ════════════════════════════════════════════════════════
    # t〜w. 判定の根拠（basis_json）とログ行（2026-10-13）
    # ════════════════════════════════════════════════════════
    # 実機の生スキャン: 720 ビーム・angle_min=-3.124 rad・刻み 0.5 度。正常でも
    # 約 -32 度に無効（inf）が 8 度連続する。QoS は実機の /scan と同じ BEST_EFFORT。
    def _publish_real_scan(self, gap_deg: float):
        msg = LaserScan()
        msg.header.stamp = self.node.get_clock().now().to_msg()
        msg.header.frame_id = 'laser_link'
        msg.angle_min = -3.124
        msg.angle_increment = math.radians(0.5)
        msg.angle_max = msg.angle_min + 719 * msg.angle_increment
        msg.range_min = 0.15
        msg.range_max = 12.0
        msg.ranges = [4.0] * 720
        start = 295  # 約 -32 度
        for i in range(start, start + int(round(gap_deg / 0.5))):
            msg.ranges[i] = float('inf')
        self.pub_scan.publish(msg)

    def _drive_lidar(self, gap_deg: float, timeout: float = 4.0):
        """LIDAR 項目を開始して実機形のスキャンを流し、最終判定の CheckStatus を返す。"""
        self._set_mode('OPCHECK', 'LIST')
        res = self._run_item('LIDAR')
        assert res.started, res.message
        self._status.clear()
        deadline = time.time() + timeout
        while time.time() < deadline:
            self._publish_real_scan(gap_deg)
            self._spin(0.1)
            finals = [st for st in self._status
                      if st.item == 'LIDAR' and st.result in ('OK', 'NG', 'WARN')]
            if finals:
                return finals[-1]
        raise AssertionError(
            f'LIDAR の最終判定が出ない: {[(s.item, s.result) for s in self._status]}')

    @staticmethod
    def _basis(st):
        return {b['key']: b for b in json.loads(st.basis_json)}

    def test_t_lidar_real_scan_8deg_is_ok_with_basis(self, proc_output):
        """正常でも 8 度の無効帯がある実機形のスキャンで OK になり、根拠とログ行が出る。"""
        st = self._drive_lidar(8.0)
        assert (st.result, st.detail) == ('OK', ''), (st.result, st.detail)
        by = self._basis(st)
        assert by['coverage_gap_deg']['value'] == pytest.approx(8.0, abs=0.05)
        assert by['coverage_gap_deg']['threshold'] == 20.0
        assert by['coverage_gap_deg']['ok'] is True
        assert by['scan_period_s']['value'] is not None  # 2 枚目で周期を測ってから確定
        assert by['scan_period_s']['value'] < by['scan_period_s']['threshold']
        proc_output.assertWaitFor(
            expected_output='LIDAR 判定: OK', timeout=3, stream='stderr')
        proc_output.assertWaitFor(
            expected_output='"key":"coverage_gap_deg","value":8.0', timeout=3, stream='stderr')
        self._publish_effect('record_result', {'item': 'LIDAR', 'result': 'OK'})

    def test_u_lidar_real_scan_25deg_is_ng_and_only_gap_highlighted(self, proc_output):
        st = self._drive_lidar(25.0)
        assert (st.result, st.detail) == ('NG', 'coverage_gap'), (st.result, st.detail)
        by = self._basis(st)
        assert by['coverage_gap_deg']['value'] == pytest.approx(25.0, abs=0.05)
        assert [k for k, b in by.items() if not b['ok']] == ['coverage_gap_deg']
        proc_output.assertWaitFor(
            expected_output='LIDAR 判定: NG (coverage_gap)', timeout=3, stream='stderr')
        proc_output.assertWaitFor(
            expected_output='"key":"coverage_gap_deg","value":25.0', timeout=3, stream='stderr')
        self._publish_effect('record_result', {'item': 'LIDAR', 'result': 'NG'})

    def test_v_imu_other_axes_are_display_only(self, proc_output):
        """実機は mag 2・sys 0 でも、ジャイロ校正済みなら OK。値は根拠に残す。"""
        self._set_mode('OPCHECK', 'LIST')
        res = self._run_item('IMU')
        assert res.started, res.message
        self._status.clear()
        # sys3 gyro3 accel2 mag0 = 0b11_11_10_00
        deadline = time.time() + 5.0
        while time.time() < deadline:
            self.pub_imu_calib.publish(UInt8(data=0b11111000))
            msg = Imu()
            msg.header.stamp = self.node.get_clock().now().to_msg()
            msg.angular_velocity.z = 0.002
            self.pub_imu.publish(msg)
            self._spin(0.05)
            if any(s.item == 'IMU' and s.result == 'OK' for s in self._status):
                break
        finals = [s for s in self._status if s.item == 'IMU' and s.result == 'OK']
        assert finals, [(s.item, s.result, s.detail) for s in self._status]
        st = finals[-1]
        assert st.detail == ''
        by = self._basis(st)
        assert by['calib_gyro']['value'] == 3 and by['calib_gyro']['ok'] is True
        assert by['calib_sys']['value'] == 3 and by['calib_sys']['ok'] is True
        assert by['calib_accel']['value'] == 2 and by['calib_accel']['ok'] is True
        assert by['calib_mag']['value'] == 0 and by['calib_mag']['ok'] is True
        assert by['imu_max_wz']['value'] == pytest.approx(0.002, abs=1e-4)
        proc_output.assertWaitFor(
            expected_output='IMU 判定: OK', timeout=3, stream='stderr')
        proc_output.assertWaitFor(
            expected_output='"key":"calib_mag","value":0', timeout=3, stream='stderr')
        self._publish_effect('record_result', {'item': 'IMU', 'result': 'OK'})

    def test_w_progress_status_has_empty_basis(self):
        """判定中(UNKNOWN)の CheckStatus は basis_json が空(古い画面と同じ見え方)。"""
        # IMU は静止観測窓(2 秒)のあいだ UNKNOWN を流し続ける。LIDAR は前の試験の
        # /scan 受信が残っていると即座に途絶判定になり UNKNOWN を経ないので使わない。
        self._set_mode('OPCHECK', 'LIST')
        res = self._run_item('IMU')
        assert res.started, res.message
        self._status.clear()
        self._spin(0.5)
        unknown = [s for s in self._status if s.item == 'IMU' and s.result == 'UNKNOWN']
        assert unknown, 'UNKNOWN の進捗が出ていない'
        assert all(s.basis_json == '' for s in unknown)
        self._publish_effect('record_result', {'item': 'IMU', 'result': 'NG'})


if __name__ == '__main__':
    unittest.main()
