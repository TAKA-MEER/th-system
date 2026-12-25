#!/usr/bin/env python3
"""depth_obstacles — 深度画像から障害物の点群を取り出して配信するノード。

購読:
- /depth_camera/depth       (sensor_msgs/Image, 16UC1)
- /depth_camera/camera_info (sensor_msgs/CameraInfo)
- /robot/height             (std_msgs/Float32, transient_local)

配信:
- /depth_camera/obstacles   (sensor_msgs/PointCloud2, base_footprint, x/y/z float32)
- /depth_camera/status      (std_msgs/String, JSON)

仕様: docs/plan/detailed/DetailedDesign-depthcamera.md §4.2
"""
from array import array
import json
import math
import time

import numpy as np
import rclpy
from rclpy.executors import ExternalShutdownException
from rclpy.node import Node
from rclpy.qos import (
    QoSDurabilityPolicy,
    QoSHistoryPolicy,
    QoSProfile,
    QoSReliabilityPolicy,
    qos_profile_sensor_data,
)
from sensor_msgs.msg import CameraInfo, Image, PointCloud2, PointField
from std_msgs.msg import Float32, String
from tf2_ros import Buffer, TransformException, TransformListener

from th_perception.depth_map_core import height_problem
from th_perception.depth_obstacle_core import (
    DepthObstacleExtractor,
    DepthObstacleParams,
)

_TARGET_FRAME = 'base_footprint'
_POINT_FIELDS = [
    PointField(name='x', offset=0, datatype=PointField.FLOAT32, count=1),
    PointField(name='y', offset=4, datatype=PointField.FLOAT32, count=1),
    PointField(name='z', offset=8, datatype=PointField.FLOAT32, count=1),
]
_POINT_STEP = 12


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


def _make_cloud(points: np.ndarray, stamp) -> PointCloud2:
    """(N, 3) float32 点群を PointCloud2（x/y/z のみ・array('B')）へ詰める。"""
    cloud = PointCloud2()
    cloud.header.stamp = stamp
    cloud.header.frame_id = _TARGET_FRAME
    cloud.height = 1
    n = int(len(points))
    cloud.width = n
    cloud.fields = list(_POINT_FIELDS)
    cloud.is_bigendian = False
    cloud.point_step = _POINT_STEP
    cloud.row_step = _POINT_STEP * n
    cloud.is_dense = True
    # bytes は rclpy が 1 バイトずつ検査して遅いため array('B') を入れる
    if n == 0:
        cloud.data = array('B')
    else:
        cloud.data = array('B', np.ascontiguousarray(points, dtype='<f4').tobytes())
    return cloud


class DepthObstacles(Node):
    """深度画像から障害物点群を抽出する ROS 2 ノード。"""

    def __init__(self):
        super().__init__('depth_obstacles')

        self.declare_parameter('depth_min_height_m', 0.10)
        self.declare_parameter('depth_max_height_m', 2.0)
        self.declare_parameter('depth_map_max_height_m', 4.0)
        self.declare_parameter('depth_max_range_m', 3.0)
        self.declare_parameter('depth_voxel_m', 0.05)
        self.declare_parameter('depth_tilt_fallback_deg', 4.5)

        gp = self.get_parameter
        min_height = float(gp('depth_min_height_m').value)
        robot_height = float(gp('depth_max_height_m').value)
        map_max_height = float(gp('depth_map_max_height_m').value)
        max_range = float(gp('depth_max_range_m').value)
        voxel = float(gp('depth_voxel_m').value)
        tilt_fallback = float(gp('depth_tilt_fallback_deg').value)
        self._min_height = min_height
        self._map_max_height = map_max_height
        self._max_range = max_range
        self._voxel = voxel
        self._tilt_fallback = tilt_fallback
        self._warned_height = False
        reason = height_problem(robot_height, min_height, map_max_height)
        if reason:
            self.get_logger().warn(
                f'depth_max_height_m={robot_height} は使えません（{reason}）。'
                f'{map_max_height} を使います')
            robot_height = map_max_height
            self._warned_height = True
        self._robot_height = robot_height
        self._obstacle_params = DepthObstacleParams(
            min_height=min_height,
            max_height=robot_height,
            max_range=max_range,
            voxel=voxel,
            tilt_fallback_deg=tilt_fallback,
        )

        # 購読は sensor_data を元に depth=1（処理が間に合わなければ古い枚を捨てる）
        sub_qos = QoSProfile(
            reliability=qos_profile_sensor_data.reliability,
            durability=qos_profile_sensor_data.durability,
            history=QoSHistoryPolicy.KEEP_LAST,
            depth=1,
        )
        # 配信は RELIABLE・depth 5
        pub_qos = QoSProfile(
            reliability=QoSReliabilityPolicy.RELIABLE,
            history=QoSHistoryPolicy.KEEP_LAST,
            depth=5,
        )
        height_qos = QoSProfile(
            reliability=QoSReliabilityPolicy.RELIABLE,
            durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
            history=QoSHistoryPolicy.KEEP_LAST,
            depth=1,
        )

        self._pub_obstacles = self.create_publisher(
            PointCloud2, '/depth_camera/obstacles', pub_qos)
        self._pub_status = self.create_publisher(
            String, '/depth_camera/status', pub_qos)

        self._tf_buffer = Buffer()
        self._tf_listener = TransformListener(self._tf_buffer, self)

        # 内部状態（camera_info / TF が揃うまでは何も出さず警告も繰り返さない）
        self._cam_spec = None       # (height, width, (fx, fy, cx, cy))
        self._tf_frame = None       # 取得済み TF の元 frame_id
        self._tf_rt = None          # (R, t)
        self._extractor = None      # DepthObstacleExtractor

        # 異常入力の警告は 1 回だけ出す
        self._warned_info = False
        self._warned_encoding = False
        self._warned_shape = False
        self._warned_error = False

        self._sub_info = self.create_subscription(
            CameraInfo, '/depth_camera/camera_info', self._cb_info, sub_qos)
        self._sub_depth = self.create_subscription(
            Image, '/depth_camera/depth', self._cb_depth, sub_qos)
        self._sub_height = self.create_subscription(
            Float32, '/robot/height', self._cb_height, height_qos)

    def _cb_height(self, msg: Float32) -> None:
        try:
            h = float(msg.data)
            reason = height_problem(h, self._min_height, self._map_max_height)
            if reason:
                if not self._warned_height:
                    self._warned_height = True
                    self.get_logger().warn(
                        f'/robot/height の値 {h} は使えません（{reason}）')
                return
            if h == self._robot_height:
                return
            self._robot_height = h
            self._obstacle_params = DepthObstacleParams(
                min_height=self._min_height,
                max_height=h,
                max_range=self._max_range,
                voxel=self._voxel,
                tilt_fallback_deg=self._tilt_fallback,
            )
            self._extractor = None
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

    def _ensure_tf(self, frame_id: str) -> bool:
        """固定取り付けの TF を最新時刻で一度だけ引き、取れたら使い回す。"""
        if self._tf_rt is not None and self._tf_frame == frame_id:
            return True
        if not frame_id:
            return False
        try:
            tr = self._tf_buffer.lookup_transform(
                _TARGET_FRAME, frame_id, rclpy.time.Time())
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

    def _decode_depth(self, msg: Image, height: int, width: int):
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

    def _cb_depth(self, msg: Image) -> None:
        if self._cam_spec is None:
            return
        if not self._ensure_tf(msg.header.frame_id):
            return

        if msg.encoding != '16UC1':
            if not self._warned_encoding:
                self._warned_encoding = True
                self.get_logger().warn(
                    f'/depth_camera/depth の encoding={msg.encoding} は 16UC1 以外なので破棄します')
            return

        height, width, intrinsics = self._cam_spec
        if msg.height != height or msg.width != width:
            if not self._warned_shape:
                self._warned_shape = True
                self.get_logger().warn(
                    f'/depth_camera/depth の形 {msg.width}x{msg.height} が '
                    f'camera_info ({width}x{height}) と異なるため破棄します')
            return

        try:
            depth_mm = self._decode_depth(msg, height, width)
            if depth_mm is None:
                if not self._warned_shape:
                    self._warned_shape = True
                    self.get_logger().warn(
                        f'/depth_camera/depth のデータ長/step が不正です: '
                        f'size={len(msg.data)}, step={msg.step}, {width}x{height}')
                return

            if self._extractor is None:
                rot, trans = self._tf_rt
                self._extractor = DepthObstacleExtractor(
                    intrinsics, (height, width), rot, trans, self._obstacle_params)

            t0 = time.perf_counter()
            res = self._extractor.process(depth_mm)
            process_ms = (time.perf_counter() - t0) * 1000.0

            cloud = _make_cloud(res.points, msg.header.stamp)
            self._pub_obstacles.publish(cloud)

            status = String()
            status.data = json.dumps({
                'floor_ok': bool(res.floor_ok),
                'pitch_deg': float(res.pitch_deg),
                'roll_deg': float(res.roll_deg),
                'points': int(len(res.points)),
                'process_ms': float(process_ms),
            })
            self._pub_status.publish(status)
        except Exception as exc:
            if not self._warned_error:
                self._warned_error = True
                self.get_logger().warn(f'深度画像の障害物抽出で例外が発生しました: {exc}')


def main(args=None):
    rclpy.init(args=args)
    node = DepthObstacles()
    try:
        rclpy.spin(node)
    except (KeyboardInterrupt, ExternalShutdownException):
        pass  # Ctrl-C で例外の跡を出さずに終わる
    finally:
        node.destroy_node()
        rclpy.try_shutdown()


if __name__ == '__main__':
    main()
