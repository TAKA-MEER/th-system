#!/usr/bin/env python3
"""機体の高さを変えると、見直さなくても経路計画にすぐ効くことを、動いている sim で確かめる。約 40 秒。

設計: docs/plan/detailed/DetailedDesign-depthcamera.md §10。起動と準備は plan_check.py と同じ。
下端 2.30 m の梁（world の x = -0.5）の下を、2.0 m なら通り、3.0 m なら通らず、2.0 m に戻せばまた通る。
"""
import sys
import time

import numpy as np
import rclpy
from plan_check import BODY, PlanCheck
from rcl_interfaces.msg import Parameter, ParameterType, ParameterValue
from rcl_interfaces.srv import SetParameters

START, GOAL = (-2.6, 1.2), (.9, 1.2)    # world。梁をはさむ（机・低い箱を避けた列）


def main():
    c = PlanCheck()
    c.spin(3.)
    if c.st is None or not c.cp.wait_for_server(timeout_sec=20):
        c.say(False, 'depth_map か planner_server が動いていない')
        return 1
    c.drive(.4, 0., 3.5)
    c.turn(2 * np.pi)
    c.spin(2.)

    def height(h):
        v = ParameterValue(type=ParameterType.PARAMETER_DOUBLE, double_value=h)
        r = c.call(SetParameters, '/depth_map/set_parameters', SetParameters.Request(
            parameters=[Parameter(name='depth_max_height_m', value=v)]))
        return r.results[0]

    def beam():
        """いま使われている、梁の点（world の x・y）。"""
        R, o = c.frames()
        p = c.cloud[c.cloud[:, 2] > 2.2] if len(c.cloud) else np.zeros((0, 3))
        q = (p[:, :2] - o) @ R
        return q[(np.abs(q[:, 0] + .5) < .25) & (np.abs(q[:, 1]) < 3.5)]     # 部屋の壁の高い所を除く

    def gap(B):
        _, P = c.plan(GOAL, START)
        if not len(P):
            return None
        k = np.abs(P[:, 0] + .5).argmin()
        print(f'     経路は {len(P)} 点。梁の所の y = {P[k, 1]:.2f}')
        return float(np.linalg.norm(P[:, None] - B[None], axis=2).min())

    c.say(len(beam()) == 0 and c.st['recorded'] > c.st['points'],
          f'2.0 m: 梁は使わず記録だけ（使う {c.st["points"]}・記録 {c.st["recorded"]}）')
    _, before = c.plan(GOAL, START)
    c.say(height(3.).successful, '3.0 m にする')
    t = time.monotonic()
    while not len(beam()) and time.monotonic() - t < 5:
        c.spin(.05)
    B = beam()
    c.say(len(B) > 10, f'梁が使われるまで {time.monotonic() - t:.1f} 秒（{len(B)} 点・x {B[:, 0].min():.2f}〜{B[:, 0].max():.2f}）'
          if len(B) else '梁が出てこない')
    if not len(B):
        return 1
    g0 = float(np.linalg.norm(before[:, None] - B[None], axis=2).min()) if len(before) else np.nan
    c.say(g0 < .1, f'2.0 m のとき、経路は梁の下を通っていた（梁まで {g0*100:.0f} cm）')
    c.spin(1.5)
    g = gap(B)
    c.say(g is None or g > BODY, '経路が梁の下を通らない（' + ('経路なし' if g is None else f'梁まで {g*100:.0f} cm') + '）')
    c.say(not height(4.5).successful, '4.5 m は受け付けない')
    c.say(height(2.).successful, '2.0 m に戻す')
    c.spin(2.5)
    g = gap(B)
    c.say(g is not None and g < .1, '経路がまた梁の下を通る' + ('' if g is None else f'（梁まで {g*100:.0f} cm）'))
    rclpy.shutdown()
    return 0 if c.ok else 1


if __name__ == '__main__':
    sys.exit(main())
