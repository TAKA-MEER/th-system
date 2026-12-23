#!/usr/bin/env python3
"""probe.py が保存した深度から、床の面を当てはめてカメラの高さ・上向きの角度を推定し、横から見た図を描く。

  python3 side_view.py shot.npz side_view.png [--portrait-floor right]

縦向き（portrait）に付けたカメラを前提にする。--portrait-floor は画像のどちら側が床か
（2026-12-22 の取り付けでは right）。内部パラメータはカメラから読まず D435 の 848x480 の概算
（fx=fy=425）を使う（ラズパイでは読むと時間切れになることがあるため。docs/plan/depth-camera-premises.md §5）。
numpy と Pillow が要る（th_robot のイメージには numpy があり、Pillow は pip で足す）。
"""
import argparse

import numpy as np
from PIL import Image, ImageDraw

V_HALF_FOV = np.radians(43.5)  # 縦向きなので縦が 87°


def fit_floor(points, rng):
    best = None
    for _ in range(400):
        s = points[rng.choice(len(points), 3, replace=False)]
        n = np.cross(s[1] - s[0], s[2] - s[0])
        nn = np.linalg.norm(n)
        if nn < 1e-6:
            continue
        n = n / nn
        d = -n @ s[0]
        inl = int((np.abs(points @ n + d) < 0.02).sum())
        if best is None or inl > best[0]:
            best = (inl, n, d)
    return best


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("npz")
    ap.add_argument("png")
    ap.add_argument("--portrait-floor", choices=["right", "left"], default="right")
    ap.add_argument("--fx", type=float, default=425.0)
    a = ap.parse_args()

    z = np.load(a.npz)["depth"] / 1000.0
    h, w = z.shape
    v, u = np.mgrid[0:h, 0:w]
    m = (z > 0.3) & (z < 6)
    X = (u - w / 2) / a.fx * z
    Y = (v - h / 2) / a.fx * z
    P = np.stack([X[m], Y[m], z[m]], 1)
    side = u[m] > w * 0.75 if a.portrait_floor == "right" else u[m] < w * 0.25
    inl, n, d = fit_floor(P[side], np.random.default_rng(0))
    # n を「上向き」にそろえる（床側の画像の向きと逆）
    if (a.portrait_floor == "right" and n[0] > 0) or (a.portrait_floor == "left" and n[0] < 0):
        n, d = -n, -d
    cam_h = d
    pitch = np.degrees(np.arcsin(n[2]))  # 光軸が水平から上へ何度か（+ が上向き）
    print(f"floor inliers {inl}/{int(side.sum())}  camera height {cam_h:.3f} m  "
          f"optical axis {pitch:+.1f} deg (+ = up)")

    fwd_axis = np.array([0, 0, 1.0]) - n[2] * n
    fwd_axis /= np.linalg.norm(fwd_axis)
    lat_axis = np.cross(n, fwd_axis)
    hgt, fwd, lat = P @ n + cam_h, P @ fwd_axis, P @ lat_axis
    lo, hi = np.radians(pitch) - V_HALF_FOV, np.radians(pitch) + V_HALF_FOV
    if lo < 0:
        print(f"floor enters view at {cam_h / np.tan(-lo):.2f} m ahead")
    for top in (1.0, 2.0):
        print(f"upper edge reaches {top:.1f} m height at {(top - cam_h) / np.tan(hi):.2f} m ahead")

    W, H, sc = 900, 500, 150
    img = Image.new("RGB", (W, H), (255, 255, 255))
    g = ImageDraw.Draw(img)

    def px(x, y):
        return (60 + x * sc, H - 40 - y * sc)

    for gx in range(6):
        g.line([px(gx, 0), px(gx, 3)], fill=(225, 225, 225))
        g.text(px(gx, 0), f"{gx}m", fill=(0, 0, 0))
    for gy in (0.32, 0.7, 1.0, 2.0):
        g.line([px(0, gy), px(5.5, gy)], fill=(200, 200, 255))
        g.text((5, px(0, gy)[1] - 6), f"{gy}m", fill=(0, 0, 255))
    g.line([px(0, 0), px(5.5, 0)], fill=(0, 0, 0))
    sel = np.abs(lat) < 0.4
    for x, y in zip(fwd[sel][::7], hgt[sel][::7]):
        if 0 < x < 5.5 and -0.1 < y < 3:
            g.point(px(x, y), fill=(200, 60, 0))
    for e in (lo, hi):
        g.line([px(0, cam_h), px(5 * np.cos(e), cam_h + 5 * np.sin(e))], fill=(0, 150, 0))
    cx, cy = px(0, cam_h)
    g.ellipse([cx - 4, cy - 4, cx + 4, cy + 4], fill=(0, 0, 0))
    g.text((70, 10), "side view: points within +-0.4 m of center line; green = vertical FOV edges; "
                     "blue = 0.32 m (LiDAR), 0.7, 1.0, 2.0 m", fill=(0, 0, 0))
    img.save(a.png)


if __name__ == "__main__":
    main()
