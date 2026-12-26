"""depth_map_core — 障害物の 3D 地図の純コア。

ROS 非依存（numpy と標準ライブラリのみ）。
仕様: Spec-onsite.md §4.0.4・DetailedDesign-depthcamera.md §5
"""
from dataclasses import dataclass
import datetime
import math
import os
import tempfile
from typing import Callable, Dict, Optional, Tuple

import numpy as np

from th_perception.depth_color_core import FloorColors

# ボクセルの 1 次元パックに使える 1 軸あたりの範囲（±2^20）
_VOXEL_KEY_BITS = 21
_VOXEL_KEY_MASK = (1 << _VOXEL_KEY_BITS) - 1
_VOXEL_KEY_OFFSET = 1 << (_VOXEL_KEY_BITS - 1)
_VOXEL_KEY_LIMIT = _VOXEL_KEY_OFFSET - 1

# 保存形式の版番号
_FORMAT_VERSION = 1

# 色画像が無い時の既定色（灰色）
_DEFAULT_RGB = np.array([128, 128, 128], dtype=np.uint8)

# まだノード番号に結んでいない印
_NO_NODE_ID = -1

# 消去窓の最大半径（これより大きい窓が必要なほど近いマスは消去対象外）
_MAX_CLEAR_RADIUS = 16

# グラフ補正で近傍とみなす前後ノード数・向き決定に要る最小広がり RMS [m]
_GRAPH_NEIGHBOR_HALF = 5
_GRAPH_MIN_SPREAD_M = 0.15


def _is_finite_number(value) -> bool:
    """有限の実数か（bool は除く）。"""
    if isinstance(value, bool):
        return False
    try:
        return math.isfinite(float(value))
    except (TypeError, ValueError):
        return False


def _pack_indices(idx: np.ndarray) -> np.ndarray:
    """整数ボクセル座標 (N, 3) int64 を順序を保つ int64 鍵へ詰める。"""
    if len(idx) == 0:
        return np.empty(0, dtype=np.int64)
    if int(np.max(np.abs(idx))) > _VOXEL_KEY_LIMIT:
        raise ValueError("ボクセル座標が int64 鍵の表現範囲を超えました")
    shifted = idx.astype(np.int64, copy=False) + _VOXEL_KEY_OFFSET
    return (
        (shifted[:, 0] << (_VOXEL_KEY_BITS * 2))
        | (shifted[:, 1] << _VOXEL_KEY_BITS)
        | shifted[:, 2]
    )


def _unpack_indices(keys: np.ndarray) -> np.ndarray:
    """int64 鍵 (N,) を整数ボクセル座標 (N, 3) int64 へ戻す。"""
    if len(keys) == 0:
        return np.empty((0, 3), dtype=np.int64)
    idx = np.empty((len(keys), 3), dtype=np.int64)
    idx[:, 0] = (keys >> (_VOXEL_KEY_BITS * 2)) - _VOXEL_KEY_OFFSET
    idx[:, 1] = ((keys >> _VOXEL_KEY_BITS) & _VOXEL_KEY_MASK) - _VOXEL_KEY_OFFSET
    idx[:, 2] = (keys & _VOXEL_KEY_MASK) - _VOXEL_KEY_OFFSET
    return idx


def _min_filter_1d(arr: np.ndarray, radius: int, axis: int) -> np.ndarray:
    """1 次元スライディング最小値フィルタ（境界外は inf 扱い）。"""
    size = arr.shape[axis]
    pad_width = [(0, 0), (0, 0)]
    pad_width[axis] = (radius, radius)
    padded = np.pad(arr, pad_width, mode='constant', constant_values=np.inf)
    # 区間 [i - radius, i + radius] の最小をシフトの重ね合わせで求める
    if axis == 0:
        acc = padded[radius:radius + size].copy()
        for shift in range(1, radius + 1):
            np.minimum(acc, padded[radius - shift:radius - shift + size], out=acc)
            np.minimum(acc, padded[radius + shift:radius + shift + size], out=acc)
        return acc
    acc = padded[:, radius:radius + size].copy()
    for shift in range(1, radius + 1):
        np.minimum(acc, padded[:, radius - shift:radius - shift + size], out=acc)
        np.minimum(acc, padded[:, radius + shift:radius + shift + size], out=acc)
    return acc


def _min_filter_2d(depth_m: np.ndarray, radius: int) -> np.ndarray:
    """2 次元 (2r+1)x(2r+1) スライディング最小値フィルタ（未計測は inf）。"""
    horiz = _min_filter_1d(depth_m, radius, axis=1)
    return _min_filter_1d(horiz, radius, axis=0)


def _valid_count_2d(integral: np.ndarray, height: int, width: int, radius: int) -> np.ndarray:
    """積分画像から (2r+1)x(2r+1) 窓内の有効画素数を返す。

    はみ出す画素の値は使わない（呼び出し側で境界外を除外する）。
    """
    k = 2 * radius + 1
    out = np.zeros((height, width), dtype=np.int32)
    if k > height or k > width:
        return out
    inner = (
        integral[k:, k:]
        - integral[:-k, k:]
        - integral[k:, :-k]
        + integral[:-k, :-k]
    )
    out[radius:height - radius, radius:width - radius] = inner
    return out


def _group_unique_points(points: np.ndarray, voxel: float) -> Tuple[np.ndarray, np.ndarray]:
    """点群 (M, 3) をボクセル鍵ごとに 1 回・平均位置へまとめる（鍵の昇順）。"""
    if len(points) == 0:
        return np.empty(0, dtype=np.int64), np.empty((0, 3), dtype=np.float64)
    pts64 = np.asarray(points, dtype=np.float64)
    idx = np.floor(pts64 / voxel).astype(np.int64)
    keys = _pack_indices(idx)
    uniq_keys, inv, counts = np.unique(keys, return_inverse=True, return_counts=True)
    inv_counts = 1.0 / counts
    means = np.empty((len(uniq_keys), 3), dtype=np.float64)
    means[:, 0] = np.bincount(inv, weights=pts64[:, 0]) * inv_counts
    means[:, 1] = np.bincount(inv, weights=pts64[:, 1]) * inv_counts
    means[:, 2] = np.bincount(inv, weights=pts64[:, 2]) * inv_counts
    return uniq_keys, means


def _validate_K(K) -> Tuple[float, float, float, float]:
    """内部パラメータ K = (fx, fy, cx, cy) を検査して float タプルで返す。"""
    if len(K) != 4:
        raise ValueError("K は (fx, fy, cx, cy) の 4 要素で指定してください")
    fx, fy, cx, cy = (float(v) for v in K)
    if not all(math.isfinite(v) for v in (fx, fy, cx, cy)) or fx <= 0.0 or fy <= 0.0:
        raise ValueError(f"K の値が不正です: {K!r}")
    return fx, fy, cx, cy


@dataclass(frozen=True)
class Obstacles:
    """確定済み障害物点群（obstacles() の戻り値）。"""

    points: np.ndarray  # (N, 3) float32
    rgb: np.ndarray     # (N, 3) uint8
    stored: np.ndarray  # (N,) bool


def within_height(points, height, voxel) -> np.ndarray:
    """点の入っているマスの下の面が height より低いかを返す。"""
    arr = np.asarray(points, dtype=np.float64)
    if arr.size == 0:
        return np.zeros(0, dtype=bool)
    if arr.ndim != 2 or arr.shape[1] < 3:
        arr = arr.reshape(-1, 3)
    z = arr[:, 2]
    voxel = float(voxel)
    margin = voxel * 1e-3
    cell = np.floor(z / voxel + margin / voxel)
    bottom = cell * voxel
    return bottom < float(height) - margin


def height_problem(height, min_height, max_height) -> str:
    """機体の高さとして使えない理由を返す（使えるなら空文字）。"""
    if isinstance(height, bool):
        return '数値ではありません'
    try:
        h = float(height)
    except (TypeError, ValueError):
        return '数値ではありません'
    if not math.isfinite(h):
        return '有限の値ではありません'
    if h <= float(min_height):
        return '下限以下です'
    if h > float(max_height) + 1e-4:
        return '上限を超えています'
    return ''


class VoxelMap:
    """障害物のあるマスだけを疎に保持する 3D ボクセル地図。"""

    def __init__(
        self,
        voxel: float = 0.05,
        confirm: int = 3,
        clear: int = 3,
        clear_margin: float = 0.10,
        max_range: float = 3.0,
    ) -> None:
        if not _is_finite_number(voxel) or float(voxel) <= 0.0:
            raise ValueError(f"voxel は正の有限値で指定してください: {voxel!r}")
        if isinstance(confirm, bool) or int(confirm) < 1:
            raise ValueError(f"confirm は 1 以上の整数で指定してください: {confirm!r}")
        if isinstance(clear, bool) or int(clear) < 1:
            raise ValueError(f"clear は 1 以上の整数で指定してください: {clear!r}")
        if not _is_finite_number(clear_margin) or float(clear_margin) < 0.0:
            raise ValueError(f"clear_margin は 0 以上の有限値で指定してください: {clear_margin!r}")
        if not _is_finite_number(max_range) or float(max_range) <= 0.0:
            raise ValueError(f"max_range は正の有限値で指定してください: {max_range!r}")

        self.voxel = float(voxel)
        self.floor = FloorColors(self.voxel)
        self.confirm = int(confirm)
        self.clear = int(clear)
        self.clear_margin = float(clear_margin)
        self.max_range = float(max_range)
        self.cleared = 0

        # すべて _keys の昇順に揃えた並列配列
        self._keys = np.empty(0, dtype=np.int64)
        self._pos = np.empty((0, 3), dtype=np.float64)
        self._pos_n = np.empty(0, dtype=np.int32)
        self._hits = np.empty(0, dtype=np.int32)
        self._misses = np.empty(0, dtype=np.int32)
        self._rgb = np.empty((0, 3), dtype=np.uint8)
        self._stored = np.empty(0, dtype=bool)
        self._node_id = np.empty(0, dtype=np.int64)
        self._unsettled = np.empty(0, dtype=bool)

    def _keep_mask(self, mask: np.ndarray) -> None:
        """全並列配列を真の位置だけ残すように絞り込む。"""
        self._keys = self._keys[mask]
        self._pos = self._pos[mask]
        self._pos_n = self._pos_n[mask]
        self._hits = self._hits[mask]
        self._misses = self._misses[mask]
        self._rgb = self._rgb[mask]
        self._stored = self._stored[mask]
        self._node_id = self._node_id[mask]
        self._unsettled = self._unsettled[mask]

    def _insert_sorted_new(
        self,
        new_keys: np.ndarray,
        new_pos: np.ndarray,
        new_pos_n: np.ndarray,
        new_hits: np.ndarray,
        new_misses: np.ndarray,
        new_rgb: np.ndarray,
        new_stored: np.ndarray,
        new_node_id: np.ndarray,
        new_unsettled: np.ndarray,
    ) -> None:
        """既存 _keys と重複しない昇順の新規マス群を統合して昇順を保つ。"""
        if len(new_keys) == 0:
            return
        if len(self._keys) == 0:
            self._keys = new_keys
            self._pos = new_pos
            self._pos_n = new_pos_n
            self._hits = new_hits
            self._misses = new_misses
            self._rgb = new_rgb
            self._stored = new_stored
            self._node_id = new_node_id
            self._unsettled = new_unsettled
            return

        # 既存も新規も昇順なので searchsorted で差し込み位置を O(M log N) で求める
        n_old = len(self._keys)
        n_new = len(new_keys)
        n_tot = n_old + n_new
        ins_pos = np.searchsorted(self._keys, new_keys)
        new_dst = ins_pos + np.arange(n_new, dtype=np.int64)
        is_new = np.zeros(n_tot, dtype=bool)
        is_new[new_dst] = True
        old_dst = np.flatnonzero(~is_new)

        def _merge(old_arr: np.ndarray, new_arr: np.ndarray) -> np.ndarray:
            shape = (n_tot,) + old_arr.shape[1:]
            merged = np.empty(shape, dtype=old_arr.dtype)
            merged[old_dst] = old_arr
            merged[new_dst] = new_arr
            return merged

        self._keys = _merge(self._keys, new_keys)
        self._pos = _merge(self._pos, new_pos)
        self._pos_n = _merge(self._pos_n, new_pos_n)
        self._hits = _merge(self._hits, new_hits)
        self._misses = _merge(self._misses, new_misses)
        self._rgb = _merge(self._rgb, new_rgb)
        self._stored = _merge(self._stored, new_stored)
        self._node_id = _merge(self._node_id, new_node_id)
        self._unsettled = _merge(self._unsettled, new_unsettled)

    def _sample_rgb(
        self,
        pos_map: np.ndarray,
        rgb_image: Optional[np.ndarray],
        fx: float,
        fy: float,
        cx: float,
        cy: float,
        rot: np.ndarray,
        trans: np.ndarray,
        height: int,
        width: int,
        fallback_rgb: np.ndarray,
    ) -> np.ndarray:
        """代表位置を画像へ投影し、画像内の画素から色を取る。"""
        out = fallback_rgb.copy()
        if rgb_image is None or len(pos_map) == 0:
            return out
        if rgb_image.shape != (height, width, 3) or rgb_image.dtype != np.uint8:
            raise ValueError(
                f"rgb_image は ({height}, {width}, 3) uint8 で指定してください: "
                f"got {rgb_image.shape}, {rgb_image.dtype}"
            )
        p_opt = (pos_map - trans) @ rot
        z = p_opt[:, 2]
        in_front = z > 1e-6
        if not np.any(in_front):
            return out
        idx_f = np.flatnonzero(in_front)
        zf = z[idx_f]
        u = np.rint(fx * (p_opt[idx_f, 0] / zf) + cx).astype(np.int64)
        v = np.rint(fy * (p_opt[idx_f, 1] / zf) + cy).astype(np.int64)
        inside = (u >= 0) & (u < width) & (v >= 0) & (v < height)
        if np.any(inside):
            sel = idx_f[inside]
            out[sel] = rgb_image[v[inside], u[inside]]
        return out

    def _clear_unseen(
        self,
        hit_existing_idx: np.ndarray,
        depth_mm: np.ndarray,
        fx: float,
        fy: float,
        cx: float,
        cy: float,
        rot: np.ndarray,
        trans: np.ndarray,
    ) -> np.ndarray:
        """この枚で点が入らなかったマスの空き判定を行い、残すマスクを返す。"""
        n_total = len(self._keys)
        if n_total == 0:
            return np.empty(0, dtype=bool)

        # まず水平距離 max_range 以内のマスだけに絞る（6 万マス時の高速化）
        dx = self._pos[:, 0] - trans[0]
        dy = self._pos[:, 1] - trans[1]
        in_range = (dx * dx + dy * dy) <= (self.max_range * self.max_range)
        if len(hit_existing_idx) > 0:
            in_range[hit_existing_idx] = False
        cand_idx = np.flatnonzero(in_range)
        if len(cand_idx) == 0:
            return np.ones(n_total, dtype=bool)

        # 消去判定はマスの中心の投影位置と光軸方向の深度で行う
        centers = (_unpack_indices(self._keys[cand_idx]).astype(np.float64) + 0.5) * self.voxel
        # 水平距離 max_range 以内もマス中心基準と一貫させる
        cdx = centers[:, 0] - trans[0]
        cdy = centers[:, 1] - trans[1]
        center_ok = (cdx * cdx + cdy * cdy) <= (self.max_range * self.max_range)
        if not np.any(center_ok):
            return np.ones(n_total, dtype=bool)
        cand_idx = cand_idx[center_ok]
        centers = centers[center_ok]

        p_opt = (centers - trans) @ rot
        z = p_opt[:, 2]
        in_front = z > 1e-6
        if not np.any(in_front):
            return np.ones(n_total, dtype=bool)
        cand_idx = cand_idx[in_front]
        p_opt = p_opt[in_front]
        z = z[in_front]

        height, width = depth_mm.shape
        u = np.rint(fx * (p_opt[:, 0] / z) + cx).astype(np.int64)
        v = np.rint(fy * (p_opt[:, 1] / z) + cy).astype(np.int64)
        in_img = (u >= 0) & (u < width) & (v >= 0) & (v < height)
        if not np.any(in_img):
            return np.ones(n_total, dtype=bool)
        cand_idx = cand_idx[in_img]
        u = u[in_img]
        v = v[in_img]
        z = z[in_img]

        # マスの広がり以上かつ丸め誤差 0.5 px を覆う窓の半径
        span_max = max(fx, fy) * self.voxel
        need_r = np.ceil(0.5 * (span_max / z + 1.0)).astype(np.int64)
        need_r = np.maximum(need_r, 1)
        r_ok = need_r <= _MAX_CLEAR_RADIUS
        if not np.any(r_ok):
            return np.ones(n_total, dtype=bool)
        cand_idx = cand_idx[r_ok]
        u = u[r_ok]
        v = v[r_ok]
        z = z[r_ok]
        need_r = need_r[r_ok]

        # 窓が画像からはみ出さないマスだけ残す
        inside_win = (
            (u >= need_r) & (u < width - need_r)
            & (v >= need_r) & (v < height - need_r)
        )
        if not np.any(inside_win):
            return np.ones(n_total, dtype=bool)
        cand_idx = cand_idx[inside_win]
        u = u[inside_win]
        v = v[inside_win]
        z = z[inside_win]
        need_r = need_r[inside_win]

        # 有効画素の積分画像と最小値フィルタ用深度画像を 1 回だけ作る
        valid_u8 = (depth_mm > 0).astype(np.int32)
        integral = np.zeros((height + 1, width + 1), dtype=np.int32)
        integral[1:, 1:] = valid_u8.cumsum(axis=0).cumsum(axis=1)
        depth_m = np.where(depth_mm > 0, depth_mm.astype(np.float32) * np.float32(0.001), np.inf)

        # 必要な半径の種類だけフィルタを作り、該当するマスを判定する
        free_flag = np.zeros(len(cand_idx), dtype=bool)
        for rad in np.unique(need_r):
            r = int(rad)
            sel = need_r == r
            k = 2 * r + 1
            win_area = k * k
            min_valid = (win_area + 1) // 2  # 半分以上
            cnt_map = _valid_count_2d(integral, height, width, r)
            min_map = _min_filter_2d(depth_m, r)
            us = u[sel]
            vs = v[sel]
            zs = z[sel]
            enough = cnt_map[vs, us] >= min_valid
            farther = min_map[vs, us] > (zs + self.clear_margin)
            free_flag[sel] = enough & farther

        if not np.any(free_flag):
            return np.ones(n_total, dtype=bool)

        free_idx = cand_idx[free_flag]
        self._misses[free_idx] += 1
        remove_idx = free_idx[self._misses[free_idx] >= self.clear]
        if len(remove_idx) == 0:
            return np.ones(n_total, dtype=bool)

        self.cleared += int(np.count_nonzero(self._hits[remove_idx] >= self.confirm))
        keep_mask = np.ones(n_total, dtype=bool)
        keep_mask[remove_idx] = False
        return keep_mask

    def update(
        self,
        points_map: np.ndarray,
        depth_mm: np.ndarray,
        K: Tuple[float, float, float, float],
        R: np.ndarray,
        t: np.ndarray,
        node_id: int = 0,
        rgb_image: Optional[np.ndarray] = None,
        exclude_xy: Optional[np.ndarray] = None,
        exclude_radius: float = 0.0,
    ) -> None:
        """1 枚分の障害物点と深度画像で地図を更新する。"""
        fx, fy, cx, cy = _validate_K(K)
        if not isinstance(depth_mm, np.ndarray) or depth_mm.ndim != 2 or depth_mm.dtype != np.uint16:
            raise ValueError("depth_mm は (H, W) uint16 の ndarray で指定してください")
        rot = np.asarray(R, dtype=np.float64)
        trans = np.asarray(t, dtype=np.float64)
        if rot.shape != (3, 3) or not np.all(np.isfinite(rot)):
            raise ValueError(f"R は有限の (3, 3) 行列で指定してください: shape={rot.shape}")
        if trans.shape != (3,) or not np.all(np.isfinite(trans)):
            raise ValueError(f"t は有限の (3,) ベクトルで指定してください: shape={trans.shape}")
        if not _is_finite_number(exclude_radius) or float(exclude_radius) < 0.0:
            raise ValueError(
                f"exclude_radius は 0 以上の有限値で指定してください: {exclude_radius!r}")
        exc_r = float(exclude_radius)

        height, width = depth_mm.shape
        pts_arr = np.asarray(points_map, dtype=np.float64)
        if pts_arr.size == 0:
            hit_keys = np.empty(0, dtype=np.int64)
            hit_means = np.empty((0, 3), dtype=np.float64)
        else:
            if pts_arr.ndim != 2 or pts_arr.shape[1] != 3:
                raise ValueError(f"points_map は (M, 3) で指定してください: shape={pts_arr.shape}")
            finite_mask = np.all(np.isfinite(pts_arr), axis=1)
            pts_arr = pts_arr[finite_mask]
            # 人の周囲の点は積む前に捨てる（消す判定は変えない）
            if exclude_xy is not None and exc_r > 0.0 and len(pts_arr) > 0:
                ex = np.asarray(exclude_xy, dtype=np.float64)
                if ex.size > 0:
                    if ex.ndim != 2 or ex.shape[1] != 2:
                        raise ValueError(
                            f"exclude_xy は (P, 2) で指定してください: shape={ex.shape}")
                    ex = ex[np.all(np.isfinite(ex), axis=1)]
                    if len(ex) > 0:
                        r2 = exc_r * exc_r
                        keep = np.ones(len(pts_arr), dtype=bool)
                        px = pts_arr[:, 0]
                        py = pts_arr[:, 1]
                        for ex_x, ex_y in ex:
                            dx = px - ex_x
                            dy = py - ex_y
                            keep &= (dx * dx + dy * dy) > r2
                        pts_arr = pts_arr[keep]
            hit_keys, hit_means = _group_unique_points(pts_arr, self.voxel)

        # 1. 既存マスへのヒットを特定し、枚数を 1 だけ増やし・空き数を 0 に戻す
        hit_existing_idx = np.empty(0, dtype=np.int64)
        new_mask = np.ones(len(hit_keys), dtype=bool)
        if len(hit_keys) > 0 and len(self._keys) > 0:
            pos = np.searchsorted(self._keys, hit_keys)
            in_bounds = pos < len(self._keys)
            matched = np.zeros(len(hit_keys), dtype=bool)
            matched[in_bounds] = self._keys[pos[in_bounds]] == hit_keys[in_bounds]
            if np.any(matched):
                hit_existing_idx = pos[matched]
                new_mask = ~matched
                hit_pts = hit_means[matched]
                # 代表位置を平均で更新（マスの中心に丸めない）
                new_n = self._pos_n[hit_existing_idx] + 1
                self._pos[hit_existing_idx] += (
                    (hit_pts - self._pos[hit_existing_idx]) / new_n[:, None]
                )
                self._pos_n[hit_existing_idx] = new_n
                self._hits[hit_existing_idx] = np.minimum(
                    self._hits[hit_existing_idx] + 1, self.confirm
                )
                self._misses[hit_existing_idx] = 0
                if rgb_image is not None:
                    self._rgb[hit_existing_idx] = self._sample_rgb(
                        self._pos[hit_existing_idx], rgb_image,
                        fx, fy, cx, cy, rot, trans, height, width,
                        self._rgb[hit_existing_idx],
                    )

        # 2. この枚で点が入らなかった既存マスを消去判定する
        keep_mask = self._clear_unseen(
            hit_existing_idx, depth_mm, fx, fy, cx, cy, rot, trans
        )
        if len(keep_mask) > 0 and not np.all(keep_mask):
            self._keep_mask(keep_mask)

        # 3. 新規マスを追加する
        if np.any(new_mask):
            n_keys = hit_keys[new_mask]
            n_pos = hit_means[new_mask]
            n_cnt = len(n_keys)
            default_rgb = np.broadcast_to(_DEFAULT_RGB, (n_cnt, 3)).copy()
            if rgb_image is not None:
                n_rgb = self._sample_rgb(
                    n_pos, rgb_image, fx, fy, cx, cy, rot, trans, height, width, default_rgb
                )
            else:
                n_rgb = default_rgb
            self._insert_sorted_new(
                n_keys,
                n_pos,
                np.ones(n_cnt, dtype=np.int32),
                np.ones(n_cnt, dtype=np.int32),
                np.zeros(n_cnt, dtype=np.int32),
                n_rgb,
                np.zeros(n_cnt, dtype=bool),
                np.full(n_cnt, int(node_id), dtype=np.int64),
                np.ones(n_cnt, dtype=bool),
            )

    def obstacles(self) -> Obstacles:
        """confirm 枚見たマスだけを決まった順（鍵の昇順）で返す。"""
        mask = self._hits >= self.confirm
        if not np.any(mask):
            return Obstacles(
                points=np.empty((0, 3), dtype=np.float32),
                rgb=np.empty((0, 3), dtype=np.uint8),
                stored=np.empty(0, dtype=bool),
            )
        return Obstacles(
            points=self._pos[mask].astype(np.float32),
            rgb=self._rgb[mask].copy(),
            stored=self._stored[mask].copy(),
        )

    def add_confirmed(self, points: np.ndarray) -> None:
        """覚えたマスとして点を足す（試験・読み込み用）。"""
        pts_arr = np.asarray(points, dtype=np.float64)
        if pts_arr.size == 0:
            return
        if pts_arr.ndim != 2 or pts_arr.shape[1] != 3:
            raise ValueError(f"points は (M, 3) で指定してください: shape={pts_arr.shape}")
        pts_arr = pts_arr[np.all(np.isfinite(pts_arr), axis=1)]
        if len(pts_arr) == 0:
            return
        keys, means = _group_unique_points(pts_arr, self.voxel)
        new_mask = np.ones(len(keys), dtype=bool)
        if len(self._keys) > 0:
            pos = np.searchsorted(self._keys, keys)
            in_bounds = pos < len(self._keys)
            matched = np.zeros(len(keys), dtype=bool)
            matched[in_bounds] = self._keys[pos[in_bounds]] == keys[in_bounds]
            if np.any(matched):
                idx = pos[matched]
                self._hits[idx] = self.confirm
                self._misses[idx] = 0
                new_mask = ~matched
        if np.any(new_mask):
            nk = keys[new_mask]
            np_pos = means[new_mask]
            n_cnt = len(nk)
            self._insert_sorted_new(
                nk,
                np_pos,
                np.full(n_cnt, self.confirm, dtype=np.int32),
                np.full(n_cnt, self.confirm, dtype=np.int32),
                np.zeros(n_cnt, dtype=np.int32),
                np.broadcast_to(_DEFAULT_RGB, (n_cnt, 3)).copy(),
                np.zeros(n_cnt, dtype=bool),
                np.full(n_cnt, _NO_NODE_ID, dtype=np.int64),
                np.zeros(n_cnt, dtype=bool),
            )

    def keep_near(self, xy, radius: float) -> None:
        """代表位置が xy から水平 radius 以内のマスだけ残す（cleared は増やさない）。"""
        if len(self._keys) == 0:
            return
        x = float(xy[0])
        y = float(xy[1])
        r = float(radius)
        dx = self._pos[:, 0] - x
        dy = self._pos[:, 1] - y
        keep = (dx * dx + dy * dy) <= (r * r)
        self._keep_mask(keep)

    def save(self, path: str, instance_id: str) -> None:
        """覚えたマスだけを同じディレクトリの一時ファイル経由で原子的に保存する。"""
        obs = self.obstacles()
        floor_xy, floor_rgb = self.floor.cells()
        target = os.path.abspath(path)
        directory = os.path.dirname(target)
        tmp_path = None
        try:
            with tempfile.NamedTemporaryFile(
                dir=directory,
                prefix='.depth_map_',
                suffix='.npz',
                delete=False,
            ) as tmp_file:
                tmp_path = tmp_file.name
                np.savez_compressed(
                    tmp_file,
                    format_version=np.array(_FORMAT_VERSION, dtype=np.int32),
                    instance_id=np.array(str(instance_id)),
                    voxel=np.array(self.voxel, dtype=np.float64),
                    points=obs.points,
                    rgb=obs.rgb,
                    floor_xy=floor_xy.astype(np.float32),
                    floor_rgb=floor_rgb.astype(np.uint8),
                )
                tmp_file.flush()
                os.fsync(tmp_file.fileno())
            os.chmod(tmp_path, 0o644)   # 一時ファイルは 0600。会場地図と同じく誰でも読めるようにする
            os.replace(tmp_path, target)
            tmp_path = None
        finally:
            if tmp_path is not None:
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass

    @classmethod
    def load(cls, path: str, instance_id: str, **kwargs) -> Tuple[Optional['VoxelMap'], str]:
        """保存した 3D 地図を読む。例外は外に出さず (None, 理由) を返す。"""
        if not os.path.exists(path):
            return None, 'none'
        if not os.path.isfile(path):
            return None, 'broken'
        try:
            with np.load(path, allow_pickle=False) as data:
                required = ('format_version', 'instance_id', 'voxel', 'points', 'rgb')
                if not all(k in data.files for k in required):
                    return None, 'broken'

                ver_arr = data['format_version']
                if ver_arr.ndim != 0 or not np.issubdtype(ver_arr.dtype, np.integer):
                    return None, 'broken'
                if int(ver_arr.item()) != _FORMAT_VERSION:
                    return None, 'broken'

                iid_arr = data['instance_id']
                if iid_arr.ndim != 0 or iid_arr.dtype.kind not in ('U', 'S'):
                    return None, 'broken'
                raw_iid = iid_arr.item()
                file_iid = raw_iid.decode('utf-8') if isinstance(raw_iid, bytes) else str(raw_iid)
                want_iid = str(instance_id)
                if not want_iid or not file_iid or file_iid != want_iid:
                    return None, 'mismatch'

                vox_arr = data['voxel']
                if vox_arr.ndim != 0 or not np.issubdtype(vox_arr.dtype, np.number):
                    return None, 'broken'
                file_voxel = float(vox_arr.item())
                if not math.isfinite(file_voxel) or file_voxel <= 0.0:
                    return None, 'broken'

                vm = cls(**kwargs)
                if not math.isclose(file_voxel, vm.voxel, rel_tol=1e-6, abs_tol=1e-9):
                    return None, 'mismatch'

                points = data['points']
                rgb = data['rgb']
                if (
                    points.ndim != 2
                    or points.shape[1] != 3
                    or not np.issubdtype(points.dtype, np.floating)
                    or not np.all(np.isfinite(points))
                ):
                    return None, 'broken'
                if rgb.ndim != 2 or rgb.shape != points.shape or rgb.dtype != np.uint8:
                    return None, 'broken'

                if len(points) > 0:
                    pts64 = points.astype(np.float64)
                    idx = np.floor(pts64 / vm.voxel).astype(np.int64)
                    keys = _pack_indices(idx)
                    uniq_keys, first_idx = np.unique(keys, return_index=True)
                    n_cnt = len(uniq_keys)
                    vm._keys = uniq_keys
                    vm._pos = pts64[first_idx].copy()
                    vm._pos_n = np.full(n_cnt, vm.confirm, dtype=np.int32)
                    vm._hits = np.full(n_cnt, vm.confirm, dtype=np.int32)
                    vm._misses = np.zeros(n_cnt, dtype=np.int32)
                    vm._rgb = rgb[first_idx].copy()
                    vm._stored = np.ones(n_cnt, dtype=bool)
                    vm._node_id = np.full(n_cnt, _NO_NODE_ID, dtype=np.int64)
                    vm._unsettled = np.zeros(n_cnt, dtype=bool)

                try:
                    if 'floor_xy' in data.files and 'floor_rgb' in data.files:
                        fxy = data['floor_xy']
                        frgb = data['floor_rgb']
                        if (
                            fxy.ndim == 2
                            and fxy.shape[1] == 2
                            and fxy.dtype == np.float32
                            and np.all(np.isfinite(fxy))
                            and frgb.ndim == 2
                            and frgb.shape == (fxy.shape[0], 3)
                            and frgb.dtype == np.uint8
                        ):
                            floor = FloorColors(vm.voxel)
                            floor._restore(fxy, frgb)
                            vm.floor = floor
                except Exception:
                    pass

                return vm, 'loaded'
        except FileNotFoundError:
            return None, 'none'
        except Exception:
            return None, 'broken'

    def set_nodes(self, nodes: Dict[int, Tuple[float, float]]) -> None:
        """それまでに見たマスを「確か」にし、未結びのマスを一番近いノードへ結ぶ。"""
        self.floor.set_nodes(nodes)
        if len(self._keys) == 0:
            return
        self._unsettled[:] = False
        if not nodes:
            return
        unbound = np.flatnonzero(self._node_id == _NO_NODE_ID)
        if len(unbound) == 0:
            return
        node_ids = np.array(sorted(nodes.keys()), dtype=np.int64)
        node_xy = np.array([nodes[int(k)][:2] for k in node_ids], dtype=np.float64)
        # 大きな地図でも一時配列を膨らませないよう分割して求める
        chunk = 4096
        for start in range(0, len(unbound), chunk):
            sel = unbound[start:start + chunk]
            pxy = self._pos[sel, :2]
            diff = pxy[:, None, :] - node_xy[None, :, :]
            d2 = diff[:, :, 0] * diff[:, :, 0] + diff[:, :, 1] * diff[:, :, 1]
            self._node_id[sel] = node_ids[np.argmin(d2, axis=1)]

    def apply_correction(self, corrections: Dict[int, Tuple[float, np.ndarray]]) -> None:
        """確かでないマスを捨て、残りを各ノードの動きで動かし重複マスをまとめる。"""
        self.floor.apply_correction(corrections)
        if len(self._keys) == 0:
            return
        keep = ~self._unsettled
        if not np.any(keep):
            self._keep_mask(keep)
            return
        if not np.all(keep):
            self._keep_mask(keep)
        if not corrections:
            return

        corr_ids = np.array(sorted(corrections.keys()), dtype=np.int64)
        thetas = np.array([float(corrections[int(k)][0]) for k in corr_ids], dtype=np.float64)
        trans_xy = np.array([corrections[int(k)][1][:2] for k in corr_ids], dtype=np.float64)
        cos_t = np.cos(thetas)
        sin_t = np.sin(thetas)

        # 各マスの node_id に対応する補正番号を引く（無ければ一番近い番号）
        nids = self._node_id
        ins = np.searchsorted(corr_ids, nids)
        left = np.clip(ins - 1, 0, len(corr_ids) - 1)
        right = np.clip(ins, 0, len(corr_ids) - 1)
        dist_left = np.abs(corr_ids[left] - nids)
        dist_right = np.abs(corr_ids[right] - nids)
        pick = np.where(dist_right < dist_left, right, left)

        x = self._pos[:, 0]
        y = self._pos[:, 1]
        c = cos_t[pick]
        s = sin_t[pick]
        t_xy = trans_xy[pick]
        new_pos = self._pos.copy()
        new_pos[:, 0] = c * x - s * y + t_xy[:, 0]
        new_pos[:, 1] = s * x + c * y + t_xy[:, 1]

        new_keys = _pack_indices(np.floor(new_pos / self.voxel).astype(np.int64))
        # 同じマスに集まったものは枚数の大きい方を代表にし、stored は論理和にする
        order = np.lexsort((-self._stored.astype(np.int8), -self._hits, new_keys))
        sk = new_keys[order]
        change = np.empty(len(sk), dtype=bool)
        change[0] = True
        change[1:] = sk[1:] != sk[:-1]
        starts = np.flatnonzero(change)
        rep = order[starts]
        stored_merged = np.maximum.reduceat(self._stored[order].astype(np.uint8), starts).astype(bool)

        self._keys = new_keys[rep]
        self._pos = new_pos[rep]
        self._pos_n = self._pos_n[rep]
        self._hits = self._hits[rep]
        self._misses = self._misses[rep]
        self._rgb = self._rgb[rep]
        self._stored = stored_merged
        self._node_id = self._node_id[rep]
        self._unsettled = self._unsettled[rep]


class GraphTracker:
    """slam_toolbox のノード位置の変化から各ノードの 2D 剛体補正を求める。"""

    def __init__(self, threshold: float = 0.05) -> None:
        if not _is_finite_number(threshold) or float(threshold) < 0.0:
            raise ValueError(f"threshold は 0 以上の有限値で指定してください: {threshold!r}")
        self._threshold = float(threshold)
        self._ref: Optional[Dict[int, np.ndarray]] = None

    @staticmethod
    def _estimate_theta(p_ref: np.ndarray, p_cur: np.ndarray) -> float:
        """基準→現在の点組に 2 次元剛体の回転角を当てはめる。"""
        if len(p_ref) < 2:
            return 0.0
        ref_mean = p_ref.mean(axis=0)
        a = p_ref - ref_mean
        rms = float(math.sqrt(np.mean(np.sum(a * a, axis=1))))
        if rms < _GRAPH_MIN_SPREAD_M:
            return 0.0
        cur_mean = p_cur.mean(axis=0)
        b = p_cur - cur_mean
        c = float(np.sum(a[:, 0] * b[:, 0] + a[:, 1] * b[:, 1]))
        s = float(np.sum(a[:, 0] * b[:, 1] - a[:, 1] * b[:, 0]))
        if c == 0.0 and s == 0.0:
            return 0.0
        return math.atan2(s, c)

    def update(
        self, nodes: Dict[int, Tuple[float, float]]
    ) -> Optional[Dict[int, Tuple[float, np.ndarray]]]:
        """ノード位置を更新し、閾値を超えて動いたときだけ全ノードの補正を返す。"""
        cur = {
            int(k): np.array([float(v[0]), float(v[1])], dtype=np.float64)
            for k, v in nodes.items()
        }
        if not cur:
            return None
        if self._ref is None:
            self._ref = cur
            return None

        # 前にあった番号が 1 つでも消えたら別の地図とみなし基準を入れ直す
        if any(k not in cur for k in self._ref):
            self._ref = cur
            return None

        # 新しく増えた番号は初めて見た位置を基準にする
        for k, p in cur.items():
            if k not in self._ref:
                self._ref[k] = p

        max_disp = max(float(np.linalg.norm(cur[k] - self._ref[k])) for k in self._ref)
        if max_disp <= self._threshold:
            return None

        ids = sorted(self._ref.keys())
        ref_all = np.array([self._ref[k] for k in ids], dtype=np.float64)
        cur_all = np.array([cur[k] for k in ids], dtype=np.float64)
        all_rms = float(math.sqrt(np.mean(np.sum((ref_all - ref_all.mean(axis=0)) ** 2, axis=1))))

        corrections: Dict[int, Tuple[float, np.ndarray]] = {}
        n_ids = len(ids)
        for i, k in enumerate(ids):
            lo = max(0, i - _GRAPH_NEIGHBOR_HALF)
            hi = min(n_ids, i + _GRAPH_NEIGHBOR_HALF + 1)
            p_ref = ref_all[lo:hi]
            p_cur = cur_all[lo:hi]
            rms = float(math.sqrt(np.mean(np.sum((p_ref - p_ref.mean(axis=0)) ** 2, axis=1))))
            if rms < _GRAPH_MIN_SPREAD_M and all_rms >= _GRAPH_MIN_SPREAD_M:
                theta = self._estimate_theta(ref_all, cur_all)
            else:
                theta = self._estimate_theta(p_ref, p_cur)
            c, s = math.cos(theta), math.sin(theta)
            rk = ref_all[i]
            rot_rk = np.array([c * rk[0] - s * rk[1], s * rk[0] + c * rk[1]], dtype=np.float64)
            t = cur_all[i] - rot_rk
            corrections[k] = (theta, t)

        self._ref = cur
        return corrections


class DepthMapSession:
    """会場地図の状態と保存通知に連動して VoxelMap の開閉・保存を管理する。"""

    def __init__(self, path: str, factory: Callable[[], VoxelMap]) -> None:
        self._path = str(path)
        self._factory = factory
        self.map: Optional[VoxelMap] = None
        self.file_state: str = 'none'
        self.mode: str = 'UNLOADED'
        self.instance_id: str = ''
        self._status_key: Optional[Tuple[str, str]] = None
        self._open_date: Optional[datetime.date] = None
        self._day_cache: Optional[Tuple[str, datetime.date, VoxelMap, str]] = None
        self._last_saved_at: Optional[int] = None

    def _load_or_empty(self, instance_id: str) -> None:
        """保存ファイルを読んで開き、使えなければ理由を残して空から始める。"""
        empty = self._factory()
        loaded, reason = VoxelMap.load(
            self._path,
            instance_id,
            voxel=empty.voxel,
            confirm=empty.confirm,
            clear=empty.clear,
            clear_margin=empty.clear_margin,
            max_range=empty.max_range,
        )
        if loaded is not None:
            self.map = loaded
        else:
            self.map = empty
        self.file_state = reason

    def on_status(self, instance_id: str, mode: str, today: datetime.date) -> None:
        """会場地図の状態変化に応じて 3D 地図を切り替える。"""
        iid = str(instance_id)
        md = str(mode)
        key = (iid, md)
        if key == self._status_key:
            return

        # LOCALIZING を抜けるときは当日の分を 1 つだけ取っておく
        if self.mode == 'LOCALIZING' and self.map is not None and self._open_date is not None:
            self._day_cache = (self.instance_id, self._open_date, self.map, self.file_state)

        self._status_key = key
        self.instance_id = iid
        self.mode = md

        if md == 'MAPPING':
            self._day_cache = None
            self._open_date = today
            self._load_or_empty(iid)
        elif md == 'LOCALIZING':
            if (
                self._day_cache is not None
                and self._day_cache[0] == iid
                and self._day_cache[1] == today
            ):
                _, _, cached_map, cached_state = self._day_cache
                self._day_cache = None
                self.map = cached_map
                self.file_state = cached_state
                self._open_date = today
            else:
                self._day_cache = None
                self._open_date = today
                self._load_or_empty(iid)
        else:
            self.map = None
            self._open_date = None
            self.file_state = 'none'

    def on_venue_map(self, saved_at: int, instance_id: str) -> None:
        """会場地図の保存通知を受け、条件を満たすときだけ 3D 地図を保存する。"""
        ts = int(saved_at)
        iid = str(instance_id)
        if self._last_saved_at is None:
            self._last_saved_at = ts
            return
        prev = self._last_saved_at
        self._last_saved_at = ts
        if (
            ts > prev
            and self.mode == 'MAPPING'
            and self.map is not None
            and iid
            and iid == self.instance_id
        ):
            try:
                self.map.save(self._path, iid)
                self.file_state = 'saved'
            except Exception:
                self.file_state = 'save_failed'
