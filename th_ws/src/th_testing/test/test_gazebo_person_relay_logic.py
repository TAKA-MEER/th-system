"""
test_gazebo_person_relay_logic.py
=====================================
gazebo_person_relay_core の lost_edge_step の単体テスト。ROS2 なしで実行可能。

縛るのは person_tracker_bridge と同じ意味のedge判定:
  起動直後から見えない→出さない／見えて→見えない→1回／
  見えないまま→増えない／また見えて→また見えない→2回目。
"""
import re
from pathlib import Path

from gazebo_person_relay_core import (
    LostEdgeState, UNDERGROUND_Z_MAX_M, is_actor_underground, lost_edge_step,
)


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


class TestActorUnderground:
    def test_below_floor_is_underground(self):
        assert is_actor_underground(-5.0) is True
        assert is_actor_underground(UNDERGROUND_Z_MAX_M) is True
        assert is_actor_underground(-0.51) is True

    def test_on_or_above_floor_is_not_underground(self):
        assert is_actor_underground(0.0) is False
        assert is_actor_underground(0.9) is False
        assert is_actor_underground(-0.49) is False

    def test_non_finite_or_invalid_is_not_underground(self):
        assert is_actor_underground(float('nan')) is False
        assert is_actor_underground(float('inf')) is False
        assert is_actor_underground(None) is False
        assert is_actor_underground('x') is False


def _method_body(source, name):
    match = re.search(
        rf'^    def {re.escape(name)}\(.*?(?=^    def |\Z)',
        source, re.MULTILINE | re.DOTALL)
    assert match is not None, f'メソッド {name} が見つからない'
    return match.group(0)


class TestRelayUndergroundWiring:
    def test_every_pose_source_and_publish_uses_underground_check(self):
        relay = (Path(__file__).resolve().parents[2]
                 / 'th_perception' / 'scripts' / 'gazebo_person_relay.py')
        source = relay.read_text(encoding='utf-8')
        for name in ('_on_entity_state', '_cb_model_states', '_cb_link_states'):
            body = _method_body(source, name)
            assert 'is_actor_underground(' in body, name
            assert '_actor_underground = True' in body, name
            assert '_actor_underground = False' in body, name
        publish = _method_body(source, '_publish')
        assert re.search(r'is_lost\s*=\s*\(\s*self\._actor_underground\s+or',
                         publish), 'is_lost に床下フラグが入っていない'
