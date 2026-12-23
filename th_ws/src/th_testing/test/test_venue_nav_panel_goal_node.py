"""
test_venue_nav_panel_goal_node.py — 盤へ（PANEL_NAV）で選んだ行き先を
`/onsite/panel_goal` で外から読める（F-67・Spec-onsite §4.1）。

本物の `venue_navigator` を起動し、Nav2 の縁だけ代役にする（共通部品
`_blocked_hold_harness.py`。盤ピン p1=(3,0,yaw=0)・p2=(1.5,2,yaw=0.5)）。

縛ること（手順は1本のシーケンスで進める）:
  1. 起動直後: panel_id == ''（「行き先なし」を1回出す）
  2. PANEL_NAV でないまま select_pin(p1) 成功 → まだ ''（モードが違うので出ない）
  3. PANEL_NAV/NAV に入る → 'p1' とピンの登録座標・向き（yaw は四元数から戻す）。
     この時点で作った transient_local の購読者も 'p1' を受ける（後から繋いでも直前の値）。
  4. AT_HOME に戻して select_pin(p2) 成功 → まだ ''。再び PANEL_NAV/NAV に入ると 'p2'。
     ※ ブリーフ手順4は「PANEL_NAV のまま select_pin(P2)」だが、移動中・一時停止中の
       select_pin は SM-3.1.2-118 で拒否される（test_venue_nav_goto_while_nav_node が
       縛る既存挙動）ため、選べる状態で選んでから PANEL_NAV に入る流れで縛る。
  5. AT_HOME に戻す → ''（行き先なしに戻る）
  6. 5 のあとに新しく作った transient_local の購読者も '' を受ける

購読者はすべて transient_local で受け、値は受けるたびに作り直す（欄に生の PanelArrival を残す）。
変異チェック（消すと赤くなること）:
  - `_on_state` の後の「判定して出す」呼び出し  → 手順3・5が赤
  - QoS の durability を volatile にする          → 手順1・3・6の後から繋いだ購読者が赤
  ※ `select_pin` の後の呼び出しを消しても赤にはならない。モードが PANEL_NAV でない限り
    純関数の結果は変わらず（None のまま）、PANEL_NAV の間は SM-3.1.2-118 で select_pin が
    拒否されるため、現行のガードではこの呼び出し単独の効果は観測できない（防御的な呼び出し）。
"""

from __future__ import annotations

import math
import threading
import time

import pytest
from rclpy.qos import DurabilityPolicy, HistoryPolicy, QoSProfile, ReliabilityPolicy

from _blocked_hold_harness import (BlockedHoldBase,  # noqa: F401
                                   _BLOCKED_PERIOD_S_DEFAULT, _GOAL_XY,
                                   _PIN2_ID, _PIN2_XY, _PIN2_YAW, _PIN_ID,
                                   make_description)
from th_system_msgs.msg import PanelArrival
from th_system_msgs.srv import GoToPanel


@pytest.mark.launch_test
def generate_test_description():
    return make_description(_BLOCKED_PERIOD_S_DEFAULT)


def _tl_qos():
    return QoSProfile(depth=1, reliability=ReliabilityPolicy.RELIABLE,
                      durability=DurabilityPolicy.TRANSIENT_LOCAL,
                      history=HistoryPolicy.KEEP_LAST)


def _yaw_from_quat(q):
    return math.atan2(2.0 * (q.w * q.z + q.x * q.y),
                      1.0 - 2.0 * (q.y * q.y + q.z * q.z))


class TestVenueNavPanelGoal(BlockedHoldBase):
    def setUp(self):
        super().setUp()
        self._panel_goals = []
        self._panel_goal_sub = self._make_panel_goal_sub(self._panel_goals)

    def _make_panel_goal_sub(self, sink):
        def _on(msg):
            # 受けるたびに生の msg を作り直して残す（transient_local の直前値の確認用）。
            with self._lock:
                sink.append(msg)
        return self.node.create_subscription(
            PanelArrival, '/onsite/panel_goal', _on, _tl_qos())

    def _snap_goals(self, sink):
        with self._lock:
            return list(sink)

    def _wait_last_panel_goal(self, panel_id, sink=None, timeout=10.0):
        sink = self._panel_goals if sink is None else sink
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            goals = self._snap_goals(sink)
            if goals and goals[-1].panel_id == panel_id:
                return goals[-1]
            time.sleep(0.05)
        return None

    def _raw_select_pin(self, panel_id):
        req = GoToPanel.Request()
        req.panel_id = panel_id
        res = self._call_srv(GoToPanel, '/onsite/select_pin', req)
        self.assertIsNotNone(res)
        self.assertTrue(res.success,
                        f'select_pin({panel_id}) が拒否された: {res.message}')
        # 画面にそのまま出る文。id を入れない（D150）
        self.assertEqual(res.message, '行き先を設定しました')
        return res

    def _assert_goal(self, msg, panel_id, xy, yaw):
        self.assertEqual(msg.panel_id, panel_id)
        self.assertEqual(msg.header.frame_id, 'map')
        if panel_id == '':
            self.assertAlmostEqual(msg.pose.position.x, 0.0)
            self.assertAlmostEqual(msg.pose.position.y, 0.0)
            self.assertAlmostEqual(msg.pose.orientation.w, 1.0)
            self.assertAlmostEqual(msg.pose.orientation.z, 0.0)
            return
        self.assertAlmostEqual(msg.pose.position.x, xy[0], delta=1e-6)
        self.assertAlmostEqual(msg.pose.position.y, xy[1], delta=1e-6)
        self.assertAlmostEqual(_yaw_from_quat(msg.pose.orientation), yaw, delta=1e-6)

    def test_panel_goal_sequence(self):
        # 1. 起動直後: 「行き先なし」
        first = self._wait_last_panel_goal('')
        self.assertIsNotNone(first, '起動直後に panel_id=\'\' が届かない')
        self._assert_goal(first, '', None, None)

        # 1b. 無いピンの拒否の文にも id を入れない（D150）
        req = GoToPanel.Request()
        req.panel_id = 'panel_99'
        res = self._call_srv(GoToPanel, '/onsite/select_pin', req)
        self.assertFalse(res.success)
        self.assertEqual(res.message, 'ピンが見つかりません')

        # 2. PANEL_NAV でないまま select_pin(p1) 成功 → まだ ''
        self._reset_to_home()
        self.assertNotEqual(self._mode_state()[0], 'PANEL_NAV')
        self._raw_select_pin(_PIN_ID)
        time.sleep(0.6)
        goals = self._snap_goals(self._panel_goals)
        self.assertTrue(goals and all(g.panel_id == '' for g in goals),
                        f'PANEL_NAV でないのに行き先が出た: {[g.panel_id for g in goals]}')

        # 3. PANEL_NAV/NAV に入る → 'p1' と登録座標・向き
        self._call_trigger('ui.goto', '{"kind":"PANEL"}')
        self.assertTrue(self._wait_mode_state('PANEL_NAV', 'NAV', timeout=10.0),
                        f'PANEL_NAV/NAV に入らない ({self._mode_state()})')
        got = self._wait_last_panel_goal(_PIN_ID)
        self.assertIsNotNone(got, 'PANEL_NAV に入っても panel_id=\'p1\' が届かない')
        self._assert_goal(got, _PIN_ID, _GOAL_XY, 0.0)

        # 6a. 3 の時点で新しく作った transient_local 購読者も 'p1' を受ける
        late_at_p1 = []
        sub = self._make_panel_goal_sub(late_at_p1)
        late_got = self._wait_last_panel_goal(_PIN_ID, sink=late_at_p1, timeout=10.0)
        self.assertIsNotNone(late_got, '後から繋いだ購読者が直前の値 p1 を受けなかった')
        self._assert_goal(late_got, _PIN_ID, _GOAL_XY, 0.0)
        self.node.destroy_subscription(sub)

        # 4. 選べる状態で p2 を選ぶ（まだ ''）→ PANEL_NAV に入ると 'p2'
        self._reset_to_home()
        self.assertEqual(self._mode_state(), ('AT_HOME', 'IDLE_H'))
        empty = self._wait_last_panel_goal('')
        self.assertIsNotNone(empty, 'AT_HOME に戻っても panel_id=\'\' に戻らない')
        self._raw_select_pin(_PIN2_ID)
        time.sleep(0.6)
        goals = self._snap_goals(self._panel_goals)
        self.assertEqual(goals[-1].panel_id, '',
                         f'PANEL_NAV でないのに p2 が出た: {[g.panel_id for g in goals]}')
        self._call_trigger('ui.goto', '{"kind":"PANEL"}')
        self.assertTrue(self._wait_mode_state('PANEL_NAV', 'NAV', timeout=10.0),
                        f'PANEL_NAV/NAV に入らない ({self._mode_state()})')
        got2 = self._wait_last_panel_goal(_PIN2_ID)
        self.assertIsNotNone(got2, 'p2 を選んで PANEL_NAV に入っても届かない')
        self._assert_goal(got2, _PIN2_ID, _PIN2_XY, _PIN2_YAW)

        # 5. AT_HOME に戻す → ''
        self._reset_to_home()
        self.assertEqual(self._mode_state(), ('AT_HOME', 'IDLE_H'))
        empty2 = self._wait_last_panel_goal('')
        self.assertIsNotNone(empty2, 'AT_HOME に戻っても \'\' に戻らない')
        self._assert_goal(empty2, '', None, None)

        # 6b. 5 のあとに新しく作った transient_local 購読者も '' を受ける
        late_at_empty = []
        sub2 = self._make_panel_goal_sub(late_at_empty)
        late_empty = self._wait_last_panel_goal('', sink=late_at_empty, timeout=10.0)
        self.assertIsNotNone(late_empty, '後から繋いだ購読者が直前の値 \'\' を受けなかった')
        self._assert_goal(late_empty, '', None, None)
        self.node.destroy_subscription(sub2)
