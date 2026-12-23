"""
follow_core.py
==============
追従走行（FOLLOW）の走行ロジック（ROS2 非依存）。

DetailedDesign-transit §1.4（2026-12-15 改定）のとおり:
  - 軌跡は odom 座標。RUN に入った時点で「機体位置→対象位置」から始め直す
    （CONFIRM で対象が左右に動いた分はなぞらない）。
  - `get_trail_goal()`（対象から一定距離遡った点）は使わない。対象が離れると
    角をショートカットするため。機体側の進み具合（advance_index と軌跡に沿った
    先読み）で目標を取る。pure-pursuit の進み判定とランプは
    route_replay_core の関数をそのまま使う。
  - 残り = min(対象との直線距離, 軌跡に沿った残り)。停止・減速距離は機体前面基準から導く。
    近づいて止まったあとの再開では軌跡を始め直す。
  - 速度 = min(巡航, √(2・減速度・(残り−停止距離))) × max(0, cos(方位差))。
    cos が 0 以下（真後ろ・真横）なら v=0 でその場旋回（下駄 0.2 は使わない）。
    後退は一切しない。
  - CONFIRM は角速度だけ（v は必ず 0）。許容角の内側では w=0。
  - 人の軌跡の帯の中で、機体の長方形を clearance だけ広げた経路を走査点と照合し、
    通れる横ずれを選ぶ。対象の脚は対象位置からの距離で除外する。
    点が obstacle_min_points 以上で不可、全候補不可なら直ちに停止し、
    unblocked_hold_ms 空いてから再開する（blocked_hold_ms で遅らせない）。
  - 姿勢なし・対象なし・スキャンなしは停止（スキャンの鮮度はノードが見る）。
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import List, Optional, Sequence, Tuple

from .route_replay_core import ReplayParams, advance_index, normalize_angle, ramp_toward

Point2D = Tuple[float, float]
Pose2D = Tuple[float, float, float]


@dataclass
class FollowParams:
    cruise_mps: float = 0.45                 # min(follow_cruise_mps, v_max)（ノードで解決）
    lookahead_m: float = 0.6                 # 軌跡に沿った先読み距離
    stop_from_front_m: float = 1.0           # 機体前面から対象まで停止距離
    slow_from_front_m: float = 1.5           # 機体前面から対象まで減速開始距離
    linear_accel_mps2: float = 0.5           # 前進のランプ
    yaw_rate_rps: float = 0.9                # min(follow_yaw_rate_rps, w_max)（ノードで解決）
    angular_accel_rps2: float = 1.5          # 旋回のランプ
    yaw_gain: float = 2.0                    # 方位差への比例ゲイン
    face_tolerance_rad: float = 0.1          # CONFIRM で「向いた」とみなす許容角
    follow_stop_distance_m: float = 0.675    # A2c で照合する導出下限
    body_half_length_m: float = 0.275
    body_length_m: float = 0.55
    body_width_m: float = 0.55
    band_margin_m: float = 0.1
    avoid_clearance_m: float = 0.05
    band_step_m: float = 0.02
    resume_band_m: float = 0.3               # 停止→再開の帯
    trail_sample_interval_m: float = 0.05    # 軌跡に点を足す最小間隔
    obstacle_stop_distance_m: float = 0.72   # 挙動ノード側の障害物判定距離
    obstacle_cone_half_width_rad: float = 0.5
    obstacle_min_points: int = 3
    unblocked_hold_ms: int = 500             # 塞がり解消後の再開待ち
    trail_max_points: int = 2000             # 軌跡の上限（古い点から捨てる）
    arrive_dist_m: float = 0.20              # advance_index の「次の点に近い」判定
    person_exclude_tolerance_m: float = 0.3  # 対象の脚とみなす距離の近さ（mapless と同値）
    # 進もうとしても動けないまま帯の内側に居たら「近づいて止まった」とみなす
    # （obstacle_limiter が対象の脚で先に止めるため。DetailedDesign-transit §1.4-4）。
    # 発進の加加速度制限（0.5 m/s³）でも 1 秒で 0.08 m 進むので、発進とは区別できる。
    held_ms: int = 1000
    held_move_m: float = 0.02

    @property
    def stop_distance_m(self) -> float:
        return self.body_half_length_m + self.stop_from_front_m

    @property
    def slow_distance_m(self) -> float:
        return self.body_half_length_m + self.slow_from_front_m

    @property
    def decel_mps2(self) -> float:
        span = self.slow_distance_m - self.stop_distance_m
        if span <= 0.0:
            return 0.0
        return self.cruise_mps * self.cruise_mps / (2.0 * span)


@dataclass
class FollowOutput:
    v: float = 0.0
    w: float = 0.0
    reason: str = "tracking"
    remaining_m: float = math.inf
    # reason が "obstacle" のときだけ: 止めている物の点（update に渡した
    # robot_pose の機体基準。x=前・y=左。近い順に HOLD_POINTS_MAX まで）。
    hold_points: Tuple[Point2D, ...] = ()


HOLD_POINTS_MAX = 64


def hold_reason(reason: str) -> str:
    """FollowOutput.reason を画面へ届ける理由（/follow/hold）にまとめる。

    "obstacle"（塞がりが解けて待つ "obstacle_hold" を含む）か "person_close"。
    それ以外（no_scan・no_pose・no_target・tracking など）は ""。
    """
    if reason in ("obstacle", "obstacle_hold"):
        return "obstacle"
    if reason == "person_close":
        return "person_close"
    return ""


def _finite(x) -> bool:
    return isinstance(x, (int, float)) and math.isfinite(float(x))


def _valid_xy(p) -> bool:
    return p is not None and len(p) >= 2 and _finite(p[0]) and _finite(p[1])


def count_obstacle_points(
    angles: Sequence[float],
    ranges: Sequence[float],
    direction_rad: float,
    half_width_rad: float,
    max_dist_m: float,
    person_angle_rad: Optional[float] = None,
    person_range_m: Optional[float] = None,
    person_exclude_tolerance_m: float = 0.3,
) -> int:
    """進む方向の扇の中で、判定距離より近くにある点の数を返す。

    mapless_follow_core.is_path_blocked() と同じ規則（有限レンジだけ・扇の内側・
    inf/nan は無し）だが、「1 点でもあり」ではなく点数を数え、呼び出し側が
    obstacle_min_points と比べる。対象の脚の除外は角度と距離の両方が近い点
    だけ（対象より手前の障害物は距離が離れるため除かれない）。
    """
    n = 0
    for angle, r in zip(angles, ranges):
        if not _finite(angle) or not _finite(r) or r < 0.0 or r >= max_dist_m:
            continue
        diff = normalize_angle(float(angle) - direction_rad)
        if abs(diff) > half_width_rad:
            continue
        if person_angle_rad is not None and person_range_m is not None:
            pdiff = normalize_angle(float(angle) - person_angle_rad)
            if abs(pdiff) <= half_width_rad and abs(float(r) - person_range_m) <= person_exclude_tolerance_m:
                continue
        n += 1
    return n


class FollowCore:
    """軌跡・添字・停止帯・塞がり保持・ランプを抱える追従コア。"""

    def __init__(self, params: FollowParams | None = None):
        self.params = params or FollowParams()
        self.trail: List[Pose2D] = []
        self.index = 0
        self.stopped_close = False
        self._blocked = False
        self._clear_since_ms: Optional[float] = None
        self._held_ref: Optional[Tuple[float, float, float]] = None   # (x, y, 時刻 ms)
        self._prev_v = 0.0
        self._prev_w = 0.0
        self.lateral_offset_m = 0.0
        self.follow_path: List[Pose2D] = []

    # ── 軌跡の管理 ──────────────────────────────────────
    def reset(self) -> None:
        """軌跡と停止・塞がり・ランプを全部捨てる（SELECT に落ちた／FOLLOW を抜けた）。"""
        self.trail = []
        self.index = 0
        self.stopped_close = False
        self._blocked = False
        self._clear_since_ms = None
        self._held_ref = None
        self._prev_v = 0.0
        self._prev_w = 0.0
        self.lateral_offset_m = 0.0
        self.follow_path = []

    def begin_run(self, robot_pose: Pose2D, target_abs: Point2D) -> None:
        """RUN に入った時点で軌跡を「機体位置→対象位置」から始め直す。"""
        self.trail = [(float(robot_pose[0]), float(robot_pose[1]), 0.0),
                      (float(target_abs[0]), float(target_abs[1]), 0.0)]
        self.index = 0
        self._blocked = False
        self._clear_since_ms = None
        self._held_ref = None
        self.lateral_offset_m = 0.0
        self.follow_path = []

    def add_point(self, target_abs: Point2D) -> None:
        """対象の絶対位置を軌跡に足す（間隔未満なら足さない）。"""
        if not _valid_xy(target_abs):
            return
        p = (float(target_abs[0]), float(target_abs[1]), 0.0)
        if not self.trail:
            self.trail = [p]
            self.index = 0
            return
        lx, ly, _ = self.trail[-1]
        if math.hypot(p[0] - lx, p[1] - ly) < self.params.trail_sample_interval_m:
            return
        self.trail.append(p)
        while len(self.trail) > self.params.trail_max_points:
            self.trail.pop(0)
            self.index = max(0, self.index - 1)

    def resume_from_pause(self, robot_pose: Pose2D) -> None:
        """PAUSE→RUN: 今の添字以降で機体に一番近い点から続ける（同じ近さなら手前）。"""
        self._held_ref = None
        if not self.trail:
            return
        rx, ry = float(robot_pose[0]), float(robot_pose[1])
        best_i = max(0, min(self.index, len(self.trail) - 1))
        best_d2 = math.inf
        for i in range(best_i, len(self.trail)):
            dx = self.trail[i][0] - rx
            dy = self.trail[i][1] - ry
            d2 = dx * dx + dy * dy
            if d2 < best_d2 - 1e-12:
                best_d2 = d2
                best_i = i
        self.index = best_i

    # ── 軌跡に沿った残りと先読み目標 ──────────────────────
    def _projection(self, robot_pose: Pose2D):
        """機体を添字以降の軌跡へ射影し、残距離・射影点・線分を返す。"""
        pts = self.trail
        if not pts:
            return math.inf, (float(robot_pose[0]), float(robot_pose[1])), []
        if len(pts) == 1:
            point = (pts[0][0], pts[0][1])
            return math.hypot(point[0] - robot_pose[0], point[1] - robot_pose[1]), point, []
        start = max(0, min(self.index, len(pts) - 2))
        segments = []
        acc = 0.0
        best_d2 = math.inf
        best_along = 0.0
        projection = (pts[start][0], pts[start][1])
        for i in range(start, len(pts) - 1):
            x0, y0, _ = pts[i]
            x1, y1, _ = pts[i + 1]
            length = math.hypot(x1 - x0, y1 - y0)
            segments.append((x0, y0, x1, y1, length, acc))
            t = 0.0 if length <= 1e-12 else max(0.0, min(1.0,
                ((robot_pose[0] - x0) * (x1 - x0) + (robot_pose[1] - y0) * (y1 - y0)) / (length * length)))
            cx, cy = x0 + t * (x1 - x0), y0 + t * (y1 - y0)
            d2 = (robot_pose[0] - cx) ** 2 + (robot_pose[1] - cy) ** 2
            if d2 < best_d2 - 1e-12:
                best_d2 = d2
                best_along = acc + t * length
                projection = (cx, cy)
            acc += length
        remaining_segments = []
        relative_start = 0.0
        for x0, y0, x1, y1, length, segment_start in segments:
            segment_end = segment_start + length
            if segment_end <= best_along + 1e-12 or length <= 1e-12:
                continue
            t0 = max(0.0, min(1.0, (best_along - segment_start) / length))
            sx, sy = x0 + t0 * (x1 - x0), y0 + t0 * (y1 - y0)
            remaining_length = math.hypot(x1 - sx, y1 - sy)
            remaining_segments.append((sx, sy, x1, y1, remaining_length, relative_start))
            relative_start += remaining_length
        return max(0.0, acc - best_along), projection, remaining_segments

    @staticmethod
    def _point_on_segments(segments, distance: float, fallback: Point2D):
        for x0, y0, x1, y1, length, start in segments:
            if length > 1e-12 and distance <= start + length + 1e-12:
                t = max(0.0, min(1.0, (distance - start) / length))
                return (x0 + t * (x1 - x0), y0 + t * (y1 - y0)), math.atan2(y1 - y0, x1 - x0)
        if segments:
            x0, y0, x1, y1, _, _ = segments[-1]
            return (x1, y1), math.atan2(y1 - y0, x1 - x0)
        return fallback, 0.0

    def _along(self, robot_pose: Pose2D) -> Tuple[float, Point2D]:
        """沿った残りと射影位置から lookahead 先の目標を返す。"""
        remaining, projection, segments = self._projection(robot_pose)
        if not segments:
            return remaining, projection
        goal, _ = self._point_on_segments(segments, self.params.lookahead_m, projection)
        return remaining, goal

    @staticmethod
    def _offset_point(point: Point2D, yaw: float, offset: float) -> Point2D:
        return (point[0] - math.sin(yaw) * offset,
                point[1] + math.cos(yaw) * offset)

    def _path_from_projection(self, projection: Point2D, segments, remaining: float,
                              offset: float = 0.0,
                              max_length: float | None = None) -> List[Pose2D]:
        if not segments:
            if not self.trail:
                return []
            x, y = self._offset_point(projection, 0.0, offset)
            return [(x, y, 0.0)]
        length = remaining if max_length is None else min(remaining, max(0.0, max_length))
        step = max(0.005, self.params.band_step_m)
        out = []
        distance = 0.0
        while distance < length:
            point, yaw = self._point_on_segments(segments, distance, projection)
            x, y = self._offset_point(point, yaw, offset)
            out.append((x, y, yaw))
            distance += step
        point, yaw = self._point_on_segments(segments, length, projection)
        x, y = self._offset_point(point, yaw, offset)
        out.append((x, y, yaw))
        return out

    def _path_ahead(self, robot_pose: Pose2D, offset: float = 0.0,
                    max_length: float | None = None) -> List[Pose2D]:
        remaining, projection, segments = self._projection(robot_pose)
        return self._path_from_projection(projection, segments, remaining,
                                          offset, max_length)

    def _candidate_offsets(self) -> List[float]:
        margin = max(0.0, self.params.band_margin_m)
        step = max(0.005, self.params.band_step_m)
        candidates = [0.0]
        if 1e-9 < abs(self.lateral_offset_m) <= margin + 1e-9:
            candidates.append(self.lateral_offset_m)
        n = int(math.floor(margin / step + 1e-9))
        candidates.extend(v for i in range(1, n + 1) for v in (i * step, -i * step))
        if margin > n * step + 1e-9:
            candidates.extend((margin, -margin))
        ordered = [0.0]
        if len(candidates) > 1:
            ordered.append(candidates[1])
        ordered.extend(sorted(set(candidates) - set(ordered), key=lambda d: (abs(d), d)))
        return ordered

    def _scan_points_odom(self, robot_pose: Pose2D, angles, ranges,
                          target_abs: Point2D) -> List[Point2D]:
        """スキャンの点を odom へ直し、対象の脚と遠すぎる点を除く（1 周期 1 回）。"""
        p = self.params
        rx, ry, yaw = robot_pose
        half_diag = 0.5 * math.hypot(max(0.0, p.body_length_m),
                                     max(0.0, p.body_width_m))
        max_dist = (p.obstacle_stop_distance_m + half_diag
                    + max(0.0, p.avoid_clearance_m)
                    + max(0.0, p.band_margin_m))
        c, s = math.cos(yaw), math.sin(yaw)
        tx, ty = float(target_abs[0]), float(target_abs[1])
        tol = p.person_exclude_tolerance_m
        points = []
        for angle, distance in zip(angles, ranges):
            if not _finite(angle) or not _finite(distance):
                continue
            distance = float(distance)
            if distance < 0.0 or distance > max_dist:
                continue
            bx, by = distance * math.cos(angle), distance * math.sin(angle)
            ox, oy = rx + bx * c - by * s, ry + bx * s + by * c
            if math.hypot(ox - tx, oy - ty) <= tol:
                continue
            points.append((ox, oy))
        return points

    def _path_blocked(self, triggers, scan_points: List[Point2D], offset: float,
                      hit_points: Optional[List[Point2D]] = None) -> bool:
        """offset の道が塞がれているか。hit_points を渡すと、早く打ち切らずに
        道に当たった点を全部そこへ足す（判定の式は同じ）。"""
        if not triggers:
            return False
        p = self.params
        half_l = max(0.0, p.body_length_m) * 0.5 + p.avoid_clearance_m
        half_w = max(0.0, p.body_width_m) * 0.5 + p.avoid_clearance_m
        min_points = max(1, int(p.obstacle_min_points))
        hits = 0
        for ox, oy in scan_points:
            for cx, cy, c, s in triggers:
                dx, dy = ox - cx, oy - cy
                if abs(dx * c + dy * s) > half_l:
                    continue
                if abs(-dx * s + dy * c - offset) > half_w:
                    continue
                hits += 1
                if hit_points is not None:
                    hit_points.append((ox, oy))
                break
            if hit_points is None and hits >= min_points:
                return True
        return hits >= min_points

    def _blocking_points(self, triggers, scan_points: List[Point2D],
                         robot_pose: Pose2D) -> Tuple[Point2D, ...]:
        """いまの横ずれの道を塞いでいる点を機体基準で返す（近い順・上限あり）。

        全候補が塞がれたと決まった周期だけ呼ぶ。走り方には使わない。
        """
        hits: List[Point2D] = []
        self._path_blocked(triggers, scan_points, self.lateral_offset_m, hits)
        rx, ry, yaw = robot_pose
        c, s = math.cos(yaw), math.sin(yaw)
        rel = [((ox - rx) * c + (oy - ry) * s, -(ox - rx) * s + (oy - ry) * c)
               for ox, oy in hits]
        rel.sort(key=lambda q: math.hypot(q[0], q[1]))
        return tuple(rel[:HOLD_POINTS_MAX])

    def _held_near(self, rx: float, ry: float, remaining: float, pushing: bool,
                   now_ms: float) -> bool:
        """対象の近くで、進もうとしているのに動けないままか（なら停止をラッチする）。"""
        p = self.params
        if not pushing or remaining >= p.stop_distance_m + p.resume_band_m:
            self._held_ref = None
            return False
        ref = self._held_ref
        if ref is None or math.hypot(rx - ref[0], ry - ref[1]) > p.held_move_m:
            self._held_ref = (rx, ry, float(now_ms))
            return False
        if float(now_ms) - ref[2] < p.held_ms:
            return False
        self.stopped_close = True
        self._held_ref = None
        return True

    # ── ランプ ──────────────────────────────────────────
    def _ramp(self, target_v: float, target_w: float, dt_s: float, reason: str,
              remaining: float = math.inf) -> FollowOutput:
        dt = dt_s if _finite(dt_s) and dt_s > 0.0 else 0.0
        v = ramp_toward(self._prev_v, target_v, self.params.linear_accel_mps2 * dt)
        w = ramp_toward(self._prev_w, target_w, self.params.angular_accel_rps2 * dt)
        if target_v == 0.0 and abs(v) < 1e-6:
            v = 0.0
        if target_w == 0.0 and abs(w) < 1e-6:
            w = 0.0
        if not math.isfinite(v):
            v = 0.0
        if not math.isfinite(w):
            w = 0.0
        v = max(0.0, v)
        self._prev_v, self._prev_w = v, w
        return FollowOutput(v=v, w=w, reason=reason, remaining_m=remaining)

    def _advance(self, robot_pose: Pose2D) -> None:
        if len(self.trail) >= 2:
            rp = ReplayParams(
                lookahead_m=self.params.lookahead_m,
                cruise_speed_mps=self.params.cruise_mps,
                max_yaw_rate_rps=self.params.yaw_rate_rps,
                arrive_dist_m=self.params.arrive_dist_m,
                yaw_tol_rad=self.params.face_tolerance_rad)
            self.index = advance_index(robot_pose, self.trail, self.index, rp)

    # ── 本体 ────────────────────────────────────────────
    def update(
        self,
        state: str,
        robot_pose: Optional[Pose2D],
        target_abs: Optional[Point2D],
        target_rel: Optional[Point2D],
        scan_angles: Optional[Sequence[float]],
        scan_ranges: Optional[Sequence[float]],
        dt_s: float,
        now_ms: float,
    ) -> FollowOutput:
        p = self.params
        if robot_pose is None or not _valid_xy(robot_pose) or not _finite(robot_pose[2]):
            return self._ramp(0.0, 0.0, dt_s, "no_pose")
        if target_abs is None or not _valid_xy(target_abs):
            return self._ramp(0.0, 0.0, dt_s, "no_target")
        rx, ry, ryaw = float(robot_pose[0]), float(robot_pose[1]), float(robot_pose[2])

        if state == "CONFIRM":
            if scan_angles is None or scan_ranges is None:
                return self._ramp(0.0, 0.0, dt_s, "no_scan")
            bearing = math.atan2(float(target_abs[1]) - ry, float(target_abs[0]) - rx)
            diff = normalize_angle(bearing - ryaw)
            target_w = 0.0
            if abs(diff) > p.face_tolerance_rad:
                target_w = max(-p.yaw_rate_rps, min(p.yaw_rate_rps, p.yaw_gain * diff))
            return self._ramp(0.0, target_w, dt_s, "confirm")

        # RUN（ノードは CONFIRM / RUN のときだけ呼ぶ）
        self.add_point(target_abs)
        if scan_angles is None or scan_ranges is None:
            return self._ramp(0.0, 0.0, dt_s, "no_scan")
        self._advance(robot_pose)
        direct = math.hypot(float(target_abs[0]) - rx, float(target_abs[1]) - ry)
        along, projection, segments = self._projection(robot_pose)
        if segments:
            goal, goal_yaw = self._point_on_segments(segments, p.lookahead_m, projection)
        else:
            goal, goal_yaw = projection, 0.0
        remaining = min(direct, along)

        # 近づいて止まったあとの再開では軌跡を始め直す。
        if self.stopped_close:
            if remaining >= p.stop_distance_m + p.resume_band_m:
                self.stopped_close = False
                self.begin_run(robot_pose, target_abs)
                direct = math.hypot(float(target_abs[0]) - rx, float(target_abs[1]) - ry)
                along, projection, segments = self._projection(robot_pose)
                if segments:
                    goal, goal_yaw = self._point_on_segments(
                        segments, p.lookahead_m, projection)
                else:
                    goal, goal_yaw = projection, 0.0
                remaining = min(direct, along)
        elif remaining < p.stop_distance_m:
            self.stopped_close = True

        if self.stopped_close:
            return self._ramp(0.0, 0.0, dt_s, "person_close", remaining)

        # 帯の中で通れる横ずれを選ぶ。全候補が不可なら直ちに停止。
        scan_points = self._scan_points_odom(robot_pose, scan_angles, scan_ranges,
                                             target_abs)
        base_path = self._path_from_projection(projection, segments, along, 0.0,
                                               p.obstacle_stop_distance_m)
        triggers = [(cx, cy, math.cos(cyaw), math.sin(cyaw))
                    for cx, cy, cyaw in base_path]
        chosen = None
        for offset in self._candidate_offsets():
            if not self._path_blocked(triggers, scan_points, offset):
                chosen = offset
                break
        if chosen is None:
            self.follow_path = self._path_from_projection(
                projection, segments, along, self.lateral_offset_m)
            self._blocked = True
            self._clear_since_ms = None
            if self._held_near(rx, ry, remaining, True, now_ms):
                return self._ramp(0.0, 0.0, dt_s, "person_close", remaining)
            out = self._ramp(0.0, 0.0, dt_s, "obstacle", remaining)
            out.hold_points = self._blocking_points(triggers, scan_points,
                                                    (rx, ry, ryaw))
            return out
        self.lateral_offset_m = chosen
        self.follow_path = self._path_from_projection(
            projection, segments, along, chosen)
        goal = self._offset_point(goal, goal_yaw, chosen)
        bearing_goal = math.atan2(goal[1] - ry, goal[0] - rx)
        if self._blocked:
            if self._clear_since_ms is None:
                self._clear_since_ms = float(now_ms)
            if float(now_ms) - self._clear_since_ms < float(p.unblocked_hold_ms):
                return self._ramp(0.0, 0.0, dt_s, "obstacle_hold", remaining)
            self._blocked = False
            self._clear_since_ms = None

        alpha = normalize_angle(bearing_goal - ryaw)
        margin = remaining - p.stop_distance_m
        if margin <= 0.0:
            return self._ramp(0.0, 0.0, dt_s, "person_close", remaining)
        base_v = min(p.cruise_mps, math.sqrt(2.0 * p.decel_mps2 * margin))
        cos_a = math.cos(alpha)
        target_v = base_v * cos_a if cos_a > 0.0 else 0.0
        target_w = max(-p.yaw_rate_rps, min(p.yaw_rate_rps, p.yaw_gain * alpha))
        # その場旋回の間（前進の指令が小さい）は、動けないのではなく進まないだけ。
        if self._held_near(rx, ry, remaining, target_v > 0.05, now_ms):
            return self._ramp(0.0, 0.0, dt_s, "person_close", remaining)
        return self._ramp(max(0.0, target_v), target_w, dt_s, "tracking", remaining)
