"""test_estop_release_fault.py — #64 の純粋ロジックと状態機械への通し

非常停止中に画面を読み込み直すと UI_DISCONNECTED（RECOVERABLE）が立つ。
解除の false が届いた時点ではその解消がまだ届いていないため、従来は
C-09 が偽になって IDLE に落ちていた。

`th_state.estop_release_fault.effective_fault_on_ui_release` が
「解除時だけ UI_DISCONNECTED を解消済みとして数える」ことを縛り、
StateCore.step へ通して「ESTOP のまま → ui.resume_yes で MANUAL/PAUSE」
と「LIDAR_LOST が残れば従来どおり」を確かめる。ROS2 なしで実行可能。
"""
import pytest

from th_state.estop_release_fault import effective_fault_on_ui_release
from th_state.state_core import Context

UI_DISC = ("UI_DISCONNECTED", "RECOVERABLE")
LIDAR = ("LIDAR_LOST", "RECOVERABLE")
LIMITER = ("LIMITER_DEAD", "CRITICAL")
RELEASE = "ui.estop.release"


# ============================================================
# 純関数: 4 分岐と同時フォルト
# ============================================================
def test_other_event_returns_latest_unchanged():
    # event が ui.estop.release 以外なら、UI_DISCONNECTED だけでも解消扱いにしない。
    eff = effective_fault_on_ui_release(
        "ui.resume_yes", True, "RECOVERABLE", "UI_DISCONNECTED", [UI_DISC])
    assert (eff.active, eff.severity, eff.fault_type) == \
        (True, "RECOVERABLE", "UI_DISCONNECTED")


def test_only_ui_disconnected_is_cleared_on_release():
    eff = effective_fault_on_ui_release(
        RELEASE, True, "RECOVERABLE", "UI_DISCONNECTED", [UI_DISC])
    assert (eff.active, eff.severity, eff.fault_type) == (False, "", "")


def test_lidar_lost_remaining_stays_active_with_its_type():
    # 最新フォルトが UI_DISCONNECTED でも、残っているフォルトの種別・重大度を入れる。
    eff = effective_fault_on_ui_release(
        RELEASE, True, "RECOVERABLE", "UI_DISCONNECTED", [UI_DISC, LIDAR])
    assert (eff.active, eff.severity, eff.fault_type) == \
        (True, "RECOVERABLE", "LIDAR_LOST")


def test_critical_remaining_wins_over_recoverable():
    eff = effective_fault_on_ui_release(
        RELEASE, True, "RECOVERABLE", "UI_DISCONNECTED",
        [UI_DISC, LIDAR, LIMITER])
    assert (eff.active, eff.severity, eff.fault_type) == \
        (True, "CRITICAL", "LIMITER_DEAD")


def test_empty_active_faults_with_ui_disconnected_latest_is_cleared():
    # active_faults 未受信・到着前でも、最新フォルトが UI_DISCONNECTED なら解消済み。
    eff = effective_fault_on_ui_release(
        RELEASE, True, "RECOVERABLE", "UI_DISCONNECTED", [])
    assert (eff.active, eff.severity, eff.fault_type) == (False, "", "")


def test_empty_active_faults_with_other_latest_is_unchanged():
    eff = effective_fault_on_ui_release(
        RELEASE, True, "RECOVERABLE", "LIDAR_LOST", [])
    assert (eff.active, eff.severity, eff.fault_type) == \
        (True, "RECOVERABLE", "LIDAR_LOST")


def test_inactive_latest_stays_cleared():
    eff = effective_fault_on_ui_release(
        RELEASE, False, "", "", [UI_DISC])
    assert (eff.active, eff.severity, eff.fault_type) == (False, "", "")


def test_remaining_other_fault_reactivates_even_if_latest_inactive():
    # active_faults の方が新しい（最新フォルトの到着前）場合も安全側に倒す。
    eff = effective_fault_on_ui_release(
        RELEASE, False, "", "", [UI_DISC, LIDAR])
    assert (eff.active, eff.severity, eff.fault_type) == \
        (True, "RECOVERABLE", "LIDAR_LOST")


def test_stale_active_faults_do_not_hide_active_latest():
    # active_faults は UI_DISCONNECTED だけだが最新フォルトは別の種別で active
    # （active_faults が到着前）。解消扱いにしない。
    eff = effective_fault_on_ui_release(
        RELEASE, True, "RECOVERABLE", "LIDAR_LOST", [UI_DISC])
    assert (eff.active, eff.severity, eff.fault_type) == \
        (True, "RECOVERABLE", "LIDAR_LOST")


# ============================================================
# 状態機械（StateCore.step）への通し
# ============================================================
def _mk_ctx(**overrides):
    base = dict(
        prev_mode="", prev_state="", prev_sub="",
        flags={}, zone="OUT", candidate_count=0,
        target_selected=False, target_confident=False,
        fault_active=False, fault_severity="", fault_type="",
        hw_estop=False, ui_estop=False,
        route_ids=(), pin_kinds=(), camera_present=False,
        check_item="", check_result="", calib_item="", calib_preview_sane=False,
        map_update_available=False, now_ms=0, arg={},
    )
    base.update(overrides)
    return Context(**base)


def _ctx_for(event, fault_active, fault_severity, fault_type, active_faults):
    """state_manager._build_context と同じ組み立て（純関数の出力を Context へ）。"""
    eff = effective_fault_on_ui_release(
        event, fault_active, fault_severity, fault_type, active_faults)
    return _mk_ctx(prev_mode="MANUAL", prev_state="RUN", estop_from_ui=True,
                   fault_active=eff.active, fault_severity=eff.severity,
                   fault_type=eff.fault_type)


@pytest.mark.rule("C-09")
@pytest.mark.rule("C-09c-running")
def test_ui_disconnected_only_release_keeps_estop_then_resumes(state_core_bundle):
    core, _, _, _ = state_core_bundle

    # UI_DISCONNECTED だけが残っている解除 → C-09（ESTOP のまま選択肢を出す）。
    ctx = _ctx_for(RELEASE, True, "RECOVERABLE", "UI_DISCONNECTED", [UI_DISC])
    d = core.step("ESTOP", "NONE", RELEASE, ctx)
    assert d.accepted is True
    assert d.rule_id == "C-09"
    assert (d.to_mode, d.to_state) == ("ESTOP", "NONE")
    assert "show_resume" in [e.name for e in d.effects]

    # 解消の到着でラッチが下りた前提で「戻る」→ MANUAL/PAUSE（勝手に RUN には戻らない）。
    ctx2 = _ctx_for("ui.resume_yes", False, "", "", [])
    d2 = core.step("ESTOP", "NONE", "ui.resume_yes", ctx2)
    assert d2.accepted is True
    assert (d2.to_mode, d2.to_state) == ("MANUAL", "PAUSE")


@pytest.mark.rule("C-09b")
def test_lidar_lost_remaining_release_falls_back_as_before(state_core_bundle):
    core, _, _, _ = state_core_bundle

    # LIDAR_LOST が残る解除は従来どおり C-09b（IDLE）で、元のモードへは戻れない。
    ctx = _ctx_for(RELEASE, True, "RECOVERABLE", "UI_DISCONNECTED",
                   [UI_DISC, LIDAR])
    d = core.step("ESTOP", "NONE", RELEASE, ctx)
    assert d.accepted is True
    assert d.rule_id == "C-09b"
    assert (d.to_mode, d.to_state) == ("IDLE", "NONE")

    # LIDAR_LOST が残る間の「戻る」も拒否される。
    d2 = core.step("ESTOP", "NONE", "ui.resume_yes", ctx)
    assert d2.accepted is False


def test_critical_remaining_release_is_rejected(state_core_bundle):
    core, _, _, _ = state_core_bundle

    ctx = _ctx_for(RELEASE, True, "RECOVERABLE", "UI_DISCONNECTED",
                   [UI_DISC, LIMITER])
    d = core.step("ESTOP", "NONE", RELEASE, ctx)
    assert d.accepted is False
