"""test_depth_obstacle_core.py — 深度から障害物を取り出す純コア（合成の深度で縛る）。

numpy が要るので、ホストの素の python3 では走らない（黙って飛ばさず import で落とす）。
仕様: Spec-safety.md §2.6・DetailedDesign-depthcamera.md §4
"""
import time

import numpy as np
import pytest
from _depth_scene import (BEAM, FLAT, H, K, LOW_BOX, R0, T0, TABLE, W, WALL_FAR,
                          noisy, off_box, render)

from th_perception.depth_obstacle_core import DepthObstacleExtractor, DepthObstacleParams

TILTS = [(0., 0.), (1.5, 0.), (-1.5, 0.), (2.5, 1.), (-2.5, -1.), (4.4, 0.), (-4.4, 0.), (0., 3.)]


def ex(**kw):
    return DepthObstacleExtractor(K, (H, W), R0, T0, DepthObstacleParams(**kw))


def test_defaults_match_spec():
    p = DepthObstacleParams()
    assert (p.min_height, p.max_height, p.max_range, p.voxel, p.tilt_fallback_deg) == (
        .10, 2.0, 3.0, .05, 4.5)


def test_scene_helper_puts_floor_at_zero():
    """部品の確認: 傾き 0 の床は z=0 に戻る。"""
    mm = render()
    v, u = np.nonzero(mm)
    z = mm[v, u] / 1000.
    p = np.stack([(u - K[2]) / K[0] * z, (v - K[3]) / K[1] * z, z], 1) @ R0.T + T0
    assert len(p) > 3000 and np.abs(p[:, 2]).max() < .002 and p[:, 0].min() > 1.0


# ── 床を障害物にしない・傾きを直す ───────────────────────────
@pytest.mark.parametrize('pitch,roll', TILTS)
@pytest.mark.parametrize('seed', [None, 1])
def test_floor_is_never_an_obstacle(pitch, roll, seed):
    mm = render((WALL_FAR,), pitch, roll)
    r = ex().process(mm if seed is None else noisy(mm, seed))
    assert r.floor_ok
    assert len(r.points) == 0
    assert r.pitch_deg == pytest.approx(pitch, abs=.4)
    assert r.roll_deg == pytest.approx(roll, abs=.4)


@pytest.mark.parametrize('pitch,roll', TILTS)
def test_table_and_low_box_are_found_in_place(pitch, roll):
    for box in (TABLE, LOW_BOX):
        r = ex().process(noisy(render((box, WALL_FAR), pitch, roll), 2, rel=.002))
        assert r.floor_ok
        assert len(r.points) >= 10
        # 箱は床の座標に置いてあるので、傾きを直せていれば元の位置に戻る（5 cm のマス＋ばらつき）
        assert np.percentile(off_box(r.points, box), 95) < .06


def test_corrected_transform_is_returned():
    # あとの 3D 地図が、障害物でない点（空いている所）にも同じ補正を使う
    mm = render((WALL_FAR,), 2.5, 1.0)
    r = ex().process(mm)
    v, u = np.nonzero(mm)
    z = mm[v, u] / 1000.
    p = np.stack([(u - K[2]) / K[0] * z, (v - K[3]) / K[1] * z, z], 1) @ r.rotation.T + r.translation
    fl = p[(p[:, 0] < 4.0)]
    assert np.abs(fl[:, 2]).max() < .02
    assert r.rotation @ r.rotation.T == pytest.approx(np.eye(3), abs=1e-6)
    assert np.linalg.det(r.rotation) == pytest.approx(1.0, abs=1e-6)


# ── 対象外 ────────────────────────────────────────────
@pytest.mark.parametrize('box', [FLAT, BEAM, ((3.6, -.5, 0.), (4.0, .5, 1.0))])
def test_out_of_scope_things_are_ignored(box):
    assert len(ex().process(render((box, WALL_FAR))).points) == 0


def test_limits_follow_parameters():
    assert len(ex(min_height=.03).process(render((FLAT,))).points) > 0
    assert len(ex(max_height=2.6).process(render((BEAM,))).points) > 0
    assert len(ex(max_height=.5).process(render((TABLE,))).points) == 0
    assert len(ex(max_range=1.0).process(render((TABLE,))).points) == 0


# ── 取り違え・見えないとき ────────────────────────────────
@pytest.mark.parametrize('pitch', [0., 2.5, -2.5])
@pytest.mark.parametrize('height', [.14, .18, .30])
def test_wide_low_platform_is_not_taken_as_floor(height, pitch):
    # 画面の大半を占める低い台。床が見えているのは手前の 0.5 m ほどだけ
    box = ((2.0, -3., 0.), (4.5, 3., height))
    r = ex().process(render((box, WALL_FAR), pitch))
    assert r.floor_ok and r.pitch_deg == pytest.approx(pitch, abs=.4)
    assert len(r.points) >= 30
    assert np.median(r.points[:, 2]) == pytest.approx(height, abs=.05)


def test_platform_filling_the_view_is_still_reported():
    # 床が 10 cm ほどしか見えない。床と取り違えて消さない
    r = ex().process(render((((1.45, -3., 0.), (4.5, 3., .30)), WALL_FAR)))
    assert len(r.points) >= 30


def test_wall_right_in_front_is_reported_without_floor():
    wall = ((.7, -2., 0.), (.8, 2., 2.5))
    r = ex().process(render((wall,)))
    assert not r.floor_ok
    assert len(r.points) >= 50
    assert np.abs(r.points[:, 0] - .7).max() < .06
    assert (r.pitch_deg, r.roll_deg) == (0.0, 0.0)


@pytest.mark.parametrize('pitch', [4.4, -4.4, 0.])
def test_hidden_floor_does_not_become_obstacle(pitch):
    # 床が細い帯（幅 4 画素。左右の傾きが決まらない）しか写らず、直せないとき
    mm = render((), pitch)
    mm[4:] = 0
    r = ex().process(mm)
    assert not r.floor_ok
    assert len(r.points) == 0


def test_table_wall_mix_does_not_fake_a_floor():
    # 床が無く、天板だけが広く見える。天板を床と取り違えない
    r = ex().process(render((((.9, -2., .66), (2.9, 2., .70)),), floor=False))
    assert not r.floor_ok
    assert len(r.points) >= 30


# ── ノイズ ───────────────────────────────────────────
def test_isolated_pixels_are_dropped():
    rng = np.random.default_rng(5)
    mm = render((WALL_FAR,))
    hit = rng.random(mm.shape) < .004
    mm[hit] = rng.integers(400, 2500, hit.sum())
    assert hit.sum() > 60
    assert len(ex().process(mm).points) == 0


def test_neighbours_at_other_distances_do_not_count():
    # 物の縁に出る偽の点: 隣り合っていても距離がばらばら
    mm = render((WALL_FAR,))
    mm[60, 20:80:2], mm[60, 21:80:2] = 1200, 2000
    assert len(ex().process(mm).points) == 0


def test_thin_pole_is_kept():
    pole = ((2.0, -.015, 0.), (2.03, .015, 1.5))
    r = ex().process(render((pole, WALL_FAR)))
    assert len(r.points) >= 10
    assert np.percentile(off_box(r.points, pole), 95) < .06


def test_holes_do_not_hide_the_table():
    mm = render((TABLE, WALL_FAR), 1.5)
    mm[np.random.default_rng(7).random(mm.shape) < .3] = 0
    r = ex().process(mm)
    assert r.floor_ok and len(r.points) >= 10


# ── 形・性質 ─────────────────────────────────────────
def test_empty_image():
    r = ex().process(np.zeros((H, W), np.uint16))
    assert not r.floor_ok and r.points.shape == (0, 3)


def test_wrong_shape_or_type_is_refused():
    with pytest.raises(ValueError):
        ex().process(np.zeros((W, H), np.uint16))
    with pytest.raises(ValueError):
        ex().process(np.zeros((H, W), np.float32))


@pytest.mark.parametrize('kw', [
    {'min_height': -.1}, {'max_height': .05}, {'max_range': 0.}, {'voxel': 0.},
    {'tilt_fallback_deg': -1.}, {'voxel': float('nan')}])
def test_bad_parameters_are_refused(kw):
    with pytest.raises(ValueError):
        DepthObstacleParams(**kw)


def test_one_point_per_voxel_and_repeatable():
    mm = render((TABLE, WALL_FAR), 2.5)
    keep = mm.copy()
    e = ex()
    a, b = e.process(mm), e.process(mm)
    assert np.array_equal(a.points, b.points) and np.array_equal(mm, keep)
    # 前の枚に頼らない
    e.process(render((), -4.4))
    assert np.array_equal(e.process(mm).points, a.points)
    n = len(a.points)
    assert n < 1200 and a.points.dtype == np.float32
    d = np.linalg.norm(a.points[:, None] - a.points[None], axis=2) + np.eye(n)
    assert np.median(d.min(1)) > .02


def test_fast_enough():
    e, mm = ex(), noisy(render((TABLE, WALL_FAR), 1.5), 3)
    e.process(mm)
    t = []
    for _ in range(15):
        s = time.perf_counter()
        e.process(mm)
        t.append(time.perf_counter() - s)
    assert sorted(t)[7] < .030      # 毎秒 15 枚で 1 コアの半分以下
