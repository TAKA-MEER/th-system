#!/usr/bin/env python3
"""sim_view_server.py — 3D ビューアと WebUI を配信し、位置を中継するサーバ。

構成（DetailedDesign-manualsim.md §4）:
  - HTTP 8090: ビューア（web/）と primitives.json / occlusion.json /
    scene.glb / config.json。HTTP 5173: WebUI の dist。どちらも標準
    ライブラリの静的配信で、パスの外へは出られない。
  - WebSocket 8091: 位置の配信（最新値だけ。遅い相手には溜めず捨てる）と
    人・箱の操作の受信。
  - 待ち受けは --bind で決める（既定 127.0.0.1）。--lan は Origin の検査だけに効く。
  - rclpy は別スレッドで spin する。判断は sim_view_core.py（純コア）。

使い方（コンテナの中、container_entry.sh から）:
    python3 sim_view_server.py --scene-dir DIR [--lan] [--ros-args ...]
"""

import argparse
import asyncio
import json
import math
import os
import queue
import socket
import sys
import threading
import time
from html import escape
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sim_view_core as core  # noqa: E402

import rclpy  # noqa: E402
from rclpy.node import Node  # noqa: E402
from rclpy.utilities import remove_ros_args  # noqa: E402
from rclpy.qos import (  # noqa: E402
    QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
    QoSReliabilityPolicy, qos_profile_sensor_data,
)
from gazebo_msgs.msg import ModelStates  # noqa: E402
from gazebo_msgs.srv import SetEntityState  # noqa: E402
from geometry_msgs.msg import Twist  # noqa: E402
from sensor_msgs.msg import LaserScan, PointCloud2  # noqa: E402
from th_system_msgs.msg import SystemState  # noqa: E402
from websockets.asyncio.server import serve as ws_serve  # noqa: E402

VIEWER_HTTP_PORT = 8090
WEBUI_HTTP_PORT = 5173
WEBSOCKET_PORT = 8091


def _measure_unavailable_response(connection, request, webui_port):
    """HTTP GET に案内を返す。WebSocket の upgrade 要求は変更しない。"""
    if request.headers.get('Upgrade', '').lower() == 'websocket':
        return None
    if getattr(request, 'method', 'GET') != 'GET':
        return None

    host_header = request.headers.get('Host', '')
    try:
        parsed = urlparse(f'//{host_header}')
        hostname = parsed.hostname
        parsed.port  # 不正なポート表記を拒否する。
        valid_host = (hostname is not None and '@' not in host_header
                      and not any(ch in host_header for ch in '/\\?#\r\n'))
    except ValueError:
        valid_host = False
    if valid_host:
        safe_hostname = f'[{hostname}]' if ':' in hostname else hostname
        return_host = f'http://{safe_hostname}:{int(webui_port)}/'
    else:
        return_host = f'http://localhost:{int(webui_port)}/'
    body = ('<!doctype html><html lang="ja"><head><meta charset="utf-8">'
            '<meta name="viewport" content="width=device-width, initial-scale=1">'
            '<title>測定機能</title><style>body{font:18px sans-serif;margin:2rem}'
            'a{display:inline-block;padding:1rem 1.5rem;margin-top:1rem;'
            'background:#1f4f96;color:white;border-radius:.5rem;text-decoration:none}'
            '</style></head><body><p>シミュレーションには測定機能の画面がありません</p>'
            f'<a href="{escape(return_host, quote=True)}">操作画面へ戻る</a>'
            '</body></html>').encode('utf-8')
    from websockets.datastructures import Headers
    from websockets.http11 import Response
    headers = Headers([
        ('Content-Type', 'text/html; charset=utf-8'),
        ('Content-Length', str(len(body))),
        ('Cache-Control', 'no-store'),
    ])
    return Response(200, 'OK', headers, body)


def _load_primitives(scene_dir):
    path = os.path.join(scene_dir, 'primitives.json') if scene_dir else ''
    if path and os.path.isfile(path):
        try:
            with open(path, encoding='utf-8') as f:
                data = json.load(f)
            prims = data.get('primitives') if isinstance(data, dict) else data
            return prims if isinstance(prims, list) else []
        except (OSError, ValueError):
            return []
    return []


def make_static_handler(root, scene_dir=None, config=None, spa_fallback=False):
    """root 配下だけを配信する HTTP ハンドラを作る（パスの外へ出られない）。"""
    root_abs = os.path.abspath(root) if root else None
    scene_abs = os.path.abspath(scene_dir) if scene_dir else None
    config_bytes = (json.dumps(config, ensure_ascii=False).encode('utf-8')
                    if config is not None else None)

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):  # 静かにする
            pass

        def _send_bytes(self, data, mime):
            self.send_response(200)
            self.send_header('Content-Type', mime)
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            if self.command != 'HEAD':
                self.wfile.write(data)

        def _send_file(self, path):
            try:
                with open(path, 'rb') as f:
                    data = f.read()
            except OSError:
                self._send_text(404, '見つかりませんでした')
                return
            self._send_bytes(data, core.mime_for(path))

        def _send_text(self, code, text):
            data = text.encode('utf-8')
            self.send_response(code)
            self.send_header('Content-Type', 'text/plain; charset=utf-8')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            if self.command != 'HEAD':
                self.wfile.write(data)

        def _handle(self):
            path = urlparse(self.path).path
            # 生成物・シーンのファイル（ビューア側）。
            if path == '/config.json' and config_bytes is not None:
                self._send_bytes(config_bytes, 'application/json; charset=utf-8')
                return
            if scene_abs and path in ('/primitives.json', '/occlusion.json',
                                      '/scene.glb'):
                target = core.safe_join(scene_abs, path)
                if target is not None and os.path.isfile(target):
                    self._send_file(target)
                    return
                self._send_text(404, '見つかりませんでした')
                return
            if root_abs is None:
                self._send_text(404, '見つかりませんでした')
                return
            target = core.safe_join(root_abs, path)
            if target is None:
                self._send_text(403, 'アクセスできません')
                return
            if os.path.isdir(target):
                target = os.path.join(target, 'index.html')
            if not os.path.isfile(target):
                # SPA のフォールバック（拡張子なしのパスだけ index.html）。
                base = os.path.basename(path)
                if spa_fallback and '.' not in base:
                    index = os.path.join(root_abs, 'index.html')
                    if os.path.isfile(index):
                        self._send_file(index)
                        return
                self._send_text(404, '見つかりませんでした')
                return
            self._send_file(target)

        do_GET = _handle
        do_HEAD = _handle

    return Handler


def viewer_config(args, primitives):
    """config.json の中身。commit・log・default_scene は報告のフォームに書く。"""
    return {
        'bounds': list(core.bounds_from_primitives(primitives)),
        'lan': bool(args.lan),
        'commit': args.commit,
        'log': args.log_name,
        'default_scene': bool(args.default_scene),
        # 深度カメラの選択（画面のカメラの札と起動し直しの判定に使う・§7）。
        'depth_mode': core.normalize_depth_mode(
            getattr(args, 'depth_mode', 'off')),
        'depth_available': bool(getattr(args, 'depth_available', True)),
    }


def start_http_server(handler, host, port):
    server = ThreadingHTTPServer((host, port), handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server


def _enable_tcp_nodelay(websocket):
    """WebSocket の TCP に TCP_NODELAY を有効にする（小さな配信の遅れを減らす）。"""
    try:
        transport = getattr(websocket, 'transport', None)
        sock = transport.get_extra_info('socket') if transport is not None else None
        if sock is None:
            return False
        sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        return True
    except Exception:
        return False


def _spin_guard(spin_fn, shutting_down, exit_fn=os._exit):
    """rclpy の spin スレッドが死んだらプロセスごと終了コード 1 で終える。

    コールバックの例外で spin スレッドだけが死ぬと、HTTP と画面だけが
    固まったまま残るため、死を放置しない。通常終了中（shutting_down）の
    終了は問題にしない。
    """
    try:
        spin_fn()
    except BaseException as e:  # noqa: BLE001 - 死因を出して落とすのが目的
        if shutting_down.is_set():
            return
        print(f'ROS の spin が死にました: {e}', file=sys.stderr, flush=True)
        exit_fn(1)
        return
    if not shutting_down.is_set():
        print('ROS の spin が終了しました', file=sys.stderr, flush=True)
        exit_fn(1)


class ClientSession:
    """相手ごとの送信者。種類別（pose/scan/status）に最新 1 件だけ持ち、
    送信タスクは 1 本。溜めず、失敗・時間切れなら接続を閉じる。"""

    _ORDER = ('pose', 'scan', 'status', 'notice', 'depth')

    def __init__(self, websocket, send_timeout_s=0.5):
        self.websocket = websocket
        self._send_timeout_s = send_timeout_s
        self.latest = {}
        self.closed = False
        self.task = None
        self._event = asyncio.Event()

    def offer(self, kind, message):
        if self.closed:
            return
        self.latest[kind] = message  # 古いものは捨てる（最新値だけ）。
        self._event.set()

    def request_close(self):
        self.closed = True
        self._event.set()

    async def _close_ws(self):
        try:
            await self.websocket.close(
                code=1011, reason='送信できませんでした')
        except Exception:
            pass

    async def run(self):
        try:
            while not self.closed:
                await self._event.wait()
                self._event.clear()
                while self.latest and not self.closed:
                    kind = next(k for k in self._ORDER if k in self.latest)
                    message = self.latest.pop(kind)
                    try:
                        await asyncio.wait_for(
                            self.websocket.send(
                                json.dumps(message, ensure_ascii=False)),
                            timeout=self._send_timeout_s)
                    except Exception:
                        await self._close_ws()
                        self.request_close()
                        return
        finally:
            self.request_close()


class SimViewNode(Node):
    """ROS の購読と、ビューアへの配信・操作の配線だけを持つ。"""

    def __init__(self, scene_dir, lan=False, depth_mode='off',
                 depth_request_file='', depth_available=True,
                 restart_event=None):
        super().__init__('sim_view_server')
        # use_sim_time は Node が自分で宣言済みのため、ここでは宣言しない
        # （二重宣言で ParameterAlreadyDeclaredException になる）。
        self._scene_dir = scene_dir
        self._lan = lan
        self._depth_mode = core.normalize_depth_mode(depth_mode)
        self._depth_request_file = depth_request_file or ''
        self._depth_available = bool(depth_available)
        self._restart_event = restart_event
        self.depth_restart_requested = False
        self._primitives = _load_primitives(scene_dir)
        self._bounds = core.bounds_from_primitives(self._primitives)

        self._lock = threading.Lock()
        self._models = {}        # 名前: [x, y, z, yaw]
        self._sim_t = 0.0
        self._cmd = [0.0, 0.0]
        self._scan = None
        self._scan_serial = 0
        self._sent_scan_serial = -1
        self._state = {}
        self._person = core.PersonMotion()
        self._person_hidden = False
        self._person_saved_base_z = None
        self._rtf = core.RtfTracker()
        self._prev_robot = None
        self._prev_robot_t = None
        self._vel = [0.0, 0.0]
        self._latest_pose = None     # 接続した直後に配る最新 pose
        self._last_pose_t = None     # 最後に配信した sim 時刻
        self._status_key = None      # 最後に配信した状態の要約
        # 深度点群の変換に使う直近 2 秒分の機体姿勢（撮った時刻の姿勢を使う）。
        self._pose_history = core.PoseHistory()
        self._depth_latest = None    # (stamp, ワールド点) 最新の変換結果
        self._depth_sent_t = None    # 最後に画面へ送った sim 時刻
        self._incoming = queue.Queue()
        self._http_ready = False
        self._ready_printed = False
        self._loop = None
        self._sessions = {}          # websocket -> ClientSession

        self.create_subscription(
            ModelStates, '/gazebo/model_states', self._on_models, 10)
        self.create_subscription(
            LaserScan, '/scan', self._on_scan, qos_profile_sensor_data)
        self.create_subscription(Twist, '/cmd_vel', self._on_cmd, 10)
        # /system/state の publisher（state_manager）は transient_local で出す。
        state_qos = QoSProfile(
            depth=1,
            reliability=QoSReliabilityPolicy.RELIABLE,
            durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
            history=QoSHistoryPolicy.KEEP_LAST)
        self.create_subscription(
            SystemState, '/system/state', self._on_state, state_qos)
        # カメラの障害物の点（カメラが無いときは誰も出さないので何も起きない）。
        self.create_subscription(
            PointCloud2, '/depth_camera/obstacles', self._on_depth,
            qos_profile_sensor_data)
        self._set_entity_cli = self.create_client(
            SetEntityState, '/gazebo/set_entity_state')

        # pose は _on_models の受信駆動で配信する（ポーリングはしない）。
        self.create_timer(0.1, self._scan_timer)     # 10 Hz
        self.create_timer(0.2, self._depth_timer)    # 深度の点は 5 Hz まで
        self.create_timer(0.05, self._person_timer)  # 操作の処理と歩行
        self.create_timer(1.0, self._status_timer)   # 変化時＋1 Hz

    # ── 配信（WebSocket へ）────────────────────────────────────
    def attach_loop(self, loop):
        self._loop = loop

    def add_client(self, ws):
        """接続した直後に status と最新の pose を送る。"""
        session = ClientSession(ws)
        self._sessions[ws] = session
        session.task = asyncio.get_running_loop().create_task(session.run())
        session.offer('status', self._status_message())
        with self._lock:
            latest_pose = (dict(self._latest_pose)
                           if self._latest_pose is not None else None)
        if latest_pose is not None:
            session.offer('pose', latest_pose)
        return session

    def remove_client(self, ws):
        session = self._sessions.pop(ws, None)
        if session is not None:
            session.request_close()
        return session

    def _status_message(self):
        with self._lock:
            state = dict(self._state)
        return core.build_status_message(
            state, self._rtf.value, depth_mode=self._depth_mode)

    def broadcast(self, message):
        if self._loop is None or not self._sessions:
            return
        kind = message.get('type') if isinstance(message, dict) else None
        if kind not in ClientSession._ORDER:
            return
        for session in list(self._sessions.values()):
            # rclpy スレッドから asyncio ループへ（最新値の置き場へ入れるだけ）。
            self._loop.call_soon_threadsafe(session.offer, kind, message)

    def enqueue_incoming(self, message):
        self._incoming.put(message)

    # ── ROS の受信 ─────────────────────────────────────────────
    def _on_models(self, msg):
        # gazebo_msgs/ModelStates には header が無い（name/pose/twist だけ）。
        # sim 時刻はノードの時計（use_sim_time）から取る。
        t = self.get_clock().now().nanoseconds * 1e-9  # ナノ秒はプロパティ。
        models = {}
        for name, pose in zip(msg.name, msg.pose):
            quat = pose.orientation
            yaw = core.yaw_from_quaternion(quat.x, quat.y, quat.z, quat.w)
            models[name] = [pose.position.x, pose.position.y,
                            pose.position.z, yaw]
        with self._lock:
            self._models = models
            self._sim_t = float(t)
            person = models.get('inspector')
            if (person is not None and not self._person.moving
                    and not self._person_hidden):
                # モデルの姿勢は [x, y, z, yaw]、PersonMotion は [x, y, yaw]。
                self._person.set_pose([person[0], person[1], person[3]])
        self._rtf.update(float(t), time.monotonic())
        # 機体がまだ無いときは送らない（原点に偽の機体を出さない）。
        # sim 時刻が進んだ受信ごとに配信する（静止中も送る）。
        if 'th_robot' not in models:
            return
        with self._lock:
            if self._last_pose_t is not None and t <= self._last_pose_t:
                return
            self._last_pose_t = float(t)
            cmd = list(self._cmd)
            person_pose = list(self._person.pose)
            person_hidden = self._person_hidden
        robot = models['th_robot']
        robot_pose = [robot[0], robot[1], robot[3]]
        with self._lock:
            self._pose_history.add(float(t), robot_pose)
        if self._prev_robot is not None and self._prev_robot_t is not None:
            dt = t - self._prev_robot_t
            if 0.0 < dt <= 1.0:
                self._vel = core.velocity_from_poses(
                    self._prev_robot, robot_pose, dt)
        self._prev_robot = robot_pose
        self._prev_robot_t = t
        models = dict(models)
        models['inspector'] = [person_pose[0], person_pose[1], 0.0,
                                person_pose[2]]
        message = core.build_pose_message(
            t, models, cmd, self._vel, person_hidden=person_hidden)
        with self._lock:
            self._latest_pose = message
        self.broadcast(message)

    def _on_scan(self, msg):
        stamp = msg.header.stamp
        scan = {
            't': stamp.sec + stamp.nanosec * 1e-9,
            'angle_min': msg.angle_min,
            'angle_increment': msg.angle_increment,
            'ranges': list(msg.ranges),
            'range_min': msg.range_min,
            'range_max': msg.range_max,
        }
        with self._lock:
            self._scan = scan
            self._scan_serial += 1

    def _on_depth(self, msg):
        stamp = msg.header.stamp
        t = stamp.sec + stamp.nanosec * 1e-9
        cloud = {
            'data': bytes(msg.data or b''),
            'point_step': msg.point_step,
            'width': msg.width,
            'height': msg.height,
            'is_bigendian': bool(msg.is_bigendian),
            'fields': [
                {'name': field.name, 'offset': field.offset,
                 'datatype': field.datatype, 'count': field.count}
                for field in (msg.fields or [])
            ],
        }
        points = core.read_pointcloud2(cloud)
        with self._lock:
            # 撮った時刻の姿勢で直す（走行中にいまの姿勢ではずれる・守ること 4）。
            robot_pose = self._pose_history.pose_at(t)
            self._depth_latest = (
                t, core.depth_points_to_world(points, robot_pose))

    def _depth_timer(self):
        with self._lock:
            latest = self._depth_latest
            now_t = self._sim_t
            if latest is None:
                return
            if not core.should_send_depth(self._depth_sent_t, now_t):
                return
            self._depth_sent_t = now_t
            # 同じ点を送り直さない（途絶えたことが画面で分かるように）。
            self._depth_latest = None
        stamp, points = latest
        self.broadcast(core.build_depth_message(stamp, points))

    def _on_cmd(self, msg):
        with self._lock:
            self._cmd = [float(msg.linear.x), float(msg.angular.z)]

    def _on_state(self, msg):
        new_state = {
            'mode': msg.mode,
            'state': msg.state,
            'estop_ui': bool(msg.estop_ui),
            'estop_hw': bool(msg.estop_hw),
        }
        key = (new_state['mode'], new_state['state'],
               new_state['estop_ui'], new_state['estop_hw'])
        with self._lock:
            changed = key != self._status_key
            self._state = new_state
            self._status_key = key
        self._maybe_ready()
        # 受信のたびには送らない（1 Hz の定期送信と合わせて変化時だけ）。
        if changed and self._http_ready:
            self.broadcast(self._status_message())

    # ── 定期送信（pose は _on_models が駆動する）─────────────────
    def _scan_timer(self):
        with self._lock:
            if self._scan is None or self._scan_serial == self._sent_scan_serial:
                return
            scan = self._scan
            self._sent_scan_serial = self._scan_serial
            robot = (self._models.get('th_robot') or [0.0, 0.0, 0.0, 0.0])
        message = core.build_scan_message(
            scan, [robot[0], robot[1], robot[3]])
        if message is not None:
            self.broadcast(message)

    def _status_timer(self):
        self._maybe_ready()
        self.broadcast(self._status_message())

    def _maybe_ready(self):
        if self._ready_printed or not self._http_ready:
            return
        with self._lock:
            mode = self._state.get('mode', '')
        if mode == 'IDLE':
            self._ready_printed = True
            print('開く: http://localhost:8090/', flush=True)

    def set_http_ready(self):
        self._http_ready = True
        self._maybe_ready()

    # ── 画面からの操作 ─────────────────────────────────────────
    def _person_timer(self):
        while True:
            try:
                message = self._incoming.get_nowait()
            except queue.Empty:
                break
            self._handle_message(message)
        if not self._person.moving:
            return
        self._person.stop_reason = None
        with self._lock:
            robot = self._models.get('th_robot')
            robot_xy = [robot[0], robot[1]] if robot else None
        new_pose = self._person.step(0.05, self._primitives, robot_xy)
        if new_pose is not None:
            self._set_entity('inspector', new_pose[0], new_pose[1],
                             self._person_base_z(), new_pose[2])
            if self._person.stop_reason:
                self.broadcast({'type': 'notice',
                                'text': self._person.stop_reason})

    def _person_base_z(self):
        """既存の inspector（中心が地面から浮いたモデル）と新設モデルを両立させる。"""
        if self._person_hidden and self._person_saved_base_z is not None:
            return float(self._person_saved_base_z)
        with self._lock:
            person = self._models.get('inspector')
        return float(person[2]) if person else 0.0

    def _handle_message(self, message):
        if not isinstance(message, dict):
            return
        mtype = message.get('type')
        try:
            if mtype == 'person_goto':
                if self._person_hidden:
                    raise ValueError('人は消しています。「人を置く」で戻してください')
                x, y, speed = core.validate_goto(message, self._bounds)
                self._person.set_target(x, y, speed)
            elif mtype == 'person_stop':
                self._person.stop()
            elif mtype == 'person_hide':
                if not self._person_hidden:
                    self._person_saved_base_z = self._person_base_z()
                self._person.stop()
                self._person_hidden = True
                self._set_entity(
                    'inspector', self._person.pose[0], self._person.pose[1],
                    core.PERSON_HIDDEN_Z, self._person.pose[2])
            elif mtype == 'person_place':
                with self._lock:
                    robot = self._models.get('th_robot')
                    robot_xy = [robot[0], robot[1]] if robot else None
                x, y = core.validate_point(
                    message, self._bounds, robot_xy,
                    primitives=self._primitives)
                base_z = self._person_base_z()
                self._person.stop()
                self._person_hidden = False
                self._person_saved_base_z = None
                self._person.set_pose([x, y, self._person.pose[2]])
                self._set_entity('inspector', x, y, base_z,
                                 self._person.pose[2])
            elif mtype in ('box_put', 'low_box_put', 'desk_put'):
                with self._lock:
                    robot = self._models.get('th_robot')
                    robot_xy = [robot[0], robot[1]] if robot else None
                    models = dict(self._models)
                if mtype == 'desk_put':
                    # 机は機体の中心から 1.0 m 以内には置けない（§7.3）。
                    x, y = core.validate_point(
                        message, self._bounds, robot_xy,
                        primitives=self._primitives,
                        min_robot_dist_m=core.DESK_ROBOT_MIN_DIST_M)
                    name = core.find_free_desk(models)
                    place_z = core.DESK_PLACE_Z
                elif mtype == 'low_box_put':
                    x, y = core.validate_point(
                        message, self._bounds, robot_xy,
                        primitives=self._primitives)
                    name = core.find_free_low_box(models)
                    place_z = core.LOW_BOX_PLACE_Z
                else:
                    x, y = core.validate_point(
                        message, self._bounds, robot_xy,
                        primitives=self._primitives)
                    name = core.find_free_box(models)
                    place_z = 0.3
                if name is not None:
                    self._set_entity(name, x, y, place_z, 0.0)
            elif mtype == 'box_remove':
                # 「物を消す」: 箱・低い箱・机のどれでも消せる（§7.3）。
                name = message.get('id')
                if core.is_removable_object_name(name):
                    self._set_entity(name, 0.0, 0.0, core.OBJECT_HIDDEN_Z, 0.0)
            elif mtype == 'box_clear':
                for name in (core.BOX_NAMES + core.LOW_BOX_NAMES
                             + core.DESK_NAMES):
                    self._set_entity(name, 0.0, 0.0, core.OBJECT_HIDDEN_Z, 0.0)
            elif mtype == 'depth_mode':
                self._handle_depth_mode(message)
        except ValueError as e:
            self.get_logger().warn(f'ビューアからの入力を捨てました: {e}')

    def _handle_depth_mode(self, message):
        """画面からのカメラの切り替え依頼（§7.2）。

        正しい依頼だけを受け付け、依頼ファイルへ書いて終了コード 75 で
        終わる合図（restart_event）を出す。container_entry.sh が新しい値で
        launch とサーバを起こし直す。
        """
        mode = core.resolve_depth_request(
            message, self._depth_mode, self._depth_available)
        if mode is None or not self._depth_request_file:
            return
        try:
            target = self._depth_request_file
            tmp = f'{target}.tmp'
            with open(tmp, 'w', encoding='utf-8') as f:
                f.write(mode)
            os.replace(tmp, target)
        except OSError as e:
            self.get_logger().warn(
                f'深度カメラの依頼を書けませんでした: {e}')
            return
        self.depth_restart_requested = True
        if self._restart_event is not None:
            self._restart_event.set()

    def _set_entity(self, name, x, y, z, yaw):
        if not self._set_entity_cli.service_is_ready():
            return
        req = SetEntityState.Request()
        # SetEntityState.Request の項目は state（EntityState）だけ。
        # 名前も向きもその中に入れる（person_mover.py と同じ形）。
        req.state.name = name
        req.state.pose.position.x = float(x)
        req.state.pose.position.y = float(y)
        req.state.pose.position.z = float(z)
        half = yaw / 2.0
        req.state.pose.orientation.z = math.sin(half)
        req.state.pose.orientation.w = math.cos(half)
        req.state.reference_frame = 'world'
        self._set_entity_cli.call_async(req)


async def _main_async(args, node, shutdown_event=None):
    loop = asyncio.get_running_loop()
    node.attach_loop(loop)
    # 待ち受けアドレスは --bind で決める（--lan は Origin 検査と
    # config.json の lan にだけ効く。ブリッジ公開時は --bind 0.0.0.0）。
    host = getattr(args, 'bind', '127.0.0.1')

    async def handler(websocket):
        origin = websocket.request.headers.get('Origin')
        host_header = websocket.request.headers.get('Host', '')
        if not core.origin_allowed(origin, host_header, args.lan):
            await websocket.close(
                code=1008, reason='Origin が許可されていません')
            return
        _enable_tcp_nodelay(websocket)
        node.add_client(websocket)
        try:
            async for raw in websocket:
                try:
                    message = json.loads(raw)
                except ValueError:
                    continue
                node.enqueue_incoming(message)
        except Exception:
            pass
        finally:
            node.remove_client(websocket)

    async def process_request(connection, request):
        return _measure_unavailable_response(
            connection, request, getattr(args, 'webui_port', WEBUI_HTTP_PORT))

    async with ws_serve(
            handler, host, getattr(args, 'ws_port', WEBSOCKET_PORT),
            process_request=process_request):
        if shutdown_event is None:
            await asyncio.Future()  # 終わらない（SIGINT で止まる）
        else:
            # 試験用に外から止められるようにする（本番では渡さない）。
            loop = asyncio.get_running_loop()
            await loop.run_in_executor(None, shutdown_event.wait)


def main(argv=None, shutdown_event=None):
    ap = argparse.ArgumentParser(
        description='sim ビューア中継サーバ（HTTP と WebSocket）')
    ap.add_argument('--scene-dir', default='',
                    help='前処理済みシーンの置き場（primitives.json 等）')
    ap.add_argument('--web-dir', default=os.path.join(
        os.path.dirname(os.path.abspath(__file__)), 'web'),
        help='ビューアの静的ファイルの置き場')
    ap.add_argument('--webui-dist', default='/root/th_ws/web_ui/dist',
                    help='WebUI の dist の置き場')
    ap.add_argument('--webui-port', type=int, default=WEBUI_HTTP_PORT)
    ap.add_argument('--viewer-port', type=int, default=VIEWER_HTTP_PORT)
    ap.add_argument('--ws-port', type=int, default=WEBSOCKET_PORT)
    ap.add_argument('--lan', action='store_true',
                    help='LAN からの Origin を許可する（待ち受けとは別。--bind 参照）')
    ap.add_argument('--bind', default='127.0.0.1',
                    help='待ち受けアドレス（既定 127.0.0.1。コンテナ内では 0.0.0.0）')
    ap.add_argument('--commit', default='',
                    help='動かしているコミット（報告のフォームに書く）')
    ap.add_argument('--log-name', default='',
                    help='th_ws/sim_logs のログの名前（報告のフォームに書く）')
    ap.add_argument('--default-scene', action='store_true',
                    help='公開の既定シーン。付けなければ報告に位置とログの名前を書かない')
    ap.add_argument('--depth-mode', default='off',
                    choices=list(core.DEPTH_MODES),
                    help='深度カメラの選択（off/on/avoid・§7.1）')
    ap.add_argument('--depth-request-file', default='',
                    help='画面からの切替依頼を書くファイル（無ければ切替を受けない）')
    ap.add_argument('--depth-available', default='1',
                    choices=('0', '1'),
                    help='Xvfb のある像か（無い像では切替ボタンを押せない・§7.4）')
    # container_entry.sh は `--ros-args -p use_sim_time:=true` を付けてくる。
    # ROS の引数は rclpy.init には元の引数を渡し（use_sim_time が効く）、
    # 自分の argparse には remove_ros_args で除いたものだけを渡す。
    # 知らない引数は今までどおり argparse がエラーにする。
    original_argv = list(sys.argv[1:] if argv is None else argv)
    args = ap.parse_args(remove_ros_args(original_argv))
    host = args.bind

    rclpy.init(args=original_argv)
    # 深度カメラの切替依頼（終了コード 75）の合図と試験用の停止を 1 つにまとめる。
    stop_event = shutdown_event if shutdown_event is not None \
        else threading.Event()
    node = SimViewNode(
        args.scene_dir, lan=args.lan, depth_mode=args.depth_mode,
        depth_request_file=args.depth_request_file,
        depth_available=(args.depth_available == '1'),
        restart_event=stop_event)
    shutting_down = threading.Event()
    spin_thread = threading.Thread(
        target=_spin_guard,
        args=(lambda: rclpy.spin(node), shutting_down),
        daemon=True)
    spin_thread.start()

    primitives = _load_primitives(args.scene_dir)
    viewer_server = start_http_server(
        make_static_handler(args.web_dir, scene_dir=args.scene_dir,
                            config=viewer_config(args, primitives)),
        host, args.viewer_port)
    if os.path.isfile(os.path.join(args.webui_dist, 'index.html')):
        webui_server = start_http_server(
            make_static_handler(args.webui_dist, spa_fallback=True),
            host, args.webui_port)
    else:
        webui_server = None
        print('WebUI の dist が無いため 5173 は配信しません'
              '（先にビルドしてください）', flush=True)
    node.set_http_ready()
    try:
        asyncio.run(_main_async(args, node, stop_event))
    except KeyboardInterrupt:
        pass
    finally:
        shutting_down.set()
        viewer_server.shutdown()
        viewer_server.server_close()
        if webui_server is not None:
            webui_server.shutdown()
            webui_server.server_close()
        node.destroy_node()
        rclpy.shutdown()
        spin_thread.join(timeout=5.0)
    # 切替依頼があった終わり方は 75（ほかの終わり方と区別する・§7.2）。
    if node.depth_restart_requested:
        return core.DEPTH_RESTART_EXIT_CODE
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
