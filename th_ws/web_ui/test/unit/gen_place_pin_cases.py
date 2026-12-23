#!/usr/bin/env python3
"""place-pin.test.js の期待値を、機体の Python の関数から作り直す。

使い方（th_ws/web_ui で）: python test/unit/gen_place_pin_cases.py
地図は四角の一覧で持つ（JS 側も同じ一覧から同じマス列を組む）。
"""
import json
import math
import os
import random
import struct
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', '..', '..', 'src', 'th_onsite'))
from th_onsite.pin_clearance_core import (  # noqa: E402
    cell_occupied, clearance_verdict, nearest_lethal_distance)
from th_onsite.two_point_core import (  # noqa: E402
    TwoPointParams, spacing_ok, two_point_yaw)

# /map の resolution は float32
RES = struct.unpack('f', struct.pack('f', 0.05))[0]
W = H = 80          # 4 m 四方
ORIGIN = (-1.03, -2.0)

# 名前 → [(i0, j0, i1, j1, 値)]（マスの番号。端を含む）
SCENES = {
    'wall': [(0, 60, 79, 62, 100)],
    'corner': [(0, 60, 79, 61, 100), (60, 0, 61, 79, 100)],
    'pillar': [(40, 40, 43, 43, 100)],
    'thin': [(20, 30, 20, 30, 100), (50, 10, 50, 60, 100)],
    'diagonal': [(k, k, k, k, 100) for k in range(10, 70)],
    'edge': [(0, 0, 0, 79, 100), (79, 0, 79, 79, 100)],
    'unknown': [(0, 0, 79, 39, -1), (30, 50, 40, 50, 100)],
    'gray': [(10, 40, 70, 40, 64), (10, 20, 70, 20, 65)],
    'empty': [],
}


def build(rects):
    g = [0] * (W * H)
    for i0, j0, i1, j1, v in rects:
        for j in range(j0, j1 + 1):
            for i in range(i0, i1 + 1):
                g[j * W + i] = v
    return g


def main():
    rng = random.Random(29)
    cases = []
    for name, rects in SCENES.items():
        g = build(rects)
        pts = [(rng.uniform(-1.4, 3.3), rng.uniform(-2.4, 2.3)) for _ in range(40)]
        # マスの境目・地図の外すぐ（int() が 0 方向へ切る所）
        pts += [(ORIGIN[0] - 0.02, 0.0), (0.0, ORIGIN[1] - 0.02),
                (ORIGIN[0] + 20 * RES, ORIGIN[1] + 30 * RES),
                (ORIGIN[0] + 50.5 * RES, ORIGIN[1] + 30.5 * RES)]
        for x, y in pts:
            a = (g, W, H, RES, ORIGIN[0], ORIGIN[1], x, y)
            d = nearest_lethal_distance(*a, 1.2, 65)
            cases.append({
                'scene': name, 'x': x, 'y': y,
                'd': None if math.isinf(d) else d,
                'occ': bool(cell_occupied(*a, 65)),
                'home': clearance_verdict(d, 0.45),
                'panel': clearance_verdict(d, 0.81),
            })
    # しきい値ちょうどの境目（マス中心から真下へ）
    g = build(SCENES['wall'])
    cx = ORIGIN[0] + 40.5 * RES
    cy = ORIGIN[1] + 60.5 * RES
    for m in (0.45, 0.81):
        for dy in (-1e-6, 0.0, 1e-6):
            y = cy - m + dy
            d = nearest_lethal_distance(g, W, H, RES, *ORIGIN, cx, y, 1.2, 65)
            cases.append({'scene': 'wall', 'x': cx, 'y': y, 'd': d,
                          'occ': False,
                          'home': clearance_verdict(d, 0.45),
                          'panel': clearance_verdict(d, 0.81)})
    two = []
    p = TwoPointParams(min_spacing_m=0.30)
    for _ in range(40):
        x, y = rng.uniform(-10, 10), rng.uniform(-10, 10)
        yaw = rng.uniform(-math.pi, math.pi)
        t2 = (x + 3 * math.cos(yaw), y + 3 * math.sin(yaw))
        two.append({'x': x, 'y': y, 'yaw': yaw,
                    'robotYaw': two_point_yaw(x, y, *t2),
                    'ok': spacing_ok(x, y, *t2, p)[0]})
    spacing = []
    for _ in range(200):
        x, y = rng.uniform(-10, 10), rng.uniform(-10, 10)
        a = rng.uniform(-math.pi, math.pi)
        d = rng.choice([rng.uniform(0.0, 1.5), 0.3 - 1e-7, 0.3 + 1e-7])
        x2, y2 = x + d * math.cos(a), y + d * math.sin(a)
        ok, dist = spacing_ok(x, y, x2, y2, p)
        spacing.append({'x': x, 'y': y, 'x2': x2, 'y2': y2, 'ok': ok,
                        'dist': dist, 'yaw': two_point_yaw(x, y, x2, y2)})
    out = {'resolution': RES, 'width': W, 'height': H, 'origin': ORIGIN,
           'scenes': SCENES, 'cases': cases, 'twoPoint': two, 'spacing': spacing}
    with open(os.path.join(HERE, 'place-pin-cases.json'), 'w', newline='\n') as f:
        json.dump(out, f, separators=(',', ':'))
        f.write('\n')
    print(len(cases), 'cases')


if __name__ == '__main__':
    main()
