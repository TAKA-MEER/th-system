"""
venue_nav_core.py
==================
venue_navigator の純ロジック（ROS2 非依存）

-旋回誤差の正規化・旋回指令のクランプ・到着判定。
ROS2 ノード (venue_navigator.py) はこのモジュールを import して使用する。
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Tuple


@dataclass
class VenueNavParams:
    align_tolerance_rad: float = 0.09     # ~5deg。evt.align_done を出す閾値
    align_kp: float = 1.2                 # 旋回 P ゲイン
    align_w_max_rps: float = 0.6          # 旋回上限（指令生成側の上限）
    # その場旋回の速さの下限（Spec-onsite.md §6.2.1。2026-11-10）。
    # モーターの不感帯（0.25〜0.30）より上。registry の turn_in_place_w_min_rps。
    turn_in_place_w_min_rps: float = 0.40
    blocked_recheck_period_s: float = 2.0
    arrival_xy_tol_m: float = 0.12


# SM-3.1.2-118: 盤前移動・呼び寄せ・待機場所へ戻る途中は、PAUSE を含むどの状態でも
# 行き先を選べない。th_state の transitions.yaml T-NAV-goto-reject と同じ集合。
# 選べる状態（AT_HOME の IDLE_H/PAUSE・AT_PANEL・IDLE など）の列挙ではなく、
# 選べない側を列挙する（/system/state 未受信の空モードで拒否して起動直後の
# 呼び出しを巻き込まないため）。
GOTO_BLOCKED_MODES = frozenset({'PANEL_NAV', 'SUMMON', 'HOME_NAV'})


def select_pin_allowed(mode: str, state: str = '') -> bool:
    """/onsite/select_pin を受け付けてよいか。移動中でも塞がれて待っている間は
    受ける（SM-3.1.2-164。ただし保留ゴールは書き換えず仮に置く）。"""
    return mode not in GOTO_BLOCKED_MODES or state == 'BLOCKED'


def select_pin_is_tentative(mode: str) -> bool:
    """移動中のモードで受けた select_pin は、ui.goto が通るまで仮の行き先。"""
    return mode in GOTO_BLOCKED_MODES


# 仮の行き先の寿命 [s]。画面は select_pin の応答の直後に ui.goto を送る。
# ui.goto が拒否された・来なかった仮の行き先が、後の別の操作に使われないようにする。
PROPOSED_GOAL_TTL_S = 5.0

# ui.goto の kind → 移動モード（th_state の GOTO_KIND_MAP の試験場内の分）。
GOAL_KIND_MODE = {'PANEL': 'PANEL_NAV', 'HOME': 'HOME_NAV', 'SUMMON': 'SUMMON'}


def proposed_goal_for(proposed, proposed_at, now: float, panel_id):
    """change_goal で使う仮の行き先。無い・古い・指定の盤と違うなら None。"""
    if proposed is None or now - proposed_at > PROPOSED_GOAL_TTL_S:
        return None
    if panel_id and proposed.get('pin_id') != panel_id:
        return None
    return proposed


def is_same_destination(from_mode: str, kind: str, current_pin, new_pin) -> bool:
    """選んだ行き先が今と同じか（同じなら「別の道を探す」と同じ扱い。SM-3.1.2-164）。
    呼び寄せは選ぶたびに 2 点指示からなので、同じ行き先にはならない。"""
    target = GOAL_KIND_MODE.get(kind)
    if target != from_mode:
        return False
    if target == 'HOME_NAV':
        return True
    if target != 'PANEL_NAV' or current_pin is None:
        return False
    return new_pin is None or new_pin.get('pin_id') == current_pin.get('pin_id')


# 引き直した経路で走り始めたとみなすまで [s]（FollowPath が受け付けられてから）。
# これより前に塞がれたら「別の道は見つからなかった」。
REROUTE_STARTED_S = 2.0


def reroute_failed(follow_accepted_at, now: float) -> bool:
    """引き直しのあと走り出せないまま塞がれたか。"""
    return follow_accepted_at is None or now - follow_accepted_at < REROUTE_STARTED_S


def select_pin_reject_message(mode: str, state: str) -> str:
    """select_pin を拒否するときの利用者向け理由（日本語）。"""
    if state == 'PAUSE':
        return '一時停止中は行き先を選べません。「走行」で続きを走るか、「中断」してから選んでください'
    return '移動中は行き先を選べません。着いてから、または「中断」してから選んでください'


# SM-3.1.2-119: 会場地図を持たない間は自律移動を始めない・再開しない。
# /map_session/status（slot VENUE）の mode が 'UNLOADED' と届いているときだけ塞ぐ。
# 未受信（''）・LOCALIZING・MAPPING（前日 PREP の地図作成中）は塞がない。
# th_state の guards.venue_unloaded と同じ判定。
VENUE_NOT_LOADED_MESSAGE = (
    '推定が立ち上がり直したため会場地図がありません。'
    '待機場所へ手で戻して地図を開き直してください')


def venue_blocks_autonomy(venue_mode: str) -> bool:
    """会場地図を持たないことが届いていて、自律移動を止めるべきか。"""
    return venue_mode == 'UNLOADED'


def published_panel_goal(mode: str, pending_goal):
    """`/onsite/panel_goal` として外へ出すべき行き先（F-67・Spec-onsite §4.1）。

    モードが `PANEL_NAV` で保留ゴール（`pin_id`・`x`・`y`・`yaw` を持つ dict）が
    あるときだけ `(pin_id, x, y, yaw)` を返し、それ以外は None（行き先なし）。
    `_current_goal()` の PANEL_NAV の扱い（保留ゴールを使うのは PANEL_NAV の
    ときだけ）と一致させる。保留ゴールは消されないので、この関数は「いま出す
    値」を決めるだけにし、消去はしない。
    """
    if mode != 'PANEL_NAV' or pending_goal is None:
        return None
    return (pending_goal.get('pin_id', ''),
            float(pending_goal['x']), float(pending_goal['y']),
            float(pending_goal['yaw']))


def yaw_error(current_yaw: float, target_yaw: float) -> float:
    """current→target のヨー差 [rad]。(-pi, pi] へ正規化する。"""
    err = target_yaw - current_yaw
    err = (err + math.pi) % (2.0 * math.pi) - math.pi
    return err


def align_cmd_wz(current_yaw: float, target_yaw: float,
                 params: VenueNavParams) -> Tuple[float, bool]:
    """旋回指令 (angular_z, done)。|err| < tol なら (0.0, True)。

    回すときはモーターの不感帯より上の速さにする（Spec-onsite.md §6.2.1。
    2026-11-10）。比例制御のまま最後に指令を細らせると不感帯に入って回らない。
    大きさは [turn_in_place_w_min_rps, align_w_max_rps] に収める。
    下限 > 上限の設定が来たときは、黙って逆転させず上限まで下げる
    （上限は安全側の値なので、そちらを優先する）。
    """
    err = yaw_error(current_yaw, target_yaw)
    if abs(err) < params.align_tolerance_rad:
        return 0.0, True
    w_min = min(params.turn_in_place_w_min_rps, params.align_w_max_rps)
    magnitude = min(params.align_w_max_rps, max(w_min, abs(params.align_kp * err)))
    return math.copysign(magnitude, err), False


def arrived(robot_x: float, robot_y: float, goal_x: float, goal_y: float,
            params: VenueNavParams) -> bool:
    """ロボット xy がゴール xy から arrival_xy_tol_m 以内か（euclid）。"""
    return math.hypot(robot_x - goal_x, robot_y - goal_y) < params.arrival_xy_tol_m


# Nav2 が SUCCEEDED を返したとき、機体がゴールからこれ以上離れていたら鵜呑みにしない [m]。
# 通常の許容差(arrival_xy_tol_m・Nav2 の goal checker)よりずっと大きい値にして、
# 正規の到着を弾かない。
SPURIOUS_SUCCESS_DIST_M = 0.5


def success_is_plausible(robot_xy, goal, max_dist: float = SPURIOUS_SUCCESS_DIST_M) -> bool:
    """Nav2 の FollowPath が SUCCEEDED を返したのが本当に到着か（純関数）。

    2026-10-09 実機: Nav2 controller の tf バッファの map→odom が約 57 秒止まり
    (`Transform data too old`)、ゴールを変換できないまま「Reached the goal!」と
    即成功を返した。venue_navigator がそれを信じて、ゴールの 1.7 m 手前で
    「待機場所に着いた」として向き合わせを始め、戻れなかった。
    位置が分からない(None)ときは判定できないので信じる(従来どおり)。
    """
    if robot_xy is None or goal is None:
        return True
    return math.hypot(robot_xy[0] - float(goal['x']),
                      robot_xy[1] - float(goal['y'])) <= max_dist


def should_unblock_for_arrival(robot_xy, goal, params: VenueNavParams) -> bool:
    """BLOCKED 中に到着圏内なら evt.unblocked で NAV に戻すべきか（2026-09-10）。

    盤前で膠着（footprint が膨張域に食い込んで RPP が毎回 ABORT）しても、
    xy が arrival_xy_tol_m 以内なら再探索を繰り返さず NAV に戻して
    _align_timer の到着フォールバックに完了させる。

    robot_xy: (x, y) or None。goal: {'x','y',...} or None。どちらか無ければ False。
    """
    if robot_xy is None or goal is None:
        return False
    return arrived(robot_xy[0], robot_xy[1],
                   float(goal['x']), float(goal['y']), params)


def find_home_goal(pins) -> dict | None:
    """kind == 'HOME' のピンからゴール dict {x, y, yaw} を探す。

    pins: 各要素が `kind` / `x` / `y` / `yaw` を持つ dict の列。
    HOME ピンが無ければ None（ノードは evt.blocked を出して待つ）。
    """
    if pins is None:
        return None
    for pin in pins:
        if getattr(pin, 'get', None) is not None and pin.get('kind') == 'HOME':
            return {'x': float(pin['x']), 'y': float(pin['y']),
                    'yaw': float(pin['yaw'])}
    return None


# ── 塞がれた経路の先の確認（Spec-onsite §6.3。2026-10-12）────────────────
# 「通れるようになった」＝残りの経路の先が、いまの障害物マップで空いていること。
# 走り出せたかどうかでは判定しない（実機 2026-10-10 は障害物へ向かって走り直す往復）。

# 経路の先を確認する距離 [m]（機体の現在位置に最も近い経路上の点から経路に沿って）。
PATH_AHEAD_CHECK_M = 1.5

# 通れない値の下限（nav_msgs/OccupancyGrid の値。Nav2 costmap の公開値）。
# 致死(100)だけでなく内接(99)も通れない扱いにする。機体は 0.55 m 角で、
# 経路中心が内接域なら機体は壁に触れるため。内接より低い値(膨張域 1〜98)は通れる。
# 未知(-1)は障害物ではないので通れる扱い（経路計画が未知を許す設定と揃える）。
COSTMAP_BLOCKED_MIN = 99

# 障害物マップがこれ以上更新されていなければ「確認できない＝空いていない」[s]。
COSTMAP_STALE_S = 5.0


def _cell_blocked(grid, x: float, y: float) -> bool:
    """map 座標 (x, y) のセルが通れないか。範囲外は確認できないので True。

    grid: width/height/resolution/origin_x/origin_y/data を持つもの。
    原点の向きは無回転（Nav2 の costmap は常に無回転）として扱う。
    """
    res = float(grid.resolution)
    ix = int(math.floor((x - float(grid.origin_x)) / res))
    iy = int(math.floor((y - float(grid.origin_y)) / res))
    if ix < 0 or iy < 0 or ix >= grid.width or iy >= grid.height:
        return True
    return int(grid.data[iy * grid.width + ix]) >= COSTMAP_BLOCKED_MIN


def _cell_value(grid, x: float, y: float):
    """map 座標 (x, y) のセルの値。範囲外は None（確認できない）。"""
    res = float(grid.resolution)
    ix = int(math.floor((x - float(grid.origin_x)) / res))
    iy = int(math.floor((y - float(grid.origin_y)) / res))
    if ix < 0 or iy < 0 or ix >= grid.width or iy >= grid.height:
        return None
    return int(grid.data[iy * grid.width + ix])


def _samples_along_ahead(path_xy, robot_xy, grid, ahead_m: float):
    """機体に最も近い経路上の点から経路に沿って ahead_m までの補間点の列。
    経路が空・機体位置不明・マップ無しは空の列。"""
    if grid is None or robot_xy is None or not path_xy:
        return []
    pts = [(float(p[0]), float(p[1])) for p in path_xy]
    rx, ry = float(robot_xy[0]), float(robot_xy[1])
    start = min(range(len(pts)),
                key=lambda i: (pts[i][0] - rx) ** 2 + (pts[i][1] - ry) ** 2)
    step = max(float(grid.resolution) * 0.5, 1e-3)
    out = [pts[start]]
    travelled = 0.0
    for i in range(start, len(pts) - 1):
        ax, ay = pts[i]
        bx, by = pts[i + 1]
        seg = math.hypot(bx - ax, by - ay)
        if seg <= 0.0:
            continue
        remain = ahead_m - travelled
        end = min(seg, remain)
        n = max(1, int(math.ceil(end / step)))
        for k in range(1, n + 1):
            d = end * k / n
            t = d / seg
            out.append((ax + (bx - ax) * t, ay + (by - ay) * t))
        travelled += end
        if travelled >= ahead_m - 1e-9:
            break
    return out


def path_ahead_clear_detail(path_xy, robot_xy, grid,
                            ahead_m: float = PATH_AHEAD_CHECK_M):
    """path_ahead_clear の詳細版（8-g P9。fk 申し送り 30）。

    (clear, hit) を返す。hit は最初に引っかかった標本の (x, y, value)。
    value はセルの値（占有の値）。範囲外は確認できないので通れない扱いで、
    value は None（ログでは out_of_map と書く）。clear なら hit は None。
    """
    samples = _samples_along_ahead(path_xy, robot_xy, grid, ahead_m)
    if not samples:
        return False, None
    for x, y in samples:
        if _cell_blocked(grid, x, y):
            return False, (x, y, _cell_value(grid, x, y))
    return True, None


def path_ahead_clear(path_xy, robot_xy, grid,
                     ahead_m: float = PATH_AHEAD_CHECK_M) -> bool:
    """経路の先 ahead_m [m] が空いているか（純関数）。

    path_xy: 経路の (x, y) の列（map 系）。robot_xy: 機体位置 (x, y)。
    機体に最も近い経路上の点から経路に沿って ahead_m まで、点の間も
    解像度の半分刻みで補間して、通れないセルが 1 つでもあれば False。
    未知（-1）は通れる扱い（試験場内の従来どおり）。
    経路が空・機体位置不明・マップ無しは確認できないので False。
    """
    clear, _hit = path_ahead_clear_detail(path_xy, robot_xy, grid, ahead_m)
    return clear


# 地図の穴（Spec-measure.md §4.2。8-g P10。DetailedDesign-measure.md §6.9）:
# 空きに囲まれた 1 マスの不明（-1）は、SLAM の地図に残る穴で、
# 経路の上（とくに目的地）に乗るたびに path_unknown で止まっていた
# （fk 申し送り 31）。まわりの 8 マスがすべて空きと分かっているものだけを
# 地図のできている所として数える。障害物の判定は変えない。


def is_map_hole(grid, x: float, y: float) -> bool:
    """map 座標 (x, y) のセルが地図の穴か（純関数。8-g P10）。

    grid: width/height/resolution/origin_x/origin_y/data を持つもの。
    セルの値が -1 で、その 8 近傍がすべて格子の範囲内で 0 ≤ 値 < 50（空き）
    のときだけ True。範囲外のセル（標本自体が範囲外）・8 近傍に範囲外・-1・
    50 以上が 1 つでもあれば False（従来どおり不明に数える）。
    標本自体が -1 でないセルは False。
    """
    res = float(grid.resolution)
    if res <= 0:
        return False
    ix = int(math.floor((x - float(grid.origin_x)) / res))
    iy = int(math.floor((y - float(grid.origin_y)) / res))
    w, h = int(grid.width), int(grid.height)
    if ix < 0 or iy < 0 or ix >= w or iy >= h:
        return False
    data = grid.data
    if int(data[iy * w + ix]) != -1:
        return False
    for dy in (-1, 0, 1):
        jy = iy + dy
        if jy < 0 or jy >= h:
            return False
        for dx in (-1, 0, 1):
            if dx == 0 and dy == 0:
                continue
            jx = ix + dx
            if jx < 0 or jx >= w:
                return False
            if not 0 <= int(data[jy * w + jx]) < 50:
                return False
    return True


def path_ahead_has_unknown(path_xy, robot_xy, grid,
                           ahead_m: float = PATH_AHEAD_CHECK_M,
                           trail=None) -> bool:
    """経路の先 ahead_m [m] に未知のセル（-1）があるか（純関数。8-g P5b）。

    自律測定（AUTO_MEASURE）の手前 1.5 m の検査で使う: 「地図ができている」ことを
    確かめるため、未知なら通れない扱いで BLOCKED にする（Spec-measure.md §4.2）。
    範囲外は地図が無い＝未知として True。経路が空・機体位置不明・マップ無しは
    判定できないので False（呼び側が「確認できない」として塞ぐ）。
    8-g P8（§6.9）: `trail`（機体が通った跡の量子化セルの集合。
    trail_cells_for_footprint の戻り値）を渡すと、記録した所に入る不明の
    セルは不明に数えない（LiDAR が機体の真下を見ないため、止まっていた所が
    不明のまま残って通るたびに止まっていた）。障害物の判定は変えない。
    8-g P10（§6.9）: 地図の穴（is_map_hole）も不明に数えない。
    """
    has_unknown, _hit = path_ahead_has_unknown_detail(
        path_xy, robot_xy, grid, ahead_m, trail=trail)
    return has_unknown


def path_ahead_has_unknown_detail(path_xy, robot_xy, grid,
                                  ahead_m: float = PATH_AHEAD_CHECK_M,
                                  trail=None):
    """path_ahead_has_unknown の詳細版（8-g P9。fk 申し送り 30）。

    (has_unknown, hit) を返す。hit は最初に引っかかった標本の (x, y, value)。
    value は -1（範囲外は None＝ログでは out_of_map）。跡の中の不明と
    地図の穴は数えない（path_ahead_has_unknown と同じ）。不明が無ければ hit は None。
    """
    samples = _samples_along_ahead(path_xy, robot_xy, grid, ahead_m)
    if not samples:
        return False, None
    res = float(grid.resolution)
    for x, y in samples:
        v = _cell_value(grid, x, y)
        if v is None or v < 0:
            if trail and (int(math.floor(x / res)), int(math.floor(y / res))) in trail:
                continue
            if v is not None and is_map_hole(grid, x, y):
                continue
            return True, (x, y, v)
    return False, None


# ── 通った跡（Spec-measure.md §4.2。8-g P8。DetailedDesign-measure.md §6.9）──
# 自律測定に入ってから機体の形（0.55 m 角・base_link の向き）が占めた所を
# 記録する。/map の原点は地図が育つと動くので、格子の番号ではなく
# map 座標で量子化した集合で持つ（原点が動いても同じ所を指す）。

def trail_cells_for_footprint(x: float, y: float, yaw: float,
                              resolution: float,
                              half: float = 0.275) -> set:  # FOOTPRINT_HALF_M（後出）
    """機体の形が占めた所の、解像度 resolution の格子（map 座標で量子化）。

    量子化は原点に依らない `floor(coord / resolution)`（格子番号では持たない）。
    セルの中心が機体の正方形の中にあるセルを全部足す。
    """
    res = float(resolution)
    if res <= 0:
        return set()
    x = float(x)
    y = float(y)
    c, s = math.cos(float(yaw)), math.sin(float(yaw))
    ext = half * (abs(c) + abs(s))
    ix0 = int(math.floor((x - ext) / res))
    ix1 = int(math.floor((x + ext) / res))
    iy0 = int(math.floor((y - ext) / res))
    iy1 = int(math.floor((y + ext) / res))
    out = set()
    for iy in range(iy0, iy1 + 1):
        cy = (iy + 0.5) * res
        for ix in range(ix0, ix1 + 1):
            cx = (ix + 0.5) * res
            dx, dy = cx - x, cy - y
            if abs(dx * c + dy * s) <= half and abs(-dx * s + dy * c) <= half:
                out.add((ix, iy))
    return out


def lethal_in_circle(grid, center_x: float, center_y: float,
                     radius: float, blocked_min: int = 100) -> bool:
    """円の中に致死（値 ≥ blocked_min）のセルがあるか（純関数。8-g P8）。

    着く所の確認（§6.9）で、目的地の位置から半径分の中を見る。
    内接（99）とそれ未満の膨らみは数えない（角の円と同じ決まり）。
    """
    res = float(grid.resolution)
    if res <= 0:
        return True
    ox, oy = float(grid.origin_x), float(grid.origin_y)
    w, h = int(grid.width), int(grid.height)
    ix0 = max(0, int(math.floor((center_x - radius - ox) / res)))
    ix1 = min(w - 1, int(math.floor((center_x + radius - ox) / res)))
    iy0 = max(0, int(math.floor((center_y - radius - oy) / res)))
    iy1 = min(h - 1, int(math.floor((center_y + radius - oy) / res)))
    data = grid.data
    r2 = radius * radius
    for iy in range(iy0, iy1 + 1):
        cy = oy + (iy + 0.5) * res
        for ix in range(ix0, ix1 + 1):
            if int(data[iy * w + ix]) < blocked_min:
                continue
            cx = ox + (ix + 0.5) * res
            if (cx - center_x) ** 2 + (cy - center_y) ** 2 <= r2:
                return True
    return False


def path_start_bearing_rad(path_xy, robot_xy, robot_yaw: float,
                           ahead_m: float = 0.3):
    """経路の始まりの向きを base_link での方位 [rad] で返す（純関数。8-g P8）。

    機体に最も近い経路上の点から、経路に沿って約 ahead_m 先の点への方位を、
    機体の向き `robot_yaw` で base_link へ直す。経路が短いときは終点。
    経路が空・機体位置不明は None（呼び側は「確かめられない」で送らない）。
    """
    if robot_xy is None or not path_xy:
        return None
    pts = [(float(p[0]), float(p[1])) for p in path_xy]
    rx, ry = float(robot_xy[0]), float(robot_xy[1])
    start = min(range(len(pts)),
                key=lambda i: (pts[i][0] - rx) ** 2 + (pts[i][1] - ry) ** 2)
    travelled = 0.0
    target = pts[-1]
    for i in range(start, len(pts) - 1):
        ax, ay = pts[i]
        bx, by = pts[i + 1]
        seg = math.hypot(bx - ax, by - ay)
        if seg <= 0.0:
            continue
        if travelled + seg >= ahead_m:
            t = 0.0 if seg <= 0.0 else (ahead_m - travelled) / seg
            target = (ax + (bx - ax) * t, ay + (by - ay) * t)
            break
        travelled += seg
    map_bearing = math.atan2(target[1] - ry, target[0] - rx)
    return (map_bearing - float(robot_yaw) + math.pi) % (2.0 * math.pi) - math.pi


# 8-g P8（DetailedDesign-measure.md §6.9）: 二段の円の向きの判定。
# th_measure/clearance_core.ring_allows_direction と th_state/guards の
# _ring_allows_direction と同じ表で縛る（test_ring_allows_direction_shared.py）。
def ring_allows_direction(bearings, dir_rad: float) -> bool:
    """二段の円の「間」にある物の方位が、進む向き dir_rad から離れているか。

    一覧のすべての方位が `abs(wrap(b - dir)) > π/2`（進む向きの後ろ半分）
    なら True。空なら True。境界（ちょうど 90°）は妨げであり False。
    """
    d = float(dir_rad)
    for b in bearings or []:
        err = (float(b) - d + math.pi) % (2.0 * math.pi) - math.pi
        if not abs(err) > math.pi / 2.0:
            return False
    return True


# ── 引いた経路を機体の形で検査する（Spec-onsite §6.1.1。2026-10-22）─────────
# Nav2 の経路計画は機体を点（内接円 0.275 m 相当）として扱うので、0.55 m 角の機体が
# 通れない狭い隙間にも経路を引く。走り出す前に、経路の各点に機体の四角形をその点の
# 進行方向に置いて、経路計画の地図（/global_costmap/costmap）の通れない区画に当たらないか
# 確かめる。詳細は DetailedDesign-onsite.md「経路の機体形状検査」。

# 機体の半幅 [m]。nav2_params.yaml の global_costmap の footprint（±0.275）と同じ値。
FOOTPRINT_HALF_M = 0.275

# 当たりとみなす値の下限（OccupancyGrid の値）。致死(100)だけを当たりにする。
# 内接(99)は「中心が壁から内接円（0.275 m）以内」の印で、四角形そのものを置いて見る
# この検査で 99 まで含めると内接円ぶん二重に太る。未知(-1)は当たりにしない
# （経路計画が未知を許す設定と揃える。会場地図の外周の未知で通れる通路を拒否しない）。
FOOTPRINT_BLOCKED_MIN = 100

# 経路に沿って機体を置く間隔 [m]。機体の幅(0.55)より十分小さく、置いた四角形どうしが
# 大きく重なるので、細い障害物のすり抜けは無い。0.05 刻みの全点より約 3 倍速い。
FOOTPRINT_STRIDE_M = 0.15

# 進行方向を決めるとき、前後それぞれこの距離の点を結ぶ [m]（経路の 8 近傍のギザギザで
# 向きが揺れて、斜めの通路を誤って拒否しないように均す）。
FOOTPRINT_HEADING_WINDOW_M = 0.10

# 出発点と行き先は機体がその場で回るので、向きを変えて当たらない向きが 1 つでもあれば
# 通す。その場回転で試す向きの数（360 度を等分）。
FOOTPRINT_SPIN_HEADINGS = 16


def footprint_collision_at(grid, x: float, y: float, yaw: float,
                           half: float = FOOTPRINT_HALF_M):
    """map 座標 (x, y)・向き yaw に一辺 2*half の正方形を置いたときの当たり（純関数）。

    戻り値: 当たらなければ None、当たれば最初に見つけた通れないセルの
    (セル中心 x, セル中心 y, 値)。セルは解像度ぶんの正方形として扱い、機体の正方形と
    重なれば（辺が触れるだけは除く）当たり。セル中心だけで見ると壁の厚みの半セルぶん
    （0.025 m）甘くなり、壁面の間隔が機体幅 0.55 m に足りない隙間を通してしまう。
    中心 (x, y) が地図の外なら確認できないので当たり（値 -1）。地図の外にはみ出す
    部分は見ない。grid: width/height/resolution/origin_x/origin_y/data を持つもの。
    """
    res = float(grid.resolution)
    ox, oy = float(grid.origin_x), float(grid.origin_y)
    w, h = int(grid.width), int(grid.height)
    cx = int(math.floor((x - ox) / res))
    cy = int(math.floor((y - oy) / res))
    if cx < 0 or cy < 0 or cx >= w or cy >= h:
        return (x, y, -1)
    c, s = math.cos(yaw), math.sin(yaw)
    ext = half * (abs(c) + abs(s))
    ix0 = max(0, int(math.floor((x - ext - ox) / res)))
    ix1 = min(w - 1, int(math.floor((x + ext - ox) / res)))
    iy0 = max(0, int(math.floor((y - ext - oy) / res)))
    iy1 = min(h - 1, int(math.floor((y + ext - oy) / res)))
    data = grid.data
    lim = half + 0.5 * res * (abs(c) + abs(s)) - 1e-9   # 機体の辺 ± セルの射影の半分
    for iy in range(iy0, iy1 + 1):
        row = iy * w
        dy = oy + (iy + 0.5) * res - y
        for ix in range(ix0, ix1 + 1):
            v = int(data[row + ix])
            if v < FOOTPRINT_BLOCKED_MIN:
                continue
            dx = ox + (ix + 0.5) * res - x
            if abs(dx * c + dy * s) <= lim and abs(-dx * s + dy * c) <= lim:
                return (ox + (ix + 0.5) * res, oy + (iy + 0.5) * res, v)
    return None


def _spin_clear(grid, x: float, y: float, half: float) -> bool:
    """その場で向きを変えて、当たらない向きが 1 つでもあるか。"""
    for k in range(FOOTPRINT_SPIN_HEADINGS):
        yaw = -math.pi + 2.0 * math.pi * k / FOOTPRINT_SPIN_HEADINGS
        if footprint_collision_at(grid, x, y, yaw, half) is None:
            return True
    return False


def _arclength_sampler(pts, stride: float):
    """経路の弧長 s から位置を返す関数と、stride 刻みの弧長列（終点を含む）、総長。"""
    cum = [0.0]
    for i in range(1, len(pts)):
        cum.append(cum[-1] + math.hypot(pts[i][0] - pts[i - 1][0],
                                         pts[i][1] - pts[i - 1][1]))
    total = cum[-1]

    def at(s: float):
        s = max(0.0, min(total, s))
        lo, hi = 0, len(pts) - 1
        while hi - lo > 1:
            mid = (lo + hi) // 2
            if cum[mid] <= s:
                lo = mid
            else:
                hi = mid
        seg = cum[hi] - cum[lo]
        t = 0.0 if seg <= 0.0 else (s - cum[lo]) / seg
        return (pts[lo][0] + (pts[hi][0] - pts[lo][0]) * t,
                pts[lo][1] + (pts[hi][1] - pts[lo][1]) * t)

    s_list = [k * stride for k in range(int(total // stride) + 1)]
    if total - s_list[-1] > 1e-6:
        s_list.append(total)
    return s_list, total, at


def path_footprint_collision(path_xy, grid, goal_yaw=None,
                             half: float = FOOTPRINT_HALF_M,
                             stride: float = FOOTPRINT_STRIDE_M):
    """計画した経路を機体の形で検査する（純関数）。

    path_xy: 経路の (x, y) の列（map 系）。goal_yaw: 行き先の最終向き [rad]（無ければ見ない）。
    戻り値: 全点で当たらなければ None。当たれば最初の当たりの dict
      {'index': 間引いた点の番号, 'x', 'y', 'yaw': 置いた向き, 'cell': (x, y, 値)}。
    ・各点の向きは前後 FOOTPRINT_HEADING_WINDOW_M の点を結ぶ向き（進行方向）。
    ・最初の点（出発点）と最後の点（行き先）は機体がその場で回るので、進行方向で
      当たっても、向きを変えて当たらない向きが 1 つでもあれば通す。
    ・最後の点は、行き先の最終向き goal_yaw でも当たらないこと（これは必ず見る）。
    ・grid が None／経路が空なら確認できないので None（呼び側が扱いを決める）。
    """
    if grid is None or not path_xy:
        return None
    pts = [(float(p[0]), float(p[1])) for p in path_xy]
    s_list, total, at = _arclength_sampler(pts, max(stride, 1e-3))
    last = len(s_list) - 1
    win = FOOTPRINT_HEADING_WINDOW_M
    for i, s in enumerate(s_list):
        x, y = at(s)
        if total > 1e-6:
            ax, ay = at(s - win)
            bx, by = at(s + win)
            yaw = math.atan2(by - ay, bx - ax)
        else:
            yaw = 0.0 if goal_yaw is None else float(goal_yaw)
        hit = footprint_collision_at(grid, x, y, yaw, half)
        if hit is not None and i in (0, last) and _spin_clear(grid, x, y, half):
            hit = None
        if hit is not None:
            return {'index': i, 'x': x, 'y': y, 'yaw': yaw, 'cell': hit}
        if i == last and goal_yaw is not None:
            hit = footprint_collision_at(grid, x, y, float(goal_yaw), half)
            if hit is not None:
                return {'index': i, 'x': x, 'y': y, 'yaw': float(goal_yaw),
                        'cell': hit}
    return None
