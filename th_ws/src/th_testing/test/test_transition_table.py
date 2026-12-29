"""test_transition_table.py — transitions.yaml のトレーサビリティ試験（WP-STATE-01）

DetailedDesign-state.md §11 の要件 1・2・2r・2f・3 に対応する。
th_state/th_state/state_core.py は rclpy に依存しないので、この試験も ROS2 を必要としない。
"""
import re
from collections import Counter

import pytest

import conftest
from th_state import state_core


# ============================================================
# 準備: transitions.yaml をモジュールレベルで読み込む（parametrize に使うため）
# ============================================================
_CONFIG_DIR = conftest.th_state_config_dir()

import yaml as _yaml

with open(_CONFIG_DIR / "transitions.yaml", encoding="utf-8") as _f:
    _TRANSITIONS = _yaml.safe_load(_f)
with open(_CONFIG_DIR / "mode_entry.yaml", encoding="utf-8") as _f:
    _MODE_ENTRY = _yaml.safe_load(_f)
with open(_CONFIG_DIR / "attributes.yaml", encoding="utf-8") as _f:
    _ATTRIBUTES = _yaml.safe_load(_f)

_SPEC_ID_RE = re.compile(r"SM-3\.1\.[12]-\d+[a-z]?")

# DetailedDesign-state.md §4.4.3 — 1つの正本IDに複数の詳細行が対応する組（これが行数差の全部）。
# SM-3.1.1-11 は 2026-09-01 の UI 非常停止復帰変更で 1 → 4 行に分割（C-09 / -09b / -09c / -09d。
# Spec-modes.md §3.1.1 SM-3.1.1-11 の 1 行が「解除／戻る／メニューへ」を包含する）。
# 2026-10-05 の 1b-2（SG-A3・SG-A5）で C-09b-init を足し、C-09c を 12 行に分割。
# 内訳: C-09 / C-09b-init / C-09b / C-09c-summon / -at-panel / -at-home / -opcheck /
# -calib / -prep-return / -prep / -running / -confirm / -localize / -generic /
# C-09d = 16。2026-10-22 に -blocked を廃し（BLOCKED／ALIGN は -running の PAUSE へ）15。
# 2026-10-14（T-2 ③）で C-11 も同じ 12 行に分割（C-11-summon / 〜 / -generic）。
# SM-3.1.1-14 = 12。2026-10-22 に C-11-blocked を廃して 11。
SPEC_FANOUT = {
    "SM-3.1.1-03": 2, "SM-3.1.1-04": 2, "SM-3.1.1-05": 2,
    "SM-3.1.1-10": 9, "SM-3.1.1-11": 18, "SM-3.1.1-14": 14, "SM-3.1.2-004": 2,
    "SM-3.1.2-043": 2,     "SM-3.1.2-069": 3, "SM-3.1.2-094": 4,
    # 1b-7 SG-B11: SM-3.1.2-017 は T-TEACH-05（ui.run 拒否）と T-TEACH-05J
    # （ui.jog.hold 拒否。C-01 が SAVED を抜ける穴塞ぎ）の 2 行。
    # 1b-1 SG-A7: SM-3.1.1-04 は C-04 と T-PREP-16、-05 は C-05 と T-PREP-17 の 2 行。
    # 1b-1 SG-A12: SM-3.1.1-03 は C-03（回復フォルト）と C-16（在席喪失）の 2 行。
    # 1b-7 SG-B3: SM-3.1.1-10 は C-08（終了）・C-12（手押し中の終了）に加え、
    # W-4 の答えを受ける T-IDLE-01（ui.save）・T-IDLE-02（ui.discard）の 4 行。
    # D112（2026-11-30）: 教示の「終了」は FINISH で保存の確認を待つ。T-TEACH-07（入る）・
    # -08（保存して終了）・-09（破棄して終了）・-10（やめる）・-11（スティック拒否）の 5 行を足して 9 行。
    # 2026-12-30: 一度も倒していない教示（手動）の「終了」を窓なしで抜ける T-TEACH-07N を足して 9 行。
    # WP-ONSITE-F3: PREP / SUMMON の「対象選択」は ui.select_target と
    # evt.auto_selected の 2 経路（FOLLOW の SM-3.1.2-004 と同じ形）。
    "SM-3.1.2-105": 2, "SM-3.1.2-106": 2, "SM-3.1.2-017": 2,
    # 2026-12-15 教示の保存の書き出し: T-TEACH-08 は SM-3.1.1-10 から SM-3.1.2-153 へ移した
    # （-10 は 8 行）。-152 は T-TEACH-14／-14X、-153 は -08／-13／-13N／-15、
    # -154 は T-TEACH-16／-17 の各複数行。
    "SM-3.1.2-152": 2, "SM-3.1.2-153": 5, "SM-3.1.2-154": 2,
    # D162: -015 = T-TEACH-03M・-03MX（用意中の拒否）、-016 = -04X（未走行の拒否）・
    # -04。-153 に -08X（未走行の「保存して終了」の拒否）を足して 5 行。
    "SM-3.1.2-015": 2, "SM-3.1.2-016": 2,
    # WP-TRANSIT-04: -012 = T-TEACH-01（手動）・-01FX（対象なし拒否）・-01F、
    # -014 = -03X（対象なし拒否）・-03、-156 = -20・-21、-157 = -22・-23、
    # -158 = -24・-24P・-25・-26、-159 = -27・-27C・-28。
    # -11 は C-09c-teach-confirm、-14 は C-11-teach-confirm を足して各 +1。
    "SM-3.1.2-012": 3, "SM-3.1.2-014": 2,
    "SM-3.1.2-156": 2, "SM-3.1.2-157": 2, "SM-3.1.2-158": 4, "SM-3.1.2-159": 3,
    # #52: SM-3.1.2-161（終わりの端での再生拒否）は READY と PAUSE の拒否 2 行。
    "SM-3.1.2-161": 2,
    # D136（2026-12-23）: -164 は塞がれている間の行き先の受理 2 行と盤の登録なしの拒否。
    # -060 は T-PNAV-07 と別の道が無い案内の T-NAV-reroute-no-path。会場地図なし
    # （-119）と回復フォルト（SM-3.1.1-19）は BLOCKED の拒否行が 1 つずつ増えた。
    "SM-3.1.2-164": 3, "SM-3.1.2-060": 2,
    # 1b-9 SG-A9: SM-3.1.2-066（作業中は行き先を拒否）は、IDLE_P からの遷移行 T-ATP-05 と、
    # WORKING の拒否行 T-ATP-05-working（拒否理由 working_in_progress を返す）の 2 行。
    "SM-3.1.2-066": 2,
    # 1b-11 SG-B13: SM-3.1.1-15 は C-13（遷移）に加え、前提の拒否行
    # C-13-replay-no-route（no_route_recorded）の 2 行。
    # C-13-leash-no-device は LINE/LEASH 廃止（2026-11-27 D7）で削除。
    "SM-3.1.1-15": 2,
    # SM-3.1.1-19（2026-11-10）: 運用入口の拒否。モード選択（IDLE/MANUAL）・
    # IDLE の行き先選択・AT_HOME の行き先選択の 3 行。
    "SM-3.1.1-19": 4,
    # A-11（2026-11-12）: SM-3.1.2-052（PREP の「保存」）は、保存の依頼 T-PREP-12・
    # 成功の通知 T-PREP-19（→SAVED）・失敗の通知 T-PREP-20（案内）の 3 行。
    "SM-3.1.2-052": 3,
    # 1b-11 SG-B19: SM-3.1.2-020 は T-REPLAY-01（経路選択）に加え、読み込み失敗の
    # 受け口 T-REPLAY-12（地図無し）・T-REPLAY-13（読込不可）の 3 行。
    "SM-3.1.2-020": 3,
    # 1b-11 SG-B14: 地図更新 OFF の「保存」は理由付きで拒否する（map_update_off）。
    # 遷移行と拒否行（T-REPLAY-08X ほか）の 2 行ずつ。
    "SM-3.1.2-028": 2, "SM-3.1.2-099": 2, "SM-3.1.2-100": 2,
    "SM-3.1.2-101": 2, "SM-3.1.2-102": 2,
    # SM-3.1.2-119: 会場地図を持たない間の拒否。行き先（T-VUL-goto）と再開（T-VUL-run）の 2 行。
    "SM-3.1.2-119": 4,
    # SM-3.1.2-166・-167: 地図を失っている間の拒否。経路（再生と再開・地図全体・向き）
    # と試験準備（保存・待機場所・再開・登録）。
    # SM-3.1.2-103: 選び直しは PAUSE・READY と、地図を失った LOCALIZE の 2 行。
    "SM-3.1.2-103": 2,
    "SM-3.1.2-166": 3, "SM-3.1.2-167": 4,
    # SM-3.1.2-143（2026-11-12 A-12②）: SUMMON/POINT はジョグで PAUSE に落とさない。
    # ジョグ開始（T-SUM-18）とリース満了（T-SUM-19）の 2 行。
    "SM-3.1.2-143": 2,
    # 自律測定（8-g P5a。DetailedDesign-measure.md §6.2）:
    # -120（入口）= 拒否 2 行（C-15-measure-link-version／-lost）+ 受理 1 行
    # （C-15-auto-measure。効果 start_measure_map）。理由キーを分けるため 3 行。
    "SM-3.1.2-120": 3,
    # -130（発進）= 拒否 2 行（T-MEAS-01X の入り直し要否・T-MEAS-01C の角の確認）
    # + 受理 3 行（T-MEAS-01N→NAV・T-MEAS-01A→ALIGN・T-MEAS-01→WAIT）。
    "SM-3.1.2-130": 5,
    # -131（中止）= T-MEAS-02（PAUSE）+ T-MEAS-02B（NAV・ALIGN・BLOCKED）の 2 行。
    "SM-3.1.2-131": 2,
    # -121（目的地）= 拒否 3 行（入り直し要否・map_mismatch・角の確認）+ 受理 1 行
    # （T-MEAS-08 の measure_goal）。
    "SM-3.1.2-121": 4,
    # 8-g P2（停止命令）: -062（入口）= T-ATP-01（ui.working）+ C-01-working
    # （ジョグの拒否行）。-139（回復フォルト・途絶）= T-ATP-08-fault +
    # T-ATP-09-ack の 2 行。-063（meas.done）は T-ATP-02-done の 1 行だけ
    # （T-ATP-02 の ui.working off は -134）。-140 の復帰行は -11/-14 に含む。
    "SM-3.1.2-062": 2,
    "SM-3.1.2-139": 3,
    # 8-g P3: -127・-136（受理）= 拒否行（reentry/corner/path の 3 行）+
    # 受理行（turn・translate の 2 行）で 5・4 行。-128・-137（ADJUST の終わり）
    # = done・timeout・failed の 3 行。
    # 8-g P8（§6.9）: 旋回と並進の角の拒否行を分けたので各 +1 行。
    "SM-3.1.2-127": 6,
    # 8-g P5c: meas.set_limits の AT_PANEL 行を -136 に足した（turn・translate の
    # 受理 2 行 + 拒否 2 行 + set_limits 1 行 = 5 行）。
    # 8-g P8（§6.9）: 旋回と並進の角の拒否行を分けたので +1 行。
    "SM-3.1.2-136": 6,
    # -135（終了）= T-MEAS-03（meas.finish）+ T-MEAS-04（meas.set_limits。
    # 正本 §3.1.2 に専用の番号が無いので AUTO_MEASURE の行として -135 段落に載せる）。
    "SM-3.1.2-135": 2,
    "SM-3.1.2-128": 3,
    # 2026-12-07（F-66）: -149（出口）= ui.working off + meas.done の 2 行。
    # -150（移動の一時停止中から停止命令へ）= 受理 1 行 + 拒否 1 行の 2 行。
    "SM-3.1.2-149": 2, "SM-3.1.2-150": 2,
    "SM-3.1.2-137": 3,
}


def _load_spec_ids(spec_path):
    text = spec_path.read_text(encoding="utf-8")
    # 取り消し線（~~...~~）で欠番にした ID（例: 2026-11-27 D7 で廃止した
    # SM-3.1.2-030〜-041）は遷移行を要求しないので除外する。
    text = re.sub(r"~~[^~]*~~", "", text)
    return set(_SPEC_ID_RE.findall(text))


# ============================================================
# §11-1: 全行に spec_ref がある
# ============================================================
def test_all_rows_have_spec_ref():
    missing = [row["id"] for row in _TRANSITIONS if not row.get("spec_ref")]
    assert not missing, f"spec_ref が無い行: {missing}"


# ============================================================
# §11-2 / §11-2r / §11-2f: 正本との突き合わせ
# ============================================================
def test_spec_rows_covered(spec_modes_file):
    """Spec-modes.md §3.1.1・§3.1.2 の全 SM- ID すべてに、対応する行が1つ以上ある。
    欠けたら失敗する（行数は主張せず SM- の ID を機械的に数える）。"""
    spec_ids = _load_spec_ids(spec_modes_file)
    covered = {row["spec_ref"] for row in _TRANSITIONS}
    missing = spec_ids - covered
    assert not missing, f"transitions.yaml に無い正本ID: {sorted(missing)}"


def test_no_extra_rows(spec_modes_file):
    """逆方向: 全行の spec_ref が指す正本の ID が実在する（過剰行の検出）。"""
    spec_ids = _load_spec_ids(spec_modes_file)
    used = {row["spec_ref"] for row in _TRANSITIONS}
    extra = used - spec_ids
    assert not extra, f"正本に無い spec_ref: {sorted(extra)}"


def test_fanout_is_exactly_the_declared_six():
    """1正本IDに複数行が対応するのは §4.4.3 の6組だけ（分割の検出）。
    test_spec_rows_covered と test_no_extra_rows だけでは
    「1行を2行に割った」ことを検出できないため、この3本目が要る。"""
    spec_refs = [row["spec_ref"] for row in _TRANSITIONS]
    fanout = {k: v for k, v in Counter(spec_refs).items() if v > 1}
    assert fanout == SPEC_FANOUT, f"宣言されていない fan-out: {fanout}"


# ============================================================
# §11-3: 全行に対応する pytest がある
# ============================================================
def test_every_rule_has_a_test(request):
    """@pytest.mark.rule(<id>) で申告されたテストを収集し、transitions.yaml の id 集合と
    突き合わせる。全行がどこかのテストでカバーされていることを検査する。"""
    declared_ids = {row["id"] for row in _TRANSITIONS}
    covered_ids = set()
    for item in request.session.items:
        for mark in item.iter_markers(name="rule"):
            covered_ids.update(mark.args)
    missing = declared_ids - covered_ids
    assert not missing, f"pytest.mark.rule で申告されていない遷移: {sorted(missing)}"


# ============================================================
# 全行の一般的な発火可能性（§11-3 のマーカー収集対象。他の必須8試験がカバーしない
# 残りの行を機械的に埋める）。
#
# 各ガードを真にする最小限の ctx 上書き（Context フィールドのみ・時刻やファイルは読まない）。
# mode_entry_allowed は mode_entry.yaml の表を引く必要があるため個別に扱う。
# ============================================================
_STATIC_GUARD_OVERRIDES = {
    "jog_allowed": {},
    "fault_stops_mode": {"fault_type": ""},
    "fault_cleared": {"fault_active": False},
    "fault_cleared_and_ui_released": {"fault_active": False, "ui_estop": False, "hw_estop": False},
    "estop_ui_allowed": {},
    "not_checking_estop": {"check_item": ""},
    "checking_estop_item": {"check_item": "ESTOP"},
    "no_critical_fault": {"fault_severity": ""},
    "hw_released": {"hw_estop": False},
    "hw_released_and_no_critical": {"hw_estop": False, "fault_severity": ""},
    "can_finish": {},
    "goto_allowed": {"flags": {"working": False}, "arg": {"kind": "HOME"}},
    "goto_summon": {"flags": {"working": False}, "arg": {"kind": "SUMMON"}},
    # SM-3.1.2-164／-060: 塞がれている間の行き先の選択と、引き直しの失敗。
    "goto_blocked_nav": {"flags": {"working": False}, "arg": {"kind": "HOME"}},
    "goto_blocked_dest": {"arg": {"kind": "PANEL"}},
    "reroute_failed": {"arg": {"reroute_failed": True}},
    "working": {},
    "candidate_exists": {"candidate_count": 1},
    "target_selected": {"target_selected": True},
    "target_not_selected": {"target_selected": False},
    "target_confident": {"target_selected": True, "target_confident": True},
    "route_arg_valid": {"arg": {"new": True}},
    "teach_preparing": {"teach_preparing": True},
    "teach_not_started": {"teach_not_started": True},
    "route_exists": {"route_ids": ("R1",), "arg": {"id": "R1"}},
    "route_loaded": {"route_loaded": True},
    "route_at_end": {"route_at_end": True},
    "replay_direction_valid": {"route_loaded": True, "arg": {"reverse": True}},
    "replay_direction_correction": {"route_loaded": True, "arg": {"reverse": True},
                                    "route_reverse": False,
                                    "route_robot_end": "start"},
    "venue_unloaded": {"venue_unloaded": True},
    "route_map_lost": {"route_map_lost": True},
    "venue_map_lost": {"venue_map_lost": True},
    "route_exists_map_lost": {"route_map_lost": True, "route_ids": ("R1",),
                              "arg": {"id": "R1"}},
    "venue_unloaded_nav_goto": {"venue_unloaded": True, "arg": {"kind": "PANEL"}},
    "home_pin_exists": {"pin_kinds": ("HOME",)},
    "map_update": {"flags": {"map_update": True}, "map_update_available": True},
    # 1b-11 SG-B14: map_update_off は flags 空（OFF）の素の ctx で真。
    "map_update_off": {},
    # 1b-11 SG-B13: 方式選択の前提の拒否行ガード。
    "enter_replay_no_route": {"route_ids": (), "arg": {"mode": "REPLAY"}},
    "preview_sane": {"calib_preview_sane": True},
    "check_result_ok": {"check_result": "OK"},
    "ng_and_calibrable": {"check_result": "NG", "check_item": "IMU"},
    "ng_and_not_calibrable": {"check_result": "NG", "check_item": "MOTOR"},
    "estop_resume_prev": {"estop_from_ui": True, "fault_active": False,
                          "fault_severity": "", "hw_estop": False, "prev_mode": "MANUAL"},
    # 1b-2（SG-A3・SG-A5・SG-B22）: C-09b-init／C-09c fan-out／C-04・C-05 の新ガード。
    "estop_prev_is_init": {"fault_active": False, "fault_severity": "",
                           "prev_mode": "INIT", "prev_state": "CHECK"},
    "estop_prev_is_summon": {"fault_active": False, "fault_severity": "",
                             "hw_estop": False, "prev_mode": "SUMMON",
                             "prev_state": "NAV"},
    "estop_prev_is_at_panel": {"fault_active": False, "fault_severity": "",
                               "hw_estop": False, "prev_mode": "AT_PANEL",
                               "prev_state": "WORKING"},
    # 8-g P2: 押下前が AT_PANEL/WORKING のときだけ真（-140 の復帰行）。
    "estop_prev_is_at_panel_working": {"fault_active": False, "fault_severity": "",
                                       "hw_estop": False, "prev_mode": "AT_PANEL",
                                       "prev_state": "WORKING"},
    "estop_prev_is_at_home": {"fault_active": False, "fault_severity": "",
                              "hw_estop": False, "prev_mode": "AT_HOME",
                              "prev_state": "IDLE_H"},
    # 2026-12-07（F-66）: 押下前が AT_HOME/WORKING のときだけ真（-140 の復帰行）。
    "estop_prev_is_at_home_working": {"fault_active": False, "fault_severity": "",
                                      "hw_estop": False, "prev_mode": "AT_HOME",
                                      "prev_state": "WORKING"},
    "estop_prev_is_opcheck": {"fault_active": False, "fault_severity": "",
                              "hw_estop": False, "prev_mode": "OPCHECK",
                              "prev_state": "RUNNING_CHECK"},
    "estop_prev_is_calib": {"fault_active": False, "fault_severity": "",
                            "hw_estop": False, "prev_mode": "CALIB",
                            "prev_state": "S2"},
    "estop_prev_is_prep_return": {"fault_active": False, "fault_severity": "",
                                  "hw_estop": False, "prev_mode": "PREP",
                                  "prev_state": "RETURN"},
    "estop_prev_is_prep": {"fault_active": False, "fault_severity": "",
                           "hw_estop": False, "prev_mode": "PREP",
                           "prev_state": "MAPPING"},
    "estop_prev_was_running": {"fault_active": False, "fault_severity": "",
                               "hw_estop": False, "prev_mode": "FOLLOW",
                               "prev_state": "RUN"},
    "estop_prev_is_follow_confirm": {"fault_active": False, "fault_severity": "",
                                     "hw_estop": False, "prev_mode": "FOLLOW",
                                     "prev_state": "CONFIRM"},
    "estop_prev_is_teach_follow_confirm": {"fault_active": False, "fault_severity": "",
                                           "hw_estop": False, "prev_mode": "TEACH_FOLLOW",
                                           "prev_state": "CONFIRM"},
    "estop_prev_is_replay_localize": {"fault_active": False, "fault_severity": "",
                                      "hw_estop": False, "prev_mode": "REPLAY",
                                      "prev_state": "LOCALIZE"},
    # SM-3.1.1-14（2026-10-14）: C-11 fan-out の新ガード。土台は
    # hw_released_and_no_critical と同じ 2 項（回復フォルト継続中も受理する）。
    "carry_resume_prev": {"hw_estop": False, "fault_severity": "",
                          "prev_mode": "FOLLOW", "prev_state": "SELECT"},
    "carry_prev_is_summon": {"hw_estop": False, "fault_severity": "",
                             "prev_mode": "SUMMON", "prev_state": "NAV"},
    "carry_prev_is_at_panel": {"hw_estop": False, "fault_severity": "",
                               "prev_mode": "AT_PANEL", "prev_state": "WORKING"},
    "carry_prev_is_at_panel_working": {"hw_estop": False, "fault_severity": "",
                                       "prev_mode": "AT_PANEL", "prev_state": "WORKING"},
    "carry_prev_is_at_home": {"hw_estop": False, "fault_severity": "",
                              "prev_mode": "AT_HOME", "prev_state": "IDLE_H"},
    # 2026-12-07（F-66）: 押下前が AT_HOME/WORKING のときだけ真（-140 の復帰行）。
    "carry_prev_is_at_home_working": {"hw_estop": False, "fault_severity": "",
                                      "prev_mode": "AT_HOME", "prev_state": "WORKING"},
    "carry_prev_is_opcheck": {"hw_estop": False, "fault_severity": "",
                              "prev_mode": "OPCHECK", "prev_state": "RUNNING_CHECK"},
    "carry_prev_is_calib": {"hw_estop": False, "fault_severity": "",
                            "prev_mode": "CALIB", "prev_state": "S2"},
    "carry_prev_is_prep_return": {"hw_estop": False, "fault_severity": "",
                                  "prev_mode": "PREP", "prev_state": "RETURN"},
    "carry_prev_is_prep": {"hw_estop": False, "fault_severity": "",
                           "prev_mode": "PREP", "prev_state": "MAPPING"},
    "carry_prev_was_running": {"hw_estop": False, "fault_severity": "",
                               "prev_mode": "FOLLOW", "prev_state": "RUN"},
    "carry_prev_is_follow_confirm": {"hw_estop": False, "fault_severity": "",
                                     "prev_mode": "FOLLOW",
                                     "prev_state": "CONFIRM"},
    "carry_prev_is_teach_follow_confirm": {"hw_estop": False, "fault_severity": "",
                                           "prev_mode": "TEACH_FOLLOW",
                                           "prev_state": "CONFIRM"},
    "carry_prev_is_replay_localize": {"hw_estop": False, "fault_severity": "",
                                      "prev_mode": "REPLAY",
                                      "prev_state": "LOCALIZE"},
    "resume_run_available": {"fault_active": False},
    "resume_state_available": {"fault_active": False},
    # SM-3.1.1-19（2026-11-10）: 運用入口を塞ぐ回復フォルトが残っている。
    "recoverable_fault_active": {"recoverable_fault_types": ("ESP32_DISCONNECTED",)},
    # 8-g P5a: 自律測定の入口（goto_auto_measure）と生存の拒否 2 行・入り直しの拒否 1 行。
    "goto_auto_measure": {"arg": {"kind": "AUTO_MEASURE"}},
    "measure_version_mismatch": {"arg": {"kind": "AUTO_MEASURE"},
                               "measure_link_ok": False,
                               "measure_link_reason": "version_mismatch"},
    "measure_link_lost": {"arg": {"kind": "AUTO_MEASURE"},
                          "measure_link_ok": False,
                          "measure_link_reason": "timeout"},
    "measure_reentry_required": {"measure_reentry_required": True},
    # 8-g P5b: 目的地の拒否 3 行と発進の戻り先 3 行（ctx の新フィールド）。
    "measure_map_mismatch": {"measure_map_instance_id": "m1",
                             "arg": {"map_instance_id": "m2"}},
    # 8-g P8（§6.9）: 目的地と旋回は内側の円だけで判定する。
    "measure_corner_blocked": {"measure_corner_inner_clear": False},
    # 8-g P8: 並進は向きで判定する（外側に物・内側は空でも進む向き側の物）。
    "measure_translate_corner_blocked": {
        "arg": {"side": "FORWARD"}, "measure_corner_clear": False,
        "measure_corner_inner_clear": True,
        "measure_ring_bearings": (0.0,)},
    # 8-g P3: 並進の進む先（距離が free_*_m を超える）。FORWARD で縛る。
    "measure_path_blocked": {"arg": {"side": "FORWARD", "distance_m": 0.5},
                           "measure_free_forward_m": 0.3},
    "measure_start_corner_blocked": {"measure_prev_state": "NAV",
                                     "measure_corner_inner_clear": False},
    "measure_prev_is_nav_or_blocked": {"measure_prev_state": "NAV"},
    "measure_prev_is_align": {"measure_prev_state": "ALIGN"},
    # 1b-1 SG-A12: presence_stops_mode は attributes 束縛の動的ガード
    # （build_guards が state_core.is_driving で束縛）。静的な ctx 上書きでは
    # 真にできないため、ここには載せない（下の表明で mode_entry_allowed と
    # 同じく除外し、_scenario_for で走行中の三つ組を組み立てる）。
}
assert set(_STATIC_GUARD_OVERRIDES) | {"mode_entry_allowed", "presence_stops_mode",
                                          "depth_loss_stops_mode"} == set(
    __import__("th_state.guards", fromlist=["GUARDS"]).GUARDS)


def _base_ctx_kwargs():
    return dict(
        prev_mode="FOLLOW", prev_state="RUN", prev_sub="MAPPING",
        flags={}, zone="OUT", candidate_count=0,
        target_selected=False, target_confident=False,
        fault_active=False, fault_severity="", fault_type="",
        hw_estop=False, ui_estop=False,
        route_ids=(), pin_kinds=(), camera_present=False,
        check_item="", check_result="", calib_item="", calib_preview_sane=False,
        map_update_available=False, now_ms=0, arg={},
        # 8-g P5b: 新しい Context フィールドの既定（角の確認は clear・地図は m1）。
        # 拒否行の個別の上書き（guard ごとの表で False / 別の id）が優先される。
        measure_corner_clear=True, measure_corner_inner_clear=True,
        measure_map_instance_id="m1",
        measure_prev_state="",
        # 8-g P3: 並進の進む先は広く開いている前提（path_obstacle の拒否行は
        # ガード上書きで狭い値にする）。
        measure_free_forward_m=9.0, measure_free_backward_m=9.0,
    )


def _concrete_mode(row):
    m = row["mode"]
    if isinstance(m, list):
        return m[0]
    if m == "*":
        return "FOLLOW"
    return m


def _concrete_state(row, mode):
    s = row["state"]
    if isinstance(s, list):
        candidates = s
    elif s == "*":
        candidates = sorted(state_core.MODE_STATES[mode])
    else:
        candidates = [s]
    valid = [c for c in candidates if c in state_core.MODE_STATES[mode]]
    # 宣言順の先頭を取る（sorted では ADJUST が WORKING より前に来て
    # T-ATP-05-working のような行が ADJUST の行に隠れる）。
    return valid[0] if valid else sorted(state_core.MODE_STATES[mode])[0]


def _concrete_event(row):
    e = row["event"]
    return e[0] if isinstance(e, list) else e


def _scenario_for(row):
    """row を発火させる (mode, state, event, ctx) を組み立てる（best-effort）。"""
    mode = _concrete_mode(row)
    state = _concrete_state(row, mode)
    event = _concrete_event(row)

    kwargs = _base_ctx_kwargs()
    guard = row.get("guard")
    if guard == "mode_entry_allowed":
        targets = _MODE_ENTRY.get(mode, [])
        kwargs["arg"] = {"mode": targets[0]} if targets else {}
    elif guard in ("presence_stops_mode", "depth_loss_stops_mode"):
        # 1b-1 SG-A12: C-16 は走行中の三つ組でないと発火しない。具体モードの
        # run_state（PREP だけ RETURN）に入れて走行中にする。
        run = (_ATTRIBUTES.get(mode) or {}).get("run_state")
        if run is not None and mode != "PREP":
            state = run
        elif mode == "PREP":
            state = "RETURN"
    elif guard is not None:
        override = _STATIC_GUARD_OVERRIDES.get(guard, {})
        for key, val in override.items():
            if isinstance(val, dict) and isinstance(kwargs.get(key), dict):
                merged = dict(kwargs[key])
                merged.update(val)
                kwargs[key] = merged
            else:
                kwargs[key] = val
    # WP-TRANSIT-04: T-TEACH-01F/-03 は対象なし拒否行（-01FX/-03X）の後ろにあるため、
    # 対象ありでないと拒否行に吸われる。
    if row["id"] in ("T-TEACH-01F", "T-TEACH-03"):
        kwargs["target_selected"] = True
    if event == "meas.translate":
        # 並進の受理行は進む先が開いている前提で発火させる（距離を超える
        # 値の拒否行はガード上書きで arg / free_*_m が勝つ）。
        kwargs.setdefault("arg", {})
        if "distance_m" not in kwargs["arg"]:
            kwargs["arg"] = {**kwargs["arg"], "side": "FORWARD",
                           "distance_m": 0.1}
    if event == "meas.goal":
        # 受理行（ガード無し）は地図が一致し角が空いている前提で発火させる
        # （拒否行の上書きで arg / measure_corner_clear が違えばそちらが勝つ）。
        kwargs.setdefault("arg", {})
        if "map_instance_id" not in kwargs["arg"]:
            kwargs["arg"] = {**kwargs["arg"], "map_instance_id": "m1"}
        kwargs.setdefault("measure_corner_clear", True)
        kwargs.setdefault("measure_corner_inner_clear", True)
    return mode, state, event, state_core.Context(**kwargs)


def _row_test_id(row):
    return row["id"]


# 静的（収集時）に @pytest.mark.rule(<id>) を付与する。テスト本体の実行中に
# add_marker するのではなく collection time に付与しないと、同じセッション内の
# 他のテスト（test_every_rule_has_a_test）がまだ実行されていない項目のマークを
# 見られない（pytest はファイル内で定義順に実行するため）。
_ROW_PARAMS = [pytest.param(row, id=row["id"], marks=pytest.mark.rule(row["id"]))
               for row in _TRANSITIONS]


@pytest.mark.parametrize("row", _ROW_PARAMS)
def test_row_transition_fires(row, state_core_bundle):
    """§11-3 のマーカー収集対象。ガードを満たす ctx を組み立てて、この行が実際に
    accepted な遷移（または reject: true 行なら明示的な拒否）を返すことを確認する。

    注意: T-ATP-03 のように、より優先度の高い共通行（C-01）と全く同じ結果になる
    ため事実上その共通行に隠れる行が1つだけ存在する（AT_PANEL の設計書 §4.2 の
    記載どおり）。rule_id の厳密一致までは要求せず、accepted / reject の可否と
    reject_reason_key を検査する。"""
    core, _, _, _ = state_core_bundle
    mode, state, event, ctx = _scenario_for(row)
    decision = core.step(mode, state, event, ctx)

    if row.get("reject"):
        assert decision.accepted is False, (
            f"{row['id']}: reject:true の行なのに accepted=True "
            f"(mode={mode}, state={state}, event={event})")
        assert decision.reject_reason_key == row["reject_reason_key"]
        return

    assert decision.accepted is True, (
        f"{row['id']}: 期待した遷移が採用されなかった "
        f"(mode={mode}, state={state}, event={event}, "
        f"reject_reason_key={decision.reject_reason_key!r})")
    assert "$" not in decision.to_mode
    assert "$" not in decision.to_state


# ============================================================
# D130: 向き（始点へ／終点へ）の切り替え（SM-3.1.2-162・-163）
# ============================================================
def _direction_ctx(**kw):
    base = _base_ctx_kwargs()
    base.update({"route_loaded": True, "arg": {"reverse": True}})
    base.update(kw)
    return state_core.Context(**base)


@pytest.mark.parametrize("state,kw,rule,to_state", [
    # 端にいると判定していて、そちらへ向かう向き＝判定の取り違え → 探し直す
    ("READY", {"route_robot_end": "start"}, "T-REPLAY-16", "LOCALIZE"),
    ("READY", {"route_robot_end": "end", "route_reverse": True,
               "arg": {"reverse": False}}, "T-REPLAY-16", "LOCALIZE"),
    # それ以外は位置を探し直さない
    ("READY", {"route_robot_end": "end"}, "T-REPLAY-15", "READY"),
    ("READY", {"route_robot_end": ""}, "T-REPLAY-15", "READY"),
    ("READY", {"route_robot_end": "start", "route_reverse": True}, "T-REPLAY-15", "READY"),
    ("PAUSE", {"route_robot_end": "start"}, "T-REPLAY-15", "PAUSE"),
])
def test_replay_direction_rows(state_core_bundle, state, kw, rule, to_state):
    core = state_core_bundle[0]
    d = core.step("REPLAY", state, "ui.replay_direction", _direction_ctx(**kw))
    assert d.accepted and d.rule_id == rule and d.to_state == to_state
    effect = {"T-REPLAY-15": "set_replay_direction",
              "T-REPLAY-16": "relocalize_direction"}[rule]
    assert [(e.name, e.args) for e in d.effects] == [
        (effect, {"reverse": _direction_ctx(**kw).arg["reverse"]})]


@pytest.mark.parametrize("state,kw", [
    ("RUN", {}), ("LOCALIZE", {}), ("ROUTE_SEL", {}),
    ("READY", {"route_loaded": False}),
    ("READY", {"arg": {}}),
    ("PAUSE", {"arg": {"reverse": "false"}}),
])
def test_replay_direction_rejected(state_core_bundle, state, kw):
    core = state_core_bundle[0]
    d = core.step("REPLAY", state, "ui.replay_direction", _direction_ctx(**kw))
    assert not d.accepted and d.to_state == state and not d.effects


@pytest.mark.parametrize("state", ["ROUTE_SEL", "READY", "PAUSE"])
def test_route_select_does_not_pass_direction(state_core_bundle, state):
    """古い画面が reverse を付けてきても load_route には渡さない（D130）。"""
    core = state_core_bundle[0]
    d = core.step("REPLAY", state, "ui.route_select", _direction_ctx(
        route_ids=("R1",), arg={"id": "R1", "reverse": True}))
    assert d.accepted
    assert [(e.name, e.args) for e in d.effects] == [("load_route", {"route_id": "R1"})]
