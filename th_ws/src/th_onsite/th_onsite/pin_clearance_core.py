"""pin_clearance_core.py — ピン登録座標の壁近接チェック（純ロジック・ROS2 非依存）

2026-09-10 実機で、盤に近すぎる位置に登録した配電盤ピンへ Nav2 が経路を引けず
`PANEL_NAV/BLOCKED` に張り付いた（内接半径 + 到着許容ぶんの余地が全部 253 帯に
入っていた）。登録時に「壁からの距離」を測って警告する。

OccupancyGrid の値は -1=未知 / 0..100=占有確率。`lethal_threshold`（既定 100）
以上を「占有」とみなす。
"""
from __future__ import annotations

import math


def nearest_lethal_distance(grid, width, height, resolution, origin_x, origin_y,
                            x, y, search_r_m, lethal_threshold=100):
    """(x, y)[m] から search_r_m[m] 以内で最も近い占有セルまでの距離[m]。

    grid: 長さ width*height の行優先リスト（0..100 / -1）。
    見つからなければ float('inf')。grid が空・範囲外なら inf。
    """
    if not grid or width <= 0 or height <= 0 or resolution <= 0:
        return float('inf')
    cx = int((x - origin_x) / resolution)
    cy = int((y - origin_y) / resolution)
    span = int(math.ceil(search_r_m / resolution))
    best_sq = None
    for j in range(cy - span, cy + span + 1):
        if j < 0 or j >= height:
            continue
        base = j * width
        for i in range(cx - span, cx + span + 1):
            if i < 0 or i >= width:
                continue
            v = grid[base + i]
            if v is None or v < lethal_threshold:
                continue
            # セル中心の world 座標
            wx = origin_x + (i + 0.5) * resolution
            wy = origin_y + (j + 0.5) * resolution
            d_sq = (wx - x) ** 2 + (wy - y) ** 2
            if best_sq is None or d_sq < best_sq:
                best_sq = d_sq
    if best_sq is None:
        return float('inf')
    return math.sqrt(best_sq)


def clearance_verdict(nearest_m, min_clearance_m):
    """'ok' か 'warn'。nearest_m >= min_clearance_m なら ok。"""
    return 'ok' if nearest_m >= min_clearance_m else 'warn'


def retreat_pose(x, y, yaw, retreat_m):
    """yaw の逆方向へ retreat_m だけ退避した (x2, y2)。

    2 点指示の①→②の yaw は「機体が向いてほしい方向」＝盤の方を向いているので、
    -yaw 方向へ動かせば盤から離れる。yaw と retreat_m はそのまま保持（呼び出し側）。
    """
    return (x - retreat_m * math.cos(yaw), y - retreat_m * math.sin(yaw))


_EPS_M = 1e-9


def retreat_helps(now_m, after_m, min_m, resolution_m):
    """退避（向きの真後ろへ下がる）で壁から離れるか（#74）。

    退避後がしきい値以上なら True。届かなくても、壁までの距離が地図の
    1 マス（resolution）以上増えたら True（もう一度下がれば届く見込み）。
    浮動小数点の誤差で境界が揺れないよう 1e-9 m の幅を持たせる。
    """
    if after_m >= min_m - _EPS_M:
        return True
    return (after_m - now_m) >= resolution_m - _EPS_M


def _cell_value_at(grid, width, height, resolution, origin_x, origin_y, x, y):
    """(x, y) のセルの値。範囲外なら None。"""
    if not grid or width <= 0 or height <= 0 or resolution <= 0:
        return None
    cx = int(math.floor((x - origin_x) / resolution))
    cy = int(math.floor((y - origin_y) / resolution))
    if cx < 0 or cx >= width or cy < 0 or cy >= height:
        return None
    return grid[cy * width + cx]


def retreat_search_pose(grid, width, height, resolution, origin_x, origin_y,
                        x, y, yaw, min_clearance_m, max_retreat_m,
                        search_r_m, lethal_threshold=100):
    """向きの真後ろへ半マスずつ進み、基準に届いた最初の位置を返す（#33）。

    戻り値: (rx, ry, nearest_m)。候補は保存時の 3 桁丸めに合わせて丸めてから
    判定するので、届いた位置が丸めの誤差で再判定「近い」にならない。
    `max_retreat_m` までに届かなければ、壁からいちばん離れる位置（同じなら
    いちばん近い候補）。途中で占有セル・未知セル (-1)・地図の外に入ったら
    そこで打ち切る（薄い壁を越えない）。いまの位置のセルは打ち切りに使わない。
    角だけで接する斜め1マス壁は点がどのセルにも入らず素通りしうるので、
    候補の最近距離がひとつ前の点より小さく、かつ 0.75 マス未満になったら
    そこで打ち切る。壁から離れていく間（距離が増えている間）は対象外。
    候補が 1 つも無いときは元の位置とその最近距離を返す。
    """
    orig_d = nearest_lethal_distance(grid, width, height, resolution,
                                     origin_x, origin_y, x, y, search_r_m,
                                     lethal_threshold)
    if (not grid or width <= 0 or height <= 0 or resolution <= 0
            or max_retreat_m <= 0):
        return (round(float(x), 3), round(float(y), 3), orig_d)
    step = resolution / 2.0
    ux, uy = -math.cos(yaw), -math.sin(yaw)
    best = None  # (rx, ry, d)
    prev_d = orig_d
    dist = step
    while dist <= max_retreat_m + _EPS_M:
        cx_raw = x + ux * dist
        cy_raw = y + uy * dist
        rx, ry = round(cx_raw, 3), round(cy_raw, 3)
        v = _cell_value_at(grid, width, height, resolution, origin_x, origin_y, rx, ry)
        if v is None or v < 0 or v >= lethal_threshold:
            break
        d = nearest_lethal_distance(grid, width, height, resolution,
                                    origin_x, origin_y, rx, ry, search_r_m,
                                    lethal_threshold)
        if d < prev_d and d < 0.75 * resolution:
            break
        prev_d = d
        if d >= min_clearance_m - _EPS_M:
            return (rx, ry, d)
        if best is None or d > best[2] + _EPS_M:
            best = (rx, ry, d)
        dist += step
    if best is not None:
        return best
    return (round(float(x), 3), round(float(y), 3), orig_d)


def cell_occupied(grid, width, height, resolution, origin_x, origin_y,
                  x, y, lethal_threshold=100):
    """(x, y)[m] が属するセルが lethal_threshold 以上（占有）なら True。

    範囲外・grid 空なら False（fail-open。他の関数と同じ方針）。
    """
    if not grid or width <= 0 or height <= 0 or resolution <= 0:
        return False
    cx = int((x - origin_x) / resolution)
    cy = int((y - origin_y) / resolution)
    if cx < 0 or cx >= width or cy < 0 or cy >= height:
        return False
    return grid[cy * width + cx] >= lethal_threshold
