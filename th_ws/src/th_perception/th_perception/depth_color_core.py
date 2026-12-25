"""depth_color_core — 床の色と真上から見た絵の純コア。

ROS 非依存（numpy と標準ライブラリのみ）。
仕様: Spec-webui.md §6.1・DetailedDesign-depthcamera.md §9
"""
import math
import struct
import zlib

import numpy as np

# 2 次元ボクセル鍵の 1 軸あたりの範囲（±2^25）
_KEY_BITS = 26
_KEY_MASK = (1 << _KEY_BITS) - 1
_KEY_OFFSET = 1 << (_KEY_BITS - 1)
_KEY_LIMIT = _KEY_OFFSET - 1

# まだノード番号に結んでいない印
_NO_NODE_ID = -1

# 床面からの許容高さ [m]・保存から読んだマスの回数
_FLOOR_Z_TOL = 0.03
_LOADED_COUNT = 8


def _pack_keys(idx: np.ndarray) -> np.ndarray:
    """整数ボクセル座標 (N, 2) int64 を順序を保つ int64 鍵へ詰める。"""
    if len(idx) == 0:
        return np.empty(0, dtype=np.int64)
    if int(np.max(np.abs(idx))) > _KEY_LIMIT:
        raise ValueError("ボクセル座標が int64 鍵の表現範囲を超えました")
    shifted = idx.astype(np.int64, copy=False) + _KEY_OFFSET
    return (shifted[:, 0] << _KEY_BITS) | shifted[:, 1]


def _is_grey_or_black(rgb: np.ndarray) -> np.ndarray:
    """色なしの印（灰 128・真っ黒）か。"""
    return np.all(rgb == 128, axis=-1) | np.all(rgb == 0, axis=-1)


def floor_samples(depth_mm, rgb, K, R, t, max_range):
    """深度画像から床（z=0 ±3 cm）の色付き画素を世界座標で返す。"""
    fx, fy, cx, cy = (float(v) for v in K)
    depth = np.asarray(depth_mm)
    color = np.asarray(rgb)
    if depth.ndim != 2:
        raise ValueError(f"depth_mm は 2 次元で指定してください: shape={depth.shape}")
    height, width = depth.shape
    if color.shape != (height, width, 3):
        raise ValueError(
            f"rgb は ({height}, {width}, 3) で指定してください: shape={color.shape}")

    mask = depth > 0
    if not np.any(mask):
        return np.empty((0, 2), dtype=np.float64), np.empty((0, 3), dtype=np.uint8)

    z = depth[mask].astype(np.float64) * 0.001
    vv, uu = np.nonzero(mask)
    x = (uu.astype(np.float64) - cx) / fx * z
    y = (vv.astype(np.float64) - cy) / fy * z
    rot = np.asarray(R, dtype=np.float64)
    trans = np.asarray(t, dtype=np.float64)
    px = x * rot[0, 0] + y * rot[0, 1] + z * rot[0, 2] + trans[0]
    py = x * rot[1, 0] + y * rot[1, 1] + z * rot[1, 2] + trans[1]
    pz = x * rot[2, 0] + y * rot[2, 1] + z * rot[2, 2] + trans[2]
    keep = (
        (np.abs(pz) <= _FLOOR_Z_TOL)
        & (np.hypot(px - trans[0], py - trans[1]) <= float(max_range))
    )
    if not np.any(keep):
        return np.empty((0, 2), dtype=np.float64), np.empty((0, 3), dtype=np.uint8)
    xy = np.stack((px[keep], py[keep]), axis=1)
    cols = color[mask][keep].astype(np.uint8, copy=False)
    colored = np.any(cols != 0, axis=1)
    if np.any(colored):
        return xy[colored], cols[colored]
    # 床に色が全く無い枚は、画像内の色から代表色を作って半分に間引く
    frame_cols = color[np.any(color != 0, axis=2)]
    if len(frame_cols) == 0:
        return np.empty((0, 2), dtype=np.float64), np.empty((0, 3), dtype=np.uint8)
    rep = frame_cols[0].astype(np.uint8)
    xy = xy[::2]
    return xy, np.repeat(rep[None, :], len(xy), axis=0)


class FloorColors:
    """会場地図の 5 cm のマスごとの床の色（障害物の 3D 地図と一緒に動く）。"""

    def __init__(self, voxel: float) -> None:
        if isinstance(voxel, bool):
            raise ValueError(f"voxel は正の有限値で指定してください: {voxel!r}")
        try:
            v = float(voxel)
        except (TypeError, ValueError):
            raise ValueError(f"voxel は正の有限値で指定してください: {voxel!r}")
        if not math.isfinite(v) or v <= 0.0:
            raise ValueError(f"voxel は正の有限値で指定してください: {voxel!r}")
        self.voxel = v
        self._keys = np.empty(0, dtype=np.int64)
        self._pos = np.empty((0, 2), dtype=np.float64)
        self._rgb = np.empty((0, 3), dtype=np.float64)
        self._count = np.empty(0, dtype=np.int64)
        self._node_id = np.empty(0, dtype=np.int64)
        self._unsettled = np.empty(0, dtype=bool)

    def __len__(self) -> int:
        return int(len(self._keys))

    def _keep_mask(self, mask: np.ndarray) -> None:
        self._keys = self._keys[mask]
        self._pos = self._pos[mask]
        self._rgb = self._rgb[mask]
        self._count = self._count[mask]
        self._node_id = self._node_id[mask]
        self._unsettled = self._unsettled[mask]

    def _insert_sorted_new(
        self,
        keys: np.ndarray,
        pos: np.ndarray,
        rgb: np.ndarray,
        counts: np.ndarray,
        node_ids: np.ndarray,
        unsettled: np.ndarray,
    ) -> None:
        if len(keys) == 0:
            return
        if len(self._keys) == 0:
            self._keys = keys
            self._pos = pos
            self._rgb = rgb
            self._count = counts
            self._node_id = node_ids
            self._unsettled = unsettled
            return
        n_old = len(self._keys)
        n_new = len(keys)
        n_tot = n_old + n_new
        ins_pos = np.searchsorted(self._keys, keys)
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

        self._keys = _merge(self._keys, keys)
        self._pos = _merge(self._pos, pos)
        self._rgb = _merge(self._rgb, rgb).astype(np.float64, copy=False)
        self._count = _merge(self._count, counts)
        self._node_id = _merge(self._node_id, node_ids)
        self._unsettled = _merge(self._unsettled, unsettled)

    def paint(self, xy, rgb, node_id: int = 0) -> None:
        """1 枚分の床の色を、マスごとに平均して取り込む。"""
        pts = np.asarray(xy, dtype=np.float64)
        col = np.asarray(rgb, dtype=np.float64)
        if pts.size == 0 or col.size == 0:
            return
        if pts.ndim != 2 or pts.shape[1] != 2:
            raise ValueError(f"xy は (N, 2) で指定してください: shape={pts.shape}")
        if col.shape != (len(pts), 3):
            raise ValueError(f"rgb は (N, 3) で指定してください: shape={col.shape}")
        finite = np.all(np.isfinite(pts), axis=1)
        if not np.all(finite):
            pts = pts[finite]
            col = col[finite]
            if len(pts) == 0:
                return

        idx = np.floor(pts / self.voxel).astype(np.int64)
        keys = _pack_keys(idx)
        uniq, inv, counts = np.unique(keys, return_inverse=True, return_counts=True)
        inv_counts = 1.0 / counts
        gxy = np.empty((len(uniq), 2), dtype=np.float64)
        gxy[:, 0] = np.bincount(inv, weights=pts[:, 0]) * inv_counts
        gxy[:, 1] = np.bincount(inv, weights=pts[:, 1]) * inv_counts
        grgb = np.empty((len(uniq), 3), dtype=np.float64)
        for j in range(3):
            grgb[:, j] = np.bincount(inv, weights=col[:, j]) * inv_counts

        new_mask = np.ones(len(uniq), dtype=bool)
        if len(self._keys) > 0:
            pos = np.searchsorted(self._keys, uniq)
            in_bounds = pos < len(self._keys)
            matched = np.zeros(len(uniq), dtype=bool)
            matched[in_bounds] = self._keys[pos[in_bounds]] == uniq[in_bounds]
            if np.any(matched):
                sel = pos[matched]
                new_count = self._count[sel] + 1
                alpha = np.maximum(1.0 / new_count, 0.125)
                self._rgb[sel] += (grgb[matched] - self._rgb[sel]) * alpha[:, None]
                self._pos[sel] += (gxy[matched] - self._pos[sel]) / new_count[:, None]
                self._count[sel] = new_count
                new_mask = ~matched

        if np.any(new_mask):
            nk = uniq[new_mask]
            n = len(nk)
            self._insert_sorted_new(
                nk,
                gxy[new_mask],
                grgb[new_mask],
                np.ones(n, dtype=np.int64),
                np.full(n, int(node_id), dtype=np.int64),
                np.ones(n, dtype=bool),
            )

    def cells(self):
        """全マスの代表位置 (N, 2) float と色 (N, 3) uint8 を返す。"""
        if len(self._keys) == 0:
            return (
                np.empty((0, 2), dtype=np.float64),
                np.empty((0, 3), dtype=np.uint8),
            )
        rgb = np.clip(np.rint(self._rgb), 0.0, 255.0).astype(np.uint8)
        return self._pos.copy(), rgb

    def set_nodes(self, nodes) -> None:
        """それまでに見たマスを確かにし、番号の無いマスを近いノードへ結ぶ。"""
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
        chunk = 4096
        for start in range(0, len(unbound), chunk):
            sel = unbound[start:start + chunk]
            pxy = self._pos[sel]
            diff = pxy[:, None, :] - node_xy[None, :, :]
            d2 = diff[:, :, 0] * diff[:, :, 0] + diff[:, :, 1] * diff[:, :, 1]
            self._node_id[sel] = node_ids[np.argmin(d2, axis=1)]

    def apply_correction(self, corrections) -> None:
        """確かでないマスを捨て、残りをノードの動きで動かし重複マスをまとめる。"""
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
        trans_xy = np.array(
            [np.asarray(corrections[int(k)][1], dtype=np.float64)[:2] for k in corr_ids],
            dtype=np.float64,
        )
        cos_t = np.cos(thetas)
        sin_t = np.sin(thetas)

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
        new_pos = np.column_stack((c * x - s * y + t_xy[:, 0], s * x + c * y + t_xy[:, 1]))
        new_keys = _pack_keys(np.floor(new_pos / self.voxel).astype(np.int64))

        order = np.lexsort((-self._count, new_keys))
        sk = new_keys[order]
        change = np.empty(len(sk), dtype=bool)
        change[0] = True
        change[1:] = sk[1:] != sk[:-1]
        rep = order[np.flatnonzero(change)]

        self._keys = new_keys[rep]
        self._pos = new_pos[rep]
        self._rgb = self._rgb[rep]
        self._count = self._count[rep]
        self._node_id = self._node_id[rep]
        self._unsettled = self._unsettled[rep]

    def _restore(self, xy, rgb) -> None:
        """保存から読んだ床を、番号なし・回数 8・確定済みとして入れる。"""
        pts = np.asarray(xy, dtype=np.float64)
        cols = np.asarray(rgb, dtype=np.float64)
        if len(pts) == 0:
            return
        keys = _pack_keys(np.floor(pts / self.voxel).astype(np.int64))
        uniq, first = np.unique(keys, return_index=True)
        self._keys = uniq
        self._pos = pts[first].copy()
        self._rgb = cols[first].copy()
        self._count = np.full(len(uniq), _LOADED_COUNT, dtype=np.int64)
        self._node_id = np.full(len(uniq), _NO_NODE_ID, dtype=np.int64)
        self._unsettled = np.zeros(len(uniq), dtype=bool)


def draw_picture(floor, points, points_rgb, voxel, max_px=1000):
    """床の色の上に障害物を重ねた真上から見た RGBA の絵を作る。"""
    floor_xy, floor_rgb = floor
    fxy = np.asarray(floor_xy, dtype=np.float64).reshape(-1, 2)
    frgb = np.asarray(floor_rgb, dtype=np.uint8).reshape(-1, 3)
    pts = np.asarray(points, dtype=np.float64).reshape(-1, 3)
    prgb = np.asarray(points_rgb, dtype=np.uint8).reshape(-1, 3)
    if len(frgb) != len(fxy):
        raise ValueError("床の位置と色の数が一致しません")
    if len(prgb) != len(pts):
        raise ValueError("障害物の位置と色の数が一致しません")

    # 有限の床マス
    if len(fxy) > 0:
        ok = np.all(np.isfinite(fxy), axis=1)
        fxy = fxy[ok]
        frgb = frgb[ok]
    if len(fxy) > 0:
        fix = np.floor(fxy[:, 0] / voxel).astype(np.int64)
        fiy = np.floor(fxy[:, 1] / voxel).astype(np.int64)
    else:
        fix = np.empty(0, dtype=np.int64)
        fiy = np.empty(0, dtype=np.int64)

    # 同じマスでは z の高い方を採り、色なしの印は描かない
    if len(pts) > 0:
        ok = np.all(np.isfinite(pts), axis=1)
        pts = pts[ok]
        prgb = prgb[ok]
    if len(pts) > 0:
        pix = np.floor(pts[:, 0] / voxel).astype(np.int64)
        piy = np.floor(pts[:, 1] / voxel).astype(np.int64)
        pkeys = _pack_keys(np.column_stack((pix, piy)))
        order = np.lexsort((pts[:, 2], pkeys))
        sk = pkeys[order]
        last = np.empty(len(sk), dtype=bool)
        last[:-1] = sk[:-1] != sk[1:]
        last[-1] = True
        top = order[last]
        visible = ~_is_grey_or_black(prgb[top])
        top = top[visible]
        oix = pix[top]
        oiy = piy[top]
        orgb = prgb[top]
    else:
        oix = np.empty(0, dtype=np.int64)
        oiy = np.empty(0, dtype=np.int64)
        orgb = np.empty((0, 3), dtype=np.uint8)

    if len(fix) == 0 and len(oix) == 0:
        return None

    min_ix = int(fix.min()) if len(fix) else int(oix.min())
    max_ix = int(fix.max()) if len(fix) else int(oix.max())
    min_iy = int(fiy.min()) if len(fiy) else int(oiy.min())
    max_iy = int(fiy.max()) if len(fiy) else int(oiy.max())
    if len(oix):
        min_ix = min(min_ix, int(oix.min()))
        max_ix = max(max_ix, int(oix.max()))
        min_iy = min(min_iy, int(oiy.min()))
        max_iy = max(max_iy, int(oiy.max()))

    w_cells = max_ix - min_ix + 1
    h_cells = max_iy - min_iy + 1
    factor = max(1, (max(w_cells, h_cells) + int(max_px) - 1) // int(max_px))

    grid = np.zeros((h_cells, w_cells, 4), dtype=np.uint8)
    if len(fix):
        cx = fix - min_ix
        cy = fiy - min_iy
        grid[cy, cx, :3] = frgb
        grid[cy, cx, 3] = 255
    if len(oix):
        cx = oix - min_ix
        cy = oiy - min_iy
        grid[cy, cx, :3] = orgb
        grid[cy, cx, 3] = 255

    out_w = (w_cells + factor - 1) // factor
    out_h = (h_cells + factor - 1) // factor
    if factor > 1:
        pad_h = out_h * factor - h_cells
        pad_w = out_w * factor - w_cells
        if pad_h or pad_w:
            grid = np.pad(grid, ((0, pad_h), (0, pad_w), (0, 0)))
        blocks = grid.reshape(out_h, factor, out_w, factor, 4).transpose(0, 2, 1, 3, 4)
        cand = blocks.reshape(out_h, out_w, factor * factor, 4)
        has = np.any(cand[..., 3] > 0, axis=-1)
        pick = np.argmax(cand[..., 3] > 0, axis=-1)
        rr = np.arange(out_h)[:, None]
        cc = np.arange(out_w)[None, :]
        selected = cand[rr, cc, pick]
        out = np.zeros((out_h, out_w, 4), dtype=np.uint8)
        out[has] = selected[has]
    else:
        out = grid

    out = np.ascontiguousarray(out[::-1])
    return out, float(voxel * factor), float(min_ix * voxel), float(min_iy * voxel)


def encode_png_rgba(rgba):
    """RGBA (H, W, 4) uint8 の PNG を作る（フィルターは全行 0）。"""
    arr = np.ascontiguousarray(rgba, dtype=np.uint8)
    if arr.ndim != 3 or arr.shape[2] != 4:
        raise ValueError(f"rgba は (H, W, 4) で指定してください: shape={arr.shape}")
    height, width = arr.shape[0], arr.shape[1]
    raw = np.zeros((height, 1 + 4 * width), dtype=np.uint8)
    raw[:, 1:] = arr.reshape(height, 4 * width)

    def chunk(kind: bytes, body: bytes) -> bytes:
        return (
            struct.pack('>I', len(body))
            + kind
            + body
            + struct.pack('>I', zlib.crc32(kind + body) & 0xFFFFFFFF)
        )

    return (
        b'\x89PNG\r\n\x1a\n'
        + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 6, 0, 0, 0))
        + chunk(b'IDAT', zlib.compress(raw.tobytes(), 6))
        + chunk(b'IEND', b'')
    )
