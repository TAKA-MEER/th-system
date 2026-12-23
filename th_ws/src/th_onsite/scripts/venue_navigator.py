#!/usr/bin/env python3
# ============================================================
# venue_navigator — 試験場内 盤前移動・向き合わせ (WP-ONSITE-02)
# ============================================================
# PANEL_NAV / SUMMON の NAV → ALIGN → AT_PANEL を配線する。
# - NAV: Nav2 の ComputePathToPose → FollowPath（経路を1回計算してキャッシュ。
#   高水準アクションは使わない＝自動リプラン禁止・Spec-onsite §6）。
#   到着（result SUCCEEDED または xy が arrival_xy_tol_m 以内）で evt.arrived。
#   ABORTED/CANCELED → evt.blocked。BLOCKED 中の自動再試行は保持した経路の
#   残りの再送だけ（再計算しない。SG-A15・Spec-onsite §2.1/§6）。
#   再送した FollowPath が受け付けられ走行中なのを次の周期で観測したら
#   evt.unblocked（＝決めた経路が通れた）。別ルートは ui.reroute → replan の
#   ときだけ計算する。最初の計画が失敗した（キャッシュ無し）ときの経路探しの
#   再試行は残す（WS-9AK の再発防止）。
# - cancel/resume_follow_path: 経路キャッシュを再送。replan だけ取り直し。
# - change_goal（SM-3.1.2-164）: BLOCKED の間に選んだ行き先へ入れ替える。
#   BLOCKED の select_pin は仮に置くだけで、この effect で確定する。
# - PAUSE に入ったら FollowPath を取り消して止まる（SG-A1。C-01/C-03 の共通行や
#   BLOCKED からの ui.stop には cancel_follow_path が無いが、共通行に足すと
#   PREP の地図作成中のジョグ（状態を保つだけ・復帰の遷移が無い）まで取り消して
#   戻る動作が詰むため、PAUSE 状態を見て取り消す。PREP/RETURN だけは PAUSE を
#   持つ（SG-A7）ので PREP/PAUSE でも取り消す）。再開までは動かない。
#   再開は残りの再送（再計算しない）。
# - ALIGN: /cmd_vel_behavior で超信地旋回。収束で Twist() を出して evt.align_done。
#
# 純コア (venue_nav_core) に旋回誤差・旋回指令・到着判定を寄せる。
import json
import math
import time
from collections import deque

import rclpy
from rclpy.action import ActionClient
from rclpy.callback_groups import (MutuallyExclusiveCallbackGroup,
                                   ReentrantCallbackGroup)
from rclpy.executors import MultiThreadedExecutor
from rclpy.node import Node
from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
                       QoSReliabilityPolicy)

import tf2_ros

from geometry_msgs.msg import PoseStamped, Twist
from std_msgs.msg import String
from nav2_msgs.action import ComputePathToPose, FollowPath
from nav2_msgs.srv import ClearEntireCostmap
from nav_msgs.msg import OccupancyGrid, Path
from rcl_interfaces.msg import Log
from th_system_msgs.msg import (MapSessionStatus, PanelArrival, PinList,
                                StateEffect, StateEvent, SystemState)
from th_system_msgs.srv import GoToPanel

from th_onsite.venue_nav_core import (
    COSTMAP_STALE_S, PATH_AHEAD_CHECK_M, VenueNavParams, align_cmd_wz, arrived,
    lethal_in_circle, path_start_bearing_rad,
    VENUE_NOT_LOADED_MESSAGE, find_home_goal, path_ahead_clear,
    path_ahead_clear_detail, path_ahead_has_unknown,
    is_map_hole, path_ahead_has_unknown_detail, path_footprint_collision,
    ring_allows_direction,
    select_pin_allowed,
    select_pin_reject_message, published_panel_goal, success_is_plausible,
    should_unblock_for_arrival, trail_cells_for_footprint,
    venue_blocks_autonomy,
    GOAL_KIND_MODE, GOTO_BLOCKED_MODES, is_same_destination, proposed_goal_for,
    reroute_failed, select_pin_is_tentative,
)


def _yaw_from_quat(q) -> float:
    """クォータニオン (w,x,y,z フィールドを持つ) から yaw [rad] を返す。"""
    return math.atan2(
        2.0 * (q.w * q.z + q.x * q.y),
        1.0 - 2.0 * (q.y * q.y + q.z * q.z))


class _GridView:
    """OccupancyGrid を純コア（path_ahead_clear）が読む形にする薄いラッパ。"""

    def __init__(self, msg):
        info = msg.info
        self.width = int(info.width)
        self.height = int(info.height)
        self.resolution = float(info.resolution)
        self.origin_x = float(info.origin.position.x)
        self.origin_y = float(info.origin.position.y)
        self.data = msg.data


class VenueNavigator(Node):
    # このノードが駆動対象とするモード（NAV で走り、必要なら ALIGN）
    # 8-g P5b: 自律測定（AUTO_MEASURE）の NAV・ALIGN・BLOCKED も同じ駆動系
    # （目的地は effect measure_goal から取る。会場地図の検査は見ない。
    # 手前 1.5 m の未知セルの検査だけ AUTO_MEASURE に足す）。
    _NAV_MODES = ('PANEL_NAV', 'SUMMON', 'HOME_NAV', 'AUTO_MEASURE')
    # TF 停滞検知の「/tf が新しい」判定の幅（age = 現在 - map->odom の stamp）。
    # 実機の slam_toolbox は未来 stamp（+0.65 s 前後）を出すので未来側を許す。
    _TF_FUTURE_TOL_S = 2.0
    _TF_STALE_S = 5.0

    def _recovery_eligible(self):
        """WS-9AK(2026-09-11): _blocked_recheck（再探索ループ）の対象判定。
        _is_nav_state() とは意味が違う ── PANEL_NAV/SUMMON/HOME_NAV は
        state に関わらず対象（`state=='BLOCKED'` のときにこそ効く必要が
        あるのに、WS-9AH で誤って _is_nav_state()（state=='NAV' 限定）を
        流用してしまい、FSM が実際に BLOCKED を publish した瞬間に再探索が
        止まる回帰を起こした。実機で「途中で止まったまま。経路は物理的に
        空いている」で発覚）。PREP だけ state=='RETURN' に絞る（PREP には
        BLOCKED という FSM 状態が無いので、`_blocked` フラグの間ずっと
        state は RETURN のまま）。"""
        if self._mode in self._NAV_MODES:
            return True
        if self._mode == 'PREP':
            return self._state == 'RETURN'
        return False

    def _is_nav_state(self, mode=None, state=None):
        """WS-9AG(2026-09-11): 「今 compute/follow を回す対象か」を一箇所に
        集約する。PANEL_NAV/SUMMON/HOME_NAV は state=='NAV'、PREP は
        state=='RETURN'（1 ボタンで待機場所へ。Spec-onsite.md §2.1「自己位置
        推定して戻る」）。PREP の RETURN は HOME_NAV と同じく ALIGN を持たない
        一番単純な形（到着だけで完結）。PREP の他状態（MAPPING/REGISTER/
        EDIT/SAVED）や BLOCKED（PREP には無い）はここに含めない。"""
        mode = self._mode if mode is None else mode
        state = self._state if state is None else state
        if mode in self._NAV_MODES:
            return state == 'NAV'
        if mode == 'PREP':
            return state == 'RETURN'
        return False

    def __init__(self):
        super().__init__('venue_navigator')

        # ── パラメータ ──────────────────────────────────────
        # W-13 解除: 挙動値（向き合わせ・到着判定・再確認周期）は registry.yaml 駆動。
        # launch が渡す生成 yaml が上書きし、そちらが正になる。既定値は
        # 起動単体のフォールバックとして残す。
        # 移さないもの: map_frame/base_frame（フレーム名）。
        # 調整値ではなく配線設定のため registry の対象外
        # （th_config_manager/tunable_targets.py と同じ考え方）。
        self.declare_parameter('align_tolerance_rad', 0.09)
        self.declare_parameter('align_kp', 1.2)
        self.declare_parameter('align_w_max_rps', 0.6)
        # Spec-onsite §6.2.1（2026-11-10）: 回すときはモーターの不感帯より上の速さで回す。
        # registry の turn_in_place_w_min_rps。calib_runner と同じ値を使う。
        self.declare_parameter('turn_in_place_w_min_rps', 0.40)
        self.declare_parameter('blocked_recheck_period_s', 2.0)
        # WS-9AJ(2026-09-11): nav2_params.yaml の xy_goal_tolerance（0.25→0.12）
        # と整合を取る。これは follow_path の result を取りこぼした場合の
        # 到着フォールバックなので、緩いままだと精度改善が骨抜きになる。
        # SG-B15(2026-10-08): registry の arrival_xy_tol_m（0.12）と同値。
        # 生成 yaml が正で、ここは起動単体のフォールバック。
        self.declare_parameter('arrival_xy_tol_m', 0.12)
        self.declare_parameter('map_frame', 'map')
        self.declare_parameter('base_frame', 'base_link')
        # Nav2 TF 停滞の検知（2026-10-10 実機。記録だけ・動作は変えない）。
        # controller_server が map→odom の変換に繰り返し失敗すると
        # follow_path が約 10 秒ごとに打ち切られ（`Failed to make progress`）、
        # 再送を繰り返しても回復しない。主信号は自分で見ているもの：
        # follow_path の打ち切り（自分で cancel したものを除く）が N 回連続し、
        # そのあいだ機体の map 位置が M m 以上進んでいない（A）。
        # 補助に /rosout の controller_server の `Failed to make progress`
        # （B。ノード名付きのログなので /rosout に届く）を併用し、両方で発火。
        # 旧版は /rosout の `Transform data too old`（tf_help ロガー）を見て
        # いたが、ノードに紐づかないロガーは /rosout に流れないため実機で
        # 発火しなかった（2026-10-10 夕。検知の取りこぼし）。
        # 検知の調整値であり走行の挙動値ではないので registry の対象外。
        self.declare_parameter('nav_stall_abort_count', 3)
        self.declare_parameter('nav_stall_move_tol_m', 0.20)
        self.declare_parameter('nav_stall_progress_window_s', 120.0)
        # Spec-onsite §6.3(2026-10-13 実機): Nav2 が「前方に衝突」で連続して打ち切る
        # ときの走り直し間隔。基準は blocked_recheck_period_s、打ち切りのたびに
        # factor 倍して max で頭打ち（2→4→8→10 秒）。registry の値。
        self.declare_parameter('collision_retry_factor', 2.0)
        self.declare_parameter('collision_retry_max_s', 10.0)
        # Spec-onsite §6.1.1(2026-10-22): 引いた経路を機体の形（0.55 m 角）で検査する。
        # 既定 True。False は試験専用（経路の検査と無関係な既存の launch_testing が、
        # 障害物を経路の上に置いたまま走り出しを見るため）。実機では触らない。
        self.declare_parameter('path_footprint_check', True)
        # 8-g P8（§6.9）: 着く所の確認（目的地からこの半径の円の中の致死セル）。
        # registry の corner_clear_radius_m（生成 yaml が渡す。
        self.declare_parameter('corner_clear_radius_m', 0.689)
        self._corner_radius_m = float(
            self.get_parameter('corner_clear_radius_m').value)

        self._params = VenueNavParams(
            align_tolerance_rad=float(self.get_parameter('align_tolerance_rad').value),
            align_kp=float(self.get_parameter('align_kp').value),
            align_w_max_rps=float(self.get_parameter('align_w_max_rps').value),
            turn_in_place_w_min_rps=float(
                self.get_parameter('turn_in_place_w_min_rps').value),
            blocked_recheck_period_s=float(
                self.get_parameter('blocked_recheck_period_s').value),
            arrival_xy_tol_m=float(self.get_parameter('arrival_xy_tol_m').value),
        )
        if self._params.turn_in_place_w_min_rps > self._params.align_w_max_rps:
            self.get_logger().warn(
                'turn_in_place_w_min_rps'
                f'（{self._params.turn_in_place_w_min_rps}）が'
                f' align_w_max_rps（{self._params.align_w_max_rps}）より大きい。'
                '下限を上限まで下げて向き合わせする（黙って逆転させない）')
        self._map_frame = self.get_parameter('map_frame').value
        self._base_frame = self.get_parameter('base_frame').value
        self._tf_stall_aborts = int(
            self.get_parameter('nav_stall_abort_count').value)
        self._tf_stall_move_tol_m = float(
            self.get_parameter('nav_stall_move_tol_m').value)
        self._tf_stall_progress_window_s = float(
            self.get_parameter('nav_stall_progress_window_s').value)
        self._footprint_check = bool(
            self.get_parameter('path_footprint_check').value)
        # venue_navigator の他の挙動値と同じく起動時の生成 yaml が正。
        self._collision_retry_factor = max(
            1.0, float(self.get_parameter('collision_retry_factor').value))
        self._collision_retry_max_s = float(
            self.get_parameter('collision_retry_max_s').value)

        # ── 状態 ────────────────────────────────────────────
        self._mode = ""            # /system/state の mode（PANEL_NAV / SUMMON を対象）
        self._state = ""           # /system/state の state
        self._prev_key = None      # (mode, state) 遷移検出用
        self._pins = []            # /onsite/pins の保持
        self._pending_goal = None  # select_pin で保留した PIN goal (dict)
        # SM-3.1.2-164: 塞がれて待つ間に選んだ仮の行き先。ui.goto が通る
        # （effect change_goal）まで _pending_goal は変えない。
        self._proposed_goal = None
        self._proposed_at = 0.0
        # 行き先の世代。入れ替えで増やし、前の行き先の遅れた返事を捨てる。
        self._epoch = 0
        # state_manager の通番（change_goal／replan の args）。evt.blocked／
        # unblocked に付けて返し、前の行き先の事象を state_manager が捨てる。
        self._goal_seq = 0
        # 「別の道を探す」のあと走り出せたかの判定（SM-3.1.2-060）。
        self._reroute_pending = False
        self._follow_accepted_at = None
        # F-67: /onsite/panel_goal に最後に出した行き先（純関数の戻り値）。
        # 起動直後は未送信を表す番兵にし、起動時に「行き先なし」を1回出す。
        self._published_panel_goal = object()
        # 8-g P5b: 自律測定の目的地（effect measure_goal から。dict {x, y, yaw}）。
        self._measure_goal = None
        self._summon_goal = None   # /onsite/summon_goal の最新 (PoseStamped)
        self._venue_mode = ""      # /map_session/status(VENUE) の mode。未受信は ""
        self._map_instance_id = ""  # 地図の世代（通った跡の捨て契機）
        self._robot_updated_at = None  # _robot を最後に TF から更新できた時刻（self._now()）
        self._robot = None         # (x, y, yaw) 最新（TF map->base_link。到着判定/ALIGN は map 系で行う）
        self._path = None          # compute_path_to_pose のキャッシュ (nav_msgs/Path)
        self._arrived_latched = False
        self._align_latched = False
        # WS-9AI(2026-09-11): HOME_NAV/PREP には ALIGN という FSM 状態を足さず、
        # venue_navigator 内部だけで到着後の向き合わせを挟む（evt.arrived を
        # 出す前に align_cmd_wz でその場旋回する）。PANEL_NAV/SUMMON は
        # 既存の ALIGN 状態を使うのでこのフラグの対象外。
        self._final_aligning = False
        self._spurious_timer = None
        self._follow_goal_handle = None
        # 自分が cancel した goal かを「通番の集合」で区別する。bool 1 個では
        # 取り消し結果の到着前に次の送信が走ると印を消してしまい、古い結果を
        # 他人分と誤判定する（再開直後の resume 送信が pause 取り消しの印を
        # 消して偽の evt.blocked → BLOCKED → 再探索の往復。2026-10-01 実測）。
        # 通番は単調増加で使い回さないため、古い印が未来の結果を誤って抑える
        # ことはない。印は対応する結果の到着で消費する。
        self._follow_seq = 0
        self._handle_seq = None
        self._cancel_seqs = set()
        # 不具合 A 対策 (2026-10-01): send_goal_async → accept 判明の窓では
        # handle が無いため cancel が空振りし、受け付け後に走行が続く。
        # 送出中かを _follow_send_in_flight で表し、窓の中で取り消しを求め
        # られたことを _cancel_before_accept に記録して、accept 時点で即座に
        # cancel する（その結果は _cancel_seqs に積んで evt.blocked を出さ
        # ない）。compute 中の取り消しは対象外（送出自体がまだ無い）。
        self._follow_send_in_flight = False
        self._cancel_before_accept = False
        self._blocked = False            # BLOCKED 相当の内部状態
        self._unblocking = False         # 再探索成功で evt.unblocked を出す予約
        self._recheck_timer = None
        # 2026-09-10 実機バグ対策（venue-navigator-blocked-bugs）:
        # compute→follow の連鎖が in-flight か / blocked 再探索が in-flight か /
        # 到着処理を FSM に投げて NAV への復帰待ちか。取りこぼしに備え _started_at で
        # 10s の stale-escape を持つ。
        self._nav_chain_active = False
        self._nav_chain_started_at = 0.0
        self._recheck_in_flight = False
        self._recheck_started_at = 0.0
        self._arrival_pending = False
        # costmap クリア連鎖の締め切り（0.0 = in-flight でない）。サービスが
        # advertise されているのに応答しない（nav2 再起動中など）と done コール
        # バックが永久に来ず _recheck_in_flight が 10s 張り付くため、2s で
        # クリアを諦めて再計算へ進む。
        self._clear_deadline = 0.0
        # WS-9AC(2026-09-11): 幽霊マーク一掃は BLOCKED 突入ごとに 1 回だけ。
        # 毎周期クリアすると今まさに目の前にある本物の障害物マークまで消して
        # しまい、クリア直後の compute がすり抜けて FollowPath 側で ABORT する
        # 往復を招く（Spec-onsite.md §6.1）。
        self._cleared_this_episode = False
        # Spec-onsite §6.3(2026-10-12): 塞がれた経路は、経路の先が空くまで走り直さない。
        # 障害物マップ（/global_costmap/costmap）の最新と受信時刻、コストマップ消去が
        # 終わった時刻（消去後に障害物が再び記録されるのを待つ起点。0.0 = 未消去）、
        # 警告ログを episode に 1 回に絞る印。
        self._costmap = None
        self._costmap_rx_at = None
        # 8-g P5b: 自律測定の手前検査用の /map（OccupancyGrid）の最新と受信時刻。
        self._map_grid = None
        self._map_grid_rx_at = None
        # 8-g P8（§6.9）: 二段の円の確認（/measure/corner_status の最新 JSON と
        # 受信時刻）と通った跡（map 座標で量子化したセルの集合）。跡は
        # AUTO_MEASURE を出たとき・地図の世代（instance_id）が変わったときに捨てる。
        self._corner_status = None
        self._corner_status_rx_at = None
        self._trail = set()
        self._trail_instance_id = ""
        self._clear_done_at = 0.0
        self._costmap_warned = False
        # 8-g P9（fk 申し送り 30。§6.9「塞がりの記録」）: _path_ahead_status の
        # 直近の判定の詳細（種類・最初の標本・使った格子）と、BLOCKED の間の
        # ログの重複抑制の鍵（判定の種類とマスが変わったときだけ出し直す）。
        self._path_ahead_detail = None
        self._blocked_log_key = None
        # 起動前確認（着く所／走り出す向き）の warn の重複抑制の鍵: 判定の
        # 理由が変わったとき（初めてと、変わったとき）だけ出す。
        self._check_warn_reason = None
        # Nav2 TF 停滞の検知用。打ち切り回数と最初の打ち切り時の機体位置
        # （錨。ここから動かなければ停滞）、controller の progress 失敗
        # （/rosout）の受信時刻の列と、episode ごとの発火ラッチ。
        self._stall_aborts = 0
        self._stall_anchor_xy = None
        self._progress_times = deque()
        self._nav_tf_stall_latched = False
        # 衝突による打ち切り（controller_server の /rosout `collision ahead`）。
        # FollowPath(Humble) の結果には理由が無いので、ログの到着時刻を覚え、
        # 直後の打ち切りに 1 回だけ紐づける。連続数・錨・次に送ってよい時刻は
        # 走り直しの間隔延長（Spec-onsite §6.3）用。
        self._collision_log_at = None
        self._collision_streak = 0
        self._collision_anchor_xy = None
        self._resend_not_before = 0.0

        # ── QoS ─────────────────────────────────────────────
        effect_qos = QoSProfile(depth=10, reliability=QoSReliabilityPolicy.RELIABLE,
                                history=QoSHistoryPolicy.KEEP_LAST)
        event_qos = QoSProfile(depth=10, reliability=QoSReliabilityPolicy.RELIABLE,
                               history=QoSHistoryPolicy.KEEP_LAST)
        state_qos = QoSProfile(depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
                               durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
                               history=QoSHistoryPolicy.KEEP_LAST)
        cmd_qos = QoSProfile(depth=10, reliability=QoSReliabilityPolicy.RELIABLE,
                             history=QoSHistoryPolicy.KEEP_LAST)

        sub_cbg = ReentrantCallbackGroup()
        self._state_cbg = ReentrantCallbackGroup()
        # 2026-09-10: タイマがアクション結果コールバックに starve されないよう分離する
        # （旧版は全部ノード既定の MutuallyExclusive グループで、コールバック内の
        # 同期 wait_for_server が _blocked_recheck を止めていた）。
        self._align_cbg = MutuallyExclusiveCallbackGroup()
        self._recheck_cbg = MutuallyExclusiveCallbackGroup()
        self._action_cbg = ReentrantCallbackGroup()
        self._clear_cbg = MutuallyExclusiveCallbackGroup()

        # ── Subscribers ─────────────────────────────────────
        self.create_subscription(SystemState, '/system/state', self._on_state,
                                 state_qos, callback_group=self._state_cbg)
        self.create_subscription(StateEffect, '/system/effect', self._on_effect,
                                 effect_qos, callback_group=sub_cbg)
        # SM-3.1.2-119: 会場地図を持つか（slam_control が latched で出す）。
        self.create_subscription(MapSessionStatus, '/map_session/status',
                                 self._on_map_session, state_qos,
                                 callback_group=sub_cbg)
        self.create_subscription(PinList, '/onsite/pins', self._on_pins,
                                 state_qos, callback_group=sub_cbg)
        self.create_subscription(PoseStamped, '/onsite/summon_goal', self._on_summon,
                                 state_qos, callback_group=sub_cbg)
        # Nav2 TF 停滞の検知（記録だけ）。/rosout は VOLATILE 購読にする
        # （rcl の発行側が TRANSIENT_LOCAL でも VOLATILE でも合うよう）。
        rosout_qos = QoSProfile(depth=100,
                                reliability=QoSReliabilityPolicy.RELIABLE,
                                durability=QoSDurabilityPolicy.VOLATILE,
                                history=QoSHistoryPolicy.KEEP_LAST)
        self.create_subscription(Log, '/rosout', self._on_rosout,
                                 rosout_qos, callback_group=sub_cbg)
        # 障害物マップ。Nav2(Humble) の costmap 発行側は RELIABLE + TRANSIENT_LOCAL
        # （実機と同じイメージで `ros2 topic info -v` により確認 2026-10-12）。
        # 発行側と同じにする（BEST_EFFORT だと RELIABLE 発行側と合わず 1 件も届かない）。
        costmap_qos = QoSProfile(depth=1,
                                 reliability=QoSReliabilityPolicy.RELIABLE,
                                 durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
                                 history=QoSHistoryPolicy.KEEP_LAST)
        self.create_subscription(OccupancyGrid, '/global_costmap/costmap',
                                 self._on_costmap, costmap_qos,
                                 callback_group=sub_cbg)
        # 8-g P5b: 自律測定の手前 1.5 m の検査（/map のセルが不明なら通れない）。
        # /map は transient_local, depth 1（names §6.5）。
        self.create_subscription(OccupancyGrid, '/map',
                                 self._on_map_grid, costmap_qos,
                                 callback_group=sub_cbg)
        # 8-g P8: 二段の円の確認（走り出す向きの判定用。
        # measure_clearance が 5 Hz で出す。1 秒届かなければ塞がり扱い）。
        # 発行側（measure_clearance）は RELIABLE・VOLATILE なので同じにする
        # （state_manager の購読と同じ。TRANSIENT_LOCAL だと届かない）。
        corner_qos = QoSProfile(depth=10,
                                reliability=QoSReliabilityPolicy.RELIABLE,
                                history=QoSHistoryPolicy.KEEP_LAST)
        self.create_subscription(String, '/measure/corner_status',
                                 self._on_corner_status, corner_qos,
                                 callback_group=sub_cbg)

        # ロボット姿勢は TF map->base_link で取る（経路・ピンは map 系。odom 系だと
        # map->odom ぶんずれる。pin_registrar._map_pose と同じ非ブロッキング取得）。
        self._tf_buffer = tf2_ros.Buffer()
        self._tf_listener = tf2_ros.TransformListener(self._tf_buffer, self)

        # ── Publishers ──────────────────────────────────────
        self._pub_event = self.create_publisher(
            StateEvent, '/system/event', event_qos)
        # F-67: 盤へ（PANEL_NAV）で選んだ行き先を外から読めるようにする。
        # 型は既存の PanelArrival を流用し、後から繋いだ購読者が直前の値を
        # 取れるよう reliable・transient_local・depth 1。行き先なしは panel_id=''。
        panel_goal_qos = QoSProfile(
            depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
            durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
            history=QoSHistoryPolicy.KEEP_LAST)
        self._pub_panel_goal = self.create_publisher(
            PanelArrival, '/onsite/panel_goal', panel_goal_qos)
        # 起動時に「行き先なし」を1回出しておく（購読者が「まだ何も無い」と分かる）。
        self._publish_panel_goal_if_changed()
        self._pub_cmd_behavior = self.create_publisher(
            Twist, '/cmd_vel_behavior', cmd_qos)

        # ── Services ────────────────────────────────────────
        self.create_service(GoToPanel, '/onsite/select_pin', self._on_select_pin,
                            callback_group=sub_cbg)

        # ── Nav2 Action Clients ─────────────────────────────
        self._compute_client = ActionClient(
            self, ComputePathToPose, 'compute_path_to_pose',
            callback_group=self._action_cbg)
        self._follow_client = ActionClient(
            self, FollowPath, 'follow_path', callback_group=self._action_cbg)

        # ── costmap クリア（blocked 再探索の前に残留マークを消す）──
        self._clear_global_cli = self.create_client(
            ClearEntireCostmap, '/global_costmap/clear_entirely_global_costmap',
            callback_group=self._clear_cbg)
        self._clear_local_cli = self.create_client(
            ClearEntireCostmap, '/local_costmap/clear_entirely_local_costmap',
            callback_group=self._clear_cbg)

        # ── ALIGN 20Hz タイマ ───────────────────────────────
        self.create_timer(1.0 / 20.0, self._align_timer,
                          callback_group=self._align_cbg)

        # 走行中の経路の先の周期確認（Spec-onsite §6.3）
        self._proactive_blocked_count = 0
        self._proactive_cbg = MutuallyExclusiveCallbackGroup()
        self.create_timer(self._PROACTIVE_PERIOD_S,
                          self._proactive_block_check,
                          callback_group=self._proactive_cbg)

        # blocked 再探索タイマ（BLOCKED に入ったときに開始）
        self.create_timer(self._params.blocked_recheck_period_s,
                          self._blocked_recheck,
                          callback_group=self._recheck_cbg)

        # 8-g P8（§6.9）: 通った跡の記録（約 5 Hz。AUTO_MEASURE の間だけ）。
        self._trail_cbg = MutuallyExclusiveCallbackGroup()
        self.create_timer(0.2, self._record_trail,
                          callback_group=self._trail_cbg)

        self.get_logger().info(
            'venue_navigator 起動 (mode を監視: PANEL_NAV/SUMMON/HOME_NAV)')

    # ── 便利ヘルパー ──────────────────────────────────────
    def _now(self) -> float:
        return self.get_clock().now().nanoseconds / 1e9

    def _publish_panel_goal_if_changed(self):
        """F-67: `/onsite/panel_goal` を、純関数の結果が変わったときだけ出す。

        行き先ありは panel_id と map 系の pose（yaw は四元数に直す）。
        行き先なしは panel_id=''・pose ゼロ（orientation は w=1）・frame_id='map'。
        """
        goal = published_panel_goal(self._mode, self._pending_goal)
        if goal == self._published_panel_goal:
            return
        self._published_panel_goal = goal
        msg = PanelArrival()
        msg.header.stamp = self.get_clock().now().to_msg()
        msg.header.frame_id = 'map'
        if goal is None:
            msg.panel_id = ''
            msg.pose.orientation.w = 1.0
        else:
            pin_id, x, y, yaw = goal
            msg.panel_id = pin_id
            msg.pose.position.x = x
            msg.pose.position.y = y
            msg.pose.orientation.z = math.sin(yaw / 2.0)
            msg.pose.orientation.w = math.cos(yaw / 2.0)
        self._pub_panel_goal.publish(msg)

    def _emit_event(self, event: str, arg_json: str = "{}"):
        ev = StateEvent()
        ev.header.stamp = self.get_clock().now().to_msg()
        ev.event = event
        ev.source_node = 'venue_navigator'
        if self._goal_seq and event in ('evt.blocked', 'evt.unblocked'):
            ev.arg_json = json.dumps(
                {**json.loads(arg_json), 'goal_seq': self._goal_seq})
        else:
            ev.arg_json = arg_json
        self._pub_event.publish(ev)
        self.get_logger().info(f'/system/event 発行: {event}')

    def _go_blocked(self, arg_json: str = "{}"):
        """BLOCKED に落ちる全経路の唯一の窓口。内部フラグを必ず整合させてから
        evt.blocked を出す。旧版は _follow_result_done でしか _blocked=True に
        ならず、経路計算失敗（no_server / not_accepted / compute_failed / no_goal）
        では立たなかったため _blocked_recheck の `if not self._blocked` で
        再試行が武装解除されていた（2026-09-10 実機）。"""
        # 8-g P9: 新しい BLOCKED の episode では記録の重複抑制を下ろす。
        if not self._blocked:
            self._blocked_log_key = None
            self._check_warn_reason = None
        if not self._blocked:
            self._cleared_this_episode = False
            self._clear_done_at = 0.0
            self._costmap_warned = False
        self._blocked = True
        self._unblocking = False
        self._nav_chain_active = False
        self._recheck_in_flight = False
        self._clear_deadline = 0.0
        # 8-g P9（§6.9「塞がりの記録」）: 自律測定で BLOCKED に入るとき、
        # 何で塞がりと判定したかを 1 行のログに出す（挙動は変えない）。
        try:
            _arg = json.loads(arg_json) if arg_json else {}
        except (ValueError, TypeError):
            _arg = {}
        _reason = _arg.get('reason') if isinstance(_arg, dict) else None
        if not _reason:
            _reason = 'follow_status' if isinstance(_arg, dict) and 'status' in _arg else 'unknown_reason'
        self._maybe_log_blocked(str(_reason), arg_json)
        # SM-3.1.2-060: 引き直したのに走り出せなければ、案内を 1 回だけ出させる。
        if self._reroute_pending:
            self._reroute_pending = False
            if reroute_failed(self._follow_accepted_at, self._now()):
                arg_json = json.dumps(
                    {**json.loads(arg_json or '{}'), 'reroute_failed': True})
        self._emit_event('evt.blocked', arg_json)

    # ── 8-g P9（§6.9「塞がりの記録」） ─────────────────────
    def _grid_info(self, msg, rx_at, label):
        """判定に使った格子（受信からの経過秒・原点・幅・高さ・解像度・
        header.stamp）。"""
        if msg is None:
            return {'label': label, 'age': None, 'origin': None,
                    'width': None, 'height': None, 'resolution': None,
                    'stamp': None}
        age = (self._now() - rx_at) if rx_at is not None else None
        info = msg.info
        stamp = msg.header.stamp
        return {'label': label, 'age': age,
                'origin': (float(info.origin.position.x),
                           float(info.origin.position.y)),
                'width': int(info.width), 'height': int(info.height),
                'resolution': float(info.resolution),
                'stamp': f'{int(stamp.sec)}.{int(stamp.nanosec):09d}'}

    def _stash_path_ahead(self, status, hit=None, grid=None,
                            running=False, trail_info=None):
        self._path_ahead_detail = {
            'status': status, 'hit': hit, 'grid': grid,
            'running': bool(running), 'trail_info': trail_info}

    def _first_lethal_in_goal_circle(self):
        """着く所の円の中で最初に見つかった致死セルの (x, y, 100)。無ければ None。"""
        goal = self._current_goal()
        cm = self._costmap
        if goal is None or cm is None:
            return None
        grid = _GridView(cm)
        gx, gy = float(goal['x']), float(goal['y'])
        r = float(self._corner_radius_m)
        for iy in range(grid.height):
            cy = grid.origin_y + (iy + 0.5) * grid.resolution
            for ix in range(grid.width):
                cx = grid.origin_x + (ix + 0.5) * grid.resolution
                if (cx - gx) ** 2 + (cy - gy) ** 2 <= r * r:
                    v = int(grid.data[iy * grid.width + ix])
                    if v >= 100:
                        return (cx, cy, v)
        return None

    @staticmethod
    def _fmt_pt(p):
        if p is None:
            return 'none'
        return f'({p[0]:.3f}, {p[1]:.3f})'

    def _maybe_log_blocked(self, reason: str, arg_json: str = "{}"):
        """§6.9「塞がりの記録」: 判定の種類・見ていた経路・機体の位置・判定した
        マスの座標と値・使った格子を 1 行で出す。判定の中身（種類とマス）が
        前と変わったときだけ出し直す（同じものを毎周期出さない）。
        AUTO_MEASURE のときだけ出す。挙動は変えない。"""
        if self._mode != 'AUTO_MEASURE':
            return
        kind = None
        hit = None
        grid = None
        running = False
        trail_info = None
        d = self._path_ahead_detail
        if reason in ('path_unknown', 'path_blocked', 'resume_path_blocked',
                      'path_ahead_blocked') and d is not None:
            # _path_ahead_status の種類を区別する: 'unknown'（/map か障害物
            # マップが無い・古い・座標系違い）／'blocked'（障害物のセル）／
            # 'unknown_cells'（不明のセル）。blocked_reason の値と区別の
            # 付け方は変えない（ここはログの種類だけ）。
            kind = d['status']
            hit = d['hit']
            grid = d['grid']
            running = bool(d.get('running', False))
            trail_info = d.get('trail_info')
            if kind == 'clear':
                kind = reason
        elif reason == 'goal_obstacle':
            kind = 'goal_obstacle'
            grid = self._grid_info(self._costmap, self._costmap_rx_at,
                                   '/global_costmap/costmap')
            hit = self._first_lethal_in_goal_circle()
        elif reason == 'footprint_collision':
            kind = 'footprint_collision'
            grid = self._grid_info(self._costmap, self._costmap_rx_at,
                                   '/global_costmap/costmap')
            try:
                a = json.loads(arg_json) if arg_json else {}
            except (ValueError, TypeError):
                a = {}
            if isinstance(a, dict) and 'x' in a and 'y' in a:
                hit = (float(a['x']), float(a['y']), int(a['value']))
        else:
            kind = reason
        key = (kind, hit[0] if hit else None, hit[1] if hit else None,
               hit[2] if hit else None, grid['label'] if grid else None)
        if key == self._blocked_log_key:
            return
        self._blocked_log_key = key
        # 見ていた経路と機体の位置。
        self._refresh_robot_pose()
        robot = self._robot
        path_xy = []
        if self._path is not None:
            path_xy = [(float(p.pose.position.x), float(p.pose.position.y))
                       for p in self._path.poses]
        nearest_idx = None
        nearest = None
        if path_xy and robot is not None:
            nearest_idx = min(range(len(path_xy)), key=lambda i: (
                (path_xy[i][0] - robot[0]) ** 2 + (path_xy[i][1] - robot[1]) ** 2))
            nearest = path_xy[nearest_idx]
        if robot is not None:
            robot_s = f'({robot[0]:.3f}, {robot[1]:.3f}, {robot[2]:.3f})'
        else:
            robot_s = 'none'
        if hit is None:
            cell_s = 'none'
            value_s = 'none'
        else:
            cell_s = self._fmt_pt(hit[:2])
            value_s = 'out_of_map' if hit[2] is None else str(int(hit[2]))
        if grid is None:
            grid_s = 'grid=none'
        else:
            age_s = 'none' if grid['age'] is None else f"{grid['age']:.3f}s"
            stamp_s = 'none' if grid.get('stamp') is None else str(grid['stamp'])
            grid_s = (f"grid={grid['label']} age={age_s} stamp={stamp_s} "
                      f"origin={self._fmt_pt(grid['origin'])} "
                      f"width={grid['width']} height={grid['height']} "
                      f"resolution={grid['resolution']}")
        # 追加の記録（2026-12-03。東の通路の往復の切り分け用）: 判定した標本が
        # 通った跡に入っていたか、量子化セルと /map の格子番号、走行中か。
        if trail_info is None:
            trail_s = 'trail_hit=none trail_cell=none grid_cell=none hole=none'
        else:
            trail_s = (f"trail_hit={str(bool(trail_info['in_trail'])).lower()} "
                       f"trail_cell={trail_info['quantized']} "
                       f"grid_cell={trail_info['grid_index']} "
                       f"hole={str(bool(trail_info.get('hole'))).lower()}")
        self.get_logger().warn(
            f'blocked: kind={kind} reason={reason} '
            f'path_n={len(path_xy)} '
            f'path_start={self._fmt_pt(path_xy[0] if path_xy else None)} '
            f'path_end={self._fmt_pt(path_xy[-1] if path_xy else None)} '
            f'nearest_idx={nearest_idx} nearest={self._fmt_pt(nearest)} '
            f'robot={robot_s} cell={cell_s} value={value_s} {grid_s} '
            f'{trail_s} running={str(bool(running)).lower()}')

    def _current_goal(self):
        """現モードのゴール dict（pose + yaw）。無ければ None。"""
        if self._mode == 'AUTO_MEASURE':
            # 8-g P5b: 目的地は effect measure_goal から（ピンは使わない）。
            return self._measure_goal
        if self._mode == 'PANEL_NAV':
            if self._pending_goal is None:
                return None
            return self._pending_goal
        if self._mode == 'SUMMON':
            if self._summon_goal is None:
                return None
            sg = self._summon_goal
            return {'x': float(sg.pose.position.x),
                    'y': float(sg.pose.position.y),
                    'yaw': _yaw_from_quat(sg.pose.orientation)}
        if self._mode in ('HOME_NAV', 'PREP'):
            # ゴールは待機場所ピン (kind == HOME)。無ければ None → _start_nav が
            # evt.blocked を出して待つ。WS-9AG: PREP/RETURN（1 ボタンで戻る）も
            # HOME_NAV と同じゴールを使う。
            return find_home_goal(self._pin_goals())
        return None

    def _pin_goals(self):
        """保持中の /onsite/pins を純関数 find_home_goal が使える dict 列に変換。"""
        out = []
        for pin in self._pins:
            if getattr(pin, 'kind', '') == 'HOME':
                p = pin.pose.position
                out.append({'kind': pin.kind,
                            'x': float(p.x), 'y': float(p.y),
                            'yaw': _yaw_from_quat(pin.pose.orientation)})
        return out

    # ── /system/state 受信 ────────────────────────────────
    def _on_state(self, msg: SystemState):
        self._mode = getattr(msg, 'mode', '')
        self._state = getattr(msg, 'state', '')
        key = (self._mode, self._state)
        if key == self._prev_key:
            return
        entered = key
        self._prev_key = key
        # F-67: モードが変わったら、外へ出す行き先も変わりうる（PANEL_NAV に
        # 入れば保留ゴール、抜ければ「行き先なし」）。変わったときだけ出す。
        self._publish_panel_goal_if_changed()
        # 8-g P8（§6.9）: 通った跡は AUTO_MEASURE を出たときに捨てる
        # （ESTOP／CARRY を挟んだ復帰では残す。目的地と同じ扱い）。
        if self._mode not in ('AUTO_MEASURE', 'ESTOP', 'CARRY'):
            self._trail = set()
            self._trail_instance_id = ""
        # A-12②: POINT に入った（新規・復帰とも）／SUMMON を抜けたら、前に
        # 決めた行き先を捨てる。残すと POINT でジョグ → PAUSE → 「走行」のときに
        # 古いゴールへ走り出す（SM-3.1.2-069/143。2026-11-11 T-16）。
        if self._mode != 'SUMMON' or self._state == 'POINT':
            self._summon_goal = None
        self.get_logger().info(f'/system/state: {entered}')

        # FSM が BLOCKED を publish している間は必ず内部でも blocked（一方向 re-arm。
        # 内部 _blocked が何かの取りこぼしで False に落ちても、次の recheck が
        # 再武装されるようにする。逆に内部 _blocked を勝手に False にはしない）。
        if self._state == 'BLOCKED':
            self._blocked = True

        # 8-g P5b（SM-3.1.2-124/-131）: 自律測定が WAIT に戻ったら計画（経路・
        # 目的地・到着ラッチ）を捨てる。次に NAV に入るのは新しい meas.goal の
        # ときで、古い経路をそのまま再送してはならない。
        if entered == ('AUTO_MEASURE', 'WAIT'):
            self._reset_for_exit()

        # NAV 相当に入った瞬間、まだ何も回っていなければ起動（二重チェーン防止）。
        if self._is_nav_state():
            if (self._follow_goal_handle is None
                    and not self._nav_chain_active
                    and not self._blocked
                    and not self._arrival_pending):
                self._resume_or_start()
            return

        # SG-A1(2026-10-05): PAUSE に入ったら FollowPath を取り消して止まる。
        # 再開（ui.run / W-1 の「はい」等）まで動かない。_path は保持するので
        # 再開は残りの再送になる（SM-3.1.2-056）。
        # effect（transitions.yaml に cancel_follow_path を足す）方式は採らない。
        # C-01/C-03 は全モード共通の行で、足すと PREP の地図作成中のジョグ
        # （状態を保つだけ・復帰の遷移が無い）まで取り消して戻る動作が詰む。
        # PAUSE 状態を見て取り消す方が、C-01/C-03・T-PNAV-06/T-SUM-10/T-HNAV-06・
        # C-09c の全入口を一網打尽にでき、PAUSE を持たない PREP の状態
        # （MAPPING/REGISTER/EDIT/SAVED。そもそも PAUSE に入らない）にも影響しない。
        # SG-A7(2026-10-06): PREP/RETURN だけ PAUSE を持つので、PREP/PAUSE でも
        # 取り消す（「はい」で RETURN に戻ったら残りを再送。「いいえ」で MAPPING へ
        # 行ったら下の PREP 節で _reset_for_exit し経路を捨てる）。
        if self._state == 'PAUSE' and (self._mode in self._NAV_MODES
                                       or self._mode == 'PREP'):
            self._reroute_pending = False
            self._proposed_goal = None
            self._cancel_follow_path()
            return

        # ALIGN に入ったら latched を外す（再入できるように）。PREP には無い。
        if self._state == 'ALIGN':
            self._arrived_latched = False
            self._align_latched = False
            self._arrival_pending = False
            return

        # WS-9AG: PREP は RETURN / PAUSE 以外（MAPPING/REGISTER/EDIT/SAVED）に居る
        # ときは対象外。RETURN を抜けた直後（到着で EDIT／「いいえ」で MAPPING へ
        # 戻る等）の後始末も、他の 3 モードがモードごと外れたときと同じに行う。
        # PREP/PAUSE では経路を保持する（「はい」で RETURN に戻ったら残りを再送）。
        if self._mode == 'PREP' and self._state not in ('RETURN', 'PAUSE'):
            self._reset_for_exit()
            return

        # モードから外れた（IDLE / ESTOP / PAUSE / AT_HOME を含む一部）
        if self._mode not in self._NAV_MODES:
            self._reset_for_exit()

    def _reset_for_exit(self):
        """モード離脱時に FollowPath を cancel し内部状態をリセット。"""
        # 不具合 B 対策 (2026-10-01): 取り消しの結果 (CANCELED) が届く前に
        # 印を消すと「他人に取り消された」と誤判定し、偽の evt.blocked と
        # _blocked 残留を招く（次 NAV の即時起動が抑止され再探索経由の遠回り
        # になる）。結果待ちの印は残し、対応する結果の到着で消費する。
        # 送出中（handle 未確定）の離脱は _cancel_before_accept に記録し、
        # accept 時に late-cancel する（ESTOP 等は venue へ effect を送らない
        # ため、この経路だけが頼り。2026-10-01 指摘）。
        if self._follow_goal_handle is not None:
            if self._handle_seq is not None:
                self._cancel_seqs.add(self._handle_seq)
            try:
                self._follow_goal_handle.cancel_goal_async()
            except Exception:
                pass
            self._follow_goal_handle = None
            self._handle_seq = None
        elif self._follow_send_in_flight:
            self._cancel_before_accept = True
        self._path = None
        # 8-g P5b（SM-3.1.2-129）: 自律測定の目的地は、非常停止・手押しを挟んで
        # PAUSE に戻ったときも残す（戻ったら meas.start で再送する。止めた計画を
        # 捨ててはならない。IDLE 等へ出たときだけ下の条件で捨てる）。
        if self._mode not in ('ESTOP', 'CARRY'):
            self._measure_goal = None
        self._arrived_latched = False
        self._align_latched = False
        self._final_aligning = False
        self._blocked = False
        self._unblocking = False
        # _cancel_seqs は残す（結果待ちの取り消し。不具合 B 対策）。
        # _cancel_before_accept も残す（accept 時の late-cancel に使う）。
        # 下りる経路: _follow_result_done の消費／_follow_goal_done の不受理／
        # stale-escape。いずれも対応する結果か送信に紐づく。
        self._nav_chain_active = False
        self._recheck_in_flight = False
        self._clear_deadline = 0.0
        self._cleared_this_episode = False
        self._clear_done_at = 0.0
        self._costmap_warned = False
        self._arrival_pending = False
        self._reroute_pending = False
        self._proposed_goal = None
        # 検知のラッチも episode ごとに下ろす（次の episode は改めて判定）。
        self._stall_reset()

    # ── /system/effect 受信 ───────────────────────────────
    def _on_effect(self, msg: StateEffect):
        name = msg.name
        if name == 'cancel_follow_path':
            self._cancel_follow_path()
        elif name == 'resume_follow_path':
            self._resume_follow_path()
        elif name == 'replan':
            self._note_goal_seq(msg.args_json)
            self._proposed_goal = None
            self._replan()
        elif name == 'change_goal':
            self._change_goal(msg.args_json)
        elif name == 'measure_goal':
            # 8-g P5b（SM-3.1.2-121）: 目的地を保持する。走り出すのは
            # /system/state(NAV) が届いたとき（_on_state の NAV 入口）。
            try:
                args = json.loads(msg.args_json or '{}')
                self._measure_goal = {
                    'x': float(args['x']), 'y': float(args['y']),
                    'yaw': float(args['yaw'])}
                # 8-g P5b: 新しい目的地では古い経路を捨て、新しく計画させる。
                self._path = None
                self.get_logger().info(
                    'measure_goal: 目的地を保持 '
                    f"({self._measure_goal['x']:.3f}, "
                    f"{self._measure_goal['y']:.3f}, "
                    f"yaw={self._measure_goal['yaw']:.3f})")
            except (ValueError, KeyError, TypeError) as e:
                self.get_logger().warn(f'measure_goal: 引数が読めない: {e}')

    def _cancel_follow_path(self):
        if self._follow_goal_handle is not None:
            if self._handle_seq is not None:
                self._cancel_seqs.add(self._handle_seq)
            try:
                self._follow_goal_handle.cancel_goal_async()
            except Exception:
                pass
            self._follow_goal_handle = None
            self._handle_seq = None
        elif self._follow_send_in_flight:
            # 不具合 A (2026-10-01): 送信～accept の窓では handle が無く
            # cancel が空振りする。要求があったことだけ記録し、accept 時に
            # _follow_goal_done が即座に取り消す。
            self._cancel_before_accept = True
        self._blocked = False
        self._unblocking = False
        self._nav_chain_active = False
        self._recheck_in_flight = False
        self._clear_deadline = 0.0
        self._cleared_this_episode = False
        self._clear_done_at = 0.0
        self._final_aligning = False
        # _path は保持（resume 用）

    def _resume_follow_path(self):
        self._blocked = False
        self._unblocking = False
        self._recheck_in_flight = False
        self._arrival_pending = False
        if self._path is None:
            self.get_logger().warn('resume: キャッシュ経路が無い。再探索します')
            self._start_nav()
            return
        if (self._follow_goal_handle is not None
                or self._follow_send_in_flight):
            # _resume_or_start と同じ理由（到着順不定の重複）。送出済みなら送らない。
            self.get_logger().info('resume: 送出済みのため再送しない')
            return
        self._send_resumed_path()

    def _resume_or_start(self):
        """NAV 系への入口（effect を伴わない復帰＝C-04/C-05 の W-1「はい」等を含む）。
        キャッシュ経路があれば残りを送り直すだけで、計算し直さない
        （SM-3.1.2-056。f126534 で縛った挙動）。無ければ最初から計画する。"""
        if (self._follow_goal_handle is not None
                or self._follow_send_in_flight):
            # 再開要求の重複（resume effect と /system/state(NAV) は別トピックで
            # 到着順が不定。3ms 差で逆順に処理され二重送出になった実例あり）。
            # 送出済み・送出中なら何もしない。
            return
        if self._path is not None:
            self._send_resumed_path()
        else:
            self._start_nav()

    def _send_resumed_path(self):
        """再開（PAUSE/CARRY/フォルト解決の「はい」）で保持経路を送る唯一の窓口。
        Spec-onsite §6.3(2026-10-12): 再開のときも走り出す前に経路の先を確認する。
        空いていなければ送らず NAV から BLOCKED へ移す（SM-3.1.2-057）。以降は
        BLOCKED の既存の流れ（消去→待ち→空いたら再送→evt.unblocked）。"""
        if self._path_ahead_is_clear():
            self._send_follow_path(self._path)
            return
        self.get_logger().warn('resume: 経路の先が空いていない／確認できない → 走り出さず BLOCKED')
        # 8-g P8: 自律測定の塞がれた理由は §6.9 の 4 つ。
        if self._mode == 'AUTO_MEASURE':
            status = self._path_ahead_status()
            reason = 'path_unknown' if status == 'unknown_cells' else 'path_blocked'
        else:
            reason = 'resume_path_blocked'
        self._go_blocked(json.dumps({'reason': reason}))

    def _replan(self):
        onsite = self._mode in GOTO_BLOCKED_MODES
        # 塞がれている間の引き直しでは、走っている残りの走り直し（プローブ）や
        # 計算中の返事を捨てる（新しい経路と競合して塞がれたへ戻さないように）。
        if onsite and (self._blocked or self._state == 'BLOCKED'):
            self._drop_in_flight()
        self._blocked = False
        self._recheck_in_flight = False
        self._arrival_pending = False
        if onsite:
            self._reroute_pending = True
            self._follow_accepted_at = None
        goal = self._current_goal()
        if goal is None:
            self.get_logger().warn('replan: ゴールが未設定')
            if onsite:
                self._go_blocked(json.dumps({'reason': 'no_goal'}))
            return
        self._compute_and_follow(goal)

    # ── SM-3.1.2-164 行き先の入れ替え ──────────────────────
    def _note_goal_seq(self, args_json: str) -> dict:
        try:
            args = json.loads(args_json or '{}')
        except ValueError:
            args = {}
        self._goal_seq = int(args.get('goal_seq') or self._goal_seq)
        return args

    def _drop_in_flight(self):
        """走行中・計算中のものを捨て、遅れて届く返事は世代で見分けて無視する。"""
        self._epoch += 1
        if self._follow_goal_handle is not None:
            if self._handle_seq is not None:
                self._cancel_seqs.add(self._handle_seq)
            try:
                self._follow_goal_handle.cancel_goal_async()
            except Exception:
                pass
            self._follow_goal_handle = None
            self._handle_seq = None
        self._follow_send_in_flight = False
        self._cancel_before_accept = False
        self._nav_chain_active = False
        self._recheck_in_flight = False
        self._clear_deadline = 0.0
        self._unblocking = False
        if self._spurious_timer is not None:
            self._spurious_timer.cancel()
            self.destroy_timer(self._spurious_timer)
            self._spurious_timer = None

    def _change_goal(self, args_json: str):
        """塞がれて待っている間の ui.goto が通った（effect change_goal）。
        この effect と /system/state の到着順は不定なので、どちらが先でもよい
        ようにする（state が後なら NAV の入口が新しい経路を計画する）。"""
        args = self._note_goal_seq(args_json)
        kind = args.get('kind')
        from_mode = args.get('from_mode', '')
        target = GOAL_KIND_MODE.get(kind)
        if target is None:
            return
        panel_id = args.get('panel_id')
        new_pin = None
        if kind == 'PANEL':
            new_pin = proposed_goal_for(
                self._proposed_goal, self._proposed_at, self._now(), panel_id)
            if new_pin is None and panel_id:
                new_pin = self._panel_goal_of(panel_id)
        self._proposed_goal = None
        if is_same_destination(from_mode, kind, self._pending_goal, new_pin):
            self.get_logger().info('同じ行き先が選ばれた → 別の道を探す')
            self._replan()
            return
        self.get_logger().info(f'行き先を入れ替える: {from_mode} → {target}')
        self._drop_in_flight()
        self._path = None
        self._blocked = False
        self._cleared_this_episode = False
        self._clear_done_at = 0.0
        self._costmap_warned = False
        self._arrived_latched = False
        self._align_latched = False
        self._final_aligning = False
        self._arrival_pending = False
        self._reroute_pending = False
        self._proactive_blocked_count = 0
        self._stall_reset()
        self._summon_goal = None
        if new_pin is not None:
            self._pending_goal = new_pin
        self._publish_panel_goal_if_changed()
        # state が先に届いていた場合はここで走り出す。
        if self._mode == target and self._is_nav_state():
            self._start_nav()

    def _panel_goal_of(self, panel_id: str):
        for pin in self._pins:
            if getattr(pin, 'id', '') == panel_id:
                p = pin.pose.position
                return {'pin_id': panel_id, 'x': float(p.x), 'y': float(p.y),
                        'yaw': _yaw_from_quat(pin.pose.orientation)}
        return None

    # ── /map_session/status 受信 ──────────────────────────
    def _on_map_session(self, msg: MapSessionStatus):
        if str(msg.slot) == 'VENUE':
            self._venue_mode = str(msg.mode)
        # 8-g P8: 通った跡を捨てる契機（地図の世代）。空文字は初期値のまま
        # （未受信で跡を捨てない）。
        if msg.instance_id:
            self._map_instance_id = str(msg.instance_id)

    def _venue_gate_applies(self) -> bool:
        """会場地図の有無の検査（SM-3.1.2-119）を適用するか。
        8-g P5b: 自律測定（AUTO_MEASURE）は start_measure_map で会場地図が
        外れているので検査を見ない（DetailedDesign-measure.md §6.2）。"""
        return self._mode != 'AUTO_MEASURE'

    def _venue_gate(self, what: str) -> bool:
        """SM-3.1.2-119。会場地図を持たないなら True（呼び出し側は走り出さず戻る）。
        FSM（th_state の T-VUL-*）が主。こちらは FSM を通らない入口（状態の取りこぼし・
        再開 effect・BLOCKED からの自動再送）に備えた二重の防壁。"""
        if not self._venue_gate_applies():
            return False
        if not venue_blocks_autonomy(self._venue_mode):
            return False
        self.get_logger().warn(
            f'{what}: 会場地図が無い（UNLOADED）ため走り出さない。SM-3.1.2-119')
        return True

    # ── /onsite/pins 受信 ─────────────────────────────────
    def _on_pins(self, msg: PinList):
        self._pins = list(msg.pins)

    # ── /onsite/summon_goal 受信 ──────────────────────────
    def _on_summon(self, msg: PoseStamped):
        self._summon_goal = msg

    # ── /rosout 受信（Nav2 TF 停滞の検知の補助 B・届けば件数を記録するだけ）──
    # 2026-10-10 実機: controller_server の TF バッファの map→odom が約
    # 2 時間止まり、約 10 秒ごとに `Failed to make progress` で follow_path
    # が打ち切られ、再送では回復しなかった。止める・再起動する動作は入れ
    # ない（記録だけ）。FSM は evt.nav_tf_stall を知らないので無視する。
    # 注意: `Transform data too old` を出すのは `tf_help`（nav2 の
    # nav_2d_utils。ノードに紐づかないロガー）であり /rosout に流れない。
    # こちらで数えるのはノード名 `controller_server` の進捗失敗だけ。
    def _on_rosout(self, msg: Log):
        if msg.name != 'controller_server':
            return
        if self._COLLISION_LOG_KEY in msg.msg.lower():
            self._collision_log_at = self._now()
            return
        if 'failed to make progress' not in msg.msg.lower():
            return
        now = self._now()
        self._progress_times.append(now)
        while self._progress_times and \
                now - self._progress_times[0] > self._tf_stall_progress_window_s:
            self._progress_times.popleft()

    # RPP の `RegulatedPurePursuitController detected collision ahead!`。
    # controller_server が ERROR で /rosout に流す（ノード名付きなので届く）。
    _COLLISION_LOG_KEY = 'collision ahead'
    # このログから打ち切りの結果が届くまでの許容 [s]。
    _COLLISION_LOG_WINDOW_S = 3.0

    def _consume_collision_log(self) -> bool:
        """直前（窓内）に衝突のログが届いていれば True を返し、1 回で消費する。"""
        at = self._collision_log_at
        self._collision_log_at = None
        return at is not None and 0.0 <= self._now() - at <= self._COLLISION_LOG_WINDOW_S

    def _collision_note_abort(self):
        """衝突による打ち切り。連続数を数え、次に送ってよい時刻を延ばす。
        機体が nav_stall_move_tol_m 以上動いていれば数え直す（進めた＝詰まっていない）。"""
        self._refresh_robot_pose()
        xy = (self._robot[0], self._robot[1]) if self._robot is not None else None
        moved = (xy is not None and self._collision_anchor_xy is not None
                 and math.hypot(xy[0] - self._collision_anchor_xy[0],
                                xy[1] - self._collision_anchor_xy[1])
                 >= self._tf_stall_move_tol_m)
        if self._collision_streak == 0 or moved:
            self._collision_streak = 1
            self._collision_anchor_xy = xy
        else:
            self._collision_streak += 1
        base = self._params.blocked_recheck_period_s
        delay = min(base * self._collision_retry_factor ** (self._collision_streak - 1),
                    max(self._collision_retry_max_s, base))
        self._resend_not_before = self._now() + delay
        self.get_logger().warn(
            f'follow_path が衝突で打ち切られた（{self._collision_streak} 回連続）→ '
            f'走り直しは {delay:.1f} s 後から（TF 停滞には数えない）')

    def _stall_reset(self):
        """停滞 episode の作り直し（到着・成功・離脱・新しい計画で呼ぶ）。"""
        self._collision_log_at = None
        self._collision_streak = 0
        self._collision_anchor_xy = None
        self._resend_not_before = 0.0
        self._stall_aborts = 0
        self._stall_anchor_xy = None
        self._progress_times.clear()
        self._nav_tf_stall_latched = False

    def _stall_note_abort(self):
        """follow_path の打ち切り（自分で cancel したものを除く）を数える。
        機体が動いていれば（再送で進めた正常系）錨を下ろし直して数え直す
        ので、本物の障害物で BLOCKED→再送→進めるを繰り返す系列では発火
        しない。動かずに打ち切りだけが積み上がるのが今回の故障の形。"""
        if not self._recovery_eligible():
            return
        self._refresh_robot_pose()
        if self._robot is None:
            return
        xy = (self._robot[0], self._robot[1])
        if self._stall_anchor_xy is None:
            self._stall_anchor_xy = xy
            self._stall_aborts = 1
        else:
            moved = math.hypot(xy[0] - self._stall_anchor_xy[0],
                               xy[1] - self._stall_anchor_xy[1])
            if moved >= self._tf_stall_move_tol_m:
                self._stall_anchor_xy = xy
                self._stall_aborts = 1
            else:
                self._stall_aborts += 1
        self._check_nav_tf_stall()

    def _check_nav_tf_stall(self):
        if self._nav_tf_stall_latched:
            return
        if self._stall_aborts < self._tf_stall_aborts:
            return
        # B（/rosout の進捗失敗）は発火条件にしない。停滞中の controller_server
        # の /rosout は他プロセスに届かない（2026-10-10 実機）ので、条件に
        # 入れると本番では絶対に満たされない。届いた件数を arg に載せるだけ。
        now = self._now()
        while self._progress_times and \
                now - self._progress_times[0] > self._tf_stall_progress_window_s:
            self._progress_times.popleft()
        # /tf 自体が新しいのに controller だけが古い＝今回の故障の形。
        # /tf ごと古い（wire_fresh=false）なら SLAM 側を見る。
        wire_fresh = False
        try:
            tf = self._tf_buffer.lookup_transform(
                self._map_frame, 'odom', rclpy.time.Time())
            age = self._now() - (tf.header.stamp.sec +
                                 tf.header.stamp.nanosec / 1e9)
            # slam_toolbox は map->odom を未来の stamp で出す（実機実測
            # stamp-now = +0.63〜+0.72 s。transform_timeout ぶん先）ので age は
            # 負になる。未来側にも余裕を持たせる。極端な未来（時計異常）は新しいと見なさない。
            wire_fresh = -self._TF_FUTURE_TOL_S <= age < self._TF_STALE_S
        except Exception:
            wire_fresh = False
        if not wire_fresh:
            return
        path_age_s = -1.0
        try:
            if self._path is not None:
                stamp = self._path.header.stamp
                path_age_s = self._now() - (stamp.sec + stamp.nanosec / 1e9)
        except Exception:
            path_age_s = -1.0
        self._nav_tf_stall_latched = True
        moved_cm = 0.0
        try:
            if self._stall_anchor_xy is not None and self._robot is not None:
                moved_cm = math.hypot(
                    self._robot[0] - self._stall_anchor_xy[0],
                    self._robot[1] - self._stall_anchor_xy[1]) * 100.0
        except Exception:
            moved_cm = 0.0
        arg = {
            'reason': 'controller_tf_stall',
            'abort_count': self._stall_aborts,
            'progress_count': len(self._progress_times),
            'moved_cm': round(moved_cm, 1),
            'wire_fresh': wire_fresh,
            'path_age_s': round(path_age_s, 1),
        }
        self.get_logger().warn(
            'Nav2 TF stall を検知（記録だけ）: follow_path が '
            f'{self._stall_aborts} 回連続で打ち切られ、そのあいだ機体は '
            f'{moved_cm:.0f} cm しか進んでいない。/tf は'
            f'{"新しい" if wire_fresh else "古い"}。再送では直らないので'
            '制御系を起動し直す（使い方 §7）。')
        self._emit_event('evt.nav_tf_stall', json.dumps(arg))

    # ── ロボット姿勢（TF map->base_link・非ブロッキング）──
    def _refresh_robot_pose(self):
        try:
            tf = self._tf_buffer.lookup_transform(
                self._map_frame, self._base_frame, rclpy.time.Time())
        except Exception:
            return False
        t = tf.transform.translation
        self._robot = (t.x, t.y, _yaw_from_quat(tf.transform.rotation))
        self._robot_updated_at = self._now()
        return True

    # 経路計算の開始位置に使う機体位置の許容経過時間 [s]。送る直前に TF を引き直し、
    # 引けたら新鮮。引けず、最後に引けてから これを超えたら start を付けない。
    _START_POSE_MAX_AGE_S = 2.0

    def _build_compute_goal(self, goal):
        """ComputePathToPose.Goal を組み立てる（経路計算の唯一の入口）。

        2026-10-10 実機: start を渡さないと planner_server が自分の TF から機体位置を
        取り、その TF が古いと直前の位置（待機場所）から計画した。venue_navigator が持つ
        map->base_link を start として明示する。送る直前に引き直し、引けなければ
        古い値は 2 秒まで許す。それを超える／一度も無いなら従来どおり start 無し。
        """
        req = ComputePathToPose.Goal()
        req.goal = PoseStamped()
        req.goal.header.frame_id = self._map_frame
        req.goal.header.stamp = self.get_clock().now().to_msg()
        req.goal.pose.position.x = float(goal['x'])
        req.goal.pose.position.y = float(goal['y'])
        req.goal.pose.orientation.z = math.sin(float(goal['yaw']) / 2.0)
        req.goal.pose.orientation.w = math.cos(float(goal['yaw']) / 2.0)
        self._refresh_robot_pose()
        age = None
        if self._robot is not None and self._robot_updated_at is not None:
            age = self._now() - self._robot_updated_at
        if self._robot is None or age is None or age > self._START_POSE_MAX_AGE_S:
            self.get_logger().warn(
                '経路計算: 機体位置が取れない／古い（'
                + ('未取得' if age is None else f'{age:.1f}s 前')
                + '）ので start を付けず planner に任せる')
            req.use_start = False
            return req
        x, y, yaw = self._robot
        req.use_start = True
        req.start = PoseStamped()
        req.start.header.frame_id = self._map_frame
        req.start.header.stamp = req.goal.header.stamp
        req.start.pose.position.x = float(x)
        req.start.pose.position.y = float(y)
        req.start.pose.orientation.z = math.sin(yaw / 2.0)
        req.start.pose.orientation.w = math.cos(yaw / 2.0)
        return req

    # ── /onsite/select_pin ────────────────────────────────
    def _on_select_pin(self, request, response):
        # SM-3.1.2-118: 移動中・一時停止中（PANEL_NAV / SUMMON / HOME_NAV）は行き先を
        # 選べない。拒否して _pending_goal に触れない（ui.goto は FSM が拒否するので、
        # ここで書き換えると保留だけ変わり、再開の経路作り直しで別の行き先へ走り出す）。
        # 塞がれて待っている間（-164）は受けるが、仮に置くだけ。
        if not select_pin_allowed(self._mode, self._state):
            response.success = False
            response.message = select_pin_reject_message(self._mode, self._state)
            self.get_logger().warn(
                f'select_pin: {request.panel_id} を拒否（{self._mode}/{self._state} は'
                f'行き先を選べない。SM-3.1.2-118）。保留ゴールは変えない')
            return response
        # SM-3.1.2-119: 会場地図を持たないときも拒否。保留ゴールを書き換えない。
        if venue_blocks_autonomy(self._venue_mode):
            response.success = False
            response.message = VENUE_NOT_LOADED_MESSAGE
            self.get_logger().warn(
                f'select_pin: {request.panel_id} を拒否（会場地図が無い。'
                f'SM-3.1.2-119）。保留ゴールは変えない')
            return response
        goal = self._panel_goal_of(request.panel_id)
        if goal is None:
            response.success = False
            response.message = f'ピンが見つかりません: {request.panel_id}'
            return response
        response.success = True
        response.message = f'ゴール設定: {request.panel_id}'
        if select_pin_is_tentative(self._mode):
            self._proposed_goal = goal
            self._proposed_at = self._now()
            self.get_logger().info(
                f'select_pin: {request.panel_id} を仮の行き先にする（ui.goto 待ち）')
            return response
        self._proposed_goal = None
        self._pending_goal = goal
        self.get_logger().info(
            f'select_pin: {request.panel_id} -> 保留ゴール '
            f'({goal["x"]:.3f}, {goal["y"]:.3f})')
        # F-67: 保留ゴールが変わったら、外へ出す行き先も変わりうる
        # （PANEL_NAV の間だけ値が出る。判定は純関数に寄せる）。
        self._publish_panel_goal_if_changed()
        return response

    # ── NAV 起動 ──────────────────────────────────────────
    def _start_nav(self):
        if self._venue_gate('start_nav'):
            return
        goal = self._current_goal()
        if goal is None:
            self.get_logger().warn('NAV: 行き先が未設定。evt.blocked を出して待つ')
            self._go_blocked(json.dumps({'reason': 'no_goal'}))
            return
        # WS-9AC(2026-09-11): 地図作成中に付いた幽霊障害物マーク（global costmap は
        # rolling_window:false・raytrace_max_range:6.0 で視線外/6m 超が消えない。
        # Spec-onsite.md §6.1）を初回計算の前に一掃する。_nav_chain_active を先に
        # 立てて、クリアが in-flight の間に _on_state/_align_timer から
        # _start_nav が二重に呼ばれるのを防ぐ。
        self._nav_chain_active = True
        self._nav_chain_started_at = self._now()
        # 新しい episode は検知も改めて判定する。
        self._stall_reset()
        self._clear_costmaps_then(lambda: self._compute_and_follow(goal))

    def _compute_and_follow(self, goal):
        if self._venue_gate('compute_and_follow'):
            self._nav_chain_active = False
            return
        # 非ブロッキング判定。旧版は wait_for_server(timeout=5) をコールバック内で
        # 同期呼びして executor を詰まらせていた（2026-09-10 実機。CPU 張り付き）。
        if not self._compute_client.server_is_ready():
            self.get_logger().warn('compute_path_to_pose サーバ未 ready evt.blocked')
            self._go_blocked(json.dumps({'reason': 'no_server'}))
            return
        req = self._build_compute_goal(goal)
        # 全コールバックは executor で走る（ブロッキング spin はしない）。
        self._compute_goal = goal
        self._nav_chain_active = True
        self._nav_chain_started_at = self._now()
        epoch = self._epoch
        send_future = self._compute_client.send_goal_async(req)
        send_future.add_done_callback(
            lambda fut: self._compute_goal_done(fut, epoch))

    def _compute_goal_done(self, future, epoch):
        if epoch != self._epoch:
            return  # 前の行き先の返事
        goal_handle = future.result()
        if goal_handle is None or not goal_handle.accepted:
            self.get_logger().warn('compute_path 受理されず evt.blocked')
            self._go_blocked(json.dumps({'reason': 'not_accepted'}))
            return
        result_future = goal_handle.get_result_async()
        result_future.add_done_callback(
            lambda fut: self._compute_result_done(fut, epoch))

    def _compute_result_done(self, future, epoch):
        if epoch != self._epoch:
            return  # 前の行き先の経路。走らせず、塞がれたにもしない
        self._recheck_in_flight = False
        try:
            path = future.result().result.path
        except Exception:
            path = None
        if path is None or len(path.poses) == 0:
            self.get_logger().warn('経路計算失敗 evt.blocked')
            self._unblocking = False
            self._go_blocked(json.dumps({'reason': 'compute_failed'}))
            return
        self._path = path
        # SG-A1(2026-10-05): 計算中に PAUSE に入っていたら送らず、キャッシュだけ
        # 残す。走り出すのは再開時の残り再送（_resume_or_start / resume effect）。
        if self._state == 'PAUSE':
            self._unblocking = False
            # 機体の形で通れない経路は残さない（再開で計画し直し、そこで検査して
            # BLOCKED にする。PAUSE のまま evt.blocked は出さない）。
            if self._footprint_hit(path) is not None:
                self._path = None
            return
        # 2026-10-22: 到着済み（ALIGN）に届いた計算結果も捨てる。非常停止・手押しから
        # ALIGN の PAUSE に戻して「走行」で再開すると、キャッシュ経路が無く計画し直す
        # （_start_nav）。ゴール至近なら 20Hz の到着判定が先に evt.arrived → ALIGN へ
        # 進むため、あとから届いた結果で FollowPath を送って向き合わせと競合させない。
        if self._state == 'ALIGN':
            self._path = None
            self._unblocking = False
            self._nav_chain_active = False
            return
        # モード離脱後に届いた計算結果は捨てる（送らない・キャッシュも残さない）。
        # _reset_for_exit が _path=None にした後なので、残すと離脱先のモードで
        # 走り出すうえ、次の episode の NAV 入口が古い経路を送ってしまう。
        # ui.abort → 離脱 → 結果到着の順で実際に走り出した（09e8346 の競合と
        # 同じ型。IDLE_H で FollowPath が送られ次の試験を汚染した）。
        if not self._recovery_eligible():
            self._path = None
            self._unblocking = False
            self._recheck_in_flight = False
            return
        # Spec-onsite §6.1.1(2026-10-22): 引いた経路を機体の形で検査し、通れない区画に
        # 当たるなら走らず BLOCKED（別の道を探す・中断・別の行き先を選べる）。経路を引き直した
        # すべて（開始・別の道を探す ui.reroute・塞がれた後の再探索）がここを通る。
        hit = self._footprint_hit(path)
        if hit is not None:
            cx, cy, val = hit['cell']
            self.get_logger().warn(
                f'経路の機体形状検査: 点 {hit["index"]} ({hit["x"]:.2f}, {hit["y"]:.2f}) '
                f'向き {math.degrees(hit["yaw"]):.0f} 度に 0.55 m 角を置くと通れない区画'
                f'（({cx:.2f}, {cy:.2f}) 値 {val}）に当たる → 走らず BLOCKED')
            self._path = None
            self._unblocking = False
            self._go_blocked(json.dumps({
                'reason': 'footprint_collision',
                'x': round(hit['x'], 3), 'y': round(hit['y'], 3),
                'value': int(val)}))
            return
        # blocked 中の再探索成功 → まず unblocked を出してから再開する
        # （経路未確定＝初回計画失敗時の再試行の経路。SG-A15 の残り再送は
        # _resend_cached 側で扱い、ここには来ない）。
        if self._unblocking:
            self._unblocking = False
            self._blocked = False
            self.get_logger().info('blocked 解除: evt.unblocked + follow_path 再開')
            self._emit_event('evt.unblocked')
        self._send_follow_path(path)

    def _send_follow_path(self, path: Path):
        if self._venue_gate('send_follow_path'):
            self._nav_chain_active = False
            return
        # 8-g P8（§6.9）: AUTO_MEASURE で止まった状態から走り出すときの
        # 2 つの確認（FollowPath を送る直前だけ。走行中は見ない）。
        # 着く所の確認（走り出す前）は走行中の送り直しでも見るが、走り出す
        # 向きの確認は止まっているときだけ。だめなら送らず BLOCKED
        # （理由はそれぞれ goal_obstacle／corner_obstacle）。
        if self._mode == 'AUTO_MEASURE':
            if self._goal_obstructed():
                self._go_blocked(json.dumps({'reason': 'goal_obstacle'}))
                # 記録の鍵（_go_blocked のリセット）の後に数える。warn の前に
                # _go_blocked を呼ぶと鍵が消えて 2 回出る。
                self._warn_if_reason_changed(
                    'goal_obstacle',
                    '着く所の確認: 目的地の円の中に障害物 → 送らず BLOCKED')
                return
            # 「走行中」の判定は FollowPath の goal handle が生きているかで
            # 行う。PAUSE／BLOCKED／到着／完了では _cancel_follow_path・
            # _follow_result_done・_on_arrived が handle を None にするので、
            # NAV に居るだけでは見分けられない「止まった状態から再送する」
            # 場合（NAV 入口・PAUSE 再開・BLOCKED からの走り直し）でだけ
            # 向きを確認できる。走行中の meas.reroute は handle が生きて
            # いるため確認しない（§6.9「走行中は見ない」）。送出中
            # （_follow_send_in_flight）も既に送り出し済みなので走行中扱い。
            if (not self._follow_goal_live()
                    and not self._start_direction_allowed(path)):
                self._go_blocked(json.dumps({'reason': 'corner_obstacle'}))
                self._warn_if_reason_changed(
                    'corner_obstacle',
                    '走り出す向きの確認: 円の中の物が進む向きを塞ぐ → 送らず BLOCKED')
                return
        if not self._follow_client.server_is_ready():
            self.get_logger().warn('follow_path サーバ未 ready evt.blocked')
            self._go_blocked(json.dumps({'reason': 'no_follow_server'}))
            return
        req = FollowPath.Goal()
        req.path = path
        req.controller_id = 'FollowPath'
        # _cancel_seqs はここで消さない。古い取り消しの結果は自分の通番で
        # 消費する（bool 時代はここで消して偽 blocked を出していた）。
        # SM-3.1.2-056「同じ経路の続きから。引き直しはしない」:
        # resume_follow_path の effect は /system/state(NAV) より先に届く
        # （state_manager が effect→state の順に publish する）ため、follow の
        # accept 往復が終わる前に _on_state(NAV) が走る。その時点で handle は
        # まだ None なので、印が無いと _start_nav() が二重に走って compute が
        # 2 回目になる（再開なのに引き直し）。送出時点で _nav_chain_active を
        # 立てて「送出中」を表し、二重起動を抑える。accept 完了後は handle が
        # 抑えるので印は下ろす（_follow_goal_done）。
        self._nav_chain_active = True
        self._nav_chain_started_at = self._now()
        # 送出中の印は send_goal_async の『前』に立てる。後に立てると、
        # MultiThreadedExecutor で done コールバックが先に走ったときに
        # 印だけ True のまま残り、次の正常な送信を late-cancel で殺す
        # （2026-10-01 指摘）。
        self._follow_send_in_flight = True
        self._follow_seq += 1
        seq = self._follow_seq
        epoch = self._epoch
        send_future = self._follow_client.send_goal_async(
            req, feedback_callback=None)
        send_future.add_done_callback(
            lambda fut: self._follow_goal_done(fut, seq, epoch))

    def _follow_goal_done(self, future, seq, epoch):
        goal_handle = future.result()
        if epoch != self._epoch:
            # 前の行き先の受け付け。取り消すだけで、今の送出の印に触れない。
            if goal_handle is not None and goal_handle.accepted:
                goal_handle.cancel_goal_async()
            return
        self._follow_send_in_flight = False
        if goal_handle is None or not goal_handle.accepted:
            self._cancel_before_accept = False
            self.get_logger().warn('follow_path 受理されず evt.blocked')
            self._go_blocked(json.dumps({'reason': 'follow_not_accepted'}))
            return
        self._follow_goal_handle = goal_handle
        self._handle_seq = seq
        self._follow_accepted_at = self._now()
        # _send_follow_path で立てた「送出中」の印を下ろす。以降の NAV 入口は
        # handle が抑える。立てたままにすると長時間の follow 中に 10 秒の
        # stale-escape（_blocked_recheck 冒頭）が誤って発火する。
        self._nav_chain_active = False
        # SG-A15(2026-10-05): BLOCKED 中の残り再送（プローブ）の受け付け。
        # ここでは evt.unblocked を出さない ── 次の再探索周期で「まだ走行中」を
        # 観測できたときだけ通れたとみなす（受け付け直後の ABORT で
        # BLOCKED↔NAV が往復するのを防ぐ）。_recheck_in_flight は結果か
        # 次周期の観測まで立てたままにし、二重送信を抑える。
        if self._cancel_before_accept:
            # 不具合 A (2026-10-01): 窓の中で取り消しを求められていた。
            # 受け付けた端から取り消す。結果 (CANCELED) は自分由来なので
            # 通番を積んで evt.blocked を出さない。
            self._cancel_before_accept = False
            self._unblocking = False
            self._cancel_seqs.add(seq)
            try:
                goal_handle.cancel_goal_async()
            except Exception:
                pass
        result_future = goal_handle.get_result_async()
        result_future.add_done_callback(
            lambda fut: self._follow_result_done(fut, seq))

    def _follow_result_done(self, future, seq):
        # 古い結果で生きている handle を捨てない。seq1 の取り消し → 再開で
        # seq2 が受け付け済み → seq1 の CANCELED が遅れて届く順だと、無条件に
        # 下ろすと走行中の seq2 の handle が消え、次の取り消しが空振りして
        # PAUSE 中に走り続ける（不具合 A と同じ型。2026-10-01 指摘）。
        # 自分の結果のときだけ下ろす。
        if seq == self._handle_seq:
            self._follow_goal_handle = None
            self._handle_seq = None
            self._nav_chain_active = False
        # 到着判定は完了コールバックとロボット位置の両方で行う。
        status = None
        try:
            status = future.result().status
        except Exception:
            pass
        if seq in self._cancel_seqs:
            self._cancel_seqs.discard(seq)
            self._unblocking = False
            return  # 自分で cancel したので evt を出さない
        # result SUCCEEDED → arrived
        if status == 4:  # GoalStatus.STATUS_SUCCEEDED
            self._unblocking = False
            self._recheck_in_flight = False
            self._stall_reset()
            self._refresh_robot_pose()
            goal = self._current_goal()
            robot_xy = self._robot[:2] if self._robot is not None else None
            if not success_is_plausible(robot_xy, goal):
                # Nav2 が自己位置の変換に失敗して即「成功」と返したとき。到着扱いに
                # せず、少し待って計画からやり直す(Nav2 の tf が戻れば進む)。
                self.get_logger().warn(
                    f'follow_path が成功を返したがゴールまで '
                    f'{math.hypot(robot_xy[0] - goal["x"], robot_xy[1] - goal["y"]):.2f} m '
                    f'離れている → 到着扱いにせず再計画する')
                self._schedule_spurious_retry()
                return
            self._arrive_or_align()
            return
        # ABORTED / CANCELED（自分でない cancel）→ blocked
        self.get_logger().warn(f'follow_path 終了 status={status} → evt.blocked')
        # 衝突による打ち切りは TF 停滞に数えない（TF の停滞ではない）。連続数は
        # 据え置く（0 に戻すと、衝突が1回挟まるだけで本物の停滞の検知が遅れる）。
        # 衝突でない打ち切りは「同じ原因の連続」を断つので衝突の連続数は戻す。
        if self._consume_collision_log():
            self._collision_note_abort()
        else:
            self._collision_streak = 0
            self._resend_not_before = 0.0
            self._stall_note_abort()
        self._go_blocked(json.dumps({'status': int(status)}))

    def _schedule_spurious_retry(self, delay_s: float = 2.0):
        """成功の誤報のあと、delay_s 後に NAV を最初から計画し直す(1 回きりのタイマ)。"""
        if getattr(self, '_spurious_timer', None) is not None:
            return
        self._spurious_timer = self.create_timer(delay_s, self._spurious_retry)

    def _spurious_retry(self):
        timer = self._spurious_timer
        self._spurious_timer = None
        if timer is not None:
            timer.cancel()
            self.destroy_timer(timer)
        if (self._is_nav_state() and not self._arrived_latched
                and self._follow_goal_handle is None
                and not self._nav_chain_active):
            self.get_logger().info('成功の誤報のあと: NAV を計画からやり直す')
            self._start_nav()

    def _on_arrived(self):
        """到着処理。FSM は NAV でしか evt.arrived を受けない（T-PNAV-01 等）ので、
        NAV 以外（BLOCKED で到着圏内に居るなど）のときは evt.unblocked を出して
        FSM を NAV に戻し、次の _align_timer フォールバックに evt.arrived を任せる。
        ラッチは実際に evt.arrived を publish したときだけ立てる（旧版は先にラッチ
        して return し、_align_timer の到着フォールバックを恒久的に殺していた）。"""
        if self._arrived_latched:
            return
        if not self._is_nav_state():
            if not self._arrival_pending:
                self._arrival_pending = True
                self.get_logger().info(
                    f'arrived（state={self._state}）→ evt.unblocked で NAV に戻す')
                if self._blocked:
                    self._blocked = False
                    self._emit_event('evt.unblocked')
            return
        self._arrived_latched = True
        self._reroute_pending = False
        self._blocked = False
        self._arrival_pending = False
        self._nav_chain_active = False
        self._clear_deadline = 0.0
        if self._follow_goal_handle is not None:
            if self._handle_seq is not None:
                self._cancel_seqs.add(self._handle_seq)
            try:
                self._follow_goal_handle.cancel_goal_async()
            except Exception:
                pass
            self._follow_goal_handle = None
            self._handle_seq = None
        self._emit_event('evt.arrived')

    def _needs_final_align(self, mode=None):
        """WS-9AI(2026-09-11): PANEL_NAV/SUMMON は ALIGN という FSM 状態で
        向き合わせ済みなので対象外。HOME_NAV/PREP は無いので、ここで扱う。"""
        mode = self._mode if mode is None else mode
        return mode in ('HOME_NAV', 'PREP')

    def _arrive_or_align(self):
        """xy 到着（FollowPath 結果 or 到着フォールバックの両方から呼ぶ）を
        受けて、ALIGN を持たないモードなら evt.arrived の前にその場旋回を
        挟む（実機で「待機場所到着時に向きを直さない。当日の地図再読み込みが
        ピンの登録姿勢＝向きも前提にしているのでズレる」と判明。Spec-onsite.md §2.1.1
        WS-9AI）。ALIGN を持つモードは今までどおり素通しする。"""
        if not self._needs_final_align():
            self._on_arrived()
            return
        if self._final_aligning or self._arrived_latched:
            return
        self._final_aligning = True
        self._align_latched = False
        if self._follow_goal_handle is not None:
            if self._handle_seq is not None:
                self._cancel_seqs.add(self._handle_seq)
            try:
                self._follow_goal_handle.cancel_goal_async()
            except Exception:
                pass
            self._follow_goal_handle = None
            self._handle_seq = None
        self.get_logger().info('到着（xy tol 内）→ 向きを合わせてから evt.arrived')

    def _run_final_align(self):
        """_arrive_or_align() が立てた _final_aligning を実際に収束させる
        （ALIGN 状態の align_cmd_wz ループと同じ純関数を使い回す）。20Hz
        タイマから呼ぶ想定（self._robot は呼び出し側で更新済みのこと）。"""
        goal = self._current_goal()
        if goal is None or self._robot is None:
            # ゴールが消えた等の異常系。向き合わせは諦めてそのまま到着扱い。
            self._final_aligning = False
            self._on_arrived()
            return
        current_yaw = self._robot[2]
        target_yaw = float(goal['yaw'])
        wz, done = align_cmd_wz(current_yaw, target_yaw, self._params)
        if done:
            stop = Twist()
            self._pub_cmd_behavior.publish(stop)
            self._final_aligning = False
            self.get_logger().info('向き合わせ完了 → evt.arrived')
            self._on_arrived()
            return
        twist = Twist()
        twist.linear.x = 0.0
        twist.angular.z = float(wz)
        self._pub_cmd_behavior.publish(twist)

    # ── blocked 再探索タイマ ──────────────────────────────
    def _blocked_recheck(self):
        if (self._blocked and self._venue_gate_applies()
                and venue_blocks_autonomy(self._venue_mode)):
            return   # SM-3.1.2-119: 会場地図が無い間は再探索・自動再送しない
        # 取りこぼしに備えた stale-escape（連鎖の done コールバックが 1 つ落ちても
        # 永久ロックしない）。
        now = self._now()
        if self._nav_chain_active and now - self._nav_chain_started_at > 10.0:
            self.get_logger().warn('nav_chain が 10s 応答なし → フラグ解放')
            self._nav_chain_active = False
            # accept が永久に来ない（Nav2 ごと死亡）とき、送出中・取り消し
            # 予約の印が残ると次の送信の受け付けを誤って殺すので一緒に下ろす。
            self._follow_send_in_flight = False
            self._cancel_before_accept = False
        if self._recheck_in_flight and now - self._recheck_started_at > 10.0:
            self.get_logger().warn('recheck が 10s 応答なし → フラグ解放')
            self._recheck_in_flight = False
            self._clear_deadline = 0.0
        # costmap クリアが 2s 応答なし → クリアを諦めて再計算へ進む（サービスが
        # advertise 済みなのに無応答＝ nav2 再起動中などで done が来ないケース）。
        if (self._recheck_in_flight and not self._nav_chain_active
                and 0.0 < self._clear_deadline < now):
            self.get_logger().warn('costmap クリア無応答 → クリアを飛ばして再試行')
            self._clear_deadline = 0.0
            self._recheck_send()
            return

        if not self._blocked:
            return
        if not self._recovery_eligible():
            return
        goal = self._current_goal()
        if goal is None:
            return

        # 到着圏内で BLOCKED に落ちている（盤前で膠着）→ RPP を使わず、
        # evt.unblocked で NAV に戻して _align_timer の到着フォールバックに任せる。
        # ここに来る時点で self._blocked は True。pending が既に立っていても
        # 「BLOCKED かつ到着圏内」なら常に unblocked を出し直す（evt.unblocked を
        # BLOCKED から受けるのは T-PNAV-05 で許容。二重送信は無害）。
        self._refresh_robot_pose()
        robot_xy = self._robot[:2] if self._robot is not None else None
        if should_unblock_for_arrival(robot_xy, goal, self._params):
            self.get_logger().info('BLOCKED だが到着圏内 → evt.unblocked')
            self._arrival_pending = True
            self._blocked = False
            self._unblocking = False
            self._emit_event('evt.unblocked')
            return

        # SG-A15(2026-10-05): 前周期に送った残り再送のプローブが受け付けられ、
        # まだ走行中＝決めた経路が通れた。evt.unblocked で NAV に戻す
        # （別ルートは探していない。受け付け直後の ABORT では往復しないよう、
        # 受け付け時点ではなく次の周期の観測で判定する）。
        # 再計算の経路（_path 無し→_compute_and_follow）の成功は
        # _compute_result_done 側で unblocked を出すので、ここには来ない
        # （_unblocking はその場で下ろす）。
        if self._unblocking and self._follow_goal_handle is not None:
            self.get_logger().info('blocked 解除: 残りの走り直しが通れた → evt.unblocked')
            self._unblocking = False
            self._recheck_in_flight = False
            if self._blocked:
                self._blocked = False
                self._emit_event('evt.unblocked')
            return

        if self._nav_chain_active or self._recheck_in_flight:
            return
        self._recheck_in_flight = True
        self._recheck_started_at = now
        self._recheck_send()

    def _recheck_send(self):
        """再探索タイマの送出部。経路未確定なら計算、確定済みなら残りの再送。"""
        if self._path is None:
            # まだ経路が決まっていない（最初の計画の失敗）。経路を探す再試行は
            # 残す（WS-9AK の再発防止。止まり続けたら実機で詰む）。
            if self._cleared_this_episode:
                # WS-9AC(2026-09-11): 幽霊マーク一掃はこの BLOCKED episode で既に
                # 済んでいる。毎周期クリアすると今まさにある本物の障害物マークも
                # 消してしまい、クリア直後の compute がすり抜けて FollowPath 側で
                # ABORT する往復を招くため、以降は素の再計算だけ行う。
                self.get_logger().info('blocked 再探索: compute_path_to_pose（クリア済み）')
                self._recheck_compute()
            else:
                self._cleared_this_episode = True
                self.get_logger().info('blocked 再探索: costmap クリア → compute_path_to_pose')
                self._clear_costmaps_then(self._recheck_compute)
            return
        # SG-A15(2026-10-05): 経路決定後の自動再試行は、保持した経路の残りの
        # 再送だけ。別ルートは探さない（別の道を探す ui.reroute → _replan のときだけ
        # _compute_and_follow が走る）。コストマップの一掃は初回だけ
        # （Spec-onsite §6.1。毎周期消すと本物の障害物マークまで消す）。
        # Spec-onsite §6.3(2026-10-12): 経路の先が空くまで送らない。消去は episode に
        # 1 回だけで、消した後は障害物が再び記録されるのを待ってから最初の確認をする。
        if not self._cleared_this_episode:
            self._cleared_this_episode = True
            self.get_logger().info('blocked 再試行: costmap クリア → 障害物の再記録を待つ')
            self._clear_costmaps_then(self._after_clear_wait)
            return
        if self._now() < self._resend_not_before:
            # 衝突で打ち切られ続けている間は走り直しの間隔を延ばす（Spec-onsite §6.3）。
            self._recheck_in_flight = False
            return
        if self._path_ahead_is_clear():
            self.get_logger().info('blocked 再試行: 経路の先が空いた → 残りを再送')
            self._resend_cached()
        else:
            self._recheck_in_flight = False
            # 8-g P9（§6.9）: BLOCKED の間の見直しでも、判定の中身（種類と
            # マス）が前と変わったときだけ記録を出し直す（_maybe_log_blocked
            # の重複抑制。同じものを毎周期出さない）。
            _d = self._path_ahead_detail
            # 'unknown'（消去直後の再記録待ちなど）では出し直さない。
            if (self._mode == 'AUTO_MEASURE' and _d is not None
                    and _d['status'] in ('blocked', 'unknown_cells')):
                _r = 'path_unknown' if _d['status'] == 'unknown_cells' else 'path_blocked'
                self._maybe_log_blocked(_r, '{}')

    # 消去のあと障害物が再び記録されるまで待つ [s]（約 2 秒。Spec-onsite §6.3）。
    _CLEAR_SETTLE_S = 1.5

    def _after_clear_wait(self):
        """コストマップ消去の完了。ここでは送らず待ちの起点だけ置く。"""
        self._clear_done_at = self._now()
        self._recheck_in_flight = False

    def _on_costmap(self, msg: OccupancyGrid):
        self._costmap = msg
        self._costmap_rx_at = self._now()

    def _on_map_grid(self, msg: OccupancyGrid):
        """8-g P5b: /map の最新（自律測定の手前 1.5 m の未知セル検査用）。"""
        self._map_grid = msg
        self._map_grid_rx_at = self._now()

    def _on_corner_status(self, msg):
        """8-g P8（§6.9）: /measure/corner_status の最新 JSON を覚える。"""
        try:
            obj = json.loads(msg.data)
        except (ValueError, TypeError):
            return
        if not isinstance(obj, dict):
            return
        self._corner_status = obj
        self._corner_status_rx_at = self._now()

    def _record_trail(self):
        """8-g P8（§6.9）: AUTO_MEASURE の間、機体の形が占めた所を約 5 Hz で
        記録する（TF map→base_link を読み、/map の解像度の格子に map 座標で
        量子化した集合に足す。原点が動いても同じ所を指すため格子番号では
        持たない）。地図の世代が変わったときは捨てる。"""
        if self._mode != 'AUTO_MEASURE':
            return
        if self._trail_instance_id != self._map_instance_id:
            self._trail = set()
            self._trail_instance_id = self._map_instance_id
        mg = self._map_grid
        if mg is None:
            return
        if not self._refresh_robot_pose() or self._robot is None:
            return
        res = float(mg.info.resolution)
        if res <= 0:
            return
        x, y, yaw = self._robot
        self._trail |= trail_cells_for_footprint(x, y, yaw, res)
        # 上限（自律測定 1 回で数万セル程度。超えたら捨てる＝安全側に倒す
        # （不明を数える側に戻るだけ。障害物の判定は変えない）。
        if len(self._trail) > 100000:
            self._trail = set()
            self._trail_instance_id = self._map_instance_id

    def _corner_status_fresh(self) -> bool:
        """/measure/corner_status が 1 秒以内に届いているか。"""
        return (self._corner_status is not None
                and self._corner_status_rx_at is not None
                and self._now() - self._corner_status_rx_at <= 1.0)

    def _follow_goal_live(self) -> bool:
        """FollowPath のゴールが生きているか（走行中か）。送出中も走行中扱い。
        8-g P8（§6.9）の走り出す向きの確認は止まった状態からだけ行うため、
        この判定で走行中の送り直し（meas.reroute 等）を除外する。"""
        return (self._follow_goal_handle is not None
                or self._follow_send_in_flight)

    def _start_direction_allowed(self, path) -> bool:
        """8-g P8（§6.9）: 走り出す向きの確認。最新の corner_status で
        clear=true、または inner_clear=true かつ ring_allows_direction が
        True なら送る。1 秒届かない・内側に物があるときも送らない。"""
        if not self._corner_status_fresh():
            return False
        status = self._corner_status or {}
        if bool(status.get('clear')):
            return True
        if not bool(status.get('inner_clear')):
            return False
        self._refresh_robot_pose()
        if self._robot is None or path is None:
            return False
        path_xy = [(p.pose.position.x, p.pose.position.y)
                   for p in path.poses]
        bearing = path_start_bearing_rad(
            path_xy, self._robot[:2], self._robot[2])
        if bearing is None:
            return False
        try:
            bearings = [float(b) for b in
                        (status.get('ring_bearings_rad') or [])]
        except (TypeError, ValueError):
            return False
        return ring_allows_direction(bearings, bearing)

    def _goal_obstructed(self) -> bool:
        """8-g P8（§6.9）: 着く所の確認。目的地から corner_clear_radius_m の
        円の中に global costmap の致死（100）のセルがあれば True。
        マップが無い・古い・座標系違いは『確認できない』として False
        （手前の検査の走行中の扱いに揃える。走行中は止めない）。"""
        goal = self._current_goal()
        cm = self._costmap
        if goal is None or cm is None or self._costmap_rx_at is None:
            return False
        if self._now() - self._costmap_rx_at > COSTMAP_STALE_S:
            return False
        if cm.header.frame_id != self._map_frame:
            return False
        return lethal_in_circle(
            _GridView(cm), float(goal['x']), float(goal['y']),
            self._corner_radius_m, blocked_min=100)

    def _warn_once(self, text: str):
        if not self._costmap_warned:
            self._costmap_warned = True
            self.get_logger().warn(text)

    def _warn_if_reason_changed(self, reason: str, text: str):
        """起動前確認の warn を、理由が変わったときだけ出す。

        BLOCKED の間は見直しのたびに 0.5 秒ごとに呼ばれるため、そのまま
        ではログが埋まる（8-g P9 の塞がりの記録と同じ重複抑制）。
        新しい BLOCKED の episode（_go_blocked）で鍵は下ろす。
        """
        if self._check_warn_reason == reason:
            return
        self._check_warn_reason = reason
        self.get_logger().warn(text)

    def _path_ahead_status(self, running: bool = False) -> str:
        """保持した経路の先（機体から 1.5 m）が、いまの障害物マップで空いているかを
        'clear' / 'blocked' / 'unknown' で返す。
        unknown = マップが無い・古い・座標系違い・機体位置不明・消去後の再記録待ち。
        running=False（BLOCKED 中の再送前・再開時）は unknown を『空いていない』
        として扱う（_path_ahead_is_clear）。running=True（走行中の周期確認）は
        unknown では止めない（Spec-onsite §6.3。マップの途切れで走行が止まるため。
        前進は障害物リミッタが止める）。"""
        now = self._now()
        cm = self._costmap
        wait = ('経路の先は空いていないものとして待つ' if not running
                else '走行中のため止めない（障害物リミッタが前進を止める）')
        cm_info = self._grid_info(cm, self._costmap_rx_at,
                                  '/global_costmap/costmap')
        if cm is None or self._costmap_rx_at is None:
            self._warn_once(f'障害物マップ未受信 → {wait}')
            self._stash_path_ahead('unknown', None, cm_info, running=running)
            return 'unknown'
        if now - self._costmap_rx_at > COSTMAP_STALE_S:
            self._warn_once(
                f'障害物マップが {now - self._costmap_rx_at:.1f} s 更新されない → {wait}')
            self._stash_path_ahead('unknown', None, cm_info, running=running)
            return 'unknown'
        if cm.header.frame_id != self._map_frame:
            self._warn_once(
                f'障害物マップの座標系が {cm.header.frame_id!r}（{self._map_frame!r} でない）'
                f' → {wait}')
            self._stash_path_ahead('unknown', None, cm_info, running=running)
            return 'unknown'
        self._refresh_robot_pose()
        robot_xy = self._robot[:2] if self._robot is not None else None
        if robot_xy is None or self._path is None:
            self._stash_path_ahead('unknown', None, cm_info, running=running)
            return 'unknown'
        # 消去直後は何も無く見える。障害物が再び記録される（消去の約 2 秒後）まで
        # 確認しない。消去後に受けたマップが無ければ待つ（警告ではない）。
        if self._clear_done_at > 0.0 and (
                now < self._clear_done_at + self._CLEAR_SETTLE_S
                or self._costmap_rx_at < self._clear_done_at + 1.0):
            self._stash_path_ahead('unknown', None, cm_info, running=running)
            return 'unknown'
        self._costmap_warned = False
        grid = _GridView(cm)
        path_xy = [(p.pose.position.x, p.pose.position.y)
                   for p in self._path.poses]
        # 8-g P9: 詳細版で最初の標本を残す（真偽は従来どおり）。
        clear, clear_hit = path_ahead_clear_detail(
            path_xy, robot_xy, grid, PATH_AHEAD_CHECK_M)
        if not clear and not running:
            self.get_logger().info(
                f'blocked: 経路の先 {PATH_AHEAD_CHECK_M} m に障害物 → 送らずに待つ')
        if not clear:
            self._stash_path_ahead('blocked', clear_hit, cm_info, running=running)
            return 'blocked'
        # 8-g P5b（Spec-measure.md §4.2）: 自律測定だけ、手前 1.5 m の /map の
        # セルが不明（-1）なら通れない扱いで BLOCKED（その先の不明な所は
        # Nav2 の allow_unknown のまま推測で通す）。走行中（running）は
        # /map が無い・古いだけで止めない（障害物リミッタが前進を止める）。
        if self._mode == 'AUTO_MEASURE':
            mg = self._map_grid
            mg_info = self._grid_info(mg, self._map_grid_rx_at, '/map')
            if mg is None or self._map_grid_rx_at is None:
                if not running:
                    self._stash_path_ahead('unknown', None, mg_info, running=running)
                    return 'unknown'
            elif now - self._map_grid_rx_at > COSTMAP_STALE_S:
                if not running:
                    self._warn_once(
                        f'/map が {now - self._map_grid_rx_at:.1f} s 更新されない '
                        f'→ {wait}')
                    self._stash_path_ahead('unknown', None, mg_info, running=running)
                    return 'unknown'
            elif mg.header.frame_id != self._map_frame:
                if not running:
                    self._warn_once(
                        f'/map の座標系が {mg.header.frame_id!r}'
                        f'（{self._map_frame!r} でない） → {wait}')
                    self._stash_path_ahead('unknown', None, mg_info, running=running)
                    return 'unknown'
            else:
                # 8-g P9: 詳細版で最初の標本を残す（真偽は従来どおり）。
                has_unknown, unknown_hit = path_ahead_has_unknown_detail(
                    path_xy, robot_xy, _GridView(mg), PATH_AHEAD_CHECK_M,
                    trail=self._trail or None)
                if has_unknown:
                    self.get_logger().info(
                        f'blocked: 経路の先 {PATH_AHEAD_CHECK_M} m の /map が不明 '
                        '→ 送らずに待つ（自律測定）')
                    # 8-g P8: 跡の中の不明は数えない（path_ahead_has_unknown 側）。
                    # ここに来た不明は跡の外＝塞がれた理由は path_unknown。
                    # 追加の記録（2026-12-03。東の通路の往復の切り分け用）: 判定した
                    # 標本が跡に入っていたか、量子化セルと /map の格子番号。
                    _ti = None
                    if unknown_hit is not None:
                        _hx, _hy, _hv = unknown_hit
                        _res = float(mg.info.resolution)
                        _qx = int(math.floor(_hx / _res)) if _res > 0 else 0
                        _qy = int(math.floor(_hy / _res)) if _res > 0 else 0
                        _ix = int(math.floor((_hx - mg_info['origin'][0]) / _res)) if _res > 0 else 0
                        _iy = int(math.floor((_hy - mg_info['origin'][1]) / _res)) if _res > 0 else 0
                        _ti = {'in_trail': bool(self._trail and (_qx, _qy) in self._trail),
                               'quantized': (_qx, _qy), 'grid_index': (_ix, _iy),
                               # 8-g P10: 判定したマスが地図の穴だったか。穴は
                               # 数えないので、unknown_cells でここに来るものは
                               # ふつう false（穴の取りこぼしの切り分け用）。
                               'hole': _hv == -1 and is_map_hole(
                                   _GridView(mg), _hx, _hy)}
                    self._stash_path_ahead('unknown_cells', unknown_hit, mg_info,
                                           running=running, trail_info=_ti)
                    return 'unknown_cells'
        self._stash_path_ahead('clear', None, cm_info, running=running)
        return 'clear'

    def _footprint_hit(self, path):
        """計画した経路を機体の形（0.55 m 角）で検査する。当たれば最初の当たりの dict、
        当たらない・確認できないなら None。確認できない（障害物マップが未受信・座標系違い）
        ときは止めない: マップが無ければ Nav2 の経路計画も動いておらず、走り出しても
        障害物リミッタが前進を止める。警告は 1 回だけ。"""
        if not self._footprint_check:
            return None
        cm = self._costmap
        if cm is None:
            self._warn_once('経路の機体形状検査: 障害物マップ未受信 → 検査せず通す')
            return None
        if cm.header.frame_id != self._map_frame:
            self._warn_once(
                f'経路の機体形状検査: 障害物マップの座標系が {cm.header.frame_id!r}'
                f'（{self._map_frame!r} でない） → 検査せず通す')
            return None
        goal = self._compute_goal
        goal_yaw = float(goal['yaw']) if goal is not None else None
        t0 = time.monotonic()
        hit = path_footprint_collision(
            [(p.pose.position.x, p.pose.position.y) for p in path.poses],
            _GridView(cm), goal_yaw)
        dt = time.monotonic() - t0
        if dt > 0.1:
            self.get_logger().warn(f'経路の機体形状検査に {dt * 1000:.0f} ms かかった')
        return hit

    def _path_ahead_is_clear(self) -> bool:
        """BLOCKED 中の再送前・再開時の確認。確認できない（unknown）は空いていない。"""
        return self._path_ahead_status() == 'clear'

    # 走行中（NAV）の周期確認（Spec-onsite §6.3「走行中に障害物が経路の先に入ったとき」）。
    # 周期 0.5 s。デバウンスは連続 2 回（約 1 s）: 障害物マップは約 1 Hz 更新で、
    # 一瞬の幽霊マークで止めたくない。一方 v_slow ≒ 0.3 m/s では 1 s で約 0.3 m しか
    # 進まず、1.5 m 先の確認なので遅れても障害物には届かない。
    _PROACTIVE_PERIOD_S = 0.5
    _PROACTIVE_CONFIRMS = 2

    def _proactive_block_check(self):
        """NAV 中、経路の先が塞がれたら Nav2 の打ち切りを待たず止まって BLOCKED へ。
        Nav2 は障害物の前で前進を止めても旋回指令を出し続け、障害物リミッタは旋回を
        通すため機体がその場旋回する（実機 2026-10-13）。ALIGN（向き合わせ）は
        _is_nav_state が False なので対象外。"""
        if (not self._is_nav_state() or self._blocked or self._unblocking
                or self._follow_goal_handle is None or self._path is None
                or self._arrival_pending or self._final_aligning
                or self._handle_seq in self._cancel_seqs):
            self._proactive_blocked_count = 0
            return
        # 8-g P8（§6.9）: 着く所の確認は走行中も見る（手前 1.5 m の検査と
        # 同じ約 0.5 秒周期。ALIGN では見ない。走り出す前の確認は
        # _send_follow_path が行う）。
        if self._mode == 'AUTO_MEASURE' and self._goal_obstructed():
            self._cancel_follow_path()
            self._go_blocked(json.dumps({'reason': 'goal_obstacle'}))
            self._warn_if_reason_changed(
                'goal_obstacle_running',
                '走行中に着く所の円の中に障害物 → 走行を取り消して BLOCKED')
            return
        status = self._path_ahead_status(running=True)
        if status not in ('blocked', 'unknown_cells'):
            self._proactive_blocked_count = 0
            return
        self._proactive_blocked_count += 1
        if self._proactive_blocked_count < self._PROACTIVE_CONFIRMS:
            return
        self._proactive_blocked_count = 0
        self.get_logger().warn(
            f'走行中に経路の先 {PATH_AHEAD_CHECK_M} m が塞がれた → 走行を取り消して BLOCKED')
        # 自分の取り消しは _cancel_seqs で印を付け、結果で evt.blocked を二重に出さない。
        # 8-g P8: 自律測定の塞がれた理由は §6.9 の 4 つ
        # （goal_obstacle・corner_obstacle・path_unknown・path_blocked）。
        if self._mode == 'AUTO_MEASURE':
            reason = 'path_unknown' if status == 'unknown_cells' else 'path_blocked'
        else:
            reason = 'path_ahead_blocked'
        self._cancel_follow_path()
        self._go_blocked(json.dumps({'reason': reason}))

    def _resend_cached(self):
        """保持した経路の残りを FollowPath に送り直す（_recheck_compute の
        残り再送版。送っただけでは unblocked を出さず、次の周期に「まだ
        走行中」を観測できたら通れたとみなす）。"""
        if self._nav_chain_active:
            return  # 打ち切り後に遅れて来た clear done コールバック等
        if self._path is None or not self._blocked:
            self._recheck_in_flight = False
            return
        self._unblocking = True
        self._send_follow_path(self._path)

    def _clear_costmaps_then(self, done_cb):
        """global → local の順に ClearEntireCostmap を非同期で叩き、完了で done_cb。
        地図フレーム固定の global costmap に残る幽霊障害物マーク
        （rolling_window:false・raytrace_max_range:6.0 で 6m 超/視線外は消えない）を
        毎回の再探索前に一掃する。done が来ない場合は _blocked_recheck が
        _clear_deadline で 2s 後に打ち切る。"""
        self._clear_deadline = self._now() + 2.0
        epoch = self._epoch

        def _after_local(_fut=None):
            if epoch != self._epoch:
                return  # 前の行き先の消去。今の締め切りに触れない
            if self._clear_deadline == 0.0:
                return  # 既に打ち切り済み（二重実行防止）
            self._clear_deadline = 0.0
            done_cb()

        def _after_global(_fut=None):
            if self._clear_local_cli.service_is_ready():
                f = self._clear_local_cli.call_async(ClearEntireCostmap.Request())
                f.add_done_callback(_after_local)
            else:
                _after_local()

        if self._clear_global_cli.service_is_ready():
            f = self._clear_global_cli.call_async(ClearEntireCostmap.Request())
            f.add_done_callback(_after_global)
        else:
            _after_global()

    def _recheck_compute(self):
        if self._nav_chain_active:
            return  # 打ち切り後に遅れて来た clear done コールバック等
        goal = self._current_goal()
        if goal is not None and self._blocked:
            self._unblocking = True
            self._compute_and_follow(goal)
        else:
            self._recheck_in_flight = False

    # ── 20Hz タイマ（NAV 到着フォールバック + ALIGN）────────
    def _align_timer(self):
        # WS-9AG: PREP/RETURN も到着フォールバックの対象（HOME_NAV と同じく
        # ALIGN を持たないので、下の ALIGN 分岐には届かない）。
        if self._mode not in self._NAV_MODES and self._mode != 'PREP':
            return
        self._refresh_robot_pose()

        # NAV 相当中の到着フォールバック（follow_path の result が届かなかった場合の保険）
        if self._is_nav_state() and not self._arrived_latched:
            # WS-9AI: ALIGN を持たないモード（HOME_NAV/PREP）の向き合わせは
            # ここで完結させる（_arrive_or_align() が立てたフラグを収束させる）。
            if self._final_aligning:
                self._run_final_align()
                return
            goal = self._current_goal()
            if self._robot is not None and goal is not None:
                if arrived(self._robot[0], self._robot[1],
                           goal['x'], goal['y'], self._params):
                    self.get_logger().info('NAV 到着（xy tol 内）')
                    self._arrive_or_align()
                elif self._arrival_pending:
                    # BLOCKED から「到着圏内」で NAV に戻したのに実際は圏外だった
                    # （自己位置ジャンプ等）→ pending を解いて通常の NAV を起動する。
                    self.get_logger().info('NAV: 到着圏外 → arrival_pending 解除・NAV 再開')
                    self._arrival_pending = False
                    if (self._follow_goal_handle is None
                            and not self._nav_chain_active):
                        self._start_nav()
            return

        # HOME_NAV / PREP には ALIGN という FSM 状態が無い（向き合わせ自体は
        # 上の _final_aligning 経路で行う。WS-9AI）。
        # （逃げの保険。上述の NAV 分岐で既に return しているため通常ここには来ない）。
        if self._mode in ('HOME_NAV', 'PREP'):
            return

        if self._state != 'ALIGN':
            return
        if self._align_latched:
            return
        goal = self._current_goal()
        if goal is None or self._robot is None:
            return
        current_yaw = self._robot[2]
        target_yaw = float(goal['yaw'])
        wz, done = align_cmd_wz(current_yaw, target_yaw, self._params)
        if done:
            # 停止指令を1回出して latched
            stop = Twist()
            self._pub_cmd_behavior.publish(stop)
            self._align_latched = True
            self.get_logger().info('ALIGN 収束 → evt.align_done')
            self._emit_event('evt.align_done')
            return
        twist = Twist()
        twist.linear.x = 0.0
        twist.angular.z = float(wz)
        self._pub_cmd_behavior.publish(twist)


def main(args=None):
    rclpy.init(args=args)
    node = VenueNavigator()
    executor = MultiThreadedExecutor(num_threads=4)
    executor.add_node(node)
    try:
        executor.spin()
    except KeyboardInterrupt:
        pass
    finally:
        try:
            executor.shutdown()
        except Exception:
            pass
        try:
            node.destroy_node()
        except Exception:
            pass
        if rclpy.ok():
            rclpy.shutdown()


if __name__ == '__main__':
    main()
