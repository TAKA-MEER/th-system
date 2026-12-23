"""test_working_at_home_fsm.py — 2026-12-07（F-66）AT_HOME の停止命令の状態機械の
純関数試験（SM-3.1.2-148・-149・-150 と、-136〜-141 の AT_HOME への効き）。

正本は docs/plan/spec/Spec-modes.md（-148〜-150・-136〜-141）と
docs/plan/spec/Spec-onsite.md §7.2。
議論（state_core の validate / step を直接叩く）:
- -148: AT_HOME の IDLE_H・PAUSE の ui.working → WORKING（PAUSE からは
  set_jog off でジョグを止める）。
- -149: WORKING の meas.done／ui.working off → IDLE_H。
- -150: PANEL_NAV・SUMMON・HOME_NAV の PAUSE の ui.working → AT_HOME/WORKING
  （中断と同じ effect）。NAV・ALIGN・BLOCKED・POINT・WAIT_CLEAR は拒否。
- AT_HOME/WORKING でも -136〜-141 が効く: ジョグ・行き先は working_in_progress
  で拒否、回復フォルトは WORKING のまま、非常停止・手押しからは WORKING へ
  戻り、ふつうの AT_HOME は IDLE_H へ戻る、ADJUST → WORKING。
"""
import pytest

from th_state import guards
from th_state.state_core import Context


def _mk_ctx(**overrides):
    base = dict(
        prev_mode="", prev_state="", prev_sub="",
        flags={}, zone="IN", candidate_count=0,
        target_selected=False, target_confident=False,
        fault_active=False, fault_severity="", fault_type="",
        hw_estop=False, ui_estop=False,
        route_ids=(), pin_kinds=("PANEL", "HOME"),
        camera_present=False,
        check_item="", check_result="", calib_item="", calib_preview_sane=False,
        map_update_available=False, now_ms=0, arg={},
    )
    base.update(overrides)
    return Context(**base)


@pytest.mark.rule("T-ATH-01-working")
def test_148_idle_h_to_working(state_core_bundle):
    """-148: AT_HOME/IDLE_H の ui.working → WORKING。"""
    core, _, _, _ = state_core_bundle
    d = core.step("AT_HOME", "IDLE_H", "ui.working", _mk_ctx())
    assert d.accepted is True
    assert (d.to_mode, d.to_state) == ("AT_HOME", "WORKING")
    assert d.rule_id == "T-ATH-01-working"


@pytest.mark.rule("T-ATH-01-working")
def test_148_pause_to_working_stops_jog(state_core_bundle):
    """-148: AT_HOME/PAUSE（ジョグ中）の ui.working → WORKING かつ set_jog off。"""
    core, _, _, _ = state_core_bundle
    d = core.step("AT_HOME", "PAUSE", "ui.working", _mk_ctx())
    assert d.accepted is True
    assert (d.to_mode, d.to_state) == ("AT_HOME", "WORKING")
    assert any(e.name == "set_jog" and e.args.get("on") is False for e in d.effects)


@pytest.mark.rule("T-ATH-02-done")
def test_149_meas_done_to_idle_h(state_core_bundle):
    """-149: AT_HOME/WORKING の meas.done → IDLE_H。"""
    core, _, _, _ = state_core_bundle
    d = core.step("AT_HOME", "WORKING", "meas.done", _mk_ctx())
    assert d.accepted is True
    assert (d.to_mode, d.to_state) == ("AT_HOME", "IDLE_H")
    assert d.rule_id == "T-ATH-02-done"


@pytest.mark.rule("T-ATH-02-working")
def test_149_unstop_to_idle_h(state_core_bundle):
    """-149: AT_HOME/WORKING の ui.working off → IDLE_H。"""
    core, _, _, _ = state_core_bundle
    d = core.step("AT_HOME", "WORKING", "ui.working", _mk_ctx())
    assert d.accepted is True
    assert (d.to_mode, d.to_state) == ("AT_HOME", "IDLE_H")
    assert d.rule_id == "T-ATH-02-working"


@pytest.mark.rule("T-NAV-01-working")
def test_150_pause_to_at_home_working_with_abort_cleanup(state_core_bundle):
    """-150: PAUSE の ui.working → AT_HOME/WORKING。中断（-110〜-112）と
    同じ片付け（cancel_follow_path）をしてから入る。"""
    core, _, _, _ = state_core_bundle
    for mode in ("PANEL_NAV", "SUMMON", "HOME_NAV"):
        d = core.step(mode, "PAUSE", "ui.working", _mk_ctx())
        assert d.accepted is True, mode
        assert (d.to_mode, d.to_state) == ("AT_HOME", "WORKING"), mode
        assert d.rule_id == "T-NAV-01-working", mode
        names = [(e.name, e.args) for e in d.effects]
        assert ("cancel_follow_path", {}) in names, (mode, names)
        # D136: W-5 は廃止。窓の出し入れはしない。
        assert not any(n == "close_window" for n, _a in names), (mode, names)


@pytest.mark.rule("T-NAV-01-working-reject")
def test_150_rejected_while_moving(state_core_bundle):
    """-150 の拒否: NAV・ALIGN・BLOCKED・POINT・WAIT_CLEAR では ui.working を
    受けない（状態は変えない）。"""
    core, _, _, _ = state_core_bundle
    cases = [("PANEL_NAV", "NAV"), ("PANEL_NAV", "ALIGN"), ("PANEL_NAV", "BLOCKED"),
             ("SUMMON", "NAV"), ("SUMMON", "ALIGN"), ("SUMMON", "BLOCKED"),
             ("SUMMON", "POINT"), ("SUMMON", "WAIT_CLEAR"),
             ("HOME_NAV", "NAV"), ("HOME_NAV", "BLOCKED")]
    for mode, state in cases:
        d = core.step(mode, state, "ui.working", _mk_ctx())
        assert d.accepted is False, (mode, state)
        assert (d.to_mode, d.to_state) == (mode, state), (mode, state)
        assert d.rule_id == "T-NAV-01-working-reject", (mode, state)
        assert d.reject_reason_key == "measure_needs_stop", (mode, state)


def test_jog_and_goto_rejected_in_at_home_working(state_core_bundle):
    """-136〜-141: AT_HOME/WORKING でもジョグ・行き先は working_in_progress で
    拒否（AT_PANEL と同じ）。"""
    core, _, _, _ = state_core_bundle
    for event in ("ui.jog.hold", "ui.goto"):
        d = core.step("AT_HOME", "WORKING", event,
                      _mk_ctx(arg={"kind": "HOME"}, flags={"working": True}))
        assert d.accepted is False, event
        assert d.reject_reason_key == "working_in_progress", event
        assert (d.to_mode, d.to_state) == ("AT_HOME", "WORKING"), event


def test_recoverable_fault_stays_in_at_home_working(state_core_bundle):
    """-139: AT_HOME/WORKING の回復フォルトは WORKING のまま（PAUSE に落とさない）。"""
    core, _, _, _ = state_core_bundle
    d = core.step("AT_HOME", "WORKING", "fault.recoverable",
                  _mk_ctx(fault_active=True, fault_type="LIDAR_LOST",
                          fault_severity="RECOVERABLE"))
    assert d.accepted is True
    assert (d.to_mode, d.to_state) == ("AT_HOME", "WORKING")
    assert d.rule_id == "T-ATP-08-fault"
    # PAUSE に落ちないこと（C-03 の PAUSE には落とさない）。
    assert d.to_state != "PAUSE"


@pytest.mark.rule("C-09c-at-home-working")
def test_estop_resume_returns_to_at_home_working(state_core_bundle):
    """-140: 押下前が AT_HOME/WORKING（ADJUST を含む）なら WORKING へ戻す。"""
    core, _, _, _ = state_core_bundle
    for prev_state in ("WORKING", "ADJUST"):
        d = core.step("ESTOP", "NONE", "ui.resume_yes",
                      _mk_ctx(prev_mode="AT_HOME", prev_state=prev_state))
        assert d.accepted is True, prev_state
        assert (d.to_mode, d.to_state) == ("AT_HOME", "WORKING"), prev_state
        assert d.rule_id == "C-09c-at-home-working", prev_state


def test_estop_resume_plain_at_home_returns_to_idle_h(state_core_bundle):
    """ふつうの AT_HOME（IDLE_H・PAUSE）の非常停止解除は従来どおり IDLE_H。"""
    core, _, _, _ = state_core_bundle
    for prev_state in ("IDLE_H", "PAUSE"):
        d = core.step("ESTOP", "NONE", "ui.resume_yes",
                      _mk_ctx(prev_mode="AT_HOME", prev_state=prev_state))
        assert d.accepted is True, prev_state
        assert (d.to_mode, d.to_state) == ("AT_HOME", "IDLE_H"), prev_state
        assert d.rule_id == "C-09c-at-home", prev_state


@pytest.mark.rule("C-11-at-home-working")
def test_carry_resume_returns_to_at_home_working(state_core_bundle):
    """-140: 手押しからの解除も押下前が AT_HOME/WORKING なら WORKING へ。"""
    core, _, _, _ = state_core_bundle
    for prev_state in ("WORKING", "ADJUST"):
        d = core.step("CARRY", "NONE", "ui.carry_resume",
                      _mk_ctx(prev_mode="AT_HOME", prev_state=prev_state))
        assert d.accepted is True, prev_state
        assert (d.to_mode, d.to_state) == ("AT_HOME", "WORKING"), prev_state
        assert d.rule_id == "C-11-at-home-working", prev_state


def test_carry_resume_plain_at_home_returns_to_idle_h(state_core_bundle):
    """ふつうの AT_HOME の手押し解除は従来どおり IDLE_H。"""
    core, _, _, _ = state_core_bundle
    d = core.step("CARRY", "NONE", "ui.carry_resume",
                  _mk_ctx(prev_mode="AT_HOME", prev_state="IDLE_H"))
    assert d.accepted is True
    assert (d.to_mode, d.to_state) == ("AT_HOME", "IDLE_H")
    assert d.rule_id == "C-11-at-home", prev_state


def test_at_home_adjust_returns_to_working(state_core_bundle):
    """AT_HOME/WORKING → ADJUST → WORKING（-136・-137）。"""
    core, _, _, _ = state_core_bundle
    d = core.step("AT_HOME", "WORKING", "meas.turn",
                  _mk_ctx(arg={"command_id": "x", "angle_rad": 0.1},
                          measure_corner_inner_clear=True))
    assert d.accepted is True
    assert (d.to_mode, d.to_state) == ("AT_HOME", "ADJUST")
    assert d.rule_id == "T-ATP-00"
    for event, rule in (("evt.adjust_done", "T-ATP-10"),
                        ("sys.adjust_timeout", "T-ATP-10t"),
                        ("evt.adjust_failed", "T-ATP-10f")):
        d = core.step("AT_HOME", "ADJUST", event, _mk_ctx())
        assert d.accepted is True, event
        assert (d.to_mode, d.to_state) == ("AT_HOME", "WORKING"), event
        assert d.rule_id == rule, event


def test_at_home_adjust_rejects_unlock(state_core_bundle):
    """-138: AT_HOME/ADJUST 中は meas.done・停止を解く・行き先を拒否する。"""
    core, _, _, _ = state_core_bundle
    for event in ("meas.done", "ui.working", "ui.goto"):
        d = core.step("AT_HOME", "ADJUST", event, _mk_ctx())
        assert d.accepted is False, event
        assert d.reject_reason_key == "adjust_in_progress", event
        assert (d.to_mode, d.to_state) == ("AT_HOME", "ADJUST"), event


def test_link_lost_in_at_home_adjust_returns_to_working(state_core_bundle):
    """-139: AT_HOME/ADJUST の測定機能との途絶は WORKING へ（動きを捨てる）。"""
    core, _, _, _ = state_core_bundle
    d = core.step("AT_HOME", "ADJUST", "evt.measure_link_lost", _mk_ctx())
    assert d.accepted is True
    assert (d.to_mode, d.to_state) == ("AT_HOME", "WORKING")
    assert d.rule_id == "T-ATP-10L"


def test_working_flag_at_home():
    """is_working・published_working は AT_HOME の停止命令にも真（AT_PANEL と同じ）。"""
    assert guards.is_working("AT_HOME", "WORKING") is True
    assert guards.is_working("AT_HOME", "ADJUST") is True
    assert guards.is_working("AT_HOME", "IDLE_H") is False
    assert guards.published_working("ESTOP", "NONE", "AT_HOME", "WORKING") is True
    assert guards.published_working("CARRY", "NONE", "AT_HOME", "ADJUST") is True
    assert guards.published_working("ESTOP", "NONE", "AT_HOME", "IDLE_H") is False


@pytest.mark.rule("T-ATP-01")
def test_062_at_panel_pause_to_working_stops_jog(state_core_bundle):
    """-062（2026-12-07 F-66 の揃え）: AT_PANEL/PAUSE（ジョグ中）の ui.working →
    WORKING かつ set_jog off。IDLE_P からも従来どおり WORKING。"""
    core, _, _, _ = state_core_bundle
    d = core.step("AT_PANEL", "PAUSE", "ui.working", _mk_ctx())
    assert d.accepted is True
    assert (d.to_mode, d.to_state) == ("AT_PANEL", "WORKING")
    assert d.rule_id == "T-ATP-01"
    assert any(e.name == "set_jog" and e.args.get("on") is False for e in d.effects)
    d = core.step("AT_PANEL", "IDLE_P", "ui.working", _mk_ctx())
    assert (d.accepted, d.to_state) == (True, "WORKING")
