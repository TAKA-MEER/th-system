"""Nav2 の起動が途中で止まったかの判断（#95。純コア）"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'th_state'))

from th_state.nav2_startup_core import (  # noqa: E402
    ACTIVATE, CONFIGURE, DONE, GIVE_UP, WAIT, StartupWatch)

NAMES = ['a', 'b', 'c']


def _states(*ids):
    return dict(zip(NAMES, ids))


def test_all_active_is_done():
    assert StartupWatch(NAMES).step(_states(3, 3, 3), 0.0) == DONE


def test_normal_startup_is_left_alone():
    w = StartupWatch(NAMES, 20.0)
    for now, ids in ((0, (1, 1, 1)), (19, (2, 1, 1)), (38, (2, 2, 1)), (57, (2, 2, 2)), (76, (3, 2, 2))):
        assert w.step(_states(*ids), now) == WAIT


def test_stall_takes_over_configures_first_then_activates():
    """#95 の実際の並び: 返事が失われ、最後のノードが未設定のまま"""
    w = StartupWatch(NAMES, 20.0)
    assert w.step(_states(2, 2, 1), 0) == WAIT
    assert w.step(_states(2, 2, 1), 19.9) == WAIT
    assert w.step(_states(2, 2, 1), 20) == ('c', CONFIGURE)
    # 引き継いだあとは、進むたびに待たずに次へ
    assert w.step(_states(2, 2, 2), 21) == ('a', ACTIVATE)
    assert w.step(_states(3, 2, 2), 22) == ('b', ACTIVATE)
    assert w.step(_states(3, 3, 2), 23) == ('c', ACTIVATE)
    assert w.step(_states(3, 3, 3), 24) == DONE


def test_failed_transition_is_retried_after_the_wait():
    w = StartupWatch(NAMES, 20.0)
    w.step(_states(2, 2, 2), 0)
    assert w.step(_states(2, 2, 2), 20) == ('a', ACTIVATE)
    assert w.step(_states(2, 2, 2), 21) == WAIT
    assert w.step(_states(2, 2, 2), 40) == ('a', ACTIVATE)


def test_no_reply_or_transitioning_is_not_a_stall():
    """TF を待つ activate は長くかかる。その間に割り込まない"""
    for busy in (None, 13):
        w = StartupWatch(NAMES, 20.0)
        w.step(_states(2, 2, 2), 0)
        assert w.step(_states(busy, 2, 2), 100) == WAIT
        assert w.step(_states(2, 2, 2), 101) == WAIT
        assert w.step(_states(2, 2, 2), 120) == WAIT


def test_finalized_gives_up():
    assert StartupWatch(NAMES).step(_states(3, 4, 3), 0) == GIVE_UP
