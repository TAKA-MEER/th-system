#!/usr/bin/env python3
"""深度カメラの sim（scenario:=depth_obstacles）が設計どおりかを、動いている sim で測る。

設計: docs/plan/detailed/DetailedDesign-depthcamera.md §3 の 2〜4。約 40 秒で終わる。
  1. 別の端末で: xvfb-run -a -s "-screen 0 1024x768x24" ros2 launch th_bringup gazebo.launch.py \
       scenario:=depth_obstacles depth_camera:=true gui:=false rviz:=false
  2. python3 sim_check.py [--save 深度を残すファイル.npz]
機体の真の位置（/gazebo/model_states）と TF で深度を世界の座標に戻し、置いた物の位置と比べる。
機体を瞬間移動させるので、ほかの確認と同時に使わない。
"""
import argparse
import os
import sys
import time
import xml.etree.ElementTree as ET

import numpy as np
import rclpy
import tf2_ros
from ament_index_python.packages import get_package_share_directory
from gazebo_msgs.msg import ModelStates
from gazebo_msgs.srv import SetEntityState
from rclpy.parameter import Parameter
from rclpy.qos import qos_profile_sensor_data as Q
from sensor_msgs.msg import CameraInfo, Image, LaserScan


def rot(q):
    x, y, z, w = q.x, q.y, q.z, q.w
    return np.array([[1-2*(y*y+z*z), 2*(x*y-z*w), 2*(x*z+y*w)],
                     [2*(x*y+z*w), 1-2*(x*x+z*z), 2*(y*z-x*w)],
                     [2*(x*z-y*w), 2*(y*z+x*w), 1-2*(x*x+y*y)]])


class Check:
    def __init__(self):
        rclpy.init()
        self.n = rclpy.create_node('sim_check')
        self.t, self.last, self.ok = {}, {}, True
        for typ, name, qos in (
                (LaserScan, '/sim/scan', Q), (LaserScan, '/scan', Q),
                (Image, '/sim/depth/image', Q), (Image, '/depth_camera/depth', Q),
                (Image, '/depth_camera/color', Q), (CameraInfo, '/depth_camera/camera_info', Q),
                (ModelStates, '/gazebo/model_states', 10)):
            self.n.create_subscription(typ, name, self._cb(name), qos)
        self.buf = tf2_ros.Buffer()
        self.lis = tf2_ros.TransformListener(self.buf, self.n)
        self.set_state = self.n.create_client(SetEntityState, '/gazebo/set_entity_state')

    def _cb(self, name):
        def f(m):
            now = time.monotonic()
            key = (m.header.stamp.sec, m.header.stamp.nanosec) if hasattr(m, 'header') else None
            self.t.setdefault(name, {})[key if key else now] = now
            self.last[name] = m
        return f

    def spin(self, sec):
        end = time.monotonic() + sec
        while time.monotonic() < end:
            rclpy.spin_once(self.n, timeout_sec=0.01)

    def say(self, ok, text):
        self.ok &= bool(ok)
        print('OK  ' if ok else 'NG  ', text, flush=True)

    def lag(self, src, dst, want_ms):
        a, b = self.t.get(src, {}), self.t.get(dst, {})
        d = sorted((b[k] - a[k]) * 1e3 for k in b if k in a)
        if len(d) < 10:
            return self.say(False, f'{dst}: 対になる {src} が {len(d)} 件しか無い')
        med, p95 = d[len(d)//2], d[int(len(d)*.95)]
        self.say(want_ms - 5 <= med <= want_ms + 25,
                 f'{dst} の遅れ 中央 {med:.0f} ms・95% {p95:.0f} ms（設定 {want_ms} ms・{len(d)} 件）')

    def place(self, x, y, yaw):
        r = SetEntityState.Request()
        r.state.name = 'th_robot'
        r.state.pose.position.x, r.state.pose.position.y = x, y
        r.state.pose.position.z = 0.0
        r.state.pose.orientation.z, r.state.pose.orientation.w = np.sin(yaw/2), np.cos(yaw/2)
        f = self.set_state.call_async(r)
        rclpy.spin_until_future_complete(self.n, f, timeout_sec=5)
        self.spin(2.0)

    def base_pose(self):
        """model_states の th_robot は root link（base_footprint）の姿勢。"""
        m = self.last['/gazebo/model_states']
        p = m.pose[m.name.index('th_robot')]
        return rot(p.orientation), np.array([p.position.x, p.position.y, p.position.z])

    def to_world(self, pts, frame):
        t = self.buf.lookup_transform('base_footprint', frame, rclpy.time.Time()).transform
        r, o = self.base_pose()
        v = t.translation
        return (pts @ rot(t.rotation).T + [v.x, v.y, v.z]) @ r.T + o

    def depth_world(self):
        m, i = self.last['/depth_camera/depth'], self.last['/depth_camera/camera_info']
        z = np.frombuffer(bytes(m.data), np.uint16).reshape(m.height, m.width) / 1e3
        v, u = np.mgrid[0:m.height, 0:m.width]
        ok = (z > .2) & (z < 5.9)
        p = np.stack([(u - i.k[2]) / i.k[0] * z, (v - i.k[5]) / i.k[4] * z, z], -1)[ok]
        return self.to_world(p, m.header.frame_id)

    def scan_world(self):
        s = self.last['/scan']
        r = np.array(s.ranges)
        a = s.angle_min + np.arange(len(r)) * s.angle_increment
        ok = np.isfinite(r) & (r > s.range_min) & (r < s.range_max)
        return self.to_world(np.stack([r*np.cos(a), r*np.sin(a), 0*r], -1)[ok], s.header.frame_id)


def boxes():
    w = os.path.join(get_package_share_directory('th_bringup'), 'worlds', 'depth_obstacles.world')
    out = {}
    for m in ET.parse(w).getroot().iter('model'):
        def p(e):
            return np.array([float(x) for x in (e.findtext('pose') or '0 0 0 0 0 0').split()][:3])
        for ln in m.iter('link'):
            for v in ln.iter('visual'):
                s = v.findtext('geometry/box/size')
                if s:
                    s = np.array([float(x) for x in s.split()])
                    c = p(m) + p(ln) + p(v)
                    out.setdefault(m.get('name'), (c - s/2, c + s/2))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--save')
    a = ap.parse_args()
    c = Check()
    end = time.monotonic() + 30
    need = ('/scan', '/depth_camera/depth', '/depth_camera/camera_info', '/gazebo/model_states')
    while time.monotonic() < end and not all(k in c.last for k in need):
        c.spin(0.2)
    miss = [k for k in need if k not in c.last]
    if miss:
        c.say(False, f'届かない: {miss}')
        return 1
    c.spin(1.0)
    c.t.clear()
    c.spin(6.0)
    m = c.last['/depth_camera/depth']
    n = len(c.t.get('/depth_camera/depth', {}))
    c.say(m.encoding == '16UC1' and (m.width, m.height) == (212, 120) and 12 <= n/6 <= 16,
          f'深度 {m.encoding} {m.width}x{m.height} 毎秒 {n/6:.1f} 枚')
    c.lag('/sim/scan', '/scan', 85)
    c.lag('/sim/depth/image', '/depth_camera/depth', 34)

    # 高さ
    for frame, want in (('laser_link', .32), ('depth_optical_frame', .57)):
        h = c.to_world(np.zeros((1, 3)), frame)[0][2]
        c.say(abs(h - want) < .02, f'{frame} の床からの高さ {h:.3f} m（{want}）')

    # 物の位置。立つ所（x, y, 向き）から見える面で比べる
    bx, save = boxes(), {}
    for name, pose in (('table', (-2.6, -1.5, 0.)), ('overhang', (2.5, -.9, -np.pi/2)),
                            ('low_box', (-3.6, .5, 0.)), ('flat_board', (-3.0, -1.0, np.pi/2)),
                            ('beam', (-3.0, 0., 0.))):
        c.place(*pose)
        P, L, (lo, hi) = c.depth_world(), c.scan_world(), bx[name]
        save[name] = P
        # 近くの点（20 cm 以内）を集め、箱の表面までの距離を見る。床・壁に接する物が
        # あるので、床の点と、部屋の内面（x ±5・y ±4）から 6 cm 以内の点は除く
        room = (P[:, 2] > .03) & (abs(P[:, 0]) < 4.94) & (abs(P[:, 1]) < 3.94)
        q = P[np.all((P > lo - .2) & (P < hi + .2), 1) & room]
        out = np.linalg.norm(np.maximum(np.maximum(lo - q, q - hi), 0), axis=1)
        ins = np.min(np.minimum(q - lo, hi - q), axis=1).clip(0)
        e = np.maximum(out, ins)
        on = e < .05
        s = np.all((L[:, :2] > lo[:2] + .02) & (L[:, :2] < hi[:2] - .02) & (abs(L[:, 1:2]) < 3.94), 1).sum()
        if name == 'beam':           # 梁の真下に机の脚があるので、机の範囲は数えない
            t0, t1 = bx['table']
            under = np.all((L[:, :2] > t0[:2] - .1) & (L[:, :2] < t1[:2] + .1), 1)
            s = (np.all((L[:, :2] > lo[:2] + .02) & (L[:, :2] < hi[:2] - .02), 1)
                 & (abs(L[:, 1]) < 3.94) & ~under).sum()
        table = name == 'table'      # 脚の点は天板の下にあるので、ずれは天板の高さだけで見る
        if table:
            on, e = on[q[:, 2] > .6], e[q[:, 2] > .6]
        c.say(len(e) > 0 and on.sum() >= 25 and on.mean() > .9 and (s > 0) == table,
              f'{name}: 面から 5 cm 以内 {on.sum()}/{len(on)} 点・ずれの中央 {np.median(e)*100 if len(e) else -1:.1f} cm・'
              f'LiDAR {s} 点{"（脚）" if table else ""}')
    if a.save:
        np.savez_compressed(a.save, **save)

    # 床が平らか（中心のずれや傾きがあると、遠いほど浮き沈みする）
    P = save['low_box']
    hs = []
    for r in (2.0, 3.0, 4.0, 5.0):
        m = (abs(P[:, 0] + 3.6 - r) < .25) & (abs(P[:, 2]) < .3)
        hs.append(float(np.median(P[m, 2])) * 100 if m.sum() > 20 else float('nan'))
    c.say(max(abs(h) for h in hs) < 1.5, '2・3・4・5 m 先の床の高さ ' + '・'.join(f'{h:.1f}' for h in hs) + ' cm')

    # 途絶と復帰
    cli = c.n.create_client(__import__('rcl_interfaces.srv', fromlist=['x']).SetParameters,
                            '/sim_link_delay/set_parameters')
    cli.wait_for_service(timeout_sec=5)
    for v in (1.0, 0.0):
        req = cli.srv_type.Request(parameters=[Parameter('depth_drop_rate', value=v).to_parameter_msg()])
        rclpy.spin_until_future_complete(c.n, cli.call_async(req), timeout_sec=5)
        c.spin(.3)
        c.t.clear()
        c.spin(2.0)
        d, s = (len(c.t.get(k, {})) for k in ('/depth_camera/depth', '/scan'))
        c.say((d == 0 if v else d > 20) and s > 15, f'depth_drop_rate {v}: 2 秒で深度 {d}・/scan {s}')
    print('合格' if c.ok else '不合格')
    return 0 if c.ok else 1


if __name__ == '__main__':
    sys.exit(main())
