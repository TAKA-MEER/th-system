"""pin_clearance_core の純ロジックテスト（ROS2 不要）"""
import math
import os
import sys

sys.path.insert(0, os.path.join(
    os.path.dirname(__file__), '..', '..', 'th_onsite'))

from th_onsite.pin_clearance_core import (  # noqa: E402
    cell_occupied, clearance_verdict, nearest_lethal_distance, retreat_helps,
    retreat_pose, retreat_search_pose)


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


class TestRetreatSearch:
    W = H = 40
    RES = 0.05

    def _wall_grid(self, wall_from=18, extra=()):
        g = [0] * (self.W * self.H)
        for j in range(self.H):
            for i in range(wall_from, self.W):
                g[j * self.W + i] = 100
        for (i, j) in extra:
            g[j * self.W + i] = 100
        return g

    def test_reaches_panel_clearance_in_one_retreat(self):
        # 壁中心 0.925 から 0.325（0.6m）・盤基準 0.81: 後ろへ下がって届く
        g = self._wall_grid()
        rx, ry, d = retreat_search_pose(g, self.W, self.H, self.RES, 0, 0,
                                        0.325, 0.5, 0.0, 0.81, 1.0, 1.2)
        assert d >= 0.81
        assert rx < 0.325
        # 丸めた保存位置でも届く（再判定で warn にならない）
        assert clearance_verdict(d, 0.81) == 'ok'

    def test_home_clearance_is_045_not_panel(self):
        g = self._wall_grid()
        rx, ry, d = retreat_search_pose(g, self.W, self.H, self.RES, 0, 0,
                                        0.7, 0.5, 0.0, 0.45, 1.0, 1.2)
        assert d >= 0.45 and rx <= 0.475 + 1e-9

    def test_does_not_cross_thin_wall_behind(self):
        # 後ろに 1 マス幅の壁列（i=8）。越えて奥へ戻らない。
        extra = [(8, j) for j in range(self.H)]
        g = self._wall_grid(extra=extra)
        rx, ry, d = retreat_search_pose(g, self.W, self.H, self.RES, 0, 0,
                                        0.7, 0.5, 0.0, 0.45, 1.0, 1.2)
        assert rx > 0.45, f'薄い壁を越えた退避位置 {rx}'

    def test_unknown_and_outside_truncate(self):
        g = self._wall_grid()
        for j in range(self.H):
            g[j * self.W + 12] = -1  # x=0.6..0.65 未知列
        rx, ry, d = retreat_search_pose(g, self.W, self.H, self.RES, 0, 0,
                                        0.7, 0.5, 0.0, 0.81, 1.0, 1.2)
        assert rx >= 0.65

    def test_max_retreat_best_position(self):
        g = self._wall_grid()
        rx, ry, d = retreat_search_pose(g, self.W, self.H, self.RES, 0, 0,
                                        0.7, 0.5, math.pi / 2, 0.81, 0.5, 1.2)
        # 壁と平行: 距離は増えない。最も近い候補（最初の半マス）が返る
        assert rx == 0.7 and ry < 0.5

    def test_retreat_from_003m_facing_wall_reaches_081(self):
        # 目の前の壁に張りついた開始位置（最近距離 0.03m）から正対で下がる:
        # 距離が増えている間は打ち切り条件の対象外で、0.81m まで下がれる。
        g = self._wall_grid()
        rx, ry, d = retreat_search_pose(g, self.W, self.H, self.RES, 0, 0,
                                        0.895, 0.5, 0.0, 0.81, 1.0, 1.2)
        assert d >= 0.81
        assert rx <= 0.115 + 1e-9

    def test_diagonal_corner_wall_never_crossed(self):
        # マスが角だけで接する斜め1マス壁（i==j）に対して斜め後ろへ下がる。
        # 半マスごとの点がoccupiedセルに入らなくても壁の向こうへ抜けない:
        # 候補の最近距離が前回より小さく0.75マス未満になったら打ち切る（#33追加）。
        W = H = 60
        RES = 0.05
        g = [0] * (W * H)
        for i in range(W):
            g[i * W + i] = 100
        # (yaw, 開始位置の基点, ずらす向き) — yaw ±45°/±135° の4方向。
        # 200通りは基点から0.005mずつずらす。壁は直線 y=x (セル中心) で
        # 判定は符号 (x-y) の反転 = 壁の向こう側へ抜けたこと。
        cases = [
            (-math.pi / 4, (1.55, 1.0), (1.0, 0.0)),    # 後ろは北西。南東側から直線壁を横切る
            (3 * math.pi / 4, (1.0, 1.55), (0.0, 1.0)),  # 後ろは南東。北西側から横切る
            (math.pi / 4, (2.0, 1.0), (0.0, 1.0)),       # 後ろは南西。壁と平行
            (-3 * math.pi / 4, (1.0, 2.0), (1.0, 0.0)),  # 後ろは北東。壁と平行
        ]
        for yaw, (bx, by), (dx, dy) in cases:
            for k in range(200):
                x = bx + dx * 0.005 * k
                y = by + dy * 0.005 * k
                rx, ry, d = retreat_search_pose(g, W, H, RES, 0, 0,
                                                x, y, yaw, 0.81, 1.0, 1.2)
                assert (rx - ry) * (x - y) >= 0, (
                    f'yaw={yaw:.4f} k={k} start=({x},{y}) -> ({rx},{ry}) '
                    f'壁の向こうへ抜けた')

    def test_registry_search_radius_exceeds_both_thresholds(self):
        import yaml
        root = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..', '..'))
        reg = os.path.join(root, 'th_ws', 'src', 'th_params', 'config', 'registry.yaml')
        rows = {r['name']: r['value'] for r in yaml.safe_load(open(reg))}
        assert rows['pin_clearance_search_r_m'] > rows['pin_min_clearance_panel_m']
        assert rows['pin_clearance_search_r_m'] > rows['pin_min_clearance_m']
        assert rows['pin_min_clearance_panel_m'] == 0.81
        assert 'pin_retreat_m' not in rows and rows['pin_retreat_max_m'] == 1.0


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
