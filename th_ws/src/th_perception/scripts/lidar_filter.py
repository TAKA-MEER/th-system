#!/usr/bin/env python3
# ============================================================
# lidar_filter — LiDAR 死角フィルターノード
#
# 機体外形（アルミパイプ等）による死角のうち、LiDAR の中心から近い点だけを
# inf でマスクし /scan_filtered を発行する（Spec-safety.md §2.3.1・#30）。
# 死角の向きでも遠い点は本物の検出なので残す。距離の上限は registry の
# blind_max_range_m（0 以下なら角度内を全部除く）。
# blind_angle_ranges は registry.yaml の 1 本が出所（params_generation が
# th_ws/data/generated/lidar_filter.yaml へ書く）。既定値は空（＝マスクなし）
# にしてある。死角がある構成なら registry.yaml 側で必ず値を持たせること
# （このノード側の既定値だけを変えても params_generation の生成物が
# 上書きするため意味がない）。
#
# 角度→添字の変換は scan_geometry.py（th_perception 正本。
# DetailedDesign-wp2.md WP-CALIB-01 §4.1）に委譲する。obstacle_limiter
# （th_safety、C++移植版 scan_geometry.hpp）と同じ規約で解釈することが
# 目的（B-3。片方だけ更新して片方を忘れると死角の解釈がずれる）。
# ============================================================
import time

import rclpy
from rclpy.node import Node
from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
                       QoSReliabilityPolicy, qos_profile_sensor_data)
from rcl_interfaces.msg import ParameterDescriptor, SetParametersResult
from sensor_msgs.msg import LaserScan
import copy

from th_system_msgs.msg import SystemState

from th_perception.slam_scan_core import (apply_blind_mask,
                                          apply_no_return_free,
                                          auto_measure_active, slam_range_max)


class LidarFilter(Node):
    def __init__(self):
        super().__init__('lidar_filter')

        # ── パラメータ ──────────────────────────────────────
        # blind_angle_ranges: [start_deg, end_deg, start_deg, end_deg, ...]
        # （フラットリスト。2 個ずつ組にして [a0, a1] の閉区間として扱う）。
        # 角度は laser_link 基準・反時計回り正（scan_geometry.py 規約①。
        # sensor_msgs/LaserScan の angle_min + i*angle_increment の向きに一致）。
        # 既定値は空配列（＝マスクしない）。マスクしすぎて障害物が見えなく
        # なるより、マスクせず広く見える方が安全側（安全側は「マスクしない」）。
        #
        # **2026-09-09**: registry.yaml の blind_angle_ranges が非空（上部構造の
        # 死角 4 セクタ）になった。generated/lidar_filter.yaml は非空の
        # DOUBLE_ARRAY を override で渡してくるが、rclpy(Humble) は
        #   declare_parameter('...', [], descriptor) の既定値 [] を BYTE_ARRAY と
        #   推論し、descriptor.type=DOUBLE_ARRAY を無視して override(DOUBLE_ARRAY)
        #   を `InvalidParameterTypeException: expecting type 'BYTE_ARRAY'` で弾く。
        # C++ 側(obstacle_limiter) は std::vector<double>{} で型が確定するので
        # 踏まないが、Python 側はこれで起動失敗した（実機で発覚）。
        # 対処: dynamic_typing=True で override による型変更を許す。これで
        #   ・非空 override（現構成）→ そのまま入る
        #   ・空（registry が空配列→ sanitize がキーごと落とす）→ 既定 [] のまま
        #   ・WebUI からの空→非空のライブ set_parameters → 通る
        # の 3 ケースすべてが動く。空配列 override 自体を generated へ書かないのは
        # 従来どおり（rcl_yaml_param_parser が空配列を扱えないため。
        # params_generation.sanitize_node_params() が落とす）。
        self.declare_parameter(
            'blind_angle_ranges', [],
            ParameterDescriptor(dynamic_typing=True))
        # 死角の向きで除く距離の上限（LiDAR の中心から。Spec-safety.md §2.3.1・#30）。
        # 0 以下なら距離で限らず角度内を全部除く（従来どおり）。
        self.declare_parameter('blind_max_range_m', 0.7)
        self._blind_max_range_m = float(
            self.get_parameter('blind_max_range_m').value)
        self.declare_parameter('input_topic',  '/scan')
        self.declare_parameter('output_topic', '/scan_filtered')
        # 地図作り専用スキャン /scan_slam（8-g P11。DetailedDesign-measure.md
        # §6.9「跳ね返りの無い向き」）。値は registry 由来（生成 yaml が渡す。
        # 無い環境では既定＝registry の値と同じ）。
        self.declare_parameter('slam_output_topic', '/scan_slam')
        self.declare_parameter('no_return_free_enabled', True)
        self.declare_parameter('no_return_free_range_m', 12.5)
        self._free_enabled = bool(self.get_parameter('no_return_free_enabled').value)
        self._free_range_m = float(self.get_parameter('no_return_free_range_m').value)

        self._blind_ranges = self._build_blind_ranges(
            self.get_parameter('blind_angle_ranges').value)
        if not self._blind_ranges:
            self.get_logger().warn(
                'blind_angle_ranges が空。死角マスクなしで起動する'
                '（死角が無いことを確認済みの構成なら正常。死角があるのに'
                'registry.yaml の値が抜けている場合は要確認）')
        self.add_on_set_parameters_callback(self._on_set_params)

        in_topic  = self.get_parameter('input_topic').value
        out_topic = self.get_parameter('output_topic').value
        slam_topic = self.get_parameter('slam_output_topic').value

        self._in_topic = in_topic
        self._pub = self.create_publisher(LaserScan, out_topic, 10)
        # /scan_slam は /scan_filtered と同じ QoS（depth 10 の既定）。
        self._pub_slam = self.create_publisher(LaserScan, slam_topic, 10)
        # /system/state は state_manager の既定 QoS（TRANSIENT_LOCAL）で購読する
        # （measure_clearance と同じ。購読開始前の値も受け取る）。
        self._state_mode = None
        self._state_rx_monotonic = None
        state_qos = QoSProfile(
            depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
            durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
            history=QoSHistoryPolicy.KEEP_LAST)
        self.create_subscription(SystemState, '/system/state', self._on_state, state_qos)
        # /scan は sensor QoS (BEST_EFFORT) で購読する。既定の RELIABLE だと
        # lidar_source:=network（ラズパイ→ロボPC の WiFi）で信頼配送のハンドシェイクが
        # 成立せず、ros2 topic info では match していても実サンプルが届かず
        # /scan_filtered が無音になる（2026-09-01 実機で確認。safety_monitor /
        # obstacle_limiter / connectivity_checker は元から BEST_EFFORT）。
        self._sub = self.create_subscription(
            LaserScan, in_topic, self._cb, qos_profile_sensor_data)

        # 起動直後の discovery レース対策の軽い保険。フル bringup 起動直後に
        # SEDP を取りこぼして subscription が match しても /scan が来ないことが
        # まれにある。最初の 1 回だけ、10s 無受信なら subscription を作り直す。
        # （本命の対処は launch 側：network 時はマルチキャストが不安定な AP なら
        #  fastdds_profile.xml でラズパイをユニキャストピアに与える。）
        self._started_wall = time.monotonic()
        self._got_scan = False
        self._resubbed = False
        self._resub_timer = self.create_timer(5.0, self._check_rx)

        self.get_logger().info(
            f'lidar_filter 起動  {in_topic} → {out_topic}  '
            f'死角: {len(self._blind_ranges)} 範囲')

    def _check_rx(self):
        if self._got_scan or self._resubbed:
            self._resub_timer.cancel()
            return
        if time.monotonic() - self._started_wall < 10.0:
            return
        self._resubbed = True
        self._resub_timer.cancel()
        self.get_logger().warn(
            f'{self._in_topic} が 10s 来ない → subscription を作り直す（discovery 保険）')
        self.destroy_subscription(self._sub)
        self._sub = self.create_subscription(
            LaserScan, self._in_topic, self._cb, qos_profile_sensor_data)

    @staticmethod
    def _build_blind_ranges(raw):
        # フラットリスト [a0,a1, a2,a3, ...]（度）→ [(a0,a1), (a2,a3), ...]。
        # 度→ラジアン変換は scan_geometry.sector_indices() の中で 1 度だけ
        # 行う（scan_geometry.py 規約②。ここでは単位変換しない）。
        return [
            (raw[i], raw[i + 1])
            for i in range(0, len(raw) - 1, 2)
        ]

    def _on_set_params(self, params):
        # blind_angle_ranges は起動時に一度だけ 度の (start,end) タプル列
        # へ変換してキャッシュしている。WebUI 設定パネルからのライブ反映を
        # 機能させるため、変更されたら再構築する。
        for p in params:
            if p.name == 'blind_angle_ranges':
                self._blind_ranges = self._build_blind_ranges(p.value)
            elif p.name == 'blind_max_range_m':
                self._blind_max_range_m = float(p.value)
            elif p.name == 'no_return_free_enabled':
                self._free_enabled = bool(p.value)
            elif p.name == 'no_return_free_range_m':
                self._free_range_m = float(p.value)
        return SetParametersResult(successful=True)

    def _on_state(self, msg: SystemState):
        self._state_mode = msg.mode
        self._state_rx_monotonic = time.monotonic()

    def _cb(self, msg: LaserScan):
        self._got_scan = True
        filtered = copy.copy(msg)
        # 死角の向きでも除くのは近い点だけ（判定は slam_scan_core）。
        filtered.ranges, skipped = apply_blind_mask(
            msg.ranges, angle_min=msg.angle_min,
            angle_increment=msg.angle_increment,
            blind_ranges=self._blind_ranges,
            max_range_m=self._blind_max_range_m)
        for (a0_deg, a1_deg) in skipped:
            # 規約⑤: 範囲外は「そのセクタは存在しない」。clamp せず
            # マスクしない（安全側＝マスクしない、をここでも踏襲する）。
            self.get_logger().warn(
                f'blind_angle_ranges の区間 ({a0_deg}, {a1_deg}) が現在の '
                '/scan の angle_min/angle_max の範囲外。マスクしない',
                throttle_duration_sec=5.0)

        self._pub.publish(filtered)

        # /scan_slam: /scan_filtered と同じ中身に、跳ね返りの無い光線だけを
        # 置き換える（AUTO_MEASURE の間だけ。判定は slam_scan_core）。
        # 置き換えの判定は生の /scan の値で行う（死角は /scan_filtered で
        # 既に inf になっており、死角の添字は置き換えない）。
        active = self._free_enabled and auto_measure_active(
            self._state_mode, time.monotonic(), self._state_rx_monotonic)
        slam_msg = copy.copy(msg)
        slam_msg.ranges = apply_no_return_free(
            list(filtered.ranges),
            angle_min=msg.angle_min, angle_increment=msg.angle_increment,
            range_min=msg.range_min, range_max=msg.range_max,
            blind_ranges=self._blind_ranges,
            active=active, free_range_m=self._free_range_m)
        # slam_toolbox は最初のスキャンの range_max で最大距離を覚える
        # （laser_utils の makeLaser）。AUTO_MEASURE の前にスキャンを 1 枚でも
        # 受けると 12.0 のまま固まり、12.5 の光線が全部落とされる。モードに
        # 関わらずいつも上げっぱなしにし、効いていない間は range_max 超えの
        # 有限値を inf に戻す（apply_no_return_free の active=False）。
        slam_msg.range_max = slam_range_max(msg.range_max, self._free_range_m)
        self._pub_slam.publish(slam_msg)


def main(args=None):
    rclpy.init(args=args)
    node = LidarFilter()
    rclpy.spin(node)
    node.destroy_node()
    rclpy.shutdown()


if __name__ == '__main__':
    main()
