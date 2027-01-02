#!/usr/bin/env python3
"""nav2_startup_guard.py — Nav2 の起動が途中で止まったら、残りを有効にする（#95）

判断は th_state/nav2_startup_core.py。全部有効になったら終了する（そのあと Nav2 が
異常で止められたときに、勝手に起こし直さないため）。
"""
import sys
import time

import rclpy
from lifecycle_msgs.srv import ChangeState, GetState
from rclpy.node import Node

from th_state.nav2_startup_core import (
    ACTIVATE, DONE, GIVE_UP, WAIT, StartupWatch)

GET_TIMEOUT_S = 3.0
# activate は TF を待つので長めに取る。過ぎたら返事が失われたとみなし、状態を見て決め直す
CHANGE_TIMEOUT_S = 30.0


class Nav2StartupGuard(Node):
    def __init__(self):
        super().__init__('nav2_startup_guard')
        self._names = list(self.declare_parameter('node_names', ['']).value)
        self._watch = StartupWatch(self._names)
        # get_state・change_state は 1 件ずつ待たずに投げ、時間で見切る（返事は失われうる）
        self._get = {n: self.create_client(GetState, f'{n}/get_state') for n in self._names}
        self._change = {n: self.create_client(ChangeState, f'{n}/change_state') for n in self._names}

    def _wait(self, futures, timeout_s):
        end = time.monotonic() + timeout_s
        while rclpy.ok() and time.monotonic() < end and not all(f.done() for f in futures):
            rclpy.spin_once(self, timeout_sec=0.1)

    def _states(self):
        pending = {n: c.call_async(GetState.Request())
                   for n, c in self._get.items() if c.service_is_ready()}
        self._wait(list(pending.values()), GET_TIMEOUT_S)
        out = {}
        for name, future in pending.items():
            if future.done() and future.exception() is None:
                out[name] = future.result().current_state.id
            else:
                self._get[name].remove_pending_request(future)
        return out

    def _transition(self, name, transition):
        label = 'activate' if transition == ACTIVATE else 'configure'
        self.get_logger().warn(f'Nav2 の起動が途中で止まっているので進める: {name} を {label}')
        client = self._change[name]
        if not client.service_is_ready():
            return
        request = ChangeState.Request()
        request.transition.id = transition
        future = client.call_async(request)
        self._wait([future], CHANGE_TIMEOUT_S)
        if not future.done():
            client.remove_pending_request(future)
            self.get_logger().warn(f'{name} の {label} の返事が無い。状態を見て決め直す')
        elif future.exception() is not None or not future.result().success:
            self.get_logger().error(f'{name} の {label} に失敗')

    def run(self):
        while rclpy.ok():
            action = self._watch.step(self._states(), time.monotonic())
            if action == DONE:
                self.get_logger().info('Nav2 は全部有効')
                return
            if action == GIVE_UP:
                self.get_logger().error('Nav2 に終了したノードがある。起動し直してください')
                return
            if action == WAIT:
                self._wait([rclpy.task.Future()], 1.0)
            else:
                self._transition(*action)


def main():
    rclpy.init()
    node = Nav2StartupGuard()
    try:
        node.run()
    except (KeyboardInterrupt, rclpy.executors.ExternalShutdownException):
        pass
    finally:
        node.destroy_node()
        rclpy.try_shutdown()
    return 0


if __name__ == '__main__':
    sys.exit(main())
