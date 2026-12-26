#!/usr/bin/env python3
"""3D 地図を経路計画に使えているかを、動いている sim で通しに確かめる。約 60 秒。

設計: docs/plan/detailed/DetailedDesign-depthcamera.md §6.3。
  ros2 launch th_bringup gazebo.launch.py scenario:=depth_obstacles depth_camera:=true depth_planning:=true operator:=true …
先に obstacle_limiter と state_manager を止める（map_check.py と同じ）。低い箱（高さ 0.18 m）は LiDAR に写らない。
  1. 走って 1 周し、箱を 3D 地図に載せる
  2. 箱の向こうへの経路が箱を避ける。「障害物の記録の消去」の後も避ける
  3. Nav2 でその経路を走る → 機体が箱に当たらず着く
  4. 箱をどけて見直す → 経路がまっすぐに戻る
--off: depth_planning:=false で起動したとき用。経路が箱を通り抜けること（＝2 が 3D 地図のおかげであること）だけを見る。
"""
import argparse
import sys
import time

import numpy as np
import rclpy
from gazebo_msgs.srv import SetEntityState
from geometry_msgs.msg import PoseStamped, Twist
from map_check import MapCheck
from nav2_msgs.action import ComputePathToPose, FollowPath
from nav2_msgs.srv import ClearEntireCostmap
from rclpy.action import ActionClient
from sim_check import boxes

BODY = .25                              # sim の機体の半分の幅
START, GOAL = (-2.6, .5), (-.3, .5)     # world。箱（-1.5, 0.5）をはさむ


class PlanCheck(MapCheck):
    def __init__(self):
        super().__init__()
        self.cp = ActionClient(self.n, ComputePathToPose, '/compute_path_to_pose')
        self.fp = ActionClient(self.n, FollowPath, '/follow_path')
        self.relay = False
        self.n.create_subscription(Twist, '/cmd_vel_nav', lambda m: self.relay and self.pv.publish(m), 10)
        lo, hi = boxes()['low_box']
        self.box = np.array([lo[:2], hi[:2]])

    def wait(self, f, sec):
        end = time.monotonic() + sec
        while not f.done() and time.monotonic() < end:
            self.spin(.05)
        return f.result() if f.done() else None

    def frames(self):
        """world → map の向きと平行移動（いまの真の姿勢と TF から）。"""
        t = self.buf.lookup_transform('map', 'base_footprint', rclpy.time.Time()).transform
        r, p = self.base_pose()
        a = 2 * np.arctan2(t.rotation.z, t.rotation.w) - np.arctan2(r[1, 0], r[0, 0])
        R = np.array([[np.cos(a), -np.sin(a)], [np.sin(a), np.cos(a)]])
        return R, np.array([t.translation.x, t.translation.y]) - R @ p[:2]

    def pose(self, xy):
        R, o = self.frames()
        q = R @ np.array(xy) + o
        m = PoseStamped()
        m.header.frame_id = 'map'
        m.pose.position.x, m.pose.position.y, m.pose.orientation.w = float(q[0]), float(q[1]), 1.
        return m

    def plan(self, goal, start=None):
        g = ComputePathToPose.Goal(planner_id='GridBased', goal=self.pose(goal), use_start=start is not None)
        if start is not None:
            g.start = self.pose(start)
        h = self.wait(self.cp.send_goal_async(g), 10)
        r = self.wait(h.get_result_async(), 20) if h and h.accepted else None
        path = r.result.path if r else None
        if not path or not path.poses:
            return None, np.zeros((0, 2))
        R, o = self.frames()
        return path, (np.array([(p.pose.position.x, p.pose.position.y) for p in path.poses]) - o) @ R

    def gap(self, P):
        """箱から線までの最短距離。"""
        if not len(P):
            return np.nan
        return float(np.linalg.norm(np.maximum(np.maximum(self.box[0] - P, P - self.box[1]), 0), axis=1).min())

    def body_gap(self, poses):
        """真の姿勢の機体（正方形）と箱との最短距離。"""
        k = np.linspace(-BODY, BODY, 11)
        e = np.concatenate([np.stack([k, np.full(11, s * BODY)], 1) for s in (-1, 1)]
                           + [np.stack([np.full(11, s * BODY), k], 1) for s in (-1, 1)])
        return min(self.gap(e @ r[:2, :2].T + p[:2]) for _, r, p in poses)

    def follow(self, path, sec):
        self.poses = self.poses[-1:]
        self.relay = True
        h = self.wait(self.fp.send_goal_async(
            FollowPath.Goal(path=path, controller_id='FollowPath', goal_checker_id='general_goal_checker')), 10)
        r = self.wait(h.get_result_async(), sec) if h and h.accepted else None
        self.relay = False
        self.pv.publish(Twist())
        return r is not None and r.status == 4


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--off', action='store_true')
    a = ap.parse_args()
    c = PlanCheck()
    c.spin(3.)
    if c.st is None or not c.cp.wait_for_server(timeout_sec=20):
        c.say(False, 'depth_map か planner_server が動いていない')
        return 1
    c.say(c.st['planning'] is (not a.off), f'/depth_map/status の planning: {c.st["planning"]}')
    c.drive(.4, 0., 3.5)
    c.turn(2 * np.pi)
    c.spin(3.)
    c.look('地図作成', ('table', 'low_box'))
    _, P = c.plan(GOAL, START)
    if a.off:
        c.say(c.gap(P) < .05, f'切: 経路は箱を通り抜ける（箱まで {c.gap(P)*100:.0f} cm・{len(P)} 点）')
    else:
        c.say(c.gap(P) > BODY, f'経路が箱を避ける（箱まで {c.gap(P)*100:.0f} cm・{len(P)} 点）')
        for k in ('global', 'local'):
            c.call(ClearEntireCostmap, f'/{k}_costmap/clear_entirely_{k}_costmap', ClearEntireCostmap.Request())
        c.spin(1.5)
        _, P = c.plan(GOAL, START)
        c.say(c.gap(P) > BODY, f'記録の消去の後も避ける（箱まで {c.gap(P)*100:.0f} cm）')
        for name, goal in (('箱の手前へ', START), ('箱の向こうへ', GOAL)):
            path, _ = c.plan(goal)
            done = path is not None and c.follow(path, 25)
            c.spin(.3)
            p = c.poses[-1][2][:2]
            c.say(done and c.body_gap(c.poses) > .05 and np.linalg.norm(p - goal) < .4,
                  f'{name}走る: 着いた={done}・目標まで {np.linalg.norm(p - goal)*100:.0f} cm・'
                  f'機体と箱の最短 {c.body_gap(c.poses)*100:.0f} cm')
        q = SetEntityState.Request()
        q.state.name = 'low_box'
        q.state.pose.position.x, q.state.pose.position.y, q.state.pose.position.z = 20., 20., .09
        c.set_state.call_async(q)
        c.drive(.4, 0., 2.5)        # 1 m ほどの所の低い物は視野の下で、消えない（近すぎる物は忘れない）
        c.turn(2 * np.pi)
        c.spin(3.)
        _, P = c.plan(GOAL, START)
        c.say(c.gap(P) < .05, f'箱をどけて見直すと、まっすぐに戻る（箱のあった所まで {c.gap(P)*100:.0f} cm）')
    rclpy.shutdown()
    print('合格' if c.ok else '不合格')
    return 0 if c.ok else 1


if __name__ == '__main__':
    sys.exit(main())
