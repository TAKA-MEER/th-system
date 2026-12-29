"""guards.py — 状態遷移のガード述語

DetailedDesign-state.md §4.1.1 が正。ガードは (mode, state, ctx) の 3 引数を取る
純粋関数で、Context のフィールドと mode / state だけを読む（S-4）。
時刻・ファイル・環境変数は読まない。

rclpy には依存しない（WP-STATE-01 の対象。state_core.py と同じ制約）。
state_core.py からの import はモード名・状態名の集合（文字列の転記）だけで、
循環参照は無い（state_core は guards を import しない）。
"""
import math
from typing import Callable, Dict

from th_state.state_core import (ESTOP_RESUME_RUN, GOTO_KIND_MAP, prev_resumes_to_pause,
                                   RESUME_RUN_UNAVAILABLE_MODES,
                                   RESUME_STATE_UNAVAILABLE_MODES,
                                   TEACH_MODES,
                                   is_autonomous_driving,
                                   is_driving)

# モードによって PAUSE を持たない集合（§4.1.1 末尾。state_core.py の同名集合と同じ定義）。
# PREP は 2026-10-06 に除外（RETURN だけ PAUSE を持つ。state_core.py のコメント参照）。
_NO_PAUSE_MODES = {"INIT", "IDLE", "ESTOP", "CARRY", "OPCHECK", "CALIB"}

# C-01 (jog_allowed) の除外表（Spec-modes.md §3.1.1 ジョグ介入の除外）。
_JOG_EXCLUDED_MODES = {"INIT", "IDLE", "ESTOP", "CARRY", "OPCHECK", "CALIB",
                        "MANUAL", "TEACH_MANUAL"}

# C-03 (fault_stops_mode) が PERSON_TRACKER_LOST を PAUSE に落とすモード集合。
_TRACKER_FAULT_STOPS_MODES = {"FOLLOW", "TEACH_FOLLOW", "SUMMON"}

# ng_and_calibrable / ng_and_not_calibrable の項目分類（F-16）。
_CALIBRABLE_ITEMS = {"IMU", "LIDAR"}
_NOT_CALIBRABLE_ITEMS = {"ESTOP", "MOTOR"}


def _jog_allowed(mode, state, ctx) -> bool:
    if mode in _JOG_EXCLUDED_MODES:
        return False
    if mode == "SUMMON" and state == "WAIT_CLEAR":
        return False
    return True


def _fault_stops_mode(mode, state, ctx) -> bool:
    if mode in _NO_PAUSE_MODES:
        return False
    if mode in TEACH_MODES and state in ("SAVED", "SAVING", "SAVING_EXIT"):
        # 2026-12-15（SM-3.1.2-154）: 保存中（書き出し中）も SAVED と同じ。機体は止まっていて
        # 終点は確定済み。PAUSE に落とすと書き出しの結果（SAVED／IDLE）を受けられなくなる。
        # 1b-7 SG-B11: 保存済みは終端なので回復フォルトでも PAUSE に落とさない。
        # 落とすと「はい」で REC に入るが recorder は保存時に閉じたままで、
        # 記録していないのに記録中になる（項目 2「記録中と記録の一致」）。
        # フォルト自体は独立したフォルト表示で操作者に伝わる（PREP と同じ）。
        return False
    if mode == "PREP" and state != "RETURN":
        # SG-A7: 地図作成中（MAPPING/REGISTER/EDIT/SAVED。PAUSE 中を含む）は
        # C-03 の対象外。状態も W-1 も動かさない（Spec-modes.md §6。
        # フォルトは独立したフォルト表示で操作者に伝わる）。
        return False
    if ctx.fault_type == "PERSON_TRACKER_LOST":
        if mode not in _TRACKER_FAULT_STOPS_MODES:
            return False
    return True


def _fault_cleared(mode, state, ctx) -> bool:
    return not ctx.fault_active


def _fault_cleared_and_ui_released(mode, state, ctx) -> bool:
    return not ctx.fault_active and not ctx.ui_estop and not ctx.hw_estop


def _estop_ui_allowed(mode, state, ctx) -> bool:
    return mode != "CARRY"


def _not_checking_estop(mode, state, ctx) -> bool:
    return not (mode == "OPCHECK" and ctx.check_item == "ESTOP")


def _checking_estop_item(mode, state, ctx) -> bool:
    return mode == "OPCHECK" and ctx.check_item == "ESTOP"


def _no_critical_fault(mode, state, ctx) -> bool:
    return ctx.fault_severity != "CRITICAL"


def _hw_released(mode, state, ctx) -> bool:
    return not ctx.hw_estop


def _hw_released_and_no_critical(mode, state, ctx) -> bool:
    return not ctx.hw_estop and ctx.fault_severity != "CRITICAL"


# ESTOP からの復帰先が「押下前のモード」になれる条件
# （2026-09-01 導入。2026-09-04 WS-9O で estop_from_ui の要求を撤去）。
#
# WS-9O まではここに ctx.estop_from_ui を要求していた。そのため**フォルト起因の
# ESTOP は構造的に元のモードへ戻れず**、出口は C-09f（ui.resume_ack）→ IDLE だけ
# だった。実機では 26ms で自然に消えるような一瞬の重大フォルトでも ESTOP に落ちる
# （フォルトは edge で publish されるので active=true は必ず届き、C-06a はガード
# 無し）ため、再生中に落ちると経路選択からやり直しになっていた。
#
# 復帰先は $prev_mode の **PAUSE**（停止状態）で、走り出すには操作者がもう一度
# 「再生」を押す必要がある。したがって「フォルトが消えていれば元のモードの停止状態
# まで戻す」ことに安全上の追加リスクは無い。フォルトの種類による除外は設けない
# （ユーザー決定 2026-09-04。Spec-safety.md §3.5.1・§3.5.2）。
#
# 残る要求（いずれも従来どおり）:
#   - フォルトが実際に消えていること（fault_active / severity）
#   - 物理非常停止が解放されていること（hw_estop）
#   - 押下前が動作系モードであること（prev_mode）
_ESTOP_PREV_NONRESUMABLE = {"", "INIT", "IDLE", "ESTOP", "CARRY"}


def _estop_resume_prev(mode, state, ctx) -> bool:
    return (not ctx.fault_active
            and ctx.fault_severity != "CRITICAL"
            and not ctx.hw_estop
            and ctx.prev_mode not in _ESTOP_PREV_NONRESUMABLE)


def _estop_base_ok(ctx) -> bool:
    """C-09c fan-out 共通の土台（_estop_resume_prev と同じ3項。押下前モードの判定は
    各ガードが行う）。フォルト継続中・重大フォルト中・物理ボタン押下中は戻さない
    （Spec-modes.md SM-3.1.1-11・Spec-safety.md §3.5.2「依然として要求すること」）。"""
    return (not ctx.fault_active
            and ctx.fault_severity != "CRITICAL"
            and not ctx.hw_estop)


# 1b-2（SG-A3・SG-A5）— C-09c fan-out／C-09b-init の押下前モード・状態の振り分け。
# いずれも上記の土台に加えて prev_mode（/ prev_state）だけを見る。
# C-09b-init（estop_prev_is_init）だけ物理ボタン押下中も許す:
# INIT/CHECK に戻れば T-INIT-03 が「解除してください」と案内して留めるため、
# 押されたまま IDLE に入れる（SG-A5）より安全側。
def _estop_prev_is_init(mode, state, ctx) -> bool:
    return (not ctx.fault_active
            and ctx.fault_severity != "CRITICAL"
            and ctx.prev_mode == "INIT")


def _estop_prev_is_summon(mode, state, ctx) -> bool:
    return _estop_base_ok(ctx) and ctx.prev_mode == "SUMMON"


def _estop_prev_is_at_panel(mode, state, ctx) -> bool:
    return _estop_base_ok(ctx) and ctx.prev_mode == "AT_PANEL"


def _estop_prev_is_at_panel_working(mode, state, ctx) -> bool:
    """8-g P2（SM-3.1.2-140）: 押下前が AT_PANEL/WORKING（停止命令の間）なら
    WORKING へ戻す（C-09c-at-panel-working が C-09c-at-panel より前に拾う）。"""
    return (_estop_base_ok(ctx) and ctx.prev_mode == "AT_PANEL"
            and ctx.prev_state in ("WORKING", "ADJUST"))


def _estop_prev_is_at_home(mode, state, ctx) -> bool:
    return _estop_base_ok(ctx) and ctx.prev_mode == "AT_HOME"


def _estop_prev_is_at_home_working(mode, state, ctx) -> bool:
    """2026-12-07（F-66。SM-3.1.2-140）: 押下前が AT_HOME/WORKING（停止命令の間）なら
    WORKING へ戻す（C-09c-at-home-working が C-09c-at-home より前に拾う）。"""
    return (_estop_base_ok(ctx) and ctx.prev_mode == "AT_HOME"
            and ctx.prev_state in ("WORKING", "ADJUST"))


def _estop_prev_is_opcheck(mode, state, ctx) -> bool:
    return _estop_base_ok(ctx) and ctx.prev_mode == "OPCHECK"


def _estop_prev_is_calib(mode, state, ctx) -> bool:
    return _estop_base_ok(ctx) and ctx.prev_mode == "CALIB"


def _estop_prev_is_prep_return(mode, state, ctx) -> bool:
    # PREP/RETURN だった場合は今回は MAPPING（RETURN の PAUSE は別パケット 1b-1 で
    # 作る。作られたら C-09c-prep-return の行き先をそちらに差し替えること）。
    return (_estop_base_ok(ctx) and ctx.prev_mode == "PREP"
            and ctx.prev_state == "RETURN")


def _estop_prev_is_prep(mode, state, ctx) -> bool:
    return (_estop_base_ok(ctx) and ctx.prev_mode == "PREP"
            and ctx.prev_state != "RETURN")


def _estop_prev_was_running(mode, state, ctx) -> bool:
    """押下前が走行中（自律走行・記録中）、または BLOCKED／ALIGN（2026-10-22）なら
    同モードの PAUSE へ（SM-3.1.1-11）。
    走行中かどうかは ESTOP_RESUME_RUN（attributes.yaml の run_state の転記）で引く。
    「走行中」の判定を属性で持つ方式ではなく状態名の一覧で持つ方式にした理由は
    state_core.ESTOP_RESUME_RUN のコメントを参照（ガードは attributes を読めない）。"""
    return (_estop_base_ok(ctx)
            and prev_resumes_to_pause(ctx.prev_mode, ctx.prev_state))


def _estop_prev_is_follow_confirm(mode, state, ctx) -> bool:
    return (_estop_base_ok(ctx) and ctx.prev_mode == "FOLLOW"
            and ctx.prev_state == "CONFIRM")


def _estop_prev_is_teach_follow_confirm(mode, state, ctx) -> bool:
    return (_estop_base_ok(ctx) and ctx.prev_mode == "TEACH_FOLLOW"
            and ctx.prev_state == "CONFIRM")


def _estop_prev_is_replay_localize(mode, state, ctx) -> bool:
    return (_estop_base_ok(ctx) and ctx.prev_mode == "REPLAY"
            and ctx.prev_state == "LOCALIZE")


# SM-3.1.1-14（2026-10-14。T-2 ③）— C-11 fan-out 共通の土台。
# C-11 と同じ「物理ボタンが解除済みで、重大フォルトが無い」の 2 項。
# _estop_base_ok と違い fault_active を見ないため、回復フォルト継続中も受理する
# （受理条件を変えない。C-11 の hw_released_and_no_critical と同じ意味）。
def _carry_base_ok(ctx) -> bool:
    return not ctx.hw_estop and ctx.fault_severity != "CRITICAL"


# C-11 fan-out の押下前モード・状態の振り分け（C-09c fan-out と同型。
# 土台だけ _estop_base_ok から _carry_base_ok に差し替えたもの）。
# 押下前が IDLE なら IDLE に戻す（C-09c-generic と違い復帰不能としない。
# SM-3.1.1-14）。INIT は T-INIT-03 が CARRY 入場自体を止めるため通常来ない。
_CARRY_PREV_NONRESUMABLE = {"", "ESTOP", "CARRY"}


def _carry_resume_prev(mode, state, ctx) -> bool:
    return _carry_base_ok(ctx) and ctx.prev_mode not in _CARRY_PREV_NONRESUMABLE


def _carry_prev_is_summon(mode, state, ctx) -> bool:
    return _carry_base_ok(ctx) and ctx.prev_mode == "SUMMON"


def _carry_prev_is_at_panel(mode, state, ctx) -> bool:
    return _carry_base_ok(ctx) and ctx.prev_mode == "AT_PANEL"


def _carry_prev_is_at_panel_working(mode, state, ctx) -> bool:
    """8-g P2（SM-3.1.2-140）: 押下前が AT_PANEL/WORKING（停止命令の間）なら
    WORKING へ戻す（C-11-at-panel-working が C-11-at-panel より前に拾う）。"""
    return (_carry_base_ok(ctx) and ctx.prev_mode == "AT_PANEL"
            and ctx.prev_state in ("WORKING", "ADJUST"))


def _carry_prev_is_at_home(mode, state, ctx) -> bool:
    return _carry_base_ok(ctx) and ctx.prev_mode == "AT_HOME"


def _carry_prev_is_at_home_working(mode, state, ctx) -> bool:
    """2026-12-07（F-66。SM-3.1.2-140）: 押下前が AT_HOME/WORKING（停止命令の間）なら
    WORKING へ戻す（C-11-at-home-working が C-11-at-home より前に拾う）。"""
    return (_carry_base_ok(ctx) and ctx.prev_mode == "AT_HOME"
            and ctx.prev_state in ("WORKING", "ADJUST"))


def _carry_prev_is_opcheck(mode, state, ctx) -> bool:
    return _carry_base_ok(ctx) and ctx.prev_mode == "OPCHECK"


def _carry_prev_is_calib(mode, state, ctx) -> bool:
    return _carry_base_ok(ctx) and ctx.prev_mode == "CALIB"


def _carry_prev_is_prep_return(mode, state, ctx) -> bool:
    return (_carry_base_ok(ctx) and ctx.prev_mode == "PREP"
            and ctx.prev_state == "RETURN")


def _carry_prev_is_prep(mode, state, ctx) -> bool:
    return (_carry_base_ok(ctx) and ctx.prev_mode == "PREP"
            and ctx.prev_state != "RETURN")


def _carry_prev_was_running(mode, state, ctx) -> bool:
    return (_carry_base_ok(ctx)
            and prev_resumes_to_pause(ctx.prev_mode, ctx.prev_state))


def _carry_prev_is_follow_confirm(mode, state, ctx) -> bool:
    return (_carry_base_ok(ctx) and ctx.prev_mode == "FOLLOW"
            and ctx.prev_state == "CONFIRM")


def _carry_prev_is_teach_follow_confirm(mode, state, ctx) -> bool:
    return (_carry_base_ok(ctx) and ctx.prev_mode == "TEACH_FOLLOW"
            and ctx.prev_state == "CONFIRM")


def _carry_prev_is_replay_localize(mode, state, ctx) -> bool:
    return (_carry_base_ok(ctx) and ctx.prev_mode == "REPLAY"
            and ctx.prev_state == "LOCALIZE")


# 1b-1（SG-A12）— sys.presence_lost（在席喪失）用。走行中だけ PAUSE に落とす。
# 走行中の判定は state_core.is_driving（attributes.yaml の run_state 駆動）に
# 集約し、ここでは attributes を束縛した版を build_guards() が差す
# （mode_entry_allowed と同じ作法。ガードはファイルを読めないため）。
def _presence_stops_mode(mode, state, ctx) -> bool:
    raise NotImplementedError(
        "presence_stops_mode は build_guards(mode_entry, attributes) で束縛してから使う"
        "（guards.build_guards() を参照）")


# DC-6: sys.depth_camera_lost（デプスカメラの映像の途絶）用。自律走行中と
# BLOCKED だけ PAUSE に落とす。判定は state_core.is_autonomous_driving に集約し、
# build_guards() が attributes を束縛する（presence_stops_mode と同じ作法）。
def _depth_loss_stops_mode(mode, state, ctx) -> bool:
    raise NotImplementedError(
        "depth_loss_stops_mode は build_guards(mode_entry, attributes) で束縛してから使う"
        "（guards.build_guards() を参照）")


# 1b-2（SG-B22）— C-04/C-05 が state=None を作らないためのガード。
# fault_cleared を含む（従来のガードの条件を保ったまま、None になる組合せだけ弾く）。
def _resume_run_available(mode, state, ctx) -> bool:
    """C-04（ui.resume_yes）用。run_state が null のモードでは遷移しない
    （RESUME_RUN_UNAVAILABLE_MODES。None を publish して state_manager を落とす
    SG-B22 の穴）。UI は ack_only のモードで resume_yes 自体を出さないので、
    通常運用ではこのガードに当たらない（防御専用）。"""
    return not ctx.fault_active and mode not in RESUME_RUN_UNAVAILABLE_MODES


def _resume_state_available(mode, state, ctx) -> bool:
    """C-05（ui.resume_no／ui.resume_ack）用。resume_state が null の PREP では
    遷移しない（同上。PREP は PAUSE を持たないので通常は到達不能。防御専用）。"""
    return not ctx.fault_active and mode not in RESUME_STATE_UNAVAILABLE_MODES


def _can_finish(mode, state, ctx) -> bool:
    if mode == "ESTOP":
        return False
    if mode == "CARRY":
        return not ctx.hw_estop
    return True


def _mode_entry_allowed(mode, state, ctx) -> bool:
    """mode_entry.yaml の表と前提条件を見る。前提条件（DetailedDesign-transit.md §0.4）は
    WP-STATE-01 の対象外（§2 に読む節として挙げられていない）なので、ここでは表のみを見る。
    実際の許可表参照は StateCore 側が mode_entry.yaml を注入する形にする。"""
    raise NotImplementedError(
        "mode_entry_allowed は StateCore が mode_entry.yaml を束縛してから使う"
        "（guards.build_guards() を参照）")


def is_working(mode, state) -> bool:
    """「作業中」の正本（1b-9 SG-A9）。**機体側の状態そのもの**で決める: `AT_PANEL` ×
    `WORKING`（Spec-modes.md SM-3.1.2-062／063。`ui.working` が立て下ろしする）。
    8-g P3（SM-3.1.2-136〜-140）では `ADJUST`（測定機能の旋回・並進の間）も作業中として扱う。
    2026-12-07（F-66）から `AT_HOME` の停止命令（SM-3.1.2-148〜-150）も同じ。
    別のフラグを持たないので、立て忘れ・下ろし忘れ・画面と機体のずれが起きない。
    盤前・待機場所を出れば（ESTOP を挟んだ復帰も含め）自動的に偽になる。
    # WAIVER(demo): W-12 — 「作業中」は暫定の押しボタン。正式 IF（到着通知／昇降完了／
    # 撮影完了／中断通知。O-a6）に置き換えるまで、この判定を仮のまま使う。"""
    return mode in ("AT_PANEL", "AT_HOME") and state in ("WORKING", "ADJUST")


def _working(mode, state, ctx) -> bool:
    return is_working(mode, state)


def published_working(mode, state, prev_mode, prev_state) -> bool:
    """`/system/state.working` の出す値（8-g P2。SM-3.1.2-140・§4.2）。

    `ESTOP`・`CARRY` の間も、押下前が `AT_PANEL`/`WORKING` なら `true` を保つ
    （「回復フォルト・非常停止でも `working` は外れない」）。行き先拒否の
    ガード `is_working` はモードと状態で見る今の形のまま変えない（出す値だけ
    この関数で決める。`/measure/status.working` はこれの写し）。"""
    if is_working(mode, state):
        return True
    return (mode in ("ESTOP", "CARRY") and prev_mode in ("AT_PANEL", "AT_HOME")
            and prev_state in ("WORKING", "ADJUST"))


def _goto_allowed(mode, state, ctx) -> bool:
    if is_working(mode, state):
        return False
    if ctx.arg.get("kind") == "PANEL":
        return "PANEL" in ctx.pin_kinds
    return True


def _venue_unloaded(mode, state, ctx) -> bool:
    """SM-3.1.2-119。会場地図を持たない間は自律移動を始めない・再開しない。
    真になるのは /map_session/status の VENUE が UNLOADED と届いているときだけ
    （未受信・作成中 MAPPING・読み込み済み LOCALIZING は偽）。"""
    return ctx.venue_unloaded


def _route_map_lost(mode, state, ctx) -> bool:
    """SM-3.1.2-166。読み込んだ経路の地図を失っている。"""
    return ctx.route_map_lost


def _route_exists_map_lost(mode, state, ctx) -> bool:
    """位置を探している間の選び直し（SM-3.1.2-103）。"""
    return _route_map_lost(mode, state, ctx) and _route_exists(mode, state, ctx)


def _venue_map_lost(mode, state, ctx) -> bool:
    """SM-3.1.2-167。作っていた会場地図を失っている。"""
    return ctx.venue_map_lost


def _venue_unloaded_nav_goto(mode, state, ctx) -> bool:
    """SM-3.1.2-119。IDLE からの ui.goto のうち、会場地図が要る行き先（盤前移動・待機場所・
    呼び寄せ）だけを、会場地図が無いとき拒否する。他の kind は塞がない。"""
    kind = ctx.arg.get("kind")
    return ctx.venue_unloaded and GOTO_KIND_MAP.get(kind, kind) in (
        "PANEL_NAV", "HOME_NAV", "SUMMON")


def _recoverable_fault_active(mode, state, ctx) -> bool:
    """SM-3.1.1-19: 運用入口で走行を止める回復フォルトが残っている。"""
    return bool(ctx.recoverable_fault_types)


def _goto_summon(mode, state, ctx) -> bool:
    """WS-9AF(2026-09-11): ui.goto{kind:SUMMON} だけを狙って先に評価させ、
    begin_two_point{kind:SUMMON} を挟むための専用ガード（C-09/C-09b と同じ
    「同一イベント・ガード違いを記載順で振り分ける」流儀。kind==PANEL/HOME は
    このガードで false になり、後段の汎用 goto_allowed 行にフォールバックする）。"""
    return ctx.arg.get("kind") == "SUMMON" and _goto_allowed(mode, state, ctx)


_BLOCKED_DEST_KINDS = ("PANEL", "HOME", "SUMMON")


def _goto_blocked_nav(mode, state, ctx) -> bool:
    """SM-3.1.2-164: 塞がれて待っている間の行き先は盤・待機場所・呼び寄せだけ
    （呼び寄せは goto_summon の行が先に拾う）。条件は AT_HOME と同じ goto_allowed。"""
    return ctx.arg.get("kind") in ("PANEL", "HOME") and _goto_allowed(mode, state, ctx)


def _goto_blocked_dest(mode, state, ctx) -> bool:
    """SM-3.1.2-164 の行き先の種類。上の受理行に当たらなければ AT_HOME と同じく
    not_allowed にする（移動中の拒否理由 goto_while_nav にしない）。"""
    return ctx.arg.get("kind") in _BLOCKED_DEST_KINDS


def _reroute_failed(mode, state, ctx) -> bool:
    """SM-3.1.2-060: 引き直した経路で走り出せなかった（venue_navigator が添える）。"""
    return ctx.arg.get("reroute_failed") is True


def _goto_auto_measure(mode, state, ctx) -> bool:
    """8-g P5a（SM-3.1.2-120）: ui.goto{kind:AUTO_MEASURE} だけを狙う入口行
    （C-15-summon と同じ流儀。kind がそれ以外なら false になり C-15 へ落ちる）。"""
    return ctx.arg.get("kind") == "AUTO_MEASURE" and _goto_allowed(mode, state, ctx)


def _measure_link_lost(mode, state, ctx) -> bool:
    """8-g P5a（SM-3.1.2-120）: 自律測定の入口で測定機能と通信できない
    （版の食い違い以外。理由キー measure_link_lost）。"""
    return (ctx.arg.get("kind") == "AUTO_MEASURE" and not ctx.measure_link_ok
            and ctx.measure_link_reason != "version_mismatch")


def _measure_version_mismatch(mode, state, ctx) -> bool:
    """8-g P5a（SM-3.1.2-120）: 自律測定の入口で版が食い違う
    （理由キー measure_version_mismatch。DetailedDesign-measure.md §6.2）。"""
    return (ctx.arg.get("kind") == "AUTO_MEASURE" and not ctx.measure_link_ok
            and ctx.measure_link_reason == "version_mismatch")


def _measure_reentry_required(mode, state, ctx) -> bool:
    """8-g P5a（SM-3.1.2-130・-142）: 自己位置を見失ったあと自律測定を
    抜けて入り直すまでの meas.start の拒否（理由キー localization_lost）。"""
    return bool(ctx.measure_reentry_required)


def _measure_map_mismatch(mode, state, ctx) -> bool:
    """8-g P5b（SM-3.1.2-121）: meas.goal の map_instance_id が今の地図と違う
    （理由キー map_mismatch。前の地図の座標で走り出さない）。"""
    return ctx.arg.get("map_instance_id") != ctx.measure_map_instance_id


# 8-g P8（DetailedDesign-measure.md §6.9）: 二段の円の向きの判定。
# th_measure/clearance_core.ring_allows_direction と同じ表で縛る
# （test_ring_allows_direction_shared.py。境界は `>` 側が許す）。
def _ring_allows_direction(bearings, dir_rad: float) -> bool:
    d = float(dir_rad)
    for b in bearings or []:
        err = (float(b) - d + math.pi) % (2.0 * math.pi) - math.pi
        if not abs(err) > math.pi / 2.0:
            return False
    return True


def _measure_corner_blocked(mode, state, ctx) -> bool:
    """8-g P5b（SM-3.1.2-121）・8-g P8（§6.9）: 角が描く円の中に障害物がある、
    または確認できていない（理由キー corner_obstacle）。
    8-g P8 から「内側の円だけ」で判定する（目的地と旋回）。向きは経路を引いたあと
    venue_navigator が確かめる。1 秒届かなければ塞がり扱い（ctx の実効値）。"""
    return not ctx.measure_corner_inner_clear


def _measure_translate_corner_blocked(mode, state, ctx) -> bool:
    """8-g P8（SM-3.1.2-127・-136）: 並進の角の確認（理由キー corner_obstacle）。
    外側の円が空いていれば通す。内側だけ空いていて外側に物があるときは、
    進む向き（FORWARD=0・BACKWARD=π）で ring_allows_direction が True のときだけ通す。"""
    if ctx.measure_corner_clear:
        return False
    if not ctx.measure_corner_inner_clear:
        return True
    side = ctx.arg.get("side")
    if side == "FORWARD":
        return not _ring_allows_direction(ctx.measure_ring_bearings, 0.0)
    if side == "BACKWARD":
        return not _ring_allows_direction(ctx.measure_ring_bearings, math.pi)
    return True


def _measure_start_corner_blocked(mode, state, ctx) -> bool:
    """8-g P5b（SM-3.1.2-130）・8-g P8（§6.9）: meas.start で NAV・ALIGN へ戻るときだけ、
    角の確認をし直す（理由キー corner_obstacle）。止める前がそれ以外（WAIT 等）は見ない。
    8-g P8 から内側の円だけ。ALIGN へ戻る発進は旋回なので内側だけが正しい。"""
    return (ctx.measure_prev_state in ("NAV", "BLOCKED", "ALIGN")
            and not ctx.measure_corner_inner_clear)


def _measure_prev_is_nav_or_blocked(mode, state, ctx) -> bool:
    """8-g P5b（SM-3.1.2-130）: 止める前が NAV・BLOCKED なら meas.start は NAV へ。"""
    return ctx.measure_prev_state in ("NAV", "BLOCKED")


def _measure_path_blocked(mode, state, ctx) -> bool:
    """8-g P3（SM-3.1.2-127・-136）: 並進で進む先に障害物がある（理由キー
    path_obstacle）。距離が free_*_m を超えるときだけ真。"""
    try:
        distance = float(ctx.arg.get("distance_m"))
    except (TypeError, ValueError):
        return True
    side = ctx.arg.get("side")
    if side == "FORWARD":
        return not distance <= ctx.measure_free_forward_m
    if side == "BACKWARD":
        return not distance <= ctx.measure_free_backward_m
    return True


def _measure_prev_is_align(mode, state, ctx) -> bool:
    """8-g P5b（SM-3.1.2-130）: 止める前が ALIGN なら meas.start は ALIGN へ。"""
    return ctx.measure_prev_state == "ALIGN"


def _candidate_exists(mode, state, ctx) -> bool:
    return ctx.candidate_count > 0


def _target_selected(mode, state, ctx) -> bool:
    return ctx.target_selected


def _target_not_selected(mode, state, ctx) -> bool:
    return not ctx.target_selected


def _target_confident(mode, state, ctx) -> bool:
    return ctx.target_selected and ctx.target_confident


def _teach_preparing(mode, state, ctx) -> bool:
    return ctx.teach_preparing


def _teach_not_started(mode, state, ctx) -> bool:
    return ctx.teach_not_started


def _route_arg_valid(mode, state, ctx) -> bool:
    if ctx.arg.get("new") is True:
        return True
    return ctx.arg.get("id") in ctx.route_ids


def _route_exists(mode, state, ctx) -> bool:
    return ctx.arg.get("id") in ctx.route_ids


# 1b-11（SG-B13）— 方式選択の前提（DetailedDesign-transit.md §0.4）。
# C-13（ui.enter_mode）の前に置く明示の拒否行が使う。真＝前提を満たさない。
def _enter_replay_no_route(mode, state, ctx) -> bool:
    """教示再生を選んだのに教示済み経路が 1 本も無い（no_route_recorded）。"""
    return ctx.arg.get("mode") == "REPLAY" and len(ctx.route_ids) == 0


def _route_at_end(mode, state, ctx) -> bool:
    """まだ走り始めていない再生で、機体が走る向きの先の端にいる（#52）。"""
    return bool(ctx.route_at_end)


def _replay_direction_valid(mode, state, ctx) -> bool:
    """D130: 経路を積んでいて、向きの指定が真偽値。"""
    return bool(ctx.route_loaded) and isinstance(ctx.arg.get("reverse"), bool)


def _replay_direction_correction(mode, state, ctx) -> bool:
    """SM-3.1.2-163: 機体がいる側の端へ向かう、いまと違う向きを選んだ。

    始点へ（reverse=True）は始点側、終点へは終点側にいると判定したとき。
    route_robot_end は走り始める前・端の近くない経路でだけ入る。
    """
    if not _replay_direction_valid(mode, state, ctx):
        return False
    reverse = ctx.arg["reverse"]
    toward = "start" if reverse else "end"
    return reverse != ctx.route_reverse and ctx.route_robot_end == toward


def _route_loaded(mode, state, ctx) -> bool:
    """replay_runner が実際に追従できる経路を積んでいるか。

    PAUSE / SAVED からの ui.run は resume_path を出すだけで経路を読み直さない。
    経路未読込のまま RUN に入ると「再生は受理されたのに機体が動かない」に
    なるため（2026-09-02 実機）、ここで止めて理由を UI に返す。
    """
    return ctx.route_loaded


def _home_pin_exists(mode, state, ctx) -> bool:
    return "HOME" in ctx.pin_kinds


def _map_update(mode, state, ctx) -> bool:
    return bool(ctx.flags.get("map_update")) and ctx.map_update_available


def _map_update_off(mode, state, ctx) -> bool:
    """1b-11 SG-B14: 地図更新 OFF（または利用不可）のときの「保存」。
    T-REPLAY-08 ほかの前に置く明示の拒否行が使い、map_update_off を返す。
    ガード不成立は行の reject_reason_key を出さない（state_core の規則6の
    not_allowed になる）ため、理由を出すにはこの形が要る
    （T-ATP-05-working と同じ流儀）。"""
    return not (bool(ctx.flags.get("map_update")) and ctx.map_update_available)


def _preview_sane(mode, state, ctx) -> bool:
    return ctx.calib_preview_sane


def _check_result_ok(mode, state, ctx) -> bool:
    return ctx.check_result == "OK"


def _ng_and_calibrable(mode, state, ctx) -> bool:
    return ctx.check_result == "NG" and ctx.check_item in _CALIBRABLE_ITEMS


def _ng_and_not_calibrable(mode, state, ctx) -> bool:
    return ctx.check_result == "NG" and ctx.check_item in _NOT_CALIBRABLE_ITEMS


# 44 件 + presence_stops_mode（1b-1 SG-A12）。§4.1.1 のとおり
# （1b-2 SG-A3/SG-A5/SG-B22 で 14 件、1b-1 SG-A12 で 1 件、
# 1b-11 SG-B13 で 2 件、SM-3.1.1-14 の C-11 fan-out で 12 件、SM-3.1.2-164 で 3 件追加）。
GUARDS: Dict[str, Callable] = {
    "jog_allowed": _jog_allowed,
    "fault_stops_mode": _fault_stops_mode,
    "fault_cleared": _fault_cleared,
    "fault_cleared_and_ui_released": _fault_cleared_and_ui_released,
    "estop_ui_allowed": _estop_ui_allowed,
    "not_checking_estop": _not_checking_estop,
    "checking_estop_item": _checking_estop_item,
    "no_critical_fault": _no_critical_fault,
    "hw_released": _hw_released,
    "hw_released_and_no_critical": _hw_released_and_no_critical,
    "can_finish": _can_finish,
    "mode_entry_allowed": _mode_entry_allowed,
    "goto_allowed": _goto_allowed,
    "working": _working,
    "goto_summon": _goto_summon,
    "goto_auto_measure": _goto_auto_measure,
    "goto_blocked_nav": _goto_blocked_nav,
    "goto_blocked_dest": _goto_blocked_dest,
    "reroute_failed": _reroute_failed,
    "measure_link_lost": _measure_link_lost,
    "measure_version_mismatch": _measure_version_mismatch,
    "measure_reentry_required": _measure_reentry_required,
    "measure_map_mismatch": _measure_map_mismatch,
    "measure_corner_blocked": _measure_corner_blocked,
    "measure_translate_corner_blocked": _measure_translate_corner_blocked,
    "measure_path_blocked": _measure_path_blocked,
    "measure_start_corner_blocked": _measure_start_corner_blocked,
    "measure_prev_is_nav_or_blocked": _measure_prev_is_nav_or_blocked,
    "measure_prev_is_align": _measure_prev_is_align,
    "venue_unloaded": _venue_unloaded,
    "route_map_lost": _route_map_lost,
    "venue_map_lost": _venue_map_lost,
    "route_exists_map_lost": _route_exists_map_lost,
    "venue_unloaded_nav_goto": _venue_unloaded_nav_goto,
    "recoverable_fault_active": _recoverable_fault_active,
    "candidate_exists": _candidate_exists,
    "target_selected": _target_selected,
    "target_not_selected": _target_not_selected,
    "target_confident": _target_confident,
    "route_arg_valid": _route_arg_valid,
    "teach_preparing": _teach_preparing,
    "teach_not_started": _teach_not_started,
    "route_exists": _route_exists,
    "enter_replay_no_route": _enter_replay_no_route,
    "route_loaded": _route_loaded,
    "route_at_end": _route_at_end,
    "replay_direction_valid": _replay_direction_valid,
    "replay_direction_correction": _replay_direction_correction,
    "home_pin_exists": _home_pin_exists,
    "map_update": _map_update,
    "map_update_off": _map_update_off,
    "preview_sane": _preview_sane,
    "check_result_ok": _check_result_ok,
    "ng_and_calibrable": _ng_and_calibrable,
    "ng_and_not_calibrable": _ng_and_not_calibrable,
    "estop_resume_prev": _estop_resume_prev,
    "estop_prev_is_init": _estop_prev_is_init,
    "estop_prev_is_summon": _estop_prev_is_summon,
    "estop_prev_is_at_panel": _estop_prev_is_at_panel,
    "estop_prev_is_at_panel_working": _estop_prev_is_at_panel_working,
    "estop_prev_is_at_home": _estop_prev_is_at_home,
    "estop_prev_is_at_home_working": _estop_prev_is_at_home_working,
    "estop_prev_is_opcheck": _estop_prev_is_opcheck,
    "estop_prev_is_calib": _estop_prev_is_calib,
    "estop_prev_is_prep_return": _estop_prev_is_prep_return,
    "estop_prev_is_prep": _estop_prev_is_prep,
    "estop_prev_was_running": _estop_prev_was_running,
    "estop_prev_is_follow_confirm": _estop_prev_is_follow_confirm,
    "estop_prev_is_teach_follow_confirm": _estop_prev_is_teach_follow_confirm,
    "estop_prev_is_replay_localize": _estop_prev_is_replay_localize,
    "carry_resume_prev": _carry_resume_prev,
    "carry_prev_is_summon": _carry_prev_is_summon,
    "carry_prev_is_at_panel": _carry_prev_is_at_panel,
    "carry_prev_is_at_panel_working": _carry_prev_is_at_panel_working,
    "carry_prev_is_at_home": _carry_prev_is_at_home,
    "carry_prev_is_at_home_working": _carry_prev_is_at_home_working,
    "carry_prev_is_opcheck": _carry_prev_is_opcheck,
    "carry_prev_is_calib": _carry_prev_is_calib,
    "carry_prev_is_prep_return": _carry_prev_is_prep_return,
    "carry_prev_is_prep": _carry_prev_is_prep,
    "carry_prev_was_running": _carry_prev_was_running,
    "carry_prev_is_follow_confirm": _carry_prev_is_follow_confirm,
    "carry_prev_is_teach_follow_confirm": _carry_prev_is_teach_follow_confirm,
    "carry_prev_is_replay_localize": _carry_prev_is_replay_localize,
    "resume_run_available": _resume_run_available,
    "resume_state_available": _resume_state_available,
    "presence_stops_mode": _presence_stops_mode,
    "depth_loss_stops_mode": _depth_loss_stops_mode,
}

assert len(GUARDS) == 88, len(GUARDS)


def build_guards(mode_entry: Dict, attributes: Dict | None = None) -> Dict[str, Callable]:
    """mode_entry.yaml の許可表を束縛した mode_entry_allowed を差し替えた GUARDS のコピーを返す。

    mode_entry_allowed は §4.1.1 のとおり「表を見る」ガードだが、guards.py 単体では
    表（mode_entry.yaml）を持たない。StateCore.__init__ がこの関数経由で束縛する。
    前提条件（DetailedDesign-transit.md §0.4）は WP-STATE-01 の対象外なので、
    ここでは mode_entry.yaml の許可表だけを見る。

    attributes を渡すと presence_stops_mode（sys.presence_lost 用）も束縛する。
    走行中の判定は state_core.is_driving に集約し、attributes.yaml の run_state を
    読む（新しい走行状態は自動で拾われる）。渡さないと未束縛のまま残り、発火時に
    NotImplementedError になる（呼び出し側は必ず渡すこと）。
    """
    guards = dict(GUARDS)

    def _bound_mode_entry_allowed(mode, state, ctx) -> bool:
        allowed_targets = mode_entry.get(mode, [])
        target = ctx.arg.get("mode")
        return target in allowed_targets

    guards["mode_entry_allowed"] = _bound_mode_entry_allowed

    if attributes is not None:
        def _bound_presence_stops_mode(mode, state, ctx) -> bool:
            return is_driving(mode, state, attributes,
                              bool((ctx.flags or {}).get("jog_active")))
        guards["presence_stops_mode"] = _bound_presence_stops_mode

        def _bound_depth_loss_stops_mode(mode, state, ctx) -> bool:
            return is_autonomous_driving(mode, state, attributes)
        guards["depth_loss_stops_mode"] = _bound_depth_loss_stops_mode
    return guards
