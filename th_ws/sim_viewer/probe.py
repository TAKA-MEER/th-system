#!/usr/bin/env python3
"""probe.py — 起動中の manual sim の反応を測る道具。

rosbridge（9090）へ WebUI と同じ口で話す:
  - `/system/trigger`（UiTrigger）で MANUAL に入る
  - 在席 `/ui/active_screen`（2 Hz）・ジョグのリース `/ui/jog_lease`
    （200 ms）・指令 `/cmd_vel_manual_raw`（100 ms、WebUI と同じ加速度
    ランプつきで中速プリセット相当の比率を送る）
を出し、次の2つの「反応の遅れ」を測る:
  (a) 旋回の指令を出してから真の向きが 0.005 rad 動くまで
  (b) 並進の指令を出してから配信される cmd（/cmd_vel）が 0 でなくなるまで
並進で 2 mm 動くまでの時間は参考値として出す（機体の加速度制限で
遅れゼロでも 0.3〜0.4 秒かかるため、判定には使わない）。

結果は JSON 1 行。目標（DetailedDesign-manualsim.md §1）を満たさなければ
終了コード 1:
  - RTF 0.95 以上 / (a)(b) とも中央値 200 ms 以下・最大 400 ms 以下
  - ビューアへの位置の配信 40 Hz 以上

使い方（ホスト側。websockets が要る）:
    python3 probe.py [--count 10] [--rosbridge-url ws://127.0.0.1:9090]
                     [--viewer-url ws://127.0.0.1:8091]
"""

import argparse
import asyncio
import json
import math
import sys
import time
import uuid

import websockets

# WebUI（useJogLease.js / useActiveScreenPublisher.js）と同じ周期とランプ。
LEASE_MS = 200
CMD_MS = 100
ACTIVE_SCREEN_MS = 500
JOG_LIN_ACCEL_RATIO_PER_S = 1.0   # 比率/s（useJogLease の JOG_LIN_ACCEL）
JOG_ANG_ACCEL_RATIO_PER_S = 4.0   # 比率/s
TARGET_RATIO = 0.55               # 中速プリセット相当（speed_preset_mid）
TURN_TARGET_RATIO = 1.0           # その場旋回のフル倒し（speedPct を掛けない）
MOVE_THRESHOLD_M = 0.002          # 2 mm（参考値の計測にだけ使う）
TURN_THRESHOLD_RAD = 0.005        # 旋回の真の向きの動き始め
CMD_EPSILON = 1e-6                # 配信 cmd が「0 でない」とみなす下限
ORIGIN = 'http://localhost:8090'

GOAL_RTF_MIN = 0.95
GOAL_MEDIAN_MS_MAX = 200.0
GOAL_MAX_MS_MAX = 400.0
GOAL_POSE_HZ_MIN = 40.0


class ProbeError(Exception):
    pass


# ── 純関数（試験対象）──────────────────────────────────────────

def ramp_toward(current, target, max_step):
    if target > current + max_step:
        return current + max_step
    if target < current - max_step:
        return current - max_step
    return float(target)


def median(values):
    values = [v for v in (values or []) if v is not None]
    if not values:
        return None
    ordered = sorted(values)
    n = len(ordered)
    mid = n // 2
    if n % 2:
        return float(ordered[mid])
    return (ordered[mid - 1] + ordered[mid]) / 2.0


def displacement(a, b):
    return math.hypot(float(b[0]) - float(a[0]), float(b[1]) - float(a[1]))


def wrap_angle(angle):
    return (float(angle) + math.pi) % (2.0 * math.pi) - math.pi


def yaw_displacement(a, b):
    return abs(wrap_angle(float(b) - float(a)))


def cmd_nonzero(cmd):
    if not cmd:
        return False
    return any(abs(float(v)) > CMD_EPSILON for v in cmd[:2] if v is not None)


def to_ros_time(epoch_ms):
    sec = int(epoch_ms // 1000)
    nanosec = int(round((epoch_ms - sec * 1000) * 1e6))
    return {'sec': sec, 'nanosec': nanosec}


def make_active_screen(client_id, last_input_ms):
    now_ms = int(time.time() * 1000)
    return {
        'header': {'stamp': to_ros_time(now_ms), 'frame_id': ''},
        'screen_id': 'S-11',
        'client_id': client_id,
        'interacting': True,
        'last_input': to_ros_time(last_input_ms),
    }


def make_twist(vx_ratio, wz_ratio=0.0):
    return {
        'linear': {'x': float(vx_ratio), 'y': 0.0, 'z': 0.0},
        'angular': {'x': 0.0, 'y': 0.0, 'z': float(wz_ratio)},
    }


def _judge(label, values_ms, reasons):
    values = [v for v in (values_ms or []) if v is not None]
    if not values:
        reasons.append(f'{label}のサンプルが無い')
        return
    med = median(values)
    if med > GOAL_MEDIAN_MS_MAX:
        reasons.append(
            f'{label}の中央値 {med:.1f} ms が目標 {GOAL_MEDIAN_MS_MAX:.0f} ms 超過')
    worst = max(values)
    if worst > GOAL_MAX_MS_MAX:
        reasons.append(
            f'{label}の最大 {worst:.1f} ms が目標 {GOAL_MAX_MS_MAX:.0f} ms 超過')


def evaluate(rotation_ms, translation_cmd_ms, rtf_median, pose_rate_hz):
    """目標判定。戻りは (ok, 理由のリスト)。

    並進の2 mm は参考値のため判定に入れない（rotation / translation_cmd
    の2つと RTF・配信速度だけで判定する）。
    """
    reasons = []
    _judge('旋回の遅れ', rotation_ms, reasons)
    _judge('並進指令の遅れ', translation_cmd_ms, reasons)
    if rtf_median is None:
        reasons.append('RTF が取得できませんでした')
    elif rtf_median < GOAL_RTF_MIN:
        reasons.append(f'RTF {rtf_median:.3f} が目標 {GOAL_RTF_MIN} 未満')
    if pose_rate_hz is None:
        reasons.append('ビューアへの配信速度が測れませんでした')
    elif pose_rate_hz < GOAL_POSE_HZ_MIN:
        reasons.append(
            f'ビューアへの配信 {pose_rate_hz:.1f} Hz が目標 {GOAL_POSE_HZ_MIN:.0f} Hz 未満')
    return (not reasons), reasons


# ── rosbridge とのやり取り ─────────────────────────────────────

class Rosbridge:
    def __init__(self, url):
        self._url = url
        self._ws = None
        self._pending = {}
        self._counter = 0
        self.state = None

    async def connect(self):
        self._ws = await websockets.connect(self._url, max_size=16 * 1024 * 1024)
        self._task = asyncio.create_task(self._receive())

    async def _receive(self):
        try:
            async for raw in self._ws:
                try:
                    msg = json.loads(raw)
                except ValueError:
                    continue
                op = msg.get('op')
                if op == 'publish' and msg.get('topic') == '/system/state':
                    self.state = msg.get('msg') or {}
                elif op == 'service_response':
                    fut = self._pending.pop(msg.get('id'), None)
                    if fut is not None and not fut.done():
                        fut.set_result(msg.get('values') or msg.get('result') or {})
        except Exception:
            pass

    async def _send(self, payload):
        if self._ws is None:
            raise ProbeError('rosbridge に接続していません')
        await self._ws.send(json.dumps(payload))

    async def advertise(self, topic, msg_type):
        await self._send({'op': 'advertise', 'topic': topic, 'type': msg_type})

    async def subscribe(self, topic, msg_type):
        await self._send({'op': 'subscribe', 'topic': topic, 'type': msg_type})

    async def publish(self, topic, msg):
        await self._send({'op': 'publish', 'topic': topic, 'msg': msg})

    async def call_trigger(self, trigger, arg):
        self._counter += 1
        call_id = f'probe_{self._counter}'
        loop = asyncio.get_running_loop()
        fut = loop.create_future()
        self._pending[call_id] = fut
        await self._send({
            'op': 'call_service',
            'id': call_id,
            'service': '/system/trigger',
            'type': 'th_system_msgs/UiTrigger',
            'args': {
                'trigger': trigger,
                'arg_json': json.dumps(arg),
                'requester': 'manual_sim_probe',
            },
        })
        try:
            return await asyncio.wait_for(fut, timeout=15.0)
        except asyncio.TimeoutError as e:
            raise ProbeError('/system/trigger への応答がありません') from e

    async def close(self):
        if self._ws is not None:
            try:
                await self._ws.close()
            except Exception:
                pass
            self._ws = None


class ViewerFeed:
    """ビューア ws の受信（pose の時刻列と status の RTF を集める）。"""

    def __init__(self, url):
        self._url = url
        self._ws = None
        self.pose_events = []   # [(wall monotonic, robot [x,y,yaw], cmd [v,w])]
        self.rtfs = []

    async def connect(self):
        self._ws = await websockets.connect(
            self._url, additional_headers={'Origin': ORIGIN},
            max_size=16 * 1024 * 1024)
        self._task = asyncio.create_task(self._receive())

    async def _receive(self):
        try:
            async for raw in self._ws:
                try:
                    msg = json.loads(raw)
                except ValueError:
                    continue
                now = time.monotonic()
                if msg.get('type') == 'pose' and msg.get('robot'):
                    self.pose_events.append(
                        (now, list(msg['robot']), list(msg.get('cmd') or [])))
                elif msg.get('type') == 'status' and msg.get('rtf') is not None:
                    try:
                        self.rtfs.append(float(msg['rtf']))
                    except (TypeError, ValueError):
                        pass
        except Exception:
            pass

    @property
    def latest_robot(self):
        return self.pose_events[-1][1] if self.pose_events else None

    def latest_event(self):
        return self.pose_events[-1] if self.pose_events else None

    async def close(self):
        if self._ws is not None:
            try:
                await self._ws.close()
            except Exception:
                pass
            self._ws = None


async def _wait_for(predicate, timeout_s, what):
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        value = predicate()
        if value:
            return value
        await asyncio.sleep(0.05)
    raise ProbeError(f'{what} が {timeout_s:.0f} 秒待っても来ませんでした')


async def run(args):
    rotation_ms = []
    translation_cmd_ms = []
    translation_move_ms = []  # 参考値（None は2mmまで動かなかった回）。
    jog_windows = []
    viewer = ViewerFeed(args.viewer_url)
    ros = Rosbridge(args.rosbridge_url)
    client_id = str(uuid.uuid4())
    screen_task = None
    try:
        try:
            await ros.connect()
        except Exception as e:
            raise ProbeError(f'rosbridge（{args.rosbridge_url}）に接続できません: {e}') from e
        await ros.advertise('/ui/active_screen', 'th_system_msgs/ActiveScreen')
        await ros.advertise('/ui/jog_lease', 'std_msgs/String')
        await ros.advertise('/cmd_vel_manual_raw', 'geometry_msgs/Twist')
        await ros.subscribe('/system/state', 'th_system_msgs/SystemState')

        last_input_ms = [int(time.time() * 1000)]

        async def screen_loop():
            while True:
                await ros.publish('/ui/active_screen',
                                  make_active_screen(client_id, last_input_ms[0]))
                await asyncio.sleep(ACTIVE_SCREEN_MS / 1000.0)

        screen_task = asyncio.create_task(screen_loop())

        state = await _wait_for(
            lambda: ros.state if (ros.state and ros.state.get('mode') == 'IDLE') else None,
            args.timeout, '/system/state の IDLE を待っていますが')
        result = await ros.call_trigger('ui.enter_mode', {'mode': 'MANUAL'})
        if result.get('accepted') is False:
            raise ProbeError(
                f"MANUAL への遷移が拒否されました: {result.get('reject_reason_key')}")
        await _wait_for(
            lambda: ros.state if (ros.state and ros.state.get('mode') == 'MANUAL') else None,
            15.0, 'MANUAL への遷移を確認できません')

        try:
            await viewer.connect()
        except Exception as e:
            raise ProbeError(f'ビューア（{args.viewer_url}）に接続できません: {e}') from e
        await _wait_for(lambda: viewer.latest_robot, 15.0, 'ビューアの最初の位置')

        lin_step = JOG_LIN_ACCEL_RATIO_PER_S * (CMD_MS / 1000.0)
        ang_step = JOG_ANG_ACCEL_RATIO_PER_S * (CMD_MS / 1000.0)

        async def drive(target_vx, target_wz, check):
            """WebUI と同じ周期・ランプで jog し、check が非 None になったら止める。

            check(event, base_robot) は event=(時刻, robot, cmd) を受け、
            検出したら時刻などを返す。戻りは (最初の指令時刻, check の結果,
            開始時の robot)。時間切れなら結果は None。
            """
            await ros.publish('/cmd_vel_manual_raw', make_twist(0.0))
            await asyncio.sleep(0.35)  # 静止を確かめてから測る。
            base_event = viewer.latest_event()
            if base_event is None:
                raise ProbeError('ビューアの位置が途切れています')
            base_robot = list(base_event[1])
            sent_v = 0.0
            sent_w = 0.0
            first_cmd_t = None
            start_t = time.monotonic()
            next_lease = start_t
            next_cmd = start_t
            last_input_ms[0] = int(time.time() * 1000)
            try:
                while time.monotonic() - start_t < args.sample_timeout:
                    now = time.monotonic()
                    if now >= next_lease:
                        await ros.publish('/ui/jog_lease', {'data': client_id})
                        next_lease = now + LEASE_MS / 1000.0
                    if now >= next_cmd:
                        sent_v = ramp_toward(sent_v, target_vx, lin_step)
                        sent_w = ramp_toward(sent_w, target_wz, ang_step)
                        if first_cmd_t is None:
                            first_cmd_t = now
                        await ros.publish(
                            '/cmd_vel_manual_raw', make_twist(sent_v, sent_w))
                        next_cmd = now + CMD_MS / 1000.0
                    event = viewer.latest_event()
                    if event is not None and first_cmd_t is not None:
                        found = check(event, base_robot)
                        if found is not None:
                            return first_cmd_t, found, base_robot
                    await asyncio.sleep(0.005)
                return first_cmd_t, None, base_robot
            finally:
                try:
                    await ros.publish('/cmd_vel_manual_raw', make_twist(0.0))
                except Exception:
                    pass

        for index in range(args.count):
            direction = 1.0 if index % 2 == 0 else -1.0

            # (a) 旋回: 真の向きが 0.005 rad 動くまで。
            def check_turn(event, base, _dir=direction):
                _yaw = event[1][2] if len(event[1]) > 2 else 0.0
                _base_yaw = base[2] if len(base) > 2 else 0.0
                if yaw_displacement(_base_yaw, _yaw) >= TURN_THRESHOLD_RAD:
                    return event[0]
                return None

            first_t, turned_at, _base = await drive(
                0.0, direction * TURN_TARGET_RATIO, check_turn)
            if turned_at is None or first_t is None:
                raise ProbeError(
                    f'{index + 1} 回目（旋回）: 向きが '
                    f'{TURN_THRESHOLD_RAD} rad 動きませんでした'
                    f'（{args.sample_timeout:.0f} 秒待ちました）')
            rotation_ms.append(round((turned_at - first_t) * 1000.0, 1))
            jog_windows.append((first_t, turned_at))

            # (b) 並進: 配信 cmd が 0 でなくなるまで（判定）。
            #     2 mm 動くまでは参考値として続けて測る。向きは変えない。
            trans_state = {'cmd_t': None}

            def check_translation(event, base):
                if trans_state['cmd_t'] is None and cmd_nonzero(event[2]):
                    trans_state['cmd_t'] = event[0]
                if (trans_state['cmd_t'] is not None
                        and displacement(base, event[1]) >= MOVE_THRESHOLD_M):
                    return trans_state['cmd_t'], event[0]
                return None

            first_t, moved, _base = await drive(
                direction * TARGET_RATIO, 0.0, check_translation)
            if trans_state['cmd_t'] is None or first_t is None:
                raise ProbeError(
                    f'{index + 1} 回目（並進）: 配信 cmd が 0 でなくなりませんでした'
                    f'（{args.sample_timeout:.0f} 秒待ちました）')
            translation_cmd_ms.append(
                round((trans_state['cmd_t'] - first_t) * 1000.0, 1))
            if moved is not None:
                translation_move_ms.append(round((moved[1] - first_t) * 1000.0, 1))
                jog_windows.append((first_t, moved[1]))
            else:
                translation_move_ms.append(None)
                jog_windows.append((first_t, first_t + args.sample_timeout))

        rtf_median = median(viewer.rtfs)
        total_window = sum(end - start for start, end in jog_windows)
        pose_count = sum(
            1 for event in viewer.pose_events
            if any(start - 0.05 <= event[0] <= end + 0.05
                   for start, end in jog_windows))
        pose_rate = (pose_count / total_window) if total_window > 0 else None
        ok, reasons = evaluate(
            rotation_ms, translation_cmd_ms, rtf_median, pose_rate)
        return {
            'ok': ok,
            'count': len(rotation_ms),
            'rotation_ms': rotation_ms,
            'rotation_median_ms': median(rotation_ms),
            'rotation_max_ms': max(rotation_ms) if rotation_ms else None,
            'translation_cmd_ms': translation_cmd_ms,
            'translation_cmd_median_ms': median(translation_cmd_ms),
            'translation_cmd_max_ms': (
                max(translation_cmd_ms) if translation_cmd_ms else None),
            'translation_move_ms': translation_move_ms,
            'translation_move_median_ms': median(translation_move_ms),
            'translation_move_max_ms': (
                max([v for v in translation_move_ms if v is not None], default=None)),
            'rtf_median': rtf_median,
            'pose_hz': pose_rate,
            'reasons': reasons,
        }
    except ProbeError as e:
        # 途中までのサンプルを報告に残す。
        e.partial = {
            'rotation_ms': list(rotation_ms),
            'translation_cmd_ms': list(translation_cmd_ms),
            'translation_move_ms': list(translation_move_ms),
        }
        raise
    finally:
        if screen_task is not None:
            screen_task.cancel()
        try:
            await ros.publish('/cmd_vel_manual_raw', make_twist(0.0))
        except Exception:
            pass
        await ros.close()
        await viewer.close()


def main(argv=None):
    ap = argparse.ArgumentParser(
        description='起動中の manual sim の反応（RTF・遅延・配信速度）を測る')
    ap.add_argument('--rosbridge-url', default='ws://127.0.0.1:9090')
    ap.add_argument('--viewer-url', default='ws://127.0.0.1:8091')
    ap.add_argument('--count', type=int, default=10,
                    help='測る回数（10 以上）')
    ap.add_argument('--timeout', type=float, default=90.0,
                    help='IDLE になるまでの待ち時間（秒）')
    ap.add_argument('--sample-timeout', type=float, default=6.0,
                    help='1 回分のジョグ（旋回・並進）の最大待ち時間（秒）')
    args = ap.parse_args(argv)
    if args.count < 10:
        ap.error('--count は 10 以上で指定してください')

    async def _run_and_report():
        try:
            result = await run(args)
            print(json.dumps(result, ensure_ascii=False))
            return 0 if result['ok'] else 1
        except ProbeError as e:
            partial = getattr(e, 'partial', {}) or {}
            rotation = partial.get('rotation_ms', [])
            print(json.dumps(
                {'ok': False, 'error': str(e), 'count': len(rotation),
                 'rotation_ms': rotation,
                 'translation_cmd_ms': partial.get('translation_cmd_ms', []),
                 'translation_move_ms': partial.get('translation_move_ms', [])},
                ensure_ascii=False))
            return 1
        except Exception as e:  # 接続失敗なども JSON 1 行で返す。
            print(json.dumps(
                {'ok': False, 'error': f'{type(e).__name__}: {e}',
                 'count': 0, 'rotation_ms': [], 'translation_cmd_ms': [],
                 'translation_move_ms': []}, ensure_ascii=False))
            return 1

    return asyncio.run(_run_and_report())


if __name__ == '__main__':
    raise SystemExit(main())
