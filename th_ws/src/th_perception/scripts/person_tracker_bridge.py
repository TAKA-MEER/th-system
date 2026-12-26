#!/usr/bin/env python3
# ============================================================
# person_tracker_bridge — human_kenchi (LiDAR脚検出) ブリッジ
#
# human_kenchi (multiple_sensor_person_tracking::PersonTracker, leg モード) が
# 発行する候補一覧 (PersonCandidates) を、その header.stamp の odom ← 候補フレームの
# TF で odom 座標に直し、純コア TargetTracker (target_tracker_core.py) で
# 対象の跡を追う。対象の選択・見失いはコアの結果で決め、th_system_msgs の
# PersonStatus / PersonTargets を /person/status・/person/targets に発行する。
#
# - TF が取れない周期はコアを進めず、その周期の対象は「見えていない」とする
#   （最新の TF で代用しない。lookup_transform に timeout を渡さず待たない）。
# - 猶予（tracker_lost_grace_ms）と人物検出 OFF（tracker_enabled=false）の
#   マスクは person_tracker_bridge_core.py の純関数で行う。
# - 最後に見えてから 5 秒（候補の stamp で数える）たったらコアの対象を外す。
# - /system/effect の set_target / clear_selection をコアの select / clear に変換。
#   set_target は直近の候補の odom 座標で選ぶ（位置指定なら match_tol_m 以内に
#   1 人だけのとき。候補が古い・番号が範囲外・直近周期で TF が取れなかったときは
#   選ばない）。evt.target_lost (edge) / evt.auto_selected を /system/event に出す。
# ============================================================
import json
import math
import os
import sys

sys.path.insert(0, os.path.dirname(__file__))  # person_tracker_bridge_core.py 等と同じディレクトリ

import rclpy
from rclpy.callback_groups import MutuallyExclusiveCallbackGroup
from rclpy.executors import MultiThreadedExecutor
from rclpy.node import Node
from rclpy.qos import (QoSProfile, QoSDurabilityPolicy, QoSHistoryPolicy,
                       QoSReliabilityPolicy)
from rclpy.time import Time
from geometry_msgs.msg import Point
from th_system_msgs.msg import PersonStatus, PersonTargets, StateEffect, StateEvent, SystemState
from multiple_sensor_person_tracking.msg import PersonCandidates
from tf2_ros import Buffer, TransformException, TransformListener

from person_tracker_bridge_core import (
    BridgeDecision,
    TRACKED_CONFIDENCE,
    auto_select_step,
    apply_lost_grace,
    apply_disabled,
    parse_target_request,
    select_by_position,
    SELECT_AMBIGUOUS,
    AutoSelectState,
    LostGraceState,
)
from target_tracker_core import TargetTracker, TrackerParams

_shared_state_qos = QoSProfile(
    depth=1,
    reliability=QoSReliabilityPolicy.RELIABLE,
    history=QoSHistoryPolicy.KEEP_LAST,
    durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
)

# 最後に見えてからこの時間（候補の stamp で数える秒）が過ぎたら対象を外す。
TARGET_FORGET_S = 5.0
# TF の例外を warn する最短間隔（ms）。
TF_WARN_PERIOD_MS = 2000

# W-13 解除: 挙動値（保持・照合・確信度）は registry.yaml 駆動。
# launch が渡す生成 yaml が上書きし、そちらが正になる。既定値（DEFAULT_*）
# は起動単体のフォールバックとして残す。値は変えない。
# tracker_lost_grace_ms は W-15 の placeholder 行のため対象外（触らない）。
DEFAULT_AUTO_SELECT_HOLD_S = 2.0
DEFAULT_MATCH_TOL_M = 0.35
DEFAULT_TARGET_CONFIDENCE_MIN = 0.5
# brief-onsite-ux2 F-4: 脚検出は歩行中に一瞬抜けるため、is_lost=True の
# フレームが1枚来ただけで即 evt.target_lost を出すと点滅して見える
# （実機ログで確定）。1500ms は仮の既定値。
DEFAULT_LOST_GRACE_MS = 1500
# 位置で選ぶとき、この時間より前に届いた候補の一覧は使わない
# （registry の follow_target_stale_ms＝対象データの途絶判定と同じ行）。
DEFAULT_TARGET_STALE_MS = 1500


class PersonTrackerBridge(Node):
    def __init__(self):
        super().__init__('person_tracker_bridge')

        self._pub_status = self.create_publisher(PersonStatus, '/person/status', 10)
        self._pub_targets = self.create_publisher(
            PersonTargets, '/person/targets',
            QoSProfile(depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
                       history=QoSHistoryPolicy.KEEP_LAST))

        event_qos = QoSProfile(depth=10, reliability=QoSReliabilityPolicy.RELIABLE,
                               history=QoSHistoryPolicy.KEEP_LAST)
        self._pub_event = self.create_publisher(StateEvent, '/system/event', event_qos)

        # ── パラメータ（W-13 解除）────────────────
        # 挙動値は registry.yaml 駆動（生成 yaml が上書き）。移さないもの:
        # candidates_topic（トピック名）。tracker_lost_grace_ms は W-15 のため対象外。
        self.declare_parameter('auto_select_hold_s', DEFAULT_AUTO_SELECT_HOLD_S)
        self.declare_parameter('match_tol_m', DEFAULT_MATCH_TOL_M)
        self.declare_parameter('target_confidence_min', DEFAULT_TARGET_CONFIDENCE_MIN)
        self.declare_parameter('candidates_topic',
                               'sobits_follower/multiple_sensor_person_tracking/person_candidates')
        # brief-onsite-ux2 F-4: is_lost のデバウンス（猶予）。
        self.declare_parameter('tracker_lost_grace_ms', DEFAULT_LOST_GRACE_MS)

        self.declare_parameter('follow_target_stale_ms', DEFAULT_TARGET_STALE_MS)

        self._auto_select_hold_s = float(self.get_parameter('auto_select_hold_s').value)
        self._match_tol_m = float(self.get_parameter('match_tol_m').value)
        self._target_conf_min = float(self.get_parameter('target_confidence_min').value)
        candidates_topic = self.get_parameter('candidates_topic').value
        self._lost_grace_ms = int(self.get_parameter('tracker_lost_grace_ms').value)
        self._target_stale_ms = int(self.get_parameter('follow_target_stale_ms').value)

        # ── TF・コア ─────────────────────────────────────────
        self._tf_buffer = Buffer()
        self._tf_listener = TransformListener(self._tf_buffer, self)
        self._tracker = TargetTracker(TrackerParams(select_tol_m=self._match_tol_m))

        # ── 全購読を 1 つの MutuallyExclusive グループに入れる。
        # _recompute_and_publish は candidates / effect / system_state から呼ばれ
        # 共有状態（_candidates / _last_result_* / _auto_select / _lost_grace /
        # _prev_lost など）を触るので、MultiThreadedExecutor 下で同時実行させない。
        sub_cbg = MutuallyExclusiveCallbackGroup()

        # ── 状態 ────────────────────────────────────────────
        self._last_position = (0.0, 0.0)  # /person/status 用（base_link。見えない間は最後の値）
        self._last_stamp = None           # 最後の候補の header.stamp
        self._candidates = []             # list[tuple[float,float]] base_link 系
        self._candidates_odom = []        # 同じ並びの odom 系（TF 失敗時は空）
        self._candidates_tf_ok = False    # 直近の候補周期で TF を引けたか
        self._candidates_rx_ms = None     # 候補の一覧を最後に受け取った時刻
        self._candidates_t_s = None       # 最後の候補の stamp（秒）
        self._last_result_visible = False
        self._last_result_index = -1
        self._last_visible_t = None       # 最後に visible だった候補の stamp（秒）
        self._prev_lost = None            # evt.target_lost の edge 検出用
        self._auto_select = AutoSelectState()
        self._selected_index = -1
        self._auto_selected = False       # 自動選択発火済みフラグ（1人継続で再発火しない）
        self._lost_grace = LostGraceState()  # brief-onsite-ux2 F-4: is_lost のデバウンス
        self._last_tf_warn_ms = None
        # brief-tracker-default-off §3.3: 人物検出 ON/OFF（/system/state）。
        # 起動直後は OFF（既定）。実体は state_manager の tracker_enabled が正。
        self._tracker_enabled = False
        self._disabled = True

        # ── Subscribers ─────────────────────────────────────
        self.create_subscription(
            PersonCandidates,
            candidates_topic,
            self._candidates_cb,
            10,
            callback_group=sub_cbg,
        )
        self.create_subscription(
            StateEffect,
            '/system/effect',
            self._on_effect,
            event_qos,
            callback_group=sub_cbg,
        )
        self.create_subscription(
            SystemState,
            '/system/state',
            self._on_system_state,
            _shared_state_qos,
            callback_group=sub_cbg,
        )

        self.get_logger().info(
            'person_tracker_bridge 起動 '
            '(human_kenchi 候補 → target_tracker_core → /person/status + /person/targets, '
            f'auto_select_hold={self._auto_select_hold_s}s, match_tol={self._match_tol_m}m)')

    # ── 候補の受信 ───────────────────────────────────────
    def _candidates_cb(self, msg: PersonCandidates):
        self._candidates = [(p.x, p.y) for p in msg.positions]
        self._last_stamp = msg.header.stamp
        self._candidates_rx_ms = self._now_ms()
        self._candidates_t_s = (
            float(msg.header.stamp.sec) + float(msg.header.stamp.nanosec) * 1e-9)

        # 人物検出 OFF の間は候補を覚えるだけでコアを進めない。
        if not self._tracker_enabled:
            self._candidates_odom = []
            self._candidates_tf_ok = False
            self._recompute_and_publish()
            return

        frame_id = msg.header.frame_id.strip() or 'base_link'
        try:
            # stamp の時刻の TF を待たずに引く（最新の TF では代用しない）。
            tr = self._tf_buffer.lookup_transform(
                'odom', frame_id, Time.from_msg(msg.header.stamp))
        except TransformException as exc:
            # コアを進めず、この周期の対象は「見えていない」とする。
            self._candidates_odom = []
            self._candidates_tf_ok = False
            self._last_result_visible = False
            self._last_result_index = -1
            self._warn_tf_failure(frame_id, exc)
            self._recompute_and_publish()
            return

        odom_points = self._to_odom_points(tr, self._candidates)
        self._candidates_odom = odom_points
        self._candidates_tf_ok = True
        t_s = self._candidates_t_s
        if (self._last_visible_t is not None
                and t_s - self._last_visible_t >= TARGET_FORGET_S):
            self._tracker.clear()
        result = self._tracker.update(t_s, odom_points)
        visible = bool(result.visible)
        self._last_result_visible = visible
        self._last_result_index = int(result.index) if visible else -1
        if visible and result.index >= 0:
            self._last_visible_t = t_s
        self._recompute_and_publish()

    @staticmethod
    def _to_odom_points(tr, candidates):
        """TF（odom ← 候補フレーム）の x・y・yaw で候補を平面変換する。"""
        t_msg = tr.transform.translation
        q = tr.transform.rotation
        yaw = math.atan2(
            2.0 * (q.w * q.z + q.x * q.y),
            1.0 - 2.0 * (q.y * q.y + q.z * q.z))
        c, s = math.cos(yaw), math.sin(yaw)
        tx, ty = float(t_msg.x), float(t_msg.y)
        return [
            (tx + c * float(cx) - s * float(cy),
             ty + s * float(cx) + c * float(cy))
            for cx, cy in candidates
        ]

    def _warn_tf_failure(self, frame_id: str, exc):
        now_ms = self._now_ms()
        if (self._last_tf_warn_ms is None
                or now_ms - self._last_tf_warn_ms >= TF_WARN_PERIOD_MS):
            self._last_tf_warn_ms = now_ms
            self.get_logger().warn(
                f'候補 {frame_id} → odom の TF が取れないため、この周期は対象を'
                f'見えていない扱いにする: {exc}')

    def _now_ms(self) -> int:
        return int(self.get_clock().now().nanoseconds / 1e6)

    # brief-tracker-default-off §3.3: 人物検出 OFF 中は強制 lost にする。
    def _on_system_state(self, msg: SystemState):
        new_enabled = bool(msg.tracker_enabled)
        was_enabled = self._tracker_enabled
        if new_enabled == was_enabled:
            return
        self._tracker_enabled = new_enabled
        if was_enabled and not new_enabled:
            # OFF 化の瞬間に再計算・再 publish する。次の upstream
            # メッセージ待ちにすると、OFF 化で DR-SPAAM が deactivate されて
            # 以降 upstream が二度と来なくなり、/person/status・/person/targets が
            # OFF 直前の値（is_lost=False もあり得る）のまま永久に固まってしまう
            # （安全の中心。§3.3）。
            self._recompute_and_publish()
        elif not was_enabled and new_enabled:
            # OFF→ON は TargetTracker を作り直し、直近の結果・猶予も初期化する
            # （OFF の間に時間が空くため）。_auto_select・_auto_selected は触らない。
            # ON 化では再計算しない: 実際の検出は新しい候補が届いた時点で反映する。
            self._tracker = TargetTracker(
                TrackerParams(select_tol_m=self._match_tol_m))
            self._last_result_visible = False
            self._last_result_index = -1
            self._last_visible_t = None
            self._candidates_odom = []
            self._candidates_tf_ok = False
            self._lost_grace = LostGraceState()

    # ── 再計算・再 publish ───────────────────────────────
    def _recompute_and_publish(self):
        now_ms = self._now_ms()
        self._disabled = not self._tracker_enabled

        # 自動選択: 候補がちょうど1つ・対象を持っていないときだけ。
        # OFF 中は実施しない（状態も進めない）。選べたら set_target と同じ道を通す。
        if not self._disabled:
            # 対象を持っている間は、見えていなくても自動選択しない（本人が抜けた隙に
            # 1 つだけ残った誤検知を対象にしないため）。
            already_selected = self._tracker.has_target or self._auto_selected
            if already_selected:
                self._auto_select.single_since_ms = None   # 外れたら数え直す
            prev_single = self._auto_select.single_since_ms
            prev_fired = self._auto_select.fired
            state, idx = auto_select_step(
                self._auto_select, len(self._candidates), now_ms,
                int(self._auto_select_hold_s * 1000), already_selected)
            self._auto_select = state
            if idx >= 0:
                ok, problem = self._select_candidate_state(idx, True)
                if ok:
                    self._selected_index = idx
                    self.get_logger().info(
                        f'自動選択: 候補1つが {self._auto_select_hold_s}s 継続 '
                        f'→ 候補 {idx} を選択')
                    self._emit_event('evt.auto_selected', json.dumps({'index': idx}))
                else:
                    # 選べなかった周期は発火を消費せず、次の周期でやり直せるようにする。
                    self._auto_select = AutoSelectState(prev_single, prev_fired)
                    self.get_logger().warn(
                        f'自動選択: 候補 {idx} を選べない（{problem}）')

        # コアの結果（直近の visible）から判定する。コアを進めない再計算でも
        # 直近の結果をそのまま使う。
        if self._last_result_visible:
            decision = BridgeDecision(
                is_lost=False, lost_reason="", confidence=TRACKED_CONFIDENCE)
        else:
            decision = BridgeDecision(
                is_lost=True, lost_reason="DETECTION_LOST", confidence=0.0)
        # brief-onsite-ux2 F-4: 猶予（デバウンス）。脚検出が歩行中に一瞬抜けた
        # だけの is_lost=True を tracker_lost_grace_ms の間は隠す（点滅対策）。
        # evt.target_lost は下の edge 検出がこの masked な is_lost しか見ないため、
        # 猶予中に一度も発行されない（復帰時にイベントを出さない、を自動的に満たす）。
        self._lost_grace, decision = apply_lost_grace(
            self._lost_grace, decision, now_ms, self._lost_grace_ms)
        # brief-tracker-default-off §3.3: OFF 中は検出状態を強制 lost にする。
        decision = apply_disabled(decision, self._tracker_enabled)
        is_lost = decision.is_lost
        lost_reason = decision.lost_reason

        # 選択中 index: 「今回 visible で、is_lost でない」ときのコアの index。
        visible_now = (self._last_result_visible
                       and self._last_result_index >= 0
                       and not is_lost)
        self._selected_index = self._last_result_index if visible_now else -1
        if visible_now and self._last_result_index < len(self._candidates):
            self._last_position = self._candidates[self._last_result_index]

        # evt.target_lost の edge 検出（連続 lost では出し続けない）。
        # brief-tracker-default-off §3.3: OFF 化で is_lost が False→True に
        # 切り替わっても意図的な停止なので evt.target_lost は出さない。
        if (not self._disabled and self._prev_lost is not None
                and is_lost and not self._prev_lost):
            self._emit_event('evt.target_lost')
        self._prev_lost = is_lost

        stamp = (self._last_stamp if self._last_stamp is not None
                 else self.get_clock().now().to_msg())

        # /person/targets を publish（OFF 中は候補を出さない）
        targets = PersonTargets()
        targets.header.stamp = stamp
        targets.header.frame_id = 'base_link'
        if not self._disabled:
            for (cx, cy) in self._candidates:
                p = Point()
                p.x = cx
                p.y = cy
                targets.candidates.append(p)
        targets.selected_index = -1 if self._disabled else self._selected_index
        targets.confidence = decision.confidence
        targets.is_lost = is_lost
        targets.lost_reason = lost_reason
        self._pub_targets.publish(targets)

        # /person/status は後方互換のため従来どおり（position は visible のとき
        # コアの index の候補の座標、見えない間は最後の値）。
        out = PersonStatus()
        out.header.stamp = stamp
        out.header.frame_id = 'base_link'
        out.position.x = self._last_position[0]
        out.position.y = self._last_position[1]
        out.position.z = 0.0
        out.confidence = decision.confidence
        out.is_lost = decision.is_lost
        out.lost_reason = decision.lost_reason
        self._pub_status.publish(out)

    # ── 対象の選択 ───────────────────────────────────────
    def _candidates_ready_problem(self) -> str:
        if (self._candidates_rx_ms is None
                or self._now_ms() - self._candidates_rx_ms > self._target_stale_ms):
            return 'stale'
        if not self._candidates_tf_ok:
            return 'tf'
        return ''

    def _select_problem(self, idx: int) -> str:
        problem = self._candidates_ready_problem()
        if problem:
            return problem
        if (idx < 0 or idx >= len(self._candidates)
                or idx >= len(self._candidates_odom)):
            return 'range'
        return ''

    def _select_candidate_state(self, idx: int, auto_selected: bool):
        """直近の候補から idx の人の odom 座標で tracker.select し、状態を更新する。"""
        problem = self._select_problem(idx)
        if problem:
            return False, problem
        x, y = self._candidates_odom[idx]
        if not (math.isfinite(x) and math.isfinite(y)):
            return False, 'invalid'
        if not self._tracker.select((x, y)):
            return False, 'select'
        self._auto_selected = auto_selected
        self._lost_grace = LostGraceState()
        self._last_result_visible = True
        self._last_result_index = idx
        if self._candidates_t_s is not None:
            self._last_visible_t = self._candidates_t_s
        return True, ''

    def _select_and_publish(self, idx: int, auto_selected: bool, where: str) -> bool:
        ok, problem = self._select_candidate_state(idx, auto_selected)
        if not ok:
            self.get_logger().warn(
                f'set_target: 候補 {idx} を選べない（{problem}） {where}')
            return False
        # 選んだ候補がいま見えているものとして直近の結果を更新してすぐ publish する。
        self._recompute_and_publish()
        return True

    # ── /system/effect ───────────────────────────────────
    def _on_effect(self, msg: StateEffect):
        if msg.dest != 'person_tracker':
            return
        # brief-tracker-default-off §3.3: OFF 中は選択系の effect を無視する。
        if self._disabled:
            self.get_logger().debug(
                f'人物検出 OFF 中のため effect {msg.name} を無視 (dest={msg.dest})')
            return
        if msg.name == 'set_target':
            try:
                request = parse_target_request(json.loads(msg.args_json or '{}'))
            except ValueError:
                request = None
            if request is None:
                self.get_logger().warn(
                    f'set_target: args_json 解釈不能 ({msg.args_json!r}) スキップ')
                return
            kind, value = request
            if kind == 'index':
                self.get_logger().info(f'set_target: 候補 index={value} を選ぶ')
                self._select_by_index(value)
            else:
                self._select_at(value)
        elif msg.name == 'clear_selection':
            self.get_logger().info('clear_selection: 対象を外す')
            self._tracker.clear()
            self._lost_grace = LostGraceState()
            self._auto_selected = False
            self._last_result_visible = False
            self._last_result_index = -1
            # この操作では evt.target_lost を出さない（edge 検出を通さない）。
            self._prev_lost = True
            self._recompute_and_publish()
        else:
            self.get_logger().debug(f'effect {msg.name} は未処理 (dest={msg.dest})')

    def _select_by_index(self, index: int):
        where = f'index={index}'
        problem = self._candidates_ready_problem()
        if problem == 'stale':
            self.get_logger().warn(
                f'set_target: 候補の一覧が古いので選ばない {where}')
            return
        if problem == 'tf':
            self.get_logger().warn(
                f'set_target: 直近の周期で TF が取れなかったので選ばない {where}')
            return
        if index < 0 or index >= len(self._candidates):
            self.get_logger().warn(
                f'set_target: 候補の番号が範囲外なので選ばない {where}')
            return
        self._select_and_publish(index, False, where)

    def _select_at(self, xy):
        """押した位置にいる人を選ぶ。決められないときは何も選ばない。"""
        where = f'({xy[0]:.2f}, {xy[1]:.2f})'
        problem = self._candidates_ready_problem()
        if problem == 'stale':
            self.get_logger().warn(
                f'set_target: 候補の一覧が古いので選ばない 位置={where}')
            return
        if problem == 'tf':
            self.get_logger().warn(
                f'set_target: 直近の周期で TF が取れなかったので選ばない 位置={where}')
            return
        idx = select_by_position(self._candidates, xy, self._match_tol_m)
        if idx < 0:
            why = '近くに 2 人以上いる' if idx == SELECT_AMBIGUOUS else 'その位置に誰もいない'
            self.get_logger().warn(f'set_target: {why}ので選ばない 位置={where}')
            return
        self._select_and_publish(idx, False, f'位置={where}')

    # ── /system/event ────────────────────────────────────
    def _emit_event(self, event: str, arg_json: str = "{}"):
        ev = StateEvent()
        ev.header.stamp = self.get_clock().now().to_msg()
        ev.event = event
        ev.source_node = 'person_tracker_bridge'
        ev.arg_json = arg_json
        self._pub_event.publish(ev)
        self.get_logger().info(f'/system/event 発行: {event} {arg_json}')


def main(args=None):
    rclpy.init(args=args)
    node = PersonTrackerBridge()
    executor = MultiThreadedExecutor(num_threads=4)
    executor.add_node(node)
    try:
        executor.spin()
    except KeyboardInterrupt:
        pass
    finally:
        executor.shutdown()
        node.destroy_node()
        if rclpy.ok():  # SIGTERM 時は既定シグナルハンドラが context を落としている
            rclpy.shutdown()


if __name__ == '__main__':
    main()
