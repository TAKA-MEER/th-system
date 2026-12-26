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
    confirm_hits: int = 3             # 対象と同時に見えた回数がこれ以上なら別の物とみなす
    track_keep_s: float = 5.0         # 見えない跡を覚えておく秒
    select_tol_m: float = 0.35        # select で候補を選ぶときの許容
    ambiguous_m: float = 0.5          # 複数候補の近さの差がこれ未満なら決めない
    still_m: float = 0.25             # 生まれた場所からこの範囲にとどまる跡は「止まっている」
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
    covisible: int = 0   # 対象と同じ update で見えた回数
    born_x: float = 0.0
    born_y: float = 0.0
    still: bool = True   # 生まれた場所から still_m を出たことがない
    other: bool = False  # 対象とは別の物だと分かっている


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
        # 人が見比べて選んだので、いま覚えているほかの跡はすべて別の物。
        for tr in self._tracks:
            tr.other = tr.track_id != best_id
            tr.covisible = 0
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

        # 対象と「別の物だと分かっている跡」を先に割り当て、素性の分からない跡は
        # 残った候補だけを取る（一瞬のノイズの跡に本人の検出を横取りさせない。
        # 見失っている間に生まれた跡は、本人の続きかもしれない）。
        assigned_track: dict[int, int] = {}
        assigned_cand: dict[int, int] = {}
        if not target_was_visible:
            # 直前まで動いて見えていた別の人の続きは、先にその人のものにする
            # （見えない対象の位置を横切っても、対象にしない）。
            movers = [tr for tr in self._tracks
                      if tr.other and not tr.still and tr.last_seen == self._last_t]
            self._assign(movers, cands, t, assigned_track, assigned_cand)
        known = [tr for tr in self._tracks if tr.other or tr is target_track]
        self._assign(known, cands, t, assigned_track, assigned_cand)

        # 見えていなかった対象が戻るとき、別の物と分かっていない候補が半径内に
        # 2 つ以上あり近さの差が小さければ、どれも対象にしない。
        if target_track is not None and not target_was_visible:
            tid = target_track.track_id
            gate = self._gate_radius(target_track, t)
            px, py = self._predict(target_track, t)
            dists = sorted(
                d for ci, (_i, cx, cy) in enumerate(cands)
                if assigned_cand.get(ci, tid) == tid
                and (d := math.hypot(cx - px, cy - py)) <= gate)
            if len(dists) >= 2 and dists[1] - dists[0] < self.params.ambiguous_m:
                ci_old = assigned_track.pop(tid, None)
                if ci_old is not None:
                    assigned_cand.pop(ci_old)

        unknown = [tr for tr in self._tracks if not tr.other and tr is not target_track]
        self._assign(unknown, cands, t, assigned_track, assigned_cand)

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
                    last_raw_x=cx, last_raw_y=cy, last_seen=t, born_x=cx, born_y=cy,
                ))
            cand_track_ids[ci] = tid

        self._last_candidates = [
            (orig_i, cx, cy, cand_track_ids[ci])
            for ci, (orig_i, cx, cy) in enumerate(cands)
        ]
        self._last_t = t

        visible = (
            target_track is not None
            and target_track.track_id in assigned_track
        )
        if visible:
            for tr in self._tracks:
                if tr is not target_track and tr.last_seen == t:
                    tr.covisible += 1
                    tr.other = tr.other or tr.covisible >= self.params.confirm_hits
        if visible:
            ci = assigned_track[target_track.track_id]
            return self._result(cands[ci][0], True)
        return self._result(-1, False)

    def _assign(self, tracks, cands, t, assigned_track, assigned_cand) -> None:
        """跡と候補を、近い組から 1 対 1 に割り当てる（割り当て済みの候補は除く）。"""
        pairs = []
        for tr in tracks:
            gate = self._gate_radius(tr, t)
            px, py = self._predict(tr, t)
            for ci, (_i, cx, cy) in enumerate(cands):
                d = math.hypot(cx - px, cy - py)
                if ci not in assigned_cand and d <= gate:
                    pairs.append((d, tr.track_id, ci))
        for _d, tid, ci in sorted(pairs):
            if tid not in assigned_track and ci not in assigned_cand:
                assigned_track[tid] = ci
                assigned_cand[ci] = tid

    def _get_target(self) -> _Track | None:
        if self._target_id is None:
            return None
        for tr in self._tracks:
            if tr.track_id == self._target_id:
                return tr
        return None

    def _gate_radius(self, tr: _Track, t: float) -> float:
        if tr.other and tr.still:
            # 止まっている物の範囲は時間で広げない（通りかかった本人の検出を吸わせない）
            return self.params.gate_margin_m
        dt = max(0.0, t - tr.last_seen)
        return min(
            self.params.gate_max_m,
            self.params.walk_speed_mps * dt + self.params.gate_margin_m,
        )

    def _predict(self, tr: _Track, t: float) -> tuple[float, float]:
        if tr.other and tr.still:
            return tr.x, tr.y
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
        if math.hypot(cx - tr.born_x, cy - tr.born_y) > self.params.still_m:
            tr.still = False
        tr.last_raw_x = cx
        tr.last_raw_y = cy
        tr.last_seen = t

    def _result(self, index: int, visible: bool) -> TrackResult:
        target = self._get_target()
        xy = (target.x, target.y) if target is not None else None
        return TrackResult(
            index=index,
            visible=visible,
            has_target=self._target_id is not None,
            xy=xy,
        )
