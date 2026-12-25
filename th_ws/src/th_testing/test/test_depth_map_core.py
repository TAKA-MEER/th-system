"""test_depth_map_core.py — 障害物の 3D 地図の純コア（numpy が要る。ROS は要らない）。

仕様: Spec-onsite.md §4.0.4・DetailedDesign-depthcamera.md §5
"""
import datetime
import os

import numpy as np
import pytest
from _depth_scene import H, K, LOW_BOX, R0, T0, TABLE, W, WALL_FAR, off_box, render

from th_perception.depth_map_core import (
    DepthMapSession, GraphTracker, VoxelMap, height_problem, within_height)
from th_perception.depth_obstacle_core import DepthObstacleExtractor

EX = DepthObstacleExtractor(K, (H, W), R0, T0)
DAY = datetime.date(2026, 12, 25)


def pose(x=0., y=0., yaw=0.):
    c, s = np.cos(yaw), np.sin(yaw)
    return np.array([[c, -s, 0], [s, c, 0], [0, 0, 1.]]), np.array([x, y, 0.])


def see(m, boxes=(), n=1, at=(0., 0., 0.), node=0, mm=None, rgb=None):
    """機体が at に居て、機体から見て boxes がある場面を n 枚積む。"""
    r, t = pose(*at)
    d = render(tuple(boxes) + (WALL_FAR,)) if mm is None else mm
    res = EX.process(d)
    for _ in range(n):
        m.update(res.points @ r.T + t, d, K, r @ res.rotation, r @ res.translation + t,
                 node_id=node, rgb_image=rgb)
    return m


def pts(m):
    return m.obstacles().points


def vm(**kw):
    return VoxelMap(**{**dict(voxel=.05, confirm=3, clear=3, clear_margin=.10, max_range=3.0), **kw})


# ── 積む・覚える ─────────────────────────────────────────
def test_needs_three_frames():
    m = see(vm(), [TABLE], 2)
    assert len(pts(m)) == 0
    see(m, [TABLE], 1)
    p = pts(m)
    assert len(p) >= 10 and p.dtype == np.float32
    assert off_box(p, TABLE).max() < .06


def test_one_point_per_voxel_and_does_not_grow():
    m = see(vm(), [TABLE], 3)
    n = len(pts(m))
    see(m, [TABLE], 30)
    assert len(pts(m)) == n == len(np.unique(np.floor(pts(m) / .05), axis=0))


def test_position_follows_robot_pose():
    # 機体が動いても、同じ物は同じ所に積もる
    box = np.array(TABLE)
    m = vm()
    for x in (0., .05, .1, .15, .2):
        see(m, [tuple(map(tuple, box - [x, 0, 0]))], 2, at=(x, 0., 0.))
    assert off_box(pts(m), TABLE).max() < .07
    m = see(vm(), [TABLE], 3, at=(2., 1., np.pi / 2))
    r, t = pose(2., 1., np.pi / 2)
    assert off_box((pts(m) - t) @ r, TABLE).max() < .06


def test_colour_is_taken_from_the_image():
    rgb = np.zeros((H, W, 3), np.uint8)
    rgb[:, :] = (10, 200, 30)
    m = see(vm(), [TABLE], 3, rgb=rgb)
    assert np.all(m.obstacles().rgb == (10, 200, 30)) and m.obstacles().rgb.dtype == np.uint8
    # 色の画像が無くても積める
    assert len(see(vm(), [TABLE], 3).obstacles().rgb) >= 10


# ── 消す ──────────────────────────────────────────────
def test_cleared_only_after_three_free_views():
    m = see(vm(), [LOW_BOX], 3)
    n = len(pts(m))
    see(m, [], 2)
    assert len(pts(m)) == n
    see(m, [], 1)
    assert len(pts(m)) == 0 and m.cleared == n


def test_seen_again_resets_the_count():
    m = see(vm(), [LOW_BOX], 3)
    n = len(pts(m))
    for _ in range(4):
        see(m, [], 2)
        see(m, [LOW_BOX], 1)
    assert len(pts(m)) == n


@pytest.mark.parametrize('case', ['near', 'behind', 'far', 'holes', 'hidden', 'above'])
def test_not_seen_is_not_free(case):
    m = see(vm(), [LOW_BOX], 3)
    n = len(pts(m))
    assert n >= 10
    if case == 'near':          # 近づいて視野の下に外れた（箱は 0.15 m 先・カメラより低い）
        see(m, [], 10, at=(1.6, 0., 0.))
    elif case == 'behind':      # 後ろを向いた
        see(m, [], 10, at=(0., 0., np.pi))
    elif case == 'far':         # 3 m より遠い
        see(m, [], 10, at=(-2., 0., 0.))
    elif case == 'holes':       # 測れない画素
        d = render((WALL_FAR,))
        d[40:80] = 0
        see(m, [], 10, mm=d)
    elif case == 'hidden':      # 手前の物に隠れた
        see(m, [((1.45, -.6, 0.), (1.5, .6, 1.0))], 10)
    else:                       # 上下逆の誤り（画像の座標の取り違え）を縛る: 上の方だけ見えている
        d = render((WALL_FAR,))
        d[:, 100:] = 0          # 画像の右＝機体の下
        see(m, [], 10, mm=d)
    p = pts(m)
    assert (off_box(p, LOW_BOX) < .06).sum() == n


def _one_voxel(u, v, near=None):
    """画素 (u, v) の 2 m 先に覚えたマスを 1 つ置き、向こうが見えている枚を 5 枚。near は手前の物が写る画素。"""
    m = vm()
    R, t = np.eye(3), np.zeros(3)
    c = (np.floor(np.array([(u - K[2]) / K[0] * 2, (v - K[3]) / K[1] * 2, 2.]) / .05) + .5) * .05
    m.add_confirmed(c[None])
    d = np.full((H, W), 5000, np.uint16)
    if near:
        pu, pv = np.rint(c[:2] / c[2] * K[0] + K[2:]).astype(int)
        d[pv + near[1], pu + near[0]] = 2000
    for _ in range(5):
        m.update(np.zeros((0, 3)), d, K, R, t)
    return len(pts(m))


@pytest.mark.parametrize('near', [(1, 0), (-1, 0), (0, 1), (0, -1)])
def test_anything_left_inside_the_voxel_keeps_it(near):
    assert _one_voxel(106, 60) == 0           # 比べる相手: 何も残っていなければ消える
    assert _one_voxel(106, 60, near) == 1     # 中心は抜けていても、マスの端に物がある


@pytest.mark.parametrize('side', ['left', 'right', 'top', 'bottom'])
def test_voxel_cut_by_the_image_edge_is_kept(side):
    # 中心は画像の中（端から 1 画素）でも、マス（1 m 先で約 5 画素）の一部は写っていない
    ax, size = (0, W) if side in ('left', 'right') else (1, H)
    c = np.array([.025, .025, 1.025])
    t = np.zeros(3)                     # カメラの方を横にずらす
    t[ax] = c[ax] - ((1 if side in ('left', 'top') else size - 2) - K[2 + ax]) / K[0] * c[2]
    m = vm()
    m.add_confirmed(c[None])
    for _ in range(5):
        m.update(np.zeros((0, 3)), np.full((H, W), 5000, np.uint16), K, np.eye(3), t)
    assert len(pts(m)) == 1


def test_neighbour_of_a_standing_object_is_kept():
    # 物は残っているのに、縁のマスが削れていかない
    m = see(vm(), [TABLE], 3)
    n = len(pts(m))
    rng = np.random.default_rng(1)
    for _ in range(40):
        see(m, [TABLE], 1, at=(rng.normal() * .01, rng.normal() * .01, rng.normal() * .003))
    assert (off_box(pts(m), TABLE) < .08).sum() >= n * .9


def test_partly_removed():
    m = see(vm(), [TABLE, LOW_BOX], 3)
    see(m, [TABLE], 3)
    p = pts(m)
    assert (off_box(p, LOW_BOX) < .04).sum() == 0 and (off_box(p, TABLE) < .06).sum() >= 10


# ── 保存・読み込み ────────────────────────────────────────
def test_file_round_trip(tmp_path):
    f = str(tmp_path / 'map.depth.npz')
    rgb = np.full((H, W, 3), 77, np.uint8)
    m = see(vm(), [TABLE], 3, rgb=rgb)
    see(m, [LOW_BOX, TABLE], 1)               # まだ覚えていない点は保存しない
    a = m.obstacles()
    m.save(f, 'abc')
    b, why = VoxelMap.load(f, 'abc', voxel=.05, confirm=3, clear=3, clear_margin=.10, max_range=3.0)
    assert why == 'loaded'
    o = b.obstacles()
    assert np.allclose(o.points, a.points, atol=1e-4) and np.array_equal(o.rgb, a.rgb)
    assert o.stored.all() and not a.stored.any()
    assert os.listdir(tmp_path) == ['map.depth.npz']
    assert os.stat(f).st_mode & 0o777 == 0o644      # コンテナの root 以外も写しを取れる
    see(b, [], 3)
    assert len(pts(b)) == 0
    see(b, [LOW_BOX], 3)
    assert not b.obstacles().stored.any()


@pytest.mark.parametrize('case,why', [('none', 'none'), ('other', 'mismatch'), ('broken', 'broken'),
                                      ('empty', 'broken'), ('voxel', 'mismatch'), ('noid', 'mismatch')])
def test_unusable_file_is_reported(tmp_path, case, why):
    f = str(tmp_path / 'map.depth.npz')
    see(vm(voxel=.1 if case == 'voxel' else .05), [TABLE], 3).save(f, '' if case == 'noid' else 'abc')
    if case == 'none':
        os.remove(f)
    elif case == 'broken':
        open(f, 'r+b').write(b'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx')
    elif case == 'empty':
        open(f, 'wb').close()
    want = {'other': 'zzz', 'noid': ''}.get(case, 'abc')
    assert VoxelMap.load(f, want, voxel=.05, confirm=3, clear=3, clear_margin=.10, max_range=3.0) == (None, why)


# ── 会場地図の補正 ───────────────────────────────────────
LINE = {i: (i * .3, 0.) for i in range(12)}


def moved(nodes, f):
    return {i: tuple(f(np.array(p))) for i, p in nodes.items()}


def bend(p):
    """右へ行くほど左へ曲がっていたのを直す（一様でない動き）。"""
    return p + [0., .04 * p[0] ** 2]


def test_graph_small_moves_accumulate():
    g = GraphTracker(threshold=.05)
    assert g.update(LINE) is None
    assert g.update(moved(LINE, lambda p: p + [.03, 0])) is None
    c = g.update(moved(LINE, lambda p: p + [.06, 0]))       # 前に直した時からは 6 cm
    assert c is not None
    th, t = c[5]
    assert th == pytest.approx(0., abs=1e-6) and np.allclose(t, [.06, 0], atol=1e-6)
    assert g.update(moved(LINE, lambda p: p + [.06, 0])) is None


def test_graph_new_nodes_are_not_a_correction():
    g = GraphTracker(threshold=.05)
    g.update({k: LINE[k] for k in range(6)})
    assert g.update(LINE) is None


def test_graph_lost_ids_is_another_map():
    g = GraphTracker(threshold=.05)
    g.update(LINE)
    assert g.update({0: (3., 3.), 1: (3.3, 3.)}) is None
    c = g.update({0: (3.2, 3.), 1: (3.5, 3.)})              # 以後は新しい方が基準
    assert np.allclose(c[0][1], [.2, 0.], atol=1e-6)


def test_graph_rotation_from_neighbours():
    a = .3
    R = np.array([[np.cos(a), -np.sin(a)], [np.sin(a), np.cos(a)]])
    g = GraphTracker(threshold=.05)
    g.update(LINE)
    c = g.update(moved(LINE, lambda p: R @ p + [1., 2.]))
    for th, t in c.values():
        assert th == pytest.approx(a, abs=1e-6) and np.allclose(t, [1., 2.], atol=1e-6)


def test_graph_nodes_on_one_spot_do_not_spin():
    # その場旋回で作ったノードは位置が重なり、向きが決まらない。ずれ数 mm で大きく回さない
    rng = np.random.default_rng(0)
    old = {i: tuple(rng.normal(size=2) * .003) for i in range(8)}
    new = {i: tuple(np.array([.5, 0]) + rng.normal(size=2) * .003) for i in range(8)}
    g = GraphTracker(threshold=.05)
    g.update(old)
    for th, t in g.update(new).values():
        assert abs(th) < .02 and np.allclose(t, [.5, 0], atol=.02)


def test_voxels_move_with_their_node():
    m = vm()
    m.set_nodes(LINE)
    see(m, [TABLE], 3, node=2)                   # 行きに見た
    see(m, [LOW_BOX], 3, at=(0., 3., 0.), node=9)   # 後で別の所で見た
    m.set_nodes(LINE)                            # この通知までに見た物は確か
    n = len(pts(m))
    m.apply_correction({**{i: (0., np.zeros(2)) for i in range(6)},
                        **{i: (0., np.array([.5, -.2])) for i in range(6, 12)}})
    p = pts(m)
    assert abs(len(p) - n) <= n * .1
    assert (off_box(p, TABLE) < .06).sum() >= 10
    lo, hi = np.array(LOW_BOX) + [.5, 2.8, 0]
    assert (off_box(p, (lo, hi)) < .08).sum() >= 10
    assert (off_box(p, tuple(np.array(LOW_BOX) + [0, 3., 0])) < .06).sum() == 0


def test_voxels_first_seen_since_last_graph_are_dropped():
    m = vm()
    m.set_nodes(LINE)
    see(m, [TABLE], 3, node=2)
    m.set_nodes(LINE)
    see(m, [LOW_BOX, TABLE], 3, node=2)
    m.apply_correction({i: (0., np.array([0., 1.])) for i in range(12)})
    p = pts(m)
    assert (off_box(p, tuple(np.array(TABLE) + [0, 1., 0])) < .08).sum() >= 10
    assert (p[:, 2] < .25).sum() == 0


def test_repeated_corrections_do_not_drift():
    m = vm()
    m.set_nodes(LINE)
    see(m, [TABLE], 3, node=1)
    m.set_nodes(LINE)
    for k in range(40):
        m.apply_correction({i: (0., np.array([.013 * (-1) ** k, 0.])) for i in range(12)})
    assert off_box(pts(m), TABLE).max() < .06 and len(pts(m)) >= 10


def test_loaded_voxels_are_tied_to_nearest_node(tmp_path):
    f = str(tmp_path / 'm.npz')
    see(vm(), [TABLE], 3, node=99).save(f, 'a')
    m, _ = VoxelMap.load(f, 'a', voxel=.05, confirm=3, clear=3, clear_margin=.10, max_range=3.0)
    nodes = {0: (-5., 0.), 1: (2., 0.), 2: (9., 0.)}
    m.set_nodes(nodes)
    m.apply_correction({0: (0., np.array([9., 9.])), 1: (0., np.array([0., .5])), 2: (0., np.array([9., 9.]))})
    assert (off_box(pts(m), tuple(np.array(TABLE) + [0, .5, 0])) < .08).all() and len(pts(m)) >= 10


# ── 会場地図との組 ───────────────────────────────────────
def ses(tmp_path):
    return DepthMapSession(str(tmp_path / 'map.depth.npz'), vm)


def test_session_nothing_until_a_map_is_open(tmp_path):
    s = ses(tmp_path)
    assert s.map is None
    s.on_status('i1', 'UNLOADED', DAY)
    assert s.map is None and s.file_state == 'none'


def test_session_mapping_save_then_open_next_day(tmp_path):
    s = ses(tmp_path)
    s.on_venue_map(0, '')
    s.on_status('i1', 'MAPPING', DAY)
    see(s.map, [TABLE], 3)
    s.on_status('i1', 'MAPPING', DAY)            # 毎秒の再送で消えない
    assert len(pts(s.map)) >= 10
    s.on_venue_map(1000, 'i1')
    assert s.file_state == 'saved'
    d = ses(tmp_path)                             # 次の日（ノードも作り直し）
    d.on_venue_map(1000, 'i1')                    # 起動時の再送。書かない
    d.on_status('i2', 'UNLOADED', DAY)
    d.on_status('i1', 'LOCALIZING', DAY)
    assert d.file_state == 'loaded' and d.map.obstacles().stored.all() and len(pts(d.map)) >= 10


def test_session_first_message_after_start_is_not_a_save(tmp_path):
    s = ses(tmp_path)
    s.on_status('i1', 'MAPPING', DAY)
    s.on_venue_map(1000, 'i1')                    # 前からあった保存の知らせ
    assert not os.path.exists(tmp_path / 'map.depth.npz')
    s.on_venue_map(0, '')                         # 地図が無いという知らせのあと
    s.on_venue_map(2000, 'i1')
    assert os.path.exists(tmp_path / 'map.depth.npz')


def test_session_first_ever_save(tmp_path):
    # 会場地図がまだ 1 つも無い所から: exists=false（0）→ 保存
    s = ses(tmp_path)
    s.on_venue_map(0, '')
    s.on_status('i1', 'MAPPING', DAY)
    s.on_venue_map(5, 'i1')
    assert s.file_state == 'saved' and os.path.exists(tmp_path / 'map.depth.npz')


def _saved(tmp_path):
    s = ses(tmp_path)
    s.on_venue_map(0, '')
    s.on_status('i1', 'MAPPING', DAY)
    see(s.map, [TABLE], 3)
    s.on_venue_map(1000, 'i1')
    return s, open(tmp_path / 'map.depth.npz', 'rb').read()


def test_session_day_changes_do_not_touch_the_file(tmp_path):
    s, raw = _saved(tmp_path)
    s.on_status('i1', 'LOCALIZING', DAY)
    n = len(pts(s.map))
    assert n >= 10 and s.map.obstacles().stored.all()
    see(s.map, [LOW_BOX], 3)                      # 机が無くなり、箱がある
    assert (off_box(pts(s.map), TABLE) < .04).sum() == 0
    s.on_venue_map(2000, 'i1')                    # 地図更新 ON の「保存」
    assert open(tmp_path / 'map.depth.npz', 'rb').read() == raw
    # 同じ日に、経路の地図などを挟んで開き直しても当日の分は残る
    s.on_status('i9', 'UNLOADED', DAY)
    assert s.map is None
    s.on_status('i1', 'LOCALIZING', DAY)
    assert (off_box(pts(s.map), TABLE) < .04).sum() == 0 and len(pts(s.map)) >= 10
    # 日付が変わったら保存した分から
    s.on_status('i1', 'UNLOADED', DAY)
    s.on_status('i1', 'LOCALIZING', DAY + datetime.timedelta(days=1))
    assert len(pts(s.map)) == n


def test_session_date_change_while_open_keeps_working(tmp_path):
    s, _ = _saved(tmp_path)
    s.on_status('i1', 'LOCALIZING', DAY)
    see(s.map, [], 3)
    s.on_status('i1', 'LOCALIZING', DAY + datetime.timedelta(days=1))
    assert len(pts(s.map)) == 0                   # 走っている最中には戻さない


def test_session_new_map_does_not_use_old(tmp_path):
    s, _ = _saved(tmp_path)
    s.on_status('i2', 'MAPPING', DAY)             # 作り直し・自律測定
    assert len(pts(s.map)) == 0 and s.file_state == 'mismatch'
    s.on_venue_map(1000, 'i1')                    # 組の違う知らせでは書かない
    s.on_venue_map(1500, 'i1')
    assert s.file_state == 'mismatch'


def test_session_resume_continues_from_file(tmp_path):
    _saved(tmp_path)
    s = ses(tmp_path)
    s.on_venue_map(1000, 'i1')
    s.on_status('i1', 'MAPPING', DAY)
    see(s.map, [TABLE, LOW_BOX], 3)
    s.on_venue_map(2000, 'i1')
    s.on_status('i1', 'LOCALIZING', DAY)
    p = pts(s.map)
    assert (off_box(p, TABLE) < .06).any() and (off_box(p, LOW_BOX) < .06).any()


def test_session_mapping_after_day_starts_from_file(tmp_path):
    # 当日消した所は「その日だけ」。続きから再開した準備には持ち込まない
    s, _ = _saved(tmp_path)
    s.on_status('i1', 'LOCALIZING', DAY)
    see(s.map, [], 3)
    assert len(pts(s.map)) == 0
    s.on_status('i1', 'MAPPING', DAY)
    assert len(pts(s.map)) >= 10


def test_session_unsaved_mapping_is_not_used_for_the_day(tmp_path):
    s, _ = _saved(tmp_path)
    see(s.map, [TABLE, LOW_BOX], 3)               # 保存した後に見た物（保存せずに終えた）
    s.on_status('i2', 'UNLOADED', DAY)
    s.on_status('i1', 'LOCALIZING', DAY)
    assert (off_box(pts(s.map), LOW_BOX) < .04).sum() == 0


def test_session_save_failure_does_not_raise(tmp_path):
    s = DepthMapSession(str(tmp_path / 'nodir' / 'x' / 'map.depth.npz'), vm)
    s.on_venue_map(0, '')
    s.on_status('i1', 'MAPPING', DAY)
    see(s.map, [TABLE], 3)
    s.on_venue_map(1000, 'i1')
    assert s.file_state == 'save_failed' and len(pts(s.map)) >= 10


def test_update_is_fast():
    import time
    m = see(vm(), [TABLE], 3)
    rng = np.random.default_rng(0)
    far = (rng.random((60000, 3)) * [15, 9, 2]).astype(np.float32)
    m.add_confirmed(far)                          # 会場 1 つ分ほど
    t = time.perf_counter()
    see(m, [TABLE], 10)
    assert (time.perf_counter() - t) / 10 < .050


# ── 人の周りを積まない（§5.6）──────────────────────────────
def see_with(m, boxes, people, n=3, radius=.5):
    d = render(tuple(boxes) + (WALL_FAR,))
    res = EX.process(d)
    for _ in range(n):
        m.update(res.points, d, K, res.rotation, res.translation,
                 exclude_xy=np.array(people, float).reshape(-1, 2), exclude_radius=radius)
    return m


def test_points_near_a_person_are_not_added():
    # 天板は x 1.8〜2.6・y −0.6〜0.6
    p = pts(see_with(vm(), [TABLE], [(1.8, .6)]))
    d = np.hypot(p[:, 0] - 1.8, p[:, 1] - .6)
    assert len(p) >= 5 and d.min() > .45
    full = pts(see(vm(), [TABLE], 3))
    far = np.hypot(full[:, 0] - 1.8, full[:, 1] - .6) > .55
    assert len(p) >= far.sum()                     # 離れた所は今までどおり積もる


def test_every_person_counts():
    p = pts(see_with(vm(), [TABLE], [(1.8, .6), (1.8, -.6), (1.8, 0.)]))
    assert len(p) == 0 or np.hypot(p[:, 0] - 1.8, np.abs(p[:, 1]) - .6).min() > .45


def test_no_person_changes_nothing():
    a, b = pts(see_with(vm(), [TABLE], [])), pts(see(vm(), [TABLE], 3))
    assert len(b) > 10 and np.array_equal(a, b)


def test_person_does_not_erase_what_is_known():
    m = see(vm(), [TABLE], 3)
    n = len(pts(m))
    see_with(m, [TABLE], [(2.2, 0.)], n=6, radius=1.5)
    assert len(pts(m)) == n
    see_with(m, [], [(2.2, 0.)], n=3, radius=1.5)  # 物が無くなれば、人が近くても消す
    assert len(pts(m)) == 0


# ── 機体の高さ（DC-9・§10） ─────────────────────────────────
def test_within_height_keeps_cells_whose_bottom_is_below_the_robot():
    p = np.array([[0, 0, .3], [0, 0, 1.96], [0, 0, 1.999], [0, 0, 2.001], [0, 0, 2.04], [0, 0, 3.9]])
    assert within_height(p, 2.0, .05).tolist() == [True, True, True, False, False, False]
    # 2.03 m の機体は、下の面が 2.00 m のマスに当たりうる（点の高さで切ると 2.04 が抜ける）
    assert within_height(p, 2.03, .05).tolist() == [True] * 5 + [False]
    assert within_height(p, 4.0, .05).all()


@pytest.mark.parametrize('h', [np.arange(.2, 4.01, .05)])
def test_within_height_is_exact_on_every_cell_boundary(h):
    # float32 で届いた高さでも、境のちょうど上のマスを含めない・下のマスを落とさない
    for v in h:
        p = np.array([[0, 0, v - .025], [0, 0, v + .025]], np.float32)
        assert within_height(p, float(np.float32(v)), .05).tolist() == [True, False], v


def test_within_height_of_nothing():
    assert within_height(np.zeros((0, 3), np.float32), 2.0, .05).shape == (0,)


@pytest.mark.parametrize('h,ok', [
    (2.0, True), (3.5, True), (4.0, True), (float(np.float32(3.3)), True), (.11, True),
    (4.01, False), (.1, False), (0., False), (-1., False),
    (float('nan'), False), (float('inf'), False), (float('-inf'), False)])
def test_height_problem(h, ok):
    assert (height_problem(h, .1, 4.0) == '') is ok
