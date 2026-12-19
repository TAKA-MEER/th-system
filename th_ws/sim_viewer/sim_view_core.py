"""sim_view_core.py — sim ビューア中継サーバの純コア（ROS 非依存）。

メッセージの組み立て、入力の検証、人の歩行、RTF の計算、静的配信の
パス検査など、ROS2 を import しない判断をここに置く
（配線は sim_view_server.py）。ホストの pytest で直接試験する。
"""

import math
import mimetypes
import os
import re
from urllib.parse import unquote, urlparse

PERSON_RADIUS_M = 0.25
PERSON_SPEED_MIN_MPS = 0.1
PERSON_SPEED_MAX_MPS = 2.0
# 人が機体の手前で止まる距離（中心間）。
ROBOT_STOP_DIST_M = 0.6
# 人・箱を機体のすぐ上（この距離以内）に置かない。
ROBOT_PLACE_MIN_DIST_M = 0.5
# 「人を消す」で退かす床下の高さ（箱を退かすのと同じ）。
PERSON_HIDDEN_Z = -5.0
BOX_NAMES = tuple(f'sim_box_{i}' for i in range(1, 7))
_BOX_NAME_RE = re.compile(r'^sim_box_[1-6]$')
_LOCAL_HOSTS = {'localhost', '127.0.0.1', '::1'}


def is_finite_number(value):
    return (isinstance(value, (int, float)) and not isinstance(value, bool)
            and math.isfinite(float(value)))


def wrap_angle(angle):
    """角度を [-pi, pi] へ寄せる。"""
    return (float(angle) + math.pi) % (2.0 * math.pi) - math.pi


def yaw_from_quaternion(x, y, z, w):
    return math.atan2(2.0 * (w * z + x * y), 1.0 - 2.0 * (y * y + z * z))


def clamp_person_speed(value):
    """人の速さを 0.1〜2.0 m/s へ丸める。有限でなければ例外。"""
    if not is_finite_number(value):
        raise ValueError('人の速さが有限の数ではありません')
    return max(PERSON_SPEED_MIN_MPS, min(PERSON_SPEED_MAX_MPS, float(value)))


def velocity_from_poses(prev, cur, dt):
    """前回の機体姿勢からの [並進速度, 角速度]（prev の向き基準）。"""
    if dt is None or not math.isfinite(dt) or dt <= 0.0:
        return [0.0, 0.0]
    dx = float(cur[0]) - float(prev[0])
    dy = float(cur[1]) - float(prev[1])
    yaw = float(prev[2]) if len(prev) > 2 else 0.0
    forward = dx * math.cos(yaw) + dy * math.sin(yaw)
    turn = wrap_angle(float(cur[2]) - yaw) if len(cur) > 2 else 0.0
    return [forward / dt, turn / dt]


class RtfTracker:
    """実時間に対する sim の速さ（RTF）を移動平均で追う。"""

    def __init__(self, window_s=1.0):
        self._window_s = float(window_s)
        self._anchor = None  # (sim秒, 実秒)
        self.value = None

    def update(self, sim_s, wall_s):
        if not (math.isfinite(sim_s) and math.isfinite(wall_s)):
            return self.value
        if self._anchor is None:
            self._anchor = (float(sim_s), float(wall_s))
            return self.value
        anchor_sim, anchor_wall = self._anchor
        if wall_s - anchor_wall < self._window_s:
            return self.value
        ratio = (sim_s - anchor_sim) / (wall_s - anchor_wall)
        if math.isfinite(ratio) and ratio >= 0.0:
            if self.value is None:
                self.value = ratio
            else:
                self.value = 0.7 * self.value + 0.3 * ratio
        self._anchor = (float(sim_s), float(wall_s))
        return self.value


def bounds_from_primitives(primitives, margin_m=1.0):
    """primitives の外接からシーン範囲 (xmin, xmax, ymin, ymax) を作る。"""
    if not primitives:
        return (-10.0, 10.0, -10.0, 10.0)
    xs, ys = [], []
    for prim in primitives:
        pose = prim.get('pose') or [0, 0, 0, 0, 0, 0]
        yaw = float(pose[5]) if len(pose) > 5 else 0.0
        if prim.get('kind') == 'cylinder':
            reach = float(prim.get('radius', 0.0))
            xs += [pose[0] - reach, pose[0] + reach]
            ys += [pose[1] - reach, pose[1] + reach]
        else:
            size = prim.get('size') or [0.0, 0.0, 0.0]
            for lx in (-size[0] / 2.0, size[0] / 2.0):
                for ly in (-size[1] / 2.0, size[1] / 2.0):
                    xs.append(pose[0] + lx * math.cos(yaw) - ly * math.sin(yaw))
                    ys.append(pose[1] + lx * math.sin(yaw) + ly * math.cos(yaw))
    return (min(xs) - margin_m, max(xs) + margin_m,
            min(ys) - margin_m, max(ys) + margin_m)


def obstacle_overlap_state(x, y, primitives, radius_m=PERSON_RADIUS_M):
    """障害物ごとの重なりの深さ。外側・非衝突なら 0。

    箱は x と y の重なり量の小さいほう、円柱は半径の食い込み。
    """
    depths = []
    for prim in primitives or []:
        pose = prim.get('pose') or [0, 0, 0, 0, 0, 0]
        z = float(pose[2]) if len(pose) > 2 else 0.0
        dx, dy = x - float(pose[0]), y - float(pose[1])
        if prim.get('kind') == 'cylinder':
            half = float(prim.get('length', 0.0)) / 2.0
            if z + half <= 0.0 or z - half >= 1.7:
                continue
            reach = float(prim.get('radius', 0.0)) + radius_m
            depths.append(max(0.0, reach - math.hypot(dx, dy)))
        elif prim.get('kind') == 'box':
            size = prim.get('size') or [0.0, 0.0, 0.0]
            if z + size[2] / 2.0 <= 0.0 or z - size[2] / 2.0 >= 1.7:
                continue
            yaw = float(pose[5]) if len(pose) > 5 else 0.0
            lx = dx * math.cos(yaw) + dy * math.sin(yaw)
            ly = -dx * math.sin(yaw) + dy * math.cos(yaw)
            depths.append(min(
                max(0.0, size[0] / 2.0 + radius_m - abs(lx)),
                max(0.0, size[1] / 2.0 + radius_m - abs(ly))))
    return depths


def obstacle_penetration(x, y, primitives, radius_m=PERSON_RADIUS_M):
    """障害物ごとの深さの最大値。外側・非衝突なら 0。"""
    return max(obstacle_overlap_state(
        x, y, primitives, radius_m), default=0.0)


def point_in_obstacle(x, y, primitives, radius_m=PERSON_RADIUS_M):
    """半径つきの点が障害物（高さの重なる当たり判定）に重なるか。"""
    return obstacle_penetration(x, y, primitives, radius_m) > 0.0


def validate_point(msg, bounds, robot_xy, radius_m=PERSON_RADIUS_M,
                   primitives=None):
    """置く系の入力 {x, y} を確かめて (x, y) を返す。壊れていれば例外。"""
    if not isinstance(msg, dict):
        raise ValueError('入力が JSON オブジェクトではありません')
    x, y = msg.get('x'), msg.get('y')
    if not is_finite_number(x) or not is_finite_number(y):
        raise ValueError('位置が有限の数ではありません')
    x, y = float(x), float(y)
    xmin, xmax, ymin, ymax = bounds
    if not (xmin <= x <= xmax and ymin <= y <= ymax):
        raise ValueError('位置がシーンの範囲外です')
    if robot_xy is not None:
        dist = math.hypot(x - robot_xy[0], y - robot_xy[1])
        if dist < ROBOT_PLACE_MIN_DIST_M + 1e-9:
            raise ValueError('機体のすぐ上には置けません')
    if primitives is not None and point_in_obstacle(x, y, primitives, radius_m):
        raise ValueError('障害物の中には置けません')
    return x, y


def validate_goto(msg, bounds):
    """person_goto の入力 {x, y, speed} を確かめて (x, y, speed) を返す。"""
    if not isinstance(msg, dict):
        raise ValueError('入力が JSON オブジェクトではありません')
    x, y = msg.get('x'), msg.get('y')
    if not is_finite_number(x) or not is_finite_number(y):
        raise ValueError('位置が有限の数ではありません')
    x, y = float(x), float(y)
    xmin, xmax, ymin, ymax = bounds
    if not (xmin <= x <= xmax and ymin <= y <= ymax):
        raise ValueError('位置がシーンの範囲外です')
    return x, y, clamp_person_speed(msg.get('speed', 0.8))


def is_box_name(value):
    return isinstance(value, str) and bool(_BOX_NAME_RE.match(value))


def find_free_box(models):
    """床下にある（まだ置かれていない）箱の名前を1つ返す。無ければ None。"""
    for name in BOX_NAMES:
        pose = (models or {}).get(name)
        if pose is None or pose[2] <= -1.0:
            return name
    return None


class PersonMotion:
    """人を目的地へまっすぐ歩かせる状態（経路探索はしない）。"""

    def __init__(self):
        self.pose = [0.0, 0.0, 0.0]  # [x, y, yaw]
        self.target = None           # (x, y)
        self.speed = 0.8
        self.stop_reason = None

    @property
    def moving(self):
        return self.target is not None

    def set_pose(self, pose):
        self.pose = [float(pose[0]), float(pose[1]),
                     float(pose[2]) if len(pose) > 2 else 0.0]

    def set_target(self, x, y, speed):
        self.target = (float(x), float(y))
        self.speed = clamp_person_speed(speed)
        self.stop_reason = None

    def stop(self):
        self.target = None
        self.stop_reason = None

    def step(self, dt, primitives=None, robot_xy=None):
        """dt 秒進める。動いた（または止まった）ら現在の姿勢を返す。"""
        if self.target is None:
            return None
        if not math.isfinite(dt) or dt <= 0.0:
            return list(self.pose)
        dt = min(float(dt), 0.5)
        tx, ty = self.target
        x, y, yaw = self.pose
        dx, dy = tx - x, ty - y
        dist = math.hypot(dx, dy)
        if dist <= 1e-9:
            self.target = None
            return list(self.pose)
        move = min(self.speed * dt, dist)
        nx = x + dx / dist * move
        ny = y + dy / dist * move
        # 箱・壁の中では重なりが減る一歩だけ、機体の近くでは距離が
        # 増える一歩だけ許す。外から入る一歩や中を横切る一歩は止める。
        if primitives is not None:
            before = obstacle_overlap_state(
                x, y, primitives, PERSON_RADIUS_M)
            after = obstacle_overlap_state(
                nx, ny, primitives, PERSON_RADIUS_M)
            blocked = False
            for old, new in zip(before, after):
                if old <= 0.0:
                    if new > 0.0:
                        blocked = True
                        break
                elif not (new < old):
                    blocked = True
                    break
            if blocked:
                self.target = None
                self.stop_reason = '障害物があるので止まりました'
                return list(self.pose)
        if robot_xy is not None:
            before = math.hypot(x - robot_xy[0], y - robot_xy[1])
            after = math.hypot(nx - robot_xy[0], ny - robot_xy[1])
            if after < ROBOT_STOP_DIST_M and not (
                    before < ROBOT_STOP_DIST_M and after > before):
                self.target = None
                self.stop_reason = '機体が近いので止まりました'
                return list(self.pose)
        self.pose = [nx, ny, math.atan2(dy, dx)]
        if move >= dist - 1e-9:
            self.target = None
        return list(self.pose)


def build_pose_message(t, models, cmd, vel, person_hidden=False):
    """→画面 50 Hz の pose メッセージ。models は {名前: [x,y,z,yaw]}。"""
    models = models or {}

    def pose3(name):
        pose = models.get(name) or [0.0, 0.0, 0.0, 0.0]
        return [float(pose[0]), float(pose[1]), float(pose[3])]

    boxes = []
    for name in BOX_NAMES:
        pose = models.get(name)
        if pose is not None and float(pose[2]) > -1.0:
            boxes.append([name, float(pose[0]), float(pose[1])])
    return {
        'type': 'pose',
        't': float(t),
        'robot': pose3('th_robot'),
        'person': pose3('inspector'),
        'person_hidden': bool(person_hidden),
        'boxes': boxes,
        'cmd': [float(cmd[0]), float(cmd[1])] if cmd else [0.0, 0.0],
        'vel': [float(vel[0]), float(vel[1])] if vel else [0.0, 0.0],
    }


def build_scan_message(scan, robot_pose):
    """LiDAR スキャン dict → 画面 10 Hz の scan メッセージ。

    無効な点（有限でない・測距範囲外）は None にする。
    scan のキー: t, angle_min, angle_increment, ranges, range_min, range_max。
    """
    if scan is None:
        return None
    angle_min = scan.get('angle_min')
    increment = scan.get('angle_increment')
    if not is_finite_number(angle_min) or not is_finite_number(increment):
        return None
    range_min = scan.get('range_min', 0.0)
    range_max = scan.get('range_max', float('inf'))
    ranges = []
    for value in scan.get('ranges') or []:
        if is_finite_number(value) and range_min <= float(value) <= range_max:
            ranges.append(float(value))
        else:
            ranges.append(None)
    return {
        'type': 'scan',
        't': float(scan.get('t', 0.0)),
        'pose': [float(v) for v in (robot_pose or [0.0, 0.0, 0.0])][:3],
        'a0': float(angle_min),
        'da': float(increment),
        'r': ranges,
    }


def build_status_message(state, rtf):
    """→画面 変化時＋1 Hz の status メッセージ。"""
    state = state or {}
    return {
        'type': 'status',
        'mode': state.get('mode', ''),
        'state': state.get('state', ''),
        'estop': bool(state.get('estop_ui') or state.get('estop_hw')),
        'rtf': (float(rtf) if rtf is not None and math.isfinite(rtf) else None),
    }


def origin_allowed(origin, host_header, lan):
    """WebSocket の Origin がページと同じものだけを受ける。"""
    if not origin or not isinstance(origin, str):
        return False
    hostname = urlparse(origin).hostname
    if hostname is None:
        return False
    if hostname in _LOCAL_HOSTS:
        return True
    if not lan or not host_header:
        return False
    host_name = urlparse(f'//{host_header}').hostname
    return host_name is not None and hostname == host_name


_MIME_OVERRIDES = {
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.glb': 'model/gltf-binary',
    '.json': 'application/json; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
}


def mime_for(path):
    ext = os.path.splitext(str(path))[1].lower()
    if ext in _MIME_OVERRIDES:
        return _MIME_OVERRIDES[ext]
    guessed, _encoding = mimetypes.guess_type(str(path))
    return guessed or 'application/octet-stream'


def safe_join(root, url_path):
    """URL パスを root 配下の実パスへ寄せる。外へ出る場合は None。"""
    if root is None or url_path is None:
        return None
    rel = unquote(str(url_path)).split('?', 1)[0].lstrip('/')
    root_abs = os.path.abspath(str(root))
    candidate = os.path.abspath(os.path.join(root_abs, rel))
    try:
        if os.path.commonpath([candidate, root_abs]) != root_abs:
            return None
    except ValueError:
        return None
    return candidate
