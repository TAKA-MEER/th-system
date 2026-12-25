"""test_depth_camera_lost_fsm.py — デプスカメラの途絶で自律系だけ一時停止する（SM-3.1.1-20）。ROS 不要。"""
import pytest

from test_state_core import _mk_ctx

PAUSES = {
    ('FOLLOW', 'RUN'), ('TEACH_FOLLOW', 'REC'), ('REPLAY', 'RUN'), ('PREP', 'RETURN'),
    ('PANEL_NAV', 'NAV'), ('PANEL_NAV', 'ALIGN'), ('PANEL_NAV', 'BLOCKED'),
    ('SUMMON', 'NAV'), ('SUMMON', 'ALIGN'), ('SUMMON', 'BLOCKED'),
    ('HOME_NAV', 'NAV'), ('HOME_NAV', 'BLOCKED'),
    ('AUTO_MEASURE', 'NAV'), ('AUTO_MEASURE', 'ALIGN'), ('AUTO_MEASURE', 'BLOCKED'), ('AUTO_MEASURE', 'ADJUST'),
}


@pytest.mark.rule('C-17')
def test_only_autonomous_driving_pauses(state_core_bundle):
    from th_state.state_core import MODE_STATES
    core, _, _, _ = state_core_bundle
    for mode, states in MODE_STATES.items():
        for state in states:
            for jog in (False, True):
                d = core.step(mode, state, 'sys.depth_camera_lost', _mk_ctx(flags={'jog_active': jog}))
                if (mode, state) in PAUSES:
                    assert d.accepted and (d.to_mode, d.to_state) == (mode, 'PAUSE'), (mode, state)
                    assert d.rule_id == 'C-17'
                    assert [e.args.get('id') for e in d.effects if e.name == 'open_window'] == ['W-1']
                else:
                    assert not d.accepted and (d.to_mode, d.to_state) == (mode, state), (mode, state, jog)


def test_resume_works_while_the_camera_is_still_lost(state_core_bundle):
    """フォルトではないので、途絶えたままでも普段の操作で再開できる。"""
    core, _, _, _ = state_core_bundle
    d = core.step('HOME_NAV', 'PAUSE', 'ui.resume_yes', _mk_ctx())
    assert d.accepted and (d.to_mode, d.to_state) == ('HOME_NAV', 'NAV')
