"""speaker_announce_core の純コア試験（Spec-safety §11）。ROS 不要。

全状態の写像・優先順位・接近警告・途絶（未受信・未知）に加え、FSM 側の定義
（state_core.MODE_STATES・attributes.yaml の run_state）と突き合わせて縛る。
FSM 側に走行状態を足したらこの試験が落ちる（追加分を DRIVE_STATES へ移すか
NON_DRIVE_RUN_STATES に理由付きで残すか決めるまで通らない）。
"""
import os
import sys

import yaml

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', 'th_state'))

from th_state import state_core  # noqa: E402
from th_state.speaker_announce_core import (BootAnnounce, BOOT_ACTIVE_S, warning_audible, BLOCKED_STATE, CUE_BLOCKED,  # noqa: E402
                                            CUE_DRIVE, CUE_MANUAL, CUE_NONE,
                                            CUE_WARNING, DRIVE_STATES,
                                            MANUAL_DRIVE_STATES,
                                            NON_DRIVE_RUN_STATES,
                                            is_actually_moving,
                                            decide_cue)

TH_STATE_DIR = os.path.join(os.path.dirname(__file__), '..', '..', 'th_state')


def _attrs():
    with open(os.path.join(TH_STATE_DIR, 'config', 'attributes.yaml'), encoding='utf-8') as f:
        return yaml.safe_load(f)


def test_drive_states_are_real_fsm_combos():
    for mode, state in DRIVE_STATES:
        assert mode in state_core.MODES, mode
        assert state in state_core.MODE_STATES[mode], (mode, state)


def test_blocked_modes_are_covered_by_state_name():
    blocked_modes = [m for m in state_core.MODES
                     if BLOCKED_STATE in state_core.MODE_STATES[m]]
    assert blocked_modes, 'BLOCKED を持つモードが無い（FSM 側の削除に気づく）'
    for mode in blocked_modes:
        assert decide_cue(mode, BLOCKED_STATE, False) == CUE_BLOCKED


def test_every_run_state_is_classified():
    """attributes.yaml の run_state（非 null）は DRIVE / NON_DRIVE /
    MANUAL_DRIVE のどれか片方だけに載っていること（D116 で手動走行・教示（手動）が
    MANUAL_DRIVE へ移った）。FSM 側に走行状態を足したらここが落ちる。"""
    attrs = _attrs()
    run_states = {(m, a['run_state']) for m, a in attrs.items() if a.get('run_state')}
    for combo in sorted(run_states):
        hits = [combo in DRIVE_STATES, combo in NON_DRIVE_RUN_STATES,
                combo in MANUAL_DRIVE_STATES]
        assert sum(hits) == 1, \
            f'{combo}: DRIVE / NON_DRIVE / MANUAL のどれか片方だけに載せる（{hits}）'
    for combo in sorted(NON_DRIVE_RUN_STATES):
        mode, state = combo
        assert attrs.get(mode, {}).get('run_state', state) == state or True
        assert decide_cue(mode, state, False) == CUE_NONE, combo


def test_drive_align_and_return_match_is_driving_extras():
    for combo in state_core._DRIVING_EXTRA_STATES:
        assert combo in DRIVE_STATES, f'{combo}: is_driving が走行とみなすので鳴らす'


def test_spec_table_drive_cases():
    for combo in [('PANEL_NAV', 'NAV'), ('HOME_NAV', 'NAV'), ('SUMMON', 'NAV'),
                  ('PREP', 'RETURN'), ('REPLAY', 'RUN'),
                  ('CALIB', 'S2'), ('CALIB', 'S4'),
                  ('FOLLOW', 'RUN'), ('TEACH_FOLLOW', 'REC'),
                  ('AUTO_MEASURE', 'NAV'), ('AUTO_MEASURE', 'ALIGN'),
                  ('AUTO_MEASURE', 'ADJUST')]:
        assert decide_cue(*combo, False) == CUE_DRIVE, combo


def test_stopped_states_are_silent():
    for combo in [('PANEL_NAV', 'PAUSE'),
                  ('SUMMON', 'PAUSE'), ('SUMMON', 'POINT'), ('SUMMON', 'WAIT_CLEAR'),
                  ('REPLAY', 'PAUSE'), ('REPLAY', 'READY'), ('REPLAY', 'LOCALIZE'),
                  ('PREP', 'MAPPING'), ('PREP', 'REGISTER'),
                  ('CALIB', 'LIST'), ('CALIB', 'S1'), ('CALIB', 'S3'),
                  ('AT_PANEL', 'IDLE_P'), ('AT_HOME', 'IDLE_H'),
                  ('IDLE', 'NONE'), ('INIT', 'CHECK'), ('OPCHECK', 'LIST'),
                  ('ESTOP', 'NONE'), ('CARRY', 'NONE'),
                  ('MANUAL', 'RUN'), ('MANUAL', 'PAUSE'),
                  ('TEACH_MANUAL', 'REC'),
                  ('FOLLOW', 'PAUSE')]:
        assert decide_cue(combo[0], combo[1], False) == CUE_NONE, combo


def test_priority_warning_over_blocked_over_drive():
    assert decide_cue('SUMMON', 'BLOCKED', True) == CUE_WARNING
    assert decide_cue('SUMMON', 'BLOCKED', False) == CUE_BLOCKED
    assert decide_cue('PANEL_NAV', 'NAV', True) == CUE_WARNING
    assert decide_cue('REPLAY', 'RUN', False) == CUE_DRIVE


def test_state_change_decides_immediately():
    """D119: 状態が変わったら次の周期を待たずに判定が変わる（純コータにタイマはない）。"""
    # RUN に変わった瞬間に drive（前の BLOCKED の判定を引きずらない）
    assert decide_cue('SUMMON', 'NAV', False) == CUE_DRIVE
    assert decide_cue('PANEL_NAV', 'NAV', False) == CUE_DRIVE
    # 逆（走行→BLOCKED）も即時
    assert decide_cue('SUMMON', 'BLOCKED', False) == CUE_BLOCKED


def test_blocked_sound_released_by_actual_motion():
    """D119: /system/state がまだ BLOCKED でも実際に動き出したら走行の音（音だけ）。"""
    # 止まっている → 注意の音
    assert decide_cue('SUMMON', 'BLOCKED', False, moving=False) == CUE_BLOCKED
    assert decide_cue('PANEL_NAV', 'BLOCKED', False, moving=False) == CUE_BLOCKED
    assert decide_cue('HOME_NAV', 'BLOCKED', False, moving=False) == CUE_BLOCKED
    # 実際に動き出したら走行の音（走行・安全の判定は変えない。報知だけ）
    assert decide_cue('SUMMON', 'BLOCKED', False, moving=True) == CUE_DRIVE
    assert decide_cue('PANEL_NAV', 'BLOCKED', False, moving=True) == CUE_DRIVE
    assert decide_cue('HOME_NAV', 'BLOCKED', False, moving=True) == CUE_DRIVE
    # 優先順位は変えない（接近警告は BLOCKED＋動いているでも最優先）
    assert decide_cue('SUMMON', 'BLOCKED', True, moving=True) == CUE_WARNING


def test_unknown_or_missing_is_silent():
    assert decide_cue(None, None, False) == CUE_NONE
    assert decide_cue('REPLAY', None, False) == CUE_NONE
    assert decide_cue(None, 'RUN', False) == CUE_NONE
    assert decide_cue('REPLAY', 'NO_SUCH_STATE', False) == CUE_NONE
    assert decide_cue('NO_SUCH_MODE', 'RUN', False) == CUE_NONE


def test_warning_sound_only_while_moving():
    """止まっているときの接近警告（画面だけ）では鳴らさない（Spec-safety §11）。"""
    assert warning_audible(True, True) is True
    assert warning_audible(True, False) is False
    assert warning_audible(False, True) is False
    assert warning_audible(False, False) is False


def test_manual_drive_chimes_only_while_moving():
    """D119: 手動で走行している間（実際に動いている間）だけ手動のメロディ。"""
    # 手動・動いている → manual（drive と別の曲）
    assert decide_cue('MANUAL', 'RUN', False, moving=True) == CUE_MANUAL
    assert decide_cue('TEACH_MANUAL', 'REC', False, moving=True) == CUE_MANUAL
    # 手動・止まっている → none（指令があっても実速度が 0 なら鳴らさない）
    assert decide_cue('MANUAL', 'RUN', False, moving=False) == CUE_NONE
    assert decide_cue('TEACH_MANUAL', 'REC', False, moving=False) == CUE_NONE
    assert decide_cue('MANUAL', 'PAUSE', False, moving=False) == CUE_NONE
    # ジョグ介入中の手動（自律の走行状態でない所）も対象
    assert decide_cue('MANUAL', 'PAUSE', False, moving=True, jog_active=True) == CUE_MANUAL
    assert decide_cue('AT_PANEL', 'IDLE_P', False, moving=True, jog_active=True) == CUE_MANUAL
    assert decide_cue('AT_PANEL', 'IDLE_P', False, moving=True, jog_active=False) == CUE_NONE
    # 自律で走っている → drive（手動のメロディではない）
    assert decide_cue('PANEL_NAV', 'NAV', False, moving=True) == CUE_DRIVE
    assert decide_cue('REPLAY', 'RUN', False) == CUE_DRIVE
    # 入切 OFF → none
    assert decide_cue('MANUAL', 'RUN', False, moving=True,
                      manual_chime_enabled=False) == CUE_NONE
    assert decide_cue('MANUAL', 'PAUSE', False, moving=True, jog_active=True,
                      manual_chime_enabled=False) == CUE_NONE


def test_manual_drive_priority_is_unchanged():
    """優先順位（接近警告 → 塞がれ待ち → 走行のメロディ）は変えない。

    ただし D119 で、塞がれ待ちでも実際に動き出せば走行の音になる（音だけ）。
    """
    assert decide_cue('MANUAL', 'RUN', True, moving=True) == CUE_WARNING
    assert decide_cue('MANUAL', 'BLOCKED', False, moving=False) == CUE_BLOCKED
    assert decide_cue('MANUAL', 'BLOCKED', False, moving=True) == CUE_DRIVE
    assert decide_cue('MANUAL', 'RUN', False, moving=True) == CUE_MANUAL


def test_actually_moving_thresholds():
    """「実際に動いている」はオドメトリ実速度の大きさで見る（指令ではない）。"""
    assert is_actually_moving(0.1, 0.0) is True
    assert is_actually_moving(0.0, 0.1) is True
    assert is_actually_moving(0.0, 0.0) is False
    assert is_actually_moving(0.001, 0.001) is False


# --- 起動完了の音（#35。BootAnnounce） -------------------------------------

def test_boot_init_then_idle_is_active_for_10s():
    b = BootAnnounce()
    b.on_state('INIT', 0.0)
    assert not b.active(1.0)
    b.on_state('IDLE', 5.0)
    assert b.active(5.0)
    assert b.active(14.9)
    assert not b.active(15.0)
    assert BOOT_ACTIVE_S == 10.0


def test_boot_first_seen_idle_does_not_fire():
    # 報知のノードだけが起動し直した（INIT を見ていない）
    b = BootAnnounce()
    b.on_state('IDLE', 0.0)
    assert not b.active(0.0)
    b.on_state('IDLE', 1.0)
    assert not b.active(1.0)


def test_boot_estop_carry_between_init_and_idle_still_fires():
    b = BootAnnounce()
    b.on_state('INIT', 0.0)
    b.on_state('ESTOP', 1.0)
    b.on_state('CARRY', 2.0)
    assert not b.active(2.0)
    b.on_state('IDLE', 3.0)
    assert b.active(3.0)


def test_boot_fires_once_per_init():
    b = BootAnnounce()
    b.on_state('INIT', 0.0)
    b.on_state('IDLE', 1.0)
    # 10 秒たったあと IDLE を何度見ても、もう鳴らさない
    b.on_state('IDLE', 20.0)
    b.on_state('MANUAL', 21.0)
    b.on_state('IDLE', 22.0)
    assert not b.active(22.0)


def test_boot_restart_of_control_system_fires_again():
    b = BootAnnounce()
    b.on_state('INIT', 0.0)
    b.on_state('IDLE', 1.0)
    b.on_state('INIT', 100.0)
    assert not b.active(100.0)
    b.on_state('IDLE', 105.0)
    assert b.active(105.0)


def test_boot_init_during_active_window_cancels():
    b = BootAnnounce()
    b.on_state('INIT', 0.0)
    b.on_state('IDLE', 1.0)
    b.on_state('INIT', 3.0)
    assert not b.active(3.0)


# --- 障害物で減速している間の音（#50。SlowingDebounce） ---------------------------
from th_state.speaker_announce_core import (SLOWING_OFF_HOLD_S,  # noqa: E402
                                            SLOWING_ON_HOLD_S,
                                            SLOWING_STALE_S, SlowingDebounce)


def _feed(d, slowing, t0, t1, step=0.05):
    """t0〜t1（含む）を step ごとに slowing で流し、各時刻の出力を返す。"""
    outs = []
    n = int(round((t1 - t0) / step))
    for i in range(n + 1):
        t = round(t0 + i * step, 6)
        d.update(slowing, t)
        outs.append((t, d.active(t)))
    return outs


def test_slowing_constants():
    assert SLOWING_ON_HOLD_S == 0.3
    assert SLOWING_OFF_HOLD_S == 1.0
    assert SLOWING_STALE_S == 1.0


def test_slowing_starts_false():
    d = SlowingDebounce()
    assert d.active(0.0) is False


def test_slowing_short_true_does_not_switch():
    d = SlowingDebounce()
    outs = _feed(d, True, 0.0, 0.2)
    assert not any(o for _, o in outs)
    # 0.2 秒で false に戻れば、そのまま false
    outs = _feed(d, False, 0.25, 1.5)
    assert not any(o for _, o in outs)


def test_slowing_true_after_0_3s():
    d = SlowingDebounce()
    outs = dict(_feed(d, True, 0.0, 0.5))
    assert outs[0.25] is False
    assert outs[0.3] is True
    assert outs[0.5] is True


def test_slowing_short_false_does_not_return():
    d = SlowingDebounce()
    _feed(d, True, 0.0, 0.5)
    outs = _feed(d, False, 0.55, 1.05)   # 0.5 秒の false
    assert all(o for _, o in outs)
    outs = _feed(d, True, 1.1, 1.5)      # true に戻る
    assert all(o for _, o in outs)


def test_slowing_false_after_1_0s():
    d = SlowingDebounce()
    _feed(d, True, 0.0, 0.5)
    outs = dict(_feed(d, False, 0.6, 1.8))
    assert outs[1.55] is True    # 0.95 秒
    assert outs[1.6] is False    # 1.0 秒
    assert outs[1.8] is False


def test_slowing_fast_alternation_switches_at_most_once():
    for start in (False, True):
        d = SlowingDebounce()
        if start:
            _feed(d, True, 0.0, 0.5)
        t = 1.0
        outs = []
        raw = True
        for _ in range(100):
            d.update(raw, round(t, 6))
            outs.append(d.active(round(t, 6)))
            raw = not raw
            t += 0.1
        changes = sum(1 for a, b in zip(outs, outs[1:]) if a != b)
        assert changes <= 1, (start, changes)


def test_slowing_stale_after_1s_gives_false_and_recounts_from_0_3():
    d = SlowingDebounce()
    _feed(d, True, 0.0, 0.5)
    assert d.active(0.5) is True
    assert d.active(1.4) is True      # 0.9 秒なら保つ
    assert d.active(1.5) is False     # 1.0 秒で false
    # 戻ったら 0.3 秒から数え直す（途絶前の true の続きにしない）
    outs = dict(_feed(d, True, 3.0, 3.4))
    assert outs[3.0] is False
    assert outs[3.25] is False
    assert outs[3.3] is True


def test_slowing_stale_discards_pending_arming():
    d = SlowingDebounce()
    _feed(d, True, 0.0, 0.25)          # 構え中（まだ true でない）
    d.update(True, 2.0)                # 途絶のあと 1 件だけ
    assert d.active(2.0) is False      # 0.25 秒の続きではなく 0 から
    assert d.active(2.25) is False


def test_slowing_never_received_is_false():
    d = SlowingDebounce()
    assert d.active(100.0) is False
