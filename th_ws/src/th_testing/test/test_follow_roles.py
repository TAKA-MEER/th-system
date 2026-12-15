"""
test_follow_roles.py — follow_roles（(モード, 状態) → 役割）の純コア試験（WP-TRANSIT-04 C）。

ROS2 なしで実行可能。縛るもの:
  - FOLLOW の写像は WP-TRANSIT-03 のまま（CONFIRM=confirm / RUN=run / PAUSE=pause /
    SELECT=none、そのほかは none）
  - TEACH_FOLLOW は §3.8 の表どおり（REC=run、CONFIRM_PAUSE=confirm、FINISH=hold、
    ROUTE_SEL・SAVING*・SAVED=none、存在しない TEACH_FOLLOW/RUN は none）
  - ロスト再判定の状態と、軌跡へ点を足す状態（PAUSE / CONFIRM_PAUSE）
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', 'th_planning'))

from th_planning.follow_roles import (adds_trail_points, follow_role,
                                      is_lost_recheck)  # noqa: E402


def test_follow_roles_unchanged():
    assert follow_role('FOLLOW', 'CONFIRM') == 'confirm'
    assert follow_role('FOLLOW', 'RUN') == 'run'
    assert follow_role('FOLLOW', 'PAUSE') == 'pause'
    assert follow_role('FOLLOW', 'SELECT') == 'none'
    assert follow_role('FOLLOW', 'NONE') == 'none'


def test_teach_follow_roles():
    assert follow_role('TEACH_FOLLOW', 'CONFIRM') == 'confirm'
    assert follow_role('TEACH_FOLLOW', 'REC') == 'run'
    assert follow_role('TEACH_FOLLOW', 'PAUSE') == 'pause'
    assert follow_role('TEACH_FOLLOW', 'CONFIRM_PAUSE') == 'confirm'
    assert follow_role('TEACH_FOLLOW', 'FINISH') == 'hold'
    for st in ('ROUTE_SEL', 'SAVING', 'SAVING_EXIT', 'SAVED'):
        assert follow_role('TEACH_FOLLOW', st) == 'none', st


def test_nonexistent_and_other_modes_are_none():
    # TEACH_FOLLOW/RUN は存在しない状態。そのまま黙る（none）こと。
    assert follow_role('TEACH_FOLLOW', 'RUN') == 'none'
    assert follow_role('TEACH_MANUAL', 'REC') == 'none'
    assert follow_role('MANUAL', 'RUN') == 'none'
    assert follow_role('PREP', 'MAPPING') == 'none'
    assert follow_role('ESTOP', 'NONE') == 'none'
    assert follow_role('', '') == 'none'


def test_lost_recheck_states():
    for st in ('REC', 'CONFIRM', 'CONFIRM_PAUSE'):
        assert is_lost_recheck('TEACH_FOLLOW', st), st
    # PAUSE は判定し直さない（居る間に何度も出さない）。
    assert not is_lost_recheck('TEACH_FOLLOW', 'PAUSE')
    assert not is_lost_recheck('FOLLOW', 'RUN')


def test_trail_add_states():
    assert adds_trail_points('FOLLOW', 'PAUSE')
    assert adds_trail_points('TEACH_FOLLOW', 'PAUSE')
    assert adds_trail_points('TEACH_FOLLOW', 'CONFIRM_PAUSE')
    assert not adds_trail_points('TEACH_FOLLOW', 'CONFIRM')
    assert not adds_trail_points('TEACH_FOLLOW', 'REC')
