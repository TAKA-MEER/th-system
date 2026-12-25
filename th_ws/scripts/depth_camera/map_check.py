#!/usr/bin/env python3
"""障害物の 3D 地図（depth_map）を、動いている sim で通しに確かめる。約 60 秒。

設計: docs/plan/detailed/DetailedDesign-depthcamera.md §5.5。
  ros2 launch th_bringup gazebo.launch.py scenario:=depth_obstacles depth_camera:=true operator:=true …
自分で走らせ、状態（/system/state）も自分で出すので、先に obstacle_limiter と state_manager を止める。
  1. 地図作成: 走ってその場で 1 周 → 天板・低い箱が正しい所にあり、無い物が無い
  2. 会場地図の保存と一緒に map.depth.npz ができる
  3. 会場地図を破棄して開き直す → 3D 地図も戻る
  4. 低い箱をどけてもう 1 周 → 箱だけ消え、天板は残る。ファイルは変わらない
"""
import json
import os
import sys
import time

import numpy as np
import rclpy
from gazebo_msgs.srv import SetEntityState
from geometry_msgs.msg import Twist
from obstacle_check import Obst, off, solids
from rclpy.qos import QoSDurabilityPolicy, QoSProfile
from sensor_msgs.msg import PointCloud2
from sim_check import boxes
from std_msgs.msg import String
from std_srvs.srv import Trigger
from th_system_msgs.msg import SystemState
from th_system_msgs.srv import OpenMapSession

LATCHED = QoSProfile(depth=1, durability=QoSDurabilityPolicy.TRANSIENT_LOCAL)


class MapCheck(Obst):
    def __init__(self):
        super().__init__()
        self.cloud = self.st = None
        self.n.create_subscription(PointCloud2, '/depth_map/obstacles', self._map, LATCHED)
        self.n.create_subscription(
            String, '/depth_map/status', lambda m: setattr(self, 'st', json.loads(m.data)), LATCHED)
        self.ps = self.n.create_publisher(SystemState, '/system/state', LATCHED)
        self.pv = self.n.create_publisher(Twist, '/cmd_vel', 10)
        self.n.create_timer(.2, lambda: self.ps.publish(SystemState(mode='PREP', state='MAPPING')))

    def _map(self, m):
        a = np.frombuffer(bytes(m.data), np.uint8).reshape(-1, 16) if m.data else np.zeros((0, 16), np.uint8)
        self.cloud = a[:, :12].copy().view('<f4').reshape(-1, 3)

    def drive(self, v, w, sec):
        m = Twist()
        m.linear.x, m.angular.z = v, w
        end = time.monotonic() + sec
        while time.monotonic() < end:
            self.pv.publish(m)
            self.spin(.05)
        self.pv.publish(Twist())

    def turn(self, rad, w=.6):
        """真の向きで rad だけ回る。"""
        def yaw():
            r = self.poses[-1][1]
            return np.arctan2(r[1, 0], r[0, 0])
        a, last, end = 0., yaw(), time.monotonic() + 25
        while a < rad and time.monotonic() < end:
            self.drive(0., w, .1)
            y = yaw()
            a += (y - last + np.pi) % (2 * np.pi) - np.pi
            last = y

    def call(self, typ, name, req, sec=40):
        c = self.n.create_client(typ, name)
        c.wait_for_service(timeout_sec=5)
        f, end = c.call_async(req), time.monotonic() + sec
        while not f.done() and time.monotonic() < end:
            self.spin(.1)
        return f.result()

    def look(self, text, want, gone=()):
        bx, P, d = boxes(), self.cloud, None
        d = off(P, solids())
        # 前後 1 マスのずれまでは許す（自己位置の誤差・マスの大きさ）
        n = {k: int((off(P, [bx[k]]) < .08).sum()) for k in ('table', 'low_box', 'overhang', 'flat_board')}
        fake = int((d > .08).sum()) - (n['low_box'] if 'low_box' in gone else 0)
        self.say(all(n[k] >= 10 for k in want) and all(n[k] == 0 for k in gone) and fake <= len(P) * .005,
                 f'{text}: {len(P)} 点・{n}・どの物からも 8 cm より遠い点 {fake}（最大 {d.max()*100 if len(P) else 0:.0f} cm）')
        return n


def main():
    c = MapCheck()
    c.spin(3.)
    if c.st is None:
        c.say(False, '/depth_map/status が届かない')
        return 1
    c.drive(.4, 0., 3.5)
    c.turn(2 * np.pi)
    c.spin(1.5)
    c.look('地図作成', ('table', 'low_box'), ())
    r = c.call(OpenMapSession, '/map_session/open',
               OpenMapSession.Request(slot='VENUE', session_id='venue', mode='save'))
    c.spin(2.)
    f = '/root/th_data/sim/venue/map.depth.npz'
    raw = open(f, 'rb').read() if os.path.exists(f) else b''
    c.say(r and r.success and raw and c.st['file'] == 'saved', f'保存: {len(raw)/1024:.0f} KB・{c.st}')
    saved = len(c.cloud)
    c.call(Trigger, '/slam_control/discard_map', Trigger.Request())
    c.spin(2.)
    c.say(len(c.cloud) == 0, f'会場地図の破棄: 残り {len(c.cloud)} 点')
    _, R, p = c.poses[-1]
    r = c.call(OpenMapSession, '/map_session/open', OpenMapSession.Request(
        slot='VENUE', session_id='venue', mode='reload', has_initial_pose=True,
        initial_x=float(p[0]), initial_y=float(p[1]), initial_yaw=float(np.arctan2(R[1, 0], R[0, 0]))))
    c.spin(2.)
    c.say(r and r.success and c.st['file'] == 'loaded' and c.st['stored'] >= saved * .9, f'開く: {c.st}')
    q = SetEntityState.Request()
    q.state.name = 'low_box'
    q.state.pose.position.x, q.state.pose.position.y, q.state.pose.position.z = 20., 20., .09
    c.set_state.call_async(q)
    c.turn(2 * np.pi)
    c.spin(1.5)
    c.look('箱をどけて 1 周', ('table',), ('low_box',))
    c.say(open(f, 'rb').read() == raw, f'ファイルは変わらない・{c.st}')
    rclpy.shutdown()
    print('合格' if c.ok else '不合格')
    return 0 if c.ok else 1


if __name__ == '__main__':
    sys.exit(main())
