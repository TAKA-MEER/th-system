"""test_depth_color_core.py — 床の色と真上から見た絵の純コア（numpy が要る。ROS は要らない）。

仕様: Spec-webui.md §6.1・DetailedDesign-depthcamera.md §9
"""
import struct
import zlib

import numpy as np
import pytest
from _depth_scene import FLAT, H, K, LOW_BOX, R0, T0, TABLE, W, WALL_FAR, render

from th_perception.depth_color_core import FloorColors, draw_picture, encode_png_rgba, floor_samples
from th_perception.depth_map_core import VoxelMap
from th_perception.depth_obstacle_core import DepthObstacleExtractor

EX = DepthObstacleExtractor(K, (H, W), R0, T0)
RED, BLUE = (200, 40, 30), (20, 60, 210)


def paint_by_side(mm, r, t):
    """床は y>0 が赤・y<0 が青、床でない所は (90, 90, 91) の色画像。"""
    v, u = np.mgrid[0:H, 0:W]
    z = mm / 1000.
    p = np.stack([(u - K[2]) / K[0] * z, (v - K[3]) / K[1] * z, z], -1) @ r.T + t
    img = np.where(p[..., 1:2] > 0, RED, BLUE)
    img[np.abs(p[..., 2]) > .05] = (90, 90, 91)
    return img.astype(np.uint8)


def look(boxes=(), **kw):
    mm = render(tuple(boxes) + (WALL_FAR,), **kw)
    res = EX.process(mm)
    assert res.floor_ok
    return mm, paint_by_side(mm, res.rotation, res.translation), res


def samples(mm, rgb, res, **kw):
    return floor_samples(mm, rgb, K, res.rotation, res.translation, **{**dict(max_range=3.0), **kw})


# ── 床の画素 ─────────────────────────────────────────────
@pytest.mark.parametrize('kw', [{}, dict(pitch=2.), dict(roll=-2.)])
def test_floor_pixels_only(kw):
    mm, rgb, res = look([TABLE], **kw)
    xy, c = samples(mm, rgb, res)
    assert len(xy) == len(c) > 1000 and xy.shape[1] == 2 and c.dtype == np.uint8
    assert np.hypot(*(xy - res.translation[:2]).T).max() <= 3.0 + 1e-6
    assert np.hypot(*(xy - res.translation[:2]).T).max() > 2.5
    left = xy[:, 1] > .02
    assert np.all(c[left] == RED) and np.all(c[xy[:, 1] < -.02] == BLUE)
    assert left.any()


def test_flat_things_are_floor_but_obstacles_are_not():
    # 高さ 5 cm の板の上面も色が付く。10 cm 以上は障害物の側が持つ
    def inside(box, **kw):
        mm, rgb, res = look([box])
        xy, _ = samples(mm, np.full_like(rgb, 77), res, **kw)
        lo, hi = np.array(box[0]), np.array(box[1])
        return int(np.all((xy > lo[:2] + .03) & (xy < hi[:2] - .03), axis=1).sum())
    assert inside(FLAT) > 100 and inside(LOW_BOX) == 0
    assert inside(FLAT, max_height=.04) == 0


def test_pixels_without_colour_or_depth_are_skipped():
    mm, rgb, res = look()
    n = len(samples(mm, rgb, res)[0])
    half = rgb.copy()
    half[H // 2:] = 0               # 色が写っていない（縦向きなので、画像の下半分が機体の右側）
    a = samples(mm, half, res)
    assert 0 < len(a[0]) < n and not np.any(np.all(a[1] == 0, axis=1))
    gone = mm.copy()
    gone[H // 2:] = 0
    assert 0 < len(samples(gone, rgb, res)[0]) < n
    none = rgb.copy()
    none[:, W // 2:] = 0            # 床の側だけ色が無い枚。上の方の色を床に塗らない
    assert len(samples(mm, none, res)[0]) == 0
    xy, c = samples(np.zeros_like(mm), rgb, res)
    assert xy.shape == (0, 2) and c.shape == (0, 3)


# ── マスに持つ ───────────────────────────────────────────
def one(f, xy, c, n=1, node=0):
    for _ in range(n):
        f.paint(np.array([xy], float), np.array([c], np.uint8), node_id=node)
    return f


def test_cells_average_within_a_frame_and_follow_changes():
    f = FloorColors(.05)
    f.paint(np.array([[.01, .01], [.04, .04], [.06, .01]]),
            np.array([[100, 0, 0], [200, 0, 0], [9, 9, 9]], np.uint8), node_id=0)
    xy, c = f.cells()
    assert len(f) == len(xy) == len(c) == 2 and c.dtype == np.uint8
    assert sorted(map(tuple, c.tolist())) == [(9, 9, 9), (150, 0, 0)]
    f = one(FloorColors(.05), (0., 0.), (200, 200, 200), 50)
    one(f, (0., 0.), (0, 0, 0))         # 1 枚では少ししか変わらない
    assert 160 <= f.cells()[1][0, 0] <= 185
    one(f, (0., 0.), (0, 0, 0), 40)     # 見続ければ変わる
    assert f.cells()[1][0, 0] < 10


def test_paint_negative_coordinates_and_empty():
    f = one(FloorColors(.05), (-.01, -.01), (1, 2, 3))
    one(f, (.01, .01), (4, 5, 6))
    assert len(f) == 2
    f.paint(np.empty((0, 2)), np.empty((0, 3), np.uint8), node_id=0)
    assert len(f) == 2


# ── 3D 地図と一緒に動く ──────────────────────────────────
def vm():
    return VoxelMap(voxel=.05, confirm=3, clear=3, clear_margin=.10, max_range=3.0)


@pytest.mark.parametrize('obstacle', [True, False])
def test_correction_moves_the_floor_too(obstacle):
    m = vm()
    if obstacle:
        m.add_confirmed(np.array([[5., 5., 1.]]))
    one(m.floor, (1.02, .02), RED, node=1)
    one(m.floor, (3.02, .02), BLUE, node=2)
    m.set_nodes({1: (1., 0.), 2: (3., 0.)})
    m.apply_correction({1: (0., np.array([0., 1.])), 2: (np.pi / 2, np.array([0., 0.]))})
    xy, c = m.floor.cells()
    got = {tuple(b): a for a, b in zip(xy, c.tolist())}
    assert np.allclose(got[RED], (1.02, 1.02), atol=.03)
    assert np.allclose(got[BLUE], (-.02, 3.02), atol=.03)


def test_floor_seen_since_last_graph_is_dropped_on_correction():
    m = vm()
    one(m.floor, (1., 0.), RED, node=1)
    m.set_nodes({1: (1., 0.)})
    one(m.floor, (2., 0.), BLUE, node=1)
    m.apply_correction({1: (0., np.array([1., 0.]))})
    assert m.floor.cells()[1].tolist() == [list(RED)]


# ── 保存 ─────────────────────────────────────────────────
def saved(tmp_path):
    m = vm()
    m.add_confirmed(np.array([[1., 1., 1.]]))
    one(one(m.floor, (.5, .5), RED), (-.5, .5), BLUE)
    p = str(tmp_path / 'map.depth.npz')
    m.save(p, 'A')
    return m, p


def test_floor_is_saved_with_the_map(tmp_path):
    m, p = saved(tmp_path)
    got, why = VoxelMap.load(p, 'A', voxel=.05)
    assert why == 'loaded' and len(got.obstacles().points) == 1
    a, b = m.floor.cells(), got.floor.cells()
    assert np.allclose(a[0], b[0], atol=1e-3) and np.array_equal(a[1], b[1])
    # 読んだ床も、最初の通知で一番近いノードに結ばれて動く
    got.set_nodes({7: (-.5, 0.), 99: (.5, 0.)})
    got.apply_correction({7: (0., np.array([0., 0.])), 99: (0., np.array([2., 0.]))})
    assert np.allclose(np.sort(got.floor.cells()[0][:, 0]), [-.5, 2.5], atol=.03)


@pytest.mark.parametrize('case', ['old', 'half', 'length', 'type', 'nan'])
def test_bad_floor_does_not_lose_the_obstacles(tmp_path, case):
    _, p = saved(tmp_path)
    d = dict(np.load(p))
    if case in ('old', 'half'):
        d.pop('floor_rgb')
        if case == 'old':               # DC-7 より前に保存したファイル
            d.pop('floor_xy')
    elif case == 'length':
        d['floor_rgb'] = d['floor_rgb'][:1]
    elif case == 'type':
        d['floor_rgb'] = d['floor_rgb'].astype(float)
    else:
        d['floor_xy'] = d['floor_xy'] * np.nan
    np.savez_compressed(p, **d)
    got, why = VoxelMap.load(p, 'A', voxel=.05)
    assert why == 'loaded' and len(got.obstacles().points) == 1 and len(got.floor) == 0


# ── 真上から見た絵 ───────────────────────────────────────
def at(pic, x, y):
    img, res, ox, oy = pic
    return tuple(img[img.shape[0] - 1 - int((y - oy) // res), int((x - ox) // res)].tolist())


def draw(floor=(), obs=(), **kw):
    fx = np.array([f[0] for f in floor], float).reshape(-1, 2)
    fc = np.array([f[1] for f in floor], np.uint8).reshape(-1, 3)
    op = np.array([o[0] for o in obs], float).reshape(-1, 3)
    oc = np.array([o[1] for o in obs], np.uint8).reshape(-1, 3)
    return draw_picture((fx, fc), op, oc, voxel=.05, **kw)


def test_picture_places_and_layers():
    pic = draw([((.02, .02), RED), ((1.02, .02), BLUE), ((.02, 2.02), (5, 6, 7))],
               [((1.02, .02, .3), (1, 1, 1)), ((1.02, .02, .7), (70, 71, 72)),
                ((.02, .02, .5), (128, 128, 128)), ((1.02, .02, .9), (128, 128, 128)), ((.02, 2.02, .5), (0, 0, 0))])
    img, res, ox, oy = pic
    assert img.dtype == np.uint8 and img.shape[2] == 4 and res == pytest.approx(.05)
    assert abs(ox / .05 - round(ox / .05)) < 1e-6 and abs(oy / .05 - round(oy / .05)) < 1e-6
    assert at(pic, 1.02, .02) == (70, 71, 72, 255)      # 高い方の物
    assert at(pic, .02, .02) == (*RED, 255)             # 色なしの物は描かない
    assert at(pic, .02, 2.02) == (5, 6, 7, 255)
    assert at(pic, .52, .52)[3] == 0                    # 何も無い所は透明
    assert np.count_nonzero(img[..., 3]) == 3


def test_picture_of_nothing_is_none():
    assert draw() is None
    assert draw(obs=[((0., 0., 1.), (128, 128, 128))]) is None


def test_big_picture_is_shrunk_and_stays_in_place():
    pic = draw([((-20.02, -10.02), RED), ((60.02, 30.02), BLUE)], max_px=1000)
    img, res, ox, oy = pic
    assert max(img.shape[:2]) <= 1000 and res == pytest.approx(.10)
    assert at(pic, -20.02, -10.02) == (*RED, 255) and at(pic, 60.02, 30.02) == (*BLUE, 255)


def test_png_round_trip():
    img = np.random.default_rng(0).integers(0, 256, (7, 5, 4), dtype=np.uint8)
    png = encode_png_rgba(img)
    assert png[:8] == b'\x89PNG\r\n\x1a\n'
    pos, body = 8, b''
    while pos < len(png):
        n, kind = struct.unpack('>I4s', png[pos:pos + 8])
        data = png[pos + 8:pos + 8 + n]
        assert struct.unpack('>I', png[pos + 8 + n:pos + 12 + n])[0] == zlib.crc32(kind + data)
        if kind == b'IHDR':
            assert struct.unpack('>IIBBBBB', data) == (5, 7, 8, 6, 0, 0, 0)
        body += data if kind == b'IDAT' else b''
        pos += 12 + n
    raw = np.frombuffer(zlib.decompress(body), np.uint8).reshape(7, 21)
    assert np.all(raw[:, 0] == 0) and np.array_equal(raw[:, 1:].reshape(7, 5, 4), img)
