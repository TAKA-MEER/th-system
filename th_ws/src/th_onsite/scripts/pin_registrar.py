#!/usr/bin/env python3
# ============================================================
# pin_registrar — 試験場内の待機場所/配電盤ピン登録 (WP-ONSITE-01)
# ============================================================
# /system/effect の begin_two_point / place_pin / reject_register を受け、
# /onsite/two_point (TwoPointPress) の 2 点押下で試験員の map 姿勢から
# ゴール①(P1) と向き(yaw) を決め、evt.register_ok / evt.two_point_done /
# evt.register_rejected を /system/event へ publish する。
# place_pin で venue/pins.yaml へ永続化し /onsite/pins (PinList, transient_local) を
# 再 publish。起動時に pins.yaml を読み込み直す（再起動後もピンが残る）。
# /onsite/edit_pin で改名・削除・登録し直し（壁の判定は新規の登録と同じ。D152）、
# /onsite/register_pin (TWO_POINT) で直接登録。
#
# 純コア (two_point_core) に方位・距離・対象妥当性・base_link→map 合成を寄せる。
# 登録の対象妥当性は走行時の 500ms 猶予を効かせない（Spec-onsite §3.5）。
import datetime
import json
import math
import os
import threading
import time
import uuid

import yaml

import rclpy
from rclpy.callback_groups import ReentrantCallbackGroup
from rclpy.executors import MultiThreadedExecutor
from rclpy.node import Node
from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
                       QoSReliabilityPolicy)

import tf2_ros

from geometry_msgs.msg import PoseStamped
from nav_msgs.msg import OccupancyGrid
from std_msgs.msg import Header
from std_srvs.srv import Trigger
from th_system_msgs.msg import (MapSessionStatus, PanelArrival, PanelProgress,
                                Pin, PinList, PersonStatus, PinWarning,
                                StateEffect, StateEvent, SystemState)
from th_system_msgs.srv import EditPin, RegisterPin, ResolvePin, TwoPointPress

from th_onsite.panel_progress_core import PanelProgress as ProgressCore
from th_onsite.pin_clearance_core import (
    cell_occupied, clearance_verdict, nearest_lethal_distance, retreat_helps,
    retreat_pose, retreat_search_pose,
)
from th_onsite.pin_order_core import move_panel, reorder_panels
from th_onsite.robot_pose_register_core import build_pin_from_robot_pose
from th_onsite.two_point_core import (
    TwoPointParams, compose_map_pose, is_target_valid, short_drag_message,
    spacing_ok, two_point_yaw,
)


def _yaw_from_quat(q) -> float:
    """クォータニオン (w,x,y,z フィールドを持つ) から yaw [rad] を返す。"""
    return math.atan2(
        2.0 * (q.w * q.z + q.x * q.y),
        1.0 - 2.0 * (q.y * q.y + q.z * q.z))


def _load_pins(path) -> list:
    if not os.path.exists(path):
        return []
    try:
        with open(path, 'r', encoding='utf-8') as f:
            data = yaml.safe_load(f) or {}
        return data.get('pins', []) or []
    except Exception:
        return []


def _dump_pins(path, pins, map_instance_id=''):
    # WS-9AL(2026-09-11): map_instance_id はこのピン群が有効だった地図の
    # 生存世代（slam_control の /map_session/status から。Spec-onsite.md §3.5）。
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        yaml.safe_dump({'pins': pins, 'map_instance_id': map_instance_id}, f,
                       allow_unicode=True, default_flow_style=False)
    os.replace(tmp, path)


def _load_pins_instance_id(path) -> str:
    try:
        with open(path, 'r', encoding='utf-8') as f:
            return str((yaml.safe_load(f) or {}).get('map_instance_id') or '')
    except Exception:
        return ''


def _load_progress(path, logger):
    """着いた配電盤の記録を読む。壊れていれば空から始める（起動は続ける）。"""
    if not os.path.exists(path):
        return None
    try:
        with open(path, 'r', encoding='utf-8') as f:
            data = yaml.safe_load(f)
        if not isinstance(data, dict):
            raise ValueError('中身が辞書でない')
        return data
    except Exception as e:
        logger.warn(f'着いた配電盤の記録が読めないので空から始めます ({path}): {e}')
        return None


# この間は 2 点指示の判断待ちを残す（「はい」で REGISTER へ戻る）
INTERRUPT_MODES = ('ESTOP', 'CARRY')
NOT_IN_REGISTER_MESSAGE = '非常停止・手押しの間は登録できません。解除して戻ってから選んでください'
ON_WALL_MESSAGE = '壁の上には登録できません。壁の無い所へ動かしてください'
# SM-3.1.2-167: 作っていた地図を失っている間の登録・位置の登録し直し
VENUE_LOST_MESSAGE = ('地図の作成が途切れたので登録できません。'
                      '「終了」して入り直し、前回の続きから始めるか、新しく作ってください')


def _dump_progress(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        yaml.safe_dump(data, f, allow_unicode=True, default_flow_style=False)
    os.replace(tmp, path)


class PinRegistrar(Node):
    def __init__(self):
        super().__init__('pin_registrar')

        # ── パラメータ ──────────────────────────────────────
        # W-13 解除: 挙動値（間隔・確信度・壁判定）は registry.yaml 駆動。
        # launch が渡す生成 yaml が上書きし、そちらが正になる。既定値は
        # 起動単体のフォールバックとして残す。
        # 移さないもの: venue_dir（パス）・map_frame/base_frame（フレーム名）。
        # 調整値ではなく配線設定のため registry の対象外
        # （th_config_manager/tunable_targets.py と同じ考え方）。
        self.declare_parameter('venue_dir', '/root/th_data/venue')
        self.declare_parameter('two_point_min_spacing_m', 0.30)
        self.declare_parameter('min_confidence', 0.50)
        self.declare_parameter('map_frame', 'map')
        self.declare_parameter('base_frame', 'base_link')
        # WS-9AB: 登録座標が壁に近すぎると Nav2 が経路を引けず PANEL_NAV/BLOCKED
        # に張り付く。登録時に距離を測って警告する。
        # WS-9AC(2026-09-11): 測る先は global costmap ではなく /map（slam_toolbox
        # の占有格子・膨張なし）。costmap は動く障害物も乗る＝ROBOT_POSE 登録時に
        # 操作者自身の足が近傍にマークされて誤警告になり得る上、地図作成中に
        # 付いた幽霊マーク（Spec-onsite.md §6.1）も拾ってしまう。「壁までの距離」は
        # 静的な地図形状の問題なので /map を見るのが筋（Spec-onsite.md §3.5「壁から
        # 0.45m 以上」にしきい値もそのまま合わせられる）。
        self.declare_parameter('pin_min_clearance_m', 0.45)
        self.declare_parameter('pin_min_clearance_panel_m', 0.81)
        self.declare_parameter('pin_retreat_max_m', 1.0)
        self.declare_parameter('pin_lethal_threshold', 65)  # /map の占有値。一般的な occupied しきい値
        self.declare_parameter('pin_clearance_search_r_m', 1.2)

        venue_dir = self.get_parameter('venue_dir').value
        self._pins_path = os.path.join(venue_dir, 'pins.yaml')
        os.makedirs(venue_dir, exist_ok=True)
        self._params = TwoPointParams(
            min_spacing_m=float(self.get_parameter('two_point_min_spacing_m').value),
            min_confidence=float(self.get_parameter('min_confidence').value))
        self._map_frame = self.get_parameter('map_frame').value
        self._base_frame = self.get_parameter('base_frame').value
        self._pin_min_clearance_m = float(
            self.get_parameter('pin_min_clearance_m').value)
        self._pin_min_clearance_panel_m = float(
            self.get_parameter('pin_min_clearance_panel_m').value)
        self._pin_retreat_max_m = float(
            self.get_parameter('pin_retreat_max_m').value)
        self._pin_lethal_threshold = int(
            self.get_parameter('pin_lethal_threshold').value)
        self._pin_search_r_m = float(
            self.get_parameter('pin_clearance_search_r_m').value)

        # ── 状態 ────────────────────────────────────────────
        self._accepting = False          # begin_two_point 受け取り後の受付中状態
        self._kind = ""                  # "HOME" / "PANEL"
        self._p1 = None                  # (map_x, map_y)
        self._yaw = None
        self._static_map = None          # 直近の /map（壁近接チェック用。WS-9AC）
        # WS-9AB: 壁近接警告を出して操作者の判断待ちのピン。
        # {'kind', 'x', 'y', 'yaw', 'via': 'two_point'|'robot_pose'|'map_tap'|'reregister'}
        # 割り込みを見るための 'mode'・'map_instance_id'（警告を出した時点の値）も持つ。
        # reregister（D152）はさらに 'pin_id'・'new_name' を持つ。
        self._pending_warn = None
        self._mode = None                # 直近の /system/state の mode
        self._state = None               # 同じく state
        # 地図の世代が変わって捨てた 2 点指示を、FSM に断り切れていない（_flush_rejection）
        self._reject_owed = False
        # SM-3.1.2-167: 作っていた会場地図を失っている（/map_session/status）。
        # 失った地図に合わない位置が混ざるので、登録と位置の登録し直しを断る。
        self._venue_map_lost = False
        # /onsite/two_point の押下は service コールバック上で受ける（再入）。
        # 直近の対象 (/person/status) を保持して押下時点で変換する。
        self._person = None              # 直近 PersonStatus
        self._pins = _load_pins(self._pins_path)
        # WS-9AL(2026-09-11): 現在の VENUE 地図の生存世代（slam_control の
        # /map_session/status から）。ピンを保存するたび pins.yaml へ書き込み、
        # /onsite/pins にも乗せる。値が届く前（起動直後）は空文字のまま
        # （その間に保存されたピンは「不明」扱いになり、後で slam_control 側の
        # 突き合わせが安全側＝不一致として扱う）。
        self._map_instance_id = ''
        # ピンを保存した時点の地図の生存世代（pins.yaml の値）。/onsite/pins に
        # 載せるのはこちら。いまの地図の値を載せると、制御系を起動し直したとき
        # 保存した地図と必ず食い違い、待機場所の姿勢が使われなくなる。
        self._pins_instance_id = _load_pins_instance_id(self._pins_path)

        # D126・D127: 着いた配電盤の記録と「次の配電盤」（panel_progress_core）。
        self._progress_path = os.path.join(venue_dir, 'panel_progress.yaml')
        saved = _load_progress(self._progress_path, self.get_logger())
        self._progress = ProgressCore(saved)
        self._progress_saved = self._progress.to_dict() if saved else None
        self._progress_sent = None
        self._progress_lock = threading.RLock()

        self._tf_buffer = tf2_ros.Buffer()
        self._tf_listener = tf2_ros.TransformListener(self._tf_buffer, self)

        # ── QoS ─────────────────────────────────────────────
        effect_qos = QoSProfile(depth=10, reliability=QoSReliabilityPolicy.RELIABLE,
                                history=QoSHistoryPolicy.KEEP_LAST)
        event_qos = QoSProfile(depth=10, reliability=QoSReliabilityPolicy.RELIABLE,
                               history=QoSHistoryPolicy.KEEP_LAST)
        pins_qos = QoSProfile(depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
                              durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
                              history=QoSHistoryPolicy.KEEP_LAST)

        sub_cbg = ReentrantCallbackGroup()

        # ── Subscribers ─────────────────────────────────────
        self.create_subscription(StateEffect, '/system/effect', self._on_effect,
                                 effect_qos, callback_group=sub_cbg)
        # /person/status は 10Hz の処理済みストリーム。publisher（person_tracker_bridge /
        # stub）は既定 QoS（RELIABLE / VOLATILE, depth 10）なので合わせる。
        # TRANSIENT_LOCAL で購読すると VOLATILE publisher と非互換になり 1 通も来ない。
        self.create_subscription(PersonStatus, '/person/status', self._on_person,
                                 10, callback_group=sub_cbg)
        # WS-9AC(2026-09-11): slam_toolbox の /map（transient_local）。壁近接
        # チェック用。global costmap と違って膨張も動く障害物マークも乗らない。
        # 未受信のときはチェックをスキップ（fail-open）。
        self.create_subscription(OccupancyGrid, '/map',
                                 self._on_static_map, pins_qos, callback_group=sub_cbg)
        # WS-9AL: slam_control が publish する VENUE 地図の生存世代。
        self.create_subscription(MapSessionStatus, '/map_session/status',
                                 self._on_map_session_status, pins_qos,
                                 callback_group=sub_cbg)

        # ── Publishers ──────────────────────────────────────
        self._pub_event = self.create_publisher(
            StateEvent, '/system/event', event_qos)
        self._pub_pins = self.create_publisher(PinList, '/onsite/pins', pins_qos)
        # WP-ONSITE-02: SUMMON のゴール（2点指示の P1=yaw）を venue_navigator へ。
        # transient_local で latched し、mode が SUMMON に入った時に読めるようにする。
        self._pub_summon_goal = self.create_publisher(
            PoseStamped, '/onsite/summon_goal', pins_qos)
        # D126・D127: 着いた盤と次の行き先。画面はこれを表示するだけ。
        self._pub_progress = self.create_publisher(
            PanelProgress, '/onsite/panel_progress', pins_qos)
        # WS-9AB: 壁近接警告（latched）。WebUI が 3 択ダイアログを出す。
        self._pub_pin_warning = self.create_publisher(
            PinWarning, '/onsite/pin_warning', pins_qos)
        self._publish_pin_warning(None)  # 起動時は active:false を latch

        # ── Services ────────────────────────────────────────
        self.create_service(TwoPointPress, '/onsite/two_point', self._on_two_point,
                            callback_group=sub_cbg)
        self.create_service(RegisterPin, '/onsite/register_pin', self._on_register_pin,
                            callback_group=sub_cbg)
        self.create_service(EditPin, '/onsite/edit_pin', self._on_edit_pin,
                            callback_group=sub_cbg)
        # WS-9AB: 壁近接警告が出ているピンの扱いを決める（place / retreat / cancel）。
        self.create_service(ResolvePin, '/onsite/resolve_pin', self._on_resolve_pin,
                            callback_group=sub_cbg)
        # WS-9Y: 前日の地図・ピンをまとめて破棄する（S-20「新しい試験日として
        # 開始」。/slam_control/discard_map とセットで呼ばれる想定。単発の
        # 編集・削除（/onsite/edit_pin）と違い、全件を一括で消す）。
        self.create_service(Trigger, '/onsite/reset_pins', self._on_reset_pins,
                            callback_group=sub_cbg)

        # 起動時に既存ピンを publish（再起動後も残る）
        self._publish_pins()

        # D126・D127: 着いたかの判定の入力。state は途中の値を落とさないよう depth 10。
        state_qos = QoSProfile(depth=10, reliability=QoSReliabilityPolicy.RELIABLE,
                               durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
                               history=QoSHistoryPolicy.KEEP_LAST)
        self.create_subscription(SystemState, '/system/state', self._on_state,
                                 state_qos, callback_group=sub_cbg)
        self.create_subscription(PanelArrival, '/onsite/panel_goal',
                                 self._on_panel_goal, pins_qos,
                                 callback_group=sub_cbg)
        self.create_timer(0.2, self._on_progress_timer, callback_group=sub_cbg)
        self.get_logger().info(
            f'pin_registrar 起動 (pins_path={self._pins_path}, '
            f'pins={len(self._pins)} 件)')

    # ── 座標変換 ──────────────────────────────────────────
    def _map_pose(self):
        """map→base_link TF から (x, y, yaw) を返す。取れなければ None。

        非ブロッキング。バッファに既にあるものだけ読む（route_recorder と同じ流儀）。
        """
        try:
            tf = self._tf_buffer.lookup_transform(
                self._map_frame, self._base_frame, rclpy.time.Time())
        except Exception:
            return None
        t = tf.transform.translation
        return (t.x, t.y, _yaw_from_quat(tf.transform.rotation))

    def _target_map_pose(self):
        """直近の対象(base_link 相対)を、押下時点の TF で map 座標に変換する。

        2 点指示の各押下時点で個別に変換する（ロボットが動いていても各点が正しい
        map 座標になる）。対象が無い・剛体の座標合成に失敗 → None。
        """
        if self._person is None:
            return None
        mp = self._map_pose()
        if mp is None:
            return None
        robot_x, robot_y, robot_yaw = mp
        mx, my = compose_map_pose(
            robot_x, robot_y, robot_yaw,
            float(self._person.position.x), float(self._person.position.y))
        return (mx, my)

    # ── 対象妥当性 ────────────────────────────────────────
    def _target_valid(self) -> tuple:
        """対象の妥当性判定。lost / 信頼度不足で (False, reason_key)。

        登録では走行時の 500ms 猶予を効かせない（Spec-onsite §3.5）。
        """
        if self._person is None:
            return False, "no_target"
        ok, _msg = is_target_valid(self._person.is_lost,
                                   float(self._person.confidence), self._params)
        if not ok:
            return False, "target_lost" if self._person.is_lost else "low_confidence"
        return True, "ok"

    # ── /system/event publish ─────────────────────────────
    def _emit_event(self, event: str, arg_json: str = "{}"):
        ev = StateEvent()
        ev.header.stamp = self.get_clock().now().to_msg()
        ev.event = event
        ev.source_node = 'pin_registrar'
        ev.arg_json = arg_json
        self._pub_event.publish(ev)
        self.get_logger().info(f'/system/event 発行: {event}')

    def _publish_summon_goal(self, p1, yaw):
        """SUMMON 受理時にゴール(P1=map xy, yaw)を /onsite/summon_goal へ publish。"""
        ps = PoseStamped()
        ps.header.stamp = self.get_clock().now().to_msg()
        ps.header.frame_id = 'map'
        ps.pose.position.x = float(p1[0])
        ps.pose.position.y = float(p1[1])
        ps.pose.position.z = 0.0
        ps.pose.orientation.z = math.sin(float(yaw) / 2.0)
        ps.pose.orientation.w = math.cos(float(yaw) / 2.0)
        self._pub_summon_goal.publish(ps)
        self.get_logger().info(
            f'/onsite/summon_goal 発行 (x={p1[0]:.3f}, y={p1[1]:.3f}, '
            f'yaw={yaw:.3f})')

    # ── /onsite/pins publish ──────────────────────────────
    def _pin_to_msg(self, p) -> Pin:
        """pin dict → Pin メッセージ。yaw→quaternion 変換もここで行う。

        _publish_pins()（一覧 publish）と ROBOT_POSE 登録の response.pin の
        両方から使う（重複コードを増やさない）。
        """
        pin = Pin()
        pin.id = p.get('id', '')
        pin.name = p.get('name', '')
        pin.kind = p.get('kind', '')
        pose = p.get('pose', {}) or {}
        pin.pose.position.x = float(pose.get('x', 0.0))
        pin.pose.position.y = float(pose.get('y', 0.0))
        pin.pose.orientation.z = math.sin(float(pose.get('yaw', 0.0)) / 2.0)
        pin.pose.orientation.w = math.cos(float(pose.get('yaw', 0.0)) / 2.0)
        pin.registered_at.sec = int(p.get('registered_at', 0))
        return pin

    def _save_pins(self, rebase_kind=None):
        """ピンを pins.yaml へ書く。ピンの世代は「位置を決めた地図」の世代。

        rebase_kind は、いまの地図の上で位置を決めたピンの種類（登録・登録し直し）か、
        全部消したときの 'ALL'。改名・順番・1 件の削除は None で、世代は前のまま
        （位置は前の地図のものだから）。いまの世代がまだ届かず分からないときは、
        配電盤の位置決めでは前の世代を残し、待機場所の位置決めでは '' にする
        （どの地図の姿勢か分からないものを、地図を開く初期姿勢に使わない）。
        """
        if rebase_kind == 'ALL' or (rebase_kind and (
                self._map_instance_id or rebase_kind == 'HOME')):
            self._pins_instance_id = self._map_instance_id
        _dump_pins(self._pins_path, self._pins, self._pins_instance_id)

    def _publish_pins(self):
        pl = PinList()
        pl.header = Header()
        pl.header.stamp = self.get_clock().now().to_msg()
        for p in self._pins:
            pl.pins.append(self._pin_to_msg(p))
        pl.map_instance_id = self._pins_instance_id
        self._pub_pins.publish(pl)
        # ピンの増減・順番はすべてここを通る。記録と次の行き先を同じ所で合わせる。
        with self._progress_lock:
            self._progress.on_pins([
                (m.id, m.kind, m.pose.position.x, m.pose.position.y)
                for m in pl.pins])
            self._sync_progress()

    # ── D126・D127: 着いた配電盤と次の行き先 ───────────────
    def _sync_progress(self):
        """日付を当て、変わっていれば保存して出す（_progress_lock を持って呼ぶ）。"""
        # 時計は PC のローカル時刻（走らせたまま 0 時をまたいでも消える）。
        self._progress.on_date(datetime.date.today().isoformat())
        data = self._progress.to_dict()
        if data != self._progress_saved:
            try:
                _dump_progress(self._progress_path, data)
                self._progress_saved = data
            except OSError as e:
                self.get_logger().warn(f'着いた配電盤の記録を保存できません: {e}',
                                       throttle_duration_sec=30.0)
        visited, last, kind, next_id = self._progress.snapshot()
        out = (tuple(visited), last, kind, next_id)
        if out == self._progress_sent:
            return
        self._progress_sent = out
        msg = PanelProgress()
        msg.header.stamp = self.get_clock().now().to_msg()
        msg.visited_ids = visited
        msg.last_id = last
        msg.next_kind = kind
        msg.next_id = next_id
        self._pub_progress.publish(msg)

    def _on_state(self, msg: SystemState):
        self._mode = msg.mode
        self._state = msg.state
        pw = self._pending_warn
        if pw is not None and pw['via'] == 'two_point':
            # 非常停止・手押しは「はい」で REGISTER に戻るので残す。それ以外へ出たら
            # もう戻らない（REGISTER へ入るのは新しい登録だけ）。
            # _p1・_yaw は消さない。2 回目の押し直しが通ると、この知らせが
            # place_pin より先に届くことがある。
            if not self._in_register() and msg.mode not in INTERRUPT_MODES:
                self.get_logger().info(
                    f'pin_warning を取り下げた（{msg.mode}/{msg.state} に変わった）')
                self._clear_pin_warning()
        elif pw is not None and pw['mode'] not in (None, msg.mode):
            self._drop_superseded_warning(f'モードが {msg.mode} に変わった')
        if self._reject_owed:
            if self._in_register():
                self._flush_rejection()
            elif msg.mode not in INTERRUPT_MODES:
                self._reject_owed = False
        with self._progress_lock:
            self._progress.on_mode(msg.mode, msg.state)
            self._sync_progress()

    def _on_panel_goal(self, msg: PanelArrival):
        with self._progress_lock:
            self._progress.on_panel_goal(msg.panel_id)
            self._sync_progress()

    def _on_progress_timer(self):
        mp = self._map_pose()
        with self._progress_lock:
            self._progress.on_pose(time.monotonic(), None if mp is None else mp[:2])
            self._sync_progress()

    # ── /system/effect 受信 ───────────────────────────────
    def _on_effect(self, msg: StateEffect):
        name = msg.name
        if name == 'begin_two_point':
            args = json.loads(msg.args_json or '{}')
            self._accepting = True
            self._kind = args.get('kind', 'PANEL')
            self._p1 = None
            self._yaw = None
            self._reject_owed = False
            self._clear_pin_warning()
            self.get_logger().info(
                f'begin_two_point 受付中開始 (kind={self._kind})')
            if self._venue_map_lost and self._kind != 'SUMMON':
                self._abort_two_point('地図を失っている')
        elif name == 'place_pin':
            self._place_pin_effect()
        elif name == 'reject_register':
            self._accepting = False
            self._p1 = None
            self._yaw = None
            self._reject_owed = False
            self._clear_pin_warning()
            self.get_logger().info('reject_register: 受付中状態を破棄 (副作用なし)')

    # ── place_pin: 直近の (P1, yaw, kind) からピン生成・永続化 ──
    def _place_pin_effect(self):
        # effect（place_pin）からも来る。失った後に届いたものは書かない。
        if self._venue_map_lost:
            self.get_logger().warn('place_pin: 地図を失っているのでピンを立てない')
            return
        if self._p1 is None or self._yaw is None:
            self.get_logger().warn(
                'place_pin: P1/yaw が未確定のためピン生成スキップ')
            return
        x1, y1 = self._p1
        if self._kind == 'HOME':
            # HOME は 1 個のみ（既存があれば置換）
            self._pins = [p for p in self._pins if p.get('kind') != 'HOME']
        new_pin = build_pin_from_robot_pose(
            self._kind, x1, y1, float(self._yaw), self._pins)
        self._pins.append(new_pin)
        pid = new_pin['id']
        self._save_pins(self._kind)
        self._publish_pins()
        self.get_logger().info(
            f'place_pin: ピン登録 {pid} (kind={self._kind}, '
            f'x={x1:.3f}, y={y1:.3f}, yaw={self._yaw:.3f})')
        # 登録後は受付中状態を元に戻す
        self._accepting = False
        self._p1 = None
        self._yaw = None

    # ── /person/status 受信 ───────────────────────────────
    def _on_person(self, msg: PersonStatus):
        self._person = msg

    # ── /map 受信 ──────────────────────────────────────────
    def _on_static_map(self, msg: OccupancyGrid):
        self._static_map = msg

    # ── WS-9AL: /map_session/status 受信 ──────────────────
    def _on_venue_map_lost(self):
        """作っていた地図を失った。登録の途中と判断待ちは、ピンを立てずにやめる。"""
        pw = self._pending_warn
        registering = (self._mode, self._state) == ('PREP', 'REGISTER')
        if ((self._accepting and self._kind != 'SUMMON') or registering
                or (pw is not None and pw['via'] == 'two_point')):
            self._abort_two_point('地図を失った')
        else:
            self._drop_superseded_warning('地図を失った')

    def _on_map_session_status(self, msg: MapSessionStatus):
        # venue_map_lost は slot に依らない値なので、slot を見る前に読む。
        was_lost = self._venue_map_lost
        self._venue_map_lost = bool(msg.venue_map_lost)
        if self._venue_map_lost and not was_lost:
            self._on_venue_map_lost()
        if msg.slot != 'VENUE':
            return
        with self._progress_lock:
            self._progress.on_venue(msg.mode, msg.instance_id)
            self._sync_progress()
        if msg.instance_id == self._map_instance_id:
            return
        self._map_instance_id = msg.instance_id   # 次にピンを保存するときの世代
        pw = self._pending_warn
        if pw is not None and pw['map_instance_id'] != msg.instance_id:
            self._drop_superseded_warning('地図の世代が変わった')
        # 2 点指示は、判断待ちでも①を押しただけでも、座標が前の地図のものになる。
        # SUMMON は登録ではないので対象にしない。
        first_point = (self._accepting and self._p1 is not None
                       and self._kind != 'SUMMON')
        if first_point or (pw is not None and pw['via'] == 'two_point'):
            self._abort_two_point('地図の世代が変わった')

    # ── WS-9AB/9AC: 壁近接チェック ────────────────────────
    def _min_clearance_for(self, kind):
        """kind ごとの壁からの最小距離（#33: 盤は 0.81、待機場所は 0.45）。"""
        if kind == 'PANEL':
            return self._pin_min_clearance_panel_m
        return self._pin_min_clearance_m

    def _on_wall(self, x, y):
        """(x, y)[map] が壁そのもの（占有セル）の上か。/map 未受信は False。"""
        m = self._static_map
        if m is None or not m.data:
            return False
        return cell_occupied(list(m.data), m.info.width, m.info.height,
                             m.info.resolution, m.info.origin.position.x,
                             m.info.origin.position.y, x, y,
                             self._pin_lethal_threshold)

    def _check_clearance(self, x, y, kind=None):
        """(x, y)[map] の壁からの距離[m] と判定を返す。

        /map 未受信 → (inf, 'ok')（計測不能で登録を止めない＝fail-open）。
        """
        m = self._static_map
        if m is None or not m.data:
            return float('inf'), 'ok'
        info = m.info
        d = nearest_lethal_distance(
            list(m.data), info.width, info.height, info.resolution,
            info.origin.position.x, info.origin.position.y,
            x, y, self._pin_search_r_m, self._pin_lethal_threshold)
        return d, clearance_verdict(d, self._min_clearance_for(kind))

    def _retreat_search(self, x, y, yaw, kind):
        """退避先を純関数で探す。publish と resolve で同じ結果を使う（#33）。"""
        m = self._static_map
        min_m = self._min_clearance_for(kind)
        if m is None or not m.data:
            rx, ry = retreat_pose(x, y, yaw, 0.0)
            return rx, ry, float('inf')
        info = m.info
        return retreat_search_pose(
            list(m.data), info.width, info.height, info.resolution,
            info.origin.position.x, info.origin.position.y,
            x, y, yaw, min_m, self._pin_retreat_max_m,
            self._pin_search_r_m, self._pin_lethal_threshold)

    def _map_resolution_m(self):
        m = self._static_map
        return float(m.info.resolution) if m is not None else 0.0

    def _retreat_ok(self, x, y, yaw, nearest_m, kind=None):
        """退避後の座標で測り直し、「離して登録」が効くか（#74・判定は 1 か所）。"""
        rx, ry, after_m = self._retreat_search(x, y, yaw, kind)
        return retreat_helps(float(nearest_m), after_m,
                             self._min_clearance_for(kind),
                             self._map_resolution_m())

    def _publish_pin_warning(self, pending):
        """pending（{'kind','x','y','yaw','nearest_m'} or None）から PinWarning を出す。"""
        w = PinWarning()
        if pending is None:
            w.active = False
        else:
            kind = pending.get('kind', '')
            rx, ry, _after_m = self._retreat_search(
                pending['x'], pending['y'], pending['yaw'], kind)
            w.active = True
            w.kind = kind
            w.nearest_m = float(pending.get('nearest_m', 0.0))
            w.min_m = float(self._min_clearance_for(kind))
            w.retreat_x = float(rx)
            w.retreat_y = float(ry)
            w.retreat_yaw = float(pending['yaw'])
            w.retreat_ok = self._retreat_ok(
                pending['x'], pending['y'], pending['yaw'], w.nearest_m, kind)
        self._pub_pin_warning.publish(w)

    def _hold_pin_warning(self, kind, x, y, yaw, nearest_m, via, **extra):
        self._pending_warn = {
            'kind': kind, 'x': x, 'y': y, 'yaw': yaw,
            'nearest_m': nearest_m, 'via': via,
            'mode': self._mode, 'map_instance_id': self._map_instance_id,
            **extra,   # 出し直しは最初の値を引き継ぐ
        }
        self._publish_pin_warning(self._pending_warn)
        self.get_logger().warn(
            f'pin_warning: {kind} が壁から {nearest_m:.2f}m（推奨 '
            f'{self._min_clearance_for(kind):.2f}m 以上）。操作者の判断待ち')

    def _clear_pin_warning(self):
        self._pending_warn = None
        self._publish_pin_warning(None)

    def _in_register(self):
        """FSM が登録の受付中か。/system/state が未受信なら True（止めない）。"""
        return self._mode is None or (self._mode, self._state) == ('PREP', 'REGISTER')

    def _abort_two_point(self, why):
        """2 点指示の登録を打ち切り、FSM も REGISTER から出す。"""
        self.get_logger().warn(f'2 点指示の登録を打ち切った（{why}）')
        self._accepting = False
        self._p1 = None
        self._yaw = None
        self._clear_pin_warning()
        self._reject_owed = True
        self._flush_rejection()

    def _flush_rejection(self):
        """非常停止・手押しの間は FSM が受けないので、REGISTER に戻るまで持っておく。"""
        if self._in_register():
            args = ({'reason': 'venue_mapping_lost'} if self._venue_map_lost
                    else {'reason': 'map_changed'})
            self._emit_event('evt.register_rejected', json.dumps(args))

    def _drop_superseded_warning(self, why):
        """別の登録・登録し直しや割り込みで、判断待ちを捨てる。

        two_point の判断待ちは FSM が REGISTER で待っているので、ここでは捨てない
        （_on_state と _on_map_session_status が扱う）。
        """
        pw = self._pending_warn
        if pw is None or pw['via'] == 'two_point':
            return
        self.get_logger().info(f'pin_warning を取り下げた（{why}）')
        self._clear_pin_warning()

    @staticmethod
    def _wall_warning_text(nearest_m):
        return (f'壁から {nearest_m:.2f}m しかありません。'
                'このまま登録 / 離して登録 / やめる を選んでください')

    # ── /onsite/resolve_pin (ResolvePin) ──────────────────
    def _on_resolve_pin(self, request, response):
        pw = self._pending_warn
        if pw is None:
            response.success = False
            response.message = '処理待ちのピン警告がありません'
            return response
        if pw['via'] == 'two_point' and not self._in_register():
            # FSM が REGISTER でない間の register_ok・rejected は捨てられる
            response.success = False
            response.message = NOT_IN_REGISTER_MESSAGE
            return response
        action = request.action
        if self._venue_map_lost and action != 'cancel':
            response.success = False
            response.message = VENUE_LOST_MESSAGE
            return response
        rereg = pw['via'] == 'reregister'
        if action == 'cancel':
            if pw['via'] == 'two_point':
                self._emit_event('evt.register_rejected',
                                 json.dumps({'reason': 'pin_close_to_wall_cancelled'}))
            if not rereg:   # 登録し直しは受付中の状態を使っていない
                self._accepting = False
                self._p1 = None
                self._yaw = None
            self._clear_pin_warning()
            response.success = True
            response.message = '登録をやめました'
            return response

        if action == 'retreat':
            x, y, d = self._retreat_search(pw['x'], pw['y'], pw['yaw'], pw.get('kind', ''))
            # WS-9AC(2026-09-11): 退避後も無条件に登録していた。狭い場所では
            # 1 回の退避（既定 0.30m）でもまだ壁に近いことがあるので、退避後の
            # 座標を新しい基準にして再チェックする。まだ近ければ登録せず、
            # 警告を出し直して操作者にもう一度選ばせる。
            verdict = clearance_verdict(d, self._min_clearance_for(pw.get('kind', '')))
            # #74: 下がっても離れない向き（壁と平行・後ろにも壁）は、座標も
            # 警告も変えずに拒否する（Publish 側の retreat_ok と同じ判定）。
            if not retreat_helps(float(pw['nearest_m']), d,
                                 self._min_clearance_for(pw.get('kind', '')),
                                 self._map_resolution_m()):
                response.success = False
                response.message = ('下がっても壁から離れません。'
                                    '向きか位置を変えて登録し直してください')
                return response
            if verdict == 'warn':
                extra = {k: v for k, v in pw.items() if k not in
                         ('kind', 'x', 'y', 'yaw', 'nearest_m', 'via')}
                self._hold_pin_warning(pw['kind'], x, y, pw['yaw'], d, pw['via'],
                                       **extra)
                response.success = False
                min_m = self._min_clearance_for(pw.get('kind', ''))
                response.message = (
                    f'退避しても壁から {d:.2f}m しか離れません（推奨 '
                    f'{min_m:.2f}m 以上）。もう一度「離して登録」で'
                    'さらに退避するか、やめてください')
                return response
        elif action == 'place':
            x, y = pw['x'], pw['y']
        else:
            response.success = False
            response.message = f'未知の action: {action}'
            return response

        if rereg:
            pin = next((p for p in self._pins
                        if p.get('id') == pw['pin_id']), None)
            self._clear_pin_warning()
            if pin is None:
                response.success = False
                response.message = 'ピンが見つかりません'
                return response
            self._apply_pose(pin, x, y, pw['yaw'], pw['new_name'])
        else:
            self._p1 = (x, y)
            self._yaw = pw['yaw']
            self._kind = pw['kind']
            self._clear_pin_warning()
        if pw['via'] == 'two_point':
            # FSM は REGISTER のまま → evt.register_ok で place_pin effect を呼ばせる
            self._emit_event('evt.register_ok',
                             json.dumps({'kind': self._kind,
                                         'yaw': round(float(self._yaw), 3)}))
        elif not rereg:
            # ROBOT_POSE / MAP_TAP は FSM を経由しない → その場で置く
            self._place_pin_effect()
        response.success = True
        response.message = ('壁から離して登録しました' if action == 'retreat'
                            else 'そのまま登録しました')
        return response

    # ── /onsite/two_point (TwoPointPress) ─────────────────
    @staticmethod
    def _set_point(response, p1):
        """返事に①の記録点を入れる（D156。画面の仮のピンの位置）。"""
        response.has_point = True
        response.x, response.y = float(p1[0]), float(p1[1])

    def _on_two_point(self, request, response):
        purpose = request.purpose
        index = request.index
        response.yaw = 0.0

        # 呼び寄せ（SUMMON）は登録ではないので断らない。
        if self._venue_map_lost and self._kind != 'SUMMON':
            response.accepted = False
            response.reject_reason_key = 'venue_mapping_lost'
            return response

        if not self._accepting:
            response.accepted = False
            response.reject_reason_key = 'no_pending'
            return response

        # 対象妥当性（登録は走行時の 500ms 猶予を効かせない）
        valid, reason_key = self._target_valid()
        if not valid:
            response.accepted = False
            response.reject_reason_key = reason_key
            self._emit_event('evt.register_rejected',
                             json.dumps({'reason': reason_key}))
            self.get_logger().warn(
                f'two_point 拒否 (index={index}, reason={reason_key})')
            return response

        # 対象の map 姿勢。TF が無い（SLAM 未起動）ときは no_map_tf
        tm = self._target_map_pose()
        if tm is None:
            response.accepted = False
            response.reject_reason_key = 'no_map_tf'
            self._emit_event('evt.register_rejected',
                             json.dumps({'reason': 'no_map_tf'}))
            self.get_logger().warn('two_point 拒否: no_map_tf')
            return response

        if index == 1:
            self._p1 = tm
            response.accepted = True
            response.reject_reason_key = ''
            self._set_point(response, tm)
            self.get_logger().info(f'P1 記録 (map {tm[0]:.3f}, {tm[1]:.3f})')
            return response

        # index == 2
        if self._p1 is None:
            response.accepted = False
            response.reject_reason_key = 'no_first_point'
            return response

        ok, dist = spacing_ok(self._p1[0], self._p1[1], tm[0], tm[1],
                              self._params)
        if not ok:
            response.accepted = False
            response.reject_reason_key = 'two_point_too_close'
            self._emit_event('evt.register_rejected',
                             json.dumps({'reason': 'two_point_too_close',
                                         'dist': round(dist, 3)}))
            self.get_logger().warn(
                f'two_point 拒否: two_point_too_close (dist={dist:.3f})')
            return response

        yaw = two_point_yaw(self._p1[0], self._p1[1], tm[0], tm[1])
        self._yaw = yaw
        # 下の register_ok を受けた place_pin が _p1 を消すので、先に返事へ入れる
        self._set_point(response, self._p1)
        response.accepted = True
        response.yaw = float(yaw)
        response.reject_reason_key = ''

        if purpose == 'SUMMON':
            self._emit_event('evt.two_point_done',
                             json.dumps({'yaw': round(float(yaw), 3)}))
            self._publish_summon_goal(self._p1, yaw)
            # WS-9AF(2026-09-11): SUMMON は _place_pin_effect() を経由しない
            # （ピンとして永続化しない）ので、そちらがやる _accepting=False を
            # ここで明示する。次に begin_two_point{kind:SUMMON} が来れば
            # どのみち再武装されるが、それまで開いたままにしない。
            self._accepting = False
        else:
            # WS-9AB: 壁近接チェック。近すぎたら evt.register_ok を出さず、
            # /onsite/pin_warning を立てて操作者の判断待ちにする（FSM は REGISTER のまま）。
            nearest_m, verdict = self._check_clearance(self._p1[0], self._p1[1], self._kind)
            if verdict == 'warn':
                self._hold_pin_warning(self._kind, self._p1[0], self._p1[1],
                                       float(yaw), nearest_m, 'two_point')
                response.reject_reason_key = 'pin_close_to_wall'
            else:
                self._emit_event('evt.register_ok',
                                 json.dumps({'kind': self._kind,
                                             'yaw': round(float(yaw), 3)}))
        self.get_logger().info(
            f'P2 記録・確定 (map {tm[0]:.3f}, {tm[1]:.3f}, '
            f'dist={dist:.3f}, yaw={yaw:.3f}, purpose={purpose})')
        return response

    # ── /onsite/register_pin (RegisterPin) ────────────────
    def _on_register_pin(self, request, response):
        self._drop_superseded_warning('別の登録が始まった')
        if self._venue_map_lost:
            response.success = False
            response.message = VENUE_LOST_MESSAGE
            return response
        if request.method == 'PLANE':
            # WAIVER(demo): W-08 — 方式 B (LiDAR 平面登録) は未実装
            response.success = False
            response.message = '方法B(平面登録)は未実装です'
            return response
        if request.method == 'ROBOT_POSE':
            # 機体姿勢での直接登録: その場で完了する処理（2 点指示のような
            # 受付状態を経由しない）。FSM の REGISTER 状態には関与しない。
            return self._on_register_pin_robot_pose(request, response)
        if request.method == 'MAP_TAP':
            return self._on_register_pin_map_tap(request, response)
        if request.method != 'TWO_POINT':
            response.success = False
            response.message = f'未知の方法: {request.method}'
            return response

        # TWO_POINT: begin_two_point を受けていない直接登録。
        # 内部で受付状態を開き、2 点押下フローをそのまま通す。
        self._accepting = True
        self._kind = request.kind
        self._p1 = None
        self._yaw = None
        response.success = True
        response.message = '2点指示で直接登録を開始しました (P1 を押してください)'
        return response

    def _on_register_pin_robot_pose(self, request, response):
        """ROBOT_POSE: 機体の現在姿勢 (map→base_link TF) をそのまま登録する。

        2 点指示と違い、対象検出や 2 点押下を要さず、現在の機体位置・向きで
        その場でピンを作って永続化する。_map_pose()（TF から (x,y,yaw) を取得）
        と _place_pin_effect()（pin 生成・永続化・publish の共通処理）を
        そのまま使い回し、response.pin には登録したピンを詰める
        （_publish_pins() と同じ yaw→quaternion 変換を _pin_to_msg で共有）。
        """
        mp = self._map_pose()
        if mp is None:
            response.success = False
            response.message = '自己位置（地図座標）が取得できません'
            return response
        # WS-9AB: 壁近接チェック（2 点指示と同じ。ROBOT_POSE は FSM を経由しないので
        # /onsite/pin_warning を立てて /onsite/resolve_pin の判断を待つ）。
        nearest_m, verdict = self._check_clearance(mp[0], mp[1], request.kind)
        if verdict == 'warn':
            self._hold_pin_warning(request.kind, mp[0], mp[1], mp[2],
                                   nearest_m, 'robot_pose')
            response.success = False
            response.message = self._wall_warning_text(nearest_m)
            return response
        self._p1 = (mp[0], mp[1])
        self._yaw = mp[2]
        self._kind = request.kind
        self._place_pin_effect()
        response.success = True
        response.pin = self._pin_to_msg(self._pins[-1])
        response.message = '機体の現在姿勢で登録しました'
        return response

    def _on_register_pin_map_tap(self, request, response):
        """MAP_TAP: 地図タップの2点 (map frame) から pose を決めて登録する。

        ①=request.tap1_*（ゴール位置）、②=request.tap2_*（向きを与えるためだけの
        点。保存されない）。2 点指示（§3.1）と同じ意味論・同じ計算式
        （two_point_core）を、人物追跡の実座標ではなくタップ座標に適用する。
        """
        ok, dist = spacing_ok(request.tap1_x, request.tap1_y,
                              request.tap2_x, request.tap2_y, self._params)
        if not ok:
            response.success = False
            response.message = short_drag_message(dist, self._params.min_spacing_m)
            return response

        # 壁そのものを指した場合は警告ではなく即時拒否（3択の「そのまま登録」を
        # 選べる余地を与えない。実世界の物理制約が無いタップ特有の問題）。
        if self._on_wall(request.tap1_x, request.tap1_y):
            response.success = False
            response.message = ON_WALL_MESSAGE
            return response

        yaw = two_point_yaw(request.tap1_x, request.tap1_y,
                            request.tap2_x, request.tap2_y)

        nearest_m, verdict = self._check_clearance(request.tap1_x, request.tap1_y, request.kind)
        if verdict == 'warn':
            self._hold_pin_warning(request.kind, request.tap1_x, request.tap1_y,
                                   yaw, nearest_m, 'map_tap')
            response.success = False
            response.message = self._wall_warning_text(nearest_m)
            return response

        self._p1 = (request.tap1_x, request.tap1_y)
        self._yaw = yaw
        self._kind = request.kind
        self._place_pin_effect()
        response.success = True
        response.pin = self._pin_to_msg(self._pins[-1])
        response.message = '地図タップで登録しました'
        return response

    # ── /onsite/edit_pin (EditPin) ────────────────────────
    def _on_edit_pin(self, request, response):
        # R-5（D60・D64）: 配電盤の順番変更（前へ／後へ・まとめて決める）。
        # 順番変更が指定されたら、削除以外の編集より先に処理する。
        move = int(getattr(request, 'move', 0) or 0)
        order_ids = list(getattr(request, 'order_ids', []) or [])
        if move != 0 or order_ids:
            target = next((p for p in self._pins
                           if p.get('id') == request.id), None)
            if target is None:
                response.success = False
                response.message = 'ピンが見つかりません'
                return response
            if target.get('kind') != 'PANEL':
                response.success = False
                response.message = '順番を変えられるのは地点だけです'
                return response
            if order_ids:
                new_pins, err = reorder_panels(self._pins, order_ids)
            else:
                new_pins, err = move_panel(self._pins, request.id, move)
            if err:
                response.success = False
                response.message = err
                return response
            self._pins = new_pins
            self._save_pins()
            self._publish_pins()
            response.success = True
            response.message = '順番を変えました'
            return response
        for p in self._pins:
            if p.get('id') == request.id:
                if request.is_delete:
                    self._pins.remove(p)
                    pw = self._pending_warn
                    if pw is not None and pw.get('pin_id') == request.id:
                        self._drop_superseded_warning('そのピンが消された')
                    self._save_pins()
                    self._publish_pins()
                    response.success = True
                    response.message = 'ピンを削除しました'
                    return response
                # SG-B16: 同じ id のまま位置と向きを登録し直す（名前は維持。
                # new_name が非空なら改名も同時に行う）。id は振り直さない。
                if request.update_pose:
                    if self._venue_map_lost:
                        response.success = False
                        response.message = VENUE_LOST_MESSAGE
                        return response
                    return self._reregister(p, request, response)
                # 改名。判断待ちの登録し直しが古い名前で上書きしないようにする
                pw = self._pending_warn
                if pw is not None and pw.get('pin_id') == request.id:
                    pw['new_name'] = ''
                p['name'] = request.new_name
                self._save_pins()
                self._publish_pins()
                response.success = True
                response.message = 'ピンを改名しました'
                return response
        response.success = False
        response.message = 'ピンが見つかりません'
        return response

    def _reregister(self, pin, request, response):
        """登録し直し（D152）。壁の扱いは新規の地図タップ登録と同じ。"""
        pw = self._pending_warn
        if pw is not None and pw['via'] == 'two_point':
            # 上書きすると FSM が REGISTER のまま抜けられなくなる
            response.success = False
            response.message = '先に、壁の警告が出ている登録をどうするか選んでください'
            return response
        self._drop_superseded_warning('別の登録し直しが始まった')
        x, y, yaw = float(request.x), float(request.y), float(request.yaw)
        if self._on_wall(x, y):
            response.success = False
            response.message = ON_WALL_MESSAGE
            return response
        kind = pin.get('kind')
        nearest_m, verdict = self._check_clearance(x, y, kind)
        if verdict == 'warn':
            self._hold_pin_warning(
                kind, x, y, yaw, nearest_m, 'reregister',
                pin_id=pin.get('id'), new_name=request.new_name)
            response.success = False
            response.message = self._wall_warning_text(nearest_m)
            return response
        self._apply_pose(pin, x, y, yaw, request.new_name)
        response.success = True
        response.message = 'ピンの位置を登録し直しました'
        return response

    def _apply_pose(self, pin, x, y, yaw, new_name):
        """同じ id のピンの位置と向きを書き換える（new_name が非空なら改名も）。"""
        pose = pin.setdefault('pose', {})
        pose['x'], pose['y'], pose['yaw'] = float(x), float(y), float(yaw)
        if new_name:
            pin['name'] = new_name
        self._save_pins(pin.get('kind'))
        self._publish_pins()

    # ── /onsite/reset_pins (Trigger) ──────────────────────
    def _on_reset_pins(self, request, response):
        """全ピンを消す（WS-9Y「新しい試験日として開始」）。

        /onsite/edit_pin の 1 件削除と違い、pins.yaml を空にして一括で消す。
        FSM を経由しない（discard_map と同じくスタンドアロン）。
        """
        n = len(self._pins)
        self._pins = []
        self._save_pins('ALL')
        self._publish_pins()
        self._clear_pin_warning()
        response.success = True
        response.message = f'ピンをすべて削除しました ({n} 件)'
        self.get_logger().info(f'reset_pins: {n} 件のピンを削除しました')
        return response


def main(args=None):
    rclpy.init(args=args)
    node = PinRegistrar()
    executor = MultiThreadedExecutor(num_threads=4)  # WS-9U 以降の下限保証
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
