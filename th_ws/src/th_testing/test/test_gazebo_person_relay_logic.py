"""
test_gazebo_person_relay_logic.py
=====================================
gazebo_person_relay_core の lost_edge_step の単体テスト。ROS2 なしで実行可能。

縛るのは person_tracker_bridge と同じ意味のedge判定:
  起動直後から見えない→出さない／見えて→見えない→1回／
  見えないまま→増えない／また見えて→また見えない→2回目。
"""
from gazebo_person_relay_core import LostEdgeState, lost_edge_step


def _run(sequence):
    state = LostEdgeState()
    emitted = []
    for is_lost in sequence:
        state, should_emit = lost_edge_step(state, is_lost)
        emitted.append(should_emit)
    return emitted


class TestLostEdgeStep:
    def test_never_visible_from_startup_does_not_emit(self):
        assert _run([True, True, True]) == [False, False, False]

    def test_visible_then_lost_emits_once(self):
        assert _run([False, True]) == [False, True]

    def test_staying_lost_does_not_repeat(self):
        assert _run([False, True, True, True]) == [False, True, False, False]

    def test_visible_again_then_lost_emits_second_time(self):
        assert _run([False, True, False, True]) == [False, True, False, True]

    def test_startup_lost_then_visible_then_lost_emits_once(self):
        # 起動直後の見えないだけでは出さず、見えてからの見失いだけ出す。
        assert _run([True, True, False, True, True]) == \
            [False, False, False, True, False]

    def test_staying_visible_never_emits(self):
        assert _run([False, False, False]) == [False, False, False]
