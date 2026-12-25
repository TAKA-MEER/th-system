"""depth_obstacle_core — 深度画像から障害物の点を取り出す純コア。

ROS 非依存（numpy と標準ライブラリのみ）。
DetailedDesign-depthcamera.md §4.1 の手順を 1 枚ずつ状態を持たずに実行する。

座標系:
- 光学フレーム（depth_optical_frame）: x 右・y 下・z 前
- 機体座標（base_footprint）: x 前・y 左・z 上（床が z=0）
- 傾きの符号は ROS と同じ（pitch: 前へ傾く＝下を向くと正、roll: 右へ傾くと正）
"""
from dataclasses import dataclass
import math
from typing import Tuple

import numpy as np

# 床の面推定に使う内部定数（DetailedDesign-depthcamera.md §4.1）
_FLOOR_MAX_TILT_DEG = 6.0
_FLOOR_MAX_TILT_RAD = math.radians(_FLOOR_MAX_TILT_DEG)
_FLOOR_MAX_TILT_TAN = math.tan(_FLOOR_MAX_TILT_RAD)
_FLOOR_MAX_Z_OFFSET_M = 0.05
_FLOOR_CAND_MARGIN_M = 0.02
_FLOOR_MAX_RANGE_M = 3.5
_FLOOR_INLIER_DIST_M = 0.02
_FLOOR_BELOW_DIST_M = 0.03
_FLOOR_MIN_INLIERS = 300
_FLOOR_MIN_SPREAD_M = 0.30
_FLOOR_MAX_BELOW_MIN = 20
_FLOOR_MAX_BELOW_RATIO = 0.015
_FLOOR_RANSAC_ITERS = 128
_FLOOR_RANSAC_CAND_CAP = 400
_FLOOR_RANSAC_CHECK_CAP = 600
_FLOOR_RANSAC_SEED = 0
_FLOOR_IRLS_SCALE_M = 0.005
_FLOOR_IRLS_ITERS = 3

# 孤立点除去（8 近傍）
_ISOLATED_MIN_NEIGHBORS = 2
_ISOLATED_ABS_TOL_M = 0.05
_ISOLATED_REL_TOL = 0.04
_NEIGHBORS_8 = (
    (-1, -1), (-1, 0), (-1, 1),
    (0, -1),           (0, 1),
    (1, -1),  (1, 0),  (1, 1),
)

# ボクセルの 1 次元パックに使える 1 軸あたりの範囲（±2^20）
_VOXEL_KEY_OFFSET = 1 << 20
_VOXEL_KEY_LIMIT = (1 << 20) - 1


def _is_finite_number(value) -> bool:
    """有限の実数か（bool は除く）。"""
    if isinstance(value, bool):
        return False
    try:
        return math.isfinite(float(value))
    except (TypeError, ValueError):
        return False


def _rot_x(rad: float) -> np.ndarray:
    c, s = math.cos(rad), math.sin(rad)
    return np.array([[1.0, 0.0, 0.0], [0.0, c, -s], [0.0, s, c]], dtype=np.float64)


def _rot_y(rad: float) -> np.ndarray:
    c, s = math.cos(rad), math.sin(rad)
    return np.array([[c, 0.0, s], [0.0, 1.0, 0.0], [-s, 0.0, c]], dtype=np.float64)


@dataclass(frozen=True)
class DepthObstacleParams:
    """障害物抽出のパラメータ（既定値は DetailedDesign-depthcamera.md §4）。"""

    min_height: float = 0.10
    max_height: float = 2.0
    max_range: float = 3.0
    voxel: float = 0.05
    tilt_fallback_deg: float = 4.5

    def __post_init__(self) -> None:
        fields = (
            ("min_height", self.min_height),
            ("max_height", self.max_height),
            ("max_range", self.max_range),
            ("voxel", self.voxel),
            ("tilt_fallback_deg", self.tilt_fallback_deg),
        )
        for name, val in fields:
            if not _is_finite_number(val):
                raise ValueError(f"{name} は有限の数値で指定してください: {val!r}")
        if self.min_height < 0.0:
            raise ValueError(f"min_height は 0 以上で指定してください: {self.min_height}")
        if self.max_height < 0.0:
            raise ValueError(f"max_height は 0 以上で指定してください: {self.max_height}")
        if self.max_height <= self.min_height:
            raise ValueError(
                f"max_height ({self.max_height}) は min_height ({self.min_height}) より大きくしてください"
            )
        if self.max_range <= 0.0:
            raise ValueError(f"max_range は正の値で指定してください: {self.max_range}")
        if self.voxel <= 0.0:
            raise ValueError(f"voxel は正の値で指定してください: {self.voxel}")
        if self.tilt_fallback_deg < 0.0 or self.tilt_fallback_deg >= 90.0:
            raise ValueError(
                f"tilt_fallback_deg は 0 以上 90 未満で指定してください: {self.tilt_fallback_deg}"
            )


@dataclass(frozen=True)
class DepthObstacleResult:
    """1 枚分の障害物抽出結果。"""

    points: np.ndarray       # (N, 3) float32、base_footprint（補正後）
    floor_ok: bool
    pitch_deg: float
    roll_deg: float
    rotation: np.ndarray     # (3, 3) float64、光学フレーム -> base_footprint（補正後）
    translation: np.ndarray  # (3,) float64、光学フレーム -> base_footprint（補正後）


def _fit_plane_lsq(points: np.ndarray, weights: np.ndarray = None) -> Tuple[np.ndarray, float]:
    """点群に（重み付き）最小二乗平面 n·p + d = 0（|n|=1, n_z >= 0）を当てはめる。"""
    if weights is None:
        centroid = points.mean(axis=0)
        centered = points - centroid
        cov = centered.T @ centered
    else:
        w_sum = float(np.sum(weights))
        if w_sum <= 1e-12:
            return np.array([0.0, 0.0, 1.0], dtype=np.float64), 0.0
        centroid = (points * weights[:, None]).sum(axis=0) / w_sum
        centered = points - centroid
        cov = (centered * weights[:, None]).T @ centered
    _, eigvecs = np.linalg.eigh(cov)
    normal = eigvecs[:, 0]
    norm = float(np.linalg.norm(normal))
    if norm < 1e-12:
        return np.array([0.0, 0.0, 1.0], dtype=np.float64), 0.0
    normal = normal / norm
    if normal[2] < 0.0:
        normal = -normal
    offset = -float(np.dot(normal, centroid))
    return normal, offset


def _plane_pitch_roll_rad(normal: np.ndarray) -> Tuple[float, float]:
    """上向き単位法線から機体の実際の傾き（pitch, roll [rad]）を求める。

    _depth_scene.render と同じく tilt = Ry(pitch) @ Rx(roll) とすると、
    補正前の座標での床の法線は tilt^T @ [0,0,1] = [-sin(p), cos(p)sin(r), cos(p)cos(r)]。
    """
    pitch = math.asin(max(-1.0, min(1.0, float(-normal[0]))))
    roll = math.atan2(float(normal[1]), float(normal[2]))
    return pitch, roll


def _spread_ok(xy: np.ndarray) -> bool:
    """内点が前後 x・左右 y・主成分の短軸のすべてで十分広がっているか。

    縦向き画像の上端数行のような斜めの細い帯は、x と y の単独の幅が
    0.3 m を超えても短軸が数 cm しかなく傾きが決まらないため、短軸も見る。
    """
    px = np.percentile(xy[:, 0], (5.0, 95.0))
    if (px[1] - px[0]) < _FLOOR_MIN_SPREAD_M:
        return False
    py = np.percentile(xy[:, 1], (5.0, 95.0))
    if (py[1] - py[0]) < _FLOOR_MIN_SPREAD_M:
        return False
    centered = xy - xy.mean(axis=0)
    _, eigvecs = np.linalg.eigh(centered.T @ centered)
    minor = centered @ eigvecs[:, 0]
    pm = np.percentile(minor, (5.0, 95.0))
    return bool((pm[1] - pm[0]) >= _FLOOR_MIN_SPREAD_M)


def _uniform_subsample(pts: np.ndarray, cap: int) -> np.ndarray:
    """点数が cap を超えるとき、決まった間隔で間引く。"""
    n = len(pts)
    if n <= cap:
        return pts
    step = (n + cap - 1) // cap
    return pts[::step]


def _voxelize(points: np.ndarray, voxel: float) -> np.ndarray:
    """voxel ごとの平均点にまとめ、決まった並び（x, y, z の昇順）で返す。"""
    if len(points) == 0:
        return np.empty((0, 3), dtype=np.float32)
    idx = np.floor(points / voxel).astype(np.int64)
    if int(np.max(np.abs(idx))) <= _VOXEL_KEY_LIMIT:
        shifted = idx + _VOXEL_KEY_OFFSET
        keys = (shifted[:, 0] << 42) | (shifted[:, 1] << 21) | shifted[:, 2]
        _, inv, counts = np.unique(keys, return_inverse=True, return_counts=True)
    else:
        _, inv, counts = np.unique(idx, axis=0, return_inverse=True, return_counts=True)
    inv_counts = 1.0 / counts
    out = np.empty((len(counts), 3), dtype=np.float32)
    out[:, 0] = np.bincount(inv, weights=points[:, 0]) * inv_counts
    out[:, 1] = np.bincount(inv, weights=points[:, 1]) * inv_counts
    out[:, 2] = np.bincount(inv, weights=points[:, 2]) * inv_counts
    return out


class DepthObstacleExtractor:
    """深度画像（uint16・mm）から障害物点群を抽出する。"""

    def __init__(
        self,
        K: Tuple[float, float, float, float],
        shape: Tuple[int, int],
        R: np.ndarray,
        t: np.ndarray,
        params: DepthObstacleParams = DepthObstacleParams(),
    ) -> None:
        if len(K) != 4:
            raise ValueError("K は (fx, fy, cx, cy) の 4 要素で指定してください")
        fx, fy, cx, cy = (float(v) for v in K)
        if not all(math.isfinite(v) for v in (fx, fy, cx, cy)) or fx <= 0.0 or fy <= 0.0:
            raise ValueError(f"K の値が不正です: {K!r}")

        if len(shape) != 2:
            raise ValueError("shape は (H, W) の 2 要素で指定してください")
        height, width = int(shape[0]), int(shape[1])
        if height <= 0 or width <= 0:
            raise ValueError(f"shape は正の整数で指定してください: {shape!r}")

        rot = np.array(R, dtype=np.float64, copy=True)
        trans = np.array(t, dtype=np.float64, copy=True)
        if rot.shape != (3, 3) or not np.all(np.isfinite(rot)):
            raise ValueError(f"R は有限の (3, 3) 行列で指定してください: shape={rot.shape}")
        if trans.shape != (3,) or not np.all(np.isfinite(trans)):
            raise ValueError(f"t は有限の (3,) ベクトルで指定してください: shape={trans.shape}")

        self._height = height
        self._width = width
        self._shape = (height, width)
        self._rot = rot
        self._trans = trans
        self._params = params
        self._tan_fallback = math.tan(math.radians(params.tilt_fallback_deg))

        # 毎枚同じ計算（画素ごとの光学光線 -> 補正前 base_footprint 方向の光線）を前計算
        v, u = np.mgrid[0:height, 0:width]
        ray_opt = np.stack(
            [(u - cx) / fx, (v - cy) / fy, np.ones((height, width), dtype=np.float64)],
            axis=-1,
        )
        ray_base = ray_opt @ rot.T
        self._ray_base = np.ascontiguousarray(ray_base)
        self._ray_base_flat = np.ascontiguousarray(ray_base.reshape(-1, 3))

    def _estimate_floor(
        self, near_pts: np.ndarray
    ) -> Tuple[bool, float, float, np.ndarray, np.ndarray]:
        """補正前の近くの全点から床面を推定し、補正後の (R, t) と傾きを返す。"""
        if len(near_pts) < _FLOOR_MIN_INLIERS:
            return False, 0.0, 0.0, self._rot.copy(), self._trans.copy()

        # 床の近くにあり得る候補点を抜く（原点まわり ±6°・±5 cm + 余裕）
        r_orig = np.hypot(near_pts[:, 0], near_pts[:, 1])
        z_limit = _FLOOR_MAX_Z_OFFSET_M + _FLOOR_CAND_MARGIN_M + _FLOOR_MAX_TILT_TAN * r_orig
        cand_pts = near_pts[np.abs(near_pts[:, 2]) <= z_limit]
        if len(cand_pts) < _FLOOR_MIN_INLIERS:
            return False, 0.0, 0.0, self._rot.copy(), self._trans.copy()

        cand_sub = _uniform_subsample(cand_pts, _FLOOR_RANSAC_CAND_CAP)
        check_sub = _uniform_subsample(near_pts, _FLOOR_RANSAC_CHECK_CAP)
        below_limit_sub = max(_FLOOR_MAX_BELOW_MIN, int(_FLOOR_MAX_BELOW_RATIO * len(check_sub)))

        # 毎回同じ種で乱数を作り、前の枚に頼らない決定論的な RANSAC を行う
        rng = np.random.default_rng(_FLOOR_RANSAC_SEED)
        idx = rng.integers(0, len(cand_sub), size=(_FLOOR_RANSAC_ITERS, 3))
        p0 = cand_sub[idx[:, 0]]
        p1 = cand_sub[idx[:, 1]]
        p2 = cand_sub[idx[:, 2]]

        normals = np.cross(p1 - p0, p2 - p0)
        norms = np.linalg.norm(normals, axis=1)
        valid = norms > 1e-6
        if not np.any(valid):
            return False, 0.0, 0.0, self._rot.copy(), self._trans.copy()

        normals = normals[valid] / norms[valid, None]
        p0 = p0[valid]
        flip = normals[:, 2] < 0.0
        normals[flip] = -normals[flip]
        offsets = -np.einsum("ij,ij->i", normals, p0)

        # 傾き ±6° 以内・base_footprint 原点での高さのずれ 5 cm 以内だけ残す
        pitches = np.arcsin(np.clip(-normals[:, 0], -1.0, 1.0))
        rolls = np.arctan2(normals[:, 1], normals[:, 2])
        z0 = -offsets / normals[:, 2]
        geom_ok = (
            (np.abs(pitches) <= _FLOOR_MAX_TILT_RAD)
            & (np.abs(rolls) <= _FLOOR_MAX_TILT_RAD)
            & (np.abs(z0) <= _FLOOR_MAX_Z_OFFSET_M)
        )
        if not np.any(geom_ok):
            return False, 0.0, 0.0, self._rot.copy(), self._trans.copy()

        normals = normals[geom_ok]
        offsets = offsets[geom_ok]

        # 仮説を行列で一括評価（候補だけでなく近くの全点から間引いた集合で検査。高速化のため float32）
        check_f = check_sub.astype(np.float32)
        normals_f = normals.astype(np.float32)
        offsets_f = offsets.astype(np.float32)
        signed = check_f @ normals_f.T + offsets_f  # (M_check, K_hyp)
        below_counts = np.count_nonzero(signed < -_FLOOR_BELOW_DIST_M, axis=0)
        inlier_counts = np.count_nonzero(np.abs(signed) <= _FLOOR_INLIER_DIST_M, axis=0)
        hyp_ok = below_counts <= below_limit_sub
        if not np.any(hyp_ok):
            return False, 0.0, 0.0, self._rot.copy(), self._trans.copy()

        inlier_counts = np.where(hyp_ok, inlier_counts, -1)
        best_i = int(np.argmax(inlier_counts))
        normal = normals[best_i]
        offset = float(offsets[best_i])

        # 近くの全点で内点を取り直し、重み付き最小二乗（IRLS）で仕上げる。
        # 床の手前・奥に立つ壁の下端の画素に傾きが引かれないよう、残差が大きい点を弱める。
        inv_scale2 = 1.0 / (_FLOOR_IRLS_SCALE_M * _FLOOR_IRLS_SCALE_M)
        for _ in range(_FLOOR_IRLS_ITERS):
            signed_all = near_pts @ normal + offset
            inlier_mask = np.abs(signed_all) <= _FLOOR_INLIER_DIST_M
            if int(np.count_nonzero(inlier_mask)) < _FLOOR_MIN_INLIERS:
                return False, 0.0, 0.0, self._rot.copy(), self._trans.copy()
            inliers = near_pts[inlier_mask]
            res = signed_all[inlier_mask]
            weights = 1.0 / (1.0 + (res * res) * inv_scale2)
            normal, offset = _fit_plane_lsq(inliers, weights)

        # 仕上げた面を近くの全点で最終検査
        pitch_rad, roll_rad = _plane_pitch_roll_rad(normal)
        if (
            abs(pitch_rad) > _FLOOR_MAX_TILT_RAD
            or abs(roll_rad) > _FLOOR_MAX_TILT_RAD
            or abs(-offset / normal[2]) > _FLOOR_MAX_Z_OFFSET_M
        ):
            return False, 0.0, 0.0, self._rot.copy(), self._trans.copy()

        signed_final = near_pts @ normal + offset
        below_all = int(np.sum(signed_final < -_FLOOR_BELOW_DIST_M))
        below_limit_all = max(_FLOOR_MAX_BELOW_MIN, int(_FLOOR_MAX_BELOW_RATIO * len(near_pts)))
        if below_all > below_limit_all:
            return False, 0.0, 0.0, self._rot.copy(), self._trans.copy()

        inliers_final = near_pts[np.abs(signed_final) <= _FLOOR_INLIER_DIST_M]
        if len(inliers_final) < _FLOOR_MIN_INLIERS:
            return False, 0.0, 0.0, self._rot.copy(), self._trans.copy()

        if not _spread_ok(inliers_final[:, :2]):
            return False, 0.0, 0.0, self._rot.copy(), self._trans.copy()

        # tilt = Ry(pitch) @ Rx(roll) で法線を +z へ、d の平行移動で面を z=0 へ合わせる
        tilt = _rot_y(pitch_rad) @ _rot_x(roll_rad)
        rot_corr = tilt @ self._rot
        trans_corr = tilt @ self._trans
        trans_corr[2] += offset
        return True, math.degrees(pitch_rad), math.degrees(roll_rad), rot_corr, trans_corr

    def process(self, depth_mm: np.ndarray) -> DepthObstacleResult:
        """深度画像 (H, W) uint16 [mm] から障害物の点群を返す。"""
        if not isinstance(depth_mm, np.ndarray):
            raise ValueError("depth_mm は numpy.ndarray で指定してください")
        if depth_mm.shape != self._shape or depth_mm.dtype != np.uint16:
            raise ValueError(
                f"depth_mm は shape={self._shape}, dtype=uint16 で指定してください: "
                f"got shape={depth_mm.shape}, dtype={depth_mm.dtype}"
            )

        valid = depth_mm > 0
        if not np.any(valid):
            return DepthObstacleResult(
                points=np.empty((0, 3), dtype=np.float32),
                floor_ok=False,
                pitch_deg=0.0,
                roll_deg=0.0,
                rotation=self._rot.copy(),
                translation=self._trans.copy(),
            )

        depth_m = depth_mm.astype(np.float64) * 0.001
        valid_flat = valid.ravel()
        depth_valid = depth_m.ravel()[valid_flat]

        # 1. 補正前の base_footprint 座標へ戻す
        pts_uncorr = self._ray_base_flat[valid_flat] * depth_valid[:, None] + self._trans

        # 2. 床の面推定（カメラ真下からの水平距離 _FLOOR_MAX_RANGE_M 以内の全点を使う）
        r_cam_uncorr = np.hypot(
            pts_uncorr[:, 0] - self._trans[0],
            pts_uncorr[:, 1] - self._trans[1],
        )
        near_pts = pts_uncorr[r_cam_uncorr <= _FLOOR_MAX_RANGE_M]
        floor_ok, pitch_deg, roll_deg, rot_corr, trans_corr = self._estimate_floor(near_pts)

        # 補正後の座標（床が見えないときは元の R・t なのでそのまま使う）
        if floor_ok:
            tilt = _rot_y(math.radians(pitch_deg)) @ _rot_x(math.radians(roll_deg))
            pts_corr = pts_uncorr @ tilt.T
            pts_corr[:, 2] += trans_corr[2] - float((tilt @ self._trans)[2])
        else:
            pts_corr = pts_uncorr

        # 3. 水平距離（補正後カメラの真下から）と高さで障害物候補を選ぶ
        params = self._params
        r_cam = np.hypot(pts_corr[:, 0] - trans_corr[0], pts_corr[:, 1] - trans_corr[1])
        if floor_ok:
            z_min = params.min_height
        else:
            z_min = params.min_height + self._tan_fallback * r_cam
        cand_valid = (
            (r_cam <= params.max_range)
            & (pts_corr[:, 2] >= z_min)
            & (pts_corr[:, 2] <= params.max_height)
        )
        if not np.any(cand_valid):
            return DepthObstacleResult(
                points=np.empty((0, 3), dtype=np.float32),
                floor_ok=floor_ok,
                pitch_deg=pitch_deg,
                roll_deg=roll_deg,
                rotation=rot_corr,
                translation=trans_corr,
            )

        cand_mask = np.zeros(self._height * self._width, dtype=bool)
        cand_mask[valid_flat] = cand_valid
        cand_mask_2d = cand_mask.reshape(self._shape)

        # 4. 孤立点除去（8 近傍に候補かつ奥行き差が max(5cm, 4%) 以内の画素が 2 つ以上）
        height, width = self._shape
        tol = np.maximum(_ISOLATED_ABS_TOL_M, _ISOLATED_REL_TOL * depth_m)
        neighbor_count = np.zeros(self._shape, dtype=np.uint8)
        for dv, du in _NEIGHBORS_8:
            src_v = slice(max(0, -dv), height - max(0, dv))
            src_u = slice(max(0, -du), width - max(0, du))
            dst_v = slice(max(0, dv), height - max(0, -dv))
            dst_u = slice(max(0, du), width - max(0, -du))
            match = cand_mask_2d[src_v, src_u] & (
                np.abs(depth_m[dst_v, dst_u] - depth_m[src_v, src_u]) <= tol[dst_v, dst_u]
            )
            neighbor_count[dst_v, dst_u] += match

        keep_mask_2d = cand_mask_2d & (neighbor_count >= _ISOLATED_MIN_NEIGHBORS)
        if not np.any(keep_mask_2d):
            return DepthObstacleResult(
                points=np.empty((0, 3), dtype=np.float32),
                floor_ok=floor_ok,
                pitch_deg=pitch_deg,
                roll_deg=roll_deg,
                rotation=rot_corr,
                translation=trans_corr,
            )

        keep_in_valid = keep_mask_2d.ravel()[valid_flat]
        keep_pts = pts_corr[keep_in_valid]

        # 5. voxel ごとに 1 点（平均）にまとめる
        vox_pts = _voxelize(keep_pts, params.voxel)
        return DepthObstacleResult(
            points=vox_pts,
            floor_ok=floor_ok,
            pitch_deg=pitch_deg,
            roll_deg=roll_deg,
            rotation=rot_corr,
            translation=trans_corr,
        )
