#!/usr/bin/env python3
"""depth_map — 障害物の 3D 地図を管理して配信するノード。

購読:
- /depth_camera/depth              (sensor_msgs/Image, 16UC1)
- /depth_camera/color              (sensor_msgs/Image, rgb8)
- /depth_camera/camera_info        (sensor_msgs/CameraInfo)
- /map_session/status              (th_system_msgs/MapSessionStatus, transient_local)
- /map_session/venue_map           (th_system_msgs/VenueMapInfo, transient_local)
- /slam_toolbox/graph_visualization (visualization_msgs/MarkerArray)
- /person/targets                  (th_system_msgs/PersonTargets, reliable depth 1)

配信:
- /depth_map/obstacles (sensor_msgs/PointCloud2, map, x/y/z/rgb float32, transient_local)
- /depth_map/status    (std_msgs/String, JSON, transient_local)
- /robot/height        (std_msgs/Float32, transient_local)
- /depth_map/voxels    (th_system_msgs/MapVoxels, zlib 圧縮した全部のマスの番号と色, transient_local)

仕様: Spec-onsite.md §4.0.4・DetailedDesign-depthcamera.md §5
"""
from array import array
import datetime
import hashlib
import json
import math
import os
import time

import numpy as np
import rclpy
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
from rcl_interfaces.msg import SetParametersResult
from sensor_msgs.msg import CameraInfo, Image, PointCloud2, PointField
from std_msgs.msg import Float32, String
from tf2_ros import Buffer, ExtrapolationException, TransformException, TransformListener
from th_system_msgs.msg import MapPicture, MapSessionStatus, MapVoxels, PersonTargets, VenueMapInfo
from visualization_msgs.msg import Marker, MarkerArray

from th_perception.depth_color_core import draw_picture, encode_png_rgba, floor_samples
from th_perception.depth_map_core import (
    DepthMapSession, GraphTracker, VoxelMap, height_problem, within_height)
from th_perception.depth_obstacle_core import DepthObstacleExtractor, DepthObstacleParams
from th_perception.depth_voxels_core import SendRule, count_voxels, pack_voxels

_MAP_FRAME = 'map'
_BASE_FRAME = 'base_footprint'
_PERSON_DEFAULT_FRAME = 'base_link'
_PERSON_MAX_AGE_S = 1.0
_PERSON_TF_STALE_NS = 500_000_000
_DEPTH_MAP_FILE = 'map.depth.npz'
_GRAPH_THRESHOLD_M = 0.05
_COLOR_MAX_DIFF_NS = 100_000_000
_TF_RETRY_PERIOD_S = 0.02
_TF_WAIT_MAX_S = 0.30
_STATUS_PERIOD_S = 1.0
_PICTURE_MAX_PX = 1000
_PICTURE_CHANGE_PERIOD_S = 3.0
_PICTURE_RESEND_PERIOD_S = 10.0

_POINT_FIELDS = [
    PointField(name='x', offset=0, datatype=PointField.FLOAT32, count=1),
    PointField(name='y', offset=4, datatype=PointField.FLOAT32, count=1),
    PointField(name='z', offset=8, datatype=PointField.FLOAT32, count=1),
    PointField(name='rgb', offset=12, datatype=PointField.FLOAT32, count=1),
]
_POINT_STEP = 16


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


def _pack_cloud_bytes(points: np.ndarray, rgb: np.ndarray) -> bytes:
    """(N, 3) float32 と (N, 3) uint8(RGB) を PCL 形式の 16 byte/点へ詰める。"""
    n = int(len(points))
    if n == 0:
        return b''
    buf = np.zeros((n, _POINT_STEP), dtype=np.uint8)
    buf[:, :12] = np.ascontiguousarray(points, dtype='<f4').view(np.uint8).reshape(n, 12)
    # PCL FLOAT32 rgb はリトルエンディアン 0x00RRGGBB → B, G, R, 0x00 の順
    buf[:, 12] = rgb[:, 2]
    buf[:, 13] = rgb[:, 1]
    buf[:, 14] = rgb[:, 0]
    buf[:, 15] = 0
    return buf.tobytes()


def _make_cloud(raw: bytes, n_points: int, stamp) -> PointCloud2:
    """詰め済みのバイト列から PointCloud2 を組み立てる。"""
    cloud = PointCloud2()
    cloud.header.stamp = stamp
    cloud.header.frame_id = _MAP_FRAME
    cloud.height = 1
    cloud.width = int(n_points)
    cloud.fields = list(_POINT_FIELDS)
    cloud.is_bigendian = False
    cloud.point_step = _POINT_STEP
    cloud.row_step = _POINT_STEP * int(n_points)
    cloud.is_dense = True
    cloud.data = array('B') if n_points == 0 else array('B', raw)
    return cloud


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


def _decode_color(msg: Image, height: int, width: int):
    """Image (rgb8) を (height, width, 3) uint8 へ変換する（step の詰め物対応）。"""
    if msg.encoding != 'rgb8' or msg.height != height or msg.width != width:
        return None
    row_bytes = width * 3
    if msg.step < row_bytes:
        return None
    raw = np.frombuffer(msg.data, dtype=np.uint8)
    need = height * msg.step
    if raw.size < need:
        return None
    if msg.step == row_bytes:
        return raw[:need].reshape(height, width, 3)
    return raw[:need].reshape(height, msg.step)[:, :row_bytes].reshape(height, width, 3).copy()


class DepthMapNode(Node):
    """障害物の 3D 地図を蓄積・補正・保存・配信する ROS 2 ノード。"""

    def __init__(self):
        super().__init__('depth_map')

        self.declare_parameter('venue_map_dir', '/root/th_data/venue')
        self.declare_parameter('depth_min_height_m', 0.10)
        self.declare_parameter('depth_max_height_m', 2.0)
        self.declare_parameter('depth_map_max_height_m', 4.0)
        self.declare_parameter('depth_max_range_m', 3.0)
        self.declare_parameter('depth_voxel_m', 0.05)
        self.declare_parameter('depth_tilt_fallback_deg', 4.5)
        self.declare_parameter('depth_map_rate_hz', 5.0)
        self.declare_parameter('depth_map_clear_margin_m', 0.10)
        self.declare_parameter('depth_map_confirm_frames', 3)
        self.declare_parameter('depth_map_clear_frames', 3)
        self.declare_parameter('depth_map_person_radius_m', 0.0)
        self.declare_parameter('depth_planning_enabled', False)

        gp = self.get_parameter
        venue_dir = str(gp('venue_map_dir').value)
        voxel_m = float(gp('depth_voxel_m').value)
        max_range_m = float(gp('depth_max_range_m').value)
        rate_hz = float(gp('depth_map_rate_hz').value)
        if not math.isfinite(rate_hz) or rate_hz <= 0.0:
            rate_hz = 5.0
        clear_margin_m = float(gp('depth_map_clear_margin_m').value)
        confirm_frames = int(gp('depth_map_confirm_frames').value)
        clear_frames = int(gp('depth_map_clear_frames').value)
        person_radius_m = float(gp('depth_map_person_radius_m').value)
        if not math.isfinite(person_radius_m) or person_radius_m < 0.0:
            person_radius_m = 0.0
        self._person_radius_m = person_radius_m
        self._max_range_m = max_range_m
        self._planning_enabled = bool(gp('depth_planning_enabled').value)

        # 積むのは記録の上限まで。使うのは機体の高さまで（運用中に変わる。F-74）
        self._min_height_m = float(gp('depth_min_height_m').value)
        self._map_max_height_m = float(gp('depth_map_max_height_m').value)
        self._robot_height = float(gp('depth_max_height_m').value)
        reason = height_problem(self._robot_height, self._min_height_m, self._map_max_height_m)
        if reason:
            self.get_logger().warn(
                f'depth_max_height_m={self._robot_height} は使えません（{reason}）。'
                f'{self._map_max_height_m} を使います')
            self._robot_height = self._map_max_height_m

        self._obs_params = DepthObstacleParams(
            min_height=self._min_height_m,
            max_height=self._map_max_height_m,
            max_range=max_range_m,
            voxel=voxel_m,
            tilt_fallback_deg=float(gp('depth_tilt_fallback_deg').value),
        )

        map_path = os.path.join(venue_dir, _DEPTH_MAP_FILE)
        self._dm_session = DepthMapSession(
            map_path,
            lambda: VoxelMap(
                voxel=voxel_m,
                confirm=confirm_frames,
                clear=clear_frames,
                clear_margin=clear_margin_m,
                max_range=max_range_m,
            ),
        )
        self._graph_tracker = GraphTracker(threshold=_GRAPH_THRESHOLD_M)
        self._status_key = None
        self._status_stamp_ns = None
        self._current_node_id = 0

        # QoS 設定
        sensor_qos = QoSProfile(
            reliability=qos_profile_sensor_data.reliability,
            durability=qos_profile_sensor_data.durability,
            history=QoSHistoryPolicy.KEEP_LAST,
            depth=1,
        )
        latched_qos = QoSProfile(
            reliability=QoSReliabilityPolicy.RELIABLE,
            durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
            history=QoSHistoryPolicy.KEEP_LAST,
            depth=1,
        )

        self._pub_obstacles = self.create_publisher(
            PointCloud2, '/depth_map/obstacles', latched_qos)
        self._pub_status = self.create_publisher(
            String, '/depth_map/status', latched_qos)
        self._pub_picture = self.create_publisher(
            MapPicture, '/depth_map/picture', latched_qos)
        self._pub_voxels = self.create_publisher(
            MapVoxels, '/depth_map/voxels', latched_qos)
        self._pub_height = self.create_publisher(
            Float32, '/robot/height', latched_qos)
        self._last_published_height = None

        self._tf_buffer = Buffer()
        self._tf_listener = TransformListener(self._tf_buffer, self)

        # カメラ情報・最新入力・TF 待ち状態
        self._cam_spec = None       # (height, width, (fx, fy, cx, cy))
        self._tf_frame = None       # 固定取り付け TF の元 frame_id
        self._tf_rt = None          # (R, t) base_footprint <- optical
        self._extractor = None
        self._latest_depth = None
        self._latest_color = None
        self._pending_depth = None
        self._pending_deadline = 0.0
        self._recent_persons = []  # [(monotonic_time, x_map, y_map), ...]

        # 配信済み点群のハッシュ（内容が変わったときだけ出す）
        self._last_cloud_sig = None

        # 警告の抑制フラグ
        self._warned_info = False
        self._warned_encoding = False
        self._warned_shape = False
        self._warned_error = False
        self._warned_floor_color = False
        self._warned_picture = False
        self._warned_voxels = False

        # 絵の送信状態
        self._pic_key = None
        self._pic_last_send = None
        self._pic_last_empty = None
        self._pic_last_sig = None

        # 3D 表示用の点群の送信状態
        self._voxel_rule = SendRule(_PICTURE_CHANGE_PERIOD_S, _PICTURE_RESEND_PERIOD_S)
        self._voxel_key = None
        self._voxel_last_sig = None

        # 購読
        self._sub_info = self.create_subscription(
            CameraInfo, '/depth_camera/camera_info', self._cb_info, sensor_qos)
        self._sub_depth = self.create_subscription(
            Image, '/depth_camera/depth', self._cb_depth, sensor_qos)
        self._sub_color = self.create_subscription(
            Image, '/depth_camera/color', self._cb_color, sensor_qos)
        self._sub_status = self.create_subscription(
            MapSessionStatus, '/map_session/status', self._cb_status, latched_qos)
        self._sub_venue = self.create_subscription(
            VenueMapInfo, '/map_session/venue_map', self._cb_venue, latched_qos)
        self._sub_graph = self.create_subscription(
            MarkerArray, '/slam_toolbox/graph_visualization', self._cb_graph, 10)
        person_qos = QoSProfile(
            reliability=QoSReliabilityPolicy.RELIABLE,
            durability=QoSDurabilityPolicy.VOLATILE,
            history=QoSHistoryPolicy.KEEP_LAST,
            depth=1,
        )
        self._sub_persons = self.create_subscription(
            PersonTargets, '/person/targets', self._cb_persons, person_qos)

        # 周期タイマー（sim の時計は粗いため STEADY_TIME を使う）
        self._steady_clock = Clock(clock_type=ClockType.STEADY_TIME)
        self._proc_timer = self.create_timer(
            1.0 / rate_hz, self._cb_process_tick, clock=self._steady_clock)
        self._retry_timer = self.create_timer(
            _TF_RETRY_PERIOD_S, self._cb_retry_tf, clock=self._steady_clock)
        self._pub_timer = self.create_timer(
            _STATUS_PERIOD_S, self._cb_publish_tick, clock=self._steady_clock)
        self.add_on_set_parameters_callback(self._cb_set_parameters)
        self._publish_robot_height()

    def _publish_robot_height(self) -> None:
        if self._last_published_height == self._robot_height:
            return
        self._last_published_height = self._robot_height
        msg = Float32()
        msg.data = float(self._robot_height)
        self._pub_height.publish(msg)

    def _cb_set_parameters(self, params):
        new_height = None
        for p in params:
            if p.name != 'depth_max_height_m':
                continue
            reason = height_problem(p.value, self._min_height_m, self._map_max_height_m)
            if reason:
                return SetParametersResult(successful=False, reason=reason)
            new_height = float(p.value)
        if new_height is not None:
            self._robot_height = new_height
            self._publish_robot_height()
        return SetParametersResult(successful=True)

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
        # 最新の 1 枚だけを保持する
        self._latest_depth = msg

    def _cb_color(self, msg: Image) -> None:
        self._latest_color = msg

    def _cb_status(self, msg: MapSessionStatus) -> None:
        try:
            if msg.slot != 'VENUE':
                return
            key = (str(msg.instance_id), str(msg.mode))
            if key != self._status_key:
                self._status_key = key
                self._status_stamp_ns = _stamp_ns(msg.header.stamp)
                self._graph_tracker = GraphTracker(threshold=_GRAPH_THRESHOLD_M)
                self._current_node_id = 0
                self._latest_depth = None
                self._pending_depth = None
                self._recent_persons.clear()
            today = datetime.date.today()
            self._dm_session.on_status(msg.instance_id, msg.mode, today)
        except Exception as exc:
            self.get_logger().warn(f'/map_session/status の処理に失敗: {exc}')

    def _cb_venue(self, msg: VenueMapInfo) -> None:
        try:
            saved_at = _stamp_ns(msg.saved_at)
            self._dm_session.on_venue_map(saved_at, msg.instance_id)
        except Exception as exc:
            self.get_logger().warn(f'/map_session/venue_map の処理に失敗: {exc}')

    def _cb_graph(self, msg: MarkerArray) -> None:
        try:
            if self._dm_session.mode != 'MAPPING' or self._dm_session.map is None:
                return
            nodes = {}
            for marker in msg.markers:
                if marker.ns != 'slam_toolbox':
                    continue
                if marker.action not in (Marker.ADD, Marker.MODIFY):
                    continue
                if (
                    self._status_stamp_ns is not None
                    and _stamp_ns(marker.header.stamp) < self._status_stamp_ns
                ):
                    continue
                px = float(marker.pose.position.x)
                py = float(marker.pose.position.y)
                if not (math.isfinite(px) and math.isfinite(py)):
                    continue
                nodes[int(marker.id)] = (px, py)
            if not nodes:
                return
            self._current_node_id = max(nodes.keys())
            corrections = self._graph_tracker.update(nodes)
            if corrections is not None:
                self._dm_session.map.apply_correction(corrections)
            self._dm_session.map.set_nodes(nodes)
        except Exception as exc:
            self.get_logger().warn(f'/slam_toolbox/graph_visualization の処理に失敗: {exc}')

    def _lookup_person_tf(self, frame_id: str, stamp):
        """人物通知の座標系から map への 2D 変換 (tx, ty, cos, sin) を返す。"""
        stamp_ns = _stamp_ns(stamp)
        now_ns = self.get_clock().now().nanoseconds
        use_latest = (stamp_ns == 0) or (now_ns - stamp_ns >= _PERSON_TF_STALE_NS)
        if not use_latest:
            try:
                tr = self._tf_buffer.lookup_transform(
                    _MAP_FRAME, frame_id, rclpy.time.Time.from_msg(stamp))
            except TransformException:
                use_latest = True
        if use_latest:
            try:
                tr = self._tf_buffer.lookup_transform(
                    _MAP_FRAME, frame_id, rclpy.time.Time())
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
                mx = tx + c * px - s * py
                my = ty + s * px + c * py
                if math.isfinite(mx) and math.isfinite(my):
                    self._recent_persons.append((now_mono, mx, my))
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

    def _ensure_static_tf(self, frame_id: str) -> bool:
        """固定取り付けの TF を最新時刻で一度だけ引き、取れたら使い回す。"""
        if self._tf_rt is not None and self._tf_frame == frame_id:
            return True
        if not frame_id:
            return False
        try:
            tr = self._tf_buffer.lookup_transform(
                _BASE_FRAME, frame_id, rclpy.time.Time())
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

    def _lookup_map_pose(self, stamp):
        """画像の時刻の map -> base_footprint を引く。

        戻り値:
          ('ok', (R, t)) / ('wait', None) / ('drop', None)
        """
        if stamp.sec == 0 and stamp.nanosec == 0:
            return 'drop', None
        try:
            tr = self._tf_buffer.lookup_transform(
                _MAP_FRAME, _BASE_FRAME, rclpy.time.Time.from_msg(stamp))
        except ExtrapolationException as exc:
            # 過去への外挿は待っても届かないので捨てる
            if 'past' in str(exc).lower():
                return 'drop', None
            return 'wait', None
        except TransformException:
            return 'wait', None
        t_msg = tr.transform.translation
        q_msg = tr.transform.rotation
        # x・y・向きだけを使い、床を z=0 とする。EKF が結ぶのは odom -> base_link で、
        # map の z=0 は車軸の高さ。TF の z をそのまま使うと地図が 10 cm 下がる。
        full = _quat_to_rotation_matrix(q_msg.x, q_msg.y, q_msg.z, q_msg.w)
        yaw = math.atan2(full[1, 0], full[0, 0])
        c, s = math.cos(yaw), math.sin(yaw)
        rot = np.array([[c, -s, 0.0], [s, c, 0.0], [0.0, 0.0, 1.0]], dtype=np.float64)
        trans = np.array([t_msg.x, t_msg.y, 0.0], dtype=np.float64)
        return 'ok', (rot, trans)

    def _try_process_frame(self, msg: Image) -> str:
        """深度画像 1 枚を処理する。戻り値は 'done' / 'wait' / 'drop'。"""
        if self._dm_session.map is None or self._cam_spec is None:
            return 'drop'
        if not self._ensure_static_tf(msg.header.frame_id):
            return 'wait'

        status, pose = self._lookup_map_pose(msg.header.stamp)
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

        rgb_img = None
        color_msg = self._latest_color
        if color_msg is not None:
            diff_ns = abs(_stamp_ns(msg.header.stamp) - _stamp_ns(color_msg.header.stamp))
            if diff_ns <= _COLOR_MAX_DIFF_NS:
                rgb_img = _decode_color(color_msg, height, width)

        rot_mb, trans_mb = pose
        points_map = res.points.astype(np.float64) @ rot_mb.T + trans_mb
        rot_mo = rot_mb @ res.rotation
        trans_mo = rot_mb @ res.translation + trans_mb
        self._dm_session.map.update(
            points_map,
            depth_mm,
            intrinsics,
            rot_mo,
            trans_mo,
            node_id=self._current_node_id,
            rgb_image=rgb_img,
            exclude_xy=self._active_exclude_xy(),
            exclude_radius=self._person_radius_m,
        )
        try:
            if rgb_img is not None:
                floor_xy, floor_rgb = floor_samples(
                    depth_mm, rgb_img, intrinsics, rot_mo, trans_mo, self._max_range_m,
                    max_height=self._obs_params.min_height)
                if len(floor_xy):
                    self._dm_session.map.floor.paint(
                        floor_xy, floor_rgb, node_id=self._current_node_id)
        except Exception as exc:
            if not self._warned_floor_color:
                self._warned_floor_color = True
                self.get_logger().warn(f'床の色の処理に失敗: {exc}')
        return 'done'

    def _cb_process_tick(self) -> None:
        try:
            if self._dm_session.map is None:
                self._latest_depth = None
                self._pending_depth = None
                self._recent_persons.clear()
                return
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
            if self._dm_session.map is None:
                self._pending_depth = None
                return
            outcome = self._try_process_frame(msg)
            if outcome != 'wait' or time.monotonic() >= self._pending_deadline:
                self._pending_depth = None
        except Exception as exc:
            self._pending_depth = None
            if not self._warned_error:
                self._warned_error = True
                self.get_logger().warn(f'TF 待ち再試行で例外が発生しました: {exc}')

    def _cb_publish_tick(self) -> None:
        now_msg = self.get_clock().now().to_msg()
        picture_points = picture_rgb = None
        voxel_vm = voxel_points = voxel_rgb = None
        try:
            vm = self._dm_session.map
            if vm is None:
                points_count = 0
                stored_count = 0
                cleared_count = 0
                recorded_count = 0
                if self._last_cloud_sig != 'closed':
                    self._last_cloud_sig = 'closed'
                    self._pub_obstacles.publish(_make_cloud(b'', 0, now_msg))
            else:
                obs = vm.obstacles()
                voxel_vm, voxel_points, voxel_rgb = vm, obs.points, obs.rgb
                recorded_count = int(len(obs.points))
                keep = within_height(obs.points, self._robot_height, vm.voxel)
                points = obs.points[keep]
                rgb = obs.rgb[keep]
                stored = obs.stored[keep]
                points_count = int(len(points))
                stored_count = int(np.count_nonzero(stored))
                cleared_count = int(vm.cleared)
                raw = _pack_cloud_bytes(points, rgb)
                sig = ('open', points_count, hashlib.blake2b(raw, digest_size=16).digest())
                if sig != self._last_cloud_sig:
                    self._last_cloud_sig = sig
                    self._pub_obstacles.publish(_make_cloud(raw, points_count, now_msg))
                picture_points, picture_rgb = points, rgb

            colored_count = len(vm.floor) if vm is not None else 0
            status = String()
            status.data = json.dumps({
                'instance_id': self._dm_session.instance_id,
                'mode': self._dm_session.mode,
                'points': points_count,
                'stored': stored_count,
                'recorded': recorded_count,
                'robot_height': float(self._robot_height),
                'cleared': cleared_count,
                'colored': colored_count,
                'file': self._dm_session.file_state,
                'planning': self._planning_enabled,
            })
            self._pub_status.publish(status)
        except Exception as exc:
            if not self._warned_error:
                self._warned_error = True
                self.get_logger().warn(f'3D 地図の配信で例外が発生しました: {exc}')
        try:
            vm = self._dm_session.map
            if vm is None or picture_points is not None:
                self._publish_picture(vm, picture_points, picture_rgb, now_msg)
        except Exception as exc:
            if not self._warned_picture:
                self._warned_picture = True
                self.get_logger().warn(f'地図の絵の配信に失敗: {exc}')
        try:
            # 点を取り出せなかった周期に、開いている地図を空と伝えない
            if voxel_vm is not None or self._dm_session.map is None:
                self._publish_voxels(voxel_vm, voxel_points, voxel_rgb)
        except Exception as exc:
            if not self._warned_voxels:
                self._warned_voxels = True
                self.get_logger().warn(f'3D 点群の配信に失敗: {exc}')

    @staticmethod
    def _voxel_signature(points, points_rgb):
        """3D 点群の内容の要約。"""
        h = hashlib.blake2b(digest_size=16)
        pts = np.ascontiguousarray(points, dtype=np.float32).reshape(-1, 3)
        cols = np.ascontiguousarray(points_rgb, dtype=np.uint8).reshape(-1, 3)
        h.update(np.int64(len(pts)).tobytes())
        h.update(pts.tobytes())
        h.update(cols.tobytes())
        return h.digest()

    def _publish_voxels(self, vm, points, points_rgb) -> None:
        now = time.monotonic()
        key = (self._dm_session.instance_id, self._dm_session.mode)
        if vm is None:
            if self._voxel_key != key or self._voxel_last_sig is not None:
                msg = MapVoxels()
                msg.count = 0
                msg.resolution = 0.0
                msg.data = array('B')
                self._pub_voxels.publish(msg)
                self._voxel_rule.sent(now, key, None)
                self._voxel_key = key
                self._voxel_last_sig = None
            return
        first_after_change = self._voxel_key != key
        receivers = self._pub_voxels.get_subscription_count()
        if not first_after_change and receivers <= 0:
            return
        sig = self._voxel_signature(points, points_rgb)
        if not self._voxel_rule.due(now, key, sig, receivers):
            return
        raw = pack_voxels(points, points_rgb, vm.voxel)
        msg = MapVoxels()
        msg.count = int(count_voxels(points, vm.voxel))
        msg.resolution = float(vm.voxel)
        msg.data = array('B', raw)
        self._pub_voxels.publish(msg)
        self._voxel_rule.sent(now, key, sig)
        self._voxel_key = key
        self._voxel_last_sig = sig

    @staticmethod
    def _picture_signature(floor_xy, floor_rgb, points, points_rgb):
        """絵を作る前に比べる内容の要約。"""
        h = hashlib.blake2b(digest_size=16)
        fxy = np.ascontiguousarray(floor_xy, dtype=np.float32)
        frgb = np.ascontiguousarray(floor_rgb, dtype=np.uint8)
        h.update(np.int64(len(fxy)).tobytes())
        h.update(fxy.tobytes())
        h.update(frgb.tobytes())
        pts = np.ascontiguousarray(points, dtype=np.float32).reshape(-1, 3)
        rgb = np.ascontiguousarray(points_rgb, dtype=np.uint8).reshape(-1, 3)
        if len(pts):
            vis = ~(np.all(rgb == 128, axis=1) | np.all(rgb == 0, axis=1))
            pts = np.ascontiguousarray(pts[vis], dtype=np.float32)
            rgb = np.ascontiguousarray(rgb[vis], dtype=np.uint8)
        h.update(np.int64(len(pts)).tobytes())
        h.update(pts.tobytes())
        h.update(rgb.tobytes())
        return h.digest()

    def _publish_picture(self, vm, points, points_rgb, now_msg) -> None:
        now = time.monotonic()
        key = (self._dm_session.instance_id, self._dm_session.mode)
        first_after_change = self._pic_key != key
        if first_after_change:
            self._pic_key = key

        if vm is None:
            has_drawable = False
            floor_xy = floor_rgb = None
            points = points_rgb = None
        else:
            floor_xy, floor_rgb = vm.floor.cells()
            if points is None:
                points = np.empty((0, 3), dtype=np.float32)
                points_rgb = np.empty((0, 3), dtype=np.uint8)
            has_obs = False
            if len(points):
                vis = ~(np.all(points_rgb == 128, axis=1)
                        | np.all(points_rgb == 0, axis=1))
                has_obs = bool(np.any(vis))
            has_drawable = len(floor_xy) > 0 or has_obs

        if not has_drawable:
            if first_after_change or self._pic_last_empty is not True:
                msg = MapPicture()
                msg.png = array('B')
                msg.width = 0
                msg.height = 0
                msg.resolution = 0.0
                msg.origin_x = 0.0
                msg.origin_y = 0.0
                self._pub_picture.publish(msg)
                self._pic_last_send = now
                self._pic_last_empty = True
                self._pic_last_sig = None
            return

        if not first_after_change and self._pub_picture.get_subscription_count() <= 0:
            return
        sig = self._picture_signature(floor_xy, floor_rgb, points, points_rgb)
        if not first_after_change:
            elapsed = (
                now - self._pic_last_send
                if self._pic_last_send is not None else float('inf')
            )
            changed = sig != self._pic_last_sig
            if not (
                (changed and elapsed >= _PICTURE_CHANGE_PERIOD_S)
                or elapsed >= _PICTURE_RESEND_PERIOD_S
            ):
                return

        pic = draw_picture(
            (floor_xy, floor_rgb), points, points_rgb, vm.voxel, max_px=_PICTURE_MAX_PX)
        if pic is None:
            return
        rgba, resolution, origin_x, origin_y = pic
        png = encode_png_rgba(rgba)
        msg = MapPicture()
        msg.png = array('B', png)
        msg.width = int(rgba.shape[1])
        msg.height = int(rgba.shape[0])
        msg.resolution = float(resolution)
        msg.origin_x = float(origin_x)
        msg.origin_y = float(origin_y)
        self._pub_picture.publish(msg)
        self._pic_last_send = now
        self._pic_last_empty = False
        self._pic_last_sig = sig


def main(args=None):
    rclpy.init(args=args)
    node = DepthMapNode()
    try:
        rclpy.spin(node)
    except (KeyboardInterrupt, ExternalShutdownException):
        pass  # Ctrl-C で例外の跡を出さずに終わる
    finally:
        node.destroy_node()
        rclpy.try_shutdown()


if __name__ == '__main__':
    main()
