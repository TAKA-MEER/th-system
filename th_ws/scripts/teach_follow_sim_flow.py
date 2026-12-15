#!/usr/bin/env python3
"""teach_follow_sim_flow.py — Gazebo 上で教示（追従）（TEACH_FOLLOW）を通しで動かす。

人の代役・見失いの作り方は `follow_sim_flow.py` と同じもの（`Flow`）を使う。
本物の state_manager・person_tracker_bridge・follow_runner・route_recorder・
slam_control・slam_toolbox・twist_mux・obstacle_limiter を通す。

使い方は `follow_sim_flow.py` の docstring と同じ。加えて、gazebo.launch.py は
route_recorder を起動しないので自分で起動する（経路は sim 用の置き場へ）:

    ros2 run th_planning route_recorder.py --ros-args -p use_sim_time:=true \
        -p use_map_frame:=true -p map_session_id:=sim \
        --params-file /root/th_data/generated/route_recorder.yaml \
        -p routes_dir:=/tmp/sim_routes                               # 別のシェルで
    python3 /root/th_ws/scripts/teach_follow_sim_flow.py --routes /tmp/sim_routes

全場面が合格なら終了コード 0。
"""
import argparse
import json
import math
import os
import sys
import threading
import time

import rclpy
from rclpy.executors import MultiThreadedExecutor
from th_system_msgs.msg import RouteStatus

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from follow_sim_flow import PERSON, PERSON_SDF, Flow, norm, path_dist  # noqa: E402


class TeachFlow(Flow):
    def __init__(self, latency):
        super().__init__(latency)
        self.points = None
        self.create_subscription(RouteStatus, '/route/status', self._on_route, 10)

    def _on_route(self, m):
        self.points = int(m.points)

    def rejected(self, name, arg=None):
        """拒否されたときの理由。受け付けられたら None。"""
        try:
            self.trigger(name, arg)
        except RuntimeError as e:
            return str(e)
        return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', default='/root/th_data/teach_follow_sim.json')
    ap.add_argument('--routes', default='/tmp/sim_routes')
    ap.add_argument('--latency', type=float, default=0.15, help='検出の遅れ [s]')
    ap.add_argument('--walk', type=float, default=0.5, help='人の歩く速さ [m/s]')
    ns = ap.parse_args()
    rclpy.init()
    n = TeachFlow(ns.latency)
    ex = MultiThreadedExecutor(num_threads=4)
    ex.add_node(n)
    threading.Thread(target=ex.spin, daemon=True).start()
    checks = []
    rid = 'teach_follow_sim'

    def check(name, ok, value=None):
        checks.append({'name': name, 'ok': bool(ok), 'value': value})
        print(('OK  ' if ok else 'NG  ') + name, value, flush=True)

    def wait_ms(state, timeout=10):
        return n.wait(lambda: n.ms() == f'TEACH_FOLLOW/{state}', timeout, state)

    def moved(p):
        return math.hypot(n.robot[0] - p[0], n.robot[1] - p[1])

    try:
        end = time.monotonic() + 180
        while not (n.state and n.state.mode == 'IDLE') or n.robot is None:
            if time.monotonic() > end:
                raise RuntimeError(f'IDLE にならない: {n.ms()}')
            time.sleep(0.2)
        n._place('inspector', 9.0, -7.5, 0.9)
        start = n.robot
        rx, ry, ryaw = start

        # 場面 1: 人がいない間は記録を始められない
        n.visible = False
        n.person = (rx + 1.5 * math.cos(ryaw + 2.0), ry + 1.5 * math.sin(ryaw + 2.0))
        n.spawn(PERSON, PERSON_SDF, *n.person)
        n.sleep(2.0)     # 止めた gazebo_person_relay の最後の「選択中」を bridge が消すまで待つ
        n.trigger('ui.enter_mode', {'mode': 'TEACH_FOLLOW'})
        wait_ms('ROUTE_SEL')
        why = n.rejected('ui.route_select', {'new': True, 'id': rid})
        check('1 対象なし: 記録を始められない', why and 'no_target_selected' in why, why)

        # 場面 2: 記録の前の「向く」
        n.visible = True
        n.sleep(1.0)
        n.trigger('ui.select_target', {'index': 0})
        n.sleep(0.5)
        n.trigger('ui.confirm')
        wait_ms('CONFIRM')
        n.sleep(8.0)
        x, y, yaw = n.robot
        err = norm(math.atan2(n.person[1] - y, n.person[0] - x) - yaw)
        check('2 向く: 移動しない [m]', moved(start) < 0.05, round(moved(start), 3))
        check('2 向く: 残りの角度 [deg]', abs(err) < math.radians(8), round(math.degrees(err), 1))
        check('2 向く: 記録していない', not n.points, n.points)
        n.put_person(rx + 1.5, ry)
        n.sleep(8.0)

        # 場面 3: 記録が始まるまで動かず、始まったら L 字について行く
        rec0 = n.robot
        n.trigger('ui.route_select', {'new': True, 'id': rid})
        t0 = n.now()
        dt = n.wait(lambda: n.points and n.points >= 1, 120, '記録の開始')
        check('3 記録が始まるまで動かない', all(
            r[4] == 0.0 for r in n.since(t0) if r[0] < t0 + dt - 0.3), round(dt, 1))
        corner, goal = (rx + 6.0, ry), (rx + 6.0, ry + 5.0)
        n.start_walk([corner, goal], ns.walk)
        n.wait(lambda: n.person[1] > ry + 2.5, 60, '角を曲がって歩く')

        # 場面 4: 記録中に見失う
        n.walk = None
        lost = n.robot
        t0 = n.now()
        n.visible = False
        dt = wait_ms('PAUSE', 5)
        n.wait(n.still, 8, '見失ったあとの停止')
        check('4 見失い: 一時停止まで [s]', dt < 2.5, round(dt, 2))
        check('4 見失い: 止まるまでに進んだ距離 [m]', moved(lost) < 1.2, round(moved(lost), 3))
        kept = n.points
        check('4 見失い: 記録が残っている', kept and kept > 10, kept)
        why = n.rejected('ui.run')
        check('4 見失い: 選び直すまで再開できない', why and 'no_target_selected' in why, why)

        # 場面 5: 選び直し → 一時停止中の「向く」→ 停止。旋回は記録に残らない
        here = n.robot
        n.put_person(here[0] - 1.5, here[1])
        n.visible = True
        n.sleep(1.0)
        n.trigger('ui.select_target', {'index': 0})
        n.sleep(1.0)
        check('5 選び直し: 押すまで動かない [m]', moved(here) < 0.02 and n.ms().endswith('/PAUSE'),
              round(moved(here), 3))
        n.trigger('ui.confirm')
        wait_ms('CONFIRM_PAUSE')
        n.sleep(6.0)
        turn = abs(norm(n.robot[2] - here[2]))
        check('5 向く: 旋回だけ [rad, m]', turn > 0.5 and moved(here) < 0.05,
              [round(turn, 2), round(moved(here), 3)])
        check('5 向く: 記録点が増えない', n.points == kept, [kept, n.points])
        n.trigger('ui.stop')
        wait_ms('PAUSE')

        # 場面 6: 再開 → 続きを記録 → 保存
        n.trigger('ui.run')
        wait_ms('REC')
        n.start_walk([(here[0] - 4.0, here[1])], ns.walk)
        n.sleep(1.0)
        n.wait(lambda: n.walk is None and n.still(), 40, '追いついて停止')
        check('6 再開: 続きを記録した', n.points > kept + 5, [kept, n.points])
        check('6 再開: 記録中のまま', n.ms() == 'TEACH_FOLLOW/REC', n.ms())
        n.trigger('ui.save')
        wait_ms('SAVED', 60)
        with open(os.path.join(ns.routes, rid + '.json'), encoding='utf-8') as f:
            route = json.load(f)
        pts = [tuple(p[:3]) if isinstance(p, list) else (p['x'], p['y'], p['yaw'])
               for p in route['points']]
        # 記録は map 座標。最初の点（姿勢）を重ねて、実際に通った跡と比べる。
        truth = [(r[1], r[2]) for r in n.log if r[8] == 'TEACH_FOLLOW/REC'][::5]
        dyaw = norm(rec0[2] - pts[0][2])
        c, s = math.cos(dyaw), math.sin(dyaw)
        world = [(rec0[0] + c * (p[0] - pts[0][0]) - s * (p[1] - pts[0][1]),
                  rec0[1] + s * (p[0] - pts[0][0]) + c * (p[1] - pts[0][1])) for p in pts]
        dev = max(path_dist(p, truth) for p in world)
        check('6 保存: 記録と実際の跡の最大のずれ [m]', dev < 0.4, round(dev, 3))
        length = sum(math.dist(a, b) for a, b in zip(world, world[1:]))
        real = sum(math.dist(a, b) for a, b in zip(truth, truth[1:]))
        check('6 保存: 長さ [m]（記録, 実際）', abs(length - real) < 0.1 * real,
              [round(length, 2), round(real, 2)])
        n.trigger('ui.finish')
        n.wait(lambda: n.state.mode == 'IDLE', 10, '終了して IDLE')
        check('7 終了できる', True)
    except Exception as e:   # noqa: BLE001  途中で止まっても測定値を残す
        check(f'中断: {e}', False)
    with open(ns.out, 'w', encoding='utf-8') as f:
        json.dump({'checks': checks}, f, ensure_ascii=False, indent=1)
    ok = all(c['ok'] for c in checks)
    print('結果:', '合格' if ok else '不合格', flush=True)
    os._exit(0 if ok else 1)


if __name__ == '__main__':
    main()
