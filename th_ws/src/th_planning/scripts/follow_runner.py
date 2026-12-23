#!/usr/bin/env python3
# ============================================================
# follow_runner — 追従走行（FOLLOW）と教示（追従）（TEACH_FOLLOW）の走行ノード
# ============================================================
# /person/targets の選択中候補を軌跡追従し、/cmd_vel_behavior（priority 20）
# へ出す。（モード, 状態）→ 役割の表は th_planning.follow_roles が唯一の定義。
#   confirm（FOLLOW/CONFIRM・TEACH_FOLLOW/CONFIRM・CONFIRM_PAUSE）:
#     角速度だけ（v=0。対象を向く）
#   run（FOLLOW/RUN・TEACH_FOLLOW/REC）: 軌跡追従（純コア follow_core。
#     DetailedDesign-transit §1.4・§3.8）。TEACH_FOLLOW は記録の確認が
#     取れる間（/route/status が新鮮で points ≥ 1）だけ v を出す。
#   pause: 出さない。軌跡へ対象の点を足し続け、途絶したら evt を出す
#   hold（TEACH_FOLLOW/FINISH）: 出さない。軌跡は保つ
#   none: 出さない。軌跡は捨てる
# 離れたら（モード・状態が外れたら）0 までランプしてから沈黙する
# （replay_runner と同じ作法）。/cmd_vel へは出さない。
#
# 止まった理由（/follow/hold。画面用）: confirm / run の役の間、5 Hz で出し
# （理由が変わったら待たずに出す）、役から外れたら reason="" を 1 回出して黙る。
#
# ロストの扱い（DetailedDesign-transit §1.5 / Spec §1.2 / brief §6）:
#   - is_lost=True は直ちに停止する。evt.target_lost は通常 bridge が出すので
#     重ねて出さない。ただし ESTOP/CARRY の間に bridge の evt が捨てられる
#     ため、CONFIRM/RUN/PAUSE に入った時点で既に is_lost かデータ途絶なら
#     ここで 1 回出す。
#   - 保険: confirm/run/pause の間に is_lost=True を受け続け、
#     follow_target_stale_ms を過ぎてもその状態に留まっていれば
#     evt.target_lost を 1 回だけ出す（bridge の evt を取りこぼしても
#     選び直しへ移れるように）。bridge の evt が時間内に届いて状態が移れば
#     二重には出さない。is_lost=False に戻ったら計り直す。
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

from geometry_msgs.msg import Point32, Twist
from nav_msgs.msg import Odometry, Path
from geometry_msgs.msg import PoseStamped
from th_system_msgs.msg import (FollowHold, PersonTargets, RouteStatus,
                                StateEffect, StateEvent, SystemState)

from th_planning.follow_core import FollowCore, FollowParams, hold_reason
from th_planning.follow_roles import (CONFIRM as ROLE_CONFIRM, NONE as ROLE_NONE,
                                      PAUSE as ROLE_PAUSE, RUN as ROLE_RUN,
                                      adds_trail_points, follow_role,
                                      is_lost_recheck)
from th_planning.odom_source import pick_odom_source
from th_planning.route_replay_core import normalize_angle

MY_MODE = "FOLLOW"
TEACH_MODE = "TEACH_FOLLOW"
ACTIVE_STATES = {"CONFIRM", "RUN"}
# ロスト判定（evt）を出す状態。FOLLOW 用の旧表記（役割は follow_roles が正）。
LOST_EVT_STATES = {"CONFIRM", "RUN", "PAUSE"}
# 役割 → 純コアへ渡す状態名。
_CORE_STATE = {ROLE_CONFIRM: "CONFIRM", ROLE_RUN: "RUN"}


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
        self.declare_parameter('follow_linear_accel_mps2', 0.5)
        self.declare_parameter('follow_yaw_rate_rps', 0.9)
        self.declare_parameter('follow_angular_accel_rps2', 1.5)
        self.declare_parameter('follow_yaw_gain', 2.0)
        self.declare_parameter('follow_face_tolerance_rad', 0.1)
        self.declare_parameter('follow_resume_band_m', 0.3)
        self.declare_parameter('follow_trail_sample_interval_m', 0.05)
        self.declare_parameter('follow_target_stale_ms', 1500)
        self.declare_parameter('follow_record_stale_ms', 1500)
        self.declare_parameter('follow_control_period_ms', 50)
        self.declare_parameter('follow_stop_distance_m', 0.675)
        self.declare_parameter('follow_stop_from_front_m', 1.0)
        self.declare_parameter('follow_slow_from_front_m', 1.5)
        self.declare_parameter('follow_band_margin_m', 0.1)
        self.declare_parameter('follow_avoid_clearance_m', 0.05)
        self.declare_parameter('follow_band_step_m', 0.02)
        self.declare_parameter('body_half_length_m', 0.275)
        self.declare_parameter('body_length_m', 0.55)
        self.declare_parameter('body_width_m', 0.55)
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
        self._record_stale_ms = int(self.get_parameter('follow_record_stale_ms').value)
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
        self._path_ticks = 0
        self._path_published_nonempty = False
        self._hold_ticks = 0
        self._hold_published = None       # 直前に出した理由。None = 黙っている
        self._prev_mode_state = ("", "")
        self._entry_ms: int | None = None
        self._lost_emitted = False        # この入室エピソードで evt.target_lost を出したか
        self._need_begin_run = False
        self._was_moving = False
        self._last_reason = ""
        self._last_tick_ms: int | None = None
        # TEACH_FOLLOW の記録確認（/route/status。受信時刻と points）。
        self._route_status_rx_ms: int | None = None
        self._route_points = 0

        # 対象スナップショット（最後に有効だったもの。絶対座標と相対座標）。
        self._snap_rel = None             # (x, y) base_link
        self._snap_abs = None             # (x, y) odom
        self._snap_stamp_s = None
        self._last_valid_rx_ms: int | None = None
        self._last_seen_stamp = None      # (sec, nanosec) で再送判定
        self._same_stamp_valid_seen = False
        self._last_is_lost = False
        self._lost_since_ms: int | None = None  # trio 内で is_lost が続いている起点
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
        # 記録の確認用。QoS は route_recorder の /route/status publisher に合わせる
        # （RELIABLE・depth 10・durable なし）。FOLLOW では使わない。
        _route_qos = QoSProfile(depth=10, reliability=QoSReliabilityPolicy.RELIABLE,
                                history=QoSHistoryPolicy.KEEP_LAST)
        self.create_subscription(RouteStatus, '/route/status', self._on_route_status,
                                 _route_qos)
        self.create_subscription(StateEffect, '/system/effect', self._on_effect, 10)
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
        path_qos = QoSProfile(depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
                              history=QoSHistoryPolicy.KEEP_LAST)
        self._pub_trail = self.create_publisher(Path, '/follow/trail', path_qos)
        self._pub_path = self.create_publisher(Path, '/follow/path', path_qos)
        self._pub_hold = self.create_publisher(FollowHold, '/follow/hold', path_qos)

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
            stop_from_front_m=f('follow_stop_from_front_m'),
            slow_from_front_m=f('follow_slow_from_front_m'),
            linear_accel_mps2=f('follow_linear_accel_mps2'),
            yaw_rate_rps=yaw_rate,
            angular_accel_rps2=f('follow_angular_accel_rps2'),
            yaw_gain=f('follow_yaw_gain'),
            face_tolerance_rad=f('follow_face_tolerance_rad'),
            follow_stop_distance_m=f('follow_stop_distance_m'),
            body_half_length_m=f('body_half_length_m'),
            body_length_m=f('body_length_m'),
            body_width_m=f('body_width_m'),
            band_margin_m=f('follow_band_margin_m'),
            avoid_clearance_m=f('follow_avoid_clearance_m'),
            band_step_m=f('follow_band_step_m'),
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

    def _on_route_status(self, msg: RouteStatus):
        self._route_status_rx_ms = self._now_ms()
        self._route_points = int(msg.points)

    def _record_ok(self, now_ms: int) -> bool:
        """TEACH_FOLLOW/REC で実際に記録が始まっているか（§3.8）。
        最後の /route/status から follow_record_stale_ms 以内で points ≥ 1 のときだけ。"""
        return (self._route_status_rx_ms is not None
                and now_ms - self._route_status_rx_ms <= self._record_stale_ms
                and self._route_points >= 1)

    def _on_effect(self, msg: StateEffect):
        # TEACH_FOLLOW の選び直し（dest は person_tracker の set_target /
        # clear_selection）: 前の人の軌跡を捨て、次の REC は begin_run で
        # 「機体→対象」から始め直す（記録自体は route_recorder が保つ）。
        if self._mode != TEACH_MODE:
            return
        if getattr(msg, 'dest', '') != 'person_tracker':
            return
        if msg.name not in ('set_target', 'clear_selection'):
            return
        self._core.reset()
        self._need_begin_run = True
        # 前の対象のスナップショットも捨てる（選び直すまで古い点を足さない）。
        self._snap_rel = None
        self._snap_abs = None
        self._last_valid_rx_ms = None
        # 途絶の待ち時間もここから数え直す。状態に入った時刻のままだと、選び直した
        # 人の検出が届く前の 1 周期で途絶とみなし、その選択を外してしまう。
        self._entry_ms = self._now_ms()
        # 選択を外しただけのときは、次に人が見えるまで evt を重ねない。
        self._lost_emitted = msg.name == 'clear_selection'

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
        self._warn_if_stamp_outside_odom(stamp_s)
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

    def _warn_if_stamp_outside_odom(self, stamp_s: float):
        if not self._hist:
            return
        oldest, latest = self._hist[0][0], self._hist[-1][0]
        if stamp_s > latest or stamp_s < oldest:
            self.get_logger().warn(
                f'/person/targets stamp ({stamp_s:.3f}) が odom 履歴外 '
                f'({oldest:.3f}..{latest:.3f})。端の姿勢で配置します',
                throttle_duration_sec=2.0)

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

    def _publish_paths(self, robot_pose, force_empty: bool = False):
        """5Hz で trail (odom) と offset 経路 (base_link) を発行する。"""
        if not force_empty:
            self._path_ticks += 1
            period_ticks = max(1, round(0.2 / self._period_s))
            if self._path_ticks % period_ticks:
                return
        if not self._prev_trio:
            if force_empty or self._path_published_nonempty:
                empty_trail = Path()
                empty_trail.header.stamp = self.get_clock().now().to_msg()
                empty_trail.header.frame_id = 'odom'
                empty_path = Path()
                empty_path.header.stamp = empty_trail.header.stamp
                empty_path.header.frame_id = self._base_frame
                self._pub_trail.publish(empty_trail)
                self._pub_path.publish(empty_path)
                self._path_published_nonempty = False
            return
        if robot_pose is None:
            return

        now = self.get_clock().now().to_msg()
        trail_msg = Path()
        trail_msg.header.stamp = now
        trail_msg.header.frame_id = 'odom'
        trail_pts = self._core.trail[max(0, min(self._core.index, len(self._core.trail))):]
        for x, y, yaw in trail_pts:
            ps = PoseStamped()
            ps.header = trail_msg.header
            ps.pose.position.x = float(x)
            ps.pose.position.y = float(y)
            ps.pose.orientation.z = math.sin(float(yaw) / 2.0)
            ps.pose.orientation.w = math.cos(float(yaw) / 2.0)
            trail_msg.poses.append(ps)

        path_msg = Path()
        path_msg.header.stamp = now
        path_msg.header.frame_id = self._base_frame
        rx, ry, ryaw = robot_pose
        c, s = math.cos(-ryaw), math.sin(-ryaw)
        for x, y, yaw in self._core.follow_path:
            dx, dy = float(x) - rx, float(y) - ry
            ps = PoseStamped()
            ps.header = path_msg.header
            ps.pose.position.x = dx * c - dy * s
            ps.pose.position.y = dx * s + dy * c
            rel_yaw = normalize_angle(float(yaw) - ryaw)
            ps.pose.orientation.z = math.sin(rel_yaw / 2.0)
            ps.pose.orientation.w = math.cos(rel_yaw / 2.0)
            path_msg.poses.append(ps)
        self._pub_trail.publish(trail_msg)
        self._pub_path.publish(path_msg)
        self._path_published_nonempty = bool(trail_msg.poses or path_msg.poses)

    # ── 止まった理由 ──────────────────────────────────────
    def _publish_hold(self, reason: str, points=()):
        """5 Hz で出す。理由が変わった周期は待たずに出す。"""
        self._hold_ticks += 1
        period_ticks = max(1, round(0.2 / self._period_s))
        if reason == self._hold_published and self._hold_ticks < period_ticks:
            return
        self._hold_ticks = 0
        self._hold_published = reason
        self._send_hold(reason, points)

    def _release_hold(self):
        """役から外れた: 古い理由が残らないよう "" を 1 回出して黙る。"""
        if self._hold_published is None:
            return
        self._hold_published = None
        self._send_hold('', ())

    def _send_hold(self, reason: str, points):
        msg = FollowHold()
        msg.header.stamp = self.get_clock().now().to_msg()
        msg.header.frame_id = self._base_frame
        msg.reason = reason
        msg.points = [Point32(x=float(x), y=float(y)) for x, y in points]
        self._pub_hold.publish(msg)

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
            self._release_hold()
            return

        state_fresh = (self._state_rx_ms is not None
                       and now_ms - self._state_rx_ms <= self._state_stale_ms)
        mode, state = (self._mode, self._state) if state_fresh else ('', '')
        prev_ms_, prev_state = self._prev_mode_state
        role = follow_role(mode, state)
        trio = role in (ROLE_CONFIRM, ROLE_RUN, ROLE_PAUSE)
        changed = state_fresh and (mode, state) != (prev_ms_, prev_state)

        # ── 入室・遷移の検出（軌跡の捨て/始め直し・入った時点のロスト判定）──
        # TEACH_FOLLOW は走る状態（REC・CONFIRM・CONFIRM_PAUSE）に入り直すたびに
        # 見失いを判定し直す。PAUSE に居る間は判定し直さない（1 回だけ出す）。
        recheck = changed and is_lost_recheck(mode, state)
        if (trio and not self._prev_trio) or recheck:
            self._entry_ms = now_ms
            self._lost_emitted = False
            if self._last_is_lost and self._has_targets_msg:
                # 入った時点で既に is_lost（bridge の evt は ESTOP/CARRY の間で捨てられた）
                self._emit_lost()
        if changed:
            if role == ROLE_NONE:
                # SELECT／ROUTE_SEL／SAVING*／SAVED／モードを抜けたときは軌跡を捨てる。
                # （FINISH は hold なのでここに入らない＝軌跡を保つ。）
                self._core.reset()
                self._need_begin_run = False
                self._snap_rel = None
                self._snap_abs = None
                self._last_valid_rx_ms = None
            if role == ROLE_RUN:
                # REC に入るたびに記録の確認を取り直す。前の記録の points が
                # follow_record_stale_ms の間残り、新しい記録の前に走り出すため。
                self._route_status_rx_ms = None
                self._route_points = 0
                pauseish = prev_ms_ == mode and prev_state in ('PAUSE', 'CONFIRM_PAUSE')
                if pauseish and self._core.trail and not self._need_begin_run:
                    pose = self._current_pose()
                    if pose is not None:
                        self._core.resume_from_pause(pose)
                else:
                    self._need_begin_run = True
        self._prev_mode_state = (mode, state) if state_fresh else self._prev_mode_state
        was_trio = self._prev_trio
        self._prev_trio = trio

        if role not in (ROLE_CONFIRM, ROLE_RUN):
            self._release_hold()

        if role not in (ROLE_CONFIRM, ROLE_RUN, ROLE_PAUSE):
            self._ramp_down(dt_s)
            if was_trio:
                self._publish_paths(None, force_empty=True)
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
        # 保険: is_lost=True が follow_target_stale_ms を超えて続いたら 1 回出す。
        # bridge の evt が届いて SELECT 等へ移れば trio でなくなるので出ない。
        # TEACH_FOLLOW の PAUSE は同じ状態に留まるが、出すのは 1 回だけ
        # （_lost_emitted で縛る。clear_selection 後も _lost_emitted が立つ）。
        if self._last_is_lost:
            if self._lost_since_ms is None:
                self._lost_since_ms = now_ms
            elif (not self._lost_emitted
                    and now_ms - self._lost_since_ms > self._target_stale_ms):
                self._emit_lost()
        else:
            self._lost_since_ms = None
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
        if role == ROLE_PAUSE:
            if pose is not None and self._snap_abs is not None and valid_fresh:
                self._core.add_point(self._snap_abs)
                self._core.follow_path = self._core._path_ahead(
                    pose, self._core.lateral_offset_m)
            self._ramp_down(dt_s)
            self._publish_paths(pose)
            return

        # CONFIRM_PAUSE は旋回だけだが、軌跡へは点を足し続ける（§3.8）。
        if role == ROLE_CONFIRM and adds_trail_points(mode, state):
            if self._snap_abs is not None and valid_fresh:
                self._core.add_point(self._snap_abs)

        if role == ROLE_RUN and self._need_begin_run \
                and pose is not None and self._snap_abs is not None:
            self._core.begin_run(pose, self._snap_abs)
            self._need_begin_run = False

        # TEACH_FOLLOW/REC の記録確認: 取れない間は v=0（指令は出し続けるため
        # 純コアのランプだけ進めて出力は 0 に固定する）。FOLLOW には影響しない。
        if role == ROLE_RUN and mode == TEACH_MODE and not self._record_ok(now_ms):
            self._core.update('RUN', None, None, None, None, None, dt_s, now_ms)
            self._publish(0.0, 0.0)
            self._note_reason('record_waiting')
            self._publish_hold('')
            return

        scan = self._scan_base()
        scan_angles, scan_ranges = scan if scan is not None else (None, None)
        if not valid_fresh:
            target_abs, target_rel = None, None
        else:
            target_abs, target_rel = self._snap_abs, self._snap_rel
        out = self._core.update(_CORE_STATE[role], pose, target_abs, target_rel,
                                scan_angles, scan_ranges, dt_s, now_ms)
        self._publish(out.v, out.w)
        self._note_reason(out.reason)
        self._publish_hold(hold_reason(out.reason), out.hold_points)
        self._publish_paths(pose)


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
