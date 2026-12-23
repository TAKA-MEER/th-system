"""
test_venue_nav_blocked_goto_node.py — 塞がれている間に別の行き先を選ぶ
（Spec-modes.md SM-3.1.2-164／-060／-075／-084。2026-12-23 D136）。

本番の `venue_navigator`＋`state_manager`＋`pin_registrar` を起動し、Nav2 の縁だけ
代役にする（共通部品 `_blocked_hold_harness.py`）。盤 p1=(3,0)・p2=(1.5,2.0)・
待機場所 home1=(-3,0)。経路の上 x=1.0〜1.2（|y|≦0.5）の帯で p1 への道だけを塞ぐ。
"""

from __future__ import annotations

import json
import time

import pytest
from th_system_msgs.msg import ActiveFaults, MapSessionStatus, PanelArrival, StateEvent
from th_system_msgs.srv import GoToPanel, UiTrigger
from th_onsite.venue_nav_core import PROPOSED_GOAL_TTL_S

from _blocked_hold_harness import (BlockedHoldBase,  # noqa: F401
                                   _BLOCKED_PERIOD_S_DEFAULT, _PIN2_ID,
                                   _PIN_ID, _tl_qos, make_description)

_BAND = (1.0, 1.2, 100)
_P1 = (3.0, 0.0)
_P2 = (1.5, 2.0)
_HOME = (-3.0, 0.0)


@pytest.mark.launch_test
def generate_test_description():
    return make_description(_BLOCKED_PERIOD_S_DEFAULT)


class TestVenueNavBlockedGoto(BlockedHoldBase):

    def setUp(self):
        super().setUp()
        self.panel_goals: list[str] = []
        self.node.create_subscription(
            PanelArrival, '/onsite/panel_goal',
            lambda m: self.panel_goals.append(m.panel_id), _tl_qos())
        self.pub_venue = self.node.create_publisher(
            MapSessionStatus, '/map_session/status', _tl_qos())
        self.pub_active = self.node.create_publisher(
            ActiveFaults, '/safety/active_faults', _tl_qos())

    # ── 補助 ──────────────────────────────────────────────
    def _blocked_toward_p1(self):
        self._reset_to_home()
        with self._lock:
            self.compute_mode = 'success'
            self.follow_mode = 'run'
            self.follow_goals.clear()
            self.states.clear()
        self.compute_path = None
        self.costmap_rects = []
        self.set_obstacle(None)
        self._enter_nav()
        self.assertTrue(self._wait_count(self._n_follow, 1, timeout=15.0),
                        f'最初の FollowPath が届かない ({self._mode_state()})')
        self.set_obstacle(_BAND)
        self.assertTrue(self._wait_mode_state('PANEL_NAV', 'BLOCKED', timeout=10.0),
                        f'BLOCKED にならない ({self._mode_state()})')
        self._sleep(2.5)   # コストマップ消去と再記録の待ちを越えて落ち着かせる
        with self._lock:
            self.effects.clear()
        return self._n_follow()

    def _raw_trigger(self, trigger, arg_json='{}'):
        req = UiTrigger.Request()
        req.trigger = trigger
        req.arg_json = arg_json
        req.requester = 'vnbh_test'
        return self._call_srv(UiTrigger, '/system/trigger', req)

    def _raw_select_pin(self, pin_id):
        req = GoToPanel.Request()
        req.panel_id = pin_id
        return self._call_srv(GoToPanel, '/onsite/select_pin', req)

    def _goto(self, kind):
        res = self._raw_trigger('ui.goto', json.dumps({'kind': kind}))
        self.assertTrue(res.accepted, f'BLOCKED の ui.goto{{{kind}}}: {res.reject_reason_key}')

    def _wait_end(self, n_before, end, timeout=15.0):
        """n_before より後の FollowPath の終点が end になる。"""
        self.assertTrue(self._wait_count(self._n_follow, n_before + 1, timeout=timeout),
                        f'新しい FollowPath が届かない ({self._mode_state()})')
        self._assert_ends_since(n_before, end)

    def _assert_ends_since(self, n_before, end):
        with self._lock:
            ends = [g[-1] for g in self.follow_goals[n_before:]]
        for got in ends:
            self.assertAlmostEqual(got[0], end[0], delta=0.05, msg=f'経路の終点 {ends}')
            self.assertAlmostEqual(got[1], end[1], delta=0.05, msg=f'経路の終点 {ends}')

    def _assert_runs(self, mode, n_before, end, hold=3.0):
        """新しい行き先の経路で走り続ける（前の経路を送らず、塞がれたに戻らない）。"""
        self._wait_end(n_before, end)
        self.assertTrue(self._wait_mode_state(mode, 'NAV', timeout=5.0))
        with self._lock:
            i = len(self.states)
        self._sleep(hold)
        self.assertEqual(self._mode_state(), (mode, 'NAV'))
        self.assertNotIn((mode, 'BLOCKED'), self._snap_states()[i:])
        self._assert_ends_since(n_before, end)
        self.assertEqual(self._n_open(), 1, '走行中のゴールは 1 つ')

    def _guides(self):
        with self._lock:
            return [a.get('key') for n, a in self.effects if n == 'guide'
                    and a.get('key') == 'reroute_no_path']

    def _venue(self, mode):
        msg = MapSessionStatus()
        msg.slot = 'VENUE'
        msg.mode = mode
        self.pub_venue.publish(msg)
        self._sleep(0.5)

    def _faults(self, types):
        msg = ActiveFaults()
        msg.types = list(types)
        msg.severities = ['RECOVERABLE'] * len(types)
        self.pub_active.publish(msg)
        self._sleep(0.5)

    # ── 別の行き先へ ─────────────────────────────────────
    def test_blocked_to_another_panel(self):
        n = self._blocked_toward_p1()
        self.assertTrue(self._raw_select_pin(_PIN2_ID).success)
        self.assertEqual(self.panel_goals[-1], _PIN_ID, 'ui.goto の前に行き先が変わった')
        self._goto('PANEL')
        self._assert_runs('PANEL_NAV', n, _P2)
        self.assertEqual(self.panel_goals[-1], _PIN2_ID)
        self.assertEqual(self._guides(), [])

    def test_goto_with_panel_id_after_tentative_expired(self):
        """仮の行き先の期限（5 秒）が切れても、ui.goto の panel_id の盤へ向かう。"""
        n = self._blocked_toward_p1()
        self.assertTrue(self._raw_select_pin(_PIN2_ID).success)
        self._sleep(PROPOSED_GOAL_TTL_S + 1.0)
        res = self._raw_trigger(
            'ui.goto', json.dumps({'kind': 'PANEL', 'panel_id': _PIN2_ID}))
        self.assertTrue(res.accepted, res.reject_reason_key)
        self._assert_runs('PANEL_NAV', n, _P2)
        self.assertEqual(self.panel_goals[-1], _PIN2_ID)

    def test_blocked_to_home_then_back_to_panel(self):
        n = self._blocked_toward_p1()
        self._goto('HOME')
        self._assert_runs('HOME_NAV', n, _HOME)
        # 待機場所への道が塞がれたところから、盤へ。
        self.set_obstacle((-1.2, -1.0, 100))
        self.assertTrue(self._wait_mode_state('HOME_NAV', 'BLOCKED', timeout=10.0))
        n = self._n_follow()
        self.assertTrue(self._raw_select_pin(_PIN2_ID).success)
        self._goto('PANEL')
        self._assert_runs('PANEL_NAV', n, _P2)

    def test_blocked_to_summon_and_back(self):
        n = self._blocked_toward_p1()
        self._goto('SUMMON')
        self.assertTrue(self._wait_mode_state('SUMMON', 'POINT', timeout=5.0))
        self._sleep(2.0)
        self.assertEqual(self._n_follow(), n, '2 点指示の前に走り出した')
        self._publish_summon_goal(-2.0, 1.0)
        self._publish_setup_event('evt.two_point_done')
        self.assertTrue(self._wait_mode_state('SUMMON', 'WAIT_CLEAR', timeout=5.0))
        self._publish_setup_event('evt.clear_ok')
        self._assert_runs('SUMMON', n, (-2.0, 1.0))
        # 呼び寄せの途中で塞がれたら、盤へ。
        self.set_obstacle(None)
        self.costmap_rects = [(-1.1, -0.9, 0.0, 1.0, 100)]
        self.set_obstacle(None)
        self.assertTrue(self._wait_mode_state('SUMMON', 'BLOCKED', timeout=10.0))
        n = self._n_follow()
        self.assertTrue(self._raw_select_pin(_PIN2_ID).success)
        self._goto('PANEL')
        self._assert_runs('PANEL_NAV', n, _P2)

    # ── 拒否・ui.goto が来ない ───────────────────────────
    def _assert_keeps_old_goal_until_clear(self, n):
        self.assertEqual(self._mode_state(), ('PANEL_NAV', 'BLOCKED'))
        self.assertEqual(self.panel_goals[-1], _PIN_ID)
        compute0 = self._n_compute()
        self.set_obstacle(None)
        self._assert_runs('PANEL_NAV', n, _P1, hold=1.0)
        self.assertEqual(self._n_compute(), compute0, '空いたのに経路を引き直した')

    def test_rejected_by_recoverable_fault_keeps_old_goal(self):
        n = self._blocked_toward_p1()
        self._faults(['LIDAR_LOST'])
        try:
            self.assertTrue(self._raw_select_pin(_PIN2_ID).success)
            res = self._raw_trigger('ui.goto', '{"kind":"PANEL"}')
            self.assertFalse(res.accepted)
            self.assertEqual(res.reject_reason_key, 'recoverable_fault_active')
        finally:
            self._faults([])
        self._assert_keeps_old_goal_until_clear(n)

    def test_rejected_by_unloaded_venue_keeps_old_goal(self):
        n = self._blocked_toward_p1()
        self._venue('UNLOADED')
        try:
            self.assertFalse(self._raw_select_pin(_PIN2_ID).success)
            res = self._raw_trigger('ui.goto', '{"kind":"HOME"}')
            self.assertFalse(res.accepted)
            self.assertEqual(res.reject_reason_key, 'venue_not_loaded')
        finally:
            self._venue('LOCALIZING')
        self._assert_keeps_old_goal_until_clear(n)

    def test_select_pin_without_goto_keeps_old_goal(self):
        n = self._blocked_toward_p1()
        self.assertTrue(self._raw_select_pin(_PIN2_ID).success)
        self._sleep(1.0)
        self._assert_keeps_old_goal_until_clear(n)

    # ── 遅れて届く前の行き先の返事 ───────────────────────
    def _stale_compute(self, stale_mode):
        """最初の計画が失敗して BLOCKED → 走り直しの計算が飛行中に行き先を替える。"""
        self._reset_to_home()
        with self._lock:
            self.compute_mode = 'fail'
            self.follow_mode = 'run'
            self.follow_goals.clear()
            self.states.clear()
        self.compute_path = None
        self.costmap_rects = []
        self.set_obstacle(None)
        self._enter_nav()
        self.assertTrue(self._wait_mode_state('PANEL_NAV', 'BLOCKED', timeout=15.0))
        self.assertTrue(self._raw_select_pin(_PIN2_ID).success)
        with self._lock:
            self.compute_mode = stale_mode
            self.compute_result_delay_s = 2.5
            c0 = self.compute_count
        self.assertTrue(self._wait_count(self._n_compute, c0 + 1, timeout=10.0))
        with self._lock:
            self.compute_mode = 'success'
            self.compute_result_delay_s = 0.0
        n = self._n_follow()
        self._goto('PANEL')
        self._assert_runs('PANEL_NAV', n, _P2, hold=4.0)

    def test_late_failed_compute_does_not_stop_new_move(self):
        self._stale_compute('fail')

    def test_late_successful_compute_is_not_followed(self):
        self._stale_compute('success')

    def test_late_blocked_event_of_old_goal_is_dropped(self):
        n = self._blocked_toward_p1()
        self.assertTrue(self._raw_select_pin(_PIN2_ID).success)
        self._goto('PANEL')
        self._assert_runs('PANEL_NAV', n, _P2, hold=0.5)
        # 入れ替えの前に venue が出した evt.blocked が、いま届いた形。
        ev = StateEvent()
        ev.event = 'evt.blocked'
        ev.source_node = 'venue_navigator'
        ev.arg_json = '{"reason": "compute_failed"}'
        self._assert_never_blocked_by(ev)

    # ── 受け付け待ちの残り再送（プローブ）を残さない ───────
    def _probe_in_flight(self):
        """p1 へ向かって塞がれ、空いて残り再送を出したが受け付けがまだ返らない状態。"""
        n = self._blocked_toward_p1()
        with self._lock:
            self.follow_accept_delay_s = 3.0
            r0 = self.follow_requests
        self.set_obstacle(None)
        self.assertTrue(
            self._wait_count(lambda: self.follow_requests, r0 + 1, timeout=10.0),
            '残り再送が出ない')
        with self._lock:
            self.follow_accept_delay_s = 0.0   # 次の依頼はすぐ受け付ける
        self.assertEqual(self._mode_state(), ('PANEL_NAV', 'BLOCKED'))
        return n

    def _assert_only_open(self, end):
        self._sleep(4.0)   # 遅れた受け付けと、その取り消しを待つ
        with self._lock:
            ends = list(self.open_ends)
        self.assertEqual(len(ends), 1, f'走っているゴール {ends}')
        self.assertAlmostEqual(ends[0][0], end[0], delta=0.05)
        self.assertAlmostEqual(ends[0][1], end[1], delta=0.05)
        self.assertEqual(self._mode_state(), ('PANEL_NAV', 'NAV'))

    def test_late_accept_of_old_goal_is_cancelled(self):
        self._probe_in_flight()
        self.assertTrue(self._raw_select_pin(_PIN2_ID).success)
        self._goto('PANEL')
        self._assert_only_open(_P2)

    def test_reroute_drops_probe_waiting_for_accept(self):
        self._probe_in_flight()
        self._reroute()
        self._assert_only_open(_P1)

    def test_late_blocked_event_before_reroute_is_dropped(self):
        n = self._blocked_toward_p1()
        self._sleep(5.5)   # 前の入れ替えの通番の期限を越える
        self.compute_path = [(0.0, 0.0), (0.0, 1.5), (3.0, 1.5), (3.0, 0.0)]
        self._reroute()
        self._assert_runs('PANEL_NAV', n, _P1, hold=0.5)
        # 引き直しの前に venue が出した evt.blocked が、いま届いた形。
        ev = StateEvent()
        ev.event = 'evt.blocked'
        ev.source_node = 'venue_navigator'
        ev.arg_json = '{"reason": "compute_failed"}'
        self._assert_never_blocked_by(ev)

    def _assert_never_blocked_by(self, ev):
        """ev を送ったあと一度も BLOCKED にならない。誤って落ちても走行中の
        追従を見た再確認が evt.unblocked ですぐ戻すので、履歴で見る。"""
        with self._lock:
            i = len(self.states)
        self.pub_event.publish(ev)
        self._sleep(1.5)
        self.assertNotIn(('PANEL_NAV', 'BLOCKED'), self._snap_states()[i:])
        self.assertEqual(self._mode_state(), ('PANEL_NAV', 'NAV'))

    # ── 同じ行き先・別の道を探す ─────────────────────────
    def _same_panel(self):
        self.assertTrue(self._raw_select_pin(_PIN_ID).success)
        self._goto('PANEL')

    def _reroute(self):
        self.assertTrue(self._raw_trigger('ui.reroute').accepted)

    def _assert_no_path_once(self, act, mode='PANEL_NAV'):
        compute0 = self._n_compute()
        with self._lock:
            self.states.clear()
        act()
        self.assertTrue(self._wait_count(self._n_compute, compute0 + 1, timeout=10.0),
                        '経路を引き直していない')
        self.assertTrue(self._wait_mode_state(mode, 'BLOCKED', timeout=10.0))
        self.assertTrue(self._wait_count(lambda: len(self._guides()), 1, timeout=5.0),
                        '別の道が無い案内が出ない')
        self._sleep(3.0)
        self.assertEqual(len(self._guides()), 1, '案内が繰り返し出た')

    def test_same_panel_is_reroute_and_guides_once(self):
        self._blocked_toward_p1()
        self._assert_no_path_once(self._same_panel)
        self.assertEqual(self.panel_goals[-1], _PIN_ID)

    def test_reroute_compute_failed_guides_once(self):
        self._blocked_toward_p1()
        with self._lock:
            self.compute_mode = 'fail'
        self._assert_no_path_once(self._reroute)

    def test_home_same_destination_and_guide(self):
        n = self._blocked_toward_p1()
        self._goto('HOME')
        self._assert_runs('HOME_NAV', n, _HOME, hold=0.5)
        self.set_obstacle((-1.2, -1.0, 100))
        self.assertTrue(self._wait_mode_state('HOME_NAV', 'BLOCKED', timeout=10.0))
        self.assertEqual(self._guides(), [], '走り出してから塞がれたのに案内が出た')
        self._sleep(2.5)
        self._assert_no_path_once(lambda: self._goto('HOME'), mode='HOME_NAV')

    def test_blocked_after_running_does_not_guide(self):
        n = self._blocked_toward_p1()
        self.compute_path = [(0.0, 0.0), (0.0, 1.5), (3.0, 1.5), (3.0, 0.0)]
        self._reroute()
        self._assert_runs('PANEL_NAV', n, _P1, hold=3.0)
        self.costmap_rects = [(-0.5, 0.5, 0.9, 1.1, 100)]
        self.set_obstacle(_BAND)
        self.assertTrue(self._wait_mode_state('PANEL_NAV', 'BLOCKED', timeout=10.0))
        self._sleep(1.0)
        self.assertEqual(self._guides(), [])
