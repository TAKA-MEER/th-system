"""SM-3.1.2-118 — 移動中・一時停止中（PANEL_NAV / SUMMON / HOME_NAV の BLOCKED 以外）は
行き先を選べない。遷移表の拒否行 T-NAV-goto-reject。ROS 不要。
SM-3.1.2-164 — BLOCKED では選べる（拒否の条件は AT_HOME と同じ）。
SM-3.1.2-060 — 引き直して走り出せなかったときの案内。

行き先を選べる状態（AT_HOME の IDLE_H / PAUSE・AT_PANEL の IDLE_P・IDLE）が
巻き込まれていないことも縛る。"""
import dataclasses

import pytest

from th_state import state_core

from test_working_guard import _ctx

_NAV_MODES = ("PANEL_NAV", "SUMMON", "HOME_NAV")


@pytest.mark.parametrize("kind", ["PANEL", "HOME", "SUMMON"])
@pytest.mark.parametrize("mode", _NAV_MODES)
def test_goto_rejected_in_every_state_but_blocked(mode, kind, state_core_bundle):
    core = state_core_bundle[0]
    states = sorted(state_core.MODE_STATES[mode])
    assert "PAUSE" in states
    for st in states:
        if st == "BLOCKED":
            continue
        d = core.step(mode, st, "ui.goto", _ctx(kind))
        assert d.accepted is False, (mode, st, kind)
        assert d.reject_reason_key == "goto_while_nav", (mode, st, kind)
        # 状態は変えない。
        assert (d.to_mode, d.to_state) == (mode, st)
        assert d.effects == ()


@pytest.mark.parametrize("kind,mode", [("PANEL", "PANEL_NAV"), ("HOME", "HOME_NAV"),
                                       ("SUMMON", "SUMMON")])
@pytest.mark.parametrize("src", [("AT_HOME", "IDLE_H"), ("AT_HOME", "PAUSE"),
                                 ("AT_PANEL", "IDLE_P"), ("IDLE", "NONE")])
def test_goto_still_accepted_from_choosable_states(src, kind, mode, state_core_bundle):
    core = state_core_bundle[0]
    d = core.step(src[0], src[1], "ui.goto", _ctx(kind))
    assert d.accepted is True, (src, kind)
    assert d.to_mode == mode


def test_abort_and_run_still_work_while_paused(state_core_bundle):
    """一時停止中の逃げ道（中断・走行）は残る。"""
    core = state_core_bundle[0]
    d = core.step("PANEL_NAV", "PAUSE", "ui.abort", _ctx("PANEL"))
    assert d.accepted is True and d.to_mode == "AT_HOME" and d.to_state == "IDLE_H"
    d = core.step("PANEL_NAV", "PAUSE", "ui.run", _ctx("PANEL"))
    assert d.accepted is True


# ── SM-3.1.2-164: BLOCKED からの行き先の選択 ────────────────────
_DEST = {"PANEL": ("PANEL_NAV", "NAV"), "HOME": ("HOME_NAV", "NAV"),
         "SUMMON": ("SUMMON", "POINT")}


@pytest.mark.parametrize("kind", sorted(_DEST))
@pytest.mark.parametrize("mode", _NAV_MODES)
def test_blocked_accepts_the_three_destinations(mode, kind, state_core_bundle):
    d = state_core_bundle[0].step(mode, "BLOCKED", "ui.goto", _ctx(kind))
    assert d.accepted is True, d.reject_reason_key
    assert (d.to_mode, d.to_state) == _DEST[kind]
    names = [e.name for e in d.effects]
    assert names == (["change_goal", "begin_two_point"] if kind == "SUMMON"
                     else ["change_goal"])
    assert d.effects[0].args["kind"] == kind


@pytest.mark.parametrize("flags,reason", [
    ({"venue_unloaded": True}, "venue_not_loaded"),
    ({"recoverable_fault_types": ("LIDAR_LOST",)}, "recoverable_fault_active"),
    ({"venue_unloaded": True, "recoverable_fault_types": ("LIDAR_LOST",)},
     "venue_not_loaded"),
])
@pytest.mark.parametrize("kind", sorted(_DEST))
def test_blocked_rejects_like_at_home(kind, flags, reason, state_core_bundle):
    core = state_core_bundle[0]
    ctx = dataclasses.replace(_ctx(kind), **flags)
    home = core.step("AT_HOME", "IDLE_H", "ui.goto", ctx)
    for mode in _NAV_MODES:
        d = core.step(mode, "BLOCKED", "ui.goto", ctx)
        assert d.accepted is False
        assert d.reject_reason_key == reason == home.reject_reason_key
        assert (d.to_mode, d.to_state, d.effects) == (mode, "BLOCKED", ())


@pytest.mark.parametrize("mode", _NAV_MODES)
def test_blocked_rejects_panel_without_panel_pin_and_other_kinds(mode, state_core_bundle):
    core = state_core_bundle[0]
    no_pin = dataclasses.replace(_ctx("PANEL"), pin_kinds=("HOME",))
    d = core.step(mode, "BLOCKED", "ui.goto", no_pin)
    assert (d.accepted, d.reject_reason_key) == (False, "not_allowed")
    d = core.step(mode, "BLOCKED", "ui.goto", _ctx("AUTO_MEASURE"))
    assert d.accepted is False


@pytest.mark.parametrize("mode", _NAV_MODES)
def test_reroute_failed_blocked_guides(mode, state_core_bundle):
    core = state_core_bundle[0]
    ctx = dataclasses.replace(_ctx("PANEL"), arg={"reroute_failed": True})
    d = core.step(mode, "NAV", "evt.blocked", ctx)
    assert (d.accepted, d.to_state) == (True, "BLOCKED")
    assert [(e.name, e.args) for e in d.effects] == [("guide", {"key": "reroute_no_path"})]
    plain = dataclasses.replace(_ctx("PANEL"), arg={"reason": "path_ahead_blocked"})
    d = core.step(mode, "NAV", "evt.blocked", plain)
    assert (d.accepted, d.to_state, d.effects) == (True, "BLOCKED", ())
