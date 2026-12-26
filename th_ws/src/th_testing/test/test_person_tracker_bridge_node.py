"""test_person_tracker_bridge_node.py — person_tracker_bridge の本番の経路の結合試験

本物の person_tracker_bridge を起動し、候補の一覧（PersonCandidates）・TF（odom→base_link）・
/system/state・/system/effect を流して、/person/targets・/person/status・/system/event を見る。

- 人物検出 OFF（tracker_enabled=false）の間は is_lost=True・"disabled"・候補なし。
  evt.target_lost を出さず、選択も受けない
- 押した位置・番号・自動選択で対象が決まる
- 選んだ人が見えない間、近くの別の物を対象にしない（Spec-transit §1.2。
  DetailedDesign-transit §1.6.1）。機体が旋回していても、候補の観測時刻の TF で odom に直して
  見分ける
"""
import json
import math
import time
import unittest

import pytest
import rclpy
from rclpy.node import Node

import launch
import launch_ros.actions
import launch_testing
import launch_testing.actions

from geometry_msgs.msg import Point, TransformStamped
from multiple_sensor_person_tracking.msg import PersonCandidates
from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
                       QoSReliabilityPolicy)
from rclpy.duration import Duration
from tf2_ros import TransformBroadcaster
from th_system_msgs.msg import (PersonStatus, PersonTargets, StateEffect,
                                StateEvent, SystemState)

# 位置で選ぶときに使う候補の古さの上限（試験用。待ち時間より十分長くする）。
_STALE_MS = 2000

# person_tracker_bridge.py の _shared_state_qos と同じ TRANSIENT_LOCAL。
# plain int（既定 VOLATILE）で publisher を作ると durability 不一致で
# bridge の購読に一切届かない（QoS incompatible。例外は出ずサイレントに
# マッチしないだけなので気づきにくい）。
_STATE_QOS = QoSProfile(
    depth=1,
    reliability=QoSReliabilityPolicy.RELIABLE,
    history=QoSHistoryPolicy.KEEP_LAST,
    durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
)


@pytest.mark.launch_test
def generate_test_description():
    bridge = launch_ros.actions.Node(
        package='th_perception',
        executable='person_tracker_bridge.py',
        name='person_tracker_bridge',
        parameters=[{'auto_select_hold_s': 0.2, 'tracker_lost_grace_ms': 0,
                     'follow_target_stale_ms': _STALE_MS}],
        output='screen',
    )
    return launch.LaunchDescription([
        bridge,
        launch_testing.actions.ReadyToTest(),
    ])


class TestPersonTrackerBridgeNode(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        rclpy.init()

    @classmethod
    def tearDownClass(cls):
        rclpy.shutdown()

    def setUp(self):
        self.node = rclpy.create_node('test_person_tracker_bridge_client')

        self._targets = []
        self._status = []
        self._events = []
        self.node.create_subscription(PersonTargets, '/person/targets', self._targets.append, 10)
        self.node.create_subscription(PersonStatus, '/person/status', self._status.append, 10)
        self.node.create_subscription(StateEvent, '/system/event', self._events.append, 10)

        self.tf = TransformBroadcaster(self.node)
        self.pose = (0.0, 0.0, 0.0)   # odom での機体の姿勢
        self.pub_cands = self.node.create_publisher(PersonCandidates, _CANDIDATES_TOPIC, 10)
        self.pub_effect = self.node.create_publisher(StateEffect, '/system/effect', 10)
        self.pub_state = self.node.create_publisher(SystemState, '/system/state', _STATE_QOS)

        self._spin(1.0)  # ブリッジの購読マッチングを待つ

    def tearDown(self):
        self.node.destroy_node()

    # ── ヘルパー ──────────────────────────────────────────────
    def _spin(self, duration: float = 0.3):
        deadline = time.time() + duration
        while time.time() < deadline:
            rclpy.spin_once(self.node, timeout_sec=0.05)

    def _publish_tracker_state(self, enabled: bool):
        self.pub_state.publish(SystemState(tracker_enabled=enabled))
        self._spin(0.3)

    def _send_tf(self, stamp, pose):
        m = TransformStamped()
        m.header.stamp = stamp.to_msg()
        m.header.frame_id = 'odom'
        m.child_frame_id = 'base_link'
        m.transform.translation.x = float(pose[0])
        m.transform.translation.y = float(pose[1])
        m.transform.rotation.z = math.sin(pose[2] / 2)
        m.transform.rotation.w = math.cos(pose[2] / 2)
        self.tf.sendTransform(m)

    def _publish_people(self, *positions, after=None, with_tf=True):
        """base_link の候補を流す。after を渡すと、候補の時刻のあと機体がその姿勢へ動いている。"""
        stamp = self.node.get_clock().now()
        if with_tf:
            self._send_tf(stamp, self.pose)
            if after is not None:
                self._send_tf(stamp + Duration(seconds=0.1), after)
            self._spin(0.08)              # TF が先に届くように
        cands = PersonCandidates()
        cands.header.stamp = stamp.to_msg()
        cands.header.frame_id = 'base_link'
        for x, y in positions:
            cands.positions.append(Point(x=float(x), y=float(y), z=0.0))
        n = len(self._targets)
        self.pub_cands.publish(cands)
        deadline = time.time() + 3.0
        while time.time() < deadline and len(self._targets) == n:
            self._spin(0.05)
        assert len(self._targets) > n, '/person/targets が出ない'
        if after is not None:
            self.pose = after
        return self._targets[-1]

    def _restart_detection(self):
        """前の試験の対象・跡を捨てる（OFF→ON でコアが作り直される）。"""
        self._publish_tracker_state(False)
        self._publish_tracker_state(True)

    def _in_base(self, x, y, pose=None):
        px, py, a = pose or self.pose
        dx, dy = x - px, y - py
        return (math.cos(a) * dx + math.sin(a) * dy, -math.sin(a) * dx + math.cos(a) * dy)

    def _lost_events(self):
        return [e for e in self._events if e.event == 'evt.target_lost']

    def _publish_effect(self, name: str, args: dict | None = None):
        ev = StateEffect()
        ev.dest = 'person_tracker'
        ev.name = name
        ev.args_json = json.dumps(args or {})
        self.pub_effect.publish(ev)
        self._spin(0.4)

    # ── 選ぶ ──────────────────────────────────────────────────
    # 自動選択が混ざらないよう、候補は 2 人以上で流す。
    def test_select_by_position_after_order_changes(self):
        """並びが入れ替わってから届いても、押した位置の人を選ぶ。"""
        self._restart_detection()
        assert self._publish_people((1.0, 0.5), (2.0, -0.5)).selected_index == -1
        self._publish_people((2.0, -0.5), (1.05, 0.5))   # 番号 0 は別の人になった
        self._publish_effect('set_target', {'index': 0, 'x': 1.0, 'y': 0.5})
        t = self._targets[-1]
        assert t.selected_index == 1 and t.is_lost is False   # 次の候補を待たずに出る
        t = self._publish_people((1.05, 0.5), (2.0, -0.5))
        assert t.selected_index == 0
        assert self._status[-1].position.x == pytest.approx(1.05)

    def test_select_does_nothing_when_undecidable(self):
        """誰もいない・2 人いる・壊れた指示・範囲外の番号では選ばない。"""
        self._restart_detection()
        for args in ({'index': 0, 'x': 2.0, 'y': 0.0}, {'index': 2, 'x': 1.0, 'y': 0.1},
                     {'index': 2, 'x': 3.0, 'y': None}, {'index': 7}, {'index': -1}):
            self._publish_people((1.0, 0.0), (1.0, 0.2), (3.0, 0.0))
            self._publish_effect('set_target', args)
            t = self._publish_people((1.0, 0.0), (1.0, 0.2), (3.0, 0.0))
            assert t.selected_index == -1, args

    def test_select_ignores_stale_candidates(self):
        self._restart_detection()
        self._publish_people((1.0, 0.0), (3.0, 0.0))
        self._spin(_STALE_MS / 1000.0 + 0.5)
        self._publish_effect('set_target', {'index': 0, 'x': 1.0, 'y': 0.0})
        assert self._publish_people((1.0, 0.0), (3.0, 0.0)).selected_index == -1

    def test_select_without_position_uses_index(self):
        self._restart_detection()
        self._publish_people((1.0, 0.0), (3.0, 0.0))
        self._publish_effect('set_target', {'index': 1, 'x': None, 'y': None})
        assert self._publish_people((1.0, 0.0), (3.0, 0.0)).selected_index == 1

    def test_clear_selection_drops_target_without_lost_event(self):
        self._restart_detection()
        self._publish_people((1.0, 0.0), (3.0, 0.0))
        self._publish_effect('set_target', {'index': 0})
        assert self._publish_people((1.0, 0.0), (3.0, 0.0)).selected_index == 0
        self._events.clear()
        self._publish_effect('clear_selection')
        assert self._targets[-1].is_lost is True
        t = self._publish_people((1.0, 0.0), (3.0, 0.0))
        assert t.selected_index == -1 and t.is_lost is True
        assert self._lost_events() == []

    # ── 乗り移らない ──────────────────────────────────────────
    def test_missing_person_is_not_replaced_by_nearby_object(self):
        self._restart_detection()
        person, chair = (2.0, 0.0), (2.0, 0.6)
        self._publish_people(person, chair)
        self._publish_effect('set_target', {'index': 0})
        assert self._publish_people(person, chair).selected_index == 0
        self._events.clear()
        for _ in range(3):
            t = self._publish_people(chair)
            assert t.selected_index == -1 and t.is_lost is True
        assert len(self._lost_events()) == 1
        t = self._publish_people(chair, person)
        assert t.selected_index == 1 and t.is_lost is False

    def test_turning_robot_uses_tf_at_observation_time(self):
        """旋回中。候補の時刻より後の TF も届いているが、観測時刻の姿勢で見分ける。"""
        self._restart_detection()
        person, chair = (2.5, 0.0), (2.5, 0.7)          # odom
        self.pose = (0.0, 0.0, 0.0)
        for k in range(8):
            pts = [self._in_base(*person), self._in_base(*chair)]
            if k in (4, 5, 6):
                pts = pts[1:]                           # 人だけ抜ける
            yaw = self.pose[2]
            t = self._publish_people(*pts, after=(0.0, 0.0, yaw + 0.28))
            if k == 0:
                self._publish_effect('set_target', {'index': 0})
            elif k in (4, 5, 6):
                assert t.selected_index == -1, k
            else:
                assert t.selected_index == 0, k

    def test_no_tf_means_not_seen(self):
        self._restart_detection()
        self._publish_people((1.0, 0.0), (3.0, 0.0))
        self._publish_effect('set_target', {'index': 0})
        assert self._publish_people((1.0, 0.0), (3.0, 0.0)).selected_index == 0
        self._spin(0.3)
        t = self._publish_people((1.0, 0.0), (3.0, 0.0), with_tf=False)
        assert t.selected_index == -1 and t.is_lost is True
        assert len(t.candidates) == 2
        assert self._publish_people((1.0, 0.0), (3.0, 0.0)).selected_index == 0

    def test_target_is_forgotten_after_long_absence(self):
        """5 秒見えなければ忘れる（ほかに 2 つ見えているので自動選択は混ざらない）。"""
        self._restart_detection()
        person, others = (1.0, 0.0), ((3.0, 0.0), (3.0, 1.5))
        self._publish_people(person, *others)
        self._publish_effect('set_target', {'index': 0})
        assert self._publish_people(person, *others).selected_index == 0
        end = time.time() + 5.5
        while time.time() < end:
            self._publish_people(*others)
            self._spin(0.2)
        assert self._publish_people(person, *others).selected_index == -1

    # ── 人物検出 OFF ─────────────────────────────────────────
    def _assert_disabled(self):
        t, s = self._targets[-1], self._status[-1]
        assert t.is_lost is True and s.is_lost is True
        assert t.lost_reason == s.lost_reason == 'disabled'
        assert t.confidence == s.confidence == 0.0
        assert len(t.candidates) == 0 and t.selected_index == -1

    def test_disabled_forces_lost_and_ignores_select(self):
        self._publish_tracker_state(True)
        self._publish_tracker_state(False)
        self._publish_people((1.0, 0.0), (3.0, 0.0))
        self._publish_effect('set_target', {'index': 0})
        self._publish_people((1.0, 0.0), (3.0, 0.0))
        self._assert_disabled()
        self._publish_tracker_state(True)
        assert self._publish_people((1.0, 0.0), (3.0, 0.0)).selected_index == -1

    def test_off_masks_immediately_without_waiting_for_upstream(self):
        """OFF にすると候補がもう来なくても即座に disabled。見失いの通知は出さない。

        実機では OFF のあと DR-SPAAM が止まり候補が来なくなるので、ここで出し直さないと
        /person/targets が OFF 直前の値のまま固まる。
        """
        self._restart_detection()
        self._publish_people((1.0, 0.0), (3.0, 0.0))
        self._publish_effect('set_target', {'index': 0})
        assert self._publish_people((1.0, 0.0), (3.0, 0.0)).is_lost is False
        self._events.clear()
        n = len(self._targets)
        self._publish_tracker_state(False)
        assert len(self._targets) > n
        self._assert_disabled()
        assert self._lost_events() == []


_CANDIDATES_TOPIC = 'sobits_follower/multiple_sensor_person_tracking/person_candidates'