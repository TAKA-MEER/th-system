#!/usr/bin/env python3
# ============================================================
# route_recorder — 教示経路の記録（demo-teach-replay / P3）
# ============================================================
# /system/effect の start_record / resume_record / finalize_route を受け、
# /odom のロボット姿勢を route_record_core で間引いて th_data/routes/<id>.json に
# 保存する。/route/catalog を latched で、/route/status を定期発行する。
# 姿勢サンプルは /system/state.state=="REC" の間だけ行い、PAUSE 中は積まない。
#
# 純コア (route_record_core) は P1 で完成済み。ここでは中身をコピペせず
# import して使う（追従ロジック follow_planner_core と同じ二層構造）。
import array
import json
import math
import os
import threading
import time

import rclpy
import rclpy.time
from rclpy.callback_groups import (MutuallyExclusiveCallbackGroup,
                                   ReentrantCallbackGroup)
from rclpy.executors import MultiThreadedExecutor
from rclpy.node import Node
from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
                       QoSReliabilityPolicy)

import tf2_ros

from builtin_interfaces.msg import Time as TimeMsg
from geometry_msgs.msg import PoseStamped
from nav_msgs.msg import Odometry, Path
from th_system_msgs.msg import (RouteInfo, RouteList, RouteStatus, StateEffect,
                                StateEvent, SystemState)
from th_system_msgs.srv import (DeleteRoute, GetRoutePreview, OpenMapSession,
                                RestoreRoute)

# WS-9L: 教示の「保存」で地図を同期保存するための共通ヘルパー。
# 購読コールバック内からサービスを同期的に呼ぶには、main() の
# MultiThreadedExecutor + ReentrantCallbackGroup（/system/effect 購読）が必要。
from th_config_manager.map_picture_core import make_picture
from th_config_manager.service_call import call_and_wait


def _points_to_path(points, frame_id='odom', stamp=None):
    """[(x,y,yaw),...] を nav_msgs/Path（frame_id）にする。"""
    path = Path()
    path.header.frame_id = frame_id
    if stamp is not None:
        path.header.stamp = stamp
    for (x, y, _yaw) in points:
        ps = PoseStamped()
        ps.header.frame_id = frame_id
        ps.pose.position.x = float(x)
        ps.pose.position.y = float(y)
        ps.pose.orientation.w = 1.0
        path.poses.append(ps)
    return path

from th_planning.odom_source import pick_odom_source
from th_planning.route_record_core import (
    RecordingClock, RouteRecorderCore, RouteRecordParams, StopTail, autosave_path,
    _safe_id, decimate_polyline, finalize_route_file, finalized_path,
    plan_route_delete,
    list_finalized_route_files, next_generation, owns_route_status, polyline_length,
    pose_gap_broken, pose_jump_broken, previous_path,
    route_from_dict,
    route_to_dict, save_route_atomic,
)
from th_planning.route_trash_core import (
    in_replay_session, list_trash, purge_trash, recover_at_startup,
    restore_newest, trash_route,
)

CATALOG_PREVIEW_POINTS = 40    # /route/catalog の形の絵の点数（D157）
PREVIEW_PATH_POINTS = 400      # /route/preview の経路の点数
PREVIEW_PICTURE_MAX_PX = 600   # /route/preview の地図の絵の長い辺


def _yaw_from_quat(q) -> float:
    """クォータニオン (w,x,y,z フィールドを持つ) から yaw [rad] を返す。"""
    return math.atan2(
        2.0 * (q.w * q.z + q.x * q.y),
        1.0 - 2.0 * (q.y * q.y + q.z * q.z))


class RouteRecorder(Node):
    def __init__(self):
        super().__init__('route_recorder')

        # ── パラメータ ──────────────────────────────────────
        # W-03 解除: 挙動値（周期・間隔・点数・鮮度）は registry.yaml 駆動。
        # launch が渡す生成 yaml が上書きし、そちらが正になる。既定値は
        # 起動単体（生成 yaml なし）のフォールバックとして残す。
        # 移さないもの: routes_dir（パス）・use_map_frame（配線フラグ）・
        # map_frame/base_frame（フレーム名）・map_session_id（ID）・
        # odom_topic/odom_filtered_topic（トピック名）。
        # 調整値ではなく配線設定のため registry の対象外
        # （th_config_manager/tunable_targets.py と同じ考え方）。
        self.declare_parameter('routes_dir', '/root/th_data/routes')
        self.declare_parameter('sample_period_ms', 100)
        self.declare_parameter('sample_min_dist_m', 0.10)
        self.declare_parameter('sample_min_yaw_rad', 0.20)
        self.declare_parameter('status_period_ms', 500)
        # WS-9H: 記録中に途中経過を <id>.wip へ自動保存する間隔（ms）。0 以下なら
        # 自動保存しない。10 分級の教示中にルートが落ちても成果を失わないための保険。
        self.declare_parameter('autosave_period_ms', 10000)
        # WS-9F: /route/preview は表示専用なので、長距離で配信量が線形に増えて
        # 無線を食い潰すのを防ぐため間引いて publish する（既定 400 点）。
        self.declare_parameter('preview_max_points', 400)
        # WebUI の経路プレビューはロボット中心・固定倍率で描くので、この pose が
        # 画面全体の位置を決める。2Hz だと 1 更新あたり旋回 14°（w_max=0.5rad/s）＝
        # 半径 10m の点群外周で 47px の一発ジャンプになり「ガクガク」に見える
        # （2026-09-02 実機報告）。status(2Hz) から分離して 10Hz で出す。
        # 2026-09-01 に 10Hz→2Hz へ下げた理由はブロッキング lookup_transform で
        # executor が半分止まることだったが、その timeout は同じコミット(b7fa24a)で
        # 除去済み（_map_pose の docstring 参照）。レートを戻しても再現しない。
        self.declare_parameter('pose_period_ms', 100)
        # WS-8B: use_map_frame（launch が enable_route_slam のとき true）でだけ
        # slam_toolbox の map→base_link を使って map フレームで記録する。
        # 既定 false ＝ 従来どおり /odom のみ・TF リスナも作らない（通常起動で
        # 挙動を一切変えない）。
        self.declare_parameter('use_map_frame', False)
        self.declare_parameter('map_frame', 'map')
        self.declare_parameter('base_frame', 'base_link')
        # WS-9K-B: 地図セッション ID。bringup.launch.py が 1 回だけ生成し、
        # route_recorder と replay_runner の両方へ同じ値を渡す（各ノードが自分で
        # 作ると一致しない）。map フレームで記録した経路はこの ID を持ち、
        # 再生側が同じセッションのときだけ追わせる。
        self.declare_parameter('map_session_id', '')
        # WS-9D: 自己位置源の EKF 出力 (/odometry/filtered) を優先し、古ければ
        # 生 /odom にフォールバックする。両ノードで同名・同既定にすること。
        self.declare_parameter('odom_topic', '/odom')
        self.declare_parameter('odom_filtered_topic', '/odometry/filtered')
        self.declare_parameter('odom_stale_ms', 500)
        # 1b-7 SG-B18: 記録の連続性切れのしきい値（registry.yaml 駆動。
        # launch が渡す生成 yaml が上書きし、そちらが正になる。既定値は
        # registry と同じ値＝起動単体のフォールバック）。
        # route_gap_timeout_ms: 自己位置の姿勢がこの時間途絶えたら切れたとみなす
        #   （オドメトリ途絶・自己位置喪失。registry 暫定値 3000）。
        # route_jump_m: 前回姿勢からの平面移動がこれを超えたら切れたとみなす
        #   （手押し・TF の飛び。registry 暫定値 0.5）。
        self.declare_parameter('route_gap_timeout_ms', 3000)
        self.declare_parameter('route_jump_m', 0.5)
        # D162（SM-3.1.2-165）: 教示（手動）で REC を抜けた後、止まりきるまで点を
        # 足す区間（registry.yaml 駆動。既定値は起動単体のフォールバック）。
        self.declare_parameter('teach_stop_tail_max_ms', 3000)
        self.declare_parameter('teach_stop_settle_ms', 300)
        self.declare_parameter('teach_stop_linear_mps', 0.02)
        self.declare_parameter('teach_stop_angular_rps', 0.05)
        self._routes_dir = self.get_parameter('routes_dir').value
        sample_ms = self.get_parameter('sample_period_ms').value
        status_ms = self.get_parameter('status_period_ms').value
        self._use_map_frame = bool(self.get_parameter('use_map_frame').value)
        self._map_frame = self.get_parameter('map_frame').value
        self._base_frame = self.get_parameter('base_frame').value
        self._map_session_id = self.get_parameter('map_session_id').value
        self._odom_topic = self.get_parameter('odom_topic').value
        self._odom_filtered_topic = self.get_parameter('odom_filtered_topic').value
        self._odom_stale_ms = int(self.get_parameter('odom_stale_ms').value)
        self._record_gap_timeout_ms = int(
            self.get_parameter('route_gap_timeout_ms').value)
        self._record_jump_m = float(self.get_parameter('route_jump_m').value)
        self._preview_max_points = int(self.get_parameter('preview_max_points').value)
        # WS-9H: 途中経過の自動保存。0 以下なら無効。_status_timer(2Hz) の中から
        # 前回時刻と比べて間隔が来たときだけ書く（専用タイマは増やさない）。
        self._autosave_period_s = (int(self.get_parameter('autosave_period_ms').value)
                                   / 1000.0)

        # ── 状態 ────────────────────────────────────────────
        self._recorder: RouteRecorderCore | None = None
        self._route_id: str | None = None
        self._name: str = ""
        # #54: 経過時間は「記録が開いていて REC の間」だけ数える純ロジック。
        self._rec_clock = RecordingClock()
        # WS-9K-E2: 記録側の「ファイルに書けたか」フラグ。finalize_route_file に
        # 成功したときだけ true。「保存しました」は FSM の SAVED でなくこれを見る
        # （S13TeachManual.jsx）。新しい記録が始まったら false に戻す。
        self._saved = False
        # D114（DeleteRoute）の使用中判定。/route/status が最後に見せた経路 id
        # （replay_runner の再生用の現経路。記録側は current.id を出さない）。
        # mode/state で使うかは _in_use_route_ids() で決める（待機に戻ったら外れる）。
        self._route_status_route_id: str | None = None
        # A-21: 保存したのに地図の画像（pgm/yaml）が揃わなかったか。
        # 揃わないと再生で始点決め打ち（localize_quality='unknown'）になり、
        # 途中からの再開と完全グローバルが使えない。S-13 が警告を出す。
        self._map_save_failed = False
        self._pose: tuple[float, float, float] | None = None
        self._frame_id: str = 'odom'   # 記録中の経路フレーム（start_record で確定）
        self._mode: str = ""
        self._state: str = ""
        # WS-9D: 自己位置源の選択（生 odom / EKF 出力）。(pose, stamp_ms) の組。
        # stamp は受信時刻（_now_ms）を使い、ノード時計と同一基準にする。
        self._raw_sample: tuple[tuple[float, float, float], int] | None = None
        self._filtered_sample: tuple[tuple[float, float, float], int] | None = None
        self._current_source: str | None = None   # 直近の選択出所（切替ログ用）
        # WS-9H: 自動保存の状態（間引き用の記録）。start_record ごとに
        # _reset_autosave_state でまっさらに戻す（2 本目の教示で前の点数列が
        # 残って抑止されないため）。
        self._reset_autosave_state()
        # 1b-7 SG-B18: 連続性監視の状態。start_record ごとにまっさらに戻す。
        # _last_pose(_ms): 前回得た記録フレームの姿勢（とその時刻）。
        # _broken: 連続性切れのラッチ（T-TEACH-06 が拾って IDLE へ抜けるまで
        # 保持。切れたら点の追加を凍結する）。
        # _odom_resync: 自己位置源が filtered↔raw へ切り替わった直後の 1 回だけ、
        # 前回姿勢との比較を飛ばす（出所の違いによる段差を飛びと誤認しない）。
        self._last_pose: tuple[float, float, float] | None = None
        self._last_pose_ms: int | None = None
        self._broken = False
        self._odom_resync = False

        # D162: 教示（手動）の記録か（start_record に prep_seq があるか）、
        # まだ一度も倒していないか、止まりきるまで記録する区間。
        self._manual_prep_seq: "int | None" = None
        self._awaiting_first_rec = False
        self._tail = StopTail(
            int(self.get_parameter('teach_stop_tail_max_ms').value),
            int(self.get_parameter('teach_stop_settle_ms').value),
            float(self.get_parameter('teach_stop_linear_mps').value),
            float(self.get_parameter('teach_stop_angular_rps').value),
            self._odom_stale_ms)
        # start_record は地図の作り直しを待つ。その間に破棄・次の開始が来たら
        # 通番が進み、古い方は記録を開かない。
        self._start_gen = 0

        # 2026-12-15（SM-3.1.2-151〜-155）: 保存の書き出し中フラグと最後の結果。
        # finalize_route は地図の保存で最長 30 秒ほどかかる。その間 _saving を立て、
        # 点の追加・破棄・二重の保存・.wip の自動保存・連続性切れの判定を止め、
        # start_record と地図のリセットは書き出しの完了を待つ。結果は /system/event に
        # 出し、/system/state が SAVING／SAVING_EXIT の間は出し直す（取りこぼし・
        # 非常停止中に終わった場合の保険）。_save_lock は _saving と add_pose を
        # 原子的にするための短いロック（書き出し自体はロックの外）。
        self._saving = False
        # 書き出し中（点の追加を止める）。_saving は保存の受け付けから立つが、
        # 止まりきるまでは点を足し続ける（D162）。
        self._writing = False
        self._save_lock = threading.Lock()
        self._last_save_result: "tuple[str, dict] | None" = None

        # 教示の入口で地図をまっさらに戻す作業（_reset_map_worker）。start_record は
        # これが終わるまで待つ（再起動中に記録を始めると map TF が無く odom 記録になる）。
        self._reset_thread: "threading.Thread | None" = None

        # D157・D158: 経路の一覧と、戻せる所。一覧はファイルが変わった分だけ読み直す。
        self._catalog_lock = threading.Lock()
        self._route_info_cache: dict = {}   # path -> (印, RouteInfo)
        # 消す・戻す・完全に消すは 1 つずつ。
        self._trash_lock = threading.Lock()
        self._trash_purge_armed = False   # 教示再生の間にいた（出たら完全に消す）
        self._trash_mode = ('', '')       # purge 用に見た最後の (mode, prev_mode)

        self._tf_buffer = None
        self._tf_listener = None
        if self._use_map_frame:
            self._tf_buffer = tf2_ros.Buffer()
            self._tf_listener = tf2_ros.TransformListener(self._tf_buffer, self)

        # ── Subscribers ────────────────────────────────────
        # WS-9L: /system/effect と /system/state は callback 内から別サービス
        # (/map_session/open save) を同期的に呼ぶ。単一スレッド executor だと応答
        # コールバックが動けずデッドロックするので、ReentrantCallbackGroup に乗せ、
        # main() 側で MultiThreadedExecutor を使う（slam_control.py と同じ構成）。
        sub_cbg = ReentrantCallbackGroup()
        effect_qos = QoSProfile(depth=10, reliability=QoSReliabilityPolicy.RELIABLE,
                                history=QoSHistoryPolicy.KEEP_LAST)
        self.create_subscription(StateEffect, '/system/effect', self._on_effect,
                                 effect_qos, callback_group=sub_cbg)

        state_qos = QoSProfile(depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
                               durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
                               history=QoSHistoryPolicy.KEEP_LAST)
        self.create_subscription(SystemState, '/system/state', self._on_state,
                                 state_qos, callback_group=sub_cbg)

        # WS-9L: 教示の「保存」で地図を凍結保存する。client は既定グループに置き、
        # effect コールバック（Reentrant）と並行実行できるようにする。
        self._map_session_client = self.create_client(
            OpenMapSession, '/map_session/open')

        # D114: /route/status の current.id（再生中・教示中の経路）を覚える。
        # DeleteRoute の拒否条件に使う（使用中の経路は消さない）。
        # QoS は発行側（status_qos）と揃えて RELIABLE・depth 10（durable なし）。
        route_status_qos = QoSProfile(
            depth=10, reliability=QoSReliabilityPolicy.RELIABLE,
            history=QoSHistoryPolicy.KEEP_LAST)
        self.create_subscription(
            RouteStatus, '/route/status', self._on_route_status_for_delete,
            route_status_qos, callback_group=sub_cbg)

        # ── Services ────────────────────────────────────────
        self.create_service(DeleteRoute, '/route/delete', self._on_delete_route,
                            callback_group=sub_cbg)
        self.create_service(RestoreRoute, '/route/restore', self._on_restore_route,
                            callback_group=sub_cbg)
        # 地図の絵を作る間、ほかの処理（記録）を止めないよう専用のグループにする
        # （同時に使うスレッドは 1 本まで）。
        self.create_service(
            GetRoutePreview, '/route/preview', self._on_get_preview,
            callback_group=MutuallyExclusiveCallbackGroup())

        # WS-9D: 同じ QoS で /odom（フォールバック源）と /odometry/filtered（EKF 出力、
        # 優先源）の両方を購読する。 /odom 購読はフォールバックに要るので消さない。
        odom_qos = QoSProfile(depth=10, reliability=QoSReliabilityPolicy.RELIABLE,
                              history=QoSHistoryPolicy.KEEP_LAST)
        self.create_subscription(
            Odometry, self._odom_topic, self._on_odom, odom_qos)
        self.create_subscription(
            Odometry, self._odom_filtered_topic, self._on_odom_filtered, odom_qos)

        # ── Publishers ─────────────────────────────────────
        routes_qos = QoSProfile(depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
                                durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
                                history=QoSHistoryPolicy.KEEP_LAST)
        self._pub_routes = self.create_publisher(RouteList, '/route/catalog', routes_qos)
        self._pub_trash = self.create_publisher(RouteList, '/route/trash', routes_qos)

        # 1b-7 SG-B18: 記録の連続性切れ（evt.record_broken）の発行先。
        # state_manager が /system/event から拾って T-TEACH-06（→ IDLE＋ask_save）
        # を起こす（replay_runner の _pub_event と同じ流儀）。
        self._pub_event = self.create_publisher(StateEvent, '/system/event', 10)

        status_qos = QoSProfile(depth=10, reliability=QoSReliabilityPolicy.RELIABLE,
                                history=QoSHistoryPolicy.KEEP_LAST)
        self._pub_status = self.create_publisher(RouteStatus, '/route/status', status_qos)
        self._pub_preview = self.create_publisher(Path, '/route/preview', status_qos)
        # WS-8B: WebUI が地図上にロボットを描くための pose（map or odom フレーム）。
        # rosbridge から TF ルックアップは扱いにくいのでノード側で解決して publish する。
        self._pub_robot_pose = self.create_publisher(
            PoseStamped, '/route/robot_pose', status_qos)

        # ── Timers ─────────────────────────────────────────
        self.create_timer(sample_ms / 1000.0, self._sample_timer)
        self.create_timer(status_ms / 1000.0, self._status_timer)
        # pose は表示の滑らかさに直結するので status とは別周期で回す。
        # use_map_frame が false のときは _publish_robot_pose が即 return するので
        # 通常起動での負荷増は無い。
        self.create_timer(
            self.get_parameter('pose_period_ms').value / 1000.0,
            self._publish_robot_pose)

        # D158: 前回の起動で終えられなかった削除を片付けてから一覧を出す。
        self._recover_trash()
        # 起動時に既存経路を latched publish する
        self._publish_routes_list()
        self._publish_trash()
        # 完全に消す判定は状態の届いた順に見る（_on_state の Reentrant とは別）。
        self.create_subscription(
            SystemState, '/system/state', self._on_state_for_trash, state_qos,
            callback_group=MutuallyExclusiveCallbackGroup())
        # WS-9H: 前回の教示が保存されずに終わった証拠（消し損ねた途中経過）を報告する。
        self._warn_leftover_autosaves()

        self.get_logger().info(
            f'route_recorder 起動 (routes_dir={self._routes_dir})')

    def _on_route_status_for_delete(self, msg: RouteStatus) -> None:
        rid = getattr(msg.current, 'id', '') or ''
        if rid:
            self._route_status_route_id = rid

    def _in_use_route_ids(self) -> set:
        """いま「使われている」経路 id の集合（DeleteRoute の拒否条件。D114）。

        - 教示中: 記録が開いている経路（`_recorder`）。
        - 再生中: `/system/state` が REPLAY で、入口の一覧（ROUTE_SEL）でないときに
          `/route/status` の current.id が指す経路。replay_runner は待機（REPLAY の
          外）では /route/status を出さないため、残った id を使われていると見続けると
          待機に戻ったあとにずっと消せなくなる。入口の一覧も同理（何も開いていない）。
        """
        out = set()
        if self._recorder is not None and self._route_id:
            out.add(self._route_id)
        if (self._mode == 'REPLAY' and self._state != 'ROUTE_SEL'
                and self._route_status_route_id):
            out.add(self._route_status_route_id)
        return out

    def _on_delete_route(self, request, response):
        """D114・D158: 経路の削除（記録 JSON と地図のファイルを戻せる所へ移す）。

        判定は route_record_core.plan_route_delete（id の検査・使われているかの
        拒否）、移すのは route_trash_core.trash_route。success は「一覧から消えた」。
        """
        with self._trash_lock:
            ok, message, files = plan_route_delete(
                self._routes_dir, request.id, self._in_use_route_ids())
            if ok:
                ok, message, log = trash_route(self._routes_dir, request.id, files)
                if ok:
                    self.get_logger().info(
                        f'経路を削除しました（戻せます）: {request.id}'
                        f'（{len(files)} ファイル）')
                    # 教示再生の間に消した分は、出たときに完全に消す。
                    if in_replay_session(*self._trash_mode):
                        self._trash_purge_armed = True
                else:
                    self.get_logger().error(f'{message}: {log}')
            self._publish_routes_list()
            self._publish_trash()
        response.success = ok
        response.message = message
        return response

    def _on_restore_route(self, request, response):
        """D158: いちばん新しく消した経路を戻す（request.id と一致するときだけ）。"""
        with self._trash_lock:
            ok, message, log = restore_newest(
                self._routes_dir, request.id, self._in_use_route_ids())
            if ok:
                self.get_logger().info(f'経路を元に戻しました: {request.id}')
                if log:
                    self.get_logger().warn(log)
            else:
                self.get_logger().warn(f'{message} {log}'.rstrip())
            self._publish_routes_list()
            self._publish_trash()
        response.success = ok
        response.id = request.id if ok else ''
        response.message = message
        return response

    def _on_state_for_trash(self, msg: SystemState):
        """教示再生を終えた（待機などへ移った）時点で、消した経路を完全に消す。"""
        with self._trash_lock:
            self._trash_mode = (msg.mode, msg.prev_mode)
            if in_replay_session(msg.mode, msg.prev_mode):
                self._trash_purge_armed = True
                return
            if not self._trash_purge_armed:
                return
            self._trash_purge_armed = False
            purged, errors = purge_trash(self._routes_dir)
            for error in errors:
                self.get_logger().warn(f'消した経路を片付けられない: {error}')
            if purged:
                self.get_logger().info(f'消した経路を完全に消しました: {purged}')
            self._publish_trash()

    def _recover_trash(self):
        try:
            purged, restored, errors = recover_at_startup(self._routes_dir)
        except OSError as e:
            self.get_logger().warn(f'消した経路を片付けられない: {e}')
            return
        if restored:
            self.get_logger().warn(f'途中で終わっていた削除を元に戻した: {restored}')
        if purged:
            self.get_logger().info(f'前回消した経路を完全に消しました: {purged}')
        for error in errors:
            self.get_logger().warn(f'消した経路の片付け: {error}')

    def _on_get_preview(self, request, response):
        """D157: 選んだ 1 件の経路の形と地図の絵。ファイルを読むだけ。"""
        response.success = False
        if not request.id or '\x00' in request.id:
            response.message = '経路名が不適切です'
            return response
        try:
            with open(finalized_path(self._routes_dir, request.id),
                      encoding='utf-8') as f:
                route = route_from_dict(json.load(f))
            points = decimate_polyline(route.points, PREVIEW_PATH_POINTS)
            response.path_x = [float(p[0]) for p in points]
            response.path_y = [float(p[1]) for p in points]
        except Exception as e:   # noqa: BLE001
            self.get_logger().warn(f'経路を読めない: {request.id}: {e}')
            response.message = f'経路を読めません: {request.id}'
            return response
        response.success = True
        # odom で記録した経路に地図は無い（同じ名前の古い地図が残っていても出さない）。
        if route.frame_id != self._map_frame:
            return response
        try:
            picture = make_picture(
                os.path.join(self._routes_dir, _safe_id(request.id)),
                PREVIEW_PICTURE_MAX_PX)
        except Exception as e:   # noqa: BLE001
            self.get_logger().warn(f'地図の画像を読めない: {request.id}: {e}')
            response.message = '地図の画像を読めません'
            return response
        if picture is not None:
            response.picture.png = array.array('B', picture['png'])
            for key in ('width', 'height', 'resolution', 'origin_x', 'origin_y'):
                setattr(response.picture, key, picture[key])
        return response

    # ── フレーム解決 ──────────────────────────────────────
    def _map_pose(self):
        """map→base_link TF から (x, y, yaw) を返す。取れなければ None。

        **非ブロッキング**。timeout を渡すと単一スレッド executor 上で TF 到着
        コールバックが動けず必ずタイムアウトまで固まる（10Hz で呼ぶとノードが
        半分止まる）。バッファに既にあるものだけ読む。
        """
        if self._tf_buffer is None:
            return None
        try:
            tf = self._tf_buffer.lookup_transform(
                self._map_frame, self._base_frame, rclpy.time.Time())
        except Exception:
            return None
        t = tf.transform.translation
        return (t.x, t.y, _yaw_from_quat(tf.transform.rotation))

    def _current_session_for_route(self) -> str:
        """記録中の経路に付けるセッション ID。map フレームのときだけ持つ。

        odom フレーム経路は地図に依存しないので ""（制限しない）。map フレームで
        記録するときは bringup が渡した共通セッション ID を付ける（WS-9K-B）。
        """
        if self._frame_id == self._map_frame:
            return self._map_session_id
        return ""

    def _publish_robot_pose(self):
        """WebUI 用に現在ロボット pose を map（あれば）or odom フレームで publish。"""
        if not self._use_map_frame:
            return
        mp = self._map_pose()
        if mp is not None:
            (x, y, yaw), frame = mp, self._map_frame
        else:
            op = self._odom_pose()
            if op is None:
                return
            (x, y, yaw), frame = op, 'odom'
        ps = PoseStamped()
        ps.header.stamp = self.get_clock().now().to_msg()
        ps.header.frame_id = frame
        ps.pose.position.x = float(x)
        ps.pose.position.y = float(y)
        ps.pose.orientation.z = math.sin(yaw / 2.0)
        ps.pose.orientation.w = math.cos(yaw / 2.0)
        self._pub_robot_pose.publish(ps)

    # ── 購読コールバック ──────────────────────────────────
    def _on_effect(self, msg: StateEffect):
        name = msg.name
        if name == 'start_record':
            self._start_gen += 1
            gen = self._start_gen
            self._await_save_done()
            args = json.loads(msg.args_json or '{}')
            if self._recorder is not None:
                # 1b-7 SG-B1: 前の記録が閉じないまま新しい教示が始まった
                #（メニューへ抜けて放棄した等）。前の点列は捨てる（.wip は残り、
                # 起動時に警告が出る）。黙って捨てないよう warn に残す。
                self.get_logger().warn(
                    f'記録中のまま新しい教示が始まったため前の記録を捨てる: '
                    f'route_id={self._route_id} ({self._recorder.point_count} 点)')
                # D162: 用意の間は points=0（画面が「用意中」と分かる）。
                self._close_recording()
                self._saved = False
            self._await_map_reset()
            if gen != self._start_gen:
                self.get_logger().info('用意の間に取りやめになったので記録を始めない')
                return
            route_id = args.get('route_id') or ''
            if not route_id:
                route_id = time.strftime('route_%Y%m%d_%H%M%S')
            self._route_id = route_id
            self._name = args.get('name') or route_id
            params = RouteRecordParams(
                sample_min_dist_m=self.get_parameter('sample_min_dist_m').value,
                sample_min_yaw_rad=self.get_parameter('sample_min_yaw_rad').value)
            self._recorder = RouteRecorderCore(params)
            # WS-9H-2: 新しい recorder は点数が 0 から数え直しになるので、前の教示の
            # 点数列が間引き比較に残らないよう自動保存の状態をまっさらに戻す。
            self._reset_autosave_state()
            # 1b-7 SG-B18: 連続性監視もまっさらに戻す（前の教示の基準・ラッチを
            # 引きずらない）。
            self._last_pose = None
            self._last_pose_ms = None
            self._broken = False
            self._odom_resync = False
            # WS-9K-E2: 新しい記録はまだ保存していないので saved を false に戻す。
            self._saved = False
            self._map_save_failed = False   # A-21: 前の保存の警告を引きずらない
            # WS-8B: 記録開始時に map TF があれば経路全体を map フレームで記録する。
            # 無ければ従来どおり /odom。フレームは記録中ずっと固定（混ぜない）。
            mp = self._map_pose()
            if mp is not None:
                self._frame_id = self._map_frame
                self._recorder.start(*mp)
            else:
                # WS-9D: odom 開始姿勢も自己位置源の選択結果を使う。
                op = self._odom_pose()
                if op is not None:
                    self._frame_id = 'odom'
                    self._recorder.start(*op)
                else:
                    self._frame_id = 'odom'
                    self.get_logger().warn('odom 未受信のため (0,0,0) で記録開始')
                    self._recorder.start(0.0, 0.0, 0.0)
            self._rec_clock.begin(self._now_ms())
            self.get_logger().info(
                f'記録開始: route_id={self._route_id} frame={self._frame_id}')
            self._manual_prep_seq = args.get('prep_seq')
            self._awaiting_first_rec = self._manual_prep_seq is not None
            if self._awaiting_first_rec:
                self._publish_record_ready()
        elif name == 'resume_record':
            if self._recorder is None:
                self.get_logger().warn('resume_record を受けたが記録中でない（無視）')
                return
            self._recorder.resume()
            if self._awaiting_first_rec:
                self._start_at_first_rec()
        elif name == 'finalize_route':
            self._handle_finalize_route()
        elif name == 'discard_route':
            self._start_gen += 1   # 用意の途中の start_record も取りやめる
            # 1b-7 SG-B3: W-4「いいえ」（破棄）。開いている記録をファイルに書かず
            # 捨てる。同名の既存 .json（あれば）・.prev には触らない。途中経過
            # .wip は消す（捨てた記録の残骸を残さない）。
            if self._saving:
                self.get_logger().warn('保存の書き出し中に discard_route を受けた（無視）')
                return
            if self._recorder is None:
                self.get_logger().warn('discard_route を受けたが記録中でない（無視）')
                return
            route_id = self._route_id
            self._discard_and_close()
            self.get_logger().info(f'記録を破棄した（保存しない）: route_id={route_id}')
        else:
            self.get_logger().debug(f"無視する effect: {name}")

    # ── 教示の保存（SAVING／SAVING_EXIT。SM-3.1.2-151〜-155） ──────────
    def _handle_finalize_route(self):
        """finalize_route の本体。結果を必ず /system/event に返す（FSM を待たせない）。

        - 書き出し中の二重の finalize_route は無視する（warn）。
        - 記録が無ければ evt.route_save_failed（reason=no_record）。
        - 書き出しの例外（ディスク満杯など）は捕まえ、記録を閉じずに
          evt.route_save_failed を返す（保存し直す・破棄するを選べるように）。
        - 成功は evt.route_saved、地図の画像が揃わなければ evt.route_saved_no_map。
          /route/status（saved=true）を先に出してから事象を出す。
        """
        with self._save_lock:
            if self._saving:
                self.get_logger().warn('保存の書き出し中に finalize_route を受けた（無視）')
                return
            self._saving = True
            self._last_save_result = None   # 前の保存の結果を流用しない
        result = None
        try:
            if self._recorder is None:
                self.get_logger().warn('finalize_route を受けたが記録中でない')
                result = ('evt.route_save_failed', {'reason': 'no_record'})
            else:
                self._await_stop_tail()
                self._writing = True
                try:
                    # WS-9H: 旧版退避(.prev)・原子的書き込み・途中経過(.wip)の後始末を
                    # finalize_route_file が一括で担う（EXCEPTION-LEDGER W-04 を CLOSED に）。
                    # 1b-7 SG-B1: 保存できたら必ず記録を閉じる（_finalize_and_close が
                    # self._recorder を None にする）。閉じないと SAVED 後にスティックへ
                    # 触れた resume_record で保存済みの記録が再開してしまう。
                    # 1b-7 SG-B1 追補: モードを出ただけでは保存も閉鎖もしない（_on_state は
                    # 見るだけ）。記録は明示の finalize_route（保存）か discard_route（破棄）
                    # でのみ閉じる。**失敗したときは閉じない**（保存し直せるように）。
                    dest, route = self._finalize_and_close()
                except Exception as e:   # noqa: BLE001
                    self.get_logger().error(f'教示の保存に失敗しました（記録は残します）: {e!r}')
                    self._saved = False
                    # 書き出しにかかった時間を「途絶」と誤検知しないよう基準の時刻を更新する
                    # （位置の飛びの検知 _last_pose は残す）。
                    if self._last_pose_ms is not None:
                        self._last_pose_ms = self._now_ms()
                    result = ('evt.route_save_failed', {'reason': str(e)[:200]})
                else:
                    if os.path.exists(previous_path(self._routes_dir, self._route_id)):
                        prev_name = os.path.basename(
                            previous_path(self._routes_dir, self._route_id))
                        self.get_logger().warn(
                            f'同名の経路があったため {prev_name} として退避しました')
                    # RouteData は point_count / length_m を持たない（route_to_dict の出力だけが持つ）
                    self.get_logger().info(
                        f'保存: {dest} ({len(route.points)} 点, '
                        f'{polyline_length(route.points):.2f} m)')
                    self._publish_routes_list()
                    result = (('evt.route_saved_no_map' if self._map_save_failed
                               else 'evt.route_saved'), {})
        finally:
            if result is None:   # 想定外（BaseException）でも FSM を待たせない
                result = ('evt.route_save_failed', {'reason': 'internal_error'})
            self._last_save_result = result
            self._writing = False
            self._saving = False
        # 教示系のモードにいるときだけ出す（IDLE の W-4「保存」や ESTOP 中は FSM に行が無く
        # 拒否の理由が残るだけ。ESTOP 中に終わった分は _status_timer の出し直しが届ける）。
        if owns_route_status(self._mode, recorder=True):
            self._publish_save_result(*result)

    # ── 教示（手動）の始まりと終わり（D162） ──────────────────
    def _publish_record_ready(self):
        """記録の用意ができた（state_manager がスティックを受け付け始める）。"""
        msg = StateEvent()
        msg.header.stamp = self.get_clock().now().to_msg()
        msg.event = 'evt.record_ready'
        msg.source_node = 'route_recorder'
        msg.arg_json = json.dumps({'prep_seq': self._manual_prep_seq})
        self._pub_event.publish(msg)

    def _start_at_first_rec(self):
        """最初にスティックを倒した所を経路の始点にする（SM-3.1.2-012・-015）。

        用意ができてから倒すまでに手で押して動かした分は経路に入れない。
        記録の座標系は start_record で決めたまま変えない。
        """
        self._awaiting_first_rec = False
        pose = self._record_frame_pose()
        if pose is None:
            return
        with self._save_lock:
            if self._recorder is None or self._broken:
                return
            self._recorder.start(*pose)
            self._last_pose = pose
            self._last_pose_ms = self._now_ms()

    def _record_frame_pose(self):
        """記録フレームの現在姿勢（無ければ None）。"""
        if self._frame_id == self._map_frame:
            return self._map_pose()
        # WS-9D: EKF 出力が新鮮ならそれ、古ければ生 odom にフォールバック。
        return self._odom_pose()

    def _await_stop_tail(self):
        """教示（手動）の保存は、止まりきるまで記録してから書き出す（D162）。

        倒したまま「保存」を押すと、状態の通知より effect が先に届くことが
        あるのでここでも区間を始める。区間はサンプルタイマが終わらせる。
        """
        if (self._manual_prep_seq is None or self._awaiting_first_rec
                or self._broken):
            return
        with self._save_lock:
            if (self._mode, self._state) == ('TEACH_MANUAL', 'REC'):
                self._tail.begin(self._now_ms())
        deadline = time.monotonic() + self._tail.max_ms / 1000.0 + 1.0
        while self._tail.active and time.monotonic() < deadline:
            time.sleep(0.05)

    def _publish_save_result(self, event: str, arg: dict):
        msg = StateEvent()
        msg.header.stamp = self.get_clock().now().to_msg()
        msg.event = event
        msg.source_node = 'route_recorder'
        msg.arg_json = json.dumps(arg)
        self._pub_event.publish(msg)

    def _await_save_done(self, timeout_sec: float = 120.0):
        """書き出し中なら終わるのを待つ（次の教示の開始・地図のリセットの前に呼ぶ）。"""
        deadline = time.monotonic() + timeout_sec
        while self._saving and time.monotonic() < deadline:
            time.sleep(0.1)
        if self._saving:
            self.get_logger().warn('保存の書き出しが終わらないまま続けます')

    def _on_state(self, msg: SystemState):
        entered_teach_sel = (
            msg.mode in ('TEACH_FOLLOW', 'TEACH_MANUAL')
            and msg.state == 'ROUTE_SEL'
            and not (self._mode in ('TEACH_FOLLOW', 'TEACH_MANUAL')
                     and self._state == 'ROUTE_SEL')
            # WP-TRANSIT-04: 「向く」をやめて TEACH_FOLLOW/CONFIRM から経路選択に
            # 戻っただけでは地図を作り直さない（戻るたびにまっさらな地図にしない）。
            and not (self._mode == 'TEACH_FOLLOW' and self._state == 'CONFIRM'))
        # D162: 教示（手動）の REC を抜けたら、止まりきるまで記録する。
        # REC に戻ったら区間は要らない（そのまま記録が続く）。状態と区間は
        # まとめて書き換える（_await_stop_tail が食い違いを読まないように）。
        with self._save_lock:
            was_manual_rec = (self._mode, self._state) == ('TEACH_MANUAL', 'REC')
            self._mode = msg.mode
            self._state = msg.state
            if msg.mode != 'TEACH_MANUAL':
                # 非常停止・手押しの間の扱いは今までどおり（積まない）。
                self._tail.cancel()
            elif msg.state == 'REC':
                if not self._saving:
                    self._tail.cancel()
            elif was_manual_rec and self._recorder is not None and not self._broken:
                self._tail.begin(self._now_ms())
        # #54: 数えるのは教示系の REC の間だけ（PAUSE・FINISH・保存中・
        # 非常停止などは止まる）。effect と状態のどちらが先でも数える。
        self._rec_clock.set_counting(
            msg.mode in ('TEACH_MANUAL', 'TEACH_FOLLOW') and msg.state == 'REC',
            self._now_ms())
        if entered_teach_sel and self._use_map_frame:
            self._start_map_reset()
        # 1b-7 SG-B18: 教示系を抜けたら連続性切れのラッチを下ろす
        # （T-TEACH-06 が IDLE へ抜けた・「終了」で IDLE へ抜けた。どちらも
        # W-4 が保存可否の判断を引き継ぐ）。ESTOP・手押しでは下ろさない
        # （戻ってから T-TEACH-06 が拾う）。
        if not owns_route_status(self._mode, recorder=True):
            self._broken = False
        # 最後の保存の結果は SAVING／SAVING_EXIT の間（と、その間に挟まる ESTOP・CARRY）
        # だけ持つ。ほかの状態を見たら捨てる（次の保存に前の失敗を流用しない）。
        if (self._last_save_result is not None and not self._saving
                and msg.state not in ('SAVING', 'SAVING_EXIT')
                and msg.mode not in ('ESTOP', 'CARRY')):
            self._last_save_result = None

    # ── 教示の入口での地図リセット ────────────────────────
    def _start_map_reset(self):
        """教示の経路選択に入ったら、地図をまっさらに戻す作業を別スレッドで始める。

        slam_toolbox の作り直しは数秒〜十数秒かかり、/system/state のコールバックを
        塞げない。start_record は _await_map_reset でこの完了を待つ。
        """
        t = self._reset_thread
        if t is not None and t.is_alive():
            return   # 前の作業がまだ走っている（状態の再送など）
        self._reset_thread = threading.Thread(
            target=self._reset_map_worker, name='teach_map_reset', daemon=True)
        self._reset_thread.start()

    def _await_map_reset(self, timeout_sec: float = 120.0):
        t = self._reset_thread
        if t is None:
            return
        if t.is_alive():
            self.get_logger().info('地図の作り直しが終わるのを待ってから記録を始めます')
            t.join(timeout=timeout_sec)
            if t.is_alive():
                self.get_logger().warn(
                    '地図の作り直しが終わらないまま記録を始めます（odom 記録になる可能性）')
        self._reset_thread = None

    def _map_tf_fresh(self, max_age_s: float = 1.0) -> bool:
        """map→base_link が取れ、しかも最近のもの（死んだ slam の最後の TF ではない）か。"""
        if self._tf_buffer is None:
            return False
        try:
            tf = self._tf_buffer.lookup_transform(
                self._map_frame, self._base_frame, rclpy.time.Time())
        except Exception:
            return False
        stamp = tf.header.stamp
        age = self.get_clock().now().nanoseconds / 1e9 - (stamp.sec + stamp.nanosec / 1e9)
        return age <= max_age_s

    def _reset_map_worker(self):
        # 保存の書き出し中に地図を作り直すと、保存しようとしている地図を消す。
        self._await_save_done()
        if not self._map_session_client.wait_for_service(timeout_sec=2.0):
            self.get_logger().warn(
                '地図をまっさらに戻せません: /map_session/open に接続できません'
                '（いまの地図の上に教示します）')
            return
        req = OpenMapSession.Request(slot='ROUTE', session_id='teach', mode='reset')
        try:
            resp, err = call_and_wait(self, self._map_session_client, req, 90.0)
        except Exception as e:   # noqa: BLE001
            self.get_logger().warn(f'地図をまっさらに戻せません: {e}')
            return
        if err or not resp.success:
            self.get_logger().warn(
                f'地図をまっさらに戻せません（いまの地図の上に教示します）: '
                f'{err or resp.message}')
            return
        # 新しい slam_toolbox が最初のスキャンを処理して map TF を出すまで待つ。
        deadline = time.monotonic() + 15.0
        while time.monotonic() < deadline:
            if self._map_tf_fresh():
                self.get_logger().info('地図をまっさらに戻しました（map TF 復帰を確認）')
                return
            time.sleep(0.2)
        self.get_logger().warn('地図は作り直したが map TF が戻らない（odom 記録になる可能性）')

    def _finalize_and_close(self):
        """現在の記録を RouteData に落とし finalize_route_file で保存して閉じる。

        map フレーム記録時だけ地図セッション ID を刻む（odom は ""＝制限しない）。
        呼び出し元（教示画面の「保存」・W-4「はい」）のどちらでも、保存後は必ず
        記録を閉じる（self._recorder = None）。いま閉じないと、SAVED 後に
        スティックへ触れた resume_record で保存済みの記録が再開してしまう。
        閉じたら状態を 1 回だけ publish し直す（_status_timer のモードゲートを
        通らない IDLE 等でも、WebUI の W-4 が saved=true を見て閉じられるように）。
        """
        route = self._recorder.finalize(
            self._route_id, self._name, self._now_ms(),
            frame_id=self._frame_id, map_session_id=self._current_session_for_route(),
            # 1b-7 SG-B12: 同名の録り直しは世代を進める（旧版は .prev へ）。
            generation=next_generation(self._routes_dir, self._route_id))
        dest = finalize_route_file(self._routes_dir, self._route_id,
                                   route_to_dict(route))
        # WS-9L: 経路が map フレームで記録されたときだけ、地図を凍結保存する
        # （route_id をセッション ID にして /map_session/open save）。経路の保存
        # が成功した直後に呼ぶ。失敗しても経路の保存は成功扱いのまま（_saved は
        # 真）で、warn に残し、A-21 で map_save_failed を立てて画面に警告を出す。
        if self._frame_id == self._map_frame:
            self._map_save_failed = not self._save_map_for_route(self._route_id)
        # WS-9K-E2: ファイルに書けた（finalize_route_file が例外なしで返った）
        # ときだけ true。「保存しました」はこれを見る。FSM の SAVED は見ない。
        self._saved = True
        self._close_recording()
        self._publish_status_snapshot()
        return dest, route

    def _save_map_for_route(self, route_id: str) -> bool:
        """教示の地図を /map_session/open で凍結保存する。

        戻り値は「保存後に地図の画像（pgm/yaml）が揃ったか」（A-21）。揃わなければ
        warn を出し、呼び出し側が RouteStatus.map_save_failed を立てる。
        """
        if not self._map_session_client.wait_for_service(timeout_sec=1.0):
            self.get_logger().warn(
                f'地図を保存できなかったので再生できない可能性がある: '
                f'/map_session/open に接続できません (id={route_id})')
            return self._has_saved_map(route_id)
        # 送る側で正規化する（route_record_core._safe_id と同じ規則）。経路 JSON の
        # 保存名（finalized_path が内部で _safe_id する）と地図ファイル名を一致させる
        # ため。受ける側（slam_control_logic）は未正規化 id を拒否するだけ。
        session_id = _safe_id(route_id)
        req = OpenMapSession.Request(
            slot='ROUTE', session_id=session_id, mode='save')
        try:
            _resp, err = call_and_wait(
                self, self._map_session_client, req, 30.0)
        except Exception as e:   # noqa: BLE001
            self.get_logger().warn(
                f'地図を保存できなかったので再生できない可能性がある: {e} '
                f'(id={route_id})')
            return self._has_saved_map(route_id)
        if err:
            self.get_logger().warn(
                f'地図を保存できなかったので再生できない可能性がある: {err} '
                f'(id={route_id})')
        # 応答が成功でも、slam_control が占有格子の書き出しに失敗していれば
        # pgm/yaml は無い（A-21）。再生側（replay_runner._route_pgm_base）と
        # 同じ判定で、実際に使えるかどうかを見る。
        saved = self._has_saved_map(route_id)
        if saved:
            self.get_logger().info(f'地図を保存しました: {route_id}')
        return saved

    def _has_saved_map(self, route_id: str) -> bool:
        """経路 id に対応する地図の画像（pgm＋yaml）が揃っているか。

        判定は replay_runner._route_pgm_base と同じ（揃っていなければ再生は
        localize_quality='unknown' の始点決め打ちになる）。
        """
        base = os.path.join(self._routes_dir, _safe_id(route_id))
        return os.path.exists(base + '.pgm') and os.path.exists(base + '.yaml')

    def _close_recording(self):
        """記録を閉じて自動保存の状態もまっさらに戻す。

        finalize_route（保存）・discard_route（破棄）の両方が通る唯一の箇所。
        モードを出ただけではここを通らない（1b-7 SG-B1。非常停止・手押しから
        戻って続きから記録する）。
        """
        self._recorder = None
        self._manual_prep_seq = None
        self._awaiting_first_rec = False
        self._tail.cancel()
        self._rec_clock.close(self._now_ms())
        self._broken = False
        self._reset_autosave_state()

    def _discard_and_close(self):
        """開いている記録を保存せず捨てて閉じる（W-4「いいえ」）。

        同名の既存 .json・.prev には触らない。途中経過 .wip は消す。
        閉じたら状態を 1 回だけ publish し直す（points=0 を見て WebUI の W-4 が
        閉じられるように。_status_timer のモードゲートは通らない）。
        """
        self._close_recording()
        self._saved = False
        wip = autosave_path(self._routes_dir, self._route_id)
        if os.path.exists(wip):
            os.remove(wip)
        self._publish_status_snapshot()

    def _on_odom(self, msg: Odometry):
        p = msg.pose.pose.position
        self._pose = (p.x, p.y, _yaw_from_quat(msg.pose.pose.orientation))
        now_ms = self._now_ms()
        self._raw_sample = (self._pose, now_ms)
        # D162: 止まったかは車輪の実測（/odom の速度）で判断する。
        with self._save_lock:
            self._tail.on_speed(msg.twist.twist.linear.x,
                                msg.twist.twist.angular.z, now_ms)

    def _on_odom_filtered(self, msg: Odometry):
        p = msg.pose.pose.position
        self._filtered_sample = (
            (p.x, p.y, _yaw_from_quat(msg.pose.pose.orientation)), self._now_ms())

    # ── タイマ ────────────────────────────────────────────
    def _odom_pose(self):
        """自己位置源の選択を通した odom フレームの現在 pose（無ければ None）。"""
        pose, source = pick_odom_source(
            self._filtered_sample, self._raw_sample,
            self._now_ms(), self._odom_stale_ms)
        self._note_odom_source(source)
        return pose

    def _note_odom_source(self, source):
        """自己位置源が切り替わったときだけ 1 回ログする（毎ティック出さない）。"""
        if source == self._current_source:
            return
        prev = self._current_source
        self._current_source = source
        if prev is None:
            return  # 初回は切替ではない（移り変わりの起点）ので出さない
        # 1b-7 SG-B18: 生死両方の出所がある間の切替（filtered↔raw）は姿勢が
        # 段差を持ちうるので、次サンプルの飛び判定を 1 回だけ飛ばす（基準置換）。
        # 片方消滅（→None・None→）は飛ばさない（途絶・復帰の飛びは見る）。
        if prev is not None and source is not None:
            self._odom_resync = True
        if source == 'raw' and prev == 'filtered':
            self.get_logger().info(
                f'自己位置源を filtered → raw に切替'
                f'（EKF 出力が {self._odom_stale_ms}ms 途絶）')
        elif source is None:
            self.get_logger().info('自己位置源が利用不可（filtered/raw 両方途絶）')
        else:
            self.get_logger().info(f'自己位置源を {prev} → {source} に切替')

    def _sample_timer(self):
        # 記録が開いている間は FSM の状態によらず連続性を見る（ESTOP・手押し・
        # PAUSE 中の移動も掴む）。点の追加は REC の間と、教示（手動）で REC を
        # 抜けてから止まりきるまで（D162）。
        if self._recorder is None or self._writing:
            return   # 書き出し中は点の追加も連続性の判定も止める
        # 記録フレームに合わせて pose を取る。map フレーム記録中に TF が
        # 一時的に切れたらそのサンプルは飛ばす（フレームを混ぜない）。
        pose = self._record_frame_pose()
        self._update_continuity(pose, self._now_ms())
        # 1b-7 SG-B18: 連続性が切れたら点の追加を凍結する（切れ目以降の点を
        # 混ぜない。切れ目までの点列は保存・破棄の判断に残す）。
        with self._save_lock:
            if self._writing or self._recorder is None:
                return
            if self._broken:
                self._tail.cancel()
                return
            if pose is not None and (self._state == 'REC' or self._tail.active):
                self._recorder.add_pose(*pose)
            if self._tail.poll(self._now_ms()) and pose is not None:
                self._recorder.add_end(*pose)

    def _update_continuity(self, pose, now_ms):
        """自己位置の連続性を更新し、切れたら evt.record_broken を出す（SG-B18）。

        pose は記録フレームの現在姿勢（無ければ None）。切れ目の条件と
        しきい値は route_record_core の純関数（pose_gap_broken／
        pose_jump_broken）。ラッチ後は凍結したまま（T-TEACH-06 が IDLE へ
        抜けるまで出し続けるのは _status_timer）。
        """
        if self._broken:
            return
        if self._odom_resync:
            # 自己位置源の切替直後: 前回姿勢との比較が無意味なので基準だけ置く。
            self._odom_resync = False
            if pose is not None:
                self._last_pose = pose
                self._last_pose_ms = now_ms
            return
        if pose is None:
            if pose_gap_broken(self._last_pose_ms, now_ms,
                               self._record_gap_timeout_ms):
                self._on_record_broken('gap')
            return
        if pose_jump_broken(self._last_pose, pose, self._record_jump_m):
            self._on_record_broken('jump')
            return
        self._last_pose = pose
        self._last_pose_ms = now_ms

    def _on_record_broken(self, reason: str):
        """連続性切れをラッチし、即時 1 回 evt.record_broken を出す。"""
        self._broken = True
        self.get_logger().warn(
            f'教示の記録の連続性が切れたため記録を凍結した（{reason}）: '
            '保存可否を問う')
        self._publish_record_broken()

    def _publish_record_broken(self):
        """evt.record_broken を /system/event に出す（T-TEACH-06 の入口）。"""
        msg = StateEvent()
        msg.header.stamp = self.get_clock().now().to_msg()
        msg.event = 'evt.record_broken'
        msg.source_node = 'route_recorder'
        msg.arg_json = '{}'
        self._pub_event.publish(msg)

    def _build_status_msg(self):
        """_status_timer と _publish_status_snapshot が共有する RouteStatus 組み立て。

        戻り値は (msg, preview_points)。publish は呼び出し側が行う。
        """
        msg = RouteStatus()
        stamp = self.get_clock().now().to_msg()
        msg.header.stamp = stamp
        msg.target_index = -1   # 記録側は目標点を持たない
        # 1b-7 S-13: 記録開始時の向き（S-13「開始時の向き」表示用。Spec-webui.md
        # §3.6）。RouteRecorderCore.start が確定した値をそのまま載せる。
        # 記録を開いていないときは 0（msg の既定。画面は points>0 のときだけ出す）。
        msg.start_yaw = float(self._recorder.start_yaw) \
            if self._recorder is not None else 0.0
        # 1b-11 SG-B14: 記録側は has_map を出さない（常に false）。
        # 地図の有無は再生側（replay_runner）が load_route で判定する。
        msg.has_map = False
        # WS-9K-E2: 「ファイルに書けたか」を載せる（FSM の SAVED ではない）。
        msg.saved = self._saved
        # A-21: 保存したのに地図の画像（pgm/yaml）が揃わなかったか。
        # S-13 が「保存しました」に警告を添える。
        msg.map_save_failed = self._map_save_failed
        if self._recorder is None:
            msg.state = self._state or 'NONE'
            msg.recorded_m = 0.0
            msg.points = 0
            msg.elapsed_sec = 0.0
            preview_points = []
        else:
            msg.state = self._state or 'NONE'
            msg.recorded_m = float(self._recorder.recorded_m)
            msg.points = self._recorder.point_count
            msg.elapsed_sec = self._rec_clock.elapsed_sec(self._now_ms())
            preview_points = decimate_polyline(self._recorder.points,
                                               self._preview_max_points)
        return msg, preview_points, stamp

    def _publish_status_snapshot(self):
        """閉じた直後の状態を 1 回だけ無条件で publish する。

        _status_timer は教示系モードのときだけ出す（owns_route_status）。
        保存・破棄の直後は IDLE 等にいることがあり、そのままでは WebUI の
        W-4 が saved=true（保存済み）・points=0（破棄済み）を見られない。
        閉鎖時の 1 回だけはモードゲートを通さず出す（定期配信はしないので
        WS-9Q の交互配信は起こさない）。
        """
        msg, _preview_points, _stamp = self._build_status_msg()
        self._pub_status.publish(msg)

    def _status_timer(self):
        # pose は専用の 10Hz タイマ（pose_period_ms）で出す。ここでは出さない。
        msg, preview_points, stamp = self._build_status_msg()
        # WS-9Q: 教示系モードのときだけ出す。再生中も出していたため points=0 が
        # replay_runner の実データと交互配信になり、state_manager の route_loaded が
        # 往復して「再生」が拒否されていた（実機 2026-09-04）。
        # /route/preview は WS-6.4 で同じ理由から既にゲート済みだった。
        if owns_route_status(self._mode, recorder=True):
            self._pub_status.publish(msg)
        # #4: 記録中だけ /route/preview を出す（空 Path を出すと再生側と交互配信になり
        # WebUI のプレビューが点滅する）。フレームは記録中の経路フレーム。
        if self._recorder is not None and preview_points:
            self._pub_preview.publish(_points_to_path(
                preview_points, frame_id=self._frame_id, stamp=stamp))
        # WS-9H: 記録中だけ、間隔が来て点が増えていたら途中経過を .wip へ自動保存する。
        self._maybe_autosave()
        # 1b-7 SG-B18: 連続性切れのラッチ中は、教示系にいる間出し続ける。
        # ESTOP・手押し中に切れた場合、FSM はその場では拾えない（T-TEACH-06 は
        # 教示系モードの行）。戻ってから拾って IDLE へ抜ける。
        if (self._broken and self._recorder is not None and not self._saving
                and owns_route_status(self._mode, recorder=True)):
            self._publish_record_broken()
        # D162: 用意ができた知らせは、倒すまで出し直す（取りこぼし対策）。
        if (self._awaiting_first_rec and self._recorder is not None
                and self._mode == 'TEACH_MANUAL' and self._state == 'PAUSE'):
            self._publish_record_ready()
        # 保存の結果の出し直し（SM-3.1.2-151〜-155）。FSM が SAVING／SAVING_EXIT の間だけ。
        # 書き出し中は出さない。取りこぼしや、非常停止・手押しの間に終わった分を、
        # 戻ってきた SAVING* で届ける。
        result = self._last_save_result
        if (result is not None and not self._saving
                and owns_route_status(self._mode, recorder=True)
                and self._state in ('SAVING', 'SAVING_EXIT')):
            self._publish_save_result(*result)

    def _reset_autosave_state(self):
        """自動保存の間引き用の記録をまっさらに戻す。

        start_record は毎回新しい RouteRecorderCore を作り点数が 0 から数え直しに
        なるため、前の教示の点数が残っていると 2 本目の自動保存が丸ごと抑止される。
        resume_record は同じ recorder を使い続けるので呼ばない。
        """
        self._last_autosave_s = 0.0
        self._last_autosaved_points = 0
        self._autosave_logged = False

    def _maybe_autosave(self):
        """記録中に途中経過を 1 世代前と混ざらない .wip へ定期的に保存する。

        専用タイマは持たない（executor 負荷を読みにくくするため）。_status_timer の
        中から前回時刻と比べて間隔が来たときだけ書く。点が増えていない間は同じ内容を
        書き直さない。ログは最初の 1 回だけ出す（毎回出さない。ログで CPU を食う前科）。
        """
        if self._recorder is None or self._saving or self._autosave_period_s <= 0:
            return
        if self._recorder.point_count <= self._last_autosaved_points:
            return   # 点が増えていないときは書かない
        now_s = time.monotonic()
        if now_s - self._last_autosave_s < self._autosave_period_s:
            return
        route = self._recorder.finalize(
            self._route_id, self._name, self._now_ms(), frame_id=self._frame_id,
            map_session_id=self._current_session_for_route())
        path = autosave_path(self._routes_dir, self._route_id)
        save_route_atomic(path, route_to_dict(route))
        if not self._autosave_logged:
            self.get_logger().info(f'教示の途中経過を自動保存しています: {path}')
            self._autosave_logged = True
        self._last_autosave_s = now_s
        self._last_autosaved_points = self._recorder.point_count

    # ── 起動時チェック ─────────────────────────────────────
    def _warn_leftover_autosaves(self):
        """前回の教示が保存されずに終わった証拠（消し損ねた .wip）を warn で列挙する。

        自動で復元まではしない（FSM の状態を作り直す必要があり範囲が大きい）。
        """
        if not os.path.isdir(self._routes_dir):
            return
        for fname in sorted(os.listdir(self._routes_dir)):
            if fname.endswith('.wip'):
                path = os.path.join(self._routes_dir, fname)
                self.get_logger().warn(
                    f'前回の教示の途中経過が残っています: {path}'
                    f'（保存されずに終了した可能性）。使うときは .json にリネームしてください')

    # ── 経路一覧 publish ──────────────────────────────────
    def _publish_routes_list(self):
        with self._catalog_lock:
            infos = []
            cache = {}
            if os.path.isdir(self._routes_dir):
                # WS-9H: .wip/.prev は一覧に出さない（list_finalized_route_files）。
                for fname in list_finalized_route_files(self._routes_dir):
                    path = os.path.join(self._routes_dir, fname)
                    try:
                        st = os.stat(path)
                        stamp = (st.st_mtime_ns, st.st_size, st.st_ino)
                        cached = self._route_info_cache.get(path)
                        if cached is None or cached[0] != stamp:
                            cached = (stamp, *self._read_route_info(path))
                    except Exception as e:   # noqa: BLE001
                        self.get_logger().warn(
                            f'経路 JSON を読み込めないため skip: {path}: {e}')
                        continue
                    cache[path] = cached
                    _stamp, info, frame_id = cached
                    # 地図の画像は JSON と別に増減するので、配るたびに有無を見る。
                    info.has_picture = self._has_picture(path, frame_id)
                    infos.append(info)
            self._route_info_cache = cache
            self._pub_routes.publish(RouteList(routes=infos))
        self.get_logger().debug(f'/route/catalog を publish: {len(infos)} 件')

    def _publish_trash(self):
        """D158: 戻せるもの（新しく消した順）。空になったことも出す。"""
        infos = []
        for entry, route_id, _files in list_trash(self._routes_dir):
            try:
                path = os.path.join(entry, _safe_id(route_id) + '.json')
                info, frame_id = self._read_route_info(path)
                info.has_picture = self._has_picture(path, frame_id)
            except Exception:   # noqa: BLE001
                # 読めなくても順番は崩さない（戻すのは先頭の id）。
                info = RouteInfo(name=route_id)
            info.id = route_id
            infos.append(info)
        self._pub_trash.publish(RouteList(routes=infos))

    def _has_picture(self, json_path, frame_id) -> bool:
        """経路 JSON と並ぶ地図の画像があるか（/route/preview が絵を返す条件と同じ）。"""
        base = json_path[:-len('.json')]
        return (frame_id == self._map_frame
                and os.path.isfile(base + '.pgm') and os.path.isfile(base + '.yaml'))

    def _read_route_info(self, path):
        """経路 JSON から (RouteInfo, frame_id)。has_picture は呼び出し側が入れる。"""
        with open(path, encoding='utf-8') as f:
            route = route_from_dict(json.load(f))
        info = RouteInfo()
        info.id = route.id
        info.name = route.name
        info.generation = route.generation
        info.length_m = float(polyline_length(route.points))
        info.point_count = len(route.points)
        info.start_yaw = float(route.start_yaw)
        info.recorded_at = _ms_to_time(route.recorded_at_ms)
        shape = decimate_polyline(route.points, CATALOG_PREVIEW_POINTS)
        info.preview_x = [float(p[0]) for p in shape]
        info.preview_y = [float(p[1]) for p in shape]
        return info, route.frame_id

    # ── ユーティリティ ────────────────────────────────────
    def _now_ms(self) -> int:
        return self.get_clock().now().nanoseconds // 1_000_000


def _ms_to_time(ms: int) -> TimeMsg:
    """エポックからのミリ秒を builtin_interfaces/Time に変換する。"""
    t = TimeMsg()
    t.sec = int(ms // 1000)
    t.nanosec = int((ms % 1000) * 1_000_000)
    return t


def main(args=None):
    rclpy.init(args=args)
    node = RouteRecorder()
    # WS-9L: /system/effect コールバック内から /map_session/open を同期的に呼ぶため
    # MultiThreadedExecutor + ReentrantCallbackGroup を使う（slam_control.py と同じ
    # 構成。単一スレッド executor だと応答コールバックが動けず保存で固まる）。
    # WS-9U: call_and_wait はポーリング中に worker スレッドを塞ぐので下限 4 本。
    executor = MultiThreadedExecutor(num_threads=4)
    node._executor = executor
    executor.add_node(node)
    try:
        executor.spin()
    finally:
        node.destroy_node()
        rclpy.shutdown()


if __name__ == '__main__':
    main()
