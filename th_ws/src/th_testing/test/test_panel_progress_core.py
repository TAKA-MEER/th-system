"""
test_panel_progress_core.py — 着いた配電盤の記録と「次の配電盤」（Spec-webui §3.11。D126・D127）。
ROS 不要の純コア（th_onsite/panel_progress_core.py）。
"""
import os
import sys

import pytest

_HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(_HERE, '..', '..', 'th_onsite'))

from th_onsite.panel_progress_core import PanelProgress  # noqa: E402
from th_onsite.robot_pose_register_core import build_pin_from_robot_pose  # noqa: E402

HOME = ('home', 'HOME', 0.0, 0.0)
# 盤 p1..p5 は x = 10, 20, ... に並ぶ。
PANELS = [(f'p{i}', 'PANEL', 10.0 * i, 0.0) for i in range(1, 6)]
AWAY = (500.0, 500.0)


class Sim:
    """時刻を自分で進めながらコアへ入力する。"""

    def __init__(self, saved=None, date='2026-12-23', pins=None, map_id='m1',
                 open_map=True):
        self.core = PanelProgress(saved)
        self.t = 0.0
        self.core.on_date(date)
        self.core.on_pins(PANELS + [HOME] if pins is None else pins)
        if open_map:
            self.core.on_venue('LOCALIZING', map_id)
        self.core.on_mode('AT_HOME', 'IDLE_H')

    def pose(self, xy, seconds=2.0):
        """xy にじっとしている。"""
        for _ in range(int(seconds / 0.2) + 1):
            self.t += 0.2
            self.core.on_pose(self.t, xy)

    def move(self, xy):
        """xy を通る（止まらない）。"""
        self.t += 0.2
        self.core.on_pose(self.t, xy)

    def panel_xy(self, pid):
        return next((p[2], p[3]) for p in PANELS if p[0] == pid)

    def drive(self, pid):
        """「盤へ」で出発して着く（PANEL_NAV → ALIGN → AT_PANEL）。"""
        c = self.core
        c.on_panel_goal(pid)
        c.on_mode('PANEL_NAV', 'NAV')
        self.move(AWAY)
        self.move(self.panel_xy(pid))
        c.on_mode('PANEL_NAV', 'ALIGN')
        c.on_mode('AT_PANEL', 'IDLE_P')
        c.on_panel_goal('')
        self.pose(self.panel_xy(pid))

    def abort_toward(self, pid, at=AWAY):
        """「盤へ」で出発して途中で中断する。"""
        c = self.core
        c.on_panel_goal(pid)
        c.on_mode('PANEL_NAV', 'NAV')
        self.move(at)
        c.on_mode('AT_HOME', 'IDLE_H')
        c.on_panel_goal('')
        self.pose(at)

    def next(self):
        return self.core.next_dest()

    def visited(self):
        return self.core.snapshot()[0]


def departed(**kw):
    """待機場所から一度出発して、離れた所にいる（どの盤にも着いていない）。"""
    s = Sim(**kw)
    s.pose((0.0, 0.0))
    s.core.on_mode('HOME_NAV', 'NAV')
    s.core.on_mode('AT_HOME', 'IDLE_H')
    s.pose(AWAY)
    return s


# ── 表の各行 ─────────────────────────────────────────────
def test_row1_unknown_pose_is_first():
    s = Sim()
    s.drive('p2')
    s.core.on_pose(s.t + 0.2, None)
    assert s.next() == ('PANEL', 'p1')


def test_row1_no_record_is_first_even_near_a_panel():
    s = Sim()
    s.pose((20.1, 0.0))   # 開いたとき最初から盤の近くの値（古い位置）
    assert s.next() == ('PANEL', 'p1')
    assert s.visited() == []


def test_row2_on_home_is_first():
    s = Sim()
    s.drive('p3')
    s.core.on_mode('AT_HOME', 'IDLE_H')
    s.move((0.1, 0.0))
    assert s.next() == ('PANEL', 'p1')


def test_row3_at_panel_is_next_number():
    s = Sim()
    s.drive('p2')
    assert s.next() == ('PANEL', 'p3')


def test_row4_abort_before_any_arrival_keeps_heading_even_after_jog():
    s = Sim()
    s.pose((0.0, 0.0))
    s.abort_toward('p3')
    assert s.next() == ('PANEL', 'p3')
    s.pose((AWAY[0] + 2.0, AWAY[1]))
    assert s.next() == ('PANEL', 'p3')


def test_skip_then_continue_from_last():
    """1・2 のあと 3 を飛ばして 4 → 5。飛ばした盤には戻らない。"""
    s = Sim()
    s.drive('p1')
    s.drive('p2')
    s.drive('p4')
    assert s.next() == ('PANEL', 'p5')
    assert s.visited() == ['p1', 'p2', 'p4']
    s.core.on_mode('AT_HOME', 'IDLE_H')
    s.pose((30.0, 3.0))   # 手動で飛ばした 3 の近く（0.5 m より遠い）
    assert s.next() == ('PANEL', 'p5')


def test_abort_on_the_way_to_2_is_2():
    s = Sim()
    s.drive('p1')
    s.abort_toward('p2')
    assert s.next() == ('PANEL', 'p2')


def test_abort_toward_non_next_panel_keeps_heading():
    s = Sim()
    s.drive('p1')
    s.abort_toward('p4')
    assert s.next() == ('PANEL', 'p4')


def test_abort_right_at_departure_panel_is_next_of_that_panel():
    s = Sim()
    s.drive('p1')
    s.abort_toward('p4', at=(10.1, 0.0))
    assert s.next() == ('PANEL', 'p2')


def test_row5_return_home_interrupted_is_next_of_last():
    s = Sim()
    s.drive('p3')
    s.core.on_mode('HOME_NAV', 'NAV')
    s.move(AWAY)
    s.core.on_mode('AT_HOME', 'IDLE_H')
    s.pose(AWAY)
    assert s.next() == ('PANEL', 'p4')


def test_row5_summon_drops_heading():
    s = Sim()
    s.drive('p2')
    s.abort_toward('p5')
    s.core.on_mode('SUMMON', 'POINT')
    s.core.on_mode('SUMMON', 'NAV')
    s.move(AWAY)
    s.core.on_mode('AT_HOME', 'IDLE_H')
    s.pose(AWAY)
    assert s.next() == ('PANEL', 'p3')


def test_row5_no_arrival_yet_is_first():
    s = departed()
    assert s.next() == ('PANEL', 'p1')


def test_row6_after_last_panel_is_home():
    s = Sim()
    s.drive('p5')
    assert s.next() == ('HOME', 'home')


def test_row6_after_last_panel_without_home_pin():
    s = Sim(pins=PANELS)
    s.drive('p5')
    assert s.next() == ('HOME', '')


def test_no_panels():
    s = Sim(pins=[HOME])
    assert s.next() == ('', '')


# ── 2 周目 ──────────────────────────────────────────────
def test_second_round_starts_from_one_and_gray_stays():
    s = Sim()
    s.drive('p4')
    s.core.on_mode('HOME_NAV', 'NAV')
    s.move(AWAY)
    s.core.on_mode('HOME_NAV', 'ALIGN')
    s.core.on_mode('AT_HOME', 'IDLE_H')
    s.pose((0.05, 0.0))
    s.core.on_mode('HOME_NAV', 'NAV')   # もう一度出て途中で中断
    s.move(AWAY)
    s.core.on_mode('AT_HOME', 'IDLE_H')
    s.pose(AWAY)
    assert s.next() == ('PANEL', 'p1')
    assert s.visited() == ['p4']


def test_passing_home_while_moving_does_not_forget():
    s = Sim()
    s.drive('p3')
    s.core.on_mode('HOME_NAV', 'NAV')
    s.pose((0.1, 0.0))   # NAV 中は待機場所の上でも忘れない
    s.core.on_mode('AT_HOME', 'IDLE_H')
    s.move(AWAY)
    assert s.next() == ('PANEL', 'p4')


# ── 「着いた」の数え方 ───────────────────────────────────
@pytest.mark.parametrize('mode,state', [
    ('PANEL_NAV', 'NAV'), ('PANEL_NAV', 'ALIGN'), ('PANEL_NAV', 'BLOCKED'),
    ('PANEL_NAV', 'PAUSE'), ('HOME_NAV', 'NAV'), ('HOME_NAV', 'PAUSE'),
    ('SUMMON', 'POINT'), ('PREP', 'MAPPING'), ('REPLAY', 'READY'),
    ('TEACH_MANUAL', 'RECORD'), ('AUTO_MEASURE', 'WAIT'), ('MANUAL', 'RUN'),
    ('IDLE', 'NONE'),
])
def test_passing_or_stopping_by_a_panel_outside_count_modes(mode, state):
    s = departed()
    s.core.on_mode(mode, state)
    s.pose((20.1, 0.0), seconds=3.0)
    assert s.visited() == []


def test_passing_without_stopping_is_not_an_arrival():
    s = departed()
    for x in (18.0, 19.0, 19.7, 20.0, 20.3, 21.0, 22.0):
        s.move((x, 0.0))
    assert s.visited() == []


def test_stopping_shorter_than_one_second_is_not_an_arrival():
    s = departed()
    s.pose((20.1, 0.0), seconds=0.6)
    assert s.visited() == []


@pytest.mark.parametrize('mode,state', [
    ('AT_HOME', 'IDLE_H'), ('AT_HOME', 'PAUSE'), ('AT_PANEL', 'IDLE_P')])
def test_manual_or_summon_arrival(mode, state):
    s = departed()
    s.core.on_mode(mode, state)
    s.pose((20.3, 0.0))
    assert s.visited() == ['p2']
    assert s.next() == ('PANEL', 'p3')


def test_arrival_distance_boundary():
    s = departed()
    s.pose((20.55, 0.0))
    assert s.visited() == []


def test_manual_arrival_right_after_open_counts_after_moving_there():
    s = Sim()
    s.pose((0.0, 0.0))
    s.pose((20.1, 0.0))
    assert s.visited() == ['p2']
    assert s.next() == ('PANEL', 'p3')


def test_nav_arrival_counts_the_target_panel_even_if_far():
    s = Sim()
    s.core.on_panel_goal('p2')
    s.core.on_mode('PANEL_NAV', 'NAV')
    s.core.on_mode('PANEL_NAV', 'ALIGN')
    s.core.on_mode('AT_PANEL', 'IDLE_P')
    assert s.visited() == ['p2']


def test_abort_is_not_an_arrival():
    s = Sim()
    s.abort_toward('p2')
    assert s.visited() == []


def test_summon_to_at_panel_does_not_count_the_old_heading():
    s = Sim()
    s.abort_toward('p4')
    s.core.on_mode('SUMMON', 'NAV')
    s.core.on_mode('SUMMON', 'ALIGN')
    s.core.on_mode('AT_PANEL', 'IDLE_P')
    assert s.visited() == []


# ── 消す ────────────────────────────────────────────────
def _recorded():
    s = Sim()
    s.drive('p1')
    s.abort_toward('p3')
    return s


def _cleared(core):
    return (core.visited, core.last, core.heading) == (set(), None, None)


def test_date_change_clears_everything():
    s = _recorded()
    s.core.on_date('2026-12-23')
    assert s.visited() == ['p1']
    s.core.on_date('2026-12-24')
    assert _cleared(s.core)


def test_saved_from_yesterday_is_cleared():
    saved = _recorded().core.to_dict()
    s = Sim(saved=saved, date='2026-12-24')
    assert _cleared(s.core)


def test_another_map_clears_everything():
    s = _recorded()
    s.core.on_venue('UNLOADED', 'x')
    s.core.on_venue('LOCALIZING', 'm2')
    assert _cleared(s.core)


def test_same_map_reopen_and_restart_keep_records():
    saved = _recorded().core.to_dict()
    s = Sim(saved=saved, open_map=False)
    # 起動直後: 新しい乱数の id が UNLOADED / MAPPING で、教示で別の地図も同じ形で届く。
    for mode, iid in (('UNLOADED', 'rnd'), ('MAPPING', 'teach'), ('UNLOADED', ''),
                      ('LOCALIZING', ''), ('UNLOADED', 'rnd')):
        s.core.on_venue(mode, iid)
    s.core.on_venue('LOCALIZING', 'm1')
    assert s.visited() == ['p1']
    assert s.core.heading == 'p3'
    # 出発する前でも、記録があれば続き（2026-12-23）。
    s.pose(AWAY)
    assert s.next() == ('PANEL', 'p3')


def test_reopen_continues_from_heading():
    s = _recorded()
    s.core.on_venue('UNLOADED', 'm1')
    s.core.on_venue('LOCALIZING', 'm1')
    s.pose(AWAY)
    assert s.next() == ('PANEL', 'p3')


@pytest.mark.parametrize('saved,expected', [
    ({'last': 'p2'}, 'p3'),                    # 最後に着いた盤だけ → その次
    ({'heading': 'p4'}, 'p4'),                 # 向かっていた盤だけ → その盤
    ({'last': 'p2', 'heading': 'p4'}, 'p4'),
    ({'visited': ['p2']}, 'p1'),               # 待機場所で忘れたあと（灰色だけ）
    ({}, 'p1'),
])
def test_restart_before_departing_continues_from_the_record(saved, expected):
    s = Sim(saved=dict(saved, date='2026-12-23', map_instance_id='m1',
                       order=[p[0] for p in PANELS]))
    s.pose(AWAY)
    assert s.next() == ('PANEL', expected)


def test_restart_with_record_and_unknown_pose_is_first():
    s = Sim(saved=_recorded().core.to_dict())
    s.core.on_pose(1.0, None)
    assert s.next() == ('PANEL', 'p1')


@pytest.mark.parametrize('kw', [{'date': '2026-12-24'}, {'map_id': 'm2'}])
def test_restart_next_day_or_another_map_is_first(kw):
    s = Sim(saved=_recorded().core.to_dict(), **kw)
    s.pose(AWAY)
    assert s.next() == ('PANEL', 'p1')


def test_restart_after_arriving_home_is_first():
    s = _recorded()
    s.core.on_mode('HOME_NAV', 'NAV')
    s.core.on_mode('AT_HOME', 'IDLE_H')
    s.pose((0.0, 0.0))
    s2 = Sim(saved=s.core.to_dict())
    s2.pose(AWAY)
    assert s2.next() == ('PANEL', 'p1')
    assert s2.visited() == ['p1']


# ── 順番の変更・削除 ────────────────────────────────────
def _order(*ids):
    by = {p[0]: p for p in PANELS}
    return [by[i] for i in ids] + [HOME]


def test_reorder_counts_the_current_order():
    s = Sim()
    s.drive('p2')
    s.core.on_pins(_order('p2', 'p5', 'p1', 'p3', 'p4'))
    assert s.next() == ('PANEL', 'p5')
    assert s.visited() == ['p2']


def test_delete_last_goes_to_the_one_after_it_in_the_old_order():
    s = Sim()
    s.drive('p1')
    s.drive('p3')
    s.core.on_pins(_order('p1', 'p2', 'p4', 'p5'))
    assert s.next() == ('PANEL', 'p4')
    assert s.visited() == ['p1']


def test_delete_last_first_panel():
    s = Sim()
    s.drive('p1')
    s.core.on_pins(_order('p2', 'p3'))
    assert s.next() == ('PANEL', 'p2')


def test_delete_last_final_panel_goes_home():
    s = Sim()
    s.drive('p5')
    s.core.on_pins(_order('p1', 'p2', 'p3', 'p4'))
    assert s.next() == ('HOME', 'home')


def test_delete_heading():
    s = Sim()
    s.drive('p1')
    s.abort_toward('p4')
    s.core.on_pins(_order('p1', 'p2', 'p3', 'p5'))
    assert s.next() == ('PANEL', 'p2')


def test_reused_id_does_not_start_gray():
    s = Sim()
    s.drive('p5')
    s.core.on_pins(_order('p1', 'p2', 'p3', 'p4'))
    s.core.on_pins(_order('p1', 'p2', 'p3', 'p4', 'p5'))
    assert s.visited() == []


def test_new_panel_id_is_not_reused_while_in_use():
    pins = [{'id': 'panel_2', 'kind': 'PANEL'}, {'id': 'panel_3', 'kind': 'PANEL'}]
    assert build_pin_from_robot_pose('PANEL', 0, 0, 0, pins)['id'] == 'panel_4'


def test_broken_saved_values_start_empty():
    core = PanelProgress({'visited': 'p1', 'last': 3, 'order': None})
    assert core.to_dict()['visited'] == []
    assert core.last is None
    assert PanelProgress([1, 2]).to_dict()['visited'] == []


@pytest.mark.parametrize('travel', ['PANEL_NAV', 'HOME_NAV'])
def test_abort_beside_a_panel_passed_on_the_way_does_not_count(travel):
    """途中で通りかかった盤の横で中断しても、その盤に着いたことにしない。"""
    s = departed()
    s.core.on_mode(travel, 'NAV')
    s.core.on_panel_goal('p3' if travel == 'PANEL_NAV' else '')
    near = (PANELS[1][2] + 0.1, PANELS[1][3])
    s.pose(near)
    s.core.on_mode(travel, 'PAUSE')
    s.pose(near)
    s.core.on_mode('AT_HOME', 'IDLE_H')
    s.pose(near)
    assert s.core.snapshot()[0] == []
    # いったん離れて、手で来て止まれば数える。
    s.pose(AWAY)
    s.pose(near)
    assert s.core.snapshot()[0] == [PANELS[1][0]]



def test_at_panel_without_panel_nav_does_not_count():
    """中断して残った行き先は、PANEL_NAV を通らない AT_PANEL では着いた扱いにしない。"""
    s = departed()
    s.abort_toward('p1')
    s.core.on_mode('AT_PANEL', 'IDLE_P')
    assert s.visited() == []


def test_panel_closer_than_home_is_not_on_home():
    """待機場所と盤が 0.5 m 未満で並び、機体が盤に近ければ待機場所の上とみなさない。"""
    s = Sim(pins=PANELS + [('home', 'HOME', 10.4, 0.0)])
    s.pose(AWAY)
    s.pose((10.1, 0.0))
    assert s.visited() == ['p1']
    assert s.next() == ('PANEL', 'p2')


def _go_and_abort_without_new_goal(s):
    """行き先は受信済みのまま、出発して途中で中断する。"""
    s.core.on_mode('PANEL_NAV', 'NAV')
    s.move(AWAY)
    s.core.on_mode('AT_HOME', 'IDLE_H')
    s.core.on_panel_goal('')
    s.pose(AWAY)


def test_goal_received_before_mode_is_kept_on_home():
    """待機場所で、行き先がモードより先に届いても忘れない。"""
    s = departed()
    s.pose((0.0, 0.0))
    s.core.on_panel_goal('p3')
    s.pose((0.0, 0.0))
    _go_and_abort_without_new_goal(s)
    assert s.next() == ('PANEL', 'p3')


def test_goal_received_before_mode_is_kept_in_front_of_panel():
    """着いた盤の前で、行き先がモードより先に届いても忘れない。"""
    s = departed()
    s.pose(s.panel_xy('p1'))
    assert s.visited() == ['p1']
    s.core.on_panel_goal('p3')
    s.pose(s.panel_xy('p1'))
    _go_and_abort_without_new_goal(s)
    assert s.next() == ('PANEL', 'p3')


# ── 会場地図を待機場所で開く（2026-12-23） ────────────────
HOME_XY = (0.0, 0.0)


def _reopened(last='p2', heading='', first_xy=HOME_XY):
    """記録を残して制御系が起き直り、会場地図を開いた（機体は first_xy）。"""
    s = Sim(saved={'visited': ['p1', 'p2'], 'last': last, 'heading': heading,
                   'date': '2026-12-23', 'map_instance_id': 'm1',
                   'order': [p[0] for p in PANELS]})
    s.pose(first_xy, seconds=3.0)
    return s


def test_home_at_open_keeps_the_record():
    s = _reopened()
    assert (s.core.last, s.next()) == ('p2', ('PANEL', 'p3'))


def test_home_at_open_keeps_the_heading():
    s = _reopened(heading='p4')
    assert (s.core.heading, s.next()) == ('p4', ('PANEL', 'p4'))


def test_home_at_open_without_record_is_first():
    s = _reopened(last='')
    assert s.next() == ('PANEL', 'p1')


def test_home_at_open_after_the_last_panel_is_first_not_home():
    s = _reopened(last='p5')
    assert s.next() == ('PANEL', 'p1')
    s.move(AWAY)   # 離れれば、いつもどおり次の行き先は待機場所
    assert s.next() == ('HOME', 'home')


def test_home_at_open_after_the_last_panel_keeps_heading():
    s = _reopened(last='p5', heading='p3')
    assert s.next() == ('PANEL', 'p3')


@pytest.mark.parametrize('away', [(0.5, 0.0), AWAY])
def test_leaving_home_and_coming_back_forgets(away):
    s = _reopened()
    s.move(away)
    s.pose(HOME_XY)
    assert (s.core.last, s.core.heading) == (None, None)
    assert s.next() == ('PANEL', 'p1')
    assert s.visited() == ['p1', 'p2']   # 灰色は残す


def test_moving_less_than_half_a_meter_is_not_leaving():
    s = _reopened()
    s.move((0.45, 0.0))
    s.pose(HOME_XY)
    assert (s.core.last, s.next()) == ('p2', ('PANEL', 'p3'))


def test_pose_known_late_counts_as_home_at_open():
    s = Sim(saved=_reopened().core.to_dict())
    s.core.on_pose(0.1, None)
    s.core.on_pose(0.2, None)
    s.pose(HOME_XY, seconds=3.0)
    assert (s.core.last, s.next()) == ('p2', ('PANEL', 'p3'))


def test_map_opened_away_then_arriving_home_forgets():
    s = _reopened(first_xy=AWAY)
    assert s.next() == ('PANEL', 'p3')
    s.pose(HOME_XY)
    assert (s.core.last, s.next()) == (None, ('PANEL', 'p1'))


def test_reopening_the_map_at_home_is_home_at_open_again():
    s = _reopened(first_xy=AWAY)
    s.core.on_venue('UNLOADED', 'm1')
    s.core.on_venue('LOCALIZING', 'm1')
    s.pose(HOME_XY, seconds=3.0)
    assert (s.core.last, s.next()) == ('p2', ('PANEL', 'p3'))


def test_goal_chosen_at_home_at_open_is_kept():
    s = _reopened(last='')
    s.core.on_panel_goal('p3')
    s.pose(HOME_XY)
    assert s.next() == ('PANEL', 'p3')
    _go_and_abort_without_new_goal(s)
    assert s.next() == ('PANEL', 'p3')


def test_resume_venue_map_keeps_the_record():
    """「続きから再開」（起動し直し → 同じ会場地図で地図作成 → 開く）で記録は消えない。"""
    s = Sim()
    s.drive('p2')
    s.core.on_venue('UNLOADED', 'blank-after-restart')
    s.core.on_venue('MAPPING', 'm1')
    s.core.on_venue('LOCALIZING', 'm1')
    assert s.visited() == ['p2']


# ── D136: 盤への経路が塞がれて待つ間は、向かっていた盤の次 ─────────
def _blocked_toward(pid, **kw):
    s = Sim(**kw)
    s.pose(AWAY)
    s.core.on_panel_goal(pid)
    s.core.on_mode('PANEL_NAV', 'NAV')
    s.move(AWAY)
    s.core.on_mode('PANEL_NAV', 'BLOCKED')
    return s


def test_blocked_offers_the_panel_after_the_heading():
    s = _blocked_toward('p2')
    assert s.next() == ('PANEL', 'p3')
    s.pose(AWAY)
    assert s.next() == ('PANEL', 'p3')
    assert s.visited() == []   # 塞がれた盤は着いたと数えない


@pytest.mark.parametrize('after', [('PANEL_NAV', 'PAUSE'), ('PANEL_NAV', 'NAV')])
def test_pause_or_resume_returns_to_the_heading(after):
    s = _blocked_toward('p2')
    s.core.on_mode(*after)
    assert s.next() == ('PANEL', 'p2')


def test_blocked_at_the_last_panel_offers_home():
    assert _blocked_toward('p5').next() == ('HOME', 'home')


def test_blocked_near_home_still_skips_to_the_next_panel():
    s = _blocked_toward('p2')
    s.move((0.0, 0.0))   # 出発してすぐ（待機場所の上）で塞がれた
    s.core._home_from_open = False
    assert s.next() == ('PANEL', 'p3')


def test_other_blocked_modes_do_not_skip():
    s = _blocked_toward('p2')
    s.core.on_mode('SUMMON', 'BLOCKED')
    s.core.heading = 'p2'
    assert s.next() == ('PANEL', 'p2')
