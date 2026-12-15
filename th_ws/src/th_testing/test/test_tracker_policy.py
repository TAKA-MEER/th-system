"""test_tracker_policy.py — tracker_enabled の純ロジック（th_state.tracker_policy）

brief-tracker-default-off §3.1 のポリシー（Spec-modes.md §9「動かさない」自動停止・
§5.1 要 person での OFF 拒否）を、モード名の集合と判定関数で縛る。
ROS2 なし・純粋 Python で実行可能。
"""
import pytest

from th_state.tracker_policy import (
    TRACKER_OFF_DENIED_REASON,
    TRACKER_AUTOSTOP_MODES,
    TRACKER_AUTOON_MODES,
    tracker_autoon,
    tracker_autostop,
    tracker_off_denied,
)


class TestTrackerAutostop:
    def test_autostop_modes_matches_spec(self):
        """Spec-modes.md §9（E-9）「動かさない」の 7 モードと一致する。"""
        assert TRACKER_AUTOSTOP_MODES == {
            "INIT", "IDLE", "MANUAL", "TEACH_MANUAL", "REPLAY",
            "OPCHECK", "CALIB",
        }

    def test_estop_and_carry_are_never_autostopped(self):
        """ESTOP / CARRY は対象外（継続。brief-tracker-default-off §3.1）。"""
        assert not tracker_autostop("ESTOP")
        assert not tracker_autostop("CARRY")

    def test_person_operated_modes_are_not_autostopped(self):
        """「人の操作で起動」のモード（PREP / SUMMON / AT_HOME 等）は対象外。"""
        for mode in ("PREP", "SUMMON", "AT_HOME", "PANEL_NAV", "HOME_NAV", "AT_PANEL"):
            assert not tracker_autostop(mode), mode

    def test_follow_modes_are_not_autostopped(self):
        """FOLLOW / TEACH_FOLLOW（要 person・自動起動）も対象外（WP-TRANSIT-03）。"""
        assert not tracker_autostop("FOLLOW")
        assert not tracker_autostop("TEACH_FOLLOW")


class TestTrackerAutoon:
    def test_autoon_modes_match_spec(self):
        """Spec-modes.md §9「自動で起動（入ると起動）」は FOLLOW / TEACH_FOLLOW。"""
        assert TRACKER_AUTOON_MODES == {"FOLLOW", "TEACH_FOLLOW"}

    def test_autoon_only_follow_modes(self):
        for mode in ("FOLLOW", "TEACH_FOLLOW"):
            assert tracker_autoon(mode), mode
        for mode in ("IDLE", "INIT", "MANUAL", "TEACH_MANUAL", "REPLAY",
                     "PREP", "SUMMON", "ESTOP", "CARRY", "OPCHECK", "CALIB"):
            assert not tracker_autoon(mode), mode

    def test_estop_carry_preserve_value(self):
        """ESTOP / CARRY は自動起動も自動停止もしない（直前の値を継続。§9）。"""
        for mode in ("ESTOP", "CARRY"):
            assert not tracker_autoon(mode), mode
            assert not tracker_autostop(mode), mode


class TestTrackerOffDenied:
    def test_summon_all_states_denied(self):
        """SUMMON はどの状態でも OFF 拒否（Spec-modes.md §5.1-2）。"""
        for state in ("POINT", "WAIT_CLEAR", "NAV", "BLOCKED", "PAUSE", "ALIGN"):
            assert tracker_off_denied("SUMMON", state), state

    def test_prep_register_denied_only(self):
        """PREP は REGISTER（ピン登録中）だけが対象。"""
        assert tracker_off_denied("PREP", "REGISTER")
        for state in ("MAPPING", "RETURN", "EDIT", "SAVED"):
            assert not tracker_off_denied("PREP", state), state

    def test_follow_modes_all_states_denied(self):
        """FOLLOW / TEACH_FOLLOW は全状態で OFF 拒否（§9 自動起動・OFF 不可）。"""
        for mode in ("FOLLOW", "TEACH_FOLLOW"):
            for state in ("SELECT", "CONFIRM", "RUN", "PAUSE", "NONE"):
                assert tracker_off_denied(mode, state), (mode, state)

    def test_other_modes_allow_off(self):
        """それ以外のモード・状態では OFF できる。"""
        assert not tracker_off_denied("IDLE", "NONE")
        assert not tracker_off_denied("MANUAL", "PAUSE")

    def test_reason_key_is_tracker_required(self):
        """拒否理由キーは 'tracker_required'（WebUI の reasons.js と同値）。"""
        assert TRACKER_OFF_DENIED_REASON == "tracker_required"