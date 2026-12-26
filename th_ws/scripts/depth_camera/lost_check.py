#!/usr/bin/env python3
"""デプスカメラの途絶（DC-6）を、動いている sim で通しに確かめる。約 90 秒。

設計: docs/plan/detailed/DetailedDesign-depthcamera.md §8。
  ros2 launch th_bringup gazebo.launch.py scenario:=depth_obstacles depth_camera:=true operator:=true …
短い経路を手動で教示して保存し、再生中に sim の無線（sim_link_delay）で深度を全部落とす。
①手動は止まらない ②再生は一時停止 ③途絶えたまま再開して走る ④映像が戻っても走り出さない。
"""
import json
import sys
import time

import numpy as np
import rclpy
from brake_check import BrakeCheck
from rcl_interfaces.msg import Parameter, ParameterType, ParameterValue
from rcl_interfaces.srv import SetParameters
from std_msgs.msg import String
from th_system_msgs.msg import RouteStatus

ROUTE = 'lost_check'


class LostCheck(BrakeCheck):
    def __init__(self):
        super().__init__()
        self.link = None
        self.n.create_subscription(String, '/system/link_status',
                                   lambda m: setattr(self, 'link', json.loads(m.data)), 10)
        self.route = None
        self.n.create_subscription(RouteStatus, '/route/status', lambda m: setattr(self, 'route', m), 10)
        self.setp = self.n.create_client(SetParameters, '/sim_link_delay/set_parameters')

    def camera(self, on):
        self.setp.wait_for_service(timeout_sec=5)
        v = ParameterValue(type=ParameterType.PARAMETER_DOUBLE, double_value=0. if on else 1.)
        f = self.setp.call_async(SetParameters.Request(parameters=[Parameter(name='depth_drop_rate', value=v)]))
        self.wait(f.done, 3)
        return time.monotonic()

    def wait(self, cond, sec):
        end = time.monotonic() + sec
        while time.monotonic() < end:
            if cond():
                return True
            self.spin(.05)
        return False

    def at(self, mode, state):
        return self.sys and (self.sys.mode, self.sys.state) == (mode, state)

    def do(self, name, to_mode, to_state, sec=10, **arg):
        r = self.trigger(name, **arg)
        ok = self.wait(lambda: self.at(to_mode, to_state), sec)
        self.say(ok, f'{name} → {to_mode}/{to_state}' if ok else
                 f'{name}: {r and r.reject_reason_key} いま {self.sys and (self.sys.mode, self.sys.state)}')
        return ok

    def halt(self):
        """止まりきるまで待ち、（秒, 進んだ距離 m, 止まりきったか）を返す。"""
        a, t0 = np.array(self.poses[-1][2][:2]), time.monotonic()
        while time.monotonic() - t0 < 6 and self.moved(.4) > .004:
            pass
        d = float(np.linalg.norm(np.array(self.poses[-1][2][:2]) - a))
        return time.monotonic() - t0 - .4, d, self.moved(1.) < .01

    def end(self):
        rclpy.shutdown()
        print('合格' if self.ok else '不合格')
        return 0 if self.ok else 1

    def cam_is(self, state):
        return lambda: bool(self.link and self.link.get('depth_camera')
                            and self.link['depth_camera']['state'] == state)

    def moved(self, sec):
        a = np.array(self.poses[-1][2][:2])
        self.spin(sec)
        return float(np.linalg.norm(np.array(self.poses[-1][2][:2]) - a))


def main():
    c = LostCheck()
    c.v = None
    c.camera(True)
    c.say(c.wait(c.cam_is('ok'), 10), f"接続の状態に出る: {c.link and c.link.get('depth_camera')}")
    c.place(-3., 2.2, 0.)                 # 右へ 5 m 何も無い線
    c.spin(1.)

    # ① 手動（教示）: 走っている間に途絶えても止まらない
    if not c.do('ui.enter_mode', 'TEACH_MANUAL', 'ROUTE_SEL', mode='TEACH_MANUAL'):
        return c.end()
    c.do('ui.route_select', 'TEACH_MANUAL', 'REC', 15, new=True, id=ROUTE)
    # 地図を作り直してから記録が始まる。待たずに走ると経路が短くなる
    c.say(c.wait(lambda: c.route and c.route.state == 'REC' and c.route.points > 0, 15), '記録が始まる')
    c.v, c.w = .35, 0.
    c.spin(1.5)
    c.camera(False)
    lost = c.wait(c.cam_is('lost'), 6)
    d = c.moved(1.5)
    c.say(lost and d > .15 and c.at('TEACH_MANUAL', 'REC'), f'手動は途絶えても走り続ける: 1.5 秒で {d:.2f} m')
    c.camera(True)
    c.spin(3.)
    c.v = c.w = 0.
    c.say(c.wait(c.cam_is('ok'), 8), '映像が戻ると接続の状態も戻る')
    c.v = None
    c.spin(1.5)
    c.say(c.route.recorded_m > 2., f'記録した長さ {c.route.recorded_m:.1f} m')
    c.do('ui.save', 'TEACH_MANUAL', 'SAVED', 20)
    c.do('ui.finish', 'IDLE', 'NONE')

    # ② 再生（自律）: 一時停止になる
    c.do('ui.enter_mode', 'REPLAY', 'ROUTE_SEL', mode='REPLAY')
    c.do('ui.route_select', 'REPLAY', 'READY', 40, id=ROUTE, reverse=True)
    c.do('ui.run', 'REPLAY', 'RUN')
    c.wait(lambda: c.out and abs(c.out[-1]) > .1, 6)
    t0 = c.camera(False)
    ok = c.wait(lambda: c.at('REPLAY', 'PAUSE'), 6)
    took = time.monotonic() - t0
    sec, run, still = c.halt()
    c.say(ok and c.sys.pause_reason == 'depth_camera_lost' and took < 3. and still,
          f'再生中の途絶で一時停止: {took:.1f} 秒後・理由 {c.sys.pause_reason}・{sec:.1f} 秒 {run*100:.0f} cm で止まりきる')

    # ③ 途絶えたまま、人の操作で続ける
    c.trigger('ui.resume_ack')
    c.do('ui.run', 'REPLAY', 'RUN')
    d = c.moved(4.)
    c.say(c.cam_is('lost')() and d > .2, f'途絶えたまま再開して走る: 4 秒で {d:.2f} m・{c.sys.state}')

    # ④ 止まっている間に映像が戻っても、走り出さない
    if c.at('REPLAY', 'RUN'):
        c.do('ui.stop', 'REPLAY', 'PAUSE')
        s2, r2, still = c.halt()
        c.say(still and run < r2 + .10, f'止まるまでの距離は「停止する」と同じくらい: {s2:.1f} 秒 {r2*100:.0f} cm')
    c.camera(True)
    back = c.wait(c.cam_is('ok'), 8)
    d = c.moved(1.5)
    c.say(back and c.at('REPLAY', 'PAUSE') and d < .02, f'戻っても走り出さない: {d:.3f} m')
    c.trigger('ui.finish')
    return c.end()


if __name__ == '__main__':
    sys.exit(main())
