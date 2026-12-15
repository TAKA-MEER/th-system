#!/usr/bin/env python3
"""follow_sim_flow.py — Gazebo 上で追従走行（FOLLOW）を通しで動かし、動きを測る。

本物の state_manager・person_tracker_bridge・follow_runner・twist_mux・
obstacle_limiter を通す。このスクリプトが代わるのは次の 2 つだけ:

  - WebUI（`/system/trigger` と、在席の `/ui/active_screen`）
  - 人物トラッカー（Gazebo の真の位置から following_position・person_candidates を
    作る。遅れ `--latency` つきで、stamp は見た時刻のまま）

人は細い脚 2 本のモデル（`follow_tester`）を自分で置いて歩かせる。launch の
`gazebo_person_relay` と `person_mover` は止めてから使う（/person/targets が二重に
なる）。見失いの猶予を確かめるため、中継ではなく本物の bridge を使う。

使い方（Docker コンテナ内。FOLLOW は stage に依らず sim で起動する）:

    ros2 launch th_bringup gazebo.launch.py scenario:=wide_area slam:=true \
        gui:=false rviz:=false obstacle:=false                    # 別のシェルで
    # gazebo_person_relay.py と person_mover.py を PID 指定で TERM する
    ros2 run th_perception person_tracker_bridge.py --ros-args \
        -p use_sim_time:=true \
        --params-file /root/th_data/generated/person_tracker_bridge.yaml   # 別のシェルで
    python3 /root/th_ws/scripts/follow_sim_flow.py --out /root/th_data/follow_sim.json

場面ごとの測定値を JSON で出す。全場面が合格なら終了コード 0。
"""
import argparse
import json
import math
import os
import sys
import threading
import time

import rclpy
from gazebo_msgs.msg import EntityState, ModelStates
from gazebo_msgs.srv import DeleteEntity, SetEntityState, SpawnEntity
from geometry_msgs.msg import Point, Pose, Twist
from multiple_sensor_person_tracking.msg import FollowingPosition, PersonCandidates
from rclpy.executors import MultiThreadedExecutor
from rclpy.node import Node
from rclpy.parameter import Parameter
from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
                       QoSReliabilityPolicy)
from th_system_msgs.msg import ActiveScreen, StateEvent, SystemState
from th_system_msgs.srv import UiTrigger

ROBOT = 'th_robot'
PERSON = 'follow_tester'
BOX = 'follow_box'
TOPIC = 'sobits_follower/multiple_sensor_person_tracking/'

# 脚 2 本（半径 0.06 m・左右 0.2 m）。static でも set_entity_state で動かせる。
PERSON_SDF = """<sdf version='1.6'><model name='follow_tester'><static>true</static><link name='l'>
{legs}</link></model></sdf>""".format(legs=''.join(
    f"<{k} name='{k[0]}{i}'><pose>0 {y} 0.5 0 0 0</pose><geometry><cylinder>"
    f"<radius>0.06</radius><length>1.0</length></cylinder></geometry></{k}>"
    for i, y in enumerate((0.1, -0.1)) for k in ('collision', 'visual')))
BOX_SDF = """<sdf version='1.6'><model name='follow_box'><static>true</static><link name='l'>
<collision name='c'><geometry><box><size>0.3 0.3 1.0</size></box></geometry></collision>
<visual name='v'><geometry><box><size>0.3 0.3 1.0</size></box></geometry></visual>
</link></model></sdf>"""


def norm(a):
    return math.atan2(math.sin(a), math.cos(a))


def seg_dist(p, a, b):
    dx, dy = b[0] - a[0], b[1] - a[1]
    l2 = dx * dx + dy * dy
    t = 0.0 if l2 < 1e-12 else max(0.0, min(1.0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2))
    return math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy)


def path_dist(p, path):
    return min(seg_dist(p, a, b) for a, b in zip(path, path[1:]))


class Flow(Node):
    def __init__(self, latency):
        super().__init__('follow_sim_flow', parameter_overrides=[
            Parameter('use_sim_time', value=True)])
        self.latency = latency
        self.robot = None             # (x, y, yaw) 真値
        self.person = None            # (x, y) 置いた位置
        self.walk = None              # (開始時刻, 経路, 速さ)
        self.visible = True
        self.others = []              # 追跡していない別の人（world 座標）
        self.state = None
        self.cmd = (0.0, 0.0)
        self.log = []                 # (t, x, y, yaw, v, w, px, py, 状態)
        self.events = []
        self.queue = []
        latched = QoSProfile(depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
                             durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
                             history=QoSHistoryPolicy.KEEP_LAST)
        self.create_subscription(SystemState, '/system/state', self._on_state, latched)
        self.create_subscription(StateEvent, '/system/event', self._on_event, 10)
        self.create_subscription(Twist, '/cmd_vel', self._on_cmd, 10)
        self.create_subscription(ModelStates, '/gazebo/model_states', self._on_models, 10)
        self.pub_screen = self.create_publisher(ActiveScreen, '/ui/active_screen', 10)
        self.pub_fol = self.create_publisher(FollowingPosition, TOPIC + 'following_position', 10)
        self.pub_cand = self.create_publisher(PersonCandidates, TOPIC + 'person_candidates', 10)
        self.cli_trigger = self.create_client(UiTrigger, '/system/trigger')
        self.cli_set = self.create_client(SetEntityState, '/gazebo/set_entity_state')
        self.cli_spawn = self.create_client(SpawnEntity, '/spawn_entity')
        self.cli_delete = self.create_client(DeleteEntity, '/delete_entity')
        self.create_timer(0.5, self._screen)
        self.create_timer(0.05, self._move)
        self.create_timer(0.1, self._track)
        self.create_timer(0.02, self._flush)

    def now(self):
        return self.get_clock().now().nanoseconds * 1e-9

    def _on_state(self, m):
        self.state = m

    def _on_event(self, m):
        self.events.append((self.now(), m.event, m.source_node))

    def _on_cmd(self, m):
        self.cmd = (m.linear.x, m.angular.z)

    def _on_models(self, m):
        if ROBOT not in m.name:
            return
        p = m.pose[m.name.index(ROBOT)]
        q = p.orientation
        yaw = math.atan2(2 * (q.w * q.z + q.x * q.y), 1 - 2 * (q.y * q.y + q.z * q.z))
        self.robot = (p.position.x, p.position.y, yaw)
        per = self.person or (math.nan, math.nan)
        st = f'{self.state.mode}/{self.state.state}' if self.state else ''
        self.log.append((self.now(), *self.robot, *self.cmd, *per, st))

    def _screen(self):
        m = ActiveScreen(screen_id='S-10', client_id='follow-sim-flow', interacting=True)
        m.last_input = self.get_clock().now().to_msg()
        self.pub_screen.publish(m)

    def _place(self, name, x, y, z=0.0):
        s = EntityState(name=name, reference_frame='world')
        s.pose.position.x, s.pose.position.y, s.pose.position.z = float(x), float(y), float(z)
        s.pose.orientation.w = 1.0
        self.cli_set.call_async(SetEntityState.Request(state=s))

    def _move(self):
        if self.walk is None:
            return
        t0, path, speed = self.walk
        rest = (self.now() - t0) * speed
        for a, b in zip(path, path[1:]):
            seg = math.hypot(b[0] - a[0], b[1] - a[1])
            if rest < seg:
                self.person = (a[0] + (b[0] - a[0]) * rest / seg, a[1] + (b[1] - a[1]) * rest / seg)
                break
            rest -= seg
        else:
            self.person = path[-1]
            self.walk = None
        self._place(PERSON, *self.person)

    def _rel(self, p):
        x, y, yaw = self.robot
        dx, dy = p[0] - x, p[1] - y
        return Point(x=dx * math.cos(yaw) + dy * math.sin(yaw),
                     y=-dx * math.sin(yaw) + dy * math.cos(yaw))

    def _track(self):
        """トラッカーの代役。見失い中は status=0 を出し続ける（本物と同じ）。"""
        if self.robot is None or self.person is None:
            return
        f = FollowingPosition()
        f.header.stamp = self.get_clock().now().to_msg()
        f.header.frame_id = 'base_link'
        c = PersonCandidates(header=f.header)
        c.positions = [self._rel(o) for o in self.others]
        if self.visible:
            f.pose.position = self._rel(self.person)
            f.status = 1
            c.positions.insert(0, self._rel(self.person))
        self.queue.append((self.now() + self.latency, f, c))

    def _flush(self):
        while self.queue and self.queue[0][0] <= self.now():
            _, f, c = self.queue.pop(0)
            self.pub_cand.publish(c)
            self.pub_fol.publish(f)

    # ── 呼び出し側（executor は裏で回っている） ─────────────
    def call(self, cli, req, timeout=20.0):
        if not cli.wait_for_service(timeout_sec=60.0):
            raise RuntimeError(f'{cli.srv_name} が無い')
        fut = cli.call_async(req)
        end = time.monotonic() + timeout
        while not fut.done() and time.monotonic() < end:
            time.sleep(0.02)
        if not fut.done():
            raise RuntimeError(f'{cli.srv_name} の応答が無い')
        return fut.result()

    def trigger(self, name, arg=None):
        r = self.call(self.cli_trigger, UiTrigger.Request(
            trigger=name, arg_json=json.dumps(arg or {}), requester='follow_sim_flow'))
        if not r.accepted:
            raise RuntimeError(f'{name} が拒否された: {r.reject_reason_key}')

    def spawn(self, name, sdf, x, y, z=0.0):
        pose = Pose()
        pose.position.x, pose.position.y, pose.position.z = float(x), float(y), float(z)
        r = self.call(self.cli_spawn, SpawnEntity.Request(name=name, xml=sdf, initial_pose=pose))
        if not r.success:
            raise RuntimeError(f'spawn {name}: {r.status_message}')

    def put_person(self, x, y):
        self.walk = None
        self.person = (x, y)
        self._place(PERSON, x, y)

    def start_walk(self, pts, speed):
        self.walk = (self.now(), [self.person] + pts, speed)

    def ms(self):
        return f'{self.state.mode}/{self.state.state}' if self.state else None

    def dist(self):
        return math.hypot(self.person[0] - self.robot[0], self.person[1] - self.robot[1])

    def wait(self, pred, timeout, what):
        """sim 時刻で待つ。過ぎたら例外。"""
        t0, wall = self.now(), time.monotonic()
        while self.now() - t0 < timeout and time.monotonic() - wall < timeout * 5 + 30:
            if pred():
                return self.now() - t0
            time.sleep(0.02)
        raise RuntimeError(f'{what} が {timeout}s 以内に起きない（{self.ms()}, 指令 {self.cmd}, 距離 '
                           f'{self.dist():.2f}）')

    def sleep(self, sec):
        t0 = self.now()
        while self.now() - t0 < sec:
            time.sleep(0.02)

    def still(self, sec=0.6):
        """sec の間ずっと、機体が止まっている。"""
        t = self.now()
        w = [r for r in self.log if r[0] >= t - sec]
        return len(w) > 3 and math.hypot(w[-1][1] - w[0][1], w[-1][2] - w[0][2]) < 0.005 \
            and all(abs(r[4]) < 1e-3 for r in w)

    def since(self, t0):
        return [r for r in self.log if r[0] >= t0]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', default='/root/th_data/follow_sim.json')
    ap.add_argument('--latency', type=float, default=0.15, help='検出の遅れ [s]')
    ap.add_argument('--walk', type=float, default=0.5, help='人の歩く速さ [m/s]')
    ns = ap.parse_args()
    rclpy.init()
    n = Flow(ns.latency)
    ex = MultiThreadedExecutor(num_threads=4)
    ex.add_node(n)
    threading.Thread(target=ex.spin, daemon=True).start()
    res = {}
    checks = []

    def check(name, ok, value):
        checks.append({'name': name, 'ok': bool(ok), 'value': value})
        print(('OK  ' if ok else 'NG  ') + name, value, flush=True)

    def start_run():
        """SELECT → 選択 → 向く → 走行する。"""
        n.wait(lambda: n.ms() == 'FOLLOW/SELECT', 10, 'SELECT')
        n.sleep(1.0)
        n.trigger('ui.select_target', {'index': 0})
        n.sleep(0.5)
        n.trigger('ui.confirm')

    try:
        end = time.monotonic() + 180
        while (n.ms() != 'IDLE/NONE' and not (n.state and n.state.mode == 'IDLE')) or n.robot is None:
            if time.monotonic() > end:
                raise RuntimeError(f'IDLE にならない: {n.ms()}')
            time.sleep(0.2)
        n._place('inspector', 9.0, -7.5, 0.9)
        rx, ry, ryaw = n.robot
        # 場面 1: 左後ろ 120° の人の方を向く
        a = ryaw + math.radians(120)
        n.person = (rx + 1.5 * math.cos(a), ry + 1.5 * math.sin(a))
        n.spawn(PERSON, PERSON_SDF, *n.person)
        n.trigger('ui.enter_mode', {'mode': 'FOLLOW'})
        t0 = n.now()
        start_run()
        n.sleep(8.0)
        x, y, yaw = n.robot
        err = norm(math.atan2(n.person[1] - y, n.person[0] - x) - yaw)
        check('1 向く: 移動しない [m]', math.hypot(x - rx, y - ry) < 0.05,
              round(math.hypot(x - rx, y - ry), 3))
        check('1 向く: 残りの角度 [deg]', abs(err) < math.radians(8), round(math.degrees(err), 1))
        check('1 向く: 並進の指令が無い', all(r[4] == 0.0 for r in n.since(t0)), None)

        # 場面 2: L 字に歩く人を追う（正面へ戻してから）
        n.put_person(rx + 1.5, ry)
        n.sleep(8.0)
        corner, goal = (rx + 6.0, ry), (rx + 6.0, ry + 6.0)
        n.trigger('ui.run')
        n.start_walk([corner, goal], ns.walk)
        t0 = n.now()
        maxd = 0.0
        while n.walk is not None:
            maxd = max(maxd, n.dist())
            time.sleep(0.05)
        n.wait(n.still, 40, '人に追いついて停止')
        rows = n.since(t0)
        path = [(rx, ry), corner, goal]
        dev = max(path_dist((r[1], r[2]), path) for r in rows)
        cdist = min(math.hypot(r[1] - corner[0], r[2] - corner[1]) for r in rows)
        stop_d = n.dist()
        check('2 L 字: 通った跡からの最大のずれ [m]', dev < 0.4, round(dev, 3))
        check('2 L 字: 角にいちばん近づいた距離 [m]', cdist < 0.4, round(cdist, 3))
        check('2 L 字: 止まった距離 [m]（設定 0.675）', 0.60 < stop_d < 0.85, round(stop_d, 3))
        res['max_gap_m'] = round(maxd, 2)
        res['max_v_mps'] = round(max(r[4] for r in rows), 3)

        # 場面 3: 少し離れても動かず、帯を越えると再開する
        n.sleep(1.5)
        t0 = n.now()
        n.sleep(2.0)
        check('3 停止中: 指令が 0 のまま', all(
            r[4] == 0.0 and abs(r[5]) < 1e-6 for r in n.since(t0)), None)
        x0, y0, _ = n.robot
        ux, uy = (n.person[0] - x0) / stop_d, (n.person[1] - y0) / stop_d
        n.put_person(x0 + ux * 0.90, y0 + uy * 0.90)
        n.sleep(3.0)
        mv = math.hypot(n.robot[0] - x0, n.robot[1] - y0)
        check('3 再開: 0.90 m では動かない [m]', mv < 0.03, round(mv, 3))
        n.start_walk([(x0 + ux * 1.6, y0 + uy * 1.6)], ns.walk)
        n.wait(lambda: math.hypot(n.robot[0] - x0, n.robot[1] - y0) > 0.2, 10, '離れたあとの再開')
        n.wait(n.still, 20, '再停止')
        check('3 再開: 1.6 m で再開し、また止まる [m]', 0.60 < n.dist() < 0.85, round(n.dist(), 3))

        # 場面 4: 間に箱。3.5 m 先の人へ向かう途中に置く
        x0, y0, _ = n.robot
        ux, uy = -1.0, 0.0          # 広い西側へ折り返す
        n.put_person(x0 + ux * 1.6, y0)
        n.wait(lambda: abs(norm(math.pi - n.robot[2])) < 0.3, 15, '折り返しの旋回')
        n.start_walk([(x0 - 4.5, y0)], 1.0)
        n.spawn(BOX, BOX_SDF, x0 - 2.5, y0, 0.5)
        n.sleep(2.0)
        n.wait(n.still, 20, '箱の手前で停止')
        gap = (n.robot[0] - (x0 - 2.5)) - 0.15
        check('4 障害物: 手前で止まる（中心から面まで）[m]', 0.40 < gap < 1.0, round(gap, 3))
        check('4 障害物: 走行中のまま待つ', n.ms() == 'FOLLOW/RUN', n.ms())
        n.call(n.cli_delete, DeleteEntity.Request(name=BOX))
        bx = n.robot[0]
        dt = n.wait(lambda: bx - n.robot[0] > 0.1, 10, '箱をどけたあとの再開')
        check('4 障害物: どけると再開 [s]', True, round(dt, 2))

        # 場面 5: 巡航中に見失う。別の人が 1 人だけ見えていても追わない
        n.wait(lambda: n.cmd[0] > 0.35, 10, '巡航')
        n.walk = None
        px, py = n.robot[0] - 3.5, n.robot[1]
        n.put_person(px, py)
        n.sleep(0.6)
        xl, yl, _ = n.robot
        t0 = n.now()
        n.visible = False
        n.others = [(n.robot[0], n.robot[1] + 2.0)]
        dt = n.wait(lambda: n.ms() == 'FOLLOW/SELECT', 5, '見失って対象選択へ')
        n.wait(n.still, 8, '見失ったあとの停止')
        run_on = math.hypot(n.robot[0] - xl, n.robot[1] - yl)
        check('5 見失い: 対象選択に戻るまで [s]', dt < 2.5, round(dt, 2))
        res['lost_run_on_m'] = round(run_on, 3)
        check('5 見失い: 止まるまでに進んだ距離 [m]', run_on < 1.2, round(run_on, 3))
        xs, ys, yaws = n.robot
        n.sleep(6.0)
        mv = math.hypot(n.robot[0] - xs, n.robot[1] - ys)
        turn = abs(norm(n.robot[2] - yaws))
        check('5 見失い: 別の人へ動き出さない [m, rad]', mv < 0.02 and turn < 0.02,
              [round(mv, 3), round(turn, 3)])
        check('5 見失い: 対象選択のまま', n.ms() == 'FOLLOW/SELECT', n.ms())

        # 場面 6: 一時停止中に見失う
        n.others = []
        n.put_person(n.robot[0] - 2.0, n.robot[1])
        n.visible = True
        start_run()
        n.sleep(3.0)
        n.trigger('ui.run')
        n.wait(lambda: n.cmd[0] > 0.1, 10, '選び直して走行')
        check('6 選び直して再び走れる', True, None)
        n.trigger('ui.stop')
        n.wait(n.still, 6, '一時停止')
        x0, y0, _ = n.robot
        n.visible = False
        dt = n.wait(lambda: n.ms() == 'FOLLOW/SELECT', 5, '一時停止中に見失って対象選択へ')
        n.sleep(1.0)
        check('6 一時停止中の見失い: 対象選択に戻る [s]', math.hypot(
            n.robot[0] - x0, n.robot[1] - y0) < 0.02, round(dt, 2))
        n.trigger('ui.finish')
        n.wait(lambda: n.state.mode == 'IDLE', 5, '終了')
        check('終了で IDLE に戻る', True, None)
    except Exception as e:                                    # noqa: BLE001
        check('途中で止まった', False, str(e))
    res['checks'] = checks
    res['ok'] = all(c['ok'] for c in checks)
    res['lost_events'] = [(round(t, 2), s) for t, e, s in n.events if e == 'evt.target_lost']
    with open(ns.out, 'w', encoding='utf-8') as f:
        json.dump(dict(res, log=[[round(v, 3) if isinstance(v, float) else v for v in r]
                                 for r in n.log[::5]]), f, ensure_ascii=False)
    print(json.dumps({k: v for k, v in res.items() if k != 'checks'}, ensure_ascii=False))
    # spin 中のスレッドを残したまま普通に終わると rclpy が abort し、終了コードが化ける
    sys.stdout.flush()
    os._exit(0 if res['ok'] else 1)


if __name__ == '__main__':
    main()
