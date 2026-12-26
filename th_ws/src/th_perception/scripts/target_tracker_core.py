"""target_tracker_core.py — 追従の対象が別の物に乗り移らないための純コア。

ROS2 非依存（標準ライブラリのみ）。Spec-transit §1.2「別の物に乗り移らない」・
DetailedDesign-transit §1.6.1。候補すべてを odom 座標で追い、1 候補を 1 つの跡だけに
割り当てる。対象も跡の 1 つとして扱い、決められないときは「見えていない」にする。
"""
from __future__ import annotations

import math
from dataclasses import dataclass


@dataclass
class TrackerParams:
    """追従対象トラッカーの調整値（odom 座標、単位は m・s）。"""
    walk_speed_mps: float = 2.0       # 人の歩く速さの上限（予測の速度もここで頭打ち）
    gate_margin_m: float = 0.3        # 照合半径の余裕
    gate_max_m: float = 1.0           # 照合半径の上限
    confirm_hits: int = 3             # 別の物と確かめるまでの観測回数
    track_keep_s: float = 5.0         # 見えない跡を覚えておく秒
    select_tol_m: float = 0.35        # select で候補を選ぶときの許容
    ambiguous_m: float = 0.5          # 複数候補の近さの差がこれ未満なら決めない
    pos_alpha: float = 0.5            # 位置の平滑化係数
    vel_alpha: float = 0.4            # 速度の平滑化係数


@dataclass
class TrackResult:
    """1 回の update の結果。index は渡した候補一覧の番号（見えなければ -1）。"""
    index: int
    visible: bool
    has_target: bool
    xy: tuple[float, float] | None


@dataclass
class _Track:
    """候補 1 つ分の跡。"""
    track_id: int
    x: float
    y: float
    last_raw_x: float
    last_raw_y: float
    vx: float = 0.0
    vy: float = 0.0
    last_seen: float = 0.0
    hits: int = 1


class TargetTracker:
    """候補を跡づけし、選んだ対象の跡だけを対象として返す純コア照合器。"""

    def __init__(self, params: TrackerParams | None = None):
        self.params = params if params is not None else TrackerParams()
        self._tracks: list[_Track] = []
        self._next_id = 0
        self._target_id: int | None = None
        self._last_t: float | None = None
        self._last_candidates: list[tuple[int, float, float, int]] = []

    @property
    def has_target(self) -> bool:
        return self._target_id is not None

    def clear(self) -> None:
        """対象の選択を外す（跡は消さない。猶予切れの判断は呼び出し側）。"""
        self._target_id = None

    def select(self, xy) -> bool:
        """直近の update の候補のうち、許容内で xy に一番近い候補の跡を対象にする。"""
        if not self._last_candidates:
            return False
        try:
            x, y = float(xy[0]), float(xy[1])
        except (TypeError, ValueError, IndexError):
            return False
        if not (math.isfinite(x) and math.isfinite(y)):
            return False
        best_d = None
        best_id = None
        for _orig_i, cx, cy, tid in self._last_candidates:
            d = math.hypot(cx - x, cy - y)
            if d <= self.params.select_tol_m and (best_d is None or d < best_d):
                best_d = d
                best_id = tid
        if best_id is None:
            return False
        self._target_id = best_id
        return True

    def update(self, t_s, points) -> TrackResult:
        """時刻 t_s の候補一覧で照合を 1 回進める。"""
        if isinstance(t_s, bool) or not isinstance(t_s, (int, float)):
            return self._result(-1, False)
        t = float(t_s)
        if not math.isfinite(t):
            return self._result(-1, False)
        if self._last_t is not None and t <= self._last_t:
            return self._result(-1, False)

        cands: list[tuple[int, float, float]] = []
        for i, p in enumerate(points):
            try:
                cx, cy = float(p[0]), float(p[1])
            except (TypeError, ValueError, IndexError):
                continue
            if math.isfinite(cx) and math.isfinite(cy):
                cands.append((i, cx, cy))

        target_track = self._get_target()
        target_was_visible = (
            target_track is not None
            and self._last_t is not None
            and target_track.last_seen >= self._last_t
        )

        # 対象の跡は消さない。それ以外は track_keep_s を過ぎたものを忘れる。
        self._tracks = [
            tr for tr in self._tracks
            if tr.track_id == self._target_id
            or t - tr.last_seen <= self.params.track_keep_s
        ]
        target_track = self._get_target()

        pairs = []
        for tr in self._tracks:
            gate = self._gate_radius(tr, t)
            px, py = self._predict(tr, t)
            for ci, (_orig_i, cx, cy) in enumerate(cands):
                d = math.hypot(cx - px, cy - py)
                if d <= gate:
                    pairs.append((d, tr.track_id, ci))
        pairs.sort(key=lambda q: (q[0], q[1], q[2]))

        assigned_track: dict[int, int] = {}
        assigned_cand: dict[int, int] = {}
        for _d, tid, ci in pairs:
            if tid in assigned_track or ci in assigned_cand:
                continue
            assigned_track[tid] = ci
            assigned_cand[ci] = tid

        # 対象が見えていなかった状態から戻るとき、どの跡のものでもない候補が
        # 半径内に 2 つ以上あり近さの差が小さければ、どれも対象にしない。
        if target_track is not None:
            tid = target_track.track_id
            gate = self._gate_radius(target_track, t)
            px, py = self._predict(target_track, t)
            eligible = []
            for ci, (_orig_i, cx, cy) in enumerate(cands):
                owner = assigned_cand.get(ci)
                if owner is not None and owner != tid:
                    continue
                d = math.hypot(cx - px, cy - py)
                if d <= gate:
                    eligible.append((d, ci))
            if not target_was_visible and len(eligible) >= 2:
                eligible.sort()
                if eligible[1][0] - eligible[0][0] < self.params.ambiguous_m:
                    ci_old = assigned_track.pop(tid, None)
                    if ci_old is not None:
                        assigned_cand.pop(ci_old, None)

        # 割り当てられた候補で既存の跡を更新し、余った候補は新しい跡にする。
        for tr in self._tracks:
            ci = assigned_track.get(tr.track_id)
            if ci is not None:
                _orig_i, cx, cy = cands[ci]
                self._observe(tr, t, cx, cy)

        cand_track_ids: dict[int, int] = {}
        for ci, (_orig_i, cx, cy) in enumerate(cands):
            tid = assigned_cand.get(ci)
            if tid is None:
                tid = self._next_id
                self._next_id += 1
                self._tracks.append(_Track(
                    track_id=tid, x=cx, y=cy,
                    last_raw_x=cx, last_raw_y=cy, last_seen=t, hits=1,
                ))
            cand_track_ids[ci] = tid

        self._last_candidates = [
            (orig_i, cx, cy, cand_track_ids[ci])
            for ci, (orig_i, cx, cy) in enumerate(cands)
        ]
        self._last_t = t

        target_track = self._get_target()
        visible = (
            target_track is not None
            and target_track.track_id in assigned_track
        )
        if visible:
            ci = assigned_track[target_track.track_id]
            return self._result(cands[ci][0], True)
        return self._result(-1, False)

    def _get_target(self) -> _Track | None:
        if self._target_id is None:
            return None
        for tr in self._tracks:
            if tr.track_id == self._target_id:
                return tr
        return None

    def _gate_radius(self, tr: _Track, t: float) -> float:
        dt = max(0.0, t - tr.last_seen)
        return min(
            self.params.gate_max_m,
            self.params.walk_speed_mps * dt + self.params.gate_margin_m,
        )

    def _predict(self, tr: _Track, t: float) -> tuple[float, float]:
        dt = max(0.0, t - tr.last_seen)
        speed = self.params.walk_speed_mps
        if speed > 0.0:
            # 見えない間の予測は照合半径の届く範囲（gate_max_m ぶん）で止める。
            dt = min(dt, self.params.gate_max_m / speed)
        else:
            dt = 0.0
        return tr.x + tr.vx * dt, tr.y + tr.vy * dt

    def _observe(self, tr: _Track, t: float, cx: float, cy: float) -> None:
        dt = t - tr.last_seen
        px, py = self._predict(tr, t)
        speed = self.params.walk_speed_mps
        if dt > 0.0:
            rvx = (cx - tr.last_raw_x) / dt
            rvy = (cy - tr.last_raw_y) / dt
            raw_speed = math.hypot(rvx, rvy)
            if raw_speed > speed and raw_speed > 0.0:
                k = speed / raw_speed
                rvx *= k
                rvy *= k
            a = self.params.vel_alpha
            tr.vx = (1.0 - a) * tr.vx + a * rvx
            tr.vy = (1.0 - a) * tr.vy + a * rvy
            vel_speed = math.hypot(tr.vx, tr.vy)
            if vel_speed > speed and vel_speed > 0.0:
                k = speed / vel_speed
                tr.vx *= k
                tr.vy *= k
        a = self.params.pos_alpha
        tr.x = a * cx + (1.0 - a) * px
        tr.y = a * cy + (1.0 - a) * py
        tr.last_raw_x = cx
        tr.last_raw_y = cy
        tr.last_seen = t
        tr.hits += 1

    def _result(self, index: int, visible: bool) -> TrackResult:
        target = self._get_target()
        xy = (target.x, target.y) if target is not None else None
        return TrackResult(
            index=index,
            visible=visible,
            has_target=self._target_id is not None,
            xy=xy,
        )
