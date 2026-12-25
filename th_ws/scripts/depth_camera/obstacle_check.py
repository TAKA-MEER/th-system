#!/usr/bin/env python3
"""depth_obstacles の結果を、動いている sim（scenario:=depth_obstacles）の本当の形と比べる。

設計: docs/plan/detailed/DetailedDesign-depthcamera.md §4.3。起動の仕方は sim_check.py と同じ。
  python3 obstacle_check.py          # 止まって 5 か所＋その場の処理時間（約 25 秒）
  python3 obstacle_check.py --drive  # 走りながら（約 40 秒）。/cmd_vel に出すので、先に obstacle_limiter を止める
「偽の点」は、置いてある物のどの表面からも 8 cm より離れた点。
"""
import argparse
import json
import os
import sys
import xml.etree.ElementTree as ET

import numpy as np
from ament_index_python.packages import get_package_share_directory
from gazebo_msgs.msg import ModelStates
from geometry_msgs.msg import Twist
from rclpy.qos import qos_profile_sensor_data as Q
from rosgraph_msgs.msg import Clock
from sensor_msgs.msg import PointCloud2
from sim_check import Check, boxes
from std_msgs.msg import String


def solids():
    """world の全部の collision を（中心・半分の寸法）で。円柱は外接する箱にする（半径は小さい）。"""
    w = os.path.join(get_package_share_directory('th_bringup'), 'worlds', 'depth_obstacles.world')
    out = []
    for m in ET.parse(w).getroot().iter('model'):
        def p(e):
            return np.array([float(x) for x in (e.findtext('pose') or '0 0 0 0 0 0').split()][:3])
        for ln in m.iter('link'):
            for c in ln.iter('collision'):
                b, r = c.findtext('geometry/box/size'), c.findtext('geometry/cylinder/radius')
                if b:
                    s = np.array([float(x) for x in b.split()])
                elif r:
                    s = np.array([2*float(r), 2*float(r), float(c.findtext('geometry/cylinder/length'))])
                else:
                    continue
                o = p(m) + p(ln) + p(c)
                out.append((o - s/2, o + s/2))
    return out


def off(P, sol):
    d = np.full(len(P), np.inf)
    for lo, hi in sol:
        d = np.minimum(d, np.linalg.norm(np.maximum(np.maximum(lo - P, P - hi), 0), axis=1))
    return d


class Obst(Check):
    def __init__(self):
        super().__init__()
        self.clock, self.poses, self.clouds, self.status = 0., [], [], []
        self.n.create_subscription(Clock, '/clock', self._clk, Q)
        self.n.create_subscription(ModelStates, '/gazebo/model_states', self._ms, 10)
        self.n.create_subscription(PointCloud2, '/depth_camera/obstacles', self._pc, Q)
        self.n.create_subscription(
            String, '/depth_camera/status', lambda m: self.status.append(json.loads(m.data)), 10)

    def _clk(self, m):
        self.clock = m.clock.sec + m.clock.nanosec * 1e-9

    def _ms(self, m):
        # 毎秒 10 回しか来ない。間は補う（pose_at）。そのまま使うと旋回中に 10 cm ずれて見える
        self.last['/gazebo/model_states'] = m
        self.poses.append((self.clock,) + self.base_pose())

    def pose_at(self, s):
        """時刻 s の真の姿勢。前後の記録が無ければ None。"""
        t = np.array([p[0] for p in self.poses])
        i = int(np.searchsorted(t, s))
        if i == 0 or i == len(t) or t[i] - t[i-1] > .3:
            return None
        k = (s - t[i-1]) / max(t[i] - t[i-1], 1e-9)
        (_, a, p), (_, b, q) = self.poses[i-1], self.poses[i]
        u, _, v = np.linalg.svd(a * (1-k) + b * k)       # 間の姿勢（変化は小さい）
        return u @ v, p * (1-k) + q * k

    def _pc(self, m):
        p = np.frombuffer(bytes(m.data), np.float32).reshape(-1, 3) if m.data else np.zeros((0, 3))
        self.clouds.append((m.header.stamp.sec + m.header.stamp.nanosec * 1e-9, p))

    def world(self):
        """点群ごとに、撮った時刻の真の姿勢で世界の座標へ。"""
        for s, p in self.clouds:
            w = self.pose_at(s)
            if w:
                yield p, p @ w[0].T + w[1]

    def tilt_err(self, cam):
        """推定した傾きと真の傾き（＋わざと入れたカメラの誤差）との差 [度]。"""
        out = []
        for (s, _), st in zip(self.clouds, self.status):
            w = self.pose_at(s)
            if w and st['floor_ok']:
                r = w[0]
                out.append(max(abs(st['pitch_deg'] - np.degrees(np.arcsin(-r[2, 0])) - cam),
                               abs(st['roll_deg'] - np.degrees(np.arctan2(r[2, 1], r[2, 2])))))
        return np.array(out or [np.nan])

    def clear(self):
        self.poses, self.clouds, self.status = self.poses[-3:], [], []


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--drive', action='store_true')
    ap.add_argument('--cam-pitch', type=float, default=0.,
                    help='カメラの傾きの誤差（下向きが正）。depth_tilt_err_deg の符号を逆にした値')
    a = ap.parse_args()
    c, bx, sol = Obst(), boxes(), solids()
    c.spin(4.0)
    if not c.clouds:
        c.say(False, '/depth_camera/obstacles が届かない')
        return 1

    def report(name, near=None, limit=.0):
        c.spin(.3)               # 最後の枚の後の姿勢を待つ
        W = list(c.world())
        P = np.concatenate([w for _, w in W])
        d = off(P, sol)
        worst = max((off(w, sol) > .08).mean() if len(w) else 0. for _, w in W)
        bad = (d > .08).mean() if len(P) else 0.
        st = c.status
        ok = bad <= limit
        te = c.tilt_err(a.cam_pitch)
        ok &= bool(np.median(te) < .5)
        txt = (f'{name}: {len(W)} 枚・1 枚 {len(P)/max(1, len(W)):.0f} 点・偽の点 {bad*100:.2f}%（最も多い枚 {worst*100:.0f}%）・'
               f'床が見えた {np.mean([s["floor_ok"] for s in st])*100:.0f}%・'
               f'傾き {np.median([s["pitch_deg"] for s in st]):+.2f}°（真との差 中央 {np.median(te):.2f}・最大 {te.max():.2f}）・'
               f'処理 中央 {np.median([s["process_ms"] for s in st]):.1f}／最大 {max(s["process_ms"] for s in st):.0f} ms')
        if near:
            lo, hi = bx[near]
            hit = [int((off(w, [(lo, hi)]) < .08).sum()) for _, w in W]
            want = near in ('table', 'overhang', 'low_box')
            ok &= (min(hit) >= 5) if want else True
            txt += f'・{near} の点 {min(hit)}〜{max(hit)}'
            if not want:         # 低い板と高い梁は、出ないのが正しい
                q = np.concatenate([w for _, w in W])
                n = int((off(q, [(lo + .0, hi)]) < .04).sum())
                ok &= n == 0
                txt += f'（出た {n}）'
        if bad:
            txt += f'\n      偽の点の例 {np.round(P[d > .08][:3], 2).tolist()}'
        c.say(ok, txt)

    if not a.drive:
        for name, pose in (('table', (-2.6, -1.5, 0.)), ('overhang', (2.5, -1.5, -np.pi/2)),
                           ('low_box', (-3.6, .5, 0.)), ('flat_board', (-3.0, -1.0, np.pi/2)),
                           ('beam', (-2.6, 0.0, 0.))):
            c.place(*pose)
            c.clear()
            c.spin(2.5)
            report(name, name)
    else:
        pub = c.n.create_publisher(Twist, '/cmd_vel', 10)
        c.place(-4.0, -1.5, 0.)
        for name, v, w, sec in (('前進 0.5 m/s', .5, 0., 4.), ('急停止', 0., 0., 1.5),
                                ('その場旋回 0.6 rad/s', 0., .6, 10.), ('後退 0.4 m/s', -.4, 0., 2.),
                                ('曲がりながら前進', .4, .4, 5.)):
            c.clear()
            m = Twist()
            m.linear.x, m.angular.z = v, w
            for _ in range(int(sec / .05)):
                pub.publish(m)
                c.spin(.05)
            report(name, limit=.001)
        pub.publish(Twist())
        c.spin(.3)
    print('合格' if c.ok else '不合格')
    return 0 if c.ok else 1


if __name__ == '__main__':
    sys.exit(main())
