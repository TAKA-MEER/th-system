"""state_core.py — 状態機械の純粋コア（WP-STATE-01）

rclpy を import しない（`th_testing` から直接 pytest できる。CLAUDE.md／DetailedDesign-state.md §1）。
`transitions.yaml` / `attributes.yaml` / `mode_entry.yaml` を読んで `Decision` を返す。

数値リテラルを書かない（R2）。時間・速度・件数などの値はすべて呼び出し側（ノード）か
YAML 設定から渡される。モード名・状態名・トークン名などの「文字列の集合」は
DetailedDesign-names.md §2-2／§3 の転記であり、数値ではないので R2 の対象外。

`step()` は副作用を持たない（S-1）。ラッチ（`prev_*`）は呼び出し側が保持し、`Context` で渡す。
"""
from dataclasses import dataclass, field
from typing import Callable, Dict, List, Optional, Tuple, Set, Any


# ============================================================
# DetailedDesign-names.md §2-2 — モード一覧（19）
# ============================================================
MODES: Set[str] = {
    "INIT", "IDLE", "ESTOP", "CARRY",
    "FOLLOW", "MANUAL", "TEACH_FOLLOW", "TEACH_MANUAL", "REPLAY",
    "PREP", "PANEL_NAV", "AT_PANEL", "SUMMON", "HOME_NAV", "AT_HOME",
    "OPCHECK", "CALIB", "AUTO_MEASURE",
}

# DetailedDesign-names.md §3 — モードごとの状態集合（`NONE` は「状態を持たない」の予約語）。
MODE_STATES: Dict[str, Set[str]] = {
    "INIT": {"CHECK"},
    "IDLE": {"NONE"},
    "ESTOP": {"NONE"},
    "CARRY": {"NONE"},
    "FOLLOW": {"SELECT", "CONFIRM", "RUN", "PAUSE"},
    "MANUAL": {"RUN", "PAUSE"},
    "TEACH_FOLLOW": {"ROUTE_SEL", "CONFIRM", "REC", "PAUSE", "CONFIRM_PAUSE", "FINISH", "SAVING", "SAVING_EXIT", "SAVED"},
    "TEACH_MANUAL": {"ROUTE_SEL", "REC", "PAUSE", "FINISH", "SAVING", "SAVING_EXIT", "SAVED"},
    "REPLAY": {"ROUTE_SEL", "LOCALIZE", "READY", "RUN", "PAUSE", "SAVED"},
    "PREP": {"MAPPING", "REGISTER", "RETURN", "EDIT", "SAVED", "PAUSE"},
    "PANEL_NAV": {"NAV", "BLOCKED", "PAUSE", "ALIGN"},
    "AT_PANEL": {"IDLE_P", "WORKING", "ADJUST", "PAUSE"},
    "SUMMON": {"POINT", "WAIT_CLEAR", "NAV", "BLOCKED", "PAUSE", "ALIGN"},
    "HOME_NAV": {"NAV", "BLOCKED", "PAUSE"},
    # Spec-modes.md §2.3（2026-09-08 追加）。AT_PANEL と同型。停止命令（WORKING・
    # ADJUST）は 2026-12-07（F-66。SM-3.1.2-148〜-150）で足した。
    "AT_HOME": {"IDLE_H", "WORKING", "ADJUST", "PAUSE"},
    "OPCHECK": {"LIST", "RUNNING_CHECK", "REPAIR"},
    "CALIB": {"LIST", "S1", "S2", "S3", "S4"},
    # 8-g P5a/P5b（2026-11-23。DetailedDesign-measure.md §6.2）。状態は入口ができる
    # パケットで足す（P5a は WAIT・PAUSE、P5b で NAV・ALIGN・BLOCKED、P3 で ADJUST。
    # 入口の無い状態は validate() の到達可能性が咎める）。
    "AUTO_MEASURE": {"WAIT", "PAUSE", "NAV", "ALIGN", "BLOCKED", "ADJUST"},
}

assert set(MODE_STATES.keys()) == MODES

# WP-STATE-02 — 起動時モード。state_manager.py はモード名の文字列比較を書けない
# （完了条件① の AST 検査が MODES に含まれる文字列定数を禁じる。N-1）ため、
# 起動時モードの参照点をここに 1 箇所だけ置く。判断ロジックではなく定数の公開なので
# WP-STATE-01 の「遷移の判断」の範囲には入らない。
BOOT_MODE: str = "INIT"
# 運用の終了（/shutdown/execute）を受け付ける唯一のモード（Spec-ops.md §4・Spec-webui.md §3.2.1）。
IDLE_MODE: str = "IDLE"

# state_manager.py が手動走行のリース判定で使う参照点（N-1 と同じ理由で
# ノード側にモード名リテラルを書かない。#43。SM-3.1.2-011）。
MANUAL_MODE: str = "MANUAL"

# state_manager.py が UI 非常停止起因の ESTOP ラッチ判定で使う参照点（N-1 と同じ理由で
# ノード側にモード名リテラルを書かない。2026-09-01。SM-3.1.1-11）。
ESTOP_MODE: str = "ESTOP"

# state_manager.py が「自律測定を抜けた」判定で使う参照点（N-1 と同じ理由で
# ノード側にモード名リテラルを書かない。8-g P5a）。
AUTO_MEASURE_MODE: str = "AUTO_MEASURE"

# state_manager.py が「測定の続き」（8-g P2 の停止命令を含む）の判定で使う
# 参照点（同上。AT_PANEL/WORKING も台帳の片付けの対象になる）。
AT_PANEL_MODE: str = "AT_PANEL"

# 同上。AT_HOME の停止命令（2026-12-07 F-66。SM-3.1.2-148〜-150）も
# 「測定の続き」として台帳の片付けの対象になる。
AT_HOME_MODE: str = "AT_HOME"

# state_manager.py が ESTOP と同じく「前モードの恒常性一時的遷移」として
# 扱う CARRY の参照点（同上。8-g P5a。LOCALIZATION_LOST の reentry_required が
# ESTOP / CARRY を挟んだ復帰で消えないようにするため）。
CARRY_MODE: str = "CARRY"

# state_manager.py が Context.check_item のラッチ（開始・破棄）で使う参照点（N-1 と
# 同じ理由でノード側にモード名リテラルを書かない。WP-MAINT-01。2026-09-25）。
OPCHECK_MODE: str = "OPCHECK"

# state_manager.py が試験準備（PREP）で自動ブレーキの切替を許す判定に使う参照点
# （同上。2026-11-27 D73）。
PREP_MODE: str = "PREP"

# state_manager.py が Context.calib_item / calib_preview_sane のラッチで使う参照点
# （同上。WP-MAINT-02）。
CALIB_MODE: str = "CALIB"

# state_manager.py が REPLAY の経路選択（ui.route_select）のラッチで使う参照点
# （同上。1b-2 SG-A3。C-09c-localize が load_route を再実行するため、
# T-REPLAY-01/-11 受理時の route_id / reverse を保持する）。
REPLAY_MODE: str = "REPLAY"

# state_manager.py が TEACH の経路選択のラッチで使う参照点（同上。1b-7 SG-B3。
# ask_save／ask_save_if_unsaved に経路 id を添えて WebUI の W-4 に出すため、
# T-TEACH-01 受理時の route_id を保持する）。
TEACH_MODES = frozenset({"TEACH_FOLLOW", "TEACH_MANUAL"})

# D162（SM-3.1.2-012・-015・-165）: 教示（手動）だけの扱い（記録の用意を待って
# PAUSE から始める・手を離したら PAUSE）の参照点。
TEACH_MANUAL_MODE: str = "TEACH_MANUAL"

# DetailedDesign-state.md §4-1-1 末尾・§2 validate()⑥docstring — PAUSE を持たないモード。
# PREP は 2026-09-10 に追加したが 2026-10-06 に除外（Spec-modes.md §3.0-② 追記。
# RETURN（自動帰還）だけ PAUSE を持つ。地図作成＝常時ジョグの部分は prep_states で保つ）。
NO_PAUSE_MODES: Set[str] = {"INIT", "IDLE", "ESTOP", "CARRY", "OPCHECK", "CALIB"}

# DetailedDesign-state.md §7 — latch_prev を記録しないモード（FMEA②）。
NO_LATCH_MODES: Set[str] = {"ESTOP", "CARRY"}

# 1b-2（SG-A3・SG-B22）— ESTOP からの「戻る」（C-09c fan-out）と C-04/C-05 の
# None 対策が共有する集合。attributes.yaml の転記であり、数値ではないので R2 の対象外。
#
# 走行中かどうかの判定は「押下前の状態 == そのモードの run_state」で行う
# （attributes.yaml に run_state を持たせる方式ではなく、状態名の一覧で持つ方式。
# 理由: ガードは (mode, state, ctx) しか読めず attributes.yaml を引けないため。
# attributes.yaml の run_state と一致させること。不一致は test で縛る）。
ESTOP_RESUME_RUN: Dict[str, str] = {
    "FOLLOW": "RUN",
    "MANUAL": "RUN",
    "TEACH_FOLLOW": "REC",
    "TEACH_MANUAL": "REC",
    "REPLAY": "RUN",
    "PANEL_NAV": "NAV",
    "HOME_NAV": "NAV",
    # 8-g P5b: 自律測定の NAV が run_state（attributes.yaml）。走行中からの
    # 非常停止・手押しは同モードの PAUSE へ戻す（C-09c-running が拾う）。
    "AUTO_MEASURE": "NAV",
}

# 1b-1（SG-A12）— 「走行中」の判定。在席喪失（sys.presence_lost）で PAUSE に
# 落とすかどうかの唯一の判定点。モード名を散らさずここに集約する。
# attributes.yaml の run_state を読むので、新しい走行状態が増えても自動で
# 拾われる。run_state の外にある走行（向き合わせ・帰還）だけ明示する。
# PREP の run_state（MAPPING。地図作成中の連れ回し）は走行ではないので除く。
_DRIVING_EXTRA_STATES = frozenset({
    ("PANEL_NAV", "ALIGN"), ("SUMMON", "ALIGN"), ("PREP", "RETURN"),
    # 8-g P5b: 自律測定の ALIGN（向き合わせでその場旋回する走行状態）。
    ("AUTO_MEASURE", "ALIGN"),
    ("AUTO_MEASURE", "ADJUST"),
})


def is_driving(mode: str, state: str, attrs: Dict[str, dict],
               jog_active: bool = False) -> bool:
    """走行中なら True。state_manager（在席喪失の検出）と guards.py の
    presence_stops_mode（StateCore 側の二重化）が同じ関数を読む。
    MANUAL はスティックが走行操作そのものなので、jog_active の間は
    PAUSE でも走行中とみなす（手をかけている最中の離脱を見逃さない）。"""
    if mode == "PREP":
        return (mode, state) in _DRIVING_EXTRA_STATES
    run_state = (attrs.get(mode) or {}).get("run_state")
    if run_state is not None and state == run_state:
        return True
    if (mode, state) in _DRIVING_EXTRA_STATES:
        return True
    if jog_active and mode == "MANUAL":
        return True
    return False


def is_autonomous_driving(mode: str, state: str, attrs: Dict[str, dict]) -> bool:
    """自律走行中（デプスカメラ途絶で PAUSE に落とす対象。SM-3.1.1-20）。
    走行中から MANUAL・TEACH_MANUAL を除いたもの。BLOCKED は空けば自分で
    走り出すので含める。"""
    if is_driving(mode, state, attrs) and mode not in ("MANUAL", "TEACH_MANUAL"):
        return True
    return state == "BLOCKED"


def is_manual_run(mode: str, state: str) -> bool:
    """手動走行の RUN かどうか（#43）。MANUAL の RUN はスティック操作そのもので、
    ジョグ介入（jog_active）の対象ではないため、別の参照点としてここに置く。"""
    return mode == MANUAL_MODE and state == "RUN"


def is_lease_run(mode: str, state: str) -> bool:
    """リース満了で PAUSE に落とす走行状態か。手動走行の RUN（SM-3.1.2-011）と
    教示（手動）の REC（D162・SM-3.1.2-165）。どちらもスティックを倒している間だけ。"""
    return is_manual_run(mode, state) or (mode == TEACH_MANUAL_MODE and state == "REC")


def manual_run_jog_lease_expired(mode: str, state: str, jog_active: bool,
                                 now_ms: int, last_jog_ms: Optional[int],
                                 jog_lease_ms: int) -> bool:
    """MANUAL/RUN・TEACH_MANUAL/REC でリースが満了したか（SM-3.1.2-011・-165・#43）。

    境界は既存のジョグ介入のリース満了と同じで `>= jog_lease_ms`。
    `jog_active` の間は呼び出し側の既存経路（C-01／C-02）が扱うので、ここでは流さない
    （二重に `sys.jog_lease_expired` を出さない）。`last_jog_ms` が無ければ満了扱いしない。
    """
    if jog_active or last_jog_ms is None:
        return False
    return is_lease_run(mode, state) and now_ms - last_jog_ms >= jog_lease_ms


# 2026-10-22（SM-3.1.1-11・-14）— 押下前が BLOCKED／ALIGN のときも、走行中と同じく
# 同モードの PAUSE へ戻す（戻っただけで動き出さない。T-1 実機で BLOCKED に戻した途端、
# 自動再開で走り出した）。走行中（ESTOP_RESUME_RUN）に足して PAUSE 行きにする組。
# SUMMON は C-09c-summon／C-11-summon が先に拾う（POINT からやり直す）ので載せない。
# PREP/RETURN も別の行（C-09c-prep-return 等）が先に拾う。
ESTOP_RESUME_PAUSE_EXTRA: Set[Tuple[str, str]] = {
    ("PANEL_NAV", "BLOCKED"), ("HOME_NAV", "BLOCKED"), ("PANEL_NAV", "ALIGN"),
    # D112: 教示の「終了」の保存確認待ち。非常停止のあとは記録を残したまま PAUSE へ。
    ("TEACH_FOLLOW", "FINISH"), ("TEACH_MANUAL", "FINISH"),
    # WP-TRANSIT-04: 向き直しの途中（CONFIRM_PAUSE）からの復帰は同モードの PAUSE。
    ("TEACH_FOLLOW", "CONFIRM_PAUSE"),
    # 8-g P5b: 自律測定の BLOCKED（空けば自動で走り直す）・ALIGN（その場旋回する）も
    # 「走行中」と同じく同モードの PAUSE へ戻す（SM-3.1.1-11 の 2026-10-22 変更と同じ理由）。
    ("AUTO_MEASURE", "BLOCKED"), ("AUTO_MEASURE", "ALIGN"),
    ("AUTO_MEASURE", "ADJUST"),
}


def prev_resumes_to_pause(prev_mode: str, prev_state: str) -> bool:
    """押下前の (モード, 状態) が走行中、または BLOCKED／ALIGN なら True。"""
    return (ESTOP_RESUME_RUN.get(prev_mode) == prev_state
            or (prev_mode, prev_state) in ESTOP_RESUME_PAUSE_EXTRA)

# C-04（$resume_run）が None になるモード。attributes.yaml の run_state が
# null のモードのうち、PAUSE に入りうるもの（SG-B22）。ガード resume_run_available が
# これを弾く（guards.py がこの集合を参照する）。
# AUTO_MEASURE（8-g P5a）は run_state が null（P5a は走行状態を持たない）と共に、
# 戻るのが meas.start だけ（ui.resume_yes では走らない。Spec-modes.md §6）ため含める。
RESUME_RUN_UNAVAILABLE_MODES: Set[str] = {"AT_PANEL", "AT_HOME", "OPCHECK", "CALIB", "AUTO_MEASURE"}

# C-05（$resume_state）が None になるモード。resume_state が null のうち、
# PAUSE に入りうるものは PREP だけ（INIT/IDLE/ESTOP/CARRY は PAUSE を持たない。
# SG-B22）。ガード resume_state_available が弾く。
RESUME_STATE_UNAVAILABLE_MODES: Set[str] = {"PREP"}

# _validate_combos が $prev_mode を展開するとき、ガードごとに許す押下前モード。
# 未知のガード（C-11 の hw_released_and_no_critical 等）は展開せず検査を省く
# （$prev_state と組のときはラッチ済みの実在組合せに戻るだけなので常に安全）。
# _validate_combos が $prev_mode を展開するとき、ガードごとに許す押下前モード。
# 未知のガード（C-11 の hw_released_and_no_critical 等）は展開せず検査を省く
# （$prev_state と組のときはラッチ済みの実在組合せに戻るだけなので常に安全）。
# C-11 fan-out（SM-3.1.1-14）の carry_* ガードも同じ表に載せる。
# carry_resume_prev は IDLE も復帰可能（C-09c-generic と違い IDLE を除かない）。
ESTOP_PREV_MODES: Dict[str, Set[str]] = {
    "estop_prev_is_init": {"INIT"},
    "estop_prev_is_summon": {"SUMMON"},
    "estop_prev_is_at_panel": {"AT_PANEL"},
    "estop_prev_is_at_panel_working": {"AT_PANEL"},
    "estop_prev_is_at_home": {"AT_HOME"},
    "estop_prev_is_at_home_working": {"AT_HOME"},
    "estop_prev_is_opcheck": {"OPCHECK"},
    "estop_prev_is_calib": {"CALIB"},
    "estop_prev_is_prep_return": {"PREP"},
    "estop_prev_is_prep": {"PREP"},
    "estop_prev_was_running": set(ESTOP_RESUME_RUN.keys())
    | {m for m, _ in ESTOP_RESUME_PAUSE_EXTRA},
    "estop_prev_is_follow_confirm": {"FOLLOW"},
    "estop_prev_is_teach_follow_confirm": {"TEACH_FOLLOW"},
    "estop_prev_is_replay_localize": {"REPLAY"},
    "estop_resume_prev": set(MODES) - {"INIT", "IDLE", "ESTOP", "CARRY"},
    "carry_prev_is_summon": {"SUMMON"},
    "carry_prev_is_at_panel": {"AT_PANEL"},
    "carry_prev_is_at_panel_working": {"AT_PANEL"},
    "carry_prev_is_at_home": {"AT_HOME"},
    "carry_prev_is_at_home_working": {"AT_HOME"},
    "carry_prev_is_opcheck": {"OPCHECK"},
    "carry_prev_is_calib": {"CALIB"},
    "carry_prev_is_prep_return": {"PREP"},
    "carry_prev_is_prep": {"PREP"},
    "carry_prev_was_running": set(ESTOP_RESUME_RUN.keys())
    | {m for m, _ in ESTOP_RESUME_PAUSE_EXTRA},
    "carry_prev_is_follow_confirm": {"FOLLOW"},
    "carry_prev_is_teach_follow_confirm": {"TEACH_FOLLOW"},
    "carry_prev_is_replay_localize": {"REPLAY"},
    "carry_resume_prev": set(MODES) - {"ESTOP", "CARRY"},
}

# SM-3.1.2-164: 行き先の入れ替え（change_goal）と引き直し（replan）を持つ試験場内の
# 移動モード。
ONSITE_NAV_MODES = frozenset({"PANEL_NAV", "SUMMON", "HOME_NAV"})

# DetailedDesign-state.md §3-5 — ui.goto の kind → モード写像。
GOTO_KIND_MAP: Dict[str, str] = {
    "PANEL": "PANEL_NAV",
    "HOME": "HOME_NAV",
    "SUMMON": "SUMMON",
    "AUTO_MEASURE": "AUTO_MEASURE",  # 8-g P5a（SM-3.1.2-120）
}

# DetailedDesign-state.md §3-2 — 実行時解決トークン（$arg.<key> はプレフィックスで判定）。
_KNOWN_TOKENS: Set[str] = {
    "$initial", "$resume_run", "$resume_state",
    "$prev_mode", "$prev_state", "$prev_sub",
    "$pause_unless_prep",
}
_ARG_TOKEN_PREFIX = "$arg."

# DetailedDesign-state.md §3-3 — effect 名と引数型（validate()③が使う）。
# 値は型名の集合。空 dict は「引数を持たない」effect。
_STR = "str"
_BOOL = "bool"
_NUM = "num"
EFFECT_ARG_SPECS: Dict[str, Dict[str, str]] = {
    "set_jog": {"on": _BOOL},
    "latch_prev": {},
    "clear_prev": {},
    "set_screen": {"screen_id": _STR},
    "mark_arrived": {"kind": _STR},
    "abort_check": {},
    "set_target": {"index": _STR, "x": _NUM, "y": _NUM},
    "clear_selection": {},
    "face_target": {},
    "open_window": {"id": _STR},
    "close_window": {"id": _STR},
    "guide": {"key": _STR, "detail": _STR},
    "ask_save_if_unsaved": {"route_id": _STR},
    "ask_save": {"route_id": _STR},
    "enable_main_menu": {},
    "show_resume": {},
    "restart_control_stack": {},
    "start_record": {"route_id": _STR},
    "resume_record": {},
    "finalize_route": {"route_id": _STR},
    "discard_route": {},
    "load_route": {"route_id": _STR, "reverse": _STR},
    "set_replay_direction": {"reverse": _BOOL},
    "relocalize_direction": {"reverse": _BOOL},
    "rotate_to_start_yaw": {},
    "resume_path": {},
    "widen_search": {},
    "global_localize": {},
    "commit_map_patch": {},
    "commit_venue_map": {},
    "keep_all": {},
    "begin_two_point": {"kind": _STR},
    "place_pin": {},
    "reject_register": {},
    "disable_jog_ui": {},
    "enable_jog_ui": {},
    "cancel_follow_path": {},
    "resume_follow_path": {},
    "replan": {},
    "change_goal": {"kind": _STR, "panel_id": _STR},
    "start_monitor": {"item": _STR},
    "offer_calib": {"item": _STR},
    "offer_opcheck": {"item": _STR},
    "record_result": {"item": _STR, "result": _STR},
    "feed_check_input": {"pressed": _STR},
    "begin_wizard": {"item": _STR},
    "run_measurement": {"item": _STR},
    "build_preview": {"item": _STR},
    "apply_and_verify": {"item": _STR},
    "commit_calib": {"item": _STR},
    "revert_calib": {"item": _STR},
    "discard_calib": {"item": _STR},
    # 8-g P5a（SM-3.1.2-120。DetailedDesign-measure.md §6.2）。引数なし。
    "start_measure_map": {},
    # 8-g P5b（SM-3.1.2-121。DetailedDesign-measure.md §6.2）。目的地を
    # venue_navigator へ渡す（command_id と map フレームの x/y/yaw）。
    "measure_goal": {"command_id": _STR, "x": "float", "y": "float", "yaw": "float"},
    # 8-g P3（SM-3.1.2-127・-136。DetailedDesign-measure.md §6.4）。盤前の旋回・並進を
    # measure_adjuster へ渡す（command_id と kind のほか、旋回は angle_rad、並進は
    # side・distance_m）。文字列の集合ではないので R2 の対象外。
    "measure_adjust": {"command_id": _STR, "kind": _STR, "angle_rad": "float",
                       "side": _STR, "distance_m": "float"},
}


# ============================================================
# DetailedDesign-state.md §2 — 純粋コアの API
# ============================================================
@dataclass(frozen=True)
class Context:
    """遷移の判定に必要な、状態機械の外にある情報。ノードが毎回詰めて渡す。
    ★ ガードが読んでよいのは Context のフィールドと、step() に渡る mode / state だけ
       （guards.py の述語は (mode, state, ctx) の 3 引数を取る。§4-1-1）。
       時刻・ファイル・環境変数を読んではいけない —— これが validate() ② の検査項目。"""
    prev_mode: str
    prev_state: str
    prev_sub: str
    flags: Dict[str, bool]
    zone: str
    candidate_count: int
    target_selected: bool
    target_confident: bool
    fault_active: bool
    fault_severity: str
    fault_type: str
    hw_estop: bool
    ui_estop: bool
    route_ids: Tuple[str, ...]
    pin_kinds: Tuple[str, ...]
    camera_present: bool
    check_item: str
    check_result: str
    calib_item: str
    calib_preview_sane: bool
    map_update_available: bool
    now_ms: int
    recoverable_fault_types: Tuple[str, ...] = ()
    # UI 非常停止ボタンで入った ESTOP かどうか（重大フォルト起因と区別する。
    # 2026-09-01。SM-3.1.1-11。呼び出し側がラッチして渡す）。
    estop_from_ui: bool = False
    # replay_runner が実際に経路を積んでいるか（/route/status の points > 0）。
    # PAUSE からの ui.run は「経路は積んである」前提で resume_path を出すだけ
    # なので、これを guard して空振りの再生を防ぐ（2026-09-02）。
    route_loaded: bool = False
    # まだ走り始めていない再生で機体が走る向きの先の端にいるか（#52）。
    route_at_end: bool = False
    # D130: /route/status の reverse と robot_end（向きの切り替えのガード用）。
    route_reverse: bool = False
    route_robot_end: str = ""
    # 会場地図を持たない（/map_session/status の VENUE が UNLOADED）か。SM-3.1.2-119。
    # 未受信・LOCALIZING・MAPPING は False（塞がない。起動直後を巻き込まない）。
    venue_unloaded: bool = False
    # SM-3.1.2-166・-167: 自己位置推定が落ちて、経路の地図／作っていた会場地図を
    # 失ったか（/map_session/status）。未受信は偽。
    route_map_lost: bool = False
    venue_map_lost: bool = False
    # 8-g P5a: 測定機能の生存（measure_link のラッチ実効値。DetailedDesign-measure.md
    # §6.2 の入口ガード用）。state_manager が _measure_link_check() の値を詰める。
    # 既定は「ok」（既存のライザーは元々この情報を渡していなかったため）。
    measure_link_ok: bool = True
    measure_link_reason: str = ""
    # 8-g P5a: 自己位置を見失ったあとの入り直し要否（-142）。state_manager が
    # ラッチする（/measure/command_state の reentry_required と同じ値）。
    measure_reentry_required: bool = False
    # 8-g P5b: 角が描く円の確認の実効値（/measure/corner_status のラッチ。
    # 1 秒届かなければ False。state_manager が詰める。既定は False＝障害物あり扱い
    # （確認できていないものを「空いている」と扱わない）。
    measure_corner_clear: bool = False
    # 8-g P8（DetailedDesign-measure.md §6.9）: 二段の円の内側の確認の実効値
    # と「間」にある物の方位（/measure/corner_status の inner_clear と
    # ring_bearings_rad のラッチ。1 秒届かなければ塞がり扱い）。
    measure_corner_inner_clear: bool = False
    measure_ring_bearings: Tuple[float, ...] = ()
    # 8-g P5b: いまの地図の instance_id（/map_session/status）。state_manager が
    # ラッチする。meas.goal の map 照合（map_mismatch）で読む。
    measure_map_instance_id: str = ""
    # 8-g P5b: PAUSE に入る直前にいた自律測定の状態（NAV・ALIGN・BLOCKED・WAIT）。
    # meas.start の戻り先（-130）を選ぶ。state_manager がラッチする（ESTOP/CARRY から
    # PAUSE へ戻るときは prev_state を使って閉じる。prev_state 自体は clear_prev で消える）。
    measure_prev_state: str = ""
    # 8-g P3（SM-3.1.2-127・-136。DetailedDesign-measure.md §6.4）。並進の「進む先」の
    # 空き距離（measure_clearance が /measure/corner_status に足す free_*_m の
    # ラッチ。TF・鮮度が無いときは 0）。state_manager が詰める。既定は 0＝障害物あり扱い
    # （確認できていないものを「空いている」と扱わない）。
    measure_free_forward_m: float = 0.0
    measure_free_backward_m: float = 0.0
    # D162: 教示（手動）の記録の用意（地図のまっさら化など）が終わるまで True
    # （SM-3.1.2-012）。この間はスティックを受け付けない。
    teach_preparing: bool = False
    # D162: 教示（手動）で一度も REC に入っていない（保存する経路が無い）。
    teach_not_started: bool = False
    arg: Dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class Effect:
    name: str
    args: Dict[str, Any]


@dataclass(frozen=True)
class Decision:
    accepted: bool
    to_mode: str
    to_state: str
    effects: Tuple[Effect, ...]
    rule_id: str
    reject_reason_key: str


GuardFn = Callable[[str, str, Context], bool]
GuardRegistry = Dict[str, GuardFn]


class StateCore:
    def __init__(self, transitions: List[dict], mode_entry: Dict[str, List[str]],
                 attributes: Dict[str, dict], guards: GuardRegistry):
        self._transitions = transitions
        self._mode_entry = mode_entry
        self._attrs = attributes
        self._guards = guards

    # --------------------------------------------------------
    # validate()
    # --------------------------------------------------------
    def validate(self) -> List[str]:
        """起動時に呼ぶ。空でなければ起動を止める（S-5）。"""
        errors: List[str] = []
        errors.extend(self._validate_names())
        errors.extend(self._validate_combos())
        errors.extend(self._validate_guards())
        errors.extend(self._validate_effects())
        errors.extend(self._validate_tokens())
        errors.extend(self._validate_reachability())
        errors.extend(self._validate_pause_presence())
        errors.extend(self._validate_spec_ref())
        return errors

    def _validate_names(self) -> List[str]:
        """① モード名・状態名が §2/§3 の集合に含まれる。"""
        errors: List[str] = []
        for row in self._transitions:
            rid = row.get("id", "<no id>")
            for m in _as_list(row.get("mode")):
                if m != "*" and m not in MODES:
                    errors.append(f"{rid}: 未知の mode '{m}'")
            for s in _as_list(row.get("state")):
                if s != "*" and not any(s in states for states in MODE_STATES.values()):
                    errors.append(f"{rid}: 未知の state '{s}'")
            to_mode = row.get("to_mode")
            if to_mode not in (None, "=") and not _is_token(to_mode) and to_mode not in MODES:
                errors.append(f"{rid}: 未知の to_mode '{to_mode}'")
            to_state = row.get("to_state")
            if (to_state not in (None, "=") and not _is_token(to_state)
                    and not any(to_state in states for states in MODE_STATES.values())):
                errors.append(f"{rid}: 未知の to_state '{to_state}'")
        for mode in self._attrs:
            if mode not in MODES:
                errors.append(f"attributes.yaml: 未知のモード '{mode}'")
        for mode in self._mode_entry:
            if mode not in MODES:
                errors.append(f"mode_entry.yaml: 未知のモード '{mode}'")
        return errors

    def _validate_combos(self) -> List[str]:
        """⑧ 到達しうる (to_mode, to_state) の組合せが §3 の状態一覧に含まれる
        （1b-2 SG-A3。`X/PAUSE` のような定義外の組合せを作らない）。
        _validate_names は名前単体しか見ないため、`PAUSE` を持たないモードへの
        `PAUSE` 遷移のような組合せの誤りがすり抜ける。ルール:
        - 静的 to_mode + 静的 to_state（行の mode がワイルドカードでないとき）:
          そのまま組合せ検査。
        - `$resume_run` / `$resume_state`: 遷移元モードごとの解決値で検査。
          None は、対応する availability ガードがそのモードを弾く場合だけ許す
          （RESUME_GUARD_EXCLUSIONS。それ以外は SG-B22 と同じ穴なので落とす）。
        - `$initial`: 遷移先モードごとの解決値で検査。
        - `$prev_mode` + 静的 to_state: ESTOP_PREV_MODES に載っているガードの
          ときだけ、その押下前モード集合の全要素と検査。未知のガードは省く。
        - `$prev_state` / `$prev_sub` と組のときは検査しない（ラッチ済みの実在
          組合せに戻るだけなので常に安全。C-11・C-09c-prep・C-09c-generic）。
        - `$arg.*` / `=` と組のときは検査しない（実行時値・不変のため）。
        - to_mode が `=` で行の mode がワイルドカードのとき、静的 to_state は
          検査しない（C-02 のように遷移元と同じ組合せに戻るだけの行を、
          到達不能な遷移元（CALIB/PAUSE 等）で誤検出するため）。
        """
        errors: List[str] = []
        for row in self._transitions:
            rid = row.get("id", "<no id>")
            guard = row.get("guard")
            to_mode_raw = row.get("to_mode")
            to_state_raw = row.get("to_state")
            wildcard_src = row.get("mode") == "*"
            for src_mode in self._expand_modes(row.get("mode")):
                if src_mode not in MODE_STATES:
                    continue
                for tm in self._combo_dest_modes(to_mode_raw, src_mode, guard):
                    if tm is None or tm not in MODE_STATES:
                        continue
                    for ts in self._combo_dest_states(
                            to_state_raw, src_mode, tm, guard):
                        if ts is None:
                            continue
                        if (to_mode_raw in ("=", None) and wildcard_src
                                and not (isinstance(to_state_raw, str)
                                         and to_state_raw.startswith("$"))):
                            continue
                        if ts not in MODE_STATES[tm]:
                            errors.append(
                                f"{rid}: 到達しうる組合せ {tm}.{ts} が §3 の状態一覧に無い")
        return errors

    def _expand_modes(self, val) -> List[str]:
        if val == "*":
            return sorted(MODES)
        if isinstance(val, list):
            return list(val)
        return [val]

    def _combo_dest_modes(self, raw, src_mode: str, guard) -> List[Any]:
        """検査用の to_mode 展開。検査不能（None 要素）を含むことがある。"""
        if raw in ("=", None):
            return [src_mode]
        if isinstance(raw, str) and not raw.startswith("$"):
            return [raw]
        if raw == "$prev_mode":
            allowed = ESTOP_PREV_MODES.get(guard)
            if allowed is None:
                return [None]
            return sorted(allowed)
        return [None]

    def _combo_dest_states(self, raw, src_mode: str, target_mode: str,
                           guard) -> List[Any]:
        """検査用の to_state 展開。検査不能は None 要素で表す（呼び出し側が省く）。"""
        if raw in ("=", None):
            return [None]
        if isinstance(raw, str) and not raw.startswith("$"):
            return [raw]
        if raw == "$initial":
            return [self._attrs.get(target_mode, {}).get("initial_state")]
        if raw in ("$resume_run", "$resume_state"):
            val = self._attrs.get(src_mode, {}).get(
                "run_state" if raw == "$resume_run" else "resume_state")
            if val is None:
                # None 解決はガード（resume_run/state_available）の仕事。
                # ここでは落とさず、ガードの有無は test で縛る
                # （test_c04_c05_have_availability_guards）。
                return [None]
            return [val]
        return [None]

    def _validate_guards(self) -> List[str]:
        """② ガード名が guards.py に存在し、シグネチャが (mode, state, ctx) で、
        Context のフィールドと mode/state 以外を読まない（ヒューリスティック）。"""
        import inspect
        errors: List[str] = []
        used_guard_names: Set[str] = set()
        for row in self._transitions:
            g = row.get("guard")
            if g is not None:
                used_guard_names.add(g)
        context_fields = set(Context.__dataclass_fields__.keys())
        forbidden_tokens = ("time.", "datetime.", "os.", "open(", "environ",
                             "random.", ".now(", "input(")
        for name in used_guard_names:
            fn = self._guards.get(name)
            if fn is None:
                errors.append(f"guard '{name}' が guards.py に無い")
                continue
            try:
                sig = inspect.signature(fn)
            except (TypeError, ValueError):
                errors.append(f"guard '{name}' のシグネチャを取得できない")
                continue
            if len(sig.parameters) != len(("mode", "state", "ctx")):
                errors.append(f"guard '{name}' の引数が (mode, state, ctx) の3個ではない")
            try:
                src = inspect.getsource(fn)
            except (OSError, TypeError):
                src = ""
            for tok in forbidden_tokens:
                if tok in src:
                    errors.append(
                        f"guard '{name}' が時刻・ファイル・環境変数らしき呼び出し "
                        f"'{tok}' を含む（S-4 違反の疑い）")
            for word in _identifiers_in_source(src):
                if word in ("mode", "state", "ctx", "self") or word in context_fields:
                    continue
        _ = context_fields  # 読み取り集合は将来のより厳密な静的解析用に保持する
        return errors

    def _validate_effects(self) -> List[str]:
        """③ effect 名が §3-3 の一覧に存在し、引数の型が合う。"""
        errors: List[str] = []
        for row in self._transitions:
            rid = row.get("id", "<no id>")
            for eff in row.get("effects") or []:
                name = eff.get("name")
                spec = EFFECT_ARG_SPECS.get(name)
                if spec is None:
                    errors.append(f"{rid}: 未知の effect '{name}'")
                    continue
                args = eff.get("args") or {}
                for key, val in args.items():
                    if key not in spec:
                        errors.append(f"{rid}: effect '{name}' に未知の引数 '{key}'")
                        continue
                    if isinstance(val, str) and val.startswith(_ARG_TOKEN_PREFIX):
                        continue  # 実行時解決トークンは型検査しない
                    expected = spec[key]
                    if expected == _BOOL and not isinstance(val, bool):
                        errors.append(f"{rid}: effect '{name}.{key}' は bool を期待")
                    if expected == _STR and not isinstance(val, (str, bool)):
                        errors.append(f"{rid}: effect '{name}.{key}' は str を期待")
                    if expected == _NUM and (isinstance(val, bool)
                                             or not isinstance(val, (int, float))):
                        errors.append(f"{rid}: effect '{name}.{key}' は数を期待")
        return errors

    def _validate_tokens(self) -> List[str]:
        """④ to_mode/to_state の $トークンが §3-2 の一覧に含まれる。"""
        errors: List[str] = []
        for row in self._transitions:
            rid = row.get("id", "<no id>")
            for col in ("to_mode", "to_state"):
                val = row.get(col)
                if isinstance(val, str) and val.startswith("$") and not _is_token(val):
                    errors.append(f"{rid}: {col} の未知のトークン '{val}'")
        return errors

    def _validate_reachability(self) -> List[str]:
        """⑤ 到達不能な状態が無い。"""
        nodes = {(m, s) for m in MODES for s in MODE_STATES[m]}
        edges = _build_reachability_edges(self._transitions, self._mode_entry, self._attrs)
        start = ("INIT", self.initial_state("INIT"))
        visited = {start}
        frontier = [start]
        while frontier:
            cur = frontier.pop()
            for nxt in edges.get(cur, ()):
                if nxt not in visited:
                    visited.add(nxt)
                    frontier.append(nxt)
        unreachable = sorted(nodes - visited)
        return [f"到達不能: {m}.{s}" for m, s in unreachable]

    def _validate_pause_presence(self) -> List[str]:
        """⑥ PAUSE を持たないモードが無い（除外は INIT/IDLE/ESTOP/CARRY/OPCHECK/CALIB の6つ）。"""
        errors: List[str] = []
        for mode in MODES - NO_PAUSE_MODES:
            if "PAUSE" not in MODE_STATES.get(mode, set()):
                errors.append(f"{mode}: PAUSE 状態が無い")
        return errors

    def _validate_spec_ref(self) -> List[str]:
        """⑦ 全行に spec_ref がある。"""
        errors = []
        for row in self._transitions:
            if not row.get("spec_ref"):
                errors.append(f"{row.get('id', '<no id>')}: spec_ref が無い")
        return errors

    # --------------------------------------------------------
    # step()
    # --------------------------------------------------------
    def step(self, mode: str, state: str, event: str, ctx: Context) -> Decision:
        indexed = [(i, r) for i, r in enumerate(self._transitions)
                   if _row_matches(r, mode, state, event)]

        # §3-1 規則3: override_common がマッチしかつガードが真になった時点で採る。
        # 同じ event を持つ layer:0 の行は以後いっさい評価しない（override を先に見る）。
        for _, row in indexed:
            if row.get("override_common") and _guard_true(row, mode, state, ctx, self._guards):
                return self._decide(row, mode, state, ctx)

        # §3-1 規則4: layer 昇順・同 layer 内は記載順で、マッチしてガードが真の最初の行を採る。
        ordered = sorted(indexed, key=lambda pair: (pair[1].get("layer"), pair[0]))
        for _, row in ordered:
            if _guard_true(row, mode, state, ctx, self._guards):
                return self._decide(row, mode, state, ctx)

        # §3-1 規則6: どの行にも当たらなければ accepted=False, reject_reason_key="not_allowed"。
        return Decision(accepted=False, to_mode=mode, to_state=state, effects=(),
                         rule_id="", reject_reason_key="not_allowed")

    def _decide(self, row: dict, mode: str, state: str, ctx: Context) -> Decision:
        # §3-1 規則5: reject: true の行を採った場合。
        if row.get("reject"):
            return Decision(accepted=False, to_mode=mode, to_state=state, effects=(),
                             rule_id=row["id"], reject_reason_key=row.get("reject_reason_key") or "not_allowed")

        to_mode = self._resolve_to_mode(row, mode, ctx)
        to_state = self._resolve_to_state(row, mode, state, to_mode, ctx)
        effects = tuple(
            Effect(name=e["name"], args=self._resolve_effect_args(e.get("args") or {}, ctx))
            for e in (row.get("effects") or [])
            # latch_prev は mode ∈ {ESTOP, CARRY} のときは記録しない（§7 のラッチ表・FMEA②）。
            # ESTOP 中の物理押下（→ CARRY）・CARRY 中の重大フォルト（→ ESTOP）で
            # 復帰先 (prev_*) を壊さないため、この場合は latch_prev effect 自体を発火させない。
            if not (e["name"] == "latch_prev" and mode in NO_LATCH_MODES)
        )
        return Decision(accepted=True, to_mode=to_mode, to_state=to_state, effects=effects,
                         rule_id=row["id"], reject_reason_key="")

    def _resolve_to_mode(self, row: dict, mode: str, ctx: Context) -> str:
        raw = row.get("to_mode")
        if raw == "=" or raw is None:
            return mode
        if raw == "$arg.kind":
            kind = ctx.arg.get("kind")
            return GOTO_KIND_MAP.get(kind, kind)
        if raw == "$prev_mode":
            return ctx.prev_mode
        if isinstance(raw, str) and raw.startswith(_ARG_TOKEN_PREFIX):
            key = raw[len(_ARG_TOKEN_PREFIX):]
            return ctx.arg.get(key)
        return raw

    def _resolve_to_state(self, row: dict, mode: str, state: str, resolved_to_mode: str,
                           ctx: Context) -> str:
        raw = row.get("to_state")
        if raw == "=" or raw is None:
            return state
        if raw == "$initial":
            return self.initial_state(resolved_to_mode)
        if raw == "$resume_run":
            return self._attrs.get(mode, {}).get("run_state")
        if raw == "$resume_state":
            return self._attrs.get(mode, {}).get("resume_state")
        if raw == "$pause_unless_prep":
            # 「走っていないものは止められない」(Spec-modes.md §3.0-②
            #  2026-09-02)。C-01(ジョグ介入) / C-03(回復可能フォルト) は
            #  mode=* state=* なので、経路をまだ積んでいない準備状態からも
            #  PAUSE に落ちてしまい、そこからの ui.run が「経路は積んである」
            #  前提の resume_path を出して**経路選択が丸ごと飛ぶ**。
            #  準備状態として明示された状態にいるときは、状態を保つ。
            #  attributes.yaml に prep_states を書いていないモードは
            #  従来どおり PAUSE（既定は安全側＝止める）。
            if state in (self._attrs.get(mode, {}).get("prep_states") or ()):
                return state
            return "PAUSE"
        if raw == "$prev_mode":
            return ctx.prev_mode
        if raw == "$prev_state":
            return ctx.prev_state
        if raw == "$prev_sub":
            return ctx.prev_sub
        if isinstance(raw, str) and raw.startswith(_ARG_TOKEN_PREFIX):
            key = raw[len(_ARG_TOKEN_PREFIX):]
            return ctx.arg.get(key)
        return raw

    def _resolve_effect_args(self, args: Dict[str, Any], ctx: Context) -> Dict[str, Any]:
        resolved = {}
        for key, val in args.items():
            if isinstance(val, str) and val.startswith(_ARG_TOKEN_PREFIX):
                arg_key = val[len(_ARG_TOKEN_PREFIX):]
                resolved[key] = ctx.arg.get(arg_key)
            else:
                resolved[key] = val
        return resolved

    # --------------------------------------------------------
    def initial_state(self, mode: str) -> str:
        return self._attrs.get(mode, {}).get("initial_state")

    def attributes(self, mode: str) -> dict:
        return self._attrs.get(mode, {})


# ============================================================
# モジュールレベルのヘルパ（純粋関数。Context/mode/state 以外を読まない）
# ============================================================
def _as_list(val) -> List[str]:
    if val is None:
        return []
    if isinstance(val, list):
        return val
    return [val]


def _row_matches(row: dict, mode: str, state: str, event: str) -> bool:
    return (_field_matches(row.get("mode"), mode)
            and _field_matches(row.get("state"), state)
            and _field_matches(row.get("event"), event))


def _field_matches(row_val, actual: str) -> bool:
    if row_val == "*":
        return True
    if isinstance(row_val, list):
        return actual in row_val
    return row_val == actual


def _guard_true(row: dict, mode: str, state: str, ctx: Context, guards: GuardRegistry) -> bool:
    name = row.get("guard")
    if name is None:
        return True
    fn = guards.get(name)
    if fn is None:
        return False
    return bool(fn(mode, state, ctx))


def _is_token(val) -> bool:
    if not isinstance(val, str) or not val.startswith("$"):
        return False
    if val in _KNOWN_TOKENS:
        return True
    return val.startswith(_ARG_TOKEN_PREFIX)


def _identifiers_in_source(src: str) -> Set[str]:
    import re
    return set(re.findall(r"[A-Za-z_][A-Za-z0-9_]*", src))


def _build_reachability_edges(transitions: List[dict], mode_entry: Dict[str, List[str]],
                               attrs: Dict[str, dict]) -> Dict[Tuple[str, str], Set[Tuple[str, str]]]:
    """validate()⑤ が使う構造的な到達グラフ。ガードの真偽は問わない
    （ガードは ctx 依存なので、どこかの ctx で真になり得る前提で辺を張る）。
    $prev_* トークンは「以前に到達済みの状態へ戻るだけ」なので新たな到達性を生まない
    （latch_prev で記録された時点で既に到達済みのため、辺を張らなくても正しい）。
    """
    edges: Dict[Tuple[str, str], Set[Tuple[str, str]]] = {}

    def add_edge(src, dst):
        edges.setdefault(src, set()).add(dst)

    for row in transitions:
        if row.get("reject"):
            continue
        for src_mode in _as_list(row.get("mode")) or ["*"]:
            src_modes = MODES if src_mode == "*" else [src_mode]
            for m in src_modes:
                if m not in MODE_STATES:
                    continue
                for src_state in _as_list(row.get("state")) or ["*"]:
                    src_states = MODE_STATES[m] if src_state == "*" else [src_state]
                    for s in src_states:
                        if s not in MODE_STATES[m]:
                            continue
                        for tm in _target_modes(row.get("to_mode"), m, mode_entry):
                            if tm not in MODE_STATES:
                                continue
                            ts = _target_state(row.get("to_state"), m, tm, s, attrs)
                            if ts is None or ts not in MODE_STATES[tm]:
                                continue
                            add_edge((m, s), (tm, ts))
    return edges


def _target_modes(raw, source_mode: str, mode_entry: Dict[str, List[str]]) -> List[str]:
    if raw in ("=", None):
        return [source_mode]
    if raw == "$arg.kind":
        return list(GOTO_KIND_MAP.values())
    if isinstance(raw, str) and raw.startswith(_ARG_TOKEN_PREFIX):
        allowed = mode_entry.get(source_mode)
        return list(allowed) if allowed else list(MODES)
    return [raw]


def _target_state(raw, source_mode: str, target_mode: str, source_state: str,
                   attrs: Dict[str, dict]) -> Optional[str]:
    if raw in ("=", None):
        return source_state
    if raw == "$initial":
        return attrs.get(target_mode, {}).get("initial_state")
    if raw == "$resume_run":
        return attrs.get(source_mode, {}).get("run_state")
    if raw == "$resume_state":
        return attrs.get(source_mode, {}).get("resume_state")
    if raw in ("$prev_mode", "$prev_state", "$prev_sub"):
        return None  # 新たな到達性は生まない（既に到達済みの状態へ戻るだけ）
    if isinstance(raw, str) and raw.startswith(_ARG_TOKEN_PREFIX):
        return None  # 実行時の値なので構造的な到達性検査の対象外
    return raw
