"""合成の深度を作る試験用の部品（試験ではない）。箱と床を光線で描く。numpy が要る。"""
import numpy as np

W, H, F = 212, 120, 111.7
K = (F, F, (W - 1) / 2.0, (H - 1) / 2.0)


def rx(d):
    c, s = np.cos(np.radians(d)), np.sin(np.radians(d))
    return np.array([[1, 0, 0], [0, c, -s], [0, s, c]])


def ry(d):
    c, s = np.cos(np.radians(d)), np.sin(np.radians(d))
    return np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])


# 取り付け: 機体の前 0.25 m・高さ 0.57 m・上向き 15.2°・縦向き（DetailedDesign-depthcamera.md §1.2）
T0 = np.array([0.25, 0.0, 0.57])
# 列が光学フレームの x（画像の右）・y（下）・z（前）。縦向きなので画像の右が下、画像の下が左
R0 = ry(-15.2) @ np.array([[0., 0., 1.], [0., 1., 0.], [-1., 0., 0.]])

# 物: (最小の角, 最大の角)
TABLE = ((1.8, -.6, .66), (2.6, .6, .70))
LOW_BOX = ((2.0, -.2, 0.), (2.3, .2, .18))
FLAT = ((1.6, -.3, 0.), (2.2, .3, .05))
BEAM = ((1.8, -2., 2.3), (2.1, 2., 2.5))
WALL_FAR = ((4.5, -4., 0.), (4.6, 4., 3.))


def render(boxes=(), pitch=0.0, roll=0.0, floor=True, far=6.0):
    """深度(mm, uint16)。pitch は前へ、roll は右へ傾くと正。機体の原点（床）まわりに傾く。"""
    tilt = ry(pitch) @ rx(roll)
    o, r = tilt @ T0, tilt @ R0
    v, u = np.mgrid[0:H, 0:W]
    d = np.stack([(u - K[2]) / F, (v - K[3]) / F, np.ones(u.shape)], -1) @ r.T
    d = np.where(np.abs(d) < 1e-9, 1e-9, d)      # d の長さは奥行き 1 あたり
    z = np.full(u.shape, np.inf)
    if floor:
        t = -o[2] / d[..., 2]
        z = np.where(t > 0, t, z)
    for lo, hi in boxes:
        a, b = (np.array(lo) - o) / d, (np.array(hi) - o) / d
        near, away = np.minimum(a, b).max(-1), np.maximum(a, b).min(-1)
        z = np.where((near <= away) & (near > 0) & (near < z), near, z)
    ok = (z >= .2) & (z <= far)
    return np.where(ok, np.round(np.where(ok, z, 0) * 1000), 0).astype(np.uint16)


def noisy(mm, seed=0, rel=0.004):
    """距離の 2 乗に比例するばらつき（2 m で約 1.6 cm）。"""
    z = mm / 1000.0
    n = z + np.random.default_rng(seed).normal(size=mm.shape) * rel * z * z
    return np.where(mm > 0, np.round(n * 1000), 0).astype(np.uint16)


def off_box(p, box):
    """点から箱の表面までの距離。"""
    lo, hi = np.array(box[0]), np.array(box[1])
    out = np.linalg.norm(np.maximum(np.maximum(lo - p, p - hi), 0), axis=1)
    return np.maximum(out, np.minimum(p - lo, hi - p).min(1).clip(0))
