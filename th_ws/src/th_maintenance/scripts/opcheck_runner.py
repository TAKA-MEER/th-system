#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""始業点検の実行部 `opcheck_runner`（WP-MAINT-01 / パケット 10-a）。

`/system/state` が `OPCHECK` のときだけ動くノード（設計書 §1「ノード側でも二重に確認」）。
メインループは FSM（`state_manager`）が出す `/system/effect` の自分宛て effect で進み、
判定結果は `evt.check_result {"item", "result"}` を `/system/event` へ返す。

- 項目: `ESTOP`（物理非常停止ボタンの状態把握）・`MOTOR`（押している間だけ低速で動く）・
  `IMU`（データ生死・バイアス・校正状態）・`LIDAR`（死活・周期・全周の有効性・死角マスクとのズレ）
- `MOTOR` の「押している」状態の伝え方は設計書に無いため、**デッドマン方式**で作る: 未来の画面
  （S-30）が `/opcheck/motor_hold`（std_msgs/String、`NONE`/`FORWARD`/`BACK`/`LEFT`/`RIGHT`）を
  一定周期で送り続け、`opcheck_deadman_timeout_s` だけ途絶えたら「離し」扱いで即座に 0 にする。
  （トピック名・型・途絶時間は報告書に記載し、実装管理担当が設計書へ写す）
- `ESTOP` 項目の実行中に物理ボタンを押しても `CARRY` へ落ちないのは FSM 側（`T-OPC-05` の
  `feed_check_input`）が担う予定だが、ランタイム配線の初期値（引数なし）が現状は届かない。
  ノード側は受ける用意をしたうえで、実値は `/safety/estop_hw` の購読から取る（配線の改修は
  別パケット。報告書に記載）。
- フォルト・非常停止・`OPCHECK` 以外への遷移では即座に `/cmd_vel_behavior` を 0 にする。
"""

import json
import math
import time

try:
    import rclpy
    from rclpy.node import Node
    from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
                           QoSReliabilityPolicy, qos_profile_sensor_data)
    from rcl_interfaces.msg import ParameterDescriptor
    from geometry_msgs.msg import Twist
    from sensor_msgs.msg import Imu, LaserScan
    from std_msgs.msg import Bool, String, UInt8
    from th_system_msgs.msg import (CheckStatus, StateEffect, StateEvent,
                                    SystemState, WheelFeedback)
    from th_system_msgs.srv import AnswerCheck, RunCheck
    RS_OK = True
except ImportError:
    # ホスト pytest（rclpy 無し）からこのモジュールの純粋な定義
    # （PARS 等）だけを import できるようにするためのガード。
    rclpy = None
    Node = object
    RS_OK = False

from th_maintenance.check_core import (LIDAR_BLIND_FRAMES, CheckParams, NG, OK,
                                       basis_to_json, judge_estop,
                                       judge_gyro_unit,
                                       judge_imu, judge_lidar,
                                       judge_motor_samples, verdict_to_fsm_result,
                                       with_basis)

# registry.yaml（WP-MAINT-01 ブロック）と一致させるパラメータの既定値。
# test_maintenance_registry_driven.py が registry と照合する。
PARS: dict = {
    "motor_deadband_mps": 0.03,
    "motor_follow_min_ratio": 0.5,
    "imu_bias_max_rad_s": 0.2,
    "imu_wz_implausible_rad_s": 10.0,
    "opcheck_imu_window_s": 2.0,
    "opcheck_deadman_timeout_s": 0.5,
    "opcheck_spin_w_rad_s": 0.3,
    "opcheck_blind_tolerance_deg": 5.0,
    "opcheck_blind_near_m": 0.45,
    "opcheck_scan_coverage_gap_deg": 20.0,
    "v_check": 0.05,
    # 整数で宣言する（registry の value: 300 は生成 yaml に整数で載る。rclpy は
    # INTEGER↔DOUBLE を変換せず、300.0 で宣言すると起動時に
    # InvalidParameterTypeException で落ちる。2026-10-02 実機で opcheck_runner が
    # これで起動せず、始業点検の MOTOR が指令を一切出さなかった）。
    "scan_stale_ms": 300,
    # SG-B21: ノード内の直書きタイムアウトを registry 行にした（値は従来と同じ。
    # 時間は _ms の整数。test_maintenance_param_types.py が生成 yaml と型を突き合わせる）。
    "opcheck_estop_stale_ms": 3000,
    "opcheck_estop_release_timeout_ms": 30000,
    "opcheck_motor_too_brief_ms": 500,
    "opcheck_lidar_no_data_ms": 3000,
}

ITEM_VALID = ("ESTOP", "MOTOR", "IMU", "LIDAR")

# NG の行き先（設計書 §2.1）。WARN は IMU だけ校正へ誘導する。
_NEXT_SCREEN = {
    "ESTOP": "repair",
    "MOTOR": "repair",
    "IMU": "imu_calib",
    "LIDAR": "lidar_calib",
}

# SG-B21: タイムアウトの直書き定数（_ESTOP_STALE_MS=3000.0・
# _ESTOP_RELEASE_TIMEOUT_MS=30000.0・_MOTOR_TOO_BRIEF_MS=500.0・
# _LIDAR_NO_DATA_MS=3000.0）は registry の opcheck_*_ms 行へ移した（値は同じ）。
# 押下が一度も来ない側（no_press）は時間で NG にしない（来ないまま待つか、
# T-OPC-09 の中断で抜ける）。残すのは _MOTOR_DIRS だけ（方向の文字列タプル。
# 数値ではなく registry の対象外）。
# MOTOR の 4 方向（brief-a13・SG-A13）。OK はこの全方向で合ってはじめて確定する。
_MOTOR_DIRS = ("FORWARD", "BACK", "LEFT", "RIGHT")


def _json_str(text: str) -> str:
    return text or "{}"


class OpcheckRunner(Node):
    """始業点検の実行部。OPCHECK のときだけ動作する。"""

    def __init__(self):
        if not RS_OK:
            raise ImportError("rclpy が無い環境で OpcheckRunner を実体化した")
        super().__init__("opcheck_runner")
        for name, value in PARS.items():
            self.declare_parameter(name, value)
        self.declare_parameter("blind_angle_ranges", [],
                              ParameterDescriptor(dynamic_typing=True))

        self._p = CheckParams(
            motor_deadband_mps=float(self.get_parameter("motor_deadband_mps").value),
            motor_follow_min_ratio=float(self.get_parameter("motor_follow_min_ratio").value),
            imu_bias_max_rad_s=float(self.get_parameter("imu_bias_max_rad_s").value),
            imu_wz_implausible_rad_s=float(self.get_parameter("imu_wz_implausible_rad_s").value),
            opcheck_imu_window_s=float(self.get_parameter("opcheck_imu_window_s").value),
            opcheck_deadman_timeout_s=float(self.get_parameter("opcheck_deadman_timeout_s").value),
            opcheck_spin_w_rad_s=float(self.get_parameter("opcheck_spin_w_rad_s").value),
            opcheck_blind_tolerance_deg=float(self.get_parameter("opcheck_blind_tolerance_deg").value),
            opcheck_blind_near_m=float(self.get_parameter("opcheck_blind_near_m").value),
            opcheck_scan_coverage_gap_deg=float(self.get_parameter("opcheck_scan_coverage_gap_deg").value),
            v_check=float(self.get_parameter("v_check").value),
            scan_stale_ms=float(self.get_parameter("scan_stale_ms").value),
        )
        # SG-B21: registry 駆動のタイムアウト（CheckParams の判定しきい値ではなく
        # ノードの待ち時間なので dataclass には入れない）。
        self._estop_stale_ms = int(self.get_parameter("opcheck_estop_stale_ms").value)
        self._estop_release_timeout_ms = int(
            self.get_parameter("opcheck_estop_release_timeout_ms").value)
        self._motor_too_brief_ms = int(
            self.get_parameter("opcheck_motor_too_brief_ms").value)
        self._lidar_no_data_ms = int(
            self.get_parameter("opcheck_lidar_no_data_ms").value)

        # ── 内部状態 ──────────────────────────────────────
        self._mode = "INIT"
        self._state = "NONE"
        self._estop_ui = False
        self._estop_hw = False

        self._item = None
        self._item_started_ms = 0.0
        # 2026-09-25 修正: 最終判定を出したあと、次の項目が始まるまで
        # _monitor_tick() の周期 UNKNOWN 上書きを止めるためのフラグ。
        self._final_sent = False

        # MOTOR（brief-a13・SG-A13: 方向別に集計し、4 方向すべて OK で確定）
        self._hold_val = "NONE"
        self._hold_ms = 0.0
        self._cmd_last = (0.0, 0.0)
        self._motor_dir_samples = {d: [] for d in _MOTOR_DIRS}
        self._motor_dir_done = set()
        self._motor_press_start_ms = 0.0
        self._cmd_active = False

        # ESTOP
        self._estop_raw = False
        self._estop_last_ms = 0.0
        self._estop_alive = False
        self._estop_pressed = None
        self._estop_saw_press = False
        self._estop_saw_release = False
        self._estop_press_start_ms = 0.0
        self._estop_false_answers = 0
        self._last_estop_verdict = (None, None)

        # IMU
        self._imu_alive = False
        self._imu_last_ms = 0.0
        self._imu_wz = []
        self._imu_calib = 0
        self._imu_bias = 0.0
        self._imu_max_wz = None
        self._imu_final = False

        # LIDAR
        self._scan_alive = False
        self._scan_last_ms = 0.0
        self._scan_prev_stamp = None
        self._scan_period = None
        self._scan_ranges = []
        self._lidar_frames: list = []    # 死角マスク判定に使う /scan の ranges 列
        self._scan_angle_inc = math.radians(1.0)
        self._scan_angle_min = 0.0  # rad。初回受信まで alive が偽なので値は使われない
        self._last_lidar_verdict = (None, None)

        # ── QoS ───────────────────────────────────────────
        state_qos = QoSProfile(
            depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
            durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
            history=QoSHistoryPolicy.KEEP_LAST)
        effect_qos = QoSProfile(depth=10, reliability=QoSReliabilityPolicy.RELIABLE,
                                history=QoSHistoryPolicy.KEEP_LAST)
        event_qos = QoSProfile(depth=10, reliability=QoSReliabilityPolicy.RELIABLE,
                               history=QoSHistoryPolicy.KEEP_LAST)
        status_qos = QoSProfile(depth=5, reliability=QoSReliabilityPolicy.RELIABLE,
                                history=QoSHistoryPolicy.KEEP_LAST)
        cmd_qos = QoSProfile(depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
                             history=QoSHistoryPolicy.KEEP_LAST)

        # ── Subscribers ───────────────────────────────────
        self._sub_state = self.create_subscription(
            SystemState, "/system/state", self._on_state, state_qos)
        self._sub_effect = self.create_subscription(
            StateEffect, "/system/effect", self._on_effect, effect_qos)
        self._sub_estop = self.create_subscription(
            Bool, "/safety/estop_hw", self._on_estop_hw, 10)
        self._sub_wheel_cmd = self.create_subscription(
            WheelFeedback, "/esp32/wheel_cmd_speed", self._on_wheel_cmd, 10)
        self._sub_wheel_fb = self.create_subscription(
            WheelFeedback, "/esp32/wheel_feedback", self._on_wheel_feedback, 10)
        self._sub_imu = self.create_subscription(
            Imu, "/esp32/imu_data", self._on_imu, 10)
        self._sub_imu_calib = self.create_subscription(
            UInt8, "/esp32/imu_calib_status", self._on_imu_calib, 10)
        self._sub_scan = self.create_subscription(
            LaserScan, "/scan", self._on_scan, qos_profile_sensor_data)
        self._sub_hold = self.create_subscription(
            String, "/opcheck/motor_hold", self._on_motor_hold, 10)

        # ── Publishers ────────────────────────────────────
        self._pub_status = self.create_publisher(CheckStatus, "/opcheck/status", status_qos)
        self._pub_event = self.create_publisher(StateEvent, "/system/event", event_qos)
        self._pub_cmd = self.create_publisher(Twist, "/cmd_vel_behavior", cmd_qos)

        # ── Services ──────────────────────────────────────
        self._srv_run = self.create_service(RunCheck, "/opcheck/run_item", self._on_run_item)
        self._srv_answer = self.create_service(AnswerCheck, "/opcheck/answer", self._on_answer)

        # ── Timers ────────────────────────────────────────
        self._deadman_timer = self.create_timer(0.05, self._deadman_tick)
        self._monitor_timer = self.create_timer(0.1, self._monitor_tick)

        self.get_logger().info(
            f"opcheck_runner 起動（v_check={self._p.v_check}, "
            f"deadman={self._p.opcheck_deadman_timeout_s}s）")

    # ── 時計 ─────────────────────────────────────────────
    @staticmethod
    def _now_ms() -> float:
        return time.monotonic() * 1000.0

    # ── /system/state ────────────────────────────────────
    def _on_state(self, msg: SystemState):
        self._mode = msg.mode
        self._state = msg.state
        self._estop_ui = msg.estop_ui
        self._estop_hw = msg.estop_hw
        if self._mode != "OPCHECK":
            if self._item is not None:
                self.get_logger().warn(
                    f"OPCHECK を離脱（{self._mode}）→ 実行中の項目 {self._item} を中断する")
                self._abort_item()
        self._sync_command()

    # ── /system/effect ───────────────────────────────────
    def _on_effect(self, msg: StateEffect):
        if msg.dest != "opcheck_runner":
            return
        name = msg.name
        args = json.loads(_json_str(msg.args_json))
        if name == "start_monitor":
            item = str(args.get("item") or "")
            if not self._start_item(item):
                self.get_logger().warn(f"start_monitor({item}) を無視")
        elif name == "record_result":
            item = str(args.get("item") or "")
            if item == self._item:
                self.get_logger().info(f"record_result({item}) → 項目を閉じる")
                self._close_item()
        elif name == "feed_check_input":
            # T-OPC-05。ESTOP 項目中に FSM から押下/解除を受け取る。ランタイム配線の
            # 初期値が null のため現状は届かない想定で、実値は /safety/estop_hw から取る。
            if self._item == "ESTOP":
                self._note_estop(bool(args.get("pressed")))
        elif name == "abort_check":
            self._abort_item()
        else:
            self.get_logger().debug(f"無視する effect: {name}")

    # ── 項目の開始・終了 ─────────────────────────────────
    def _start_item(self, item: str) -> bool:
        if self._mode != "OPCHECK":
            self.get_logger().warn(f"OPCHECK 以外（{self._mode}）では項目を開始しない")
            return False
        if item not in ITEM_VALID:
            self.get_logger().warn(f"不明な項目: {item}")
            return False
        if self._item is not None:
            self.get_logger().warn(f"別の項目 {self._item} が実行中")
            return False
        self._item = item
        self._item_started_ms = self._now_ms()
        self._hold_val = "NONE"
        self._final_sent = False
        self._reset_accums(item)
        self.get_logger().info(f"項目開始: {item}")
        self._publish_status(detail=f"項目を開始しました ({item})")
        return True

    def _reset_accums(self, item: str):
        self._motor_dir_samples = {d: [] for d in _MOTOR_DIRS}
        self._motor_dir_done = set()
        self._motor_press_start_ms = 0.0
        if item == "ESTOP":
            self._estop_alive = False
            self._estop_pressed = None
            self._estop_saw_press = False
            self._estop_saw_release = False
            self._estop_press_start_ms = 0.0
            self._estop_false_answers = 0
            self._last_estop_verdict = (None, None)
        elif item == "IMU":
            self._imu_alive = False
            self._imu_wz = []
            self._imu_bias = 0.0
            self._imu_max_wz = None
            self._imu_final = False
        elif item == "LIDAR":
            self._scan_prev_stamp = None
            self._scan_period = None
            self._lidar_frames = []
            self._last_lidar_verdict = (None, None)

    def _close_item(self):
        # 2026-09-25 修正: ここで result="UNKNOWN" の CheckStatus を出すと、
        # 直前に _publish_final() が出した OK/NG/WARN を即座に踏みつぶしていた
        # （§3 の要件「最終判定を次の項目が始まるまで出し続ける」に違反）。
        # 最後の最終判定をそのまま残す（新しい status は出さない）。
        self.get_logger().info(f"項目 {self._item} を終了しました")
        self._item = None
        # 2026-09-25 修正（§1）: 項目が MOTOR でなくなった瞬間に指令を 0 にする。
        # 次の deadman_tick（最大 50ms 後）を待たせない。
        self._hold_val = "NONE"
        self._sync_command()

    def _abort_item(self):
        if self._item is not None:
            self.get_logger().warn(f"項目 {self._item} を中断")
        self._item = None
        self._hold_val = "NONE"
        self._halt_motor()
        self._publish_status(detail="中断しました")

    # ── Services ─────────────────────────────────────────
    def _on_run_item(self, request, response):
        response.started = False
        response.message = ""
        if self._mode != "OPCHECK":
            response.message = f"OPCHECK 以外のモード（{self._mode}）では実行できません"
            return response
        if request.item not in ITEM_VALID:
            response.message = f"不明な項目: {request.item}"
            return response
        if self._item is not None:
            response.message = f"別の項目 {self._item} が実行中です"
            return response
        if self._start_item(request.item):
            response.started = True
            response.message = f"{request.item} を開始しました"
        return response

    def _on_answer(self, request, response):
        response.accepted = False
        if self._item != request.item:
            return response
        if request.item == "ESTOP":
            if not request.ok:
                self._estop_false_answers += 1
                self.get_logger().warn("ESTOP 項目: 目視回答が不一致（NG 扱い）")
                self._update_estop_verdict()
            response.accepted = True
        else:
            self.get_logger().debug(f"{request.item} は目視回答の対象外")
        return response

    # ── MOTOR: 押下（デッドマン）と指令 ──────────────────
    def _on_motor_hold(self, msg: String):
        val = msg.data.strip().upper() if msg.data else "NONE"
        if val not in ("NONE", "FORWARD", "BACK", "LEFT", "RIGHT"):
            self.get_logger().warn(f"unknown motor_hold: {msg.data}")
            return
        # 2026-09-25 修正（§1・安全最優先）: 実行中の項目が MOTOR のとき以外は
        # 押下を受け付けない。LIST 一覧中や ESTOP/IMU/LIDAR 項目中に届いても無視する。
        # 2026-09-25 追加修正（実装管理担当の決定・残存 window を塞ぐ）: MOTOR で
        # 最終判定（evt.check_result）を出したあとは、record_result effect が
        # FSM から届いて項目が閉じる（_start_item() で次の項目が始まる）までの
        # 短い間も無視する。record_result の往復には ROS の配送遅延があり、
        # その間 self._item はまだ "MOTOR" のままなので item チェックだけでは
        # 塞げない。
        if val != "NONE" and (self._item != "MOTOR" or self._final_sent):
            self.get_logger().warn(
                f"MOTOR 以外／最終判定済み（項目={self._item}, "
                f"final_sent={self._final_sent}）での motor_hold({val}) を無視した",
                throttle_duration_sec=1.0)
            return
        prev = self._hold_val
        self._hold_val = val
        self._hold_ms = self._now_ms()
        if val == "NONE":
            if prev != "NONE":
                self._finalize_motor_direction(prev)
        else:
            if prev == "NONE":
                self._motor_dir_samples[val] = []
                self._motor_press_start_ms = self._now_ms()
                self.get_logger().info(f"MOTOR 押下開始: {val}")
        self._sync_command()

    def _deadman_tick(self):
        if self._hold_val != "NONE":
            if self._now_ms() - self._hold_ms > self._p.opcheck_deadman_timeout_s * 1000.0:
                self.get_logger().warn(
                    f"MOTOR 押下が {self._p.opcheck_deadman_timeout_s}s 途絶 → 離し扱い")
                direction = self._hold_val
                self._hold_val = "NONE"
                self._finalize_motor_direction(direction)
        self._sync_command()

    def _on_wheel_cmd(self, msg: WheelFeedback):
        self._cmd_last = (msg.left_speed, msg.right_speed)

    def _on_wheel_feedback(self, msg: WheelFeedback):
        if self._item == "MOTOR" and self._mode == "OPCHECK" and self._hold_val != "NONE":
            self._motor_dir_samples[self._hold_val].append(
                (self._cmd_last[0], msg.left_speed, self._cmd_last[1], msg.right_speed))

    def _finalize_motor_direction(self, direction: str):
        """1 方向の解放時にその方向だけ判定する（brief-a13・SG-A13）。

        - NG ならその場で NG 確定（理由に方向を含める `DIR:reason`）。
        - OK なら済みに入れ、4 方向すべて済んだら OK 確定。
        - 未実施（サンプル無し）の方向は確定しない。ただし押下が
          `opcheck_motor_too_brief_ms` 以上の長さでサンプルが無いのは ESP32 側が
          死んでいる（2026-09-25 修正の no_samples 経路の方向別版）。
        """
        if self._item != "MOTOR" or direction not in _MOTOR_DIRS:
            return
        samples = self._motor_dir_samples.get(direction, [])
        self._motor_dir_samples[direction] = []
        if not samples:
            held_ms = self._now_ms() - self._motor_press_start_ms
            if held_ms < self._motor_too_brief_ms:
                self.get_logger().info(
                    f"MOTOR {direction}: サンプル無し（{held_ms:.0f}ms のみ）→ 未実施のまま")
                self._publish_status(result="UNKNOWN", detail=self._live_detail())
                return
            verdict = NG("no_samples")
        else:
            verdict = judge_motor_samples(samples, self._p)
        if verdict.result == "NG":
            directed = NG(f"{direction}:{verdict.reason}")
            self.get_logger().info(f"MOTOR 判定: {directed.result} ({directed.reason})")
            self._publish_final("MOTOR", directed)
            self._emit_result("MOTOR", directed)
            return
        self._motor_dir_done.add(direction)
        self.get_logger().info(
            f"MOTOR {direction} OK（済み {sorted(self._motor_dir_done)}）")
        if set(_MOTOR_DIRS) <= self._motor_dir_done:
            self.get_logger().info("MOTOR 判定: OK（4 方向すべて合致）")
            self._publish_final("MOTOR", OK())
            self._emit_result("MOTOR", OK())
        else:
            self._publish_status(result="UNKNOWN", detail=self._live_detail())

    def _twist_for(self, direction: str):
        t = Twist()
        if direction == "FORWARD":
            t.linear.x = float(self._p.v_check)
        elif direction == "BACK":
            t.linear.x = -float(self._p.v_check)
        elif direction == "LEFT":
            t.angular.z = float(self._p.opcheck_spin_w_rad_s)
        elif direction == "RIGHT":
            t.angular.z = -float(self._p.opcheck_spin_w_rad_s)
        else:
            return None
        return t

    def _sync_command(self):
        # 2026-09-25 修正（§1・安全最優先）: 実行中の項目が MOTOR のとき以外は
        # 指令を出さない。_on_motor_hold() 側のゲートと二重に確認する
        # （どちらか片方が壊れても機体が動かないようにする）。
        # 2026-09-25 追加修正（実装管理担当の決定）: MOTOR の最終判定が出た
        # あと、項目が閉じる（次の _start_item()）までも指令を出さない。
        if (self._mode != "OPCHECK" or self._item != "MOTOR" or self._final_sent
                or (self._estop_ui or self._estop_hw or self._estop_raw)):
            self._halt_motor()
            return
        direction = self._hold_val
        if direction == "NONE":
            self._halt_motor()
            return
        twist = self._twist_for(direction)
        if twist is None:
            self._halt_motor()
            return
        self._pub_cmd.publish(twist)
        if not self._cmd_active:
            self._cmd_active = True
            self.get_logger().info(f"/cmd_vel_behavior に指令（{direction}）")

    def _halt_motor(self):
        if self._cmd_active:
            self._pub_cmd.publish(Twist())
            self._cmd_active = False
            self.get_logger().info("/cmd_vel_behavior を 0 にした")

    # ── ESTOP 項目 ───────────────────────────────────────
    def _on_estop_hw(self, msg: Bool):
        self._estop_raw = msg.data
        self._estop_last_ms = self._now_ms()
        if self._item == "ESTOP":
            self._note_estop(msg.data)
        self._sync_command()

    def _note_estop(self, pressed: bool):
        if self._estop_pressed is None:
            self._estop_alive = True
            self._estop_pressed = pressed
            if pressed:
                self._estop_saw_press = True
                self._estop_press_start_ms = self._now_ms()
            # 初回は何も確定しない（押下・解除の両方を見る。SG-B4）。
            # _update_estop_verdict() は中間状態では evt.check_result を出さない。
            self._update_estop_verdict()
            return
        if pressed and not self._estop_pressed:
            self._estop_saw_press = True
            self._estop_press_start_ms = self._now_ms()
        elif not pressed and self._estop_pressed:
            self._estop_saw_release = True
        self._estop_pressed = pressed
        self._update_estop_verdict()

    def _estop_tick(self):
        if self._item != "ESTOP":
            return
        # 項目を始めてから一度も届かない（ESP32 未接続など）。ESP32 は毎周期送るので、
        # 待っても来ない。判定を出さないと項目から抜けられない（2026-10-04）。
        if (self._estop_pressed is None and not self._final_sent
                and self._now_ms() - self._item_started_ms > self._estop_stale_ms):
            self.get_logger().warn("/safety/estop_hw が届かない（ESTOP 項目）")
            self._update_estop_verdict()
            return
        fresh = self._now_ms() - self._estop_last_ms <= self._estop_stale_ms
        if self._estop_alive and not fresh:
            self._estop_alive = False
            self.get_logger().warn("/safety/estop_hw 途絶（ESTOP 項目）")
            self._update_estop_verdict()
            return
        # 押したまま一定時間離さない（短絡・固着）。押下の時点では確定せず、
        # 解除を待つ（SG-B4）。ここで初めて NG(stuck_release) で確定する。
        if (self._estop_saw_press and not self._estop_saw_release
                and not self._final_sent
                and self._now_ms() - self._estop_press_start_ms
                > self._estop_release_timeout_ms):
            self.get_logger().warn("ESTOP が押されたまま解除されない（ESTOP 項目）")
            verdict = NG("stuck_release")
            self._last_estop_verdict = (verdict.result, verdict.reason)
            self._publish_final("ESTOP", verdict)
            self._emit_result("ESTOP", verdict)

    def _update_estop_verdict(self):
        verdict = judge_estop(self._estop_alive, self._estop_saw_press,
                              self._estop_saw_release)
        if verdict.result == "OK" and self._estop_false_answers:
            verdict = NG("answer_mismatch")
        key = (verdict.result, verdict.reason)
        if key == self._last_estop_verdict:
            return
        self._last_estop_verdict = key
        # 確定するのは最終形だけ（OK・no_data・answer_mismatch）。押下だけ・
        # 未押下の中間状態（no_press・stuck_release）は evt.check_result を出さず、
        # 解除を待つ（SG-B4）。途中経過は _monitor_tick() の UNKNOWN 表示に出る。
        if verdict.result == "OK" or verdict.reason in ("no_data", "answer_mismatch"):
            self._publish_final("ESTOP", verdict)
            self._emit_result("ESTOP", verdict)

    # ── IMU 項目 ─────────────────────────────────────────
    def _on_imu(self, msg: Imu):
        self._imu_alive = True
        self._imu_last_ms = self._now_ms()
        if self._item == "IMU" and not self._imu_final:
            self._imu_wz.append(msg.angular_velocity.z)

    def _on_imu_calib(self, msg: UInt8):
        self._imu_calib = int(msg.data)

    def _imu_tick(self):
        if self._item != "IMU" or self._imu_final:
            return
        if self._now_ms() - self._item_started_ms < self._p.opcheck_imu_window_s * 1000.0:
            return
        self._imu_final = True
        wz = self._imu_wz
        self._imu_bias = sum(wz) / len(wz) if wz else 0.0
        self._imu_max_wz = max((abs(w) for w in wz), default=None)
        verdict = judge_imu(self._imu_calib, self._imu_bias, self._imu_alive, self._p)
        unit = judge_gyro_unit(self._imu_max_wz, self._p)
        if unit.result == "NG":
            verdict = with_basis(unit, verdict.basis)
        else:
            verdict = with_basis(verdict, unit.basis)
        # 根拠（測った値と基準）も 1 行で残す。校正状態は判定の数秒後には画面から
        # 消えるため、ログにも残して後から読めるようにする（2026-10-13）。
        self.get_logger().info(
            f"IMU 判定: {verdict.result} ({verdict.reason}) bias={self._imu_bias:.3f} "
            f"maxwz={self._imu_max_wz} basis={basis_to_json(verdict.basis)}")
        self._publish_final("IMU", verdict)
        self._emit_result("IMU", verdict)

    # ── LIDAR 項目 ───────────────────────────────────────
    def _on_scan(self, msg: LaserScan):
        self._scan_alive = True
        self._scan_last_ms = self._now_ms()
        stamp = msg.header.stamp
        first_scan = self._scan_prev_stamp is None
        if self._scan_prev_stamp is not None:
            dt = (stamp.sec - self._scan_prev_stamp.sec) + \
                 (stamp.nanosec - self._scan_prev_stamp.nanosec) / 1.0e9
            if 0.0 < dt < 5.0:
                self._scan_period = dt
        self._scan_prev_stamp = stamp
        self._scan_ranges = list(msg.ranges)
        self._scan_angle_min = msg.angle_min
        if msg.angle_increment > 0.0:
            self._scan_angle_inc = msg.angle_increment
        # 最初の 1 枚では周期が測れない。ここで判定すると「受信周期」の根拠が
        # 空のまま最終判定が確定してしまう（以後は同じ判定なら出し直さない）ので、
        # 2 枚目を待つ。1 枚しか来なければ _lidar_tick が途絶として判定する。
        # 死角マスクは 1 枚では柱が数本しか写らないので LIDAR_BLIND_FRAMES 枚
        # 集めてから判定する（2026-11-10 T-14）。
        if self._item == "LIDAR" and not first_scan and not self._final_sent:
            self._lidar_frames.append(list(msg.ranges))
            if len(self._lidar_frames) >= LIDAR_BLIND_FRAMES:
                self._update_lidar_verdict()

    def _lidar_tick(self):
        if self._item != "LIDAR":
            return
        if not self._scan_alive:
            # 一度も届いていない（LiDAR 未接続など）。判定を出さないと項目から抜けられない。
            if (not self._final_sent
                    and self._now_ms() - self._item_started_ms > self._lidar_no_data_ms):
                self.get_logger().warn("/scan が届かない（LIDAR 項目）")
                self._update_lidar_verdict()
            return
        if self._now_ms() - self._scan_last_ms > self._p.scan_stale_ms:
            self._scan_alive = False
            self.get_logger().warn("/scan 途絶（LIDAR 項目）")
            self._update_lidar_verdict()

    def _configured_blind(self):
        value = self.get_parameter("blind_angle_ranges").value
        return [float(v) for v in (value or [])]

    def _update_lidar_verdict(self):
        if self._final_sent:
            return
        verdict = judge_lidar(
            alive=self._scan_alive,
            period_s=self._scan_period,
            frames=self._lidar_frames,
            angle_increment_deg=math.degrees(self._scan_angle_inc),
            configured_ranges=self._configured_blind(),
            p=self._p,
            angle_min_deg=math.degrees(self._scan_angle_min),
            near_m=self._p.opcheck_blind_near_m)
        key = (verdict.result, verdict.reason)
        if key != self._last_lidar_verdict:
            self._last_lidar_verdict = key
            # 実機 2026-10-10 T-8: LIDAR は NG の理由がログに残らず原因を追えなかった
            self.get_logger().info(
                f"LIDAR 判定: {verdict.result} ({verdict.reason or '-'}) "
                f"period={self._scan_period} angle_min={self._scan_angle_min:.3f} "
                f"basis={basis_to_json(verdict.basis)}")
            self._publish_final("LIDAR", verdict)
            self._emit_result("LIDAR", verdict)

    # ── 結果の出力 ───────────────────────────────────────
    def _emit_result(self, item: str, verdict):
        arg_json = json.dumps(
            {"item": item, "result": verdict_to_fsm_result(verdict)})
        ev = StateEvent()
        ev.header.stamp = self.get_clock().now().to_msg()
        ev.event = "evt.check_result"
        ev.source_node = "opcheck_runner"
        ev.arg_json = arg_json
        self._pub_event.publish(ev)
        self.get_logger().info(f"/system/event 発行: evt.check_result {arg_json}")

    def _publish_final(self, item: str, verdict):
        next_screen = _NEXT_SCREEN.get(item, "")
        if next_screen and verdict.result not in ("NG", "WARN"):
            next_screen = ""
        # 2026-09-25 修正（§3）: 最終判定が出たことを記録する。
        # _monitor_tick() はこれ以降、次の項目が始まるまで UNKNOWN で上書きしない。
        self._final_sent = True
        self._publish_status(result=verdict.result, detail=verdict.reason,
                             next_screen=next_screen,
                             basis_json=basis_to_json(getattr(verdict, "basis", ())))

    def _publish_status(self, result: str = "UNKNOWN", detail: str = "",
                        next_screen: str = "", basis_json: str = ""):
        st = CheckStatus()
        st.header.stamp = self.get_clock().now().to_msg()
        st.item = self._item or ""
        st.result = result
        st.detail = detail
        st.next_screen = next_screen
        st.basis_json = basis_json
        self._pub_status.publish(st)

    # ── 定期モニター（10 Hz）─────────────────────────────
    def _monitor_tick(self):
        if self._item is None:
            return
        self._estop_tick()
        self._imu_tick()
        self._lidar_tick()
        # 2026-09-25 修正（§3）: 最終判定が出たあとは周期の UNKNOWN 上書きを止める
        # （上の3つの _tick() が verdict の変化を検知すれば _publish_final() が
        # 改めて呼ばれ、その時点の判定に更新される）。
        if self._final_sent:
            return
        self._publish_status(result="UNKNOWN", detail=self._live_detail())

    def _live_detail(self) -> str:
        item = self._item
        if item == "MOTOR":
            cmd_l, cmd_r = self._cmd_last
            hold = self._hold_val
            n = len(self._motor_dir_samples.get(hold, [])) if hold != "NONE" else 0
            done = ",".join(d for d in _MOTOR_DIRS if d in self._motor_dir_done)
            return (f"done={done} hold={hold} "
                    f"L {cmd_l:.2f} / R {cmd_r:.2f} サンプル {n}")
        if item == "IMU":
            return (f"alive={int(self._imu_alive)} "
                    f"bias={self._imu_bias:.3f} maxwz={self._imu_max_wz} "
                    f"calib={self._imu_calib}")
        if item == "ESTOP":
            return (f"alive={int(self._estop_alive)} pressed={self._estop_pressed} "
                    f"press={int(self._estop_saw_press)} release={int(self._estop_saw_release)}")
        if item == "LIDAR":
            gap = self._scan_period
            return (f"alive={int(self._scan_alive)} "
                    f"period={gap if gap is None else round(gap, 3)}s "
                    f"rays={len(self._scan_ranges)}")
        return ""


def main(args=None):
    rclpy.init(args=args)
    node = OpcheckRunner()
    try:
        rclpy.spin(node)
    except KeyboardInterrupt:
        pass
    finally:
        node.destroy_node()
        if rclpy.ok():  # SIGTERM 時は既定シグナルハンドラが context を落としている
            rclpy.shutdown()


if __name__ == "__main__":
    main()