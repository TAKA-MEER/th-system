#!/usr/bin/env python3
"""onsite_sim_flow.py — Gazebo 上で試験場内の流れ（PREP → 当日）を駆動する WebUI の代役。

機体が無いとき観客向け表示（dg-system）などを確かめるため、Gazebo の sim で
前日（会場地図の作成と待機場所・配電盤ピンの登録・保存）から当日
（会場地図を開く → 配電盤へ → 待機場所へ）までを、開発モードを使わず通常の
状態機械で最後まで流す。代役は WebUI（S-20／S-21）が使う口だけを使う:

  - `/system/trigger` の `ui.enter_mode` / `ui.save` / `ui.finish` / `ui.goto`
  - `/slam_control/set_mapping`（地図作成の開始。WebUI の入口と同じ条件で呼ぶ）
  - `/onsite/reset_pins`（前回のピンの掃除。新しい試験日として開始と同じ口）
  - `/onsite/register_pin`（HOME は `ROBOT_POSE`、PANEL は `MAP_TAP`＝方式 C）
  - `/onsite/resolve_pin`（壁近接の警告が出たら `place`。WebUI の 3 択と同じ）
  - `/map_session/open`（slot VENUE・mode reload。当日の会場地図を開く）
  - `/onsite/select_pin`（行き先の選択）→ `ui.goto` `{"kind": "PANEL"}` / `{"kind": "HOME"}`

画面の在席は `/ui/active_screen` を 2 Hz で送り続ける（S-20／S-21。無いと
`zone: NA`・`speed_limit: stop` で `/cmd_vel` が 0 のままになる）。

流れ:
  1. `/system/state` が IDLE になるのを待つ。
  2. 前日（PREP）: 地図作成に入り、待機場所ピンをいまの機体姿勢で、配電盤ピンを
     機体から前方 `--panel-dist`（既定 2.0 m）に登録し、会場地図を保存して IDLE へ戻る。
  3. 当日: AT_HOME に入り、会場地図を開いて「読み込み済み」にし、
     PANEL_NAV → AT_PANEL → HOME_NAV → AT_HOME を待つ。
  4. 途中で見た `/onsite/panel_goal` の panel_id の列・モードの列・`/cmd_vel` の
     最大値を最後に JSON 1 行で出す。

`--skip-prep` を付けると 2 を飛ばし、前回保存した sim の会場データ
（launch の `venue_dir`、既定 `/root/th_data/sim/venue`）で当日だけ流す。
この場合、開始状態が IDLE でも AT_HOME/IDLE_H でもよい。

使い方（Docker コンテナ内。gazebo.launch.py を起動した別のシェルから）:

    python3 /root/th_ws/scripts/onsite_sim_flow.py --timeout 600
    python3 /root/th_ws/scripts/onsite_sim_flow.py --skip-prep --timeout 400

終了コード: 最後まで流れたら 0、拒否・タイムアウトなら 1。
結果は stdout の最後の JSON 1 行（`ok` キー）で出す。機体の状態機械に
断られて進めない場合は、書き換えて通さず、拒否の理由をそのまま JSON に残す。
"""
import argparse
import json
import math
import sys
import threading
import time

import rclpy
import tf2_ros
from rclpy.node import Node
from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
                       QoSReliabilityPolicy)
from geometry_msgs.msg import Twist
from nav_msgs.msg import OccupancyGrid
from std_msgs.msg import Bool
from std_srvs.srv import SetBool, Trigger
from th_system_msgs.msg import (ActiveScreen, MapSessionStatus, PanelArrival,
                                PinList, PinWarning, SystemState)
from th_system_msgs.srv import (GoToPanel, OpenMapSession, RegisterPin,
                                ResolvePin, UiTrigger)


def _latched():
    return QoSProfile(depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
                      durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
                      history=QoSHistoryPolicy.KEEP_LAST)


def _yaw_from_quat(q):
    return math.atan2(2.0 * (q.w * q.z + q.x * q.y),
                      1.0 - 2.0 * (q.y * q.y + q.z * q.z))


class OnsiteSimFlow(Node):
    """状態・ピン・panel_goal の記録と、各サービスの呼び出しだけを持つ。"""

    def __init__(self):
        super().__init__('onsite_sim_flow')
        self._lock = threading.Lock()
        self._state = None
        self._modes = []          # "MODE/STATE" の連続を畳んだ列
        self._pins = None
        self._panel_goals = []    # panel_id の連続を畳んだ列
        self._venue_status = None
        self._mapping_active = None
        self._pin_warning = None
        self._map_received = False
        self._cmd_vel_max = 0.0
        self._screen_id = 'S-20'

        self.create_subscription(SystemState, '/system/state', self._on_state, _latched())
        self.create_subscription(PinList, '/onsite/pins', self._on_pins, _latched())
        self.create_subscription(PanelArrival, '/onsite/panel_goal',
                                 self._on_panel_goal, _latched())
        self.create_subscription(MapSessionStatus, '/map_session/status',
                                 self._on_venue_status, _latched())
        self.create_subscription(Bool, '/slam_control/mapping_active',
                                 self._on_mapping_active, _latched())
        self.create_subscription(PinWarning, '/onsite/pin_warning',
                                 self._on_pin_warning, _latched())
        self.create_subscription(OccupancyGrid, '/map', self._on_map, 10)
        self.create_subscription(Twist, '/cmd_vel', self._on_cmd_vel, 10)

        self._pub_screen = self.create_publisher(ActiveScreen, '/ui/active_screen', 10)
        self._screen_timer = self.create_timer(0.5, self._publish_screen)  # 2 Hz

        self._tf_buffer = tf2_ros.Buffer()
        self._tf_listener = tf2_ros.TransformListener(self._tf_buffer, self)

        self.cli_trigger = self.create_client(UiTrigger, '/system/trigger')
        self.cli_set_mapping = self.create_client(SetBool, '/slam_control/set_mapping')
        self.cli_reset_pins = self.create_client(Trigger, '/onsite/reset_pins')
        self.cli_register_pin = self.create_client(RegisterPin, '/onsite/register_pin')
        self.cli_resolve_pin = self.create_client(ResolvePin, '/onsite/resolve_pin')
        self.cli_open_map = self.create_client(OpenMapSession, '/map_session/open')
        self.cli_select_pin = self.create_client(GoToPanel, '/onsite/select_pin')

    # ── 受信 ──────────────────────────────────────────────────
    def _on_state(self, msg):
        with self._lock:
            self._state = msg
            key = f'{msg.mode}/{msg.state}'
            if not self._modes or self._modes[-1] != key:
                self._modes.append(key)

    def _on_pins(self, msg):
        with self._lock:
            self._pins = msg

    def _on_panel_goal(self, msg):
        with self._lock:
            if not self._panel_goals or self._panel_goals[-1] != msg.panel_id:
                self._panel_goals.append(msg.panel_id)

    def _on_venue_status(self, msg):
        with self._lock:
            if msg.slot == 'VENUE':
                self._venue_status = msg

    def _on_mapping_active(self, msg):
        with self._lock:
            self._mapping_active = bool(msg.data)

    def _on_pin_warning(self, msg):
        with self._lock:
            self._pin_warning = msg

    def _on_map(self, _msg):
        with self._lock:
            self._map_received = True

    def _on_cmd_vel(self, msg):
        v = abs(float(msg.linear.x))
        with self._lock:
            if v > self._cmd_vel_max:
                self._cmd_vel_max = v

    def _publish_screen(self):
        with self._lock:
            screen_id = self._screen_id
        msg = ActiveScreen()
        msg.screen_id = screen_id
        msg.client_id = 'onsite-sim-flow'
        msg.interacting = True
        msg.last_input = self.get_clock().now().to_msg()
        self._pub_screen.publish(msg)

    # ── 照会（呼び出し側は executor を裏で回している） ──────────────────────
    def set_screen(self, screen_id):
        with self._lock:
            self._screen_id = screen_id

    def latest_state(self):
        with self._lock:
            return self._state

    def mode_state(self):
        st = self.latest_state()
        return None if st is None else (st.mode, st.state)

    def modes_seen(self):
        with self._lock:
            return list(self._modes)

    def panel_goals_seen(self):
        with self._lock:
            return list(self._panel_goals)

    def pins_latest(self):
        with self._lock:
            return self._pins

    def pin_by_kind(self, kind):
        pins = self.pins_latest()
        if pins is None:
            return None
        for p in pins.pins:
            if p.kind == kind:
                return p
        return None

    def venue_mode(self):
        with self._lock:
            return None if self._venue_status is None else self._venue_status.mode

    def mapping_active(self):
        with self._lock:
            return self._mapping_active

    def pin_warning_active(self):
        with self._lock:
            return self._pin_warning is not None and bool(self._pin_warning.active)

    def map_received(self):
        with self._lock:
            return self._map_received

    def cmd_vel_max(self):
        with self._lock:
            return self._cmd_vel_max

    def robot_pose_map(self):
        """map→base_link TF から (x, y, yaw) を返す。取れなければ None（非ブロッキング）。"""
        for stamp in (rclpy.time.Time(), self.get_clock().now()):
            try:
                tf = self._tf_buffer.lookup_transform('map', 'base_link', stamp)
            except Exception:
                continue
            t = tf.transform.translation
            return (float(t.x), float(t.y), _yaw_from_quat(tf.transform.rotation))
        return None

    # ── サービス呼び出し ──────────────────────────────────────
    def service_clients(self):
        return {
            'trigger': self.cli_trigger,
            'set_mapping': self.cli_set_mapping,
            'reset_pins': self.cli_reset_pins,
            'register_pin': self.cli_register_pin,
            'resolve_pin': self.cli_resolve_pin,
            'open_map': self.cli_open_map,
            'select_pin': self.cli_select_pin,
        }

    def wait_ready(self, timeout):
        missing = [name for name, cli in self.service_clients().items()
                   if not cli.wait_for_service(timeout_sec=timeout)]
        return missing

    @staticmethod
    def _call(client, req, timeout):
        future = client.call_async(req)
        deadline = time.monotonic() + timeout
        while not future.done() and time.monotonic() < deadline:
            time.sleep(0.05)
        if not future.done():
            return None
        try:
            return future.result()
        except Exception:
            return None

    def call_trigger(self, trigger, arg, timeout=15.0):
        req = UiTrigger.Request()
        req.trigger = trigger
        req.arg_json = json.dumps(arg)
        req.requester = 'onsite_sim_flow'
        return self._call(self.cli_trigger, req, timeout)

    def call_set_mapping(self, data, timeout=30.0):
        req = SetBool.Request()
        req.data = bool(data)
        return self._call(self.cli_set_mapping, req, timeout)

    def call_reset_pins(self, timeout=15.0):
        return self._call(self.cli_reset_pins, Trigger.Request(), timeout)

    def call_register_pin(self, req, timeout=15.0):
        return self._call(self.cli_register_pin, req, timeout)

    def call_resolve_pin(self, action, timeout=15.0):
        req = ResolvePin.Request()
        req.action = action
        return self._call(self.cli_resolve_pin, req, timeout)

    def call_open_venue_map(self, timeout=180.0):
        req = OpenMapSession.Request()
        req.slot = 'VENUE'
        req.mode = 'reload'
        req.session_id = 'venue'
        req.has_initial_pose = False
        return self._call(self.cli_open_map, req, timeout)

    def call_select_pin(self, panel_id, timeout=15.0):
        req = GoToPanel.Request()
        req.panel_id = panel_id
        return self._call(self.cli_select_pin, req, timeout)


def main(args=None):
    ap = argparse.ArgumentParser(description='試験場内の流れの代役（Gazebo sim）')
    ap.add_argument('--timeout', type=float, default=600.0,
                    help='全体の制限時間 [s]（既定 600）')
    ap.add_argument('--panel-dist', type=float, default=2.0,
                    help='配電盤ピンを機体の前方何 m に登録するか（既定 2.0）')
    ap.add_argument('--panel-id', default=None,
                    help='--skip-prep のとき選ぶ配電盤ピン ID（既定は先頭の PANEL ピン）')
    ap.add_argument('--skip-prep', action='store_true',
                    help='前日（PREP）を飛ばし、前回保存した sim の会場データで当日だけ流す')
    ns, _ = ap.parse_known_args(args)

    rclpy.init()
    node = OnsiteSimFlow()
    from rclpy.executors import MultiThreadedExecutor
    executor = MultiThreadedExecutor(num_threads=4)
    executor.add_node(node)
    thread = threading.Thread(target=executor.spin, daemon=True)
    thread.start()

    out = {'ok': False, 'skip_prep': bool(ns.skip_prep), 'cmd_vel_max_mps': 0.0}
    deadline = time.monotonic() + ns.timeout

    def wait_until(pred, what, timeout=None):
        """pred() が真になるまで待つ。全体の制限時間を超えたら打ち切る。"""
        end = deadline if timeout is None else min(deadline, time.monotonic() + timeout)
        while time.monotonic() < end:
            if pred():
                return True
            time.sleep(0.1)
        out.setdefault('timeout_at', []).append(what)
        return False

    def finish(code):
        out['modes'] = node.modes_seen()
        out['panel_goal_ids'] = node.panel_goals_seen()
        out['cmd_vel_max_mps'] = node.cmd_vel_max()
        out['final_state'] = node.mode_state()
        out['venue_status_mode'] = node.venue_mode()
        pins = node.pins_latest()
        if pins is not None:
            out['pins'] = [{
                'id': p.id, 'kind': p.kind,
                'x': float(p.pose.position.x), 'y': float(p.pose.position.y),
            } for p in pins.pins]
        print(json.dumps(out))
        return code

    try:
        missing = node.wait_ready(timeout=120.0)
        if missing:
            out['error'] = 'service_not_ready'
            out['missing_services'] = missing
            return finish(1)

        # ── 前日（PREP） ──────────────────────────────────────
        panel_pin_id = ns.panel_id
        if not ns.skip_prep:
            node.set_screen('S-20')
            if not wait_until(lambda: node.mode_state() == ('IDLE', 'NONE')
                              or (node.latest_state() is not None
                                  and node.latest_state().mode == 'IDLE'),
                              'idle', timeout=180.0):
                out['error'] = 'not_idle'
                return finish(1)
            out['idle_reached'] = True

            resp = node.call_trigger('ui.enter_mode', {'mode': 'PREP'})
            out['enter_prep_accepted'] = bool(resp and resp.accepted)
            if resp is not None:
                out['enter_prep_reject_reason'] = resp.reject_reason_key
            if not (resp and resp.accepted):
                out['error'] = 'enter_prep_rejected'
                return finish(1)
            if not wait_until(lambda: (node.latest_state() is not None
                                       and node.latest_state().mode == 'PREP'),
                              'prep_mode', timeout=60.0):
                out['error'] = 'not_prep'
                return finish(1)

            # 地図作成を開始する（WebUI の入口と同じく、止まっているときだけ呼ぶ）。
            # slam_toolbox のサービスが見えるまで slam_control 側が
            # 「接続できません」と返すことがあるため、画面で押し直すのと同じく
            # 成功するまで数秒おきに呼び直す（入口は変わらない）。
            if node.mapping_active() is None:
                wait_until(lambda: node.mapping_active() is not None,
                           'mapping_active_first', timeout=30.0)
            mapping_attempts = []
            map_deadline = min(deadline, time.monotonic() + 240.0)
            while node.mapping_active() is not True and time.monotonic() < map_deadline:
                resp = node.call_set_mapping(True, timeout=15.0)
                mapping_attempts.append({
                    'success': bool(resp and resp.success),
                    'message': None if resp is None else resp.message})
                if resp and resp.success:
                    break
                time.sleep(2.0)
            out['set_mapping_attempts'] = mapping_attempts
            out['set_mapping_started'] = bool(mapping_attempts
                                              and mapping_attempts[-1]['success'])
            if not out['set_mapping_started']:
                out['error'] = 'set_mapping_rejected'
                return finish(1)
            if not wait_until(lambda: node.mapping_active() is True,
                              'mapping_active', timeout=60.0):
                out['error'] = 'mapping_not_started'
                return finish(1)
            out['mapping_active'] = True

            # 前回のピンを掃除する（「新しい試験日として開始」の reset_pins の口）。
            resp = node.call_reset_pins()
            out['reset_pins_success'] = bool(resp and resp.success)
            out['reset_pins_message'] = None if resp is None else resp.message

            # 現在姿勢と地図を受け取るまで待つ（登録の壁チェックが効く状態にする）。
            if not wait_until(lambda: node.robot_pose_map() is not None,
                              'robot_pose', timeout=120.0):
                out['error'] = 'robot_pose_unavailable'
                return finish(1)
            wait_until(lambda: node.map_received(), 'map_first', timeout=60.0)
            pose = node.robot_pose_map()
            out['prep_robot_pose'] = {'x': pose[0], 'y': pose[1], 'yaw': pose[2]}

            # 待機場所（HOME）は現在の機体姿勢で登録する（ROBOT_POSE）。
            req = RegisterPin.Request()
            req.kind = 'HOME'
            req.name = ''
            req.method = 'ROBOT_POSE'
            resp = node.call_register_pin(req)
            out['home_register_success'] = bool(resp and resp.success)
            out['home_register_message'] = None if resp is None else resp.message
            if resp is not None and not resp.success and node.pin_warning_active():
                r2 = node.call_resolve_pin('place')
                out['home_resolve_place_success'] = bool(r2 and r2.success)
                out['home_resolve_place_message'] = None if r2 is None else r2.message
                resp_success = bool(r2 and r2.success)
            else:
                resp_success = bool(resp and resp.success)
            if not resp_success:
                out['error'] = 'home_register_failed'
                return finish(1)
            home_pin = node.pin_by_kind('HOME')
            out['home_pin_id'] = None if home_pin is None else home_pin.id

            # 配電盤（PANEL）は地図タップ（MAP_TAP＝方式 C）。tap1 がゴール、tap2 が向き用。
            fx, fy = math.cos(pose[2]), math.sin(pose[2])
            candidates = []
            for d in (ns.panel_dist, ns.panel_dist - 0.5, ns.panel_dist + 0.5,
                      ns.panel_dist - 1.0, ns.panel_dist + 1.0):
                if d >= 0.8 and all(abs(d - c) > 1e-9 for c in candidates):
                    candidates.append(d)
            panel_ok = False
            attempts = []
            for d in candidates:
                req = RegisterPin.Request()
                req.kind = 'PANEL'
                req.name = ''
                req.method = 'MAP_TAP'
                req.tap1_x = pose[0] + fx * d
                req.tap1_y = pose[1] + fy * d
                req.tap2_x = req.tap1_x + fx * 0.5
                req.tap2_y = req.tap1_y + fy * 0.5
                resp = node.call_register_pin(req)
                ok = bool(resp and resp.success)
                msg = None if resp is None else resp.message
                if not ok and resp is not None and node.pin_warning_active():
                    r2 = node.call_resolve_pin('place')
                    ok = bool(r2 and r2.success)
                    msg = None if r2 is None else r2.message
                attempts.append({'dist': d, 'success': ok, 'message': msg,
                                 'tap1_x': float(req.tap1_x), 'tap1_y': float(req.tap1_y)})
                if ok:
                    panel_ok = True
                    out['panel_dist_used'] = d
                    break
            out['panel_register_attempts'] = attempts
            if not panel_ok:
                out['error'] = 'panel_register_failed'
                return finish(1)
            panel_pin = node.pin_by_kind('PANEL')
            panel_pin_id = None if panel_pin is None else panel_pin.id
            out['panel_pin_id'] = panel_pin_id

            # 会場地図を保存する（ui.save → 成功の通知で SAVED）。
            resp = node.call_trigger('ui.save', {})
            out['save_accepted'] = bool(resp and resp.accepted)
            if resp is not None:
                out['save_reject_reason'] = resp.reject_reason_key
            if not (resp and resp.accepted):
                out['error'] = 'save_rejected'
                return finish(1)
            if not wait_until(lambda: node.mode_state() == ('PREP', 'SAVED'),
                              'prep_saved', timeout=180.0):
                out['error'] = 'prep_not_saved'
                return finish(1)
            out['prep_saved'] = True

            # 前日を終える（IDLE へ戻す）。
            resp = node.call_trigger('ui.finish', {})
            out['finish_prep_accepted'] = bool(resp and resp.accepted)
            if resp is not None:
                out['finish_prep_reject_reason'] = resp.reject_reason_key
            if not wait_until(lambda: (node.latest_state() is not None
                                       and node.latest_state().mode == 'IDLE'),
                              'idle_after_prep', timeout=120.0):
                out['error'] = 'not_idle_after_prep'
                return finish(1)

        # ── 当日 ──────────────────────────────────────────────
        node.set_screen('S-21')
        if not wait_until(lambda: (node.latest_state() is not None
                                   and node.latest_state().mode in ('IDLE', 'AT_HOME')),
                          'day_start_mode', timeout=180.0):
            out['error'] = 'not_idle_or_at_home'
            return finish(1)
        if node.latest_state().mode != 'AT_HOME':
            resp = node.call_trigger('ui.enter_mode', {'mode': 'AT_HOME'})
            out['enter_at_home_accepted'] = bool(resp and resp.accepted)
            if resp is not None:
                out['enter_at_home_reject_reason'] = resp.reject_reason_key
            if not (resp and resp.accepted):
                out['error'] = 'enter_at_home_rejected'
                return finish(1)
            if not wait_until(lambda: (node.latest_state() is not None
                                       and node.latest_state().mode == 'AT_HOME'),
                              'at_home_mode', timeout=60.0):
                out['error'] = 'not_at_home'
                return finish(1)
        out['at_home_reached'] = True

        # 会場地図を開く（読み込み済みにする）。既に読み込み済みなら開き直さない。
        if node.venue_mode() == 'LOCALIZING':
            out['venue_already_loaded'] = True
        else:
            resp = node.call_open_venue_map()
            out['open_venue_success'] = bool(resp and resp.success)
            out['open_venue_message'] = None if resp is None else resp.message
            if not (resp and resp.success):
                out['error'] = 'open_venue_failed'
                return finish(1)
        if not wait_until(lambda: node.venue_mode() == 'LOCALIZING',
                          'venue_localizing', timeout=120.0):
            out['error'] = 'venue_not_localizing'
            return finish(1)
        out['venue_localizing'] = True

        # 配電盤ピンを選ぶ。
        if panel_pin_id is None:
            if not wait_until(lambda: node.pin_by_kind('PANEL') is not None,
                              'panel_pin_present', timeout=60.0):
                out['error'] = 'panel_pin_not_found'
                return finish(1)
            p = node.pin_by_kind('PANEL')
            panel_pin_id = p.id
        out['selected_panel_id'] = panel_pin_id

        resp = node.call_select_pin(panel_pin_id)
        out['select_pin_success'] = bool(resp and resp.success)
        out['select_pin_message'] = None if resp is None else resp.message
        if not (resp and resp.success):
            out['error'] = 'select_pin_rejected'
            return finish(1)

        # 配電盤へ（PANEL_NAV → AT_PANEL）。
        resp = node.call_trigger('ui.goto', {'kind': 'PANEL'})
        out['goto_panel_accepted'] = bool(resp and resp.accepted)
        if resp is not None:
            out['goto_panel_reject_reason'] = resp.reject_reason_key
        if not (resp and resp.accepted):
            out['error'] = 'goto_panel_rejected'
            return finish(1)
        if not wait_until(lambda: (node.latest_state() is not None
                                   and node.latest_state().mode == 'AT_PANEL'),
                          'at_panel', timeout=300.0):
            out['error'] = 'not_at_panel'
            return finish(1)
        out['at_panel_reached'] = True

        # 待機場所へ（HOME_NAV → AT_HOME）。
        resp = node.call_trigger('ui.goto', {'kind': 'HOME'})
        out['goto_home_accepted'] = bool(resp and resp.accepted)
        if resp is not None:
            out['goto_home_reject_reason'] = resp.reject_reason_key
        if not (resp and resp.accepted):
            out['error'] = 'goto_home_rejected'
            return finish(1)
        if not wait_until(lambda: (node.latest_state() is not None
                                   and node.latest_state().mode == 'AT_HOME'),
                          'back_at_home', timeout=300.0):
            out['error'] = 'not_back_at_home'
            return finish(1)
        out['back_at_home'] = True
        out['ok'] = True
        return finish(0)
    finally:
        executor.shutdown()
        node.destroy_node()
        rclpy.shutdown()


if __name__ == '__main__':
    sys.exit(main())
