#!/usr/bin/env python3
"""depth_brake — カメラだけが見つけた障害物の警告と記録（DC-5）。

購読:
- /depth_camera/depth              (sensor_msgs/Image, 16UC1)
- /depth_camera/camera_info        (sensor_msgs/CameraInfo)
- /depth_camera/obstacles          (sensor_msgs/PointCloud2, base_footprint)
- /cmd_vel                         (geometry_msgs/Twist)
- /safety/limiter_status           (th_system_msgs/LimiterStatus)
- /system/state                    (th_system_msgs/SystemState)
- /person/targets                  (th_system_msgs/PersonTargets)
- /robot/height                    (std_msgs/Float32, transient_local)

配信:
- /depth_camera/brake              (std_msgs/String, JSON)

速度のトピックには一切出さない（記録と警告だけ）。
仕様: Spec-safety.md §2.6・DetailedDesign-depthcamera.md §7
"""
from collections import deque
import json
import math
import os
import time

import numpy as np
import rclpy
from geometry_msgs.msg import Twist
from rclpy.clock import Clock, ClockType
from rclpy.executors import ExternalShutdownException
from rclpy.node import Node
from rclpy.qos import (
    QoSDurabilityPolicy,
    QoSHistoryPolicy,
    QoSProfile,
    QoSReliabilityPolicy,
    qos_profile_sensor_data,
)
from rclpy.time import Time
from sensor_msgs.msg import CameraInfo, Image, PointCloud2
from std_msgs.msg import Float32, String
from tf2_ros import Buffer, ExtrapolationException, TransformException, TransformListener
from th_system_msgs.msg import LimiterStatus, PersonTargets, SystemState

from th_perception.depth_brake_core import BrakeJudge, BrakeParams, EventLog, _json_safe
from th_perception.depth_map_core import VoxelMap, height_problem, within_height
from th_perception.depth_obstacle_core import DepthObstacleExtractor, DepthObstacleParams

_ODOM_FRAME = 'odom'
_BASE_FRAME = 'base_footprint'
_PERSON_DEFAULT_FRAME = 'base_link'
_PERSON_MAX_AGE_S = 1.0
_KEEP_RADIUS_M = 3.0
_TF_RETRY_PERIOD_S = 0.02
_TF_WAIT_MAX_S = 0.30
_JUDGE_PERIOD_S = 0.1
_CMD_STALE_S = 0.5
_LIDAR_STALE_S = 0.5
# 走り出し・向きの切り替わりの直後は、LiDAR の距離がまだ前の向きの値のことがあるので判定しない
_START_GRACE_S = 0.2
_MOVING_EPS_MPS = 0.01
_PUBLISH_PERIOD_S = 0.5
_EVENT_FILE = 'events.jsonl'
_EVENT_MAX_BYTES = 5 * 1024 * 1024
_EMPTY3 = np.empty((0, 3), dtype=np.float64)


def _stamp_ns(stamp) -> int:
    """builtin_interfaces/Time をナノ秒の整数へ変換する。"""
    return int(stamp.sec) * 1_000_000_000 + int(stamp.nanosec)


def _quat_to_rotation_matrix(x: float, y: float, z: float, w: float) -> np.ndarray:
    """クォータニオン (x, y, z, w) を 3x3 回転行列へ変換する。"""
    norm = math.sqrt(x * x + y * y + z * z + w * w)
    if norm == 0.0:
        raise ValueError('TF のクォータニオンのノルムが 0 です')
    x, y, z, w = x / norm, y / norm, z / norm, w / norm
    return np.array([
        [1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y - z * w),       2.0 * (x * z + y * w)],
        [2.0 * (x * y + z * w),       1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z - x * w)],
        [2.0 * (x * z - y * w),       2.0 * (y * z + x * w),       1.0 - 2.0 * (x * x + y * y)],
    ], dtype=np.float64)


def _decode_depth(msg: Image, height: int, width: int):
    """Image (16UC1) を (height, width) uint16 へ変換する（step の詰め物対応）。"""
    row_bytes = width * 2
    if msg.step < row_bytes:
        return None
    raw = np.frombuffer(msg.data, dtype=np.uint8)
    need = height * msg.step
    if raw.size < need:
        return None
    dtype = '>u2' if msg.is_bigendian else '<u2'
    if msg.step == row_bytes:
        return np.frombuffer(msg.data, dtype=dtype, count=height * width).reshape(height, width)
    rows = raw[:need].reshape(height, msg.step)[:, :row_bytes]
    return np.frombuffer(rows.tobytes(), dtype=dtype).reshape(height, width)


def _decode_cloud(msg: PointCloud2) -> np.ndarray:
    """PointCloud2（x/y/z float32）を (N, 3) float64 へ戻す。"""
    n = int(msg.width) * int(msg.height)
    step = int(msg.point_step)
    if n <= 0 or step < 12:
        return _EMPTY3.copy()
    if isinstance(msg.data, (bytes, bytearray, memoryview)):
        raw = np.frombuffer(msg.data, dtype=np.uint8)
    else:
        raw = np.asarray(msg.data, dtype=np.uint8)
    need = n * step
    if raw.size < need:
        return _EMPTY3.copy()
    rows = raw[:need].reshape(n, step)
    offsets = {'x': 0, 'y': 4, 'z': 8}
    for field in msg.fields:
        offsets[str(field.name)] = int(field.offset)
    if any(offsets[k] + 4 > step for k in ('x', 'y', 'z')):
        return _EMPTY3.copy()
    dtype = '>f4' if msg.is_bigendian else '<f4'
    out = np.empty((n, 3), dtype=np.float64)
    for i, name in enumerate(('x', 'y', 'z')):
        off = offsets[name]
        col = np.ascontiguousarray(rows[:, off:off + 4]).view(dtype).reshape(-1)
        out[:, i] = col
    return out


def _num_or_none(value):
    """有限の実数なら float、それ以外は None。"""
    try:
        v = float(value)
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) else None


class DepthBrakeNode(Node):
    """カメラだけが見つけた障害物を判定し、警告と記録を残す ROS 2 ノード。"""

    def __init__(self):
        super().__init__('depth_brake')

        # 生成 yaml のキーはすべて、yaml と同じ型の既定値で宣言する
        self.declare_parameter('body_length_m', 0.55)
        self.declare_parameter('body_width_m', 0.55)
        self.declare_parameter('brake_accel_mps2', 1.0)
        self.declare_parameter('depth_map_clear_frames', 3)
        self.declare_parameter('depth_map_clear_margin_m', 0.1)
        self.declare_parameter('depth_map_confirm_frames', 3)
        self.declare_parameter('depth_map_person_radius_m', 0.0)
        self.declare_parameter('depth_map_rate_hz', 5.0)
        self.declare_parameter('depth_max_height_m', 2.0)
        self.declare_parameter('depth_map_max_height_m', 4.0)
        self.declare_parameter('depth_max_range_m', 3.0)
        self.declare_parameter('depth_min_height_m', 0.1)
        self.declare_parameter('depth_stale_ms', 500)
        self.declare_parameter('depth_tilt_fallback_deg', 4.5)
        self.declare_parameter('depth_voxel_m', 0.05)
        self.declare_parameter('hysteresis_band_m', 0.11499999999999999)
        self.declare_parameter('obstacle_cone_half_width_rad', 0.5)
        self.declare_parameter('obstacle_cone_half_width_reverse_rad', 0.6)
        self.declare_parameter('obstacle_floor_distance_m', 0.575)
        self.declare_parameter('obstacle_min_points', 3)
        self.declare_parameter('log_dir', '/root/th_data/depth_brake')

        gp = self.get_parameter
        body_length = float(gp('body_length_m').value)
        body_width = float(gp('body_width_m').value)
        accel = float(gp('brake_accel_mps2').value)
        clear_frames = int(gp('depth_map_clear_frames').value)
        clear_margin = float(gp('depth_map_clear_margin_m').value)
        confirm_frames = int(gp('depth_map_confirm_frames').value)
        person_radius = float(gp('depth_map_person_radius_m').value)
        rate_hz = float(gp('depth_map_rate_hz').value)
        robot_height = float(gp('depth_max_height_m').value)
        map_max_height = float(gp('depth_map_max_height_m').value)
        max_range = float(gp('depth_max_range_m').value)
        min_height = float(gp('depth_min_height_m').value)
        stale_ms = int(gp('depth_stale_ms').value)
        tilt_fallback = float(gp('depth_tilt_fallback_deg').value)
        voxel = float(gp('depth_voxel_m').value)
        band = float(gp('hysteresis_band_m').value)
        cone_fwd = float(gp('obstacle_cone_half_width_rad').value)
        cone_rev = float(gp('obstacle_cone_half_width_reverse_rad').value)
        floor = float(gp('obstacle_floor_distance_m').value)
        min_points = int(gp('obstacle_min_points').value)
        self._log_dir = str(gp('log_dir').value)

        if not math.isfinite(rate_hz) or rate_hz <= 0.0:
            rate_hz = 5.0
        if not math.isfinite(person_radius) or person_radius < 0.0:
            person_radius = 0.0
        self._person_radius_m = person_radius
        self._stale_s = max(0, stale_ms) / 1000.0
        self._warned_height = False
        reason = height_problem(robot_height, min_height, map_max_height)
        if reason:
            self.get_logger().warn(
                f'depth_max_height_m={robot_height} は使えません（{reason}）。'
                f'{map_max_height} を使います')
            robot_height = map_max_height
            self._warned_height = True
        self._min_height_m = min_height
        self._map_max_height_m = map_max_height
        self._robot_height = robot_height

        self._brake_params = BrakeParams(
            floor_m=floor,
            band_m=band,
            accel=accel,
            cone_fwd=cone_fwd,
            cone_rev=cone_rev,
            min_points=min_points,
            body_length=body_length,
            body_width=body_width,
        )
        self._judge = BrakeJudge(self._brake_params)
        self._events = EventLog(gap_s=0.5)

        self._vm = VoxelMap(
            voxel=voxel,
            confirm=confirm_frames,
            clear=clear_frames,
            clear_margin=clear_margin,
            max_range=max_range,
        )
        self._obs_params = DepthObstacleParams(
            min_height=min_height,
            max_height=map_max_height,
            max_range=max_range,
            voxel=voxel,
            tilt_fallback_deg=tilt_fallback,
        )

        sensor_qos = QoSProfile(
            reliability=qos_profile_sensor_data.reliability,
            durability=qos_profile_sensor_data.durability,
            history=QoSHistoryPolicy.KEEP_LAST,
            depth=1,
        )
        obstacles_qos = QoSProfile(
            reliability=QoSReliabilityPolicy.RELIABLE,
            durability=QoSDurabilityPolicy.VOLATILE,
            history=QoSHistoryPolicy.KEEP_LAST,
            depth=1,
        )
        pub_qos = QoSProfile(
            reliability=QoSReliabilityPolicy.RELIABLE,
            history=QoSHistoryPolicy.KEEP_LAST,
            depth=5,
        )
        latched_qos = QoSProfile(
            reliability=QoSReliabilityPolicy.RELIABLE,
            durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
            history=QoSHistoryPolicy.KEEP_LAST,
            depth=1,
        )
        person_qos = QoSProfile(
            reliability=QoSReliabilityPolicy.RELIABLE,
            durability=QoSDurabilityPolicy.VOLATILE,
            history=QoSHistoryPolicy.KEEP_LAST,
            depth=1,
        )

        self._pub_brake = self.create_publisher(
            String, '/depth_camera/brake', pub_qos)

        self._tf_buffer = Buffer()
        self._tf_listener = TransformListener(self._tf_buffer, self)

        # 深度画像から VoxelMap を更新するための状態
        self._cam_spec = None
        self._tf_frame = None
        self._tf_rt = None
        self._extractor = None
        self._latest_depth = None
        self._pending_depth = None
        self._pending_deadline = 0.0
        self._recent_persons = []

        # いま見えている点（odom 座標）と TF 待ち
        self._cloud_seen = False
        self._live_rx_mono = None     # 位置まで分かった最後の点群を受けた時刻
        self._pending_live = deque(maxlen=16)   # (受けた時刻, stamp, 点)。15 枚/秒で約 1 秒分
        self._live_odom_points = _EMPTY3.copy()

        # 速度・LiDAR 距離・モード
        self._cmd_v = 0.0
        self._cmd_rx_mono = None
        self._cmd_dir = 0             # いまの向き（1／-1／0）と、それに変わった時刻
        self._cmd_dir_since = 0.0
        self._lidar_m = float('inf')
        self._lidar_rx_mono = None
        self._mode = ''
        self._auto_brake = False

        # 出力の抑制と、最後の NONE 以外の判定
        self._last_pub_state = None
        self._last_pub_camera_ok = None
        self._last_pub_mono = None
        self._last_warn_judgement = None

        # 警告の記録（書けなくても 1 回だけ警告して続ける）
        self._warned_write = False
        self._warned_info = False
        self._warned_encoding = False
        self._warned_shape = False
        self._warned_error = False

        self._sub_info = self.create_subscription(
            CameraInfo, '/depth_camera/camera_info', self._cb_info, sensor_qos)
        self._sub_depth = self.create_subscription(
            Image, '/depth_camera/depth', self._cb_depth, sensor_qos)
        self._sub_obstacles = self.create_subscription(
            PointCloud2, '/depth_camera/obstacles', self._cb_obstacles, obstacles_qos)
        self._sub_cmd = self.create_subscription(
            Twist, '/cmd_vel', self._cb_cmd, 10)
        self._sub_lidar = self.create_subscription(
            LimiterStatus, '/safety/limiter_status', self._cb_lidar, qos_profile_sensor_data)
        self._sub_state = self.create_subscription(
            SystemState, '/system/state', self._cb_state, latched_qos)
        self._sub_persons = self.create_subscription(
            PersonTargets, '/person/targets', self._cb_persons, person_qos)
        self._sub_height = self.create_subscription(
            Float32, '/robot/height', self._cb_height, latched_qos)

        # 周期タイマー（sim の時計は粗いため STEADY_TIME を使う）
        self._steer_clock = Clock(clock_type=ClockType.STEADY_TIME)
        self._proc_timer = self.create_timer(
            1.0 / rate_hz, self._cb_process_tick, clock=self._steer_clock)
        self._retry_timer = self.create_timer(
            _TF_RETRY_PERIOD_S, self._cb_retry_tf, clock=self._steer_clock)
        self._judge_timer = self.create_timer(
            _JUDGE_PERIOD_S, self._cb_judge_tick, clock=self._steer_clock)

    # ── 入力 ─────────────────────────────────────────────
    def _cb_height(self, msg: Float32) -> None:
        try:
            h = float(msg.data)
            reason = height_problem(h, self._min_height_m, self._map_max_height_m)
            if reason:
                if not self._warned_height:
                    self._warned_height = True
                    self.get_logger().warn(
                        f'/robot/height の値 {h} は使えません（{reason}）')
                return
            self._robot_height = h
        except Exception as exc:
            if not self._warned_error:
                self._warned_error = True
                self.get_logger().warn(f'/robot/height の処理に失敗: {exc}')

    def _cb_info(self, msg: CameraInfo) -> None:
        try:
            height = int(msg.height)
            width = int(msg.width)
            fx = float(msg.k[0])
            fy = float(msg.k[4])
            cx = float(msg.k[2])
            cy = float(msg.k[5])
            if (
                height <= 0
                or width <= 0
                or fx <= 0.0
                or fy <= 0.0
                or not all(math.isfinite(v) for v in (fx, fy, cx, cy))
            ):
                if not self._warned_info:
                    self._warned_info = True
                    self.get_logger().warn(
                        f'/depth_camera/camera_info の値が不正です: '
                        f'{width}x{height}, fx={fx}, fy={fy}, cx={cx}, cy={cy}')
                return
            spec = (height, width, (fx, fy, cx, cy))
            if spec != self._cam_spec:
                self._cam_spec = spec
                self._extractor = None
        except Exception as exc:
            if not self._warned_info:
                self._warned_info = True
                self.get_logger().warn(f'/depth_camera/camera_info の処理に失敗: {exc}')

    def _cb_depth(self, msg: Image) -> None:
        self._latest_depth = msg

    def _cb_obstacles(self, msg: PointCloud2) -> None:
        try:
            self._cloud_seen = True
            self._pending_live.append((time.monotonic(), msg.header.stamp, _decode_cloud(msg)))
            self._resolve_pending_live()
        except Exception as exc:
            if not self._warned_error:
                self._warned_error = True
                self.get_logger().warn(f'/depth_camera/obstacles の処理に失敗: {exc}')

    def _cb_cmd(self, msg: Twist) -> None:
        try:
            v = float(msg.linear.x)
            now = time.monotonic()
            direction = 0 if not abs(v) >= _MOVING_EPS_MPS else (1 if v > 0.0 else -1)
            if direction != self._cmd_dir:
                self._cmd_dir = direction
                self._cmd_dir_since = now
            self._cmd_v = v
            self._cmd_rx_mono = now
        except Exception as exc:
            if not self._warned_error:
                self._warned_error = True
                self.get_logger().warn(f'/cmd_vel の処理に失敗: {exc}')

    def _cb_lidar(self, msg: LimiterStatus) -> None:
        try:
            self._lidar_m = float(msg.nearest_obstacle_m)
            self._lidar_rx_mono = time.monotonic()
        except Exception as exc:
            if not self._warned_error:
                self._warned_error = True
                self.get_logger().warn(f'/safety/limiter_status の処理に失敗: {exc}')

    def _cb_state(self, msg: SystemState) -> None:
        try:
            self._mode = str(msg.mode)
            self._auto_brake = bool(msg.auto_brake)
        except Exception as exc:
            if not self._warned_error:
                self._warned_error = True
                self.get_logger().warn(f'/system/state の処理に失敗: {exc}')

    def _lookup_person_tf(self, frame_id: str, stamp):
        """人物通知の座標系から odom への 2D 変換 (tx, ty, cos, sin) を返す。"""
        try:
            tr = self._tf_buffer.lookup_transform(
                _ODOM_FRAME, frame_id, Time.from_msg(stamp))
        except TransformException:
            try:
                tr = self._tf_buffer.lookup_transform(
                    _ODOM_FRAME, frame_id, Time())
            except TransformException:
                return None
        t_msg = tr.transform.translation
        q_msg = tr.transform.rotation
        full = _quat_to_rotation_matrix(q_msg.x, q_msg.y, q_msg.z, q_msg.w)
        yaw = math.atan2(full[1, 0], full[0, 0])
        return float(t_msg.x), float(t_msg.y), math.cos(yaw), math.sin(yaw)

    def _cb_persons(self, msg: PersonTargets) -> None:
        try:
            if not msg.candidates:
                return
            frame_id = msg.header.frame_id.strip() or _PERSON_DEFAULT_FRAME
            tf2d = self._lookup_person_tf(frame_id, msg.header.stamp)
            if tf2d is None:
                return
            tx, ty, c, s = tf2d
            now_mono = time.monotonic()
            cutoff = now_mono - _PERSON_MAX_AGE_S
            self._recent_persons = [p for p in self._recent_persons if p[0] >= cutoff]
            for cand in msg.candidates:
                px = float(cand.x)
                py = float(cand.y)
                if not (math.isfinite(px) and math.isfinite(py)):
                    continue
                ox = tx + c * px - s * py
                oy = ty + s * px + c * py
                if math.isfinite(ox) and math.isfinite(oy):
                    self._recent_persons.append((now_mono, ox, oy))
        except Exception as exc:
            if not self._warned_error:
                self._warned_error = True
                self.get_logger().warn(f'/person/targets の処理に失敗: {exc}')

    def _active_exclude_xy(self):
        """直近 1.0 秒以内の人物位置 (P, 2) を返し、古い物を捨てる。"""
        cutoff = time.monotonic() - _PERSON_MAX_AGE_S
        self._recent_persons = [p for p in self._recent_persons if p[0] >= cutoff]
        if not self._recent_persons:
            return None
        return np.array([(p[1], p[2]) for p in self._recent_persons], dtype=np.float64)

    # ── TF ──────────────────────────────────────────────
    def _ensure_static_tf(self, frame_id: str) -> bool:
        """固定取り付けの TF を最新時刻で一度だけ引き、取れたら使い回す。"""
        if self._tf_rt is not None and self._tf_frame == frame_id:
            return True
        if not frame_id:
            return False
        try:
            tr = self._tf_buffer.lookup_transform(
                _BASE_FRAME, frame_id, Time())
        except TransformException:
            return False
        t_msg = tr.transform.translation
        q_msg = tr.transform.rotation
        rot = _quat_to_rotation_matrix(q_msg.x, q_msg.y, q_msg.z, q_msg.w)
        trans = np.array([t_msg.x, t_msg.y, t_msg.z], dtype=np.float64)
        self._tf_frame = frame_id
        self._tf_rt = (rot, trans)
        self._extractor = None
        return True

    def _pose_from_transform(self, tr):
        """odom -> base_footprint の x・y・向きだけを使い、床を z=0 にする。"""
        t_msg = tr.transform.translation
        q_msg = tr.transform.rotation
        full = _quat_to_rotation_matrix(q_msg.x, q_msg.y, q_msg.z, q_msg.w)
        yaw = math.atan2(full[1, 0], full[0, 0])
        c, s = math.cos(yaw), math.sin(yaw)
        rot = np.array([[c, -s, 0.0], [s, c, 0.0], [0.0, 0.0, 1.0]], dtype=np.float64)
        trans = np.array([t_msg.x, t_msg.y, 0.0], dtype=np.float64)
        return rot, trans

    def _lookup_pose_at(self, stamp):
        """指定時刻の odom -> base_footprint を返す（取れなければ None）。"""
        try:
            tr = self._tf_buffer.lookup_transform(
                _ODOM_FRAME, _BASE_FRAME, Time.from_msg(stamp))
        except TransformException:
            return None
        try:
            return self._pose_from_transform(tr)
        except Exception:
            return None

    def _lookup_latest_pose(self):
        """最新時刻の odom -> base_footprint を返す（取れなければ None）。"""
        try:
            tr = self._tf_buffer.lookup_transform(
                _ODOM_FRAME, _BASE_FRAME, Time())
        except TransformException:
            return None
        try:
            return self._pose_from_transform(tr)
        except Exception:
            return None

    def _lookup_depth_pose(self, stamp):
        """画像の時刻の odom -> base_footprint を引く。

        戻り値: ('ok', (R, t)) / ('wait', None) / ('drop', None)
        """
        if stamp.sec == 0 and stamp.nanosec == 0:
            return 'drop', None
        try:
            tr = self._tf_buffer.lookup_transform(
                _ODOM_FRAME, _BASE_FRAME, Time.from_msg(stamp))
        except ExtrapolationException as exc:
            if 'past' in str(exc).lower():
                return 'drop', None
            return 'wait', None
        except TransformException:
            return 'wait', None
        try:
            return 'ok', self._pose_from_transform(tr)
        except Exception:
            return 'drop', None

    def _resolve_pending_live(self) -> None:
        """受けてある点群のうち、位置が分かる一番新しい物を odom 座標へ直す。

        実機では位置（無線で約 150 ms 遅れ）が点群より後に届く。最新の 1 つだけを待つと、
        位置が届く前に次の点群で置き換わり、いつまでも直せない。
        """
        waiting = self._pending_live
        for i in range(len(waiting) - 1, -1, -1):
            rx, stamp, pts = waiting[i]
            pose = self._lookup_pose_at(stamp)
            if pose is None:
                continue
            rot, trans = pose
            self._live_odom_points = pts @ rot.T + trans
            self._live_rx_mono = rx
            for _ in range(i + 1):
                waiting.popleft()
            return

    # ── VoxelMap の更新 ──────────────────────────────────
    def _try_process_frame(self, msg: Image) -> str:
        """深度画像 1 枚を処理する。戻り値は 'done' / 'wait' / 'drop'。"""
        if self._cam_spec is None:
            return 'drop'
        if not self._ensure_static_tf(msg.header.frame_id):
            return 'wait'

        status, pose = self._lookup_depth_pose(msg.header.stamp)
        if status != 'ok':
            return status

        if msg.encoding != '16UC1':
            if not self._warned_encoding:
                self._warned_encoding = True
                self.get_logger().warn(
                    f'/depth_camera/depth の encoding={msg.encoding} は 16UC1 以外なので破棄します')
            return 'drop'

        height, width, intrinsics = self._cam_spec
        if msg.height != height or msg.width != width:
            if not self._warned_shape:
                self._warned_shape = True
                self.get_logger().warn(
                    f'/depth_camera/depth の形 {msg.width}x{msg.height} が '
                    f'camera_info ({width}x{height}) と異なるため破棄します')
            return 'drop'

        depth_mm = _decode_depth(msg, height, width)
        if depth_mm is None:
            if not self._warned_shape:
                self._warned_shape = True
                self.get_logger().warn(
                    f'/depth_camera/depth のデータ長/step が不正です: '
                    f'size={len(msg.data)}, step={msg.step}, {width}x{height}')
            return 'drop'

        if self._extractor is None:
            rot_bo, trans_bo = self._tf_rt
            self._extractor = DepthObstacleExtractor(
                intrinsics, (height, width), rot_bo, trans_bo, self._obs_params)

        res = self._extractor.process(depth_mm)
        if not res.floor_ok:
            return 'done'

        rot_mb, trans_mb = pose
        points_odom = res.points.astype(np.float64) @ rot_mb.T + trans_mb
        rot_mo = rot_mb @ res.rotation
        trans_mo = rot_mb @ res.translation + trans_mb
        self._vm.update(
            points_odom,
            depth_mm,
            intrinsics,
            rot_mo,
            trans_mo,
            node_id=0,
            rgb_image=None,
            exclude_xy=self._active_exclude_xy(),
            exclude_radius=self._person_radius_m,
        )
        self._vm.keep_near((float(trans_mb[0]), float(trans_mb[1])), _KEEP_RADIUS_M)
        return 'done'

    def _cb_process_tick(self) -> None:
        try:
            if self._pending_depth is not None:
                return
            msg = self._latest_depth
            if msg is None:
                return
            self._latest_depth = None
            outcome = self._try_process_frame(msg)
            if outcome == 'wait':
                self._pending_depth = msg
                self._pending_deadline = time.monotonic() + _TF_WAIT_MAX_S
        except Exception as exc:
            if not self._warned_error:
                self._warned_error = True
                self.get_logger().warn(f'深度画像の処理で例外が発生しました: {exc}')

    def _cb_retry_tf(self) -> None:
        msg = self._pending_depth
        if msg is None:
            return
        try:
            outcome = self._try_process_frame(msg)
            if outcome != 'wait' or time.monotonic() >= self._pending_deadline:
                self._pending_depth = None
        except Exception as exc:
            self._pending_depth = None
            if not self._warned_error:
                self._warned_error = True
                self.get_logger().warn(f'TF 待ち再試行で例外が発生しました: {exc}')

    # ── 判定と出力 ────────────────────────────────────────
    def _current_cmd(self, now: float) -> float:
        if self._cmd_rx_mono is None or (now - self._cmd_rx_mono) > _CMD_STALE_S:
            return 0.0
        if (now - self._cmd_dir_since) < _START_GRACE_S:
            return 0.0
        return float(self._cmd_v)

    def _current_lidar(self, now: float) -> float:
        if self._lidar_rx_mono is None or (now - self._lidar_rx_mono) > _LIDAR_STALE_S:
            return float('inf')
        v = float(self._lidar_m)
        if not math.isfinite(v) or v < 0.0:
            return float('inf')
        return v

    @staticmethod
    def _to_base(points, rot, trans):
        arr = np.asarray(points, dtype=np.float64)
        if arr.size == 0:
            return _EMPTY3.copy()
        arr = arr.reshape(-1, 3)
        return (arr - trans) @ rot

    def _cb_judge_tick(self) -> None:
        try:
            now = time.monotonic()
            self._resolve_pending_live()
            if not self._cloud_seen:
                return

            camera_ok = (
                self._live_rx_mono is not None
                and (now - self._live_rx_mono) <= self._stale_s
            )
            cmd_v = self._current_cmd(now)
            lidar = self._current_lidar(now)
            obs = self._vm.obstacles()
            rem_pts = obs.points[
                within_height(obs.points, self._robot_height, self._vm.voxel)]
            live_pts = self._live_odom_points[
                within_height(self._live_odom_points, self._robot_height, self._vm.voxel)]
            remembered_count = int(len(rem_pts))
            pose = self._lookup_latest_pose()

            if not camera_ok or pose is None:
                v_eff = 0.0
                live_base = _EMPTY3.copy()
                rem_base = _EMPTY3.copy()
            else:
                rot, trans = pose
                live_base = self._to_base(live_pts, rot, trans)
                rem_base = self._to_base(rem_pts, rot, trans)
                v_eff = cmd_v

            judgement = self._judge.update(v_eff, live_base, rem_base, lidar)
            prev_count = self._events.count
            info = {'mode': self._mode, 'auto_brake': bool(self._auto_brake)}
            finished = self._events.update(now, time.time(), judgement, v_eff, info)
            if self._events.count > prev_count:
                self.get_logger().info(
                    f'カメラ障害物の警告開始: state={judgement.state} '
                    f'direction={judgement.direction} '
                    f'distance={_num_or_none(judgement.distance_m)} '
                    f'source={judgement.source}')
            if judgement.state != 'NONE':
                self._last_warn_judgement = judgement
            self._append_events(finished)
            self._maybe_publish(now, camera_ok, remembered_count)
        except Exception as exc:
            if not self._warned_error:
                self._warned_error = True
                self.get_logger().warn(f'判定の周期で例外が発生しました: {exc}')

    def _maybe_publish(self, now: float, camera_ok: bool, remembered: int) -> None:
        state = self._events.state
        elapsed = None if self._last_pub_mono is None else (now - self._last_pub_mono)
        if (
            state == self._last_pub_state
            and camera_ok == self._last_pub_camera_ok
            and elapsed is not None
            and elapsed < _PUBLISH_PERIOD_S
        ):
            return

        if state != 'NONE' and self._last_warn_judgement is not None:
            last = self._last_warn_judgement
            direction = last.direction
            distance = _num_or_none(last.distance_m)
            clearance = _num_or_none(last.clearance_m)
            source = last.source
        else:
            direction = ''
            distance = None
            clearance = None
            source = ''

        payload = {
            'state': state,
            'direction': direction,
            'distance_m': distance,
            'clearance_m': clearance,
            'source': source,
            'camera_ok': bool(camera_ok),
            'count': int(self._events.count),
            'watched_s': _json_safe(self._events.watched_s),
            'watched_m': _json_safe(self._events.watched_m),
            'remembered': int(remembered),
        }
        msg = String()
        msg.data = json.dumps(_json_safe(payload), ensure_ascii=False)
        self._pub_brake.publish(msg)
        self._last_pub_state = state
        self._last_pub_camera_ok = camera_ok
        self._last_pub_mono = now

    def _append_events(self, events) -> None:
        if not events:
            return
        try:
            os.makedirs(self._log_dir, exist_ok=True)
            path = os.path.join(self._log_dir, _EVENT_FILE)
            if os.path.exists(path) and os.path.getsize(path) > _EVENT_MAX_BYTES:
                os.replace(path, path + '.1')
            with open(path, 'a', encoding='utf-8') as f:
                for event in events:
                    f.write(json.dumps(event, ensure_ascii=False) + '\n')
        except Exception as exc:
            if not self._warned_write:
                self._warned_write = True
                self.get_logger().warning(
                    f'警告の記録をファイルへ書けない（記録のみ・継続）: {exc}')

    def shutdown_flush(self) -> None:
        """終わるときに続いている警告を閉じて書く。"""
        try:
            events = self._events.flush(time.monotonic())
            self._append_events(events)
        except Exception:
            pass


def main(args=None):
    rclpy.init(args=args)
    node = DepthBrakeNode()
    try:
        rclpy.spin(node)
    except (KeyboardInterrupt, ExternalShutdownException):
        pass  # Ctrl-C で例外の跡を出さずに終わる
    except RuntimeError:
        # 受信の最中に Ctrl-C が来ると rclpy がこれを出す。動いている間の物は隠さない
        if rclpy.ok():
            raise
    finally:
        try:
            node.shutdown_flush()
        except Exception:
            pass
        node.destroy_node()
        rclpy.try_shutdown()


if __name__ == '__main__':
    main()
