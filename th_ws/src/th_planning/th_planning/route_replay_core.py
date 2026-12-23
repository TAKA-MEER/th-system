"""
route_replay_core.py
====================
教示経路の再生コアロジック（ROS2 非依存）

記録した点列を pure-pursuit で辿り、(v, w) 指令を返す。逆再生は点列を
反転 (各 yaw に pi 加算) することで実現する。ROS2 インポートを一切含まない。

純コアの線速度は一律 cruise_speed_mps とし、旋回が大きいほど落としたい
場合に備え cos(alpha) 係数をかけられる式を採用する:
    v = cruise_speed_mps * max(0.2, cos(alpha))
alpha は 0 に近いほど真直ぐ、±pi ほど大きく旋回する。cos(alpha) が負になる
極端な真後ろ目標でも最小 0.2 倍に絞って停止させないよう下駄を履かせる。
"""

from __future__ import annotations

import math
from dataclasses import dataclass, replace
from typing import List, Optional, Sequence, Tuple

Pose2D = Tuple[float, float, float]   # (x, y, theta[rad])


# ──────────────────────────────────────────────────────────────────
# パラメータ群（外部から差し替え可能）
# ──────────────────────────────────────────────────────────────────
@dataclass
class ReplayParams:
    lookahead_m:        float = 0.40   # m 目標点選択の前方参照距離
    cruise_speed_mps:   float = 0.25   # m/s 巡航速度
    max_yaw_rate_rps:   float = 0.8    # rad/s 最大旋回速度
    arrive_dist_m:      float = 0.20   # m 最終点にこの距離まで近づいたら到着
    yaw_tol_rad:        float = 0.10   # rad 超信地旋回の完了判定


@dataclass
class ReplayCommand:
    v: float
    w: float
    target_index: int
    arrived: bool


# ──────────────────────────────────────────────────────────────────
# 再生速度スケール（WS-9T: WebUI から /replay/speed_scale で可変にする）
# ──────────────────────────────────────────────────────────────────
def scale_replay_params(
    base: ReplayParams, ratio: float, cruise_min: float, yaw_min: float,
    lookahead_min: float,
) -> ReplayParams:
    """再生速度の比率 ratio(0..1) で cruise / yaw / lookahead を最小端〜base の間に
    線形補間する。

    base.cruise_speed_mps / base.max_yaw_rate_rps / base.lookahead_m を「最大端」、
    cruise_min / yaw_min / lookahead_min を「最小端」とし、ratio=0 で最小・
    ratio=1 で最大。範囲外の ratio はクランプする。arrive_dist_m / yaw_tol_rad は
    変えない。

    lookahead_m を cruise と一緒にスケールする理由（2026-09-05、実機で確認した
    ふらつき対策）: pure_pursuit の応答は実質的に「lookahead_m / cruise_speed_mps」
    （目標点までの先読み時間）で damping が決まる。以前は lookahead_m を固定
    (cruise に関係なく一定) にしていたため、cruise が上がるほど先読み時間が
    短くなり（例: 低速 0.40/0.15≈2.7s に対し高速 0.40/0.45≈0.9s）、高速再生時に
    応答が過敏になってふらついていた。lookahead も cruise と一緒にスケールする
    ことで、高速側の先読み時間を底上げする。lookahead_min は現行の低速側の
    挙動（既に問題ないと確認済み）をそのまま保つ値にすること。
    """
    r = 0.0 if ratio < 0.0 else 1.0 if ratio > 1.0 else float(ratio)
    return replace(
        base,
        cruise_speed_mps=cruise_min + (base.cruise_speed_mps - cruise_min) * r,
        max_yaw_rate_rps=yaw_min + (base.max_yaw_rate_rps - yaw_min) * r,
        lookahead_m=lookahead_min + (base.lookahead_m - lookahead_min) * r,
    )


def normalize_angle(a: float) -> float:
    """角度を [-pi, pi] に正規化する"""
    return math.atan2(math.sin(a), math.cos(a))


def ramp_toward(current: float, target: float, max_step: float) -> float:
    """current を target へ 1 周期分（最大 max_step）だけ近づける。

    再生指令を階段状に出すと指令と実ホイール速度が乖離し safety_monitor の
    runaway 判定（比 1.5 / 500ms）に引っかかる（実機 DRIVE_RUNAWAY）。毎ティック
    この関数で滑らかに追従させる（crawler_teleop.py の _ramp と同型）。
    """
    if max_step <= 0.0:
        return target
    if target > current + max_step:
        return current + max_step
    if target < current - max_step:
        return current - max_step
    return target


# ──────────────────────────────────────────────────────────────────
# 逆再生支援
# ──────────────────────────────────────────────────────────────────
def reverse_points(points: Sequence[Pose2D]) -> List[Pose2D]:
    """点列を逆順にし、各 yaw を normalize_angle(yaw + pi) に回す"""
    return [(x, y, normalize_angle(yaw + math.pi)) for (x, y, yaw) in reversed(points)]


# ──────────────────────────────────────────────────────────────────
# 現在地合わせ（WAIVER(demo): W-01 の実害対策）
# ──────────────────────────────────────────────────────────────────
def align_path_to_current(
    points: Sequence[Pose2D],
    recorded_start: Pose2D,
    current: Pose2D,
) -> List[Pose2D]:
    """記録経路を「記録始点 pose → 現在 pose」の 2D 剛体変換で移す。

    LiDAR による初期姿勢推定を省略している（W-01）ため、ロボットが記録始点に
    いない状態で再生を始めると、絶対 odom 座標の経路へ横から寄せる不自然な
    挙動になる。代わりに「今いる場所を記録の始点とみなす」ことで、記録した
    経路の"形"をその場から辿れるようにする。

    変換: 記録始点まわりに dtheta = current_yaw - recorded_start_yaw だけ回し、
    記録始点が現在位置に重なるよう平行移動する。返る点列の先頭は current に一致する。
    """
    sx, sy, syaw = recorded_start
    cx, cy, cyaw = current
    dtheta = normalize_angle(cyaw - syaw)
    cos_d, sin_d = math.cos(dtheta), math.sin(dtheta)
    out: List[Pose2D] = []
    for (x, y, yaw) in points:
        rx, ry = x - sx, y - sy
        nx = cx + rx * cos_d - ry * sin_d
        ny = cy + rx * sin_d + ry * cos_d
        out.append((nx, ny, normalize_angle(yaw + dtheta)))
    return out


# ──────────────────────────────────────────────────────────────────
# 途中復帰（W-01 P4。numpy 不要なのでここに置く）
# ──────────────────────────────────────────────────────────────────
def _point_direction(points: Sequence[Pose2D], i: int) -> Tuple[float, float]:
    """点 i の進行方向ベクトル。区間 i→i+1、最終点だけ区間 i-1→i、
    1 点だけならその点の yaw。"""
    px, py, pyaw = points[i]
    n = len(points)
    if n == 1:
        return math.cos(pyaw), math.sin(pyaw)
    if i + 1 < n:
        nx, ny, _ = points[i + 1]
        return nx - px, ny - py
    qx, qy, _ = points[i - 1]
    return px - qx, py - qy


def _distance_sq(points: Sequence[Pose2D], pose: Pose2D, i: int) -> float:
    px, py, _ = points[i]
    rx, ry = pose[0], pose[1]
    return (px - rx) ** 2 + (py - ry) ** 2


def nearest_point_distance(points: Sequence[Pose2D], pose: Pose2D) -> float:
    """確定姿勢から経路の一番近い点までの距離 [m]。空なら inf。"""
    if not points:
        return math.inf
    return math.sqrt(min(_distance_sq(points, pose, i) for i in range(len(points))))


def select_resume_index(
    points: Sequence[Pose2D],
    pose: Pose2D,
    max_dist_m: float = 2.0,
    resume_tie_m: float = 0.3,
) -> int:
    """確定姿勢から再開する経路点の添字を返す。見つからなければ -1。

    規則（DetailedDesign-transit-localize-options §3。2026-11-13 A-24 改定）:
      - **機体の向きを問わず**、確定姿勢に最も近い点を選ぶ。
      - 最近点との距離の差が resume_tie_m 以内の点が複数あるときだけ、
        進行方向と機体の向きの差が最も小さい点を選ぶ（行きと帰りが重なる
        経路の前後関係を解く）。向きの差も同じなら近い方、距離も完全に
        同じなら index の小さい方。
      - 完全に同じ距離の点が複数あるとき（自己交差など）は、向きを見る前に
        index の小さい方を取る（安全側・手前。終点側へ飛ばない）。
      - 一番近い点まで max_dist_m を超えたら途中復帰しない (-1)。

    機体の向きを候補の条件にしない理由（T-4）: 逆再生の点列は終点から始点へ
    向かうため、終点の向きのまま置いた機体とは全点が逆向きになり、旧規則では
    候補が 0 になっていた。向きは「どの点から再開するか」を決めるためだけに
    使い、再開後は既存の rotate_toward でその点の yaw へ旋回する。

    既定値 2.0 / 0.3 は出発点（P6 で実測で詰める）。正本の既定は
    localize_core.LOCALIZE_DEFAULTS で、呼び出し側（replay_runner）が
    ROS パラメータ化して渡す。ここに直書きするのは、このモジュールが
    numpy 依存の localize_core を import できないため（host の試験が全滅する。
    P1 の注記）。

    反転後の点列にも同じ規則を適用する（呼び出し側が反転済みの点列を渡すこと。
    W-19 と直交）。
    """
    n = len(points)
    if n == 0:
        return -1
    d2s = [_distance_sq(points, pose, i) for i in range(n)]
    dmin2 = min(d2s)
    if dmin2 > max_dist_m * max_dist_m:
        return -1
    # 完全な距離の同値は手前優先（終点側へ飛ばない）。
    exact = [i for i, d2 in enumerate(d2s) if d2 == dmin2]
    if len(exact) > 1:
        return exact[0]
    dmin = math.sqrt(dmin2)
    ryaw = pose[2]
    best_i = -1
    best_dc = math.inf
    best_d2 = math.inf
    for i in range(n):
        d2 = d2s[i]
        if math.sqrt(d2) - dmin > resume_tie_m:
            continue
        hx, hy = _point_direction(points, i)
        dc = abs(normalize_angle(math.atan2(hy, hx) - ryaw))
        # 向きの差が同じなら近い方、それも同じなら index の小さい方。
        if dc < best_dc - 1e-12 or (
                abs(dc - best_dc) <= 1e-12 and d2 < best_d2):
            best_i = i
            best_dc = dc
            best_d2 = d2
    return best_i


# ──────────────────────────────────────────────────────────────────
# 旋回
# ──────────────────────────────────────────────────────────────────
def rotate_toward(
    current_yaw: float, target_yaw: float, params: ReplayParams,
) -> Tuple[float, bool]:
    """超信地旋回 (v=0) で target_yaw へ向ける。

    返り値: (w, done)。done は角度差の絶対値 <= yaw_tol_rad。そのとき w=0.0。
    w は差の符号 × max_yaw_rate_rps。
    """
    diff = normalize_angle(target_yaw - current_yaw)
    if abs(diff) <= params.yaw_tol_rad:
        return (0.0, True)
    return (math.copysign(params.max_yaw_rate_rps, diff), False)


# ──────────────────────────────────────────────────────────────────
# Pure Pursuit
# ──────────────────────────────────────────────────────────────────
def advance_index(
    robot: Pose2D, points: Sequence[Pose2D], current_index: int, params: ReplayParams,
) -> int:
    """ロボットが通過した点まで current_index を前進させる。

    セグメント idx→idx+1 について、ロボットがその終端の足を越えた
    (セグメントへの射影 t >= 1)、または次の点 idx+1 に arrive_dist_m 以内まで
    近づいたら index を 1 つ進める。進めなくなるまで繰り返す。

    さらに、経路に沿って arrive_dist_m 先までに今の点より近い点があれば、
    そこへ進める（#83）。角を内側に曲がると、点の小さなばらつきで上の 2 つが
    どちらも成り立たず index が角に取り残され、目標点と折り返しの範囲を
    絞ると「先の点がすべて後ろ」と見なされて途中で回り出すため。
    1 点先だけでは、角の近くで距離がほぼ同じになり取り残される。

    ただし折り返しの先端（_is_fold）は、
    その点へ arrive_dist_m の半分まで近づくか、足を越えるまで飛び越さない。
    点が密だと「近い」だけの前進が先端をまたいで帰りの区間へ移り、機体が
    先端の手前で折り返してしまうため。

    旧実装はループが range(current_index, ...) で始まり、初回反復の
    `i > current_index` が必ず False → `else: break` で**常に current_index を
    返す no-op** だった。そのため replay_runner._from_index が 0 に固着し、
    pure_pursuit の探索窓が動かず経路の 2 点目以降へ進めなかった。
    """
    if not points:
        return 0
    idx = max(0, min(current_index, len(points) - 1))
    rx, ry, _ = robot
    ad_sq = params.arrive_dist_m * params.arrive_dist_m
    while idx + 1 < len(points):
        px, py, _ = points[idx]
        nx, ny, _ = points[idx + 1]
        seg_x, seg_y = nx - px, ny - py
        seg_sq = seg_x * seg_x + seg_y * seg_y
        near_next = (nx - rx) ** 2 + (ny - ry) ** 2 <= ad_sq
        passed = seg_sq > 1e-9 and ((rx - px) * seg_x + (ry - py) * seg_y) >= seg_sq
        if (_is_fold(points, idx + 1) and not passed
                and (nx - rx) ** 2 + (ny - ry) ** 2 > ad_sq / 4.0):
            break
        if near_next or passed or seg_sq <= 1e-9:
            idx += 1
            continue
        closer = _closer_point_ahead(robot, points, idx, params.arrive_dist_m)
        if closer is None:
            break
        idx = closer
    return idx


def _closer_point_ahead(
    robot: Pose2D, points: Sequence[Pose2D], idx: int, length_m: float,
) -> Optional[int]:
    """idx から経路に沿って length_m 以内で、idx より機体に近い最初の点。"""
    current = _distance_sq(points, robot, idx)
    total = 0.0
    for j in range(idx + 1, len(points)):
        total += math.hypot(points[j][0] - points[j - 1][0],
                            points[j][1] - points[j - 1][1])
        if total > length_m or _is_fold(points, j):
            return None
        if _distance_sq(points, robot, j) < current:
            return j
    return None


# 折り返しの先端を見分ける基線の長さ。5 cm 間隔の点を隣どうしで比べると、
# 直角の角が小さなばらつきで 90° を超えて折り返しに見える。
_FOLD_BASE_M = 0.10


def _is_fold(points: Sequence[Pose2D], i: int) -> bool:
    """点 i で経路が後ろへ折り返すか（前後 _FOLD_BASE_M の向きが 120° 超違う）。"""
    if not 0 < i < len(points) - 1:
        return False
    a, total = i, 0.0
    while a > 0 and total < _FOLD_BASE_M - 1e-3:
        total += math.hypot(points[a][0] - points[a - 1][0],
                            points[a][1] - points[a - 1][1])
        a -= 1
    b, total = i, 0.0
    while b < len(points) - 1 and total < _FOLD_BASE_M - 1e-3:
        total += math.hypot(points[b + 1][0] - points[b][0],
                            points[b + 1][1] - points[b][1])
        b += 1
    ix, iy = points[i][0] - points[a][0], points[i][1] - points[a][1]
    ox, oy = points[b][0] - points[i][0], points[b][1] - points[i][1]
    return ix * ox + iy * oy < -0.5 * math.hypot(ix, iy) * math.hypot(ox, oy)


# ──────────────────────────────────────────────────────────────────
# 経路からの横ずれ（S-14 表示用。Spec-webui.md §3.7 / Spec-transit.md §4.4）
# ──────────────────────────────────────────────────────────────────
def cross_track_error(
    robot: Pose2D,
    points: Sequence[Pose2D],
    from_index: int = 0,
    window_behind: int = 2,
    window_ahead: int = 10,
) -> float:
    """現在位置が経路（折れ線）から横にどれだけ外れているか [m] を返す。

    最寄り区間への垂線距離（**符号なし・非負**。「どれだけ外れているか」だけを
    示し、左右どちらかは示さない。S-14 の表示が「0.12 m / 最大 0.45 m」の形に
    なることを想定している）。
    yaw は使わない（位置だけの幾何。向きがずれていても位置が経路上なら 0）。

    探索は全点ではなく `from_index` 付近の窓
    `[from_index - window_behind, from_index + window_ahead]`（区間単位）に限る。
    理由:
      - `from_index` は `advance_index` が単調に進める「いま辿っている区間」の
        目安であり、機体の近傍はその前後にあるはず。
      - 経路が自分と交差・並走する（往復経路など）と全点探索は離れた周回へ
        吸着して 0 に潰れる。窓に限ることで「いま走っている側」で測れる。
      - 後ろ側を少し含めるのは、区間を通過し切る直前の機体が「さっきの区間」に
        最も近い状態を拾うため。前側を広めに取るのは、pure_pursuit の目標点が
        前方にあることとの整合（通り過ぎた点だけを見ない）。
    窓が空になる（from_index が範囲外・点が 1 点以下など）ときは窓を無視して
    測れるものだけ測る（下の縁の扱い）。

    縁の扱い:
      - 点列が空 → 0.0（測れない。呼び出し側は前回値を保つなどすること）
      - 点が 1 点だけ → その点までのユークリッド距離
      - 長さ 0 の区間（同一点の連続）→ 区間ではなく点として距離を測る
        （0 除算しない）
    """
    rx, ry, _ = robot
    n = len(points)
    if n == 0:
        return 0.0
    if n == 1:
        px, py, _ = points[0]
        return math.hypot(rx - px, ry - py)

    def seg_dist(px, py, nx, ny):
        seg_x, seg_y = nx - px, ny - py
        seg_sq = seg_x * seg_x + seg_y * seg_y
        if seg_sq <= 1e-12:
            # 同一点の連続 → 始点への距離
            return math.hypot(rx - px, ry - py)
        t = ((rx - px) * seg_x + (ry - py) * seg_y) / seg_sq
        t = 0.0 if t < 0.0 else 1.0 if t > 1.0 else t
        cx, cy = px + t * seg_x, py + t * seg_y
        return math.hypot(rx - cx, ry - cy)

    # 区間 idx は points[idx]→points[idx+1]。窓を区間添字に直す。
    lo = max(0, from_index - window_behind)
    hi = min(n - 2, from_index + window_ahead)
    if hi < lo:
        # from_index が末尾より後ろ等 → 全区間を見る（窓を無視）
        lo, hi = 0, n - 2
    best = float('inf')
    for idx in range(lo, hi + 1):
        px, py, _ = points[idx]
        nx, ny, _ = points[idx + 1]
        d = seg_dist(px, py, nx, ny)
        if d < best:
            best = d
    return best if best != float('inf') else 0.0


def _remaining_length(points: Sequence[Pose2D], from_index: int) -> float:
    if not points:
        return 0.0
    idx = max(0, min(from_index, len(points) - 1))
    total = 0.0
    for i in range(idx, len(points) - 1):
        total += math.hypot(points[i + 1][0] - points[i][0],
                            points[i + 1][1] - points[i][1])
    return total


# ──────────────────────────────────────────────────────────────────
# 向かう端までの残り（D139。Spec-webui.md §3.7）
# ──────────────────────────────────────────────────────────────────
# 走行の添字の前後この長さ [m] の区間だけから、機体の位置を見つける。
_REMAIN_WINDOW_M = 0.5


def cumulative_lengths(points: Sequence[Pose2D]) -> List[float]:
    """始点から各点までの経路に沿った長さ [m]。周期ごとに数え直さないための表。"""
    out: List[float] = []
    total = 0.0
    for i, (x, y, _yaw) in enumerate(points):
        if i:
            total += math.hypot(x - points[i - 1][0], y - points[i - 1][1])
        out.append(total)
    return out


def remaining_distance(
    robot: Pose2D,
    points: Sequence[Pose2D],
    cumulative: Sequence[float],
    from_index: int,
) -> Optional[float]:
    """機体の位置から最後の点まで、経路に沿った残り [m]。測れないときは None。

    cumulative は cumulative_lengths(points)、from_index は走行が使っている
    添字（advance_index）。位置は添字の前後 _REMAIN_WINDOW_M の区間への射影で
    決め、折り返しの先端（_is_fold）の向こうは見ない。経路全体の最寄りで
    決めると、行って戻る経路・交わる経路で行きと帰りを取り違える。手で経路の
    外へ動かしても、添字の近くから離れない。
    """
    n = len(points)
    if n == 0:
        return None
    if n == 1:
        return 0.0
    rx, ry, ryaw = robot
    idx = max(0, min(from_index, n - 1))
    total = cumulative[-1]

    # 走行の添字は、機体が折り返しの先端へ着く少し手前で帰りの区間へ進む
    # （advance_index の「次の点が近い」）。重なった帰りの区間へ射影すると短く
    # 出るので、添字のすぐ後ろ（か添字の所）に先端があり、機体がまだ行きの
    # 向きのままなら、先端まで残っている分を足して数える。行き過ぎた分は
    # 足さない（先端で残りが増えて見えるため）。
    fold = idx
    while fold > 0 and cumulative[idx] - cumulative[fold] <= _REMAIN_WINDOW_M:
        if _is_fold(points, fold):
            # 点がばらつくと先端の隣も折り返しに見える。続いている分のうち、
            # 行きの向きに一番先の点を先端にする。
            first = fold
            while _is_fold(points, first - 1):
                first -= 1
            j = first - 1
            while j > 0 and cumulative[first] - cumulative[j] < 0.10:
                j -= 1
            ix = points[first][0] - points[j][0]
            iy = points[first][1] - points[j][1]
            length = math.hypot(ix, iy)
            if length > 0.0 and ix * math.cos(ryaw) + iy * math.sin(ryaw) > 0.0:
                tip = max(range(first, fold + 1),
                          key=lambda k: points[k][0] * ix + points[k][1] * iy)
                short = ((points[tip][0] - rx) * ix
                         + (points[tip][1] - ry) * iy) / length
                if short <= _REMAIN_WINDOW_M:
                    left = max(0.0, short) + total - cumulative[tip]
                    return left if math.isfinite(left) else None
            break
        fold -= 1

    lo = idx
    while (lo > 0 and not _is_fold(points, lo)
           and cumulative[idx] - cumulative[lo - 1] <= _REMAIN_WINDOW_M):
        lo -= 1
    hi = min(idx + 1, n - 1)
    while (hi < n - 1 and not _is_fold(points, hi)
           and cumulative[hi + 1] - cumulative[idx] <= _REMAIN_WINDOW_M):
        hi += 1
    lo = min(lo, hi - 1)   # idx が最後の点でも区間を 1 つは見る

    best_d = math.inf
    left = None
    for i in range(lo, hi):
        px, py, _ = points[i]
        sx, sy = points[i + 1][0] - px, points[i + 1][1] - py
        seg_sq = sx * sx + sy * sy
        t = 0.0
        if seg_sq > 1e-12:
            t = max(0.0, min(1.0, ((rx - px) * sx + (ry - py) * sy) / seg_sq))
        d = math.hypot(rx - px - t * sx, ry - py - t * sy)
        if d < best_d:   # 同じ距離なら手前の区間（残りが長い側）
            best_d = d
            left = total - cumulative[i] - t * math.sqrt(seg_sq)
    if left is None or not math.isfinite(left):
        return None
    return max(0.0, left)


def already_at_end(pose, points: Sequence[Pose2D], from_index: int,
                   params: ReplayParams, slack_m: float) -> bool:
    """いま再生を始めたらすぐ到着になり、かつ残りの道のりが短いか（#52）。

    到着判定は advance_index + pure_pursuit をそのまま使う。残りが
    `arrive_dist_m + slack_m` 以下のときだけ True なので、始点と終点が
    近い経路（行って戻る・一周）の始点では False になる。
    点が無い・姿勢が無いときは False。pure_pursuit 自体は変えない。
    """
    if pose is None or not points:
        return False
    idx = advance_index(pose, points, from_index, params)
    cmd = pure_pursuit(pose, points, params, idx)
    if not cmd.arrived:
        return False
    return _remaining_length(points, idx) <= params.arrive_dist_m + slack_m


def _remaining_from_robot(
    robot: Pose2D, points: Sequence[Pose2D], idx: int,
) -> float:
    """機体 → 点 idx+1 → … → 最後の点 の道のり [m]。"""
    last = len(points) - 1
    nxt = min(idx + 1, last)
    return (math.hypot(points[nxt][0] - robot[0], points[nxt][1] - robot[1])
            + _remaining_length(points, nxt))


def _window_end(points: Sequence[Pose2D], idx: int, length_m: float) -> int:
    """点 idx から経路に沿って length_m 先までの最後の添字。次の点は必ず含める。

    途中に折り返しの先端（_is_fold）があれば、そこで打ち切る。先端の向こうの
    点を目標や折り返しの判定に入れると、短い戻りで先端を飛ばして走ったり、
    先端で折り返しと判定できなかったりする（#83）。
    """
    last = len(points) - 1
    end = min(idx + 1, last)
    total = math.hypot(points[end][0] - points[idx][0],
                       points[end][1] - points[idx][1])
    while end < last and not _is_fold(points, end):
        total += math.hypot(points[end + 1][0] - points[end][0],
                            points[end + 1][1] - points[end][1])
        if total > length_m:
            break
        end += 1
    return end


def _ahead(robot: Pose2D, point: Pose2D) -> bool:
    """点が機体の後ろ（前後方向の成分が負）でないか。"""
    return ((point[0] - robot[0]) * math.cos(robot[2])
            + (point[1] - robot[1]) * math.sin(robot[2])) >= 0.0


def pure_pursuit(
    robot: Pose2D,
    points: Sequence[Pose2D],
    params: ReplayParams,
    from_index: int = 0,
) -> ReplayCommand:
    """記録点列に沿って (v, w) を返す pure-pursuit。

    1. from_index を advance_index で進め（idx）、idx から経路に沿って
       lookahead_m の 2 倍先（手前に折り返しの先端があればそこ）までの点だけを見る（#83: 離れた別の区間を選ばない）。
       前方で lookahead_m 以上離れた最初の点。無ければ範囲内で前方の一番遠い点。
    2. idx が最後の点、または「最後の点まで arrive_dist_m 以内」かつ
       「機体から測った残りの道のりが arrive_dist_m の 2 倍以下」なら到着。
    3. それ以外:
         alpha = 目標点へのベアリングの base_link 相対角
         w = clamp(2 * cruise * sin(alpha) / lookahead, ±max_yaw_rate_rps)
         v = cruise * max(0.2, cos(alpha))   # 旋回が大きいほど落とす
    """
    if not points:
        return ReplayCommand(0.0, 0.0, 0, True)

    last_index = len(points) - 1
    rx, ry, ryaw = robot
    idx = advance_index(robot, points, from_index, params)

    # 1. ルックアヘッド目標選択。ロボット後方の点はスキップする
    #    （後方点を目標にすると alpha≈±π で U ターンし、経路始点との往復に固着する）。
    end = _window_end(points, idx, 2.0 * params.lookahead_m)
    target_index = end
    farthest = -1.0
    for i in range(idx, end + 1):
        if not _ahead(robot, points[i]):
            continue
        d = math.hypot(points[i][0] - rx, points[i][1] - ry)
        if d >= params.lookahead_m:
            target_index = i
            break
        if d > farthest:
            farthest = d
            target_index = i
    tx, ty, _ = points[target_index]

    # 2. 到着判定。最後の点の近さだけで見ると、始点と終点が近い経路では
    #    始点で到着になる（#83）ので、残りの道のりも短いことを求める。
    lx, ly, _ = points[last_index]
    if idx >= last_index or (
            math.hypot(lx - rx, ly - ry) <= params.arrive_dist_m
            and _remaining_from_robot(robot, points, idx)
            <= 2.0 * params.arrive_dist_m):
        return ReplayCommand(0.0, 0.0, last_index, True)

    # 3. pure-pursuit
    # WAIVER(demo): W-02（縮小）— この純コアは pose の出どころを問わない。
    # replay_runner が map フレーム経路なら slam_toolbox の map→base_link を、
    # odom フォールバックなら /odom を渡す（前者は走行中も連続補正あり）。
    bearing = math.atan2(ty - ry, tx - rx)
    alpha = normalize_angle(bearing - ryaw)
    w = 2.0 * params.cruise_speed_mps * math.sin(alpha) / params.lookahead_m
    w = max(-params.max_yaw_rate_rps, min(params.max_yaw_rate_rps, w))
    v = params.cruise_speed_mps * max(0.2, math.cos(alpha))
    return ReplayCommand(v, w, target_index, False)


def follow_step(
    robot: Pose2D,
    points: Sequence[Pose2D],
    params: ReplayParams,
    from_index: int,
    turning: bool,
    current_v: float,
) -> Tuple[ReplayCommand, bool]:
    """追従の 1 周期。返り値: (指令, 新しい turning)。

    経路が後ろへ折り返す所（idx より先の lookahead_m 分の点がすべて機体の
    後ろ）では、まず前進を 0 まで落とし、止まってからその範囲で一番遠い点の
    方位へその場で回る（#83。後退はしない）。turning は「回っている途中」の
    印で、向きが 90° を切った時点で追従へ戻すと弧を描いて外れるため、
    yaw_tol_rad 以内に揃うまで保つ。current_v はランプ後のいまの並進指令。
    """
    cmd = pure_pursuit(robot, points, params, from_index)
    if cmd.arrived:
        return cmd, False
    idx = advance_index(robot, points, from_index, params)
    window = range(idx + 1, _window_end(points, idx, params.lookahead_m) + 1)
    if not turning:
        turning = not any(_ahead(robot, points[i]) for i in window)
        if not turning:
            return cmd, False

    # 回る先: 折り返しの判定に使うのと同じ範囲で、機体から一番遠い点。
    # 範囲の外の点を向くと、回り終えても範囲の点がすべて後ろのままで、
    # 次の周期にまた折り返しと判定して印がばたつく。
    aim = max(window, key=lambda i: _distance_sq(points, robot, i))
    bearing = math.atan2(points[aim][1] - robot[1], points[aim][0] - robot[0])
    w, done = rotate_toward(robot[2], bearing, params)
    if abs(current_v) > 1e-6:
        return ReplayCommand(0.0, 0.0, aim, False), True
    if done:
        return cmd, False
    return ReplayCommand(0.0, w, aim, False), True
