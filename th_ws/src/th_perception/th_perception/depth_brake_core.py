"""depth_brake_core — カメラだけが見つけた障害物の警告の純コア。

ROS 非依存（numpy と標準ライブラリのみ）。
仕様: Spec-safety.md §2.6・DetailedDesign-depthcamera.md §7
"""
from dataclasses import dataclass
import math
from typing import Optional, Tuple

import numpy as np


@dataclass(frozen=True)
class BrakeParams:
    """警告判定のパラメータ（obstacle_limiter と同じ式・値を使う）。"""

    floor_m: float
    band_m: float
    accel: float
    cone_fwd: float
    cone_rev: float
    min_points: int
    body_length: float
    body_width: float
    same_as_lidar_m: float = 0.10
    # LiDAR の距離は届くまでに古くなる（記録では無線 85 ms＋1 周 100 ms の半分）
    lidar_lag_s: float = 0.15


@dataclass(frozen=True)
class Nearest:
    """円錐内で min_points 番目に近い点の距離・外形からの余裕・点。"""

    distance_m: float
    clearance_m: float
    point: Tuple[float, float, float]


@dataclass(frozen=True)
class Judgement:
    """1 回分の判定結果。"""

    state: str
    direction: str
    distance_m: float
    clearance_m: float
    allow_mps: float
    source: str
    point: Optional[Tuple[float, float, float]]


def _clean_points(points) -> np.ndarray:
    """点群を (N, 3) float64 へ直し、形が合わなければ空にする。"""
    arr = np.asarray(points, dtype=np.float64)
    if arr.size == 0:
        return np.empty((0, 3), dtype=np.float64)
    if arr.ndim != 2 or arr.shape[1] != 3:
        if arr.size % 3 == 0:
            arr = arr.reshape(-1, 3)
        else:
            return np.empty((0, 3), dtype=np.float64)
    return arr


def nearest(points, direction: str, params: BrakeParams) -> Optional[Nearest]:
    """進む向きの円錐の中で min_points 番目に近い点を返す。"""
    arr = _clean_points(points)
    if len(arr) == 0:
        return None
    finite = np.all(np.isfinite(arr), axis=1)
    if not np.any(finite):
        return None
    arr = arr[finite]
    x = arr[:, 0]
    y = arr[:, 1]
    z = arr[:, 2]

    if direction == 'forward':
        target = 0.0
        half = float(params.cone_fwd)
    elif direction == 'reverse':
        target = math.pi
        half = float(params.cone_rev)
    else:
        return None

    half_len = float(params.body_length) * 0.5
    half_wid = float(params.body_width) * 0.5
    # 機体の四角（上から見た外形）の中の点は数えない
    inside_body = (np.abs(x) <= half_len) & (np.abs(y) <= half_wid)
    angle = np.arctan2(y, x)
    diff = np.abs(np.arctan2(np.sin(angle - target), np.cos(angle - target)))
    in_cone = diff <= half
    use = (~inside_body) & in_cone
    if int(np.count_nonzero(use)) < int(params.min_points):
        return None

    cx = x[use]
    cy = y[use]
    cz = z[use]
    distances = np.hypot(cx, cy)
    order = np.argsort(distances, kind='stable')
    pick = int(order[int(params.min_points) - 1])

    # 機体の四角からの水平距離（四角の外へはみ出した分）
    dx = np.maximum(np.abs(cx) - half_len, 0.0)
    dy = np.maximum(np.abs(cy) - half_wid, 0.0)
    clearance = np.hypot(dx, dy)
    clearance_sorted = np.sort(clearance, kind='stable')
    clear_pick = float(clearance_sorted[int(params.min_points) - 1])

    point = (float(cx[pick]), float(cy[pick]), float(cz[pick]))
    return Nearest(float(distances[pick]), clear_pick, point)


class BrakeJudge:
    """向き・停止保持・LiDAR との切り分けを判定する。"""

    def __init__(self, params: BrakeParams) -> None:
        self.params = params
        self._stop_latched = False
        self._last_direction = ''

    @staticmethod
    def _none_result(direction: str = '') -> Judgement:
        inf = float('inf')
        return Judgement('NONE', direction, inf, inf, inf, '', None)

    def update(
        self,
        cmd_v: float,
        live,
        remembered,
        lidar_nearest_m: float,
    ) -> Judgement:
        """速度指令・いま見えている点・覚えた点・LiDAR 距離から判定する。"""
        try:
            v = float(cmd_v)
        except (TypeError, ValueError):
            v = float('nan')
        if not math.isfinite(v) or abs(v) < 0.01:
            self._stop_latched = False
            self._last_direction = ''
            return self._none_result('')

        direction = 'forward' if v > 0.0 else 'reverse'
        if direction != self._last_direction:
            self._stop_latched = False
            self._last_direction = direction

        p = self.params
        live_near = nearest(live, direction, p)
        rem_near = nearest(remembered, direction, p)
        if live_near is None and rem_near is None:
            self._stop_latched = False
            return self._none_result(direction)

        if rem_near is None or (live_near is not None and live_near.distance_m <= rem_near.distance_m):
            chosen = live_near
            source = 'live'
        else:
            chosen = rem_near
            source = 'remembered'

        distance = float(chosen.distance_m)
        clearance = float(chosen.clearance_m)

        floor = float(p.floor_m)
        band = float(p.band_m)
        if distance < floor:
            self._stop_latched = True
        elif distance >= floor + band:
            self._stop_latched = False

        if self._stop_latched:
            allow = 0.0
        else:
            margin = distance - floor
            allow = math.sqrt(2.0 * float(p.accel) * margin) if margin > 0.0 else 0.0

        try:
            lidar = float(lidar_nearest_m)
        except (TypeError, ValueError):
            lidar = float('nan')
        lidar -= abs(v) * float(p.lidar_lag_s)     # 走ったぶん、いまはもっと近い
        lidar_thinks = math.isfinite(lidar) and distance > (lidar - float(p.same_as_lidar_m))

        if lidar_thinks:
            state = 'NONE'
        elif self._stop_latched:
            state = 'STOP'
        elif allow < abs(v):
            state = 'SLOW'
        else:
            state = 'NONE'

        return Judgement(
            state=state,
            direction=direction,
            distance_m=distance,
            clearance_m=clearance,
            allow_mps=allow,
            source=source,
            point=chosen.point,
        )


def _json_safe(value):
    """json.dumps できる素の型へ直し、inf・nan は None にする。"""
    if value is None or isinstance(value, (bool, str)):
        return value
    if isinstance(value, np.generic):
        value = value.item()
    if isinstance(value, bool):
        return value
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, np.ndarray):
        return [_json_safe(v) for v in value.tolist()]
    if isinstance(value, dict):
        return {str(k): _json_safe(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_safe(v) for v in value]
    return str(value)


_STATE_RANK = {'NONE': 0, 'SLOW': 1, 'STOP': 2}


class EventLog:
    """警告を 1 件ごとにまとめ、終わった分の記録を返す。"""

    def __init__(self, gap_s: float = 0.5) -> None:
        self.gap_s = float(gap_s)
        self.state = 'NONE'
        self.count = 0
        self.watched_s = 0.0
        self.watched_m = 0.0
        self._active = None
        self._last_update = None

    def _finish(self):
        """続いている警告を閉じて記録用の辞書にする。"""
        a = self._active
        self._active = None
        if a is None:
            return None
        duration = max(0.0, float(a['last_non_none'] - a['started_now']))
        point = a['point']
        event = {}
        event.update(_json_safe(a['info']))
        event.update({
            'started_at': _json_safe(a['started_at']),
            'duration_s': _json_safe(duration),
            'state': a['worst'],
            'direction': a['direction'],
            'source': a['source'],
            'distance_m': _json_safe(a['distance_m']),
            'clearance_m': _json_safe(a['clearance_m']),
            'point': _json_safe(list(point)) if point is not None else None,
            'speed_mps': _json_safe(a['speed_mps']),
            'watched_s': _json_safe(self.watched_s),
            'watched_m': _json_safe(self.watched_m),
        })
        return event

    @staticmethod
    def _abs_speed(cmd_v: float) -> float:
        try:
            v = abs(float(cmd_v))
        except (TypeError, ValueError):
            return 0.0
        return v if math.isfinite(v) else 0.0

    def update(self, now: float, wall: float, judgement: Judgement, cmd_v: float, info: dict):
        """1 周期分を取り込み、終わった警告の辞書リストを返す。"""
        now = float(now)
        wall = float(wall)
        out = []

        # 見ていた時間は前回の update から gap 以内の分だけ数える
        if self._last_update is not None:
            dt = now - self._last_update
            if 0.0 < dt <= self.gap_s and judgement.direction:
                self.watched_s += dt
                self.watched_m += dt * self._abs_speed(cmd_v)
        self._last_update = now

        # 前の NONE 以外から gap を超えて空いていたら閉じる
        if self._active is not None and (now - self._active['last_non_none']) > self.gap_s:
            event = self._finish()
            if event is not None:
                out.append(event)

        state = str(judgement.state)
        direction = judgement.direction or ''
        speed = self._abs_speed(cmd_v)
        is_warn = state != 'NONE' and direction != ''

        # 向きが変わったら前の警告を閉じて新しく始める
        if self._active is not None and direction and direction != self._active['direction']:
            event = self._finish()
            if event is not None:
                out.append(event)

        if is_warn:
            if self._active is None:
                self.count += 1
                self.state = state
                self._active = {
                    'started_at': wall,
                    'started_now': now,
                    'last_non_none': now,
                    'worst': state,
                    'direction': direction,
                    'source': judgement.source,
                    'distance_m': judgement.distance_m,
                    'clearance_m': judgement.clearance_m,
                    'point': judgement.point,
                    'best_distance': _json_safe(judgement.distance_m),
                    'speed_mps': speed,
                    'info': dict(info) if info else {},
                }
            else:
                a = self._active
                self.state = state
                a['last_non_none'] = now
                if _STATE_RANK.get(state, 0) > _STATE_RANK.get(a['worst'], 0):
                    a['worst'] = state
                if speed > a['speed_mps']:
                    a['speed_mps'] = speed
                d = judgement.distance_m
                best = a['best_distance']
                if math.isfinite(d) and (best is None or d < best):
                    a['best_distance'] = float(d)
                    a['source'] = judgement.source
                    a['distance_m'] = d
                    a['clearance_m'] = judgement.clearance_m
                    a['point'] = judgement.point
        else:
            if self._active is None:
                self.state = 'NONE'
            else:
                # gap の間は前の強さをそのまま帯に出す
                a = self._active
                if speed > a['speed_mps']:
                    a['speed_mps'] = speed
        return out

    def flush(self, now: float):
        """続いている警告を閉じて返し、帯の状態を NONE にする。"""
        out = []
        if self._active is not None:
            event = self._finish()
            if event is not None:
                out.append(event)
        self.state = 'NONE'
        return out
