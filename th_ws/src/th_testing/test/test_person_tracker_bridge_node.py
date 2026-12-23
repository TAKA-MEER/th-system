"""test_person_tracker_bridge_node.py — 人物検出の OFF ゲート（本番の経路）の結合試験

brief-tracker-default-off §3.3: person_tracker_bridge を実際に起動し、
`/system/state.tracker_enabled` を見て、OFF 中は
  - /person/targets ・ /person/status が is_lost=True / lost_reason="disabled" /
    confidence=0.0 を出し、候補は空・selected_index=-1 になる
  - evt.target_lost を出さない
  - PersonTracker（SelectTarget）へ select サービスを呼ばない
ことを"本番の経路"で確かめる（純関数の apply_disabled だけでは呼び出し側の
数行の配線が縛れないため）。

変異チェック: 「bridge が /system/state を購読せず常に実データを出す」変異（②）
を、OFF 中に target_lost が出ないこと・select が呼ばれないことで弾く。
"""
import json
import time
import unittest

import pytest
import rclpy
from rclpy.node import Node

import launch
import launch_ros.actions
import launch_testing
import launch_testing.actions

from geometry_msgs.msg import Point
from multiple_sensor_person_tracking.msg import FollowingPosition, PersonCandidates
from multiple_sensor_person_tracking.srv import SelectTarget
from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
                       QoSReliabilityPolicy)
from std_msgs.msg import Bool
from std_srvs.srv import Trigger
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


class _FakeTrackerServices(Node):
    """PersonTracker になりきるサービス。呼ばれた回数を記録する。"""

    def __init__(self):
        super().__init__('fake_person_tracker')
        self.select_calls = []
        self.select_requests = []   # (candidate_index, x, y)
        self.reset_calls = 0
        self.create_service(SelectTarget, '/person_tracker/select_target', self._on_select)
        self.create_service(Trigger, '/person_tracker/reset_tracking', self._on_reset)

    def _on_select(self, request, response):
        self.select_calls.append(request.candidate_index)
        self.select_requests.append((request.candidate_index, request.x, request.y))
        response.success = True
        response.message = ''
        return response

    def _on_reset(self, request, response):
        self.reset_calls += 1
        response.success = True
        response.message = ''
        return response


class TestPersonTrackerBridgeNode(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        rclpy.init()

    @classmethod
    def tearDownClass(cls):
        rclpy.shutdown()

    def setUp(self):
        self.node = rclpy.create_node('test_person_tracker_bridge_client')
        self.fake = _FakeTrackerServices()

        self._targets = []
        self._status = []
        self._events = []
        self.node.create_subscription(PersonTargets, '/person/targets', self._targets.append, 10)
        self.node.create_subscription(PersonStatus, '/person/status', self._status.append, 10)
        self.node.create_subscription(StateEvent, '/system/event', self._events.append, 10)

        self.pub_follow = self.node.create_publisher(FollowingPosition, _FOLLOW_TOPIC, 10)
        self.pub_stop = self.node.create_publisher(Bool, _STOP_TOPIC, 10)
        self.pub_cands = self.node.create_publisher(PersonCandidates, _CANDIDATES_TOPIC, 10)
        self.pub_effect = self.node.create_publisher(StateEffect, '/system/effect', 10)
        self.pub_state = self.node.create_publisher(SystemState, '/system/state', _STATE_QOS)

        self._spin(1.0)  # ブリッジの購読マッチングを待つ

    def tearDown(self):
        self.fake.destroy_node()
        self.node.destroy_node()

    # ── ヘルパー ──────────────────────────────────────────────
    def _spin(self, duration: float = 0.3):
        deadline = time.time() + duration
        while time.time() < deadline:
            rclpy.spin_once(self.node, timeout_sec=0.05)
            rclpy.spin_once(self.fake, timeout_sec=0.05)

    def _last_targets(self) -> PersonTargets:
        return self._targets[-1]

    def _wait_targets(self, timeout: float = 3.0):
        base = len(self._targets)
        deadline = time.time() + timeout
        while time.time() < deadline and len(self._targets) == base:
            self._spin(0.05)
        return len(self._targets) > base

    def _wait_status(self, timeout: float = 3.0):
        base = len(self._status)
        deadline = time.time() + timeout
        while time.time() < deadline and len(self._status) == base:
            self._spin(0.05)
        return len(self._status) > base

    def _publish_tracker_state(self, enabled: bool):
        self.pub_state.publish(SystemState(tracker_enabled=enabled))
        self._spin(0.3)

    def _publish_tracking(self, status: int = 1):
        msg = FollowingPosition()
        msg.status = status
        msg.pose.position.x = 1.0
        msg.pose.position.y = 0.0
        msg.pose.position.z = 0.0
        msg.header.stamp = self.node.get_clock().now().to_msg()
        self.pub_follow.publish(msg)
        cands = PersonCandidates()
        if status == 1:
            p = Point()
            p.x = 1.0
            p.y = 0.0
            p.z = 0.0
            cands.positions.append(p)
        self.pub_cands.publish(cands)
        self.pub_stop.publish(Bool(data=False))
        self._wait_targets()
        self._wait_status()

    def _publish_effect(self, name: str):
        ev = StateEffect()
        ev.dest = 'person_tracker'
        ev.name = name
        ev.args_json = json.dumps({'index': 0}) if name == 'set_target' else '{}'
        self.pub_effect.publish(ev)
        self._spin(0.5)

    # ── 押した位置で選ぶ ──────────────────────────────────────
    # 自動選択が混ざらないよう、候補は 2 人以上で流す。
    def _publish_people(self, *positions):
        cands = PersonCandidates()
        for x, y in positions:
            cands.positions.append(Point(x=x, y=y, z=0.0))
        self.pub_cands.publish(cands)
        self._wait_targets()

    def _publish_select(self, args: dict):
        ev = StateEffect()
        ev.dest = 'person_tracker'
        ev.name = 'set_target'
        ev.args_json = json.dumps(args)
        self.pub_effect.publish(ev)
        self._spin(0.5)

    def test_select_by_position_after_order_changes(self):
        """並びが入れ替わってから届いても、押した人の座標で呼ぶ。"""
        self._publish_tracker_state(True)
        self._publish_people((1.0, 0.5), (2.0, -0.5))
        self._publish_people((2.0, -0.5), (1.05, 0.5))   # 番号 0 は別の人になった
        self._publish_select({'index': 0, 'x': 1.0, 'y': 0.5})
        assert len(self.fake.select_requests) == 1, self.fake.select_requests
        index, x, y = self.fake.select_requests[0]
        assert index == -1
        assert (x, y) == pytest.approx((1.05, 0.5))

    def test_select_by_position_does_nothing_when_undecidable(self):
        """その位置に誰もいない・2 人いる・壊れた指示は呼ばない。"""
        self._publish_tracker_state(True)
        self._publish_people((1.0, 0.0), (1.0, 0.2), (3.0, 0.0))
        self._publish_select({'index': 0, 'x': 2.0, 'y': 0.0})   # 誰もいない
        self._publish_people((1.0, 0.0), (1.0, 0.2), (3.0, 0.0))
        self._publish_select({'index': 2, 'x': 1.0, 'y': 0.1})   # 2 人いる
        self._publish_people((1.0, 0.0), (1.0, 0.2), (3.0, 0.0))
        self._publish_select({'index': 2, 'x': 3.0, 'y': None})  # 片方だけ
        assert self.fake.select_requests == []

    def test_select_by_position_ignores_stale_candidates(self):
        self._publish_tracker_state(True)
        self._publish_people((1.0, 0.0), (3.0, 0.0))
        self._spin(_STALE_MS / 1000.0 + 0.5)
        self._publish_select({'index': 0, 'x': 1.0, 'y': 0.0})
        assert self.fake.select_requests == []

    def test_select_without_position_uses_index(self):
        self._publish_tracker_state(True)
        self._publish_people((1.0, 0.0), (3.0, 0.0))
        self._publish_select({'index': 1, 'x': None, 'y': None})
        assert self.fake.select_calls == [1]

    # ════════════════════════════════════════════════════════
    def test_disabled_forces_lost_and_empty_candidates(self):
        """OFF 中：実データが流れてきても is_lost=True / disabled / 候補なし。"""
        self._publish_tracker_state(False)
        self._publish_tracking(status=1)   # 真には「検出あり」が来ている

        t = self._last_targets()
        assert t.is_lost is True
        assert t.lost_reason == 'disabled'
        assert t.confidence == 0.0
        assert len(t.candidates) == 0
        assert t.selected_index == -1

        s = self._status[-1]
        assert s.is_lost is True
        assert s.lost_reason == 'disabled'
        assert s.confidence == 0.0

    def test_disabled_suppresses_select_service_and_effects(self):
        """OFF 中：set_target / clear_selection の effect が来ても PersonTracker へ呼ばない。"""
        self._publish_tracker_state(False)
        self._publish_tracking(status=1)

        self._publish_effect('set_target')
        self._publish_effect('clear_selection')
        assert self.fake.select_calls == [], f'OFF 中に select が呼ばれた: {self.fake.select_calls}'
        assert self.fake.reset_calls == 0, 'OFF 中に reset が呼ばれた'

    def test_disabled_does_not_emit_target_lost(self):
        """OFF 中：真の検出が lost に変わり続けても evt.target_lost を出さない（変異②）。"""
        self._publish_tracker_state(False)
        self._publish_tracking(status=1)
        self._events.clear()
        self._publish_tracking(status=0)   # OFF のまま実データが lost 化
        self._spin(0.5)
        lost_events = [e for e in self._events if e.event == 'evt.target_lost']
        assert lost_events == [], 'OFF 中に evt.target_lost が出た（変異②）'

    def test_enable_unmasks_real_data_then_lost_edge(self):
        """ON 復帰：実データがそのまま出る。ON→OFF のち実際に lost になるなら 1 回だけ。"""
        self._publish_tracker_state(True)
        self._publish_tracking(status=1)
        t = self._last_targets()
        assert t.is_lost is False
        assert t.confidence > 0.0

        self._events.clear()
        self._publish_tracking(status=0)   # 真に lost
        lost_events = [e for e in self._events if e.event == 'evt.target_lost']
        assert len(lost_events) == 1, f'evt.target_lost が 1 回にならない: {lost_events}'

    def test_off_masks_immediately_without_waiting_for_upstream(self):
        """OFF 化は upstream の次のメッセージを待たず、即座に disabled へ切り替わる。

        実機では OFF 化から間もなく DR-SPAAM が deactivate され、以降
        following_position/person_candidates は二度と来ない（§3.2）。
        bridge が /system/state の変化だけで再計算しないと、/person/status・
        /person/targets が OFF 直前の値（is_lost=False もあり得る）のまま
        永久に固まる（安全の中心。§3.3 の回帰）。ここでは意図的に upstream の
        メッセージを一切 publish せず、OFF の publish だけで即座に masked
        になることを縛る。
        """
        self._publish_tracker_state(True)
        self._publish_tracking(status=1)   # ON のまま「発見」を確定させる
        t = self._last_targets()
        assert t.is_lost is False, '前提: OFF 化前に real found であること'

        n_before = len(self._targets)
        self._events.clear()
        # upstream の following_position/candidates を一切 publish しない。
        self._publish_tracker_state(False)

        assert len(self._targets) > n_before, \
            'OFF 化しても upstream の新規メッセージなしでは再 publish されない（回帰）'
        t = self._last_targets()
        assert t.is_lost is True
        assert t.lost_reason == 'disabled'
        assert len(t.candidates) == 0
        assert t.selected_index == -1

        s = self._status[-1]
        assert s.is_lost is True
        assert s.lost_reason == 'disabled'

        # OFF 化そのもの（found→disabled の is_lost False→True）は意図的な
        # 停止であり見失いではないので evt.target_lost は出さない。
        lost_events = [e for e in self._events if e.event == 'evt.target_lost']
        assert lost_events == [], \
            f'OFF 化の瞬間に evt.target_lost が出た（見失いと誤検出）: {lost_events}'


_FOLLOW_TOPIC = 'sobits_follower/multiple_sensor_person_tracking/following_position'
_STOP_TOPIC = 'sobits_follower/multiple_sensor_person_tracking/stop_following'
_CANDIDATES_TOPIC = 'sobits_follower/multiple_sensor_person_tracking/person_candidates'