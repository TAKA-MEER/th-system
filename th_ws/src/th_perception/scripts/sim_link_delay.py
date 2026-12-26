#!/usr/bin/env python3
"""
sim_link_delay.py
=================
Gazebo シミュレータ側のトピックに無線遅延を重畳して流すノード。

- /sim/scan        -> /scan          (LaserScan, link_enabled のとき)
- /cmd_vel         -> /sim/cmd_vel   (Twist,   link_enabled のとき。/cmd_vel には決して publish しない)
- /sim/depth/image -> /depth_camera/depth  (32FC1 -> 16UC1 mm, depth_enabled のとき)
- /sim/depth/color -> /depth_camera/color
- /sim/depth/camera_info -> /depth_camera/camera_info

遅れは time.monotonic()（壁時計）で数え、2 ms 周期で出し時刻を確認する。
header（stamp/frame_id）は書き換えない。
"""

import os
import random
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))  # sim_link_delay_core.py と同じディレクトリ

import rclpy
from rclpy.clock import Clock, ClockType
from rclpy.executors import ExternalShutdownException
from rclpy.node import Node
from rclpy.qos import (
    QoSHistoryPolicy,
    QoSProfile,
    QoSReliabilityPolicy,
    qos_profile_sensor_data,
)
from rcl_interfaces.msg import SetParametersResult
from geometry_msgs.msg import Twist
from sensor_msgs.msg import CameraInfo, Image, LaserScan

from array import array

from sim_link_delay_core import DelayLine, depth_m_to_mm


class SimLinkDelay(Node):
    """sim の無線遅延ノード。"""

    # このノードが宣言・管理するパラメータ。これ以外は変更を拒否しない。
    _OWN_PARAMS = (
        'link_enabled', 'depth_enabled',
        'scan_delay_ms', 'cmd_delay_ms', 'depth_delay_ms',
        'scan_jitter_ms', 'cmd_jitter_ms', 'depth_jitter_ms',
        'depth_drop_rate', 'depth_hole_ratio',
    )

    def __init__(self):
        super().__init__('sim_link_delay')

        # ── パラメータ宣言（既定値は detailed design §2 に準ずる）────
        declared = (
            ('link_enabled', False),
            ('depth_enabled', False),
            ('scan_delay_ms', 85.0),
            ('cmd_delay_ms', 150.0),
            ('depth_delay_ms', 34.0),
            ('scan_jitter_ms', 0.0),
            ('cmd_jitter_ms', 0.0),
            ('depth_jitter_ms', 0.0),
            ('depth_drop_rate', 0.0),
            ('depth_hole_ratio', 0.0),
        )
        for name, value in declared:
            self.declare_parameter(name, value)

        gp = self.get_parameter
        self.link_enabled   = bool(gp('link_enabled').value)
        self.depth_enabled  = bool(gp('depth_enabled').value)
        self.scan_delay     = float(gp('scan_delay_ms').value)     / 1000.0
        self.cmd_delay      = float(gp('cmd_delay_ms').value)      / 1000.0
        self.depth_delay    = float(gp('depth_delay_ms').value)    / 1000.0
        self.scan_jitter    = float(gp('scan_jitter_ms').value)    / 1000.0
        self.cmd_jitter     = float(gp('cmd_jitter_ms').value)     / 1000.0
        self.depth_jitter   = float(gp('depth_jitter_ms').value)   / 1000.0
        self.depth_drop_rate = float(gp('depth_drop_rate').value)
        self.depth_hole_ratio = float(gp('depth_hole_ratio').value)

        self._rng = random.Random()

        # ── 遅延ライン（順番保持・落とし・ジッタ）─────────────────
        self._scan_line = DelayLine(self.scan_delay, self.scan_jitter, rng=self._rng)
        self._cmd_line = DelayLine(self.cmd_delay, self.cmd_jitter, rng=self._rng)
        self._depth_line = DelayLine(
            self.depth_delay, self.depth_jitter,
            drop_rate=self.depth_drop_rate, rng=self._rng)

        # ── QoS ────────────────────────────────────────────────
        # センサ系の購読は qos_profile_sensor_data（BEST_EFFORT）。
        # 配信は RELIABLE・depth 5（どちらの受け手にも届く）。Twist は 10。
        pub_qos = QoSProfile(
            reliability=QoSReliabilityPolicy.RELIABLE,
            history=QoSHistoryPolicy.KEEP_LAST,
            depth=5)
        twist_qos = QoSProfile(depth=10)
        self._pubs = {}  # トピック名 -> Publisher

        # ── 購読・配信（有効な側だけ作る）──────────────────────
        if self.link_enabled:
            self.create_subscription(
                LaserScan, '/sim/scan', self._cb_scan, qos_profile_sensor_data)
            self.create_subscription(
                Twist, '/cmd_vel', self._cb_cmd, 10)
            # /cmd_vel には決して publish しない（購読だけ）。
            self._pubs['/scan'] = self.create_publisher(
                LaserScan, '/scan', pub_qos)
            self._pubs['/sim/cmd_vel'] = self.create_publisher(
                Twist, '/sim/cmd_vel', twist_qos)

        if self.depth_enabled:
            self.create_subscription(
                Image, '/sim/depth/image', self._cb_depth_image, qos_profile_sensor_data)
            self.create_subscription(
                Image, '/sim/depth/color', self._cb_depth_color, qos_profile_sensor_data)
            self.create_subscription(
                CameraInfo, '/sim/depth/camera_info',
                self._cb_depth_info, qos_profile_sensor_data)
            self._pubs['/depth_camera/depth'] = self.create_publisher(
                Image, '/depth_camera/depth', pub_qos)
            self._pubs['/depth_camera/color'] = self.create_publisher(
                Image, '/depth_camera/color', pub_qos)
            self._pubs['/depth_camera/camera_info'] = self.create_publisher(
                CameraInfo, '/depth_camera/camera_info', pub_qos)

        self._depth_encoding_warned = False  # 32FC1 以外の警告を 1 回だけ出すため

        # 2 ms 周期で出し時刻を確認する。use_sim_time=true で起動されるので
        # sim の時計（/clock）ではなく単調な壁時計を使う。
        self._tick_timer = self.create_timer(
            0.002, self._tick, clock=Clock(clock_type=ClockType.STEADY_TIME))

        # 走行中に変更を認めるのは depth_drop_rate と depth_hole_ratio のみ。
        self.add_on_set_parameters_callback(self._on_set_parameters)

        routes = []
        if self.link_enabled:
            routes.append(
                f'/sim/scan -> /scan ({self.scan_delay * 1000:.0f} ms)')
            routes.append(
                f'/cmd_vel -> /sim/cmd_vel ({self.cmd_delay * 1000:.0f} ms)')
        if self.depth_enabled:
            routes.append(
                f'/sim/depth/* -> /depth_camera/* '
                f'({self.depth_delay * 1000:.0f} ms, '
                f'drop={self.depth_drop_rate}, hole={self.depth_hole_ratio})')
        self.get_logger().info(
            'sim_link_delay 起動: ' + (' / '.join(routes) if routes else '経路なし'))

    # ── コールバック（到着時刻は先頭で time.monotonic() を取る）──

    def _cb_scan(self, msg):
        self._scan_line.push(msg, time.monotonic())

    def _cb_cmd(self, msg):
        self._cmd_line.push(msg, time.monotonic())

    def _cb_depth_image(self, msg):
        t0 = time.monotonic()  # 変換時間を遅れに上乗せしないため先頭で取る
        if msg.encoding != '32FC1':
            if not self._depth_encoding_warned:
                self._depth_encoding_warned = True
                self.get_logger().warn(
                    f'/sim/depth/image の encoding={msg.encoding} は 32FC1 以外なので破棄します')
            return
        try:
            mm = depth_m_to_mm(
                msg.data, msg.width, msg.height, msg.step,
                self.depth_hole_ratio, self._rng)
        except ValueError as e:
            self.get_logger().warn(f'/sim/depth/image の変換に失敗: {e}')
            return
        out = Image()
        out.header.stamp = msg.header.stamp
        out.header.frame_id = msg.header.frame_id
        out.width = msg.width
        out.height = msg.height
        out.encoding = '16UC1'
        out.is_bigendian = 0
        out.step = msg.width * 2
        # bytes は rclpy が 1 バイトずつ検査して 0.5 秒かかるため array('B') を入れる
        out.data = array('B', mm.tobytes())
        self._depth_line.push(('/depth_camera/depth', out), t0)

    def _cb_depth_color(self, msg):
        self._depth_line.push(('/depth_camera/color', msg), time.monotonic())

    def _cb_depth_info(self, msg):
        t0 = time.monotonic()
        # Gazebo は画像の中心を (幅+1)/2 と書くが、画素は 0 から数えるので (幅-1)/2 が正しい。
        # 1 画素のずれは見上げの角度の 0.5° に当たり、5 m 先の床が 4 cm 浮き沈みする。
        if msg.width and msg.height:
            cx, cy = (msg.width - 1) / 2.0, (msg.height - 1) / 2.0
            msg.k[2] = msg.p[2] = cx
            msg.k[5] = msg.p[6] = cy
        self._depth_line.push(('/depth_camera/camera_info', msg), t0)

    # ── 2 ms 周期タイマー：出し時刻になったものを全部出す───

    def _tick(self):
        now = time.monotonic()
        for msg in self._scan_line.pop_ready(now):
            self._pubs['/scan'].publish(msg)
        for msg in self._cmd_line.pop_ready(now):
            self._pubs['/sim/cmd_vel'].publish(msg)
        for topic, msg in self._depth_line.pop_ready(now):
            self._pubs[topic].publish(msg)

    # ── パラメータの走行中変更 ──────────────────────────────

    def _on_set_parameters(self, params):
        # 全部を調べ終えてから反映する（途中で断ったとき、一部だけ効くのを防ぐ）
        new = {}
        for p in params:
            if p.name in ('depth_drop_rate', 'depth_hole_ratio'):
                v = p.value
                if not isinstance(v, float) or not 0.0 <= v <= 1.0:  # NaN もここで断る
                    return SetParametersResult(
                        successful=False,
                        reason=f'{p.name}={v} は 0.0〜1.0 の範囲で指定してください')
                new[p.name] = v
            elif p.name in self._OWN_PARAMS:
                return SetParametersResult(
                    successful=False,
                    reason=f'{p.name} は起動後の変更に対応していません')
            # use_sim_time など、このノードが宣言していないパラメータは通す
        if 'depth_drop_rate' in new:
            self._depth_line.drop_rate = new['depth_drop_rate']
        self.depth_hole_ratio = new.get('depth_hole_ratio', self.depth_hole_ratio)
        return SetParametersResult(successful=True)


def main(args=None):
    rclpy.init(args=args)
    node = SimLinkDelay()
    try:
        rclpy.spin(node)
    except (KeyboardInterrupt, ExternalShutdownException):
        pass  # Ctrl-C で例外の跡を出さずに終わる
    finally:
        node.destroy_node()
        rclpy.try_shutdown()


if __name__ == '__main__':
    main()
