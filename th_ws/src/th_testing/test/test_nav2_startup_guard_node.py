"""Nav2 の起動が途中で止まっても、見張りが残りを有効にする（#95）

本物の navigation_launch.py を autostart:=false で起こす。lifecycle_manager は何もしないので、
change_state の返事を失って待ち続けているのと同じ（設定も有効化も進まない）状態になる。
"""
import os
import time
import unittest

import launch
import launch_ros.actions
import launch_testing.actions
import pytest
import rclpy
from launch.actions import IncludeLaunchDescription
from launch.launch_description_sources import PythonLaunchDescriptionSource
from lifecycle_msgs.msg import State
from lifecycle_msgs.srv import GetState

_BRINGUP = os.path.abspath(os.path.join(
    os.path.dirname(os.path.abspath(__file__)), '..', '..', 'th_bringup'))
_NODES = ['controller_server', 'smoother_server', 'planner_server',
          'behavior_server', 'bt_navigator', 'waypoint_follower']


def _tf(parent, child):
    return launch_ros.actions.Node(
        package='tf2_ros', executable='static_transform_publisher',
        arguments=['--frame-id', parent, '--child-frame-id', child])


@pytest.mark.launch_test
def generate_test_description():
    nav2 = IncludeLaunchDescription(
        PythonLaunchDescriptionSource(os.path.join(_BRINGUP, 'launch', 'navigation_launch.py')),
        launch_arguments={
            'params_file': os.path.join(_BRINGUP, 'config', 'nav2_params.yaml'),
            'autostart': 'false',
        }.items())
    return launch.LaunchDescription([
        _tf('map', 'odom'), _tf('odom', 'base_link'), nav2,
        launch_testing.actions.ReadyToTest()]), {}


class TestNav2StartupGuard(unittest.TestCase):
    def test_stalled_startup_is_finished(self):
        rclpy.init()
        node = rclpy.create_node('nav2_startup_guard_test')
        clients = {n: node.create_client(GetState, f'/{n}/get_state') for n in _NODES}
        states = {}
        end = time.monotonic() + 120.0
        try:
            while time.monotonic() < end:
                for name, client in clients.items():
                    if client.service_is_ready():
                        future = client.call_async(GetState.Request())
                        rclpy.spin_until_future_complete(node, future, timeout_sec=2.0)
                        if future.done():
                            states[name] = future.result().current_state.id
                if all(states.get(n) == State.PRIMARY_STATE_ACTIVE for n in _NODES):
                    break
                time.sleep(1.0)
        finally:
            node.destroy_node()
            rclpy.shutdown()
        self.assertEqual(states, {n: State.PRIMARY_STATE_ACTIVE for n in _NODES})
