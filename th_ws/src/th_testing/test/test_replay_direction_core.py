"""test_replay_direction_core.py — D130 の向きの判断（純コア。ROS 不要）。"""
import math

import pytest

import conftest  # noqa: F401  (th_planning を import path に足す)

from th_planning.replay_direction_core import (
    END, START, EndResult, choose_end, correction_accepts, decide_reverse,
    end_side, flipped_index, near_ends,
)
from th_planning.route_replay_core import reverse_points

NEAR = 1.0
MARGIN = 0.10


def line(n=11, step=0.5):
    return [(i * step, 0.0, 0.0) for i in range(n)]


def loop():
    pts = []
    for i in range(0, 41):
        a = 2 * math.pi * i / 40
        pts.append((2.0 * math.sin(a), 2.0 - 2.0 * math.cos(a), a))
    return pts


def out_and_back():
    go = line(7)
    return go + [(x, 0.05, math.pi) for (x, _y, _t) in reversed(go)]


@pytest.mark.parametrize("points,expected", [
    (line(), False),
    (line(3), True),           # ちょうど 1.0 m は近い
    (line(4), False),          # 1.5 m
    (line(2), True),           # 0.5 m のごく短い経路
    (loop(), True),
    (out_and_back(), True),
    ([(0.0, 0.0, 0.0)], True),
])
def test_near_ends(points, expected):
    assert near_ends(points, NEAR) is expected


@pytest.mark.parametrize("pose,side,reverse", [
    ((0.0, 0.3, 0.0), START, False),
    ((5.0, -0.3, 1.0), END, True),
    ((2.5, 0.0, 0.0), "", False),   # 途中は「終点へ」
    ((6.5, 0.0, 0.0), "", False),   # 端から遠い
    (None, "", False),
])
def test_end_side_and_reverse(pose, side, reverse):
    assert end_side(line(), pose, NEAR) == side
    assert decide_reverse(line(), pose, NEAR) is reverse


def test_end_side_of_short_route_takes_nearer_end():
    pts = line(4)   # 0〜1.5 m。両方の 1 m 以内に入る
    assert end_side(pts, (0.6, 0.0, 0.0), NEAR) == START
    assert end_side(pts, (0.9, 0.0, 0.0), NEAR) == END


@pytest.mark.parametrize("points", [loop(), out_and_back()])
def test_near_ends_route_never_judges_an_end(points):
    assert end_side(points, (0.0, 0.0, 0.0), NEAR) == ""
    assert decide_reverse(points, (points[-1][0], points[-1][1], 0.0), NEAR) is False


def res(side, s, quality="high", pose=None, on_route=True):
    if pose is None:
        pose = (0.0, 0.0, 0.0) if side == START else (5.0, 0.0, 0.0)
    return EndResult(side, s, 0.4, quality, pose, pose, on_route)


def test_choose_higher_score():
    c = choose_end([res(START, 0.75), res(END, 0.95)], NEAR, MARGIN)
    assert c.result.side == END and c.quality == "high" and not c.ambiguous


def test_choose_close_scores_is_ambiguous_and_takes_higher():
    c = choose_end([res(START, 0.90), res(END, 0.95)], NEAR, MARGIN)
    assert c.result.side == END and c.ambiguous


def test_margin_is_exclusive():
    c = choose_end([res(START, 0.75), res(END, 0.875)], NEAR, 0.125)
    assert not c.ambiguous


def test_same_place_is_not_ambiguous():
    a = res(START, 0.95, pose=(2.5, 0.0, 0.0))
    b = res(END, 0.95, pose=(2.6, 0.0, 0.0))
    assert not choose_end([a, b], NEAR, MARGIN).ambiguous


def test_only_one_passes():
    for quality in ("low", "failed"):
        c = choose_end([res(START, 0.99, quality), res(END, 0.8)], NEAR, MARGIN)
        assert c.result.side == END
    # m の不足で不成立の側が高い一致度なら、注意を出す（似た場所がある）
    assert choose_end([res(START, 0.99, "failed"), res(END, 0.8)],
                      NEAR, MARGIN).ambiguous
    assert not choose_end([res(START, 0.3, "low"), res(END, 0.8)],
                          NEAR, MARGIN).ambiguous


@pytest.mark.parametrize("a,b,quality", [
    ("low", "low", "low"), ("failed", "low", "low"), ("failed", "failed", "failed"),
])
def test_neither_passes(a, b, quality):
    c = choose_end([res(START, 0.4, a), res(END, 0.5, b)], NEAR, MARGIN)
    assert c.result is None and c.quality == quality


def test_better_off_route_match_is_not_replaced_by_weaker_on_route_one():
    # 経路の外の姿勢がよく合うのに、弱く合う経路の上の場所へ乗り換えない。
    c = choose_end([res(START, 0.76, on_route=True), res(END, 0.93, on_route=False)],
                   NEAR, MARGIN)
    assert c.result is None and c.quality == "off_route" and c.s == 0.93
    # 経路の上が上回れば採る。
    c = choose_end([res(START, 0.93), res(END, 0.8, on_route=False)], NEAR, MARGIN)
    assert c.result.side == START
    c = choose_end([res(START, 0.99, on_route=False)], NEAR, MARGIN)
    assert c.result is None and c.quality == "off_route"


def test_no_results():
    assert choose_end([], NEAR, MARGIN).quality == "failed"


def test_flip_index_mid_run():
    """区間 3→4 を走っていた → 反転後も同じ区間（添字 n-2-3）から。"""
    pts = line()                       # 11 点
    new = reverse_points(pts)
    i = flipped_index(new, 3, (1.7, 0.0, 0.0), False, NEAR)
    assert i == 11 - 2 - 3
    assert new[i][0] == pytest.approx(pts[4][0])
    assert new[i + 1][0] == pytest.approx(pts[3][0])


def test_flip_index_after_arrival_starts_at_zero():
    new = reverse_points(line())
    assert flipped_index(new, 10, (5.0, 0.0, 0.0), True, NEAR) == 0
    assert flipped_index(new, 9, (5.0, 0.0, 0.0), True, NEAR) == 0


def test_flip_index_on_folded_route_keeps_the_leg():
    """行って戻る経路の行き（添字 2）で引き返す: 帰りの区間へ移さない。"""
    pts = out_and_back()               # 14 点。行き 0〜6、帰り 7〜13
    new = reverse_points(pts)
    i = flipped_index(new, 2, (1.2, 0.0, 0.0), False, NEAR)
    assert i == 14 - 2 - 2
    assert new[i + 1][0] == pytest.approx(pts[2][0])
    assert new[i + 1][1] == pytest.approx(0.0)


def test_flip_index_fresh_loop_at_start_does_not_jump_to_the_end():
    new = reverse_points(loop())
    assert flipped_index(new, 0, (0.0, 0.0, 0.0), True, NEAR) == 0
    # 走っている途中なら同じ区間へ写す
    assert flipped_index(new, 0, (0.0, 0.0, 0.0), False, NEAR) == len(new) - 2


def test_correction_accepts_only_a_different_place():
    assert correction_accepts((0.0, 0.0, 0.0), (5.0, 0.0, 0.0), NEAR)
    assert not correction_accepts((5.2, 0.0, 3.0), (5.0, 0.0, 0.0), NEAR)
    assert not correction_accepts(None, (5.0, 0.0, 0.0), NEAR)
