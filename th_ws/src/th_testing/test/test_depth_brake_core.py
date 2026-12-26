"""test_depth_brake_core.py — カメラだけが見つけた障害物の警告（DC-5）の純コア。numpy が要る。

仕様: docs/plan/detailed/DetailedDesign-depthcamera.md §7
"""
import math
import os
import re
import sys

import numpy as np
import pytest

_SRC = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
sys.path.insert(0, os.path.join(_SRC, 'th_perception'))
from th_perception.depth_brake_core import BrakeJudge, BrakeParams, EventLog, nearest  # noqa: E402
from th_perception.depth_map_core import VoxelMap  # noqa: E402

P = BrakeParams(floor_m=.575, band_m=.115, accel=1.0, cone_fwd=.5, cone_rev=.6,
                min_points=3, body_length=.55, body_width=.55)
NONE3 = np.zeros((0, 3), np.float32)
INF = float('inf')


def at(x, y=0., n=5, z=.15):
    """(x, y) に縦に並んだ n 点。"""
    return np.array([(x, y, z + .05 * i) for i in range(n)], np.float32).reshape(-1, 3)


def judge(v, live=NONE3, rem=NONE3, lidar=INF, j=None):
    return (j or BrakeJudge(P)).update(v, live, rem, lidar)


# ── 一番近い点 ──────────────────────────────────────────
def test_nearest_is_the_third_point():
    pts = np.array([(.8, 0, .2), (.9, 0, .2), (1.0, 0, .2), (1.1, 0, .2)], np.float32)
    r = nearest(pts, 'forward', P)
    assert r.distance_m == pytest.approx(1.0, abs=1e-5)
    assert r.clearance_m == pytest.approx(1.0 - .275, abs=1e-5)
    assert tuple(r.point) == pytest.approx((1.0, 0, .2), abs=1e-5)
    assert nearest(pts[:2], 'forward', P) is None
    assert nearest(NONE3, 'forward', P) is None


def test_distance_is_horizontal():
    r = nearest(np.array([(.8, .3, z) for z in (.2, 1., 1.9)], np.float32), 'forward', P)
    assert r.distance_m == pytest.approx(math.hypot(.8, .3), abs=1e-5)


@pytest.mark.parametrize('ang,direction,hit', [
    (.45, 'forward', True), (-.45, 'forward', True), (.55, 'forward', False),
    (math.pi - .55, 'reverse', True), (-math.pi + .55, 'reverse', True),
    (math.pi - .65, 'reverse', False), (0., 'reverse', False), (math.pi, 'forward', False)])
def test_cone(ang, direction, hit):
    r = nearest(at(math.cos(ang), math.sin(ang)), direction, P)
    assert (r is not None) == hit


def test_points_inside_the_body_do_not_count():
    assert nearest(at(.2), 'forward', P) is None
    assert nearest(at(.30), 'forward', P) is not None
    # 角の近く。形は円ではなく四角
    assert nearest(at(.26, .1), 'forward', P) is None


def test_broken_points_do_not_count():
    bad = np.array([(np.nan, 0, .2), (.6, np.inf, .2), (.6, 0, .2), (.6, 0, .3)], np.float32)
    assert nearest(bad, 'forward', P) is None


# ── 判定 ────────────────────────────────────────────────
def test_slow_begins_where_the_limiter_would_begin():
    d = .575 + .5 ** 2 / 2                      # 0.5 m/s を許す距離
    a, b = judge(.5, at(d + .01)), judge(.5, at(d - .01))
    assert (a.state, b.state) == ('NONE', 'SLOW')
    assert b.allow_mps == pytest.approx(math.sqrt(2 * (d - .01 - .575)), abs=1e-4)
    assert (b.direction, b.source) == ('forward', 'live')
    assert judge(.3, at(d - .01)).state == 'NONE'         # 遅ければまだ


def test_stop_and_hysteresis():
    j = BrakeJudge(P)
    assert judge(.2, at(.56), j=j).state == 'STOP'
    assert judge(.2, at(.65), j=j).state == 'STOP'        # 0.69 まで離れない間は続く
    assert judge(.2, at(.70), j=j).state == 'NONE'
    assert judge(.2, at(.65), j=j).state == 'NONE'


def test_latch_does_not_leak_to_another_direction_or_after_stopping():
    j = BrakeJudge(P)
    judge(.2, at(.56), j=j)
    assert judge(-.2, at(-.65), j=j).state == 'NONE'
    judge(.2, at(.56), j=j)
    judge(0., at(.56), j=j)
    assert judge(.2, at(.65), j=j).state == 'NONE'


def test_not_moving_means_no_judgement():
    for v in (0., .005, -.005, float('nan')):
        r = judge(v, at(.4))
        assert (r.state, r.direction) == ('NONE', '')


def test_reverse_uses_what_was_remembered():
    r = judge(-.4, at(.5), at(-.56))
    assert (r.state, r.direction, r.source) == ('STOP', 'reverse', 'remembered')


def test_live_and_remembered_are_counted_apart():
    # 同じ物を両方で見ている。足すと 2 点 + 2 点で反応してしまう
    assert judge(.5, at(.56, n=2), at(.56, n=2)).state == 'NONE'
    r = judge(.5, at(1.0), at(.6))
    assert (r.source, r.distance_m) == ('remembered', pytest.approx(.6, abs=1e-5))
    assert judge(.5, at(.6), at(1.0)).source == 'live'


def test_things_the_lidar_also_sees_are_left_to_the_lidar():
    assert judge(.5, at(.60), lidar=.60).state == 'NONE'
    assert judge(.5, at(.60), lidar=.69).state == 'NONE'
    # LiDAR の距離は約 0.15 秒古い。0.5 m/s なら 7.5 cm 近くなっている（同じ壁で警告しない）
    assert judge(.5, at(.60), lidar=.77).state == 'NONE'
    assert judge(.5, at(.60), lidar=.78).state == 'SLOW'
    assert judge(-.5, NONE3, at(-.60), lidar=.77).state == 'NONE'
    assert judge(.1, at(.57), lidar=.69).state == 'STOP'             # 遅ければ差はほぼ 10 cm
    assert judge(.5, at(.60), lidar=.40).state == 'NONE'
    assert judge(.5, at(.60), lidar=float('nan')).state == 'SLOW'    # 分からなければ数える


def test_same_formula_as_the_limiter():
    # 値と式の元は obstacle_limiter。向こうが変わったら気づく
    src = open(os.path.join(_SRC, 'th_safety', 'src', 'obstacle_limiter_core.cpp'), encoding='utf-8').read()
    assert re.search(r'return std::sqrt\(2\.0 \* brake_accel_mps2 \* margin\);', src)
    assert 'nearest_m < p.obstacle_floor_distance_m;' in src
    assert 'nearest_m >= p.obstacle_floor_distance_m + p.hysteresis_band_m;' in src


# ── 1 回の警告にまとめる ───────────────────────────────
def run(log, seq, dt=.1, t0=100., info=None):
    """[(v, live, 秒)] を流し、書き出された行を返す。"""
    j, t, out = BrakeJudge(P), t0, []
    for v, live, sec in seq:
        for _ in range(round(sec / dt)):
            out += log.update(t, 1000. + t, judge(v, live, j=j), v, info or {})
            t += dt
    return out, t


def test_one_event_per_approach():
    log = EventLog(gap_s=.5)
    out, t = run(log, [(.5, NONE3, 1.), (.5, at(.68), .5), (.4, at(.56), .5), (.5, NONE3, 1.)],
                 info={'mode': 'MANUAL', 'auto_brake': True})
    assert len(out) == 1 and log.count == 1 and log.state == 'NONE'
    e = out[0]
    assert (e['state'], e['direction'], e['source'], e['mode'], e['auto_brake']) == (
        'STOP', 'forward', 'live', 'MANUAL', True)
    assert e['started_at'] == pytest.approx(1101., abs=.11)
    assert e['duration_s'] == pytest.approx(1.0, abs=.15)
    assert e['distance_m'] == pytest.approx(.56, abs=1e-3)
    assert e['point'] == pytest.approx([.56, 0., .25], abs=.11)
    assert e['speed_mps'] == pytest.approx(.5)              # いちばん速かったとき
    assert e['watched_s'] > 0 and e['watched_m'] > 0


def test_flicker_is_one_event():
    log = EventLog(gap_s=.5)
    seq = [(.5, at(.60), .2), (.5, NONE3, .3)] * 5
    out, t = run(log, seq)
    assert out == [] and log.count == 1 and log.state == 'SLOW'     # 途切れても帯は消さない
    assert len(log.flush(t)) == 1
    assert log.flush(t) == [] and log.state == 'NONE'


def test_worst_state_is_shown_only_while_it_lasts():
    log = EventLog(gap_s=.5)
    run(log, [(.5, at(.56), .3), (.6, at(.72), .3)])
    assert log.state == 'SLOW'                              # いまの強さ。記録には STOP が残る
    assert log.flush(200.)[0]['state'] == 'STOP'


def test_direction_change_makes_another_event():
    log = EventLog(gap_s=.5)
    out, t = run(log, [(.4, at(.56), .5), (-.4, at(-.56), .5)])
    out += log.flush(t)
    assert [e['direction'] for e in out] == ['forward', 'reverse'] and log.count == 2


def test_watched_counts_only_while_moving():
    log = EventLog(gap_s=.5)
    run(log, [(.5, NONE3, 2.), (0., NONE3, 5.), (-.5, NONE3, 2.)])
    assert log.watched_s == pytest.approx(4., abs=.25)
    assert log.watched_m == pytest.approx(2., abs=.13)


def test_watched_ignores_a_break():
    # カメラが途切れていた間は「見ていた」に入れない
    log, j = EventLog(gap_s=.5), BrakeJudge(P)
    log.update(0., 0., judge(.5, j=j), .5, {})
    log.update(60., 60., judge(.5, j=j), .5, {})
    assert log.watched_s <= 1.0


# ── 覚えた点を捨てる ───────────────────────────────────
def test_voxelmap_keep_near():
    m = VoxelMap()
    m.add_confirmed(np.array([(0., 0., .2), (2.9, 0., .2), (3.2, 0., .2), (0., -4., 1.)]))
    m.keep_near((0., 0.), 3.0)
    assert sorted(m.obstacles().points[:, 0].tolist()) == pytest.approx([0., 2.9], abs=1e-5)
    m.keep_near((3., 0.), 3.05)
    assert len(m.obstacles().points) == 2
    m.keep_near((50., 0.), 3.0)
    assert len(m.obstacles().points) == 0
    m.keep_near((0., 0.), 3.0)                              # 空でも落ちない
