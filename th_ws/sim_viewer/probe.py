#!/usr/bin/env python3
"""probe.py — 起動中の manual sim の反応を測る道具。

rosbridge（9090）へ WebUI と同じ口で話す:
  - `/system/trigger`（UiTrigger）で MANUAL に入る
  - 在席 `/ui/active_screen`（2 Hz）・ジョグのリース `/ui/jog_lease`
    （200 ms）・指令 `/cmd_vel_manual_raw`（100 ms、WebUI と同じ加速度
    ランプつきで中速プリセット相当の比率を送る）
を出し、ビューアの ws（8091）に届く真の位置が 2 mm 動くまでを測る。

結果は JSON 1 行。目標（DetailedDesign-manualsim.md §1）を満たさなければ
終了コード 1:
  - RTF 0.95 以上 / 指令→位置が動き始めるまで 中央値 200 ms 以下・最大 400 ms 以下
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
MOVE_THRESHOLD_M = 0.002          # 2 mm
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


def evaluate(latencies_ms, rtf_median, pose_rate_hz):
    """目標判定。戻りは (ok, 理由のリスト)。"""
    reasons = []
    med = median(latencies_ms)
    if med is None:
        reasons.append('遅延のサンプルが無い')
    else:
        if med > GOAL_MEDIAN_MS_MAX:
            reasons.append(f'遅延の中央値 {med:.1f} ms が目標 {GOAL_MEDIAN_MS_MAX:.0f} ms 超過')
        worst = max(latencies_ms)
        if worst > GOAL_MAX_MS_MAX:
            reasons.append(f'遅延の最大 {worst:.1f} ms が目標 {GOAL_MAX_MS_MAX:.0f} ms 超過')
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
        self.pose_events = []   # [(wall monotonic, robot [x,y,yaw])]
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
                    self.pose_events.append((now, list(msg['robot'])))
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
    latencies = []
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

        cmd_step = JOG_LIN_ACCEL_RATIO_PER_S * (CMD_MS / 1000.0)
        for index in range(args.count):
            direction = 1.0 if index % 2 == 0 else -1.0
            target = TARGET_RATIO * direction
            # 静止を確かめてから測る。
            await ros.publish('/cmd_vel_manual_raw', make_twist(0.0))
            await asyncio.sleep(0.35)
            base = viewer.latest_robot
            if base is None:
                raise ProbeError('ビューアの位置が途切れています')
            sent = 0.0
            first_cmd_t = None
            start_t = time.monotonic()
            next_lease = start_t
            next_cmd = start_t
            detected_at = None
            last_input_ms[0] = int(time.time() * 1000)
            while time.monotonic() - start_t < args.sample_timeout:
                now = time.monotonic()
                if now >= next_lease:
                    await ros.publish('/ui/jog_lease', {'data': client_id})
                    next_lease = now + LEASE_MS / 1000.0
                if now >= next_cmd:
                    sent = ramp_toward(sent, target, cmd_step)
                    if first_cmd_t is None:
                        first_cmd_t = now
                    await ros.publish('/cmd_vel_manual_raw', make_twist(sent))
                    next_cmd = now + CMD_MS / 1000.0
                robot = viewer.latest_robot
                if robot is not None and first_cmd_t is not None:
                    if displacement(base, robot) >= MOVE_THRESHOLD_M:
                        # 受信した姿勢の時刻で測る（ポーリングの周期を混ぜない）。
                        detected_at = viewer.pose_events[-1][0]
                        break
                await asyncio.sleep(0.005)
            if detected_at is None or first_cmd_t is None:
                raise ProbeError(
                    f'{index + 1} 回目: 位置が 2 mm 動きませんでした'
                    f'（{args.sample_timeout:.0f} 秒待ちました）')
            latencies.append(round((detected_at - first_cmd_t) * 1000.0, 1))
            jog_windows.append((first_cmd_t, detected_at))
            await ros.publish('/cmd_vel_manual_raw', make_twist(0.0))

        rtf_median = median(viewer.rtfs)
        total_window = sum(end - start for start, end in jog_windows)
        pose_count = sum(
            1 for (t, _robot) in viewer.pose_events
            if any(start - 0.05 <= t <= end + 0.05 for start, end in jog_windows))
        pose_rate = (pose_count / total_window) if total_window > 0 else None
        ok, reasons = evaluate(latencies, rtf_median, pose_rate)
        return {
            'ok': ok,
            'count': len(latencies),
            'latency_ms': latencies,
            'median_ms': median(latencies),
            'max_ms': max(latencies) if latencies else None,
            'rtf_median': rtf_median,
            'pose_hz': pose_rate,
            'reasons': reasons,
        }
    except ProbeError as e:
        e.latencies = list(latencies)  # 途中までのサンプルを報告に残す。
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
                    help='1 回分のジョグで 2 mm 動くまでの最大待ち時間（秒）')
    args = ap.parse_args(argv)
    if args.count < 10:
        ap.error('--count は 10 以上で指定してください')

    async def _run_and_report():
        latencies = []
        try:
            result = await run(args)
            print(json.dumps(result, ensure_ascii=False))
            return 0 if result['ok'] else 1
        except ProbeError as e:
            latencies = getattr(e, 'latencies', [])
            print(json.dumps(
                {'ok': False, 'error': str(e), 'count': len(latencies),
                 'latency_ms': latencies}, ensure_ascii=False))
            return 1
        except Exception as e:  # 接続失敗なども JSON 1 行で返す。
            print(json.dumps(
                {'ok': False, 'error': f'{type(e).__name__}: {e}',
                 'count': 0, 'latency_ms': []}, ensure_ascii=False))
            return 1

    return asyncio.run(_run_and_report())


if __name__ == '__main__':
    raise SystemExit(main())
