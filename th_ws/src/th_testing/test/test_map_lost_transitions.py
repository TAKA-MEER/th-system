"""SM-3.1.2-166・-167 — 推定が落ちて地図を失ったあとの拒否行 T-RML-*・T-VML-*。ROS 不要。"""
import dataclasses

import pytest

from test_working_guard import _ctx


def _with(**flags):
    return dataclasses.replace(_ctx("PANEL"), **flags)


def _assert_refused(d, mode, state, key):
    assert d.accepted is False, (mode, state)
    assert d.reject_reason_key == key
    assert (d.to_mode, d.to_state) == (mode, state)
    assert d.effects == ()


@pytest.mark.parametrize("state,event", [
    ("READY", "ui.run"), ("PAUSE", "ui.run"), ("SAVED", "ui.run"),
    ("PAUSE", "ui.resume_yes"), ("LOCALIZE", "ui.localize_global"),
    ("READY", "ui.replay_direction"), ("PAUSE", "ui.replay_direction")])
def test_replay_refused_while_route_map_lost(state, event, state_core_bundle):
    d = state_core_bundle[0].step("REPLAY", state, event, _with(route_map_lost=True))
    _assert_refused(d, "REPLAY", state, "replay_map_lost")


@pytest.mark.parametrize("state", ["PAUSE", "READY"])
def test_route_reselect_is_never_refused(state, state_core_bundle):
    ctx = dataclasses.replace(_with(route_map_lost=True), route_exists=True) \
        if hasattr(_ctx("PANEL"), "route_exists") else _with(route_map_lost=True)
    d = state_core_bundle[0].step("REPLAY", state, "ui.route_select", ctx)
    assert d.reject_reason_key != "replay_map_lost"


@pytest.mark.parametrize("state,event", [
    ("MAPPING", "ui.save"), ("PAUSE", "ui.save"), ("SAVED", "ui.save"),
    ("MAPPING", "ui.return_home"), ("PAUSE", "ui.resume_yes"),
    ("MAPPING", "ui.register")])
def test_prep_refused_while_venue_map_lost(state, event, state_core_bundle):
    d = state_core_bundle[0].step("PREP", state, event, _with(venue_map_lost=True))
    _assert_refused(d, "PREP", state, "venue_mapping_lost")


@pytest.mark.parametrize("flag", ["route_map_lost", "venue_map_lost"])
@pytest.mark.parametrize("mode,state", [("REPLAY", "RUN"), ("PREP", "MAPPING")])
def test_leaving_still_works(mode, state, flag, state_core_bundle):
    """停止・終了は塞がない。"""
    event = "ui.stop" if mode == "REPLAY" else "ui.finish"
    d = state_core_bundle[0].step(mode, state, event, _with(**{flag: True}))
    assert d.reject_reason_key not in ("replay_map_lost", "venue_mapping_lost")
    assert d.accepted is True


def test_the_other_flag_does_not_refuse(state_core_bundle):
    core = state_core_bundle[0]
    d = core.step("PREP", "MAPPING", "ui.save", _with(route_map_lost=True))
    assert d.accepted is True
    d = core.step("REPLAY", "PAUSE", "ui.run", _with(venue_map_lost=True))
    assert d.reject_reason_key != "replay_map_lost"


def _select_ctx(lost, route_id="R1"):
    return dataclasses.replace(_with(route_map_lost=lost), route_ids=("R1",),
                               arg={"id": route_id})


def test_reselect_while_localizing_only_when_route_map_lost(state_core_bundle):
    """SM-3.1.2-103: LOCALIZE の選び直しは、経路の地図を失っている間だけ。"""
    core = state_core_bundle[0]
    d = core.step("REPLAY", "LOCALIZE", "ui.route_select", _select_ctx(True))
    assert d.accepted is True
    assert (d.to_mode, d.to_state) == ("REPLAY", "LOCALIZE")
    assert [(e.name, e.args["route_id"]) for e in d.effects] == [("load_route", "R1")]
    d = core.step("REPLAY", "LOCALIZE", "ui.route_select", _select_ctx(False))
    assert d.accepted is False
    assert d.effects == ()


def test_reselect_while_localizing_needs_an_existing_route(state_core_bundle):
    d = state_core_bundle[0].step("REPLAY", "LOCALIZE", "ui.route_select",
                                  _select_ctx(True, "nothing"))
    assert d.accepted is False
    assert d.effects == ()
