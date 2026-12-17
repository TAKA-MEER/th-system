"""pin_clearance_core の純ロジックテスト（ROS2 不要）"""
import math
import os
import sys

sys.path.insert(0, os.path.join(
    os.path.dirname(__file__), '..', '..', 'th_onsite'))

from th_onsite.pin_clearance_core import (  # noqa: E402
    cell_occupied, clearance_verdict, nearest_lethal_distance, retreat_helps,
    retreat_pose)


def _grid(w, h, occupied_cells):
    """occupied_cells: (i, j) の集合を 100 に、それ以外 0。"""
    g = [0] * (w * h)
    for (i, j) in occupied_cells:
        g[j * w + i] = 100
    return g


class TestNearestLethalDistance:
    # 10x10 セル・resolution 0.1m・origin (0,0) → world 0..1m
    W = H = 10
    RES = 0.1

    def test_wall_adjacent(self):
        # (5,5) が占有。点 (0.55, 0.5)=セル中心 → 距離 0
        g = _grid(self.W, self.H, {(5, 5)})
        d = nearest_lethal_distance(g, self.W, self.H, self.RES, 0, 0,
                                    0.55, 0.55, 0.5)
        assert d < 0.05

    def test_wall_0p3_away(self):
        # (8,5) 占有。点 (0.55, 0.55) から x 方向に 3 セル ≈ 0.3m
        g = _grid(self.W, self.H, {(8, 5)})
        d = nearest_lethal_distance(g, self.W, self.H, self.RES, 0, 0,
                                    0.55, 0.55, 0.6)
        assert 0.25 < d < 0.35

    def test_no_wall_in_range(self):
        g = _grid(self.W, self.H, {(9, 9)})
        d = nearest_lethal_distance(g, self.W, self.H, self.RES, 0, 0,
                                    0.15, 0.15, 0.3)
        assert d == float('inf')

    def test_empty_grid(self):
        assert nearest_lethal_distance([], 0, 0, 0.1, 0, 0, 0, 0, 1.0) == float('inf')

    def test_unknown_cells_ignored(self):
        g = [-1] * (self.W * self.H)
        assert nearest_lethal_distance(g, self.W, self.H, self.RES, 0, 0,
                                       0.5, 0.5, 1.0) == float('inf')


class TestClearanceVerdict:
    def test_ok(self):
        assert clearance_verdict(0.5, 0.45) == 'ok'
        assert clearance_verdict(0.45, 0.45) == 'ok'

    def test_warn(self):
        assert clearance_verdict(0.26, 0.45) == 'warn'
        assert clearance_verdict(0.0, 0.45) == 'warn'


class TestRetreatPose:
    def test_retreat_along_neg_yaw(self):
        # yaw=0（+x を向いている）→ -x 方向へ退避
        x2, y2 = retreat_pose(3.0, -3.0, 0.0, 0.25)
        assert math.isclose(x2, 2.75)
        assert math.isclose(y2, -3.0)

    def test_retreat_yaw_90(self):
        # yaw=pi/2（+y を向いている）→ -y 方向へ退避
        x2, y2 = retreat_pose(3.0, -3.0, math.pi / 2, 0.25)
        assert math.isclose(x2, 3.0, abs_tol=1e-9)
        assert math.isclose(y2, -3.25)


class TestRetreatHelps:
    # #74: 退避で離れるか。min 0.45m・1マス 0.05m。
    def test_reaches_minimum(self):
        # 正面の壁へ下がる: 0.22 → 0.52（min 以上）
        assert retreat_helps(0.22, 0.52, 0.45, 0.05) is True

    def test_parallel_to_wall_does_not_help(self):
        # 壁と平行: 0.22 → 0.22（増えない）
        assert retreat_helps(0.22, 0.22, 0.45, 0.05) is False

    def test_wall_behind_does_not_help(self):
        # 後ろにも壁: 0.22 → 0.10（近い方に寄る）
        assert retreat_helps(0.22, 0.10, 0.45, 0.05) is False

    def test_one_cell_gain_is_enough(self):
        # 届かないが、ちょうど 1 マス増えた。
        assert retreat_helps(0.20, 0.25, 0.45, 0.05) is True

    def test_less_than_one_cell_gain_is_not_enough(self):
        assert retreat_helps(0.20, 0.249, 0.45, 0.05) is False

    def test_boundary_float_error(self):
        # 0.1+0.2 のような誤差でも境界（min / 1マス）が揺れない。
        assert retreat_helps(0.20, 0.45, 0.45, 0.05) is True
        assert retreat_helps(0.0, 0.3 - 0.25, 0.45, 0.05) is True

    def test_no_wall_found_is_ok(self):
        # 計測不能（inf）は min 以上として扱う。
        assert retreat_helps(0.2, float('inf'), 0.45, 0.05) is True


class TestCellOccupied:
    # 10x10 セル・resolution 0.1m・origin (0,0) → world 0..1m
    W = H = 10
    RES = 0.1

    def test_occupied_cell_center(self):
        g = _grid(self.W, self.H, {(5, 5)})
        assert cell_occupied(g, self.W, self.H, self.RES, 0, 0,
                             0.55, 0.55) is True

    def test_empty_adjacent_cell(self):
        g = _grid(self.W, self.H, {(5, 5)})
        assert cell_occupied(g, self.W, self.H, self.RES, 0, 0,
                             0.45, 0.55) is False

    def test_out_of_bounds(self):
        g = _grid(self.W, self.H, {(5, 5)})
        assert cell_occupied(g, self.W, self.H, self.RES, 0, 0,
                             1.5, 1.5) is False

    def test_empty_grid(self):
        assert cell_occupied([], 0, 0, 0.1, 0, 0, 0, 0) is False
