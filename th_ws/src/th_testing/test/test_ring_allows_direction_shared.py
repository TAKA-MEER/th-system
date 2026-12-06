"""test_ring_allows_direction_shared.py — 8-g P8（§6.9）の向きの判定を 3 場で同じ表で縛る。

正本は DetailedDesign-measure.md §6.9。`th_measure/clearance_core`・
`th_state/guards`・`th_onsite/venue_nav_core` に同じ判定を置いているので、
3 つを同じ入力で突き合わせ、将来の食い違い（`>` の境界・`abs` の有無・
空のときの値）を検出する。ROS 不要（host pytest）。
"""
import math
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', 'th_measure'))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', 'th_onsite'))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', 'th_state'))

from th_measure.clearance_core import ring_allows_direction as _clearance_fn  # noqa: E402
from th_onsite.venue_nav_core import ring_allows_direction as _venue_fn  # noqa: E402
from th_state.guards import _ring_allows_direction as _guards_fn  # noqa: E402

_TABLE = [
    # (bearings, dir_rad, expected)
    ([], 0.0, True),
    ([], math.pi, True),
    ([0.0], 0.0, False),                    # 前の物は FORWARD を塞ぐ
    ([math.pi], 0.0, True),                 # 後ろの物は FORWARD を許す
    ([math.pi], math.pi, False),            # 後ろの物は BACKWARD を塞ぐ
    ([0.0], math.pi, True),
    ([math.pi / 2.0], 0.0, False),          # ちょうど 90° は妨げ（`>` 側だけ許す）
    ([-math.pi / 2.0], 0.0, False),
    ([math.pi / 2.0 + 0.01], 0.0, True),
    ([-math.pi / 2.0 - 0.01], 0.0, True),
    ([2.9], 0.0, True),                     # 約 166° の物は後ろ半分
    ([0.5], 0.0, False),
    ([math.pi, 0.0], 0.0, False),           # 1 つでも妨げれば False
    ([-math.pi], 0.0, True),                # -π と π は同じ向き（巻き戻し）
    ([3.0], -3.0, False),                   # -3 と 3 は近い向き（巻き戻し）
]


def test_all_three_agree_on_the_table():
    for bearings, direction, expected in _TABLE:
        for name, fn in (('clearance_core', _clearance_fn),
                         ('guards', _guards_fn),
                         ('venue_nav_core', _venue_fn)):
            got = fn(bearings, direction)
            assert got is expected, (
                f'{name}.ring_allows_direction({bearings}, {direction}) '
                f'= {got}、期待 {expected}')
