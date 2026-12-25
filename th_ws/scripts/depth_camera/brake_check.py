#!/usr/bin/env python3
"""カメラだけが見つけた障害物の警告（depth_brake）を、動いている sim で確かめる。約 70 秒。

設計: docs/plan/detailed/DetailedDesign-depthcamera.md §7.3。
  ros2 launch th_bringup gazebo.launch.py scenario:=depth_obstacles depth_camera:=true operator:=true …
先に launch の depth_brake だけを止める（場面ごとに自分で起動し直す。機体を瞬間移動させると、
オドメトリの座標で覚えた物の場所が合わなくなるため）。ほかのノードは全部生かしたまま、
画面と同じ入口（/ui/jog_lease・/cmd_vel_manual_raw）から走らせる。/cmd_vel を出すのは obstacle_limiter だけ。
"""
import json
import os
import signal
import subprocess
import sys
import tempfile
import time

import numpy as np
import rclpy
from ament_index_python.packages import get_package_prefix
from geometry_msgs.msg import Twist
from obstacle_check import Obst
from rclpy.qos import QoSDurabilityPolicy, QoSProfile, qos_profile_sensor_data
from std_msgs.msg import String
from th_system_msgs.msg import ActiveScreen, LimiterStatus, SystemState
from th_system_msgs.srv import UiTrigger

LATCHED = QoSProfile(depth=1, durability=QoSDurabilityPolicy.TRANSIENT_LOCAL)
SOUTH = -np.pi / 2
V_MAX, W_MAX = .568, 1.2       # スティックの値は最高速に対する割合（registry の v_max・w_max）


class BrakeCheck(Obst):
    def __init__(self):
        super().__init__()
        n = self.n
        self.sys = self.proc = None
        self.brake, self.lim, self.out, self.v, self.w = [], [], [], None, 0.
        self.log = tempfile.mkdtemp(prefix='brake_check_')
        n.create_subscription(SystemState, '/system/state', lambda m: setattr(self, 'sys', m), LATCHED)
        n.create_subscription(String, '/depth_camera/brake', self._brake, 10)
        n.create_subscription(LimiterStatus, '/safety/limiter_status', self.lim.append, qos_profile_sensor_data)
        n.create_subscription(Twist, '/cmd_vel', lambda m: self.out.append(m.linear.x), 10)
        self.scr = n.create_publisher(ActiveScreen, '/ui/active_screen', 5)
        self.jog = n.create_publisher(String, '/ui/jog_lease', 1)
        self.raw = n.create_publisher(Twist, '/cmd_vel_manual_raw', 10)
        self.trg = n.create_client(UiTrigger, '/system/trigger')
        n.create_timer(.5, self._screen)
        n.create_timer(.05, self._stick)

    def _screen(self):
        self.scr.publish(ActiveScreen(screen_id='S-11', client_id='brake-check', interacting=True,
                                      last_input=self.n.get_clock().now().to_msg()))

    def _stick(self):
        if self.v is None:
            return
        self.jog.publish(String(data='brake-check'))
        t = Twist()
        t.linear.x, t.angular.z = float(self.v / V_MAX), float(self.w / W_MAX)
        self.raw.publish(t)

    def _brake(self, m):
        self.brake.append((self.poses[-1][2][:2] if self.poses else None, json.loads(m.data)))

    def trigger(self, name, **arg):
        self.trg.wait_for_service(timeout_sec=5)
        f = self.trg.call_async(UiTrigger.Request(trigger=name, arg_json=json.dumps(arg), requester='brake-check'))
        end = time.monotonic() + 3
        while not f.done() and time.monotonic() < end:
            self.spin(.05)
        return f.result()

    def restart(self):
        if self.proc:
            self.proc.send_signal(signal.SIGINT)
            self.proc.wait(timeout=10)
        self.proc = subprocess.Popen(
            [os.path.join(get_package_prefix('th_perception'), 'lib', 'th_perception', 'depth_brake.py'),
             '--ros-args', '-r', '__node:=depth_brake', '-p', 'use_sim_time:=true',
             '--params-file', '/root/th_data/generated/depth_brake.yaml', '-p', f'log_dir:={self.log}'])

    def events(self):
        p = os.path.join(self.log, 'events.jsonl')
        return [json.loads(x) for x in open(p, encoding='utf-8')] if os.path.exists(p) else []

    def scene(self, x, y, yaw):
        self.v = None
        self.spin(.7)
        self.place(x, y, yaw)
        self.restart()
        self.brake.clear()
        end = time.monotonic() + 10
        while time.monotonic() < end and not (self.brake and self.brake[-1][1]['camera_ok']):
            self.spin(.1)
        self.spin(1.)                # 見えている物を覚えるまで（3 枚・毎秒 5 枚）
        self.brake.clear()
        self.lim.clear()
        self.out.clear()

    def go(self, v, w=0., sec=20., until=None):
        self.v, self.w = v, w
        end = time.monotonic() + sec
        while time.monotonic() < end and not (until and until(self.poses[-1][2])):
            self.spin(.02)
        self.v, self.w = 0., 0.

    def warned(self):
        return [(p, b) for p, b in self.brake if b['state'] != 'NONE']


def main():
    c = BrakeCheck()
    c.spin(2.)
    r = c.trigger('ui.enter_mode', mode='MANUAL')
    c.v = 0.
    c.spin(1.)
    c.say(r is not None and c.sys and c.sys.mode == 'MANUAL' and c.sys.auto_brake,
          f'手動走行に入る: {c.sys and (c.sys.mode, c.sys.state, c.sys.zone, c.sys.speed_limit, c.sys.auto_brake)}')
    pubs = [p.node_name for p in c.n.get_publishers_info_by_topic('/cmd_vel')]
    c.say(pubs == ['obstacle_limiter'], f'/cmd_vel を出すのは {pubs}')

    # 近づくと警告が出る。低い箱へは、床の薄い板（y 0.7〜）に車輪が乗らない線で近づく。機体は減速しない
    for name, at, edge, axis, stop in (
            ('低い箱', (-3.8, .33, 0.), -1.7, 0, .60), ('張り出し（脚なし）', (2.5, -1.2, SOUTH), -3.2, 1, .60)):
        c.scene(*at)
        c.go(.5, until=lambda p: abs(edge - p[axis]) < stop)
        out = np.array(c.out)            # スティックを放すまで
        n = len(c.events())
        end = time.monotonic() + 6       # 放してから止まりきるまで 30 cm ほど進む
        while time.monotonic() < end and len(c.events()) == n:
            c.spin(.1)
        c.spin(.6)
        W = c.warned()
        d0 = abs(edge - W[0][0][axis]) if W else np.nan
        drop = float((np.maximum.accumulate(out) - out).max())
        inside = len([1 for q, b in W if abs(edge - q[axis]) > stop])
        c.say(W and .60 < d0 < .80 and W[-1][1]['direction'] == 'forward',
              f'{name}: 中心から {d0*100:.0f} cm で警告（目安 70 cm）・最後 '
              + (f'{W[-1][1]["state"]}・{W[-1][1]["source"]}・{W[-1][1]["distance_m"]*100:.0f} cm' if W else 'なし'))
        c.say(drop < .005 and out.max() > .4 and inside,
              f'{name}: 警告が出ても速度は落ちない（最高 {out.max():.2f} m/s・落ち込み {drop:.3f} m/s・放す前の警告 {inside} 件）')
        c.say(len(c.events()) == n + 1 and c.brake[-1][1]['state'] == 'NONE',
              f'{name}: 止まると消えて記録が 1 行増える {json.dumps(c.events()[-1:], ensure_ascii=False)}')

    # LiDAR にも見える壁では出さない（LiDAR が止める）
    # 無線の遅れのぶん行き過ぎ、57 cm より手前では止まらない。ここでは当たらないこと（27.5 cm）だけを見る
    c.scene(-3.0, 2.0, np.pi / 2)
    c.go(.5, sec=7.)
    gap, last = 4. - c.poses[-1][2][1], c.out[-1]
    c.say(not c.warned() and max(c.out) > .4 and abs(last) < .1 and .30 < gap < .7,
          f'壁: LiDAR が止める（中心から {gap*100:.0f} cm・{last:.2f} m/s）。カメラの警告 {len(c.warned())} 件')

    # 何も無い所。急停止・旋回・後退・梁の下
    n = len(c.events())
    c.scene(-4.0, -3.0, 0.)
    for v, w, sec in ((.5, 0., 3.), (0., 0., .5), (0., .6, 4.), (.4, .4, 3.), (-.4, 0., 2.), (.5, 0., 1.)):
        c.go(v, w, sec)
    c.spin(1.)
    b = c.brake[-1][1] if c.brake else {}
    c.say(not c.warned() and len(c.events()) == n and b.get('watched_m', 0) > 2.,
          f'何も無い所: 警告 {len(c.warned())} 件・{b.get("watched_m", 0):.1f} m／{b.get("watched_s", 0):.1f} 秒を見た'
          + (f'・例 {c.warned()[0]}' if c.warned() else ''))
    c.proc.send_signal(signal.SIGINT)
    c.say(c.proc.wait(timeout=10) == 0, 'Ctrl-C で終わる')
    rclpy.shutdown()
    print('合格' if c.ok else '不合格')
    return 0 if c.ok else 1


if __name__ == '__main__':
    sys.exit(main())
