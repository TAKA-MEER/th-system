#!/usr/bin/env python3
"""state_manager.py — state_core を ROS2 に繋ぐ薄いノード（WP-STATE-02）。

DetailedDesign-state.md §2 のとおり、遷移の判断は `state_core.StateCore` が持つ。
このノードは次の 6 つ **だけ** を行う（DetailedDesign-wp1.md WP-STATE-02 §4.2）。

  1. 入力を `Context` に詰める
  2. `StateCore.step()` を呼ぶ
  3. `effects` を state.md §3.3 の宛先表に従って配送する（`th_state` 自身の分はここで実行）
  4. `prev_mode` / `prev_state` / `prev_sub` のラッチを保持する
  5. `sys.jog_lease_expired` / `sys.link_timeout` をタイマで生成する
  6. `/system/state` を publish する

★ N-1（最重要）: このファイルにモード名の文字列比較を **1 つも書かない**。
   書けば完了条件①（AST 検査）が落ちる。起動時モードは `state_core.BOOT_MODE` を
   import して使う（リテラルをここに書かない）。
"""
from dataclasses import replace as _dc_replace
import json
import os
import signal

import rclpy
import yaml
from ament_index_python.packages import get_package_share_directory
from rclpy.node import Node
from rclpy.parameter import Parameter
from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
                        QoSReliabilityPolicy)

from builtin_interfaces.msg import Time as TimeMsg
from std_msgs.msg import Bool, String
from std_srvs.srv import Trigger

from th_system_msgs.msg import (ActiveFaults, ActiveScreen, CalibStatus, FaultStatus, MapSessionStatus,
                                 MeasureResult, PersonTargets, PinList,
                                 RouteList, RouteStatus, StateEffect, StateEvent,
                                 SystemState)
from th_system_msgs.srv import MeasureCommand, SetFlag, UiTrigger

from th_state import guards as guards_module
from th_state.depth_link_core import DepthLink
from th_state.onsite_context import derive_person_ctx, derive_pin_kinds
from th_state.state_core import (AT_HOME_MODE, AT_PANEL_MODE, AUTO_MEASURE_MODE, BOOT_MODE, CALIB_MODE, CARRY_MODE, ESTOP_MODE, IDLE_MODE,
                                   OPCHECK_MODE, PREP_MODE, Context, Decision, Effect,
                                   ONSITE_NAV_MODES, REPLAY_MODE, StateCore, TEACH_MANUAL_MODE,
                                   TEACH_MODES, is_autonomous_driving, is_driving,
                                   is_lease_run, manual_run_jog_lease_expired)
# brief-tracker-default-off §3.1: モード名の集合・判定は tracker_policy.py に
# 集約して import する（このファイルにモード名リテラルを書かない。N-1）。
from th_state.estop_release_fault import effective_fault_on_ui_release
from th_state.map_update_policy import (MAP_UPDATE_ON_DENIED_REASON,
                                         map_update_on_denied)
from th_state.tracker_policy import (TRACKER_OFF_DENIED_REASON,
                                      tracker_autoon, tracker_autostop,
                                      tracker_off_denied)
from th_state.auto_brake import (AUTO_BRAKE_LOCKED_REASON, DEV_ITEM_AUTO_BRAKE,
                                  dev_item_effective, effective_auto_brake,
                                  override_allowed)
# 8-g P1（2026-11-23）: /measure/command の受理と /measure/result の台帳。
# 判定の純粋な部分（① bad_argument）と結果を 1 回だけ出す台帳は純コア側。
# 8-g P5a: CANCELLED の理由（§3.2 の表）と、遷移・台帳の順（§6.2）もここから。
# 8-g P5b: 目的地の ARRIVED（ALIGN → WAIT の遷移で 1 回だけ）。
from th_state.measure_ledger import (IMMEDIATE_MEASURE_COMMANDS, MeasureLedger,
                                     RESULT_ARRIVED, RESULT_CANCELLED, RESULT_DONE,
                                     validate_measure_command)
from th_state.zones import (ScreenInput, active_screens, combine_speed_limits,
                             derive_limits, mode_speed_limit)

# ============================================================
# state.md §3.3 の effect 宛先表（転記。ログ用）。
# th_state 自身が処理するもの（SELF_EFFECTS）以外は、宛先ノードがまだ存在しないため
# 「ログに残して捨てる」（WP-STATE-02 §11 既知の負債）。
# ============================================================
_EFFECT_DESTINATIONS = {
    "abort_check": "opcheck_runner",
    "set_target": "person_tracker",
    "clear_selection": "person_tracker",
    "face_target": "follow_runner",
    "open_window": "WebUI",
    "close_window": "WebUI",
    "guide": "WebUI",
    "ask_save_if_unsaved": "WebUI",
    "ask_save": "WebUI",
    "enable_main_menu": "WebUI",
    "show_resume": "WebUI",
    "restart_control_stack": "connectivity_checker",
    "start_record": "route_recorder",
    "resume_record": "route_recorder",
    "finalize_route": "route_recorder",
    "discard_route": "route_recorder",
    "load_route": "replay_runner",
    "set_replay_direction": "replay_runner",
    "relocalize_direction": "replay_runner",
    "rotate_to_start_yaw": "replay_runner",
    "resume_path": "replay_runner",
    "widen_search": "replay_runner",
    "global_localize": "replay_runner",
    "commit_map_patch": "map_session",
    "commit_venue_map": "map_session",
    "begin_two_point": "pin_registrar",
    "place_pin": "pin_registrar",
    "reject_register": "pin_registrar",
    "disable_jog_ui": "WebUI+jog_gate",
    "enable_jog_ui": "WebUI+jog_gate",
    "cancel_follow_path": "venue_navigator",
    "resume_follow_path": "venue_navigator",
    "replan": "venue_navigator",
    "change_goal": "venue_navigator",  # SM-3.1.2-164 の行き先の入れ替え
    "measure_goal": "venue_navigator",  # 8-g P5b（SM-3.1.2-121 の目的地）
    "measure_adjust": "measure_adjuster",  # 8-g P3（SM-3.1.2-127・-136 の旋回・並進）
    "start_monitor": "opcheck_runner",
    "offer_calib": "WebUI",
    "offer_opcheck": "WebUI",
    "record_result": "opcheck_runner",
    "feed_check_input": "opcheck_runner",
    "begin_wizard": "calib_runner",
    "run_measurement": "calib_runner",
    "build_preview": "calib_runner",
    "apply_and_verify": "calib_runner",
    "commit_calib": "calib_runner",
    "revert_calib": "calib_runner",
    "discard_calib": "calib_runner",
}

# /system/set_flag で外から変更してよいフラグ。jog_active はリース方式（§5）で
# th_state が自分で管理するので対象外（Spec の「ui.jog.hold」経由でしか動かさない）。
_SETTABLE_FLAGS = ("map_update", "tracker_enabled", "auto_brake")

# state.md §3.1 の固定レート。registry.yaml の tunable パラメータ（R2 対象）ではなく
# インターフェース契約そのものの値なので、ここでは定数として扱う。
_STATE_PUBLISH_PERIOD_S = 0.1  # 10 Hz

# 8-g P1（DetailedDesign-measure.md §6.1）: evt.measure_link_ok/lost のラッチの
# 鮮度。どちらもこの時間来なければ「measure_link が落ちた」として途絶とみなす。
_MEASURE_LINK_STALE_MS = 3000

# 8-g P5b（DetailedDesign-measure.md §6.2）: /measure/corner_status の鮮度。
# この時間届かなければ「確認できない」＝ clear=false とみなす。
_MEASURE_CORNER_STALE_MS = 1000

# SM-3.1.1-19: 運用入口（モード選択・行き先選択）を塞ぐ回復フォルトの種別。
# Spec-modes.md §3.1.1-19 の「走行を止める回復フォルト（LIDAR_LOST・
# ESP32_DISCONNECTED・必須通信系統の断）」。人物追跡は数えない。必須通信系統の断は
# いまのところこの 2 種で表れる（新しい通信断を足したらここにも足す）。
_ENTRY_BLOCKING_RECOVERABLE_FAULTS = frozenset({"LIDAR_LOST", "ESP32_DISCONNECTED"})


# 行き先の入れ替え後、前の行き先の事象が遅れて届きうる時間。
_STALE_GOAL_EVENT_MS = 5000


def _fault_event_name(active: bool, severity: str) -> str:
    """names.md §8.3: /safety/fault の active/severity から内部事象名を決める。"""
    if not active:
        return "fault.cleared"
    if severity == "CRITICAL":
        return "fault.critical"
    return "fault.recoverable"


# 1b-1 SG-A12: PAUSE に入った事象 → pause_reason の写像。載っていない事象
# （C-09c の ESTOP 復帰・MANUAL の ui.stop 等）では ""（W-1 の出し分けは
# 従来どおり。isW1Active は presence_lost だけを新規に扱う）。
_PAUSE_REASON_BY_EVENT = {
    "fault.recoverable": "fault",
    "ui.jog.hold": "jog",
    "sys.presence_lost": "presence_lost",
    "sys.depth_camera_lost": "depth_camera_lost",
    # 8-g P5b（-133）: 測定機能との通信途絶で PAUSE に落ちた理由。
    "evt.measure_link_lost": "measure_link",
}


def _ms_to_time(ms: int) -> TimeMsg:
    t = TimeMsg()
    t.sec = ms // 1000
    t.nanosec = (ms % 1000) * 1_000_000
    return t


def _stamp_to_ms(stamp) -> int:
    return stamp.sec * 1000 + stamp.nanosec // 1_000_000


class StateManager(Node):

    def __init__(self, **kwargs):
        # kwargs はそのまま rclpy.node.Node へ渡す（例: テストから
        # parameter_overrides=[...] を注入するため。WP-STATE-02 §11 の
        # 「テストではパラメータを直接注入する」を満たす）。
        super().__init__('state_manager', **kwargs)

        # --- R2: 裸の数値を書かない。4 つとも既定値なしで宣言し、外部から必ず渡す ---
        self.declare_parameter('jog_lease_ms', Parameter.Type.INTEGER)
        self.declare_parameter('link_wait_timeout_ms', Parameter.Type.INTEGER)
        self.declare_parameter('ui_active_window_s', Parameter.Type.INTEGER)
        self.declare_parameter('screen_stale_ms', Parameter.Type.INTEGER)
        # 8-g P3: ADJUST の締め切り（adjust_timeout_ms。registry 由来。生成 yaml が上書きする）。
        self.declare_parameter('adjust_timeout_ms', Parameter.Type.INTEGER)
        # 2026-12-15（SM-3.1.2-152）: 教示の保存（SAVING／SAVING_EXIT）の締め切り。
        # route_recorder が落ちても保存中に閉じ込めない。registry 由来（生成 yaml が上書き）。
        self.declare_parameter('teach_save_timeout_ms', Parameter.Type.INTEGER)
        # DC-6: デプスカメラの映像の途絶の判定（registry 由来）。
        self.declare_parameter('depth_lost_ms', 2000)
        self.declare_parameter('depth_back_ms', 3000)
        # SG-C14: S-50 で変える自動ブレーキの既定（registry 由来。生成 yaml が
        # 上書きする）。既定は Spec-safety §2.1 と同じ on / on。/params/set で
        # 変えた値は overrides.yaml に残り、再起動後も維持される（次の起動から効く）。
        self.declare_parameter('auto_brake_default_outdoor', 'on')  # D75（2026-11-27）: 場外の手動系の既定 ON
        self.declare_parameter('auto_brake_default_indoor', 'on')
        # W-13 解除: target_confidence_min は registry.yaml 駆動
        # （person_tracker_bridge と同名・同値で共有行）。生成 yaml が上書きする。
        self.declare_parameter('target_confidence_min', 0.5)
        # 1b-6 SG-B6: /shutdown/execute が bringup を止めるための印ファイル
        # （コンテナ内の /root/th_data＝ホストの th_ws/data。start.sh が見て
        # 立て直さずに終わる）。試験では tmp のパスを上書きする。
        self.declare_parameter('shutdown_marker_path', '/root/th_data/.control_stop')
        # 1b-6 SG-B6: 空でないとき、本物の killpg の代わりに「呼ばれた」ことを
        # このファイルへ追記する偽物を使う（試験用。本物は自分が属するプロセス
        # グループへ SIGTERM を送るため、試験で撃つと launch_testing・colcon ごと
        # 死ぬ）。経路（印ファイル → 遅延 → _killpg）は本番と同じ。
        self.declare_parameter('shutdown_kill_log', '')
        # 応答を返してから kill するまでの遅れ（秒）。kill を応答の前に撃つと、
        # このノード自身が応答を返す前に死に、WebUI は応答を受け取れない。
        self.declare_parameter('shutdown_kill_delay_s', 0.5)

        transitions, attributes, mode_entry = self._load_config()
        guards = guards_module.build_guards(mode_entry, attributes)
        self.core = StateCore(transitions, mode_entry, attributes, guards)
        # 1b-1 SG-A12: 在席喪失の「走行中」判定（is_driving）が読む attributes。
        # モード名リテラルは state_core 側に集約し、ここには書かない（N-1）。
        self._attributes = attributes

        errors = self.core.validate()
        if errors:
            for e in errors:
                self.get_logger().fatal(e)
            raise RuntimeError(
                f"th_state の設定 (transitions/attributes/mode_entry) が不正: {len(errors)} 件")

        # --- ラッチ・フラグ類（ノードが保持する。§2） ---
        self.mode = BOOT_MODE
        self.state = self.core.initial_state(self.mode)
        self.prev_mode = ""
        self.prev_state = ""
        self.prev_sub = ""
        self._jog_active = False
        self._flags = {
            "map_update": False,
            "tracker_enabled": False,
            "auto_brake": True,   # 6.2 フェイルセーフ既定。実効値は _refresh_auto_brake() が決める
        }
        # 1b-15 SG-B10: 試験員の自動ブレーキ切替要求（None = 要求なし＝ゾーン既定に従う）。
        # 正本は機体側（ここ）。モードが変わるたびに None へ戻して既定を適用し直す。
        self._auto_brake_override = None
        # A-15: W-6（手動操作パネル）を開いている知らせ（/ui/manual_panel）の受信時刻。
        # ジョグのリースとは別（リースは自律の一時停止を起こすので、開いただけでは使わない）。
        # 鮮度は _panel_open() が jog_lease_ms で決める。パネルだけの許可で受けた要求は
        # 状態（state）が変わったら捨てる（ジョグを始めたための変化は除く）。
        self._panel_last_ms = None
        self._override_state = None
        # 開発モードの項目 auto_brake（SG-B10 の残り。Spec-safety.md §10）。
        # /system/dev_mode の生 JSON と受信時刻（ms）。実効かどうかは使う瞬間に
        # _dev_auto_brake() が鮮度込みで決める（3 秒来なければ外れる）。
        self._dev_raw = None
        self._dev_recv_ms = None
        self._fault_active = False
        self._fault_severity = ""
        self._fault_type = ""
        self._active_fault_types = ()
        self._hw_estop = False
        self._ui_estop = False
        # 現在の ESTOP が UI ボタン起因かどうか（重大フォルト起因と区別。SM-3.1.1-11）。
        self._estop_from_ui = False
        self._screens = {}          # client_id -> ScreenInput
        # 1b-1 SG-A12: 前回 tick の在席（使用中の端末あり）。起動直後は False
        # （一度も使用中の端末が無い＝走行中のはずが無いので発火させない）。
        self._presence_active = False
        self._depth_link = DepthLink(
            lost_ms=self.get_parameter('depth_lost_ms').value,
            back_ms=self.get_parameter('depth_back_ms').value)
        # 1b-1 SG-A12: PAUSE に入った理由（W-1 の出し分け用）。"" / "fault" /
        # "jog" / "presence_lost"。PAUSE を抜けたら "" に戻す。
        self._pause_reason = ""
        # 1b-6 SG-B6: 未保存の検出（Spec-ops.md §4.1）。_unsaved は
        # _refresh_unsaved() が次の 4 つから決める（判定できるものだけ。
        # 届いていないものは未保存とみなさない）:
        #   venue_map … /map_session/status の slot VENUE の dirty
        #   route     … /route/status が未保存の記録（WebUI と同じ判定）
        #   calib     … CALIB で項目を実行中（LIST に戻る・抜けたら解消）
        #   map_patch … /map_session/status の slot ROUTE の dirty
        self._unsaved = []
        self._route_unsaved = False
        self._map_dirty = {}
        self._killpg = os.killpg  # 1b-6 SG-B6: 試験で差し替えられる形にする
        kill_log = str(self.get_parameter('shutdown_kill_log').value or '')
        if kill_log:
            def _fake_killpg(pgid, sig, _path=kill_log):
                with open(_path, 'a', encoding='utf-8') as f:
                    f.write(f'{pgid} {int(sig)}\n')
            self._killpg = _fake_killpg
        self._kill_timer = None
        self._last_event = ""
        self._last_reject_reason = ""
        self._route_ids = []          # /route/catalog から。既存経路の選択ガード用（P2）
        self._route_loaded = False    # /route/status から。空振りの再生を止めるガード用
        self._route_at_end = False    # /route/status の at_end から（#52）
        self._route_reverse = False   # /route/status の reverse から（D130）
        self._route_robot_end = ""    # /route/status の robot_end から（D130）
        # 1b-11 SG-B14: 読み込んだ経路に地図があるか（/route/status の has_map。
        # T-REPLAY-08 の map_update ガードへ渡す map_update_available の材料）。
        self._route_has_map = False
        # 8-g P1（DetailedDesign-measure.md §6.1）: measure_link の生存ラッチ。
        # evt.measure_link_ok/lost で更新する（理由も）。未受信・3 秒以上来ない
        # は途絶（measure_link が落ちたとき）。受信時刻は _measure_link_check()
        # が使う瞬間に測る（タイマで落とさない）。
        self._measure_link_ok = False
        self._measure_link_reason = "never"
        self._measure_link_recv_ms = None
        # 8-g P1: /measure/result の台帳（1 指示につき必ず 1 回だけ出す）。
        self._measure_ledger = MeasureLedger()
        # 8-g P1: meas.set_limits の指定（/measure/command_state の v_cap/w_cap）。
        # 8-g P5c（§6.6）: 4 つを持つ。測定の続きの間だけ持ち、続きでなく
        # なったら 0 に戻す（片付けは下の _process の _in_continuation 判定）。
        self._measure_v_cap_mps = 0.0
        self._measure_w_cap_radps = 0.0
        self._measure_a_cap_mps2 = 0.0
        self._measure_alpha_cap_radps2 = 0.0
        self._last_command_state_json = None
        # 8-g P5a（SM-3.1.2-142）: 自己位置を見失ったあとの入り直し要否。
        # 立っている間は meas.start が localization_lost で拒否される。
        # AUTO_MEASURE を抜けたら下ろす（ESTOP／CARRY を挟む恒常性一時の遷移では下ろさない）。
        self._measure_reentry_required = False
        # 「自律測定の続きにいる」こと。AUTO_MEASURE に入ったら立て、
        # AUTO_MEASURE／ESTOP／CARRY のどれでもなくなった遷移でのみ片付け
        # （下の _process 内）を走らせて下ろす。ESTOP／CARRY を挟んだ復帰
        # （C-09c-generic など）では片付けないために old_mode == AUTO_MEASURE
        # だけでは拾えない（AUTO_MEASURE → ESTOP → IDLE では走らない）。
        self._measure_in_session = False
        # 8-g P5a（§6.2 結果の台帳）: /measure/command の処理中に台帳へ記録した
        # command_id。_process の「モードを抜けたら残りを CANCELLED」が、自分を
        # 除外して数えるために使う。
        self._measure_current_command_id = None
        # 8-g P5b: 角が描く円の確認のラッチ（/measure/corner_status の値と受信時刻）。
        # 未受信・1 秒以上届かないのは clear=false（確認できていない）。
        self._measure_corner_clear = False
        self._measure_corner_recv_ms = None
        # 8-g P8（§6.9）: 二段の円の内側と「間」の方位のラッチ
        # （/measure/corner_status の inner_clear と ring_bearings_rad）。
        self._measure_corner_inner_clear = False
        self._measure_ring_bearings = ()
        # 8-g P5b: いまの地図の instance_id（/map_session/status の instance_id）。
        # meas.goal の map 照合（map_mismatch）で読む。未受信は ""。
        self._measure_map_instance_id = ""
        # 8-g P5b: PAUSE に入る直前にいた自律測定の状態（meas.start の戻り先）。
        # AUTO_MEASURE を抜けたら消す（_process の片付けで下ろす）。
        self._measure_prev_state = ""
        # 8-g P3: 並進の「進む先」の空き距離のラッチ（/measure/corner_status の
        # free_*_m。未受信・古ければ 0＝障害物あり扱い）。
        self._measure_free_forward_m = 0.0
        self._measure_free_backward_m = 0.0
        # 8-g P3: ADJUST に入った時刻（締め切りタイマの起点）。ADJUST を出たら None。
        self._adjust_enter_ms = None
        # 教示の保存の締め切りの起点（SAVING／SAVING_EXIT に入った時刻。SAVING→
        # SAVING_EXIT では計り直さない。非常停止から戻ったら計り直す）。
        self._teach_save_enter_ms = None
        self._teach_save_timeout_warned = False
        # 8-g P8（§6.9）: 塞がれた理由（evt.blocked の arg_json の reason の
        # ラッチ。/measure/command_state 経由で /measure/status.blocked_reason
        # に出す。理由が無い evt.blocked（試験場内など）は path_blocked）。
        self._measure_blocked_reason = ""
        # WP-ONSITE-F2: /person/targets と /onsite/pins 由来。次の event 受信時に
        # _build_context() が読む（_route_ids / _route_loaded と同じ設計）。
        self._candidate_count = 0
        self._target_selected = False
        self._target_confident = False
        self._pin_kinds: tuple = ()
        # SM-3.1.2-119: /map_session/status（VENUE）の mode。未受信は ""（塞がない）。
        self._venue_mode = ""
        # SM-3.1.2-166・-167: 同じ status の「地図を失った」（未受信は偽）。
        self._route_map_lost = False
        self._venue_map_lost = False
        # WP-MAINT-01: OPCHECK で現在実行中の項目名（T-OPC-01 が受理されたときに
        # ui.check_item の引数から設定し、OPCHECK を抜けるか LIST に戻ったら空に戻す。
        # ctx.check_result は前回値を引きずらないよう _build_context() が
        # evt.check_result のその場の引数からだけ組み立てる（持ち越さない）。
        self._check_item = ""
        # WP-MAINT-02: CALIB で実行中の項目名（ui.calib_item の受理でラッチ。LIST に戻る・
        # CALIB を抜けたら空）と、S3 のプレビューが sane か（calib_runner が /calib/status に
        # 載せる result=="PREVIEW_OK"。T-CAL-04 のガード preview_sane が読む。S3 以外では偽）。
        self._calib_item = ""
        self._calib_preview_sane = False
        # 1b-2 SG-A3: REPLAY で最後に選んだ経路（T-REPLAY-01/-11 の受理でラッチ。
        # C-09c-localize が load_route を再実行するとき、ui.resume_yes の arg に
        # 補完する。TEACH_* の ui.route_select は対象外＝上書きしない。
        # モード名リテラルは書かない（N-1）。state_core.REPLAY_MODE を参照する。
        self._replay_route = {}
        # 1b-7 SG-B3: TEACH で最後に選んだ経路（T-TEACH-01 の受理でラッチ。
        # ask_save／ask_save_if_unsaved に route_id として補完する）。
        self._teach_route = {}
        # D162（SM-3.1.2-012）: 教示（手動）の記録の用意中（route_recorder の
        # evt.record_ready を待つ）と、一度でも REC に入ったか。prep_seq は
        # どの start_record への返事かを見分ける通番。
        self._teach_preparing = False
        self._teach_prep_seq = 0
        self._teach_started = False
        # SM-3.1.2-164: 行き先の入れ替え・引き直しの通番と、最後に増やした時刻。
        self._goal_seq = 0
        self._goal_seq_ms = None

        now = self._now_ms()
        self._boot_ms = now
        self._since_ms = now
        self._last_jog_ms = now
        self._last_screen_msg_ms = now
        self._link_timeout_fired = False

        self._self_effect_handlers = {
            "set_jog": self._eff_set_jog,
            "latch_prev": self._eff_latch_prev,
            "clear_prev": self._eff_clear_prev,
            "set_screen": self._eff_set_screen,
            "mark_arrived": self._eff_mark_arrived,
            "keep_all": self._eff_keep_all,
        }

        self._setup_io()
        self._publish_state()  # N-5: 起動直後から出す

    # ------------------------------------------------------------
    # 起動時セットアップ
    # ------------------------------------------------------------
    def _load_config(self):
        config_dir = os.path.join(get_package_share_directory('th_state'), 'config')
        with open(os.path.join(config_dir, 'transitions.yaml'), encoding='utf-8') as f:
            transitions = yaml.safe_load(f)
        with open(os.path.join(config_dir, 'attributes.yaml'), encoding='utf-8') as f:
            attributes = yaml.safe_load(f)
        with open(os.path.join(config_dir, 'mode_entry.yaml'), encoding='utf-8') as f:
            mode_entry = yaml.safe_load(f)
        return transitions, attributes, mode_entry

    def _setup_io(self):
        state_qos = QoSProfile(
            depth=1,
            reliability=QoSReliabilityPolicy.RELIABLE,
            durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
            history=QoSHistoryPolicy.KEEP_LAST)
        self._pub_state = self.create_publisher(SystemState, '/system/state', state_qos)

        # P2: effect の外部配送。self effect 以外をここに publish する。
        effect_qos = QoSProfile(depth=10, reliability=QoSReliabilityPolicy.RELIABLE,
                                history=QoSHistoryPolicy.KEEP_LAST)
        self._pub_effect = self.create_publisher(StateEffect, '/system/effect', effect_qos)

        # P2: 記録済み経路の一覧。route_recorder が latched で publish する。
        routes_qos = QoSProfile(depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
                                durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
                                history=QoSHistoryPolicy.KEEP_LAST)
        self.create_subscription(RouteList, '/route/catalog', self._on_routes_list, routes_qos)

        # 実際に replay_runner が経路を積んでいるか。PAUSE / SAVED からの ui.run は
        # resume_path を出すだけで経路を読み直さないため、これを guard に使う
        # （route_loaded。2026-09-02 実機「再生を押しても動かない」）。
        status_qos = QoSProfile(depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
                                history=QoSHistoryPolicy.KEEP_LAST)
        self.create_subscription(RouteStatus, '/route/status', self._on_route_status, status_qos)

        # WP-ONSITE-F2: /person/targets（VOLATILE 既定。person_tracker_bridge / stub が
        # RELIABLE/VOLATILE, depth1 で publish。TRANSIENT_LOCAL で購読すると受け取れない）
        pt_qos = QoSProfile(depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
                            history=QoSHistoryPolicy.KEEP_LAST)
        self.create_subscription(PersonTargets, '/person/targets',
                                 self._on_person_targets, pt_qos)

        # /onsite/pins は pin_registrar が transient_local で latched publish する
        pins_qos = QoSProfile(depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
                              durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
                              history=QoSHistoryPolicy.KEEP_LAST)
        self.create_subscription(PinList, '/onsite/pins', self._on_onsite_pins, pins_qos)

        # 1b-6 SG-B6: slam_control の /map_session/status（RELIABLE +
        # TRANSIENT_LOCAL + depth 1。発行側と同じ QoS で購読しないと latched
        # 値を読めない）。slot 別の dirty が未保存（venue_map / map_patch）の種になる。
        # 8-g P5b: instance_id もここでラッチする（meas.goal の map 照合）。
        map_qos = QoSProfile(depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
                             durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
                             history=QoSHistoryPolicy.KEEP_LAST)
        self.create_subscription(MapSessionStatus, '/map_session/status',
                                 self._on_map_session, map_qos)

        # 8-g P5b: 角が描く円の確認（measure_clearance が出す内部トピック。
        # 5 Hz。1 秒届かなければ clear=false とみなす）。
        self.create_subscription(String, '/measure/corner_status',
                                 self._on_measure_corner_status, 10)

        # WP-MAINT-02: calib_runner の /calib/status（reliable depth 5。publisher と同じ）。
        # S3 のプレビューが sane かどうかを T-CAL-04 のガードへ渡すために読む。
        calib_qos = QoSProfile(depth=5, reliability=QoSReliabilityPolicy.RELIABLE,
                               history=QoSHistoryPolicy.KEEP_LAST)
        self.create_subscription(CalibStatus, '/calib/status', self._on_calib_status, calib_qos)

        # DC-6: デプスカメラの結果の有無（中身は読まず、受信した時刻だけを見る）。
        depth_qos = QoSProfile(depth=5, reliability=QoSReliabilityPolicy.RELIABLE,
                               history=QoSHistoryPolicy.KEEP_LAST)
        self.create_subscription(String, '/depth_camera/status',
                                 self._on_depth_status, depth_qos)

        event_qos = QoSProfile(depth=10, reliability=QoSReliabilityPolicy.RELIABLE)
        self.create_subscription(StateEvent, '/system/event', self._on_event, event_qos)

        screen_qos = QoSProfile(depth=5, reliability=QoSReliabilityPolicy.RELIABLE)
        self.create_subscription(
            ActiveScreen, '/ui/active_screen', self._on_active_screen, screen_qos)

        jog_qos = QoSProfile(depth=1, reliability=QoSReliabilityPolicy.BEST_EFFORT)
        self.create_subscription(String, '/ui/jog_lease', self._on_jog_lease, jog_qos)
        # A-15: W-6 を開いている間の心拍（client_id。閉じるときは空文字を 1 回送る）。
        self.create_subscription(String, '/ui/manual_panel', self._on_manual_panel, jog_qos)

        fault_qos = QoSProfile(depth=5, reliability=QoSReliabilityPolicy.RELIABLE)
        self.create_subscription(FaultStatus, '/safety/fault', self._on_fault, fault_qos)
        active_fault_qos = QoSProfile(
            depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
            durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
            history=QoSHistoryPolicy.KEEP_LAST)
        self.create_subscription(ActiveFaults, '/safety/active_faults',
                                 self._on_active_faults, active_fault_qos)

        bool_qos = QoSProfile(depth=10, reliability=QoSReliabilityPolicy.RELIABLE)
        self.create_subscription(Bool, '/safety/estop_hw', self._on_estop_hw, bool_qos)
        self.create_subscription(Bool, '/safety/estop_ui', self._on_estop_ui, bool_qos)

        # 開発モード（connectivity_checker が 1 Hz・transient_local で出す JSON）。
        # auto_brake の項目だけを読む。
        dev_qos = QoSProfile(depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
                             durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
                             history=QoSHistoryPolicy.KEEP_LAST)
        self.create_subscription(String, '/system/dev_mode', self._on_dev_mode, dev_qos)

        self.create_service(UiTrigger, '/system/trigger', self._on_trigger)
        self.create_service(SetFlag, '/system/set_flag', self._on_set_flag)
        self.create_service(MeasureCommand, '/measure/command', self._on_measure_command)
        self.create_service(Trigger, '/shutdown/prepare', self._on_shutdown_prepare)
        self.create_service(Trigger, '/shutdown/execute', self._on_shutdown_execute)

        # 8-g P1（§3.2・§6.1）: /measure/result（reliable, depth 20）と
        # /measure/command_state（内部。reliable・transient_local・depth 1）。
        result_qos = QoSProfile(depth=20, reliability=QoSReliabilityPolicy.RELIABLE,
                                history=QoSHistoryPolicy.KEEP_LAST)
        self._pub_measure_result = self.create_publisher(
            MeasureResult, '/measure/result', result_qos)
        self._pub_command_state = self.create_publisher(
            String, '/measure/command_state', state_qos)

        self.create_timer(_STATE_PUBLISH_PERIOD_S, self._on_timer)

    # ------------------------------------------------------------
    # 責務1・2・3・4: Context を詰めて step() を呼び、effects を配送してラッチする
    # ------------------------------------------------------------
    def _now_ms(self) -> int:
        return self.get_clock().now().nanoseconds // 1_000_000

    def _current_limits(self):
        """derive_limits() を1回だけ呼ぶ（N-13: zone と speed_limit を別呼び出しで
        求めると、途中で now_ms が動いて別時刻の結果になりうる）。呼び出し側は
        必要なフィールド（.zone / .speed_limit）をこの1回の結果から取り出すこと。
        ここで返る .speed_limit は画面由来のみ（N-15: モード由来との合成は
        呼び出し側 `_publish_state()` が `combine_speed_limits()` で行う）。"""
        window_s = self.get_parameter('ui_active_window_s').value
        return derive_limits(self._screens, self._now_ms(), window_s)

    def _dev_auto_brake(self) -> bool:
        """開発モードの項目 auto_brake が実効か。未受信・失効・壊れた JSON は偽。"""
        return dev_item_effective(self._dev_raw, self._now_ms(), self._dev_recv_ms,
                                  DEV_ITEM_AUTO_BRAKE)

    def _on_dev_mode(self, msg):
        self._dev_raw = msg.data
        self._dev_recv_ms = self._now_ms()

    def _refresh_auto_brake(self, zone: str) -> bool:
        """1b-15 SG-B10: 自動ブレーキの実効値を決めて _flags に反映する。

        切り替えを許さない状況（自律系の走行・待機など）に入ったら、古い要求は捨てる
        （次にジョグへ入ったとき OFF が勝手に復活しない）。ゾーン NA（画面途絶を含む）は
        要求があっても ON（auto_brake.effective_auto_brake）。"""
        attrs = self.core.attributes(self.mode)
        dev = self._dev_auto_brake()
        # 開発モードの項目が外れた（OFF・項目を外した・3 秒以上来ない）ら、自律系での
        # OFF 要求は捨てて ON に戻す（10 Hz のタイマーが毎回通る）。
        panel = self._panel_open()
        # D73（2026-11-27）: 試験準備（PREP）は W-6 の知らせが無くても切り替えられる。
        # ただし使用中の端末が居る間だけ（在席が無いとゾーン NA で元々 ON だが、
        # 在席が戻ったときに OFF が復活しないよう要求自体を捨てる）。
        prep = (self.mode == PREP_MODE)
        presence = prep and self._presence_active
        if self._auto_brake_override is not None:
            # パネルだけ・PREP だけで許されている要求は、状態が変わったら捨てる
            # （A-15 / D73）。ジョグ中は変化を許す（ジョグを始めたための
            # 自律の一時停止など）ので、その間は基準の状態を追従させる。
            # PREP を抜けた（モード変更）ときは _process 側で既に捨てている。
            panel_only = not override_allowed(attrs, self._jog_active, dev, False)
            if not override_allowed(attrs, self._jog_active, dev, panel, presence):
                self._auto_brake_override = None
            elif panel_only and self.state != self._override_state:
                self._auto_brake_override = None
            elif not panel_only:
                self._override_state = self.state
        # 不正な文字列は spec の既定（場外 OFF・場内 ON）に倒す（安全側）。
        outdoor = str(self.get_parameter(
            'auto_brake_default_outdoor').value).lower() == 'on'
        indoor = str(self.get_parameter(
            'auto_brake_default_indoor').value).lower() != 'off'
        value = effective_auto_brake(attrs, zone, self._jog_active,
                                     self._auto_brake_override, dev, panel,
                                     presence, outdoor, indoor)
        self._flags["auto_brake"] = value
        return value

    def _build_context(self, event: str, arg: dict) -> Context:
        zone = self._current_limits().zone
        self._refresh_auto_brake(zone)
        flags = dict(self._flags)
        flags["jog_active"] = self._jog_active
        # WP-MAINT-01: check_item は OPCHECK で現在実行中の項目名（自分がラッチする。
        # 下の _process() 参照）。check_result は evt.check_result のその場の引数
        # からだけ取る（前回値を引きずらない。ほかの event の arg には result キーが
        # 無いので event 名で絞る）。
        check_result = str((arg or {}).get('result') or '') if event == 'evt.check_result' else ''
        # 8-g P5a: 自律測定の入口ガード（-120）と入り直し拒否（-130・-142）の材料。
        link_ok, link_reason = self._measure_link_check()
        # #64: UI 非常停止の解除を判定するときだけ、UI_DISCONNECTED を
        # 解消済みとして数える（解除の合図自体が疎通の証拠。ラッチ自体は
        # 書き換えない。他のフォルトが残れば active のまま）。
        eff_fault = effective_fault_on_ui_release(
            event, self._fault_active, self._fault_severity,
            self._fault_type, self._active_fault_types)
        return Context(
            prev_mode=self.prev_mode,
            prev_state=self.prev_state,
            prev_sub=self.prev_sub,
            flags=flags,
            zone=zone,
            candidate_count=self._candidate_count,
            target_selected=self._target_selected,
            target_confident=self._target_confident,
            fault_active=eff_fault.active,
            fault_severity=eff_fault.severity,
            fault_type=eff_fault.fault_type,
            hw_estop=self._hw_estop,
            ui_estop=self._ui_estop,
            route_ids=tuple(self._route_ids),
            route_loaded=self._route_loaded,
            route_at_end=self._route_at_end,
            route_reverse=self._route_reverse,
            route_robot_end=self._route_robot_end,
            pin_kinds=self._pin_kinds,
            venue_unloaded=(self._venue_mode == "UNLOADED"),
            route_map_lost=self._route_map_lost,
            venue_map_lost=self._venue_map_lost,
            measure_link_ok=link_ok,
            measure_link_reason=link_reason,
            measure_reentry_required=self._measure_reentry_required,
            measure_corner_clear=self._measure_corner_check(),
            measure_corner_inner_clear=self._measure_corner_inner_check(),
            measure_ring_bearings=self._measure_ring_bearings_check(),
            measure_map_instance_id=self._measure_map_instance_id,
            measure_prev_state=self._measure_prev_state,
            measure_free_forward_m=self._measure_free_forward_m,
            measure_free_backward_m=self._measure_free_backward_m,
            camera_present=False,
            check_item=self._check_item,
            check_result=check_result,
            calib_item=self._calib_item,
            calib_preview_sane=self._calib_preview_sane,
            # 1b-11 SG-B14: 経路を積んでおり、かつその経路に地図があるときだけ
            # 真（T-REPLAY-08 の map_update ガードの材料。条件の選び方は報告参照）。
            map_update_available=bool(self._route_loaded and self._route_has_map),
            teach_preparing=self._teach_preparing,
            teach_not_started=(self.mode == TEACH_MANUAL_MODE and not self._teach_started),
            now_ms=self._now_ms(),
            recoverable_fault_types=self._recoverable_fault_types(),
            estop_from_ui=self._estop_from_ui,
            arg=arg or {},
        )

    def _process(self, event: str, arg: dict, requester: str):
        """§4.2 の6責務のうち 1〜4。呼び出し元が publish する（責務6）。"""
        # N-2: リース時刻は accepted の採否と無関係に更新する（§5・パケット§4.2の例示コード）。
        if event == "ui.jog.hold":
            self._last_jog_ms = self._now_ms()

        # 8-g P3（§6.4）: 進行中でない command_id の evt.adjust_done（非常停止の
        # あとに遅れて届いたものなど）は捨てる（遷移しない・結果も出さない）。
        if event == "evt.adjust_done" and arg is not None:
            done_id = str(arg.get("command_id") or "")
            if done_id != self._measure_ledger.pending_command_id:
                return Decision(False, self.mode, self.state, (),
                                "", "")

        # WP-MAINT-02: CALIB の遷移は effect 引数に `$arg.item` を使う（T-CAL-02〜09）。
        # ui.calib_next / ui.abort / 各 evt.* の送り手が item を付け忘れても、ラッチ済みの
        # 実行中項目で補う（付いていれば送り手の値を優先）。
        if self.mode == CALIB_MODE and self._calib_item and not (arg or {}).get('item'):
            arg = dict(arg or {}, item=self._calib_item)

        # 1b-2 SG-A3: C-09c-localize の load_route{route_id, reverse} は
        # `$arg.id` / `$arg.reverse` で解決する。ui.resume_yes の送り手は経路を
        # 知らないので、ラッチ済みの選択で補う（付いていれば送り手の値を優先。
        # 上の calib_item と同じ作法）。
        # SM-3.1.1-14（2026-10-14）: C-11-localize も同じ解決なので
        # ui.carry_resume にも同じ補完を入れる。
        if event in ("ui.resume_yes", "ui.carry_resume") and self._replay_route:
            merged = dict(self._replay_route)
            merged.update(arg or {})
            # D130: 向きは機体側のいまの値だけを使う（画面の指定は取らない）。
            # 控えに無ければ None＝replay_runner が機体のいる側から決める。
            merged["reverse"] = self._replay_route.get("reverse")
            arg = merged

        ctx = self._build_context(event, arg)
        decision = self.core.step(self.mode, self.state, event, ctx)
        if (not decision.accepted
                and decision.reject_reason_key == "recoverable_fault_active"):
            # SM-3.1.1-19: 拒否理由といま残っているフォルト名を W-1 で見せる。
            decision = _dc_replace(decision, effects=(Effect(
                name="open_window",
                args={"id": "W-1", "reason_key": decision.reject_reason_key,
                      "fault_types": list(ctx.recoverable_fault_types)},
            ),))

        # prev_sub のラッチ（§7 の latch_prev とは別物。PAUSE に新規で入るときだけ記録する。
        # 走行状態から PAUSE に入る直前の内部状態を 1 段だけ保持する一般化ルール。
        # mode 名を見ずに to_state だけで判定するので N-1 に触れない。
        # 2026-09-10 現在 `$prev_sub` を参照する遷移は無い（PREP が PAUSE を廃止。
        # DetailedDesign-state.md §4.2 PREP）が、将来用にラッチは残す。
        if decision.to_state == "PAUSE" and self.state != "PAUSE":
            self.prev_sub = self.state

        # 1b-1 SG-A12: PAUSE に入った理由を記録する（/system/state.pause_reason。
        # 端末が離れていた間に PAUSE に落ちても、戻ってきた端末は一回きりの
        # effect（open_window）を受け取れないため、状態から再開確認を出す）。
        # 新規で入るときだけ立て、PAUSE 中の別事象では保つ。抜けたら ""。
        if decision.to_state == "PAUSE" and self.state != "PAUSE":
            self._pause_reason = _PAUSE_REASON_BY_EVENT.get(event, "")
        elif decision.to_state != "PAUSE":
            self._pause_reason = ""

        # 8-g P5b（§6.2「停止」）: 自律測定が NAV・ALIGN・BLOCKED・WAIT から
        # PAUSE に入ったとき（meas.stop・ジョグ・回復フォルト・途絶）、および
        # 非常停止・手押しから PAUSE へ戻ったとき（prev_state。clear_prev の
        # 効果より前に読む。prev_state 自体は ESTOP/CARRY の復帰で消える）、
        # 止める前の状態を覚える。meas.start のガードがこれを見る。
        # モード名リテラルは書かない（N-1）。state_core の参照点を使う。
        if (self.mode == AUTO_MEASURE_MODE
                and decision.to_mode == AUTO_MEASURE_MODE
                and decision.to_state == "PAUSE"
                and self.state != "PAUSE"):
            self._measure_prev_state = self.state
        elif (self.mode in (ESTOP_MODE, CARRY_MODE)
                and decision.to_mode == AUTO_MEASURE_MODE
                and decision.to_state == "PAUSE"
                and self.prev_mode == AUTO_MEASURE_MODE):
            # 止める前の状態をそのまま入れる（WAIT も含む。PAUSE なら今の値を保つ）。
            if self.prev_state in ("NAV", "ALIGN", "BLOCKED", "WAIT", "ADJUST"):
                self._measure_prev_state = self.prev_state
        # PAUSE から meas.start・meas.abort で抜けたときは、止める前の状態は
        # もう要らない（古いまま残すと、次の meas.start が捨てた目的地へ行く）。
        if (decision.accepted and event in ("meas.start", "meas.abort")
                and self.state == "PAUSE"):
            self._measure_prev_state = ""

        # 1b-7 SG-B3: ask_save／ask_save_if_unsaved に教示の経路 id を添える
        # （C-09c-localize の route 補完と同じ作法。送り手の値は優先しない——
        # この 2 effect の args は遷移表では空で、ここで決めるのが唯一の出どころ）。
        # W-4 に「どの経路か」を出すため。latch が空（教示を選んでいない）なら
        # 何も付けない。**_apply_effects の前に行う**（/system/effect に出る args に載せるため。
        # 後ろだと戻り値の decision にしか載らず、WebUI の W-4 に経路名が出なかった）。
        # 下の _teach_route を空にする処理より前でなければならない。
        if decision.accepted and self._teach_route.get("id") and any(
                e.name in ("ask_save", "ask_save_if_unsaved") for e in decision.effects):
            decision = _dc_replace(
                decision,
                effects=tuple(
                    _dc_replace(e, args={**(e.args or {}),
                                         "route_id": self._teach_route["id"]})
                    if e.name in ("ask_save", "ask_save_if_unsaved") else e
                    for e in decision.effects))

        # SM-3.1.2-164／-060: 行き先の入れ替え・引き直しには通番を添える。
        # venue_navigator はそれ以降の evt.blocked／unblocked に同じ通番を付け、
        # 古い通番（前の行き先の遅れて届いた事象）は _on_event で捨てる。
        # from_mode は「同じ行き先か」の判定用（状態の配信と effect の到着順は不定）。
        if decision.accepted and self.mode in ONSITE_NAV_MODES and any(
                e.name in ("change_goal", "replan") for e in decision.effects):
            self._goal_seq += 1
            self._goal_seq_ms = self._now_ms()
            decision = _dc_replace(
                decision,
                effects=tuple(
                    _dc_replace(e, args={**(e.args or {}), "goal_seq": self._goal_seq,
                                         "from_mode": self.mode})
                    if e.name in ("change_goal", "replan") else e
                    for e in decision.effects))

        # D162（SM-3.1.2-012）: 教示（手動）の経路選択。記録の用意が終わるまで
        # スティックを受け付けない。start_record に通番を添え、route_recorder が
        # 同じ通番の evt.record_ready を返す。
        if (decision.accepted and event == "ui.route_select"
                and decision.to_mode == TEACH_MANUAL_MODE):
            self._teach_preparing = True
            self._teach_started = False
            self._teach_prep_seq += 1
            decision = _dc_replace(
                decision,
                effects=tuple(
                    _dc_replace(e, args={**(e.args or {}), "prep_seq": self._teach_prep_seq})
                    if e.name == "start_record" else e
                    for e in decision.effects))

        self._apply_effects(decision.effects, requester)

        self._last_reject_reason = "" if decision.accepted else decision.reject_reason_key

        old_mode = self.mode
        _old_state = self.state
        self.mode = decision.to_mode
        self.state = decision.to_state

        # 8-g P3（§6.4）: ADJUST の入り・出たときの台帳処理。
        # - 入った時刻を覚える（締め切りタイマの起点）。
        # - 出たとき、進行中の turn／translate を CANCELLED で終える
        #   （理由は出た契機。evt.adjust_done は DONE）。
        _was_adjust = (old_mode in (AUTO_MEASURE_MODE, AT_PANEL_MODE, AT_HOME_MODE)
                       and _old_state == "ADJUST")
        _now_adjust = (self.mode in (AUTO_MEASURE_MODE, AT_PANEL_MODE, AT_HOME_MODE)
                       and self.state == "ADJUST")
        # D162: 教示（手動）で一度でも REC に入ったら「保存する経路がある」。
        # 教示を抜けたら（非常停止・手押しは戻るので除く）用意中の扱いを捨てる。
        if self.mode == TEACH_MANUAL_MODE and self.state == "REC":
            self._teach_started = True
        if self.mode not in TEACH_MODES and self.mode not in (ESTOP_MODE, CARRY_MODE):
            self._teach_preparing = False

        # 2026-12-15: 教示の保存中（書き出し中）の入り・出。SAVING→SAVING_EXIT は
        # 保存中のままなので計り直さない。モード名リテラルは書かない（N-1）。
        _save_states = ("SAVING", "SAVING_EXIT")
        _was_save = old_mode in TEACH_MODES and _old_state in _save_states
        _now_save = self.mode in TEACH_MODES and self.state in _save_states
        if _now_save and not _was_save:
            self._teach_save_enter_ms = self._now_ms()
        elif _was_save and not _now_save:
            self._teach_save_enter_ms = None
        if _now_adjust and not _was_adjust:
            self._adjust_enter_ms = self._now_ms()
        if _was_adjust and not _now_adjust:
            self._adjust_enter_ms = None
        if (decision.accepted and _was_adjust and not _now_adjust
                and self._measure_ledger.pending_command in ("meas.turn", "meas.translate")):
            _adjust_id = self._measure_ledger.pending_command_id
            if event == "evt.adjust_done":
                _rec = self._measure_ledger.complete(_adjust_id, RESULT_DONE, "")
            else:
                _reason_map = {
                    "sys.adjust_timeout": "adjust_timeout",
                    "meas.stop": "stopped",
                    "meas.abort": "aborted",
                    "fault.recoverable": "fault",
                    "ui.jog.hold": "jog",
                    "evt.measure_link_lost": "link_lost",
                    "sys.depth_camera_lost": "fault",
                    "ui.estop.press": "estop",
                    "hw.estop.press": "carry",
                    "fault.critical": "estop",
                    "evt.adjust_failed": str((arg or {}).get("reason") or "adjust_failed"),
                }
                _rec = self._measure_ledger.complete(
                    _adjust_id, RESULT_CANCELLED,
                    _reason_map.get(event, "mode_exit"))
            if _rec is not None:
                self._publish_result(_rec)
        # 8-g P5b（-124）: 自律測定の ALIGN → WAIT（evt.align_done）で、目的地の
        # command_id に ARRIVED をちょうど 1 回出す（台帳が 1 回だけを保つ）。
        # それ以外の align_done（試験場内等）はここでは扱わない。
        if (decision.accepted and event == "evt.align_done"
                and old_mode == AUTO_MEASURE_MODE
                and self.mode == AUTO_MEASURE_MODE
                and self.state == "WAIT"
                and self._measure_ledger.pending_command == "meas.goal"):
            goal_id = self._measure_ledger.pending_command_id
            record = self._measure_ledger.complete(
                goal_id, RESULT_ARRIVED, "")
            if record is not None:
                self._publish_result(record)

        # 「測定の続きにいる」を立てる（AUTO_MEASURE に入った遷移。8-g P2 では
        # AT_PANEL/WORKING（停止命令の間）も「測定の続き」として台帳の片付けの
        # 対象にする。AUTO_MEASURE の挙動は変えない）。
        if (self.mode == AUTO_MEASURE_MODE
                or (self.mode in (AT_PANEL_MODE, AT_HOME_MODE)
                    and self.state == "WORKING")):
            self._measure_in_session = True
        # 8-g P5a（§3.2・§6.2 結果の台帳）: 自律測定の続きから抜けたら、残っている
        # 指示を CANCELLED で終え、速度上限と入り直し要否を下ろす。
        # ESTOP／CARRY は恒常性一時の遷移（押下前のモードへ戻る）なので抜けない
        # （-142 は「抜けて入り直すまで」下がらない）。ESTOP／CARRY を挟んで
        # IDLE などへ出ても、続き flag が残っているのでここで片付ける。
        # ESTOP／CARRY から AUTO_MEASURE へ戻る道では flag が残り、
        # new mode が AUTO_MEASURE なので片付けない。
        # 「測定の続き」に留まる遷移（AUTO_MEASURE・ESTOP/CARRY の恒常一時の
        # 遷移・AT_PANEL/WORKING の内部遷移）では片付けない。
        _in_continuation = (
            self.mode in (AUTO_MEASURE_MODE, ESTOP_MODE, CARRY_MODE)
            or (self.mode in (AT_PANEL_MODE, AT_HOME_MODE)
                and self.state in ("WORKING", "ADJUST")))
        if self._measure_in_session and not _in_continuation:
            reason = ("finished" if event in ("meas.finish", "meas.done")
                      else "mode_exit")
            for record in self._measure_ledger.cancel_all(
                    reason, exclude=self._measure_current_command_id):
                self._publish_result(record)
            self._measure_v_cap_mps = 0.0
            self._measure_w_cap_radps = 0.0
            self._measure_a_cap_mps2 = 0.0
            self._measure_alpha_cap_radps2 = 0.0
            self._measure_reentry_required = False
            self._measure_prev_state = ""
            self._measure_in_session = False

        # 1b-15 SG-B10: モードに入ったら自動ブレーキは既定（ゾーン既定）に戻す。
        if self.mode != old_mode:
            self._auto_brake_override = None

        # WP-MAINT-01: check_item のラッチ。T-OPC-01（ui.check_item 受理）で開始した
        # 項目名を持ち越し、OPCHECK を抜けるか LIST に戻ったら空に戻す
        # （guards.py の _checking_estop_item 等はこの持ち越し値を読む）。
        # モード名リテラルは書かない（N-1）。state_core.OPCHECK_MODE を参照する。
        if event == "ui.check_item" and decision.accepted:
            self._check_item = str((arg or {}).get('item') or '')
        if self.mode != OPCHECK_MODE or self.state == "LIST":
            self._check_item = ""

        # WP-MAINT-02: calib_item のラッチ（check_item と同じ作法）。T-CAL-01 の受理で
        # 項目名を持ち越し、LIST に戻る／CALIB を抜けたら空に戻す。プレビューの sane は
        # S3 にいる間だけ有効（S3 を出たら偽に戻す。次の S3 で calib_runner が出し直す）。
        if event == "ui.calib_item" and decision.accepted:
            self._calib_item = str((arg or {}).get('item') or '')
        if self.mode != CALIB_MODE or self.state == "LIST":
            self._calib_item = ""
        if self.mode != CALIB_MODE or self.state != "S3":
            self._calib_preview_sane = False

        # 1b-2 SG-A3: REPLAY の経路選択のラッチ（check_item と同じ作法）。
        # T-REPLAY-01/-11（ui.route_select 受理）で id / reverse を持ち越す。
        # ESTOP をまたいで使う（C-09c-localize）ので、REPLAY を抜けても捨てない
        # （prev_mode / prev_state と同じく「押下前の情報」として保持する）。
        # 次に REPLAY で選び直せば上書きされる。
        # モード名リテラルは書かない（N-1）。state_core.REPLAY_MODE を参照する。
        if event == "ui.route_select" and decision.accepted and self.mode == REPLAY_MODE:
            # D130: 向きはここでは持たない。/route/status が決まったと言ってから
            # 写す（_on_route_status）。
            self._replay_route = {"id": (arg or {}).get("id")}

        # 1b-7 SG-B3: TEACH の経路選択のラッチ（_replay_route と同じ作法）。
        # T-TEACH-01（ui.route_select 受理）で id を持ち越す。教示系モードを
        # 抜けても捨てない（ask_save／ask_save_if_unsaved に添えて WebUI の
        # W-4 に「どの経路か」を出すため）。次に教示で選び直せば上書きされ、
        # finalize_route／discard_route の受理で空に戻す（記録が解決済み）。
        # モード名リテラルは書かない（N-1）。state_core.TEACH_MODES を参照する。
        if event == "ui.route_select" and decision.accepted and self.mode in TEACH_MODES:
            self._teach_route = {"id": (arg or {}).get("id")}
        # 2026-12-15: finalize_route の受理では空にしない（書き出しに失敗して FINISH／PAUSE
        # へ戻ったとき、W-4 に経路名が出る）。保存の成功（evt.route_saved／_no_map の受理）
        # か破棄（discard_route）で空に戻す。
        # IDLE の W-4「保存」（T-IDLE-01。記録の連続性切れで抜けたあと）の finalize_route は、
        # 結果の事象を教示系モードでしか返さない（route_recorder）ので、行き先が教示系でない
        # ときは受理の時点で空にする。教示系に留まる（SAVING／SAVING_EXIT）ときは残す。
        if decision.accepted and (
                event in ("evt.route_saved", "evt.route_saved_no_map")
                or any(e.name == "discard_route" for e in decision.effects)
                or (self.mode not in TEACH_MODES
                    and any(e.name == "finalize_route" for e in decision.effects))):
            self._teach_route = {}

        # brief-tracker-default-off §3.1: 「動かさない」モードへ遷移したら
        # tracker_enabled を自動で false に落とす（ESTOP / CARRY は対象外。
        # 判定は tracker_policy.py に集約。N-1 のためモード名はここに書かない）。
        # 「モードが変わった」ときだけ（同モード内の state 遷移では落とさない）。
        if (decision.accepted and self.mode != old_mode
                and self._flags["tracker_enabled"] and tracker_autostop(decision.to_mode)):
            self._flags["tracker_enabled"] = False
            self.get_logger().info(
                '「動かさない」モードへ遷移したため tracker_enabled=false に自動停止した')

        # WP-TRANSIT-03（Spec-modes.md §9）: 「入ると起動」のモードへ遷移したら
        # tracker_enabled を自動で true に起こす（自動停止と対。ESTOP / CARRY を
        # 挟んでも値は変わらない。判定は tracker_policy.py に集約。N-1）。
        if (decision.accepted and self.mode != old_mode
                and not self._flags["tracker_enabled"]
                and tracker_autoon(decision.to_mode)):
            self._flags["tracker_enabled"] = True
            self.get_logger().info(
                '人物追跡が要るモードへ遷移したため tracker_enabled=true に自動起動した')

        # ESTOP が UI ボタン起因かどうかのラッチ（SM-3.1.1-11。guards._estop_resume_prev が読む）。
        # ESTOP を離れたらクリア。UI ボタンで ESTOP に入ったら True、重大フォルトで入ったら False。
        # モード名リテラルは書かない（N-1）。state_core.ESTOP_MODE を参照する。
        if self.mode != ESTOP_MODE:
            self._estop_from_ui = False
        elif decision.accepted and event == "ui.estop.press":
            self._estop_from_ui = True
        elif decision.accepted and event == "fault.critical":
            self._estop_from_ui = False

        return decision

    def _apply_effects(self, effects, requester: str):
        for eff in effects:
            handler = self._self_effect_handlers.get(eff.name)
            if handler is not None:
                handler(eff.args, requester)
                continue
            dest = _EFFECT_DESTINATIONS.get(eff.name, "unknown")
            # P2: self effect 以外は /system/effect に流す（宛先ノードが購読して実行する）。
            out = StateEffect()
            out.header.stamp = self.get_clock().now().to_msg()
            out.name = eff.name
            out.dest = dest
            out.args_json = json.dumps(eff.args or {})
            self._pub_effect.publish(out)
            self.get_logger().info(
                f"effect '{eff.name}' args={eff.args} -> 宛先 '{dest}' に /system/effect で配送")

    # --- self effects（th_state 自身が処理する。state.md §3.3） ---
    def _eff_set_jog(self, args, requester):
        self._jog_active = bool(args.get('on'))

    def _eff_latch_prev(self, args, requester):
        # mode ∈ {ESTOP, CARRY} での抑制は StateCore._decide() が既に行っている（N-3）。
        # ここでは pre-transition の self.mode/self.state をそのまま記録するだけでよい。
        self.prev_mode = self.mode
        self.prev_state = self.state

    def _eff_clear_prev(self, args, requester):
        self.prev_mode = ""
        self.prev_state = ""

    def _eff_set_screen(self, args, requester):
        # ui.screen トリガ（/system/trigger、requester を client_id とみなす）による
        # ゾーン再計算の宣言。/ui/active_screen トピックと同じ辞書を更新する。
        screen_id = args.get('screen_id')
        if not screen_id or not requester:
            return
        now = self._now_ms()
        self._screens[requester] = ScreenInput(
            screen_id=screen_id, interacting=True, last_input_ms=now,
            last_seen_ms=now)
        self._last_screen_msg_ms = now

    def _eff_mark_arrived(self, args, requester):
        kind = args.get('kind') or ""
        self._last_event = f"evt.arrived:{kind}" if kind else "evt.arrived"

    def _eff_keep_all(self, args, requester):
        pass  # 意図的な no-op（state.md §3.3: 「何もしない」）。

    # ------------------------------------------------------------
    # 入口: /system/trigger（ui.* のみ）
    # ------------------------------------------------------------
    def _on_trigger(self, req, res):
        if not req.trigger.startswith("ui."):
            res.accepted = False
            res.reject_reason_key = "not_allowed"
            res.mode = self.mode
            res.state = self.state
            return res

        arg = self._parse_arg_json(req.arg_json)
        decision = self._process(req.trigger, arg, req.requester)
        self._publish_state()

        res.accepted = decision.accepted
        res.reject_reason_key = decision.reject_reason_key
        res.mode = self.mode
        res.state = self.state
        return res

    # ------------------------------------------------------------
    # 入口: /measure/command（meas.* のみ。§5・§6.1）
    # ------------------------------------------------------------
    def _measure_corner_check(self):
        """角が描く円の確認の実効値。/measure/corner_status が 1 秒届かなければ
        False（確認できていない。DetailedDesign-measure.md §6.2 P5b）。"""
        if self._measure_corner_recv_ms is None:
            return False
        if self._now_ms() - self._measure_corner_recv_ms >= _MEASURE_CORNER_STALE_MS:
            return False
        return bool(self._measure_corner_clear)

    def _measure_corner_inner_check(self):
        """二段の円の内側の確認の実効値（1 秒届かなければ False）。"""
        if self._measure_corner_recv_ms is None:
            return False
        if self._now_ms() - self._measure_corner_recv_ms >= _MEASURE_CORNER_STALE_MS:
            return False
        return bool(self._measure_corner_inner_clear)

    def _measure_ring_bearings_check(self):
        """「間」の方位の実効値（1 秒届かなければ空＝塞がり側ではないが、
        内側の実効値が False なのでガード側では塞ぐ。§6.9）。"""
        if self._measure_corner_recv_ms is None:
            return ()
        if self._now_ms() - self._measure_corner_recv_ms >= _MEASURE_CORNER_STALE_MS:
            return ()
        return tuple(self._measure_ring_bearings)

    def _measure_link_check(self):
        """measure_link の生存の実効値。(ok, reject_reason)。

        3 秒どちらも来なければ途絶（measure_link が落ちたとき）。途絶の
        理由が version_mismatch なら version_mismatch、ほかは link_lost。
        """
        if self._measure_link_recv_ms is None:
            return False, "link_lost"
        if self._now_ms() - self._measure_link_recv_ms >= _MEASURE_LINK_STALE_MS:
            return False, "link_lost"
        if self._measure_link_ok:
            return True, ""
        if self._measure_link_reason == "version_mismatch":
            return False, "version_mismatch"
        return False, "link_lost"

    def _publish_result(self, record):
        msg = MeasureResult()
        msg.header.stamp = self.get_clock().now().to_msg()
        msg.command_id = record.command_id
        msg.command = record.command
        msg.result = record.result
        msg.reason = record.reason
        self._pub_measure_result.publish(msg)

    def _publish_command_state(self):
        """/measure/command_state（変わったときだけ出す。§6.1）。"""
        payload = json.dumps({
            "pending_command_id": self._measure_ledger.pending_command_id,
            "pending_command": self._measure_ledger.pending_command,
            "reentry_required": self._measure_reentry_required,
            "blocked_reason": self._measure_blocked_reason,
            "v_cap_mps": self._measure_v_cap_mps,
            "w_cap_radps": self._measure_w_cap_radps,
            "a_cap_mps2": self._measure_a_cap_mps2,
            "alpha_cap_radps2": self._measure_alpha_cap_radps2,
        })
        if payload == self._last_command_state_json:
            return
        self._last_command_state_json = payload
        msg = String()
        msg.data = payload
        self._pub_command_state.publish(msg)

    def _on_measure_command(self, req, res):
        # 判定の順は §6.1 の表のとおり。
        # ① bad_argument（ui.* を含む非 meas.*・command_id 空・未知の meas.*・
        #    meas.translate の side が FORWARD／BACKWARD 以外）
        reason = validate_measure_command(
            req.command_id, req.command, req.side,
            angle_rad=req.angle_rad, distance_m=req.distance_m,
            v_max_mps=req.v_max_mps, w_max_radps=req.w_max_radps,
            a_max_mps2=req.a_max_mps2, alpha_max_radps2=req.alpha_max_radps2)
        if reason:
            res.accepted = False
            res.reject_reason = reason
            res.mode = self.mode
            res.state = self.state
            return res
        # ② 版の食い違い ③ 途絶
        link_ok, link_reason = self._measure_link_check()
        if not link_ok:
            res.accepted = False
            res.reject_reason = link_reason
            res.mode = self.mode
            res.state = self.state
            return res
        # ④ 遷移表に行が無い・ガードで落ちる → state_not_accepting
        #    （ガードが理由キーを持つならそれ）。P1 では遷移表に meas.* の
        #    行が無いので、すべての meas.* がここで拒否される（仕様どおり）。
        # 8-g P5b: 指示の引数（x・y・yaw・map_instance_id ほか）と command_id を
        # 遷移表の arg に渡す（ガードの map 照合・effect measure_goal が読む）。
        arg = {
            "command_id": req.command_id,
            "map_instance_id": req.map_instance_id,
            "x": float(req.x), "y": float(req.y), "yaw": float(req.yaw),
            "angle_rad": float(req.angle_rad), "side": req.side,
            "distance_m": float(req.distance_m),
        }
        ctx = self._build_context(req.command, arg)
        decision = self.core.step(self.mode, self.state, req.command, ctx)
        if not decision.accepted:
            res.accepted = False
            res.reject_reason = (
                decision.reject_reason_key
                if decision.reject_reason_key not in ("", "not_allowed")
                else "state_not_accepting")
            res.mode = self.mode
            res.state = self.state
            return res
        # 8-g P5a（§6.2 結果の台帳）: 受理の判定 → 台帳への記録 → 遷移の実行。
        # command_id が重複（進行中・完了済み）したら遷移せず bad_argument。
        if not self._measure_ledger.accept(req.command_id, req.command):
            res.accepted = False
            res.reject_reason = "bad_argument"
            res.mode = self.mode
            res.state = self.state
            return res
        # 遷移を実行する（P5 で遷移表に meas.* の行が入ってから到達する）。
        # 8-g P5a: モードを抜ける遷移で「残りを CANCELLED」を数えるとき、
        # 自分（meas.finish は DONE で終わる）を除外するために command_id を渡す。
        self._measure_current_command_id = req.command_id
        try:
            self._process(req.command, arg, "")
        finally:
            self._measure_current_command_id = None
        # 8-g P5b（-131）: meas.abort は目的地を CANCELLED（aborted）で終える
        # （abort 自身はすぐ DONE）。PAUSE に落ちただけでは結果を出さない
        # （§3.2。目的地は meas.start で続く）。
        if req.command == "meas.abort":
            for record in self._measure_ledger.cancel_all(
                    "aborted", exclude=req.command_id):
                self._publish_result(record)
        # 8-g P5c（§6.6）: meas.set_limits は状態を変えず、4 つまとめて置き換える
        # （0 は指定なし＝その項目は外れる）。_process の片付け（続きでない）に
        # よるリセットのあとに置くので、受理した値が残る。
        if req.command == "meas.set_limits":
            self._measure_v_cap_mps = float(req.v_max_mps)
            self._measure_w_cap_radps = float(req.w_max_radps)
            self._measure_a_cap_mps2 = float(req.a_max_mps2)
            self._measure_alpha_cap_radps2 = float(req.alpha_max_radps2)
        if req.command in IMMEDIATE_MEASURE_COMMANDS:
            record = self._measure_ledger.complete(
                req.command_id, RESULT_DONE, "")
            if record is not None:
                self._publish_result(record)
        self._publish_command_state()
        self._publish_state()
        res.accepted = True
        res.reject_reason = ""
        res.mode = self.mode
        res.state = self.state
        return res

    # ------------------------------------------------------------
    # 入口: /system/event（evt.* のみ）
    # ------------------------------------------------------------
    def _on_event(self, msg):
        if not msg.event.startswith("evt."):
            self.get_logger().warn(
                f"/system/event に名前空間外のイベント '{msg.event}' "
                f"(source={msg.source_node}) が来た。名前空間の分離により無視する（§11-7）")
            return
        arg = self._parse_arg_json(msg.arg_json)
        # D162: 教示（手動）の記録の用意ができた（遷移表には流さない）。通番が
        # 違うもの（前の教示への返事）は捨てる。非常停止中に届いても受ける。
        if msg.event == "evt.record_ready":
            if self._teach_preparing and arg.get("prep_seq") == self._teach_prep_seq:
                self._teach_preparing = False
                self._publish_state()
            return
        # SM-3.1.2-164: 前の行き先の塞がれた／空いたが、入れ替えのあとに届いた
        # ものは捨てる（新しい移動を止めない）。通番の無いもの（0 扱い）は入れ替えを
        # まだ受け取っていない venue_navigator。期限は venue 側の起動し直しで
        # 通番が合わなくなったまま捨て続けないため。
        if (msg.source_node == "venue_navigator"
                and msg.event in ("evt.blocked", "evt.unblocked")
                and self._goal_seq_ms is not None
                and self._now_ms() - self._goal_seq_ms < _STALE_GOAL_EVENT_MS
                and arg.get("goal_seq", 0) != self._goal_seq):
            self.get_logger().info(
                f"前の行き先の {msg.event} が遅れて届いた → 捨てる")
            return
        # 8-g P8（§6.9）: 塞がれた理由を覚える。理由が無い evt.blocked
        # （試験場内など）は path_blocked。塞がれて止まっている間だけ
        # /measure/status に出るので、unblocked で下ろし直す。
        if msg.event == "evt.blocked":
            _reason = str(arg.get("reason") or "")
            self._measure_blocked_reason = (
                _reason if _reason in (
                    "goal_obstacle", "corner_obstacle", "path_unknown")
                else "path_blocked")
        elif msg.event == "evt.unblocked":
            self._measure_blocked_reason = ""
        # 8-g P1（§6.1）: measure_link の生存をラッチする（理由も）。
        # 8-g P5a（-133・§6.2）: evt.measure_link_lost はラッチの値が変わったときだけ
        # 遷移表へ流す（1 Hz の出し直しは流さない。値は ok と reason の組）。
        # 変わっていない evt.measure_link_ok は流さない（遷移表に無い事象を
        # 流すと last_reject_reason が汚れる）。WAIT のような行が無い状態で
        # 流れたときは not_allowed で残る＝「流れた」ことの観測点になる。
        elif msg.event in ("evt.measure_link_ok", "evt.measure_link_lost"):
            new_ok = (msg.event == "evt.measure_link_ok")
            new_reason = str(arg.get("reason") or "")
            changed = (new_ok != self._measure_link_ok
                       or new_reason != self._measure_link_reason)
            self._measure_link_ok = new_ok
            self._measure_link_reason = new_reason
            self._measure_link_recv_ms = self._now_ms()
            if changed and msg.event == "evt.measure_link_lost":
                self._process(msg.event, arg, msg.source_node)
                self._publish_state()
            return
        self._process(msg.event, arg, msg.source_node)
        self._publish_state()

    # ------------------------------------------------------------
    # 入口: /ui/jog_lease（ui.jog.hold のリース。§8.4）
    # ------------------------------------------------------------
    def _on_manual_panel(self, msg):
        self._panel_last_ms = self._now_ms() if msg.data else None

    def _panel_open(self) -> bool:
        """W-6 を開いている知らせが新しいか（jog_lease_ms 以内）。"""
        if self._panel_last_ms is None:
            return False
        return (self._now_ms() - self._panel_last_ms) < self.get_parameter('jog_lease_ms').value

    def _on_jog_lease(self, msg):
        self._process("ui.jog.hold", {}, msg.data)
        self._publish_state()

    # ------------------------------------------------------------
    # /ui/active_screen（ゾーン用の使用中トラッキング。イベントではない）
    # ------------------------------------------------------------
    def _on_active_screen(self, msg):
        # WS-9R: 在席判定は last_seen（この受信時刻）で測る。last_input は端末が
        # 申告する「最後のタッチ」で、端末の時計に依存するうえ画面を見ているだけ
        # では更新されない（derive_limits の docstring 参照）。
        now = self._now_ms()
        self._screens[msg.client_id] = ScreenInput(
            screen_id=msg.screen_id,
            interacting=msg.interacting,
            last_input_ms=_stamp_to_ms(msg.last_input),
            last_seen_ms=now)
        self._last_screen_msg_ms = now

    def _on_calib_status(self, msg):
        # 実行中の項目と一致する PREVIEW_OK だけを sane とみなす（古い項目の状態を持ち込まない）。
        # S3 以外でのラッチは _process() が毎回落とす。
        self._calib_preview_sane = bool(
            msg.result == "PREVIEW_OK" and msg.item and msg.item == self._calib_item
            and self.mode == CALIB_MODE and self.state == "S3")

    def _on_routes_list(self, msg):
        self._route_ids = [r.id for r in msg.routes]

    def _on_route_status(self, msg):
        # 点が 1 つも無ければ「積んでいない」。replay_runner は経路を読み込むと
        # points を載せて publish する（未読込は points=0 / id='' / target_index=-1）。
        self._route_loaded = bool(msg.points > 0 and msg.current.id)
        self._route_at_end = bool(getattr(msg, 'at_end', False) and msg.points > 0 and msg.current.id)
        self._route_reverse = bool(msg.reverse)
        self._route_robot_end = msg.robot_end if self._route_loaded else ""
        # D130: 再開（C-09c／C-11-localize）の向きは、機体側のいまの向き。
        # 引き返した・着いて切り替わった後の古い向きで走り出さないため。
        if msg.current.id and msg.current.id == self._replay_route.get("id"):
            if msg.direction_decided:
                self._replay_route["reverse"] = bool(msg.reverse)
            else:
                self._replay_route.pop("reverse", None)
        # 1b-6 SG-B6: 未保存の教示記録（WebUI の isUnsavedRecording と同じ判定。
        # 再生側は current.id が入るので記録とみなさない。保存済みは除く）。
        self._route_unsaved = bool(
            not msg.saved and not msg.current.id and msg.points > 0)
        # 1b-11 SG-B14: 地図の有無（replay_runner が load_route で判定して載せる）。
        self._route_has_map = bool(msg.has_map)

    def _on_person_targets(self, msg):
        thr = self.get_parameter('target_confidence_min').value
        (self._candidate_count,
         self._target_selected,
         self._target_confident) = derive_person_ctx(
             len(msg.candidates), msg.selected_index, msg.confidence, thr)

    def _on_onsite_pins(self, msg):
        self._pin_kinds = derive_pin_kinds([p.kind for p in msg.pins])

    def _on_map_session(self, msg):
        # 1b-6 SG-B6: slot 別の dirty を覚える（_refresh_unsaved が読む）。
        self._map_dirty[str(msg.slot)] = bool(msg.dirty)
        # SM-3.1.2-119: 会場地図を持たないか（VENUE の mode）。未受信の間は ""。
        if str(msg.slot) == "VENUE":
            self._venue_mode = str(msg.mode)
            self._route_map_lost = bool(msg.route_map_lost)
            self._venue_map_lost = bool(msg.venue_map_lost)
        # 8-g P5b: いまの地図の世代（meas.goal の map 照合）。
        self._measure_map_instance_id = str(msg.instance_id)

    def _on_measure_corner_status(self, msg):
        """/measure/corner_status（JSON {"clear": bool, "reason": str}）をラッチする。
        壊れた JSON は「確認できない」（clear=false）として時刻だけ更新しない
        （古い値を使い続けない）。"""
        try:
            obj = json.loads(msg.data)
        except (ValueError, TypeError):
            return
        if not isinstance(obj, dict) or "clear" not in obj:
            return
        self._measure_corner_clear = bool(obj.get("clear"))
        self._measure_corner_inner_clear = bool(obj.get("inner_clear"))
        try:
            self._measure_ring_bearings = tuple(
                float(b) for b in (obj.get("ring_bearings_rad") or []))
        except (TypeError, ValueError):
            self._measure_ring_bearings = ()
        self._measure_corner_recv_ms = self._now_ms()
        # 8-g P3: 並進の「進む先」の空き（古い値を使い続けない。1 秒で途絶扱い）。
        try:
            self._measure_free_forward_m = float(obj.get("free_forward_m") or 0.0)
            self._measure_free_backward_m = float(obj.get("free_backward_m") or 0.0)
        except (TypeError, ValueError):
            self._measure_free_forward_m = 0.0
            self._measure_free_backward_m = 0.0

    def _on_depth_status(self, msg):
        prev = self._depth_link.state
        self._depth_link.on_receive(self._now_ms())
        if prev == 'lost' and self._depth_link.state == 'ok':
            self.get_logger().info('デプスカメラの映像が戻った（ok）')

    def _refresh_unsaved(self):
        """1b-6 SG-B6: _unsaved をいま分かる範囲で決め直す（Spec-ops.md §4.1）。

        判定できないもの（/route/status・/map_session/status が一度も届いて
        いない）は未保存とみなさない（黙って空のままにしないよう、届いていない
        ことはログと報告に残す。呼び出し側＝/shutdown/* と _publish_state）。
        順序は SystemState.unsaved の表示順（venue_map / route / calib / map_patch）。
        """
        items = []
        if self._map_dirty.get("VENUE"):
            items.append("venue_map")
        if self._route_unsaved:
            items.append("route")
        # 校正の補正値: ウィザードを検証まで終えずに離れた（CALIB で項目を実行中。
        # LIST に戻る・CALIB を抜けたら _calib_item が空になるので解消）。
        # モード名リテラルは書かない（N-1）。state_core.CALIB_MODE を参照する。
        if self.mode == CALIB_MODE and self._calib_item and self.state != "LIST":
            items.append("calib")
        if self._map_dirty.get("ROUTE"):
            items.append("map_patch")
        self._unsaved = items

    # ------------------------------------------------------------
    # /safety/* の購読 → fault.* / hw.* / ui.estop.* の内部生成
    # ------------------------------------------------------------
    def _on_fault(self, msg):
        was_auto_measure = self.mode == AUTO_MEASURE_MODE
        self._fault_active = msg.active
        self._fault_severity = msg.severity
        self._fault_type = msg.fault_type
        if not msg.active:
            # SG-A8: active=false は safety_monitor 側で残りが 0 になった合図。
            # /safety/active_faults の空配列と同じ publish 由来だが、別トピック
            # なので到着順は保証されない。入口の拒否（SM-3.1.1-19）が全解消後も
            # 残らないよう、ここでも落とす。
            self._active_fault_types = ()
        event = _fault_event_name(msg.active, msg.severity)
        self._process(event, {}, "")
        # 8-g P5a（-142・§3.2）: 自律測定で LOCALIZATION_LOST を受けたら、
        # 進行中の指示を CANCELLED（localization_lost）で終え、入り直し要否を立てる。
        # （遷移自体は既存の行で ESTOP へ落とす。ेस्टOP を挟んだ復帰では下ろさない。）
        if (was_auto_measure and event == "fault.critical"
                and str(msg.fault_type) == "LOCALIZATION_LOST"):
            for record in self._measure_ledger.cancel_all(
                    "localization_lost", exclude=None):
                self._publish_result(record)
            self._measure_reentry_required = True
        self._publish_state()

    def _on_active_faults(self, msg):
        """複数フォルトの同時継続を保つ active_faults の現在値をラッチする。"""
        self._active_fault_types = tuple(
            (str(ft), str(severity))
            for ft, severity in zip(msg.types, msg.severities))

    def _recoverable_fault_types(self):
        """SM-3.1.1-19: 運用入口を塞ぐ「走行を止める回復フォルト」の現在値。

        Spec-modes.md §3.1.1-19 の対象は LIDAR_LOST・ESP32_DISCONNECTED・必須通信系統の
        断だけで、人物追跡（PERSON_TRACKER_LOST）と、開発モードで外した項目は数えない。
        必須通信系統（ESP32／RaspberryPi4／PC）の断は今のところこの 2 種で表れるので、
        種別を明示して数える（UI_DISCONNECTED は UI 非常停止ラッチ中の心拍切れで、
        走行を止める理由ではない。Spec-safety.md §3.5・§6.2）。
        新しい通信断の種別を足すときはこの集合にも足す。
        """
        lidar_ignored = dev_item_effective(
            self._dev_raw, self._now_ms(), self._dev_recv_ms, 'lidar_fault')
        return tuple(sorted({
            fault_type for fault_type, severity in self._active_fault_types
            if severity == "RECOVERABLE"
            and fault_type in _ENTRY_BLOCKING_RECOVERABLE_FAULTS
            and not (fault_type == "LIDAR_LOST" and lidar_ignored)
        }))

    def _on_estop_hw(self, msg):
        if bool(msg.data) == self._hw_estop:
            return
        self._hw_estop = bool(msg.data)
        event = "hw.estop.press" if self._hw_estop else "hw.estop.release"
        # WP-MAINT-01: T-OPC-05 の feed_check_input 効果は $arg.pressed を
        # ctx.arg から解決する（state_core._resolve_effect_args）。ここで arg を
        # 空のまま渡すと opcheck_runner に常に pressed=null（bool(None)=False）が
        # 届き、ESTOP 項目中の押下/解除判定が壊れる（前任が「pressed=null の矛盾」
        # と呼んでいた点。実測: T-OPC-05 発火前は check_item が空でこの guard 自体
        # 通らなかったため気づかれていなかった）。
        self._process(event, {"pressed": self._hw_estop}, "")
        self._publish_state()

    def _on_estop_ui(self, msg):
        if bool(msg.data) == self._ui_estop:
            return
        self._ui_estop = bool(msg.data)
        event = "ui.estop.press" if self._ui_estop else "ui.estop.release"
        self._process(event, {}, "")
        self._publish_state()

    # ------------------------------------------------------------
    # /system/set_flag
    # ------------------------------------------------------------
    def _on_set_flag(self, req, res):
        if req.flag not in _SETTABLE_FLAGS:
            res.accepted = False
            res.reject_reason_key = "not_allowed"
            return res
        # 地図更新 ON は当面使えない（2026-10-22。OFF への変更は受ける）。
        if map_update_on_denied(req.flag, req.value):
            res.accepted = False
            res.reject_reason_key = MAP_UPDATE_ON_DENIED_REASON
            return res
        # brief-tracker-default-off §3.1: 要 person の状態（SUMMON 全状態・PREP/REGISTER）
        # では OFF できない（Spec-modes.md §5.1-2）。判定は tracker_policy.py に集約。
        if (req.flag == "tracker_enabled" and not req.value
                and tracker_off_denied(self.mode, self.state)):
            res.accepted = False
            res.reject_reason_key = TRACKER_OFF_DENIED_REASON
            return res
        if req.flag == "auto_brake":
            # 1b-15 SG-B10: 切替は手動系（手動走行・教示（手動））とジョグ中だけ。
            # 自律系は無効化できない（Spec-safety.md §2.1）。例外は開発モードの項目
            # auto_brake が実効のとき（§10）。要求は「試験員の選択」として
            # 保持し、実効値は _refresh_auto_brake() が決める（ゾーン NA は ON のまま）。
            attrs = self.core.attributes(self.mode)
            dev = self._dev_auto_brake()
            panel = self._panel_open()
            # D73: PREP は W-6 の知らせが無くても、使用中の端末が居る間は切り替えられる。
            prep_ok = (self.mode == PREP_MODE) and self._presence_active
            if not override_allowed(attrs, self._jog_active, dev, panel, prep_ok):
                res.accepted = False
                res.reject_reason_key = AUTO_BRAKE_LOCKED_REASON
                return res
            self._auto_brake_override = bool(req.value)
            # パネルだけで許された要求の「状態が変わったら捨てる」の基準（_refresh_auto_brake）。
            self._override_state = self.state
            res.accepted = True
            res.reject_reason_key = ""
            self._publish_state()
            return res
        self._flags[req.flag] = bool(req.value)
        res.accepted = True
        res.reject_reason_key = ""
        self._publish_state()
        return res

    # ------------------------------------------------------------
    # /shutdown/prepare, /shutdown/execute（state.md §3.2。詳細手順は §12.5 の対象外）
    # ------------------------------------------------------------
    def _on_shutdown_prepare(self, req, res):
        self._refresh_unsaved()
        res.success = True
        res.message = json.dumps(self._unsaved)
        return res

    def _fire_shutdown_kill(self):
        # 1b-6 SG-B6: 一回きり。自分が属するプロセスグループ（＝同じ launch の
        # bringup）へ SIGTERM。start.sh は印ファイルを見て立て直さずに終わる。
        if self._kill_timer is not None:
            self._kill_timer.cancel()
        self.get_logger().warn('/shutdown/execute: 制御系を停止する（SIGTERM）')
        self._killpg(os.getpgrp(), signal.SIGTERM)

    def _on_shutdown_execute(self, req, res):
        # 破壊的な操作は停止中だけ（Spec.md SD-9）。運用の終了は S-01（IDLE）からの
        # 操作。走行中・ジョグ中・ESTOP 中などに呼ばれても制御系を落とさない。
        # 印ファイルも kill も、この判定より前には起きない。
        if self.mode != IDLE_MODE or self.state != "NONE" or self._jog_active:
            res.success = False
            res.message = "shutdown_not_idle"
            return res
        self._refresh_unsaved()
        if self._unsaved:
            res.success = False
            res.message = "unsaved_remains"
            return res
        # 1b-6 SG-B6: 停止の実体。印ファイルを置いてから自分が属するプロセス
        # グループ（＝同じ launch の bringup）へ SIGTERM を送る。start.sh は
        # 印を見て立て直さずに終わる（印が無い SIGTERM 死は再起動と区別できない
        # ため立て直す）。印が書けなければ殺さない（立て直しの無限再起動になる）。
        marker = str(self.get_parameter('shutdown_marker_path').value or '')
        try:
            with open(marker, 'w', encoding='utf-8') as f:
                f.write('shutdown\n')
        except OSError as e:
            self.get_logger().error(f'/shutdown/execute: 印ファイル {marker} が書けない: {e}')
            res.success = False
            res.message = "marker_failed"
            return res
        # 応答を返してから撃つ（一回きりのタイマー）。二重に押されても 1 回だけ。
        if self._kill_timer is None:
            delay = float(self.get_parameter('shutdown_kill_delay_s').value)
            self._kill_timer = self.create_timer(delay, self._fire_shutdown_kill)
        res.success = True
        res.message = ""
        return res

    # ------------------------------------------------------------
    # 責務5: sys.* のタイマ生成 ／ 責務6: publish
    # ------------------------------------------------------------
    def _on_timer(self):
        now = self._now_ms()

        if not self._link_timeout_fired:
            if self._hw_estop:
                # 押下中はタイムアウトを数えず、解除時点から疎通確認の猶予を取り直す。
                self._boot_ms = now
            else:
                timeout_ms = self.get_parameter('link_wait_timeout_ms').value
                if now - self._boot_ms >= timeout_ms:
                    self._link_timeout_fired = True
                    self._process("sys.link_timeout", {}, "")

        if self._jog_active:
            lease_ms = self.get_parameter('jog_lease_ms').value
            if now - self._last_jog_ms >= lease_ms:
                self._process("sys.jog_lease_expired", {}, "")
                # 状態を保つ準備状態（PREP の MAPPING／EDIT 等、attributes の
                # prep_states）では C-01 がジョグ介入で状態を変えない＝PAUSE に入らない。
                # C-02 は PAUSE でしか拾わないため、どの遷移にも当たらず jog_active が
                # 立ったまま残った（2026-10-09 実機: 試験準備で一度スティックを触ると、
                # 会場地図の保存・読み直しが「ジョグ中のため拒否」され続けた）。
                # リースが切れたのに遷移で下ろされなかったときは、ここで下ろす。
                if self._jog_active:
                    self._eff_set_jog({'on': False}, "")
        elif is_lease_run(self.mode, self.state):
            # #43（SM-3.1.2-011）・D162（-165）: MANUAL/RUN と TEACH_MANUAL/REC では
            # jog_active が立たないため、上の介入側の経路だけでは満了が出ない。
            # この 2 つに限って
            # リース値を読み、未設定の起動構成を他モードで落とさない。
            if manual_run_jog_lease_expired(
                    self.mode, self.state, self._jog_active, now,
                    self._last_jog_ms,
                    self.get_parameter('jog_lease_ms').value):
                # 走行状態の間だけ流し、T-MANUAL-02／T-TEACH-02L で PAUSE へ移す。
                # jog_active は立てない。
                self._process("sys.jog_lease_expired", {}, "")

        # 8-g P3（§6.4）: ADJUST の締め切り。measure_adjuster が落ちても
        # ADJUST に閉じ込められない。
        if (self.state == "ADJUST" and self._adjust_enter_ms is not None):
            _timeout_ms = int(self.get_parameter('adjust_timeout_ms').value)
            if now - self._adjust_enter_ms >= _timeout_ms:
                self._process("sys.adjust_timeout", {}, "")
        # 2026-12-15（SM-3.1.2-152）: 教示の保存の締め切り。route_recorder が落ちて
        # 結果が返らなくても SAVING／SAVING_EXIT に閉じ込めない。
        if self._teach_save_enter_ms is not None and self.mode in TEACH_MODES:
            _save_val = self.get_parameter('teach_save_timeout_ms').value
            if _save_val is None:
                # 生成 yaml を渡さない起動（単体の試験など）。落とさず、締め切りなしで続ける。
                if not self._teach_save_timeout_warned:
                    self._teach_save_timeout_warned = True
                    self.get_logger().error(
                        'teach_save_timeout_ms が渡されていない。教示の保存の締め切りは無効')
            elif now - self._teach_save_enter_ms >= int(_save_val):
                self._teach_save_enter_ms = None
                self._process("sys.teach_save_timeout", {}, "")
        # 8-g P3: corner_status が古ければ free_*_m も 0 に倒す（障害物あり扱い）。
        if (self._measure_corner_recv_ms is not None
                and now - self._measure_corner_recv_ms >= _MEASURE_CORNER_STALE_MS):
            self._measure_free_forward_m = 0.0
            self._measure_free_backward_m = 0.0

        if self._screens:
            stale_ms = self.get_parameter('screen_stale_ms').value
            if now - self._last_screen_msg_ms >= stale_ms:
                self._screens = {}

        # 1b-1 SG-A12: 在席（使用中の端末あり → なし）の立ち下がりを検出し、
        # 走行中なら sys.presence_lost を流す（C-16 → PAUSE＋W-1。再開確認が要る）。
        # 走行中でなければ何もしない（速度上限 0 だけ。derive_limits の
        # フェイルセーフが担う）。前回も無しなら発火させない（起動直後の誤爆防止）。
        window_s = self.get_parameter('ui_active_window_s').value
        presence_now = bool(active_screens(self._screens, now, window_s))
        if self._presence_active and not presence_now:
            if is_driving(self.mode, self.state, self._attributes,
                           self._jog_active):
                self._process("sys.presence_lost", {}, "")
        self._presence_active = presence_now

        # DC-6: デプスカメラの映像の途絶。自律走行中と BLOCKED だけ PAUSE へ。
        if self._depth_link.update(now):
            self.get_logger().warn('デプスカメラの映像が途絶えた（depth_camera_lost）')
            if is_autonomous_driving(self.mode, self.state, self._attributes):
                self._process("sys.depth_camera_lost", {}, "")

        self._publish_state()

    def _publish_state(self):
        if (self.mode, self.state) != getattr(self, "_last_published_mode_state", (None, None)):
            self._since_ms = self._now_ms()
            self._last_published_mode_state = (self.mode, self.state)

        self._refresh_unsaved()
        msg = SystemState()
        msg.header.stamp = self.get_clock().now().to_msg()
        msg.mode = self.mode
        msg.state = self.state
        msg.prev_mode = self.prev_mode
        msg.prev_state = self.prev_state
        limits = self._current_limits()
        msg.zone = limits.zone
        auto_brake = self._refresh_auto_brake(limits.zone)
        # N-15: speed_limit は「画面由来」単体ではなく、画面由来とモード由来
        # （attributes.yaml。AT_PANEL × jog_active の v_jog_panel 特例を含む）の
        # 厳しい方（DetailedDesign-safety.md §3.3.1）。
        mode_limit = mode_speed_limit(self.core.attributes(self.mode),
                                    self._jog_active, self.state)
        msg.speed_limit = combine_speed_limits(limits.speed_limit, mode_limit)
        msg.jog_active = self._jog_active
        msg.estop_ui = self._ui_estop
        msg.estop_hw = self._hw_estop
        msg.estop_from_ui = self._estop_from_ui
        msg.tracker_enabled = self._flags["tracker_enabled"]
        msg.auto_brake = auto_brake
        # 8-g P2: 出す値は published_working（ESTOP・CARRY の間も押下前が
        # AT_PANEL/WORKING なら true。行き先拒否のガード is_working は変えない）。
        msg.working = guards_module.published_working(
            self.mode, self.state, self.prev_mode, self.prev_state)
        msg.map_update = self._flags["map_update"]
        msg.unsaved = list(self._unsaved)
        msg.pause_reason = self._pause_reason
        msg.record_preparing = self._teach_preparing and self.mode == TEACH_MANUAL_MODE
        # 8-g P5c（§6.6）: 測定機能の上限は /measure/command_state と同じ値
        msg.measure_v_cap_mps = self._measure_v_cap_mps
        msg.measure_w_cap_radps = self._measure_w_cap_radps
        msg.measure_a_cap_mps2 = self._measure_a_cap_mps2
        msg.measure_alpha_cap_radps2 = self._measure_alpha_cap_radps2
        msg.since = _ms_to_time(self._since_ms)
        msg.last_event = self._last_event
        msg.last_reject_reason = self._last_reject_reason
        self._pub_state.publish(msg)
        self._publish_command_state()

    @staticmethod
    def _parse_arg_json(arg_json: str) -> dict:
        if not arg_json:
            return {}
        try:
            parsed = json.loads(arg_json)
        except (json.JSONDecodeError, TypeError):
            return {}
        return parsed if isinstance(parsed, dict) else {}


def main(args=None):
    rclpy.init(args=args)
    node = StateManager()
    try:
        rclpy.spin(node)
    finally:
        node.destroy_node()
        rclpy.shutdown()


if __name__ == '__main__':
    main()
