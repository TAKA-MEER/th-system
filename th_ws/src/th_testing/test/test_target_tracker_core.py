"""test_target_tracker_core.py — 追従の対象が別の物に乗り移らないこと（純コア。ROS 不要）

Spec-transit §1.2「別の物に乗り移らない」・DetailedDesign-transit §1.6.1。
実機（2026-12-17・12-23）の「検出が抜けた隙に誤検知へ移り、また戻る」を合成して縛る。
_OldNearest は従来の照合（直前の位置から 1.10 m・抜けている間は毎秒 0.5 m ずつ拡大・
一番近い候補）の写し。同じ場面で従来方式が乗り移ることを確かめ、場面が甘くないことを示す。
"""
import math
import os
import random
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', 'th_perception', 'scripts'))
from target_tracker_core import TargetTracker, TrackerParams  # noqa: E402

DT = 0.25  # 実機の検出周期（中央値 0.25 s）


class _OldNearest:
    def __init__(self, xy):
        self.xy, self.miss = xy, 0.0

    def update(self, pts):
        gate = min(3.0, 1.10 + 0.5 * self.miss)
        near = [(math.dist(p, self.xy), i) for i, p in enumerate(pts)]
        near = [n for n in near if n[0] < gate]
        if not near:
            self.miss += DT
            return -1
        self.miss = 0.0
        self.xy = pts[min(near)[1]]
        return min(near)[1]


def _scene(seed, miss, n_false, flicker=0.6, steps=160, speed=0.8):
    """人が歩き、道のそばに点いたり消えたりする誤検知がある。

    返り値は [(t, 点の一覧, 人の添字 or -1, 人の本当の位置)]。人の検出には 5 cm の揺れ。
    最初の 1 秒は人が必ず見える。
    """
    rng = random.Random(seed)
    path = [(speed * DT * k, 0.6 * math.sin(0.25 * speed * DT * k)) for k in range(steps)]
    false = []
    for _ in range(n_false):
        x, y = path[rng.randrange(12, steps)]
        side = rng.choice((-1, 1))
        false.append((x + rng.uniform(-0.2, 0.2), y + side * rng.uniform(0.55, 1.0)))
    out = []
    for k, p in enumerate(path):
        pts = [((fx + rng.gauss(0, 0.03), fy + rng.gauss(0, 0.03)), False)
               for fx, fy in false if rng.random() < flicker]
        if k < 5 or rng.random() >= miss:
            pts.append(((p[0] + rng.gauss(0, 0.05), p[1] + rng.gauss(0, 0.05)), True))
        rng.shuffle(pts)
        idx = next((i for i, q in enumerate(pts) if q[1]), -1)
        out.append((k * DT, [q[0] for q in pts], idx, p))
    return out


def _run_new(scene):
    tr = TargetTracker(TrackerParams())
    wrong = seen = 0
    for k, (t, pts, idx, _true) in enumerate(scene):
        r = tr.update(t, pts)
        if k == 0:
            assert tr.select(pts[idx])
            continue
        if r.index >= 0:
            seen += r.index == idx
            wrong += r.index != idx
    return wrong, seen


def _run_old(scene):
    tr = _OldNearest(scene[0][1][scene[0][2]])
    return sum(1 for _t, pts, idx, _p in scene[1:]
               if (lambda i: i >= 0 and i != idx)(tr.update(pts)))


SEEDS = range(30)


def test_does_not_hop_to_false_detections():
    scenes = [_scene(s, miss=0.15, n_false=12) for s in SEEDS]
    old = sum(_run_old(s) for s in scenes)
    res = [_run_new(s) for s in scenes]
    new = sum(w for w, _ in res)
    visible = sum(1 for s in scenes for f in s[1:] if f[2] >= 0)
    assert old >= 100, '場面が甘い（従来方式でも乗り移らない）'
    assert new <= old * 0.05, (new, old)
    # 乗り移らない代わりに本人まで捨てていないこと。
    assert sum(k for _, k in res) >= visible * 0.90


def test_no_false_detections_tracks_every_visible_frame():
    for s in SEEDS:
        scene = _scene(s, miss=0.15, n_false=0)
        wrong, seen = _run_new(scene)
        assert wrong == 0
        assert seen == sum(1 for f in scene[1:] if f[2] >= 0)


def _steady(tr, pts, t0=0.0, n=6):
    for k in range(n):
        r = tr.update(t0 + k * DT, pts)
    return t0 + (n - 1) * DT, r


def test_known_other_object_is_never_taken_while_target_is_missing():
    tr = TargetTracker(TrackerParams())
    person, chair = (2.0, 0.0), (2.0, 0.6)
    t, _ = _steady(tr, [person, chair])
    assert tr.select(person)
    for k in range(1, 6):
        r = tr.update(t + k * DT, [chair])
        assert r.index == -1 and not r.visible and r.has_target
    r = tr.update(t + 6 * DT, [chair, person])
    assert r.index == 1 and r.visible


def test_flickering_object_is_remembered():
    tr = TargetTracker(TrackerParams())
    person, chair = (2.0, 0.0), (2.0, 0.6)
    t, _ = _steady(tr, [person, chair])
    tr.select(person)
    for k in range(1, 9):                       # 椅子が 2 秒消える
        assert tr.update(t + k * DT, [person]).index == 0
    assert tr.update(t + 9 * DT, [chair]).index == -1


def test_unreachable_jump_is_rejected():
    tr = TargetTracker(TrackerParams())
    t, _ = _steady(tr, [(2.0, 0.0)])
    tr.select((2.0, 0.0))
    assert tr.update(t + DT, [(2.0, 1.05)]).index == -1   # 0.25 s で 1.05 m


def test_brief_miss_recovers_walking_person():
    tr = TargetTracker(TrackerParams())
    v = 1.0
    for k in range(8):
        tr.update(k * DT, [(v * k * DT, 0.0)])
        if k == 0:
            tr.select((0.0, 0.0))
    for k in (8, 9, 10):
        r = tr.update(k * DT, [])
        assert r.has_target and not r.visible and r.index == -1
    assert tr.update(11 * DT, [(v * 11 * DT, 0.0)]).index == 0


def test_two_new_candidates_after_miss_is_undecided():
    tr = TargetTracker(TrackerParams())
    t, _ = _steady(tr, [(2.0, 0.0)])
    tr.select((2.0, 0.0))
    tr.update(t + DT, [])
    r = tr.update(t + 2 * DT, [(2.0, 0.25), (2.0, -0.25)])
    assert r.index == -1 and r.has_target


def test_select_needs_exactly_the_pressed_candidate():
    tr = TargetTracker(TrackerParams())
    tr.update(0.0, [(1.0, 0.0), (3.0, 0.0)])
    assert not tr.select((5.0, 5.0))
    assert not tr.has_target
    assert tr.select((3.02, 0.0))
    assert tr.update(DT, [(1.0, 0.0), (3.0, 0.0)]).index == 1
    assert tr.select((1.0, 0.0))                 # 選び直し
    assert tr.update(2 * DT, [(1.0, 0.0), (3.0, 0.0)]).index == 0


def test_clear_drops_target_until_selected_again():
    tr = TargetTracker(TrackerParams())
    tr.update(0.0, [(1.0, 0.0)])
    tr.select((1.0, 0.0))
    tr.clear()
    r = tr.update(DT, [(1.0, 0.0)])
    assert r.index == -1 and not r.has_target


@pytest.mark.parametrize('bad', [(math.nan, 0.0), (0.0, math.inf)])
def test_bad_points_are_ignored_and_indices_kept(bad):
    tr = TargetTracker(TrackerParams())
    tr.update(0.0, [(1.0, 0.0)])
    tr.select((1.0, 0.0))
    assert tr.update(DT, [bad, (1.0, 0.0)]).index == 1


def test_time_going_backwards_does_not_move_target():
    tr = TargetTracker(TrackerParams())
    t, _ = _steady(tr, [(1.0, 0.0)])
    tr.select((1.0, 0.0))
    assert tr.update(t - 1.0, [(1.4, 0.0)]).index == -1
    assert tr.update(t + DT, [(1.0, 0.0)]).index == 0


def test_one_shot_noise_does_not_steal_the_person():
    """1 回だけ出たノイズの跡が、次に来た本人の検出を横取りしない。"""
    tr = TargetTracker(TrackerParams())
    t, _ = _steady(tr, [(2.0, 0.0)])
    tr.select((2.0, 0.0))
    assert tr.update(t + DT, [(2.0, 0.0), (2.3, 0.0)]).index == 0
    r = tr.update(t + 2 * DT, [(2.25, 0.0)])      # 本人が歩いた先がノイズの跡に近い
    assert r.index == 0


def test_undecided_resolves_when_only_one_remains():
    """迷った候補の片方が消えたら、残った方を同じ人として続ける。"""
    tr = TargetTracker(TrackerParams())
    t, _ = _steady(tr, [(2.0, 0.0)])
    tr.select((2.0, 0.0))
    tr.update(t + DT, [])
    for k in (2, 3):
        assert tr.update(t + k * DT, [(2.0, 0.25), (2.0, -0.25)]).index == -1
    assert tr.update(t + 4 * DT, [(2.0, 0.25)]).index == 0


def test_reselect_makes_the_previous_target_another_object():
    tr = TargetTracker(TrackerParams())
    a, b = (2.0, 0.0), (2.0, 0.6)
    t, _ = _steady(tr, [a, b])
    tr.select(a)
    tr.update(t + DT, [a, b])
    assert tr.select(b)
    assert tr.update(t + 2 * DT, [a]).index == -1


def test_result_xy_is_smoothed_position():
    tr = TargetTracker(TrackerParams())
    _t, _ = _steady(tr, [(2.0, 0.0)])
    tr.select((2.0, 0.0))
    r = tr.update(_t + DT, [(2.0, 0.2)])
    assert 0.0 < r.xy[1] < 0.2


def test_unseen_still_object_does_not_absorb_the_passing_person():
    """点いたり消えたりする物の横を本人が通っても、本人の検出を物の跡に渡さない。"""
    tr = TargetTracker(TrackerParams())
    person, chair = (0.0, 0.0), (1.5, 0.45)
    t, _ = _steady(tr, [person, chair])
    tr.select(person)
    # 椅子は見えなくなり、本人は 1 回抜けてから、急に速く歩いて椅子の横に出る
    for k in range(1, 6):
        assert tr.update(t + k * DT, [(0.14 * k, 0.0)]).index == 0
    tr.update(t + 6 * DT, [])
    assert tr.update(t + 7 * DT, [(1.35, 0.05)]).index == 0


def test_moving_other_person_is_followed_as_another_object():
    """横切る別の人は動いている物として追い、対象が抜けた隙にも対象にしない。"""
    tr = TargetTracker(TrackerParams())
    tr.update(0.0, [(2.0, 0.0), (2.0, 2.0)])
    tr.select((2.0, 0.0))
    for k in range(1, 13):
        other = (2.0, 2.0 - 0.25 * k)
        pts = [other] if k in (7, 8, 9) else [other, (2.0, 0.0)]
        r = tr.update(k * DT, pts)
        assert r.index == (-1 if k in (7, 8, 9) else 1), k
