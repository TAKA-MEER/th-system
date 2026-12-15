#!/usr/bin/env python3
# ============================================================
# follow_runner — 追従走行（FOLLOW）の走行ノード（WP-TRANSIT-03）
# ============================================================
# /person/targets の選択中候補を軌跡追従し、/cmd_vel_behavior（priority 20）
# へ出す。担当は FOLLOW のみ（モード名はここにだけ書く）。
#   SELECT : 何も出さない
#   CONFIRM: 角速度だけ（v=0。対象を向く）
#   RUN    : 軌跡追従（純コア follow_core。DetailedDesign-transit §1.4）
#   PAUSE  : 出さない。ただし軌跡へ対象の点を足し続け、途絶したら evt を出す
# 離れたら（モード・状態が外れたら）0 までランプしてから沈黙する
# （replay_runner と同じ作法）。/cmd_vel へは出さない。
#
# ロストの扱い（DetailedDesign-transit §1.5 / Spec §1.2 / brief §6）:
#   - is_lost=True は直ちに停止する。evt.target_lost は bridge が出すので
#     重ねて出さない。ただし ESTOP/CARRY の間に bridge の evt が捨てられる
#     ため、CONFIRM/RUN/PAUSE に入った時点で既に is_lost かデータ途絶なら
#     ここで 1 回出す。
#   - is_lost でないのに有効な対象が follow_target_stale_ms 来なければ停止し、
#     CONFIRM/RUN/PAUSE で evt.target_lost を 1 回だけ出す。入った直後に
#     /person/targets を 1 件も受けていないだけなら、その時間待ってから判定。
#   - 同じ header.stamp の再送は新しいデータと数えない（鮮度を更新しない）。
import math
from collections import deque

import rclpy
import rclpy.time
from rclpy.executors import MultiThreadedExecutor
from rclpy.node import Node
from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
                       QoSReliabilityPolicy, qos_profile_sensor_data)
from sensor_msgs.msg import LaserScan

import tf2_ros

from geometry_msgs.msg import Twist
from nav_msgs.msg import Odometry
from th_system_msgs.msg import PersonTargets, StateEvent, SystemState

from th_planning.follow_core import FollowCore, FollowParams
from th_planning.odom_source import pick_odom_source
from th_planning.route_replay_core import normalize_angle

MY_MODE = "FOLLOW"
ACTIVE_STATES = {"CONFIRM", "RUN"}
# ロスト判定（evt）を出す状態。PAUSE も含む（SM-3.1.2-008）。
LOST_EVT_STATES = {"CONFIRM", "RUN", "PAUSE"}


def _yaw_from_quat(q) -> float:
    return math.atan2(
        2.0 * (q.w * q.z + q.x * q.y),
        1.0 - 2.0 * (q.y * q.y + q.z * q.z))


def _stamp_s(stamp) -> float:
    return float(stamp.sec) + float(stamp.nanosec) * 1e-9


class FollowRunner(Node):
    def __init__(self):
        super().__init__('follow_runner')

        # ── パラメータ ──────────────────────────────────────
        # 値は registry.yaml 駆動（生成 yaml が正）。既定値は単体起動用。
        # 型は生成物の型に合わせる（INTEGER↔DOUBLE の落とし穴。CLAUDE.md）。
        self.declare_parameter('follow_cruise_mps', 0.45)
        self.declare_parameter('follow_lookahead_m', 0.6)
        self.declare_parameter('follow_decel_mps2', 0.3)
        self.declare_parameter('follow_linear_accel_mps2', 0.5)
        self.declare_parameter('follow_yaw_rate_rps', 0.9)
        self.declare_parameter('follow_angular_accel_rps2', 1.5)
        self.declare_parameter('follow_yaw_gain', 2.0)
        self.declare_parameter('follow_face_tolerance_rad', 0.1)
        self.declare_parameter('follow_resume_band_m', 0.3)
        self.declare_parameter('follow_trail_sample_interval_m', 0.05)
        self.declare_parameter('follow_target_stale_ms', 1500)
        self.declare_parameter('follow_control_period_ms', 50)
        self.declare_parameter('follow_stop_distance_m', 0.675)
        self.declare_parameter('v_max', 0.568)
        self.declare_parameter('w_max', 1.2)
        self.declare_parameter('scan_stale_ms', 300)
        self.declare_parameter('state_stale_ms', 1500)
        self.declare_parameter('odom_stale_ms', 500)
        self.declare_parameter('obstacle_cone_half_width_rad', 0.5)
        self.declare_parameter('obstacle_min_points', 3)
        self.declare_parameter('unblocked_hold_ms', 500)
        # 追従は v_max 軸の停止距離を使う。生成 YAML の null 軸は宣言しない。
        self.declare_parameter('obstacle_stop_distance_m.v_max', 0.725)
        self.declare_parameter('odom_topic', '/odom')
        self.declare_parameter('odom_filtered_topic', '/odometry/filtered')
        self.declare_parameter('base_frame', 'base_link')

        self._base_frame = self.get_parameter('base_frame').value
        self._odom_topic = self.get_parameter('odom_topic').value
        self._odom_filtered_topic = self.get_parameter('odom_filtered_topic').value
        self._odom_stale_ms = int(self.get_parameter('odom_stale_ms').value)
        self._target_stale_ms = int(self.get_parameter('follow_target_stale_ms').value)
        self._scan_stale_ms = int(self.get_parameter('scan_stale_ms').value)
        self._state_stale_ms = int(self.get_parameter('state_stale_ms').value)
        period_ms = int(self.get_parameter('follow_control_period_ms').value)
        self._period_s = max(1, period_ms) / 1000.0

        self._params_valid = self._obstacle_stop_distance_valid()
        self._core = FollowCore(self._make_params())

        # ── 状態 ────────────────────────────────────────────
        self._mode = ""
        self._state = ""
        self._state_rx_ms: int | None = None
        self._prev_trio = False           # 直前ティックに CONFIRM/RUN/PAUSE だったか
        self._prev_mode_state = ("", "")
        self._entry_ms: int | None = None
        self._lost_emitted = False        # この入室エピソードで evt.target_lost を出したか
        self._need_begin_run = False
        self._was_moving = False
        self._last_reason = ""
        self._last_tick_ms: int | None = None

        # 対象スナップショット（最後に有効だったもの。絶対座標と相対座標）。
        self._snap_rel = None             # (x, y) base_link
        self._snap_abs = None             # (x, y) odom
        self._snap_stamp_s = None
        self._last_valid_rx_ms: int | None = None
        self._last_seen_stamp = None      # (sec, nanosec) で再送判定
        self._same_stamp_valid_seen = False
        self._last_is_lost = False
        self._has_targets_msg = False
        self._targets_any_rx_ms: int | None = None

        # スキャン（laser 基準の生のまま持ち、ティックで base_link へ変換する）
        self._scan = None                 # (angles, ranges, frame_id)
        self._scan_rx_ms: int | None = None
        self._laser_offset = None         # (frame_id, (x, y, yaw))
        self._tf_buffer = tf2_ros.Buffer()
        self._tf_listener = tf2_ros.TransformListener(self._tf_buffer, self)

        # odom 履歴（header.stamp の時刻の姿勢補間用。2 秒ほど保持）
        self._hist: deque = deque()
        self._hist_source = None
        self._raw_sample = None
        self._filtered_sample = None

        # ── 購読 ──────────────────────────────────────────
        state_qos = QoSProfile(
            depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
            durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
            history=QoSHistoryPolicy.KEEP_LAST)
        self.create_subscription(SystemState, '/system/state', self._on_state, state_qos)
        self.create_subscription(PersonTargets, '/person/targets', self._on_targets, 10)
        self.create_subscription(
            LaserScan, '/scan_filtered', self._on_scan, qos_profile_sensor_data)
        odom_qos = QoSProfile(depth=10, reliability=QoSReliabilityPolicy.RELIABLE,
                              history=QoSHistoryPolicy.KEEP_LAST)
        self.create_subscription(Odometry, self._odom_topic, self._on_odom, odom_qos)
        self.create_subscription(
            Odometry, self._odom_filtered_topic, self._on_odom_filtered, odom_qos)

        # ── 発行 ──────────────────────────────────────────
        cmd_qos = QoSProfile(depth=10, reliability=QoSReliabilityPolicy.RELIABLE,
                             history=QoSHistoryPolicy.KEEP_LAST)
        self._pub_cmd = self.create_publisher(Twist, '/cmd_vel_behavior', cmd_qos)
        self._pub_event = self.create_publisher(StateEvent, '/system/event', cmd_qos)

        self.create_timer(self._period_s, self._tick)

    # ── パラメータ解決 ────────────────────────────────────
    def _obstacle_stop_distance(self) -> float:
        return float(self.get_parameter('obstacle_stop_distance_m.v_max').value)

    def _obstacle_stop_distance_valid(self) -> bool:
        value = self._obstacle_stop_distance()
        return math.isfinite(value) and value > 0.0

    def _make_params(self) -> FollowParams:
        def f(name):
            return float(self.get_parameter(name).value)
        v_max = f('v_max')
        w_max = f('w_max')
        cruise = f('follow_cruise_mps')
        if math.isfinite(v_max) and v_max > 0.0:
            cruise = min(cruise, v_max)
        yaw_rate = f('follow_yaw_rate_rps')
        if math.isfinite(w_max) and w_max > 0.0:
            yaw_rate = min(yaw_rate, w_max)
        return FollowParams(
            cruise_mps=cruise,
            lookahead_m=f('follow_lookahead_m'),
            decel_mps2=f('follow_decel_mps2'),
            linear_accel_mps2=f('follow_linear_accel_mps2'),
            yaw_rate_rps=yaw_rate,
            angular_accel_rps2=f('follow_angular_accel_rps2'),
            yaw_gain=f('follow_yaw_gain'),
            face_tolerance_rad=f('follow_face_tolerance_rad'),
            stop_distance_m=f('follow_stop_distance_m'),
            resume_band_m=f('follow_resume_band_m'),
            trail_sample_interval_m=f('follow_trail_sample_interval_m'),
            obstacle_stop_distance_m=self._obstacle_stop_distance(),
            obstacle_cone_half_width_rad=f('obstacle_cone_half_width_rad'),
            obstacle_min_points=int(self.get_parameter('obstacle_min_points').value),
            unblocked_hold_ms=int(self.get_parameter('unblocked_hold_ms').value))

    # ── コールバック ──────────────────────────────────────
    def _now_ms(self) -> int:
        return self.get_clock().now().nanoseconds // 1_000_000

    def _on_state(self, msg: SystemState):
        self._mode = msg.mode
        self._state = msg.state
        self._state_rx_ms = self._now_ms()

    def _on_targets(self, msg: PersonTargets):
        now_ms = self._now_ms()
        stamp = (int(msg.header.stamp.sec), int(msg.header.stamp.nanosec))
        # is_lost は stamp の新旧に関係なく直ちに反映する。False の再送
        # では既に受けた True を解除しない。
        if msg.is_lost:
            self._last_is_lost = True
        if self._last_seen_stamp is not None and stamp < self._last_seen_stamp:
            return
        self._has_targets_msg = True
        self._targets_any_rx_ms = now_ms
        same_stamp = stamp == self._last_seen_stamp
        if not same_stamp:
            self._last_seen_stamp = stamp
            self._last_is_lost = bool(msg.is_lost)
            self._same_stamp_valid_seen = False
        idx = int(msg.selected_index)
        if msg.is_lost or idx < 0 or idx >= len(msg.candidates):
            return
        cand = msg.candidates[idx]
        if not (math.isfinite(float(cand.x)) and math.isfinite(float(cand.y))):
            return
        # 有効な対象: 絶対座標は header.stamp の時刻の odom 姿勢で補間する。
        rel = (float(cand.x), float(cand.y))
        stamp_s = _stamp_s(msg.header.stamp)
        abs_pos = self._abs_at(rel, stamp_s)
        if abs_pos is None:
            return
        self._snap_rel = rel
        self._snap_stamp_s = stamp_s
        self._snap_abs = abs_pos
        if self._last_is_lost:
            return
        if not same_stamp or not self._same_stamp_valid_seen:
            self._last_valid_rx_ms = now_ms
            self._lost_emitted = False
        self._same_stamp_valid_seen = True

    def _on_scan(self, msg: LaserScan):
        self._scan = (list(msg.ranges), float(msg.angle_min),
                      float(msg.angle_increment), msg.header.frame_id or '')
        self._scan_rx_ms = self._now_ms()

    def _on_odom(self, msg: Odometry):
        p = msg.pose.pose.position
        self._raw_sample = (
            (float(p.x), float(p.y), _yaw_from_quat(msg.pose.pose.orientation)),
            self._now_ms())
        self._append_hist(msg, 'raw')

    def _on_odom_filtered(self, msg: Odometry):
        p = msg.pose.pose.position
        self._filtered_sample = (
            (float(p.x), float(p.y), _yaw_from_quat(msg.pose.pose.orientation)),
            self._now_ms())
        self._append_hist(msg, 'filtered')

    def _append_hist(self, msg: Odometry, arrived_src: str):
        pose, src = pick_odom_source(
            self._filtered_sample, self._raw_sample, self._now_ms(), self._odom_stale_ms)
        if pose is None or src is None or arrived_src != src:
            return
        if self._hist_source is not None and src != self._hist_source:
            self._hist.clear()
        self._hist_source = src
        stamp_s = _stamp_s(msg.header.stamp)
        self._hist.append((stamp_s, pose))
        # 2 秒ほど保持（古いものから捨てる）。
        while len(self._hist) > 2 and self._hist[0][0] < stamp_s - 3.0:
            self._hist.popleft()

    def _pose_at(self, stamp_s: float):
        """odom 履歴から、その時刻の姿勢を補間して返す（無ければ None）。"""
        if not self._hist:
            return None
        hist = list(self._hist)
        if stamp_s <= hist[0][0]:
            return hist[0][1]
        if stamp_s >= hist[-1][0]:
            return hist[-1][1]
        for i in range(len(hist) - 1):
            t0, p0 = hist[i]
            t1, p1 = hist[i + 1]
            if t0 <= stamp_s <= t1:
                if t1 <= t0:
                    return p1
                a = (stamp_s - t0) / (t1 - t0)
                dyaw = normalize_angle(p1[2] - p0[2])
                return (p0[0] + a * (p1[0] - p0[0]),
                        p0[1] + a * (p1[1] - p0[1]),
                        normalize_angle(p0[2] + a * dyaw))
        return hist[-1][1]

    def _abs_at(self, rel, stamp_s):
        """base_link 相対位置を、stamp 時刻の odom 姿勢で絶対座標に直す。"""
        if rel is None or stamp_s is None:
            return None
        pose = self._pose_at(stamp_s)
        if pose is None:
            return None
        c, s = math.cos(pose[2]), math.sin(pose[2])
        return (pose[0] + rel[0] * c - rel[1] * s,
                pose[1] + rel[0] * s + rel[1] * c)

    def _current_pose(self):
        pose, _src = pick_odom_source(
            self._filtered_sample, self._raw_sample, self._now_ms(), self._odom_stale_ms)
        return pose

    def _scan_base(self):
        """最新スキャンを base_link の (角度, 距離) 列に変換する（無ければ None）。"""
        if self._scan is None or self._scan_rx_ms is None:
            return None
        if self._now_ms() - self._scan_rx_ms > self._scan_stale_ms:
            return None
        ranges, angle_min, inc, frame_id = self._scan
        if frame_id and frame_id != self._base_frame:
            offset = self._offset_for(frame_id)
            if offset is None:
                return None
            ox, oy, oyaw = offset
        else:
            ox = oy = oyaw = 0.0
        c, s = math.cos(oyaw), math.sin(oyaw)
        angles, out_ranges = [], []
        for i, r in enumerate(ranges):
            if not math.isfinite(float(r)):
                angles.append(0.0)
                out_ranges.append(math.inf)
                continue
            a = angle_min + i * inc
            px, py = float(r) * math.cos(a), float(r) * math.sin(a)
            bx, by = ox + px * c - py * s, oy + px * s + py * c
            angles.append(math.atan2(by, bx))
            out_ranges.append(math.hypot(bx, by))
        return angles, out_ranges

    def _offset_for(self, frame_id):
        """laser_link→base_link のオフセット（TF）。取れなければ None（停止側）。"""
        if self._laser_offset is not None and self._laser_offset[0] == frame_id:
            return self._laser_offset[1]
        try:
            # base_link から見た laser の変換（点は laser→base_link の向きで写す）
            tf = self._tf_buffer.lookup_transform(
                self._base_frame, frame_id, rclpy.time.Time())
        except Exception:
            return None
        t = tf.transform.translation
        offset = (float(t.x), float(t.y), _yaw_from_quat(tf.transform.rotation))
        self._laser_offset = (frame_id, offset)
        return offset

    # ── イベント ────────────────────────────────────────
    def _emit_lost(self):
        ev = StateEvent()
        ev.header.stamp = self.get_clock().now().to_msg()
        ev.event = 'evt.target_lost'
        ev.source_node = 'follow_runner'
        ev.arg_json = '{}'
        self._pub_event.publish(ev)
        self._lost_emitted = True
        self.get_logger().info('evt.target_lost を出した（対象途絶）')

    # ── 制御ループ ──────────────────────────────────────
    def _publish(self, v: float, w: float):
        t = Twist()
        t.linear.x = float(v)
        t.angular.z = float(w)
        self._pub_cmd.publish(t)
        self._was_moving = abs(float(v)) > 1e-9 or abs(float(w)) > 1e-9

    def _ramp_down(self, dt_s: float):
        """条件が外れたとき: 0 までランプしてから沈黙する（replay_runner と同じ）。"""
        if self._was_moving:
            out = self._core.update('RUN', None, None, None, None, None, dt_s, self._now_ms())
            self._publish(out.v, out.w)
            self._note_reason(out.reason)

    def _note_reason(self, reason: str):
        if reason != self._last_reason:
            self._last_reason = reason
            if reason not in ('tracking', 'confirm', ''):
                self.get_logger().warn(f'follow_runner 停止/抑制: {reason}')

    def _tick(self):
        now_ms = self._now_ms()
        if self._last_tick_ms is None:
            dt_s = self._period_s
        else:
            dt_s = (now_ms - self._last_tick_ms) / 1000.0
            if not (0.0 < dt_s <= 0.5):
                dt_s = self._period_s
        self._last_tick_ms = now_ms
        self._core.params = self._make_params()
        self._params_valid = self._obstacle_stop_distance_valid()
        if not self._params_valid:
            # 走っていれば 0 まで落として黙る。0 を出し続けると、ほかのモードで
            # 優先度の低い /cmd_vel_nav（Nav2）までふさいでしまう。
            self._ramp_down(dt_s)
            return

        state_fresh = (self._state_rx_ms is not None
                       and now_ms - self._state_rx_ms <= self._state_stale_ms)
        mode, state = (self._mode, self._state) if state_fresh else ('', '')
        prev_ms_, prev_state = self._prev_mode_state
        trio = (mode == MY_MODE and state in LOST_EVT_STATES)

        # ── 入室・遷移の検出（軌跡の捨て/始め直し・入った時点のロスト判定）──
        if trio and not self._prev_trio:
            self._entry_ms = now_ms
            self._lost_emitted = False
            if self._last_is_lost and self._has_targets_msg:
                # 入った時点で既に is_lost（bridge の evt は ESTOP/CARRY の間で捨てられた）
                self._emit_lost()
        if state_fresh and (mode, state) != (prev_ms_, prev_state):
            if mode != MY_MODE or state == 'SELECT':
                self._core.reset()
                self._need_begin_run = False
                self._snap_rel = None
                self._snap_abs = None
                self._last_valid_rx_ms = None
            if mode == MY_MODE and state == 'RUN':
                if prev_state == 'PAUSE' and prev_ms_ == MY_MODE and self._core.trail:
                    pose = self._current_pose()
                    if pose is not None:
                        self._core.resume_from_pause(pose)
                else:
                    self._need_begin_run = True
        self._prev_mode_state = (mode, state) if state_fresh else self._prev_mode_state
        self._prev_trio = trio

        if mode != MY_MODE or state not in LOST_EVT_STATES:
            self._ramp_down(dt_s)
            return

        # ── 対象の鮮度（この trio の間ずっと見る。PAUSE でも evt を出す）──
        # スナップショットの絶対座標が未計算なら、履歴が揃った時点で計算し直す。
        if (not self._last_is_lost and self._snap_rel is not None
                and self._snap_abs is None and self._snap_stamp_s is not None):
            self._snap_abs = self._abs_at(self._snap_rel, self._snap_stamp_s)
            if self._snap_abs is not None:
                self._last_valid_rx_ms = now_ms
                self._lost_emitted = False
        valid_fresh = (
            self._snap_abs is not None
            and self._last_valid_rx_ms is not None
            and now_ms - self._last_valid_rx_ms <= self._target_stale_ms
            and not self._last_is_lost)
        if not valid_fresh and not self._lost_emitted and not self._last_is_lost:
            if self._last_valid_rx_ms is not None:
                if now_ms - self._last_valid_rx_ms > self._target_stale_ms:
                    self._emit_lost()
            elif self._entry_ms is not None and now_ms - self._entry_ms > self._target_stale_ms:
                # 入った直後に /person/targets を 1 件も受けていない場合も、
                # follow_target_stale_ms 待ってから判定する。
                self._emit_lost()

        pose = self._current_pose()

        # PAUSE の間も対象の点を足し続ける（出さない）。
        if state == 'PAUSE':
            if pose is not None and self._snap_abs is not None and valid_fresh:
                self._core.add_point(self._snap_abs)
            self._ramp_down(dt_s)
            return

        # SELECT は trio に入らないのでここには来ない。
        if state not in ACTIVE_STATES:
            self._ramp_down(dt_s)
            return

        if self._need_begin_run and pose is not None and self._snap_abs is not None:
            self._core.begin_run(pose, self._snap_abs)
            self._need_begin_run = False

        scan = self._scan_base()
        scan_angles, scan_ranges = scan if scan is not None else (None, None)
        if not valid_fresh:
            target_abs, target_rel = None, None
        else:
            target_abs, target_rel = self._snap_abs, self._snap_rel
        out = self._core.update(state, pose, target_abs, target_rel,
                                scan_angles, scan_ranges, dt_s, now_ms)
        self._publish(out.v, out.w)
        self._note_reason(out.reason)


def main(args=None):
    rclpy.init(args=args)
    node = FollowRunner()
    executor = MultiThreadedExecutor(num_threads=4)
    executor.add_node(node)
    try:
        executor.spin()
    finally:
        executor.shutdown()
        node.destroy_node()
        if rclpy.ok():
            rclpy.shutdown()


if __name__ == '__main__':
    main()
