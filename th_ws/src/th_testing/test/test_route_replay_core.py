"""
test_route_replay_core.py
==========================
教示経路再生コア (route_replay_core) の単体テスト。

ROS2 なし・純粋 Python で実行可能。
pytest で実行: python3 -m pytest test/test_route_replay_core.py -v
"""

import math
import random
import sys
import os
import pytest

# ── パスを通す（colcon build 前にも直接 pytest できるように）
sys.path.insert(0, os.path.join(
    os.path.dirname(__file__), '..', 'th_planning'))
sys.path.insert(0, os.path.join(
    os.path.dirname(__file__),
    '..', '..', 'th_planning', 'th_planning'))

import ast

from route_replay_core import (
    cumulative_lengths, remaining_distance, follow_step,
    ReplayParams, ReplayCommand,
    reverse_points, rotate_toward, pure_pursuit, advance_index, normalize_angle,
    align_path_to_current, ramp_toward, scale_replay_params,
    cross_track_error, select_resume_index,
)

REPLAY_RUNNER = os.path.abspath(os.path.join(
    os.path.dirname(__file__), '..', '..', 'th_planning', 'scripts',
    'replay_runner.py'))


def test_ramp_toward_clamps_step_and_reaches_target():
    assert ramp_toward(0.0, 1.0, 0.2) == pytest.approx(0.2)      # 上げ: max_step まで
    assert ramp_toward(1.0, 0.0, 0.3) == pytest.approx(0.7)      # 下げ: max_step まで
    assert ramp_toward(0.05, 0.0, 0.2) == pytest.approx(0.0)     # 近ければ target ちょうど
    assert ramp_toward(-0.5, 0.5, 100) == pytest.approx(0.5)     # step 十分なら一発
    assert ramp_toward(0.3, 0.9, 0.0) == pytest.approx(0.9)      # max_step<=0 は即 target


def test_reverse_points_reverses_and_rotates_yaw():
    pts = [(0.0, 0.0, 0.0), (1.0, 0.0, math.pi / 2), (2.0, 1.0, math.pi)]
    rev = reverse_points(pts)
    assert len(rev) == 3
    assert rev[0][0] == pytest.approx(2.0) and rev[0][1] == pytest.approx(1.0)
    assert rev[0][2] == pytest.approx(0.0)
    assert rev[1][0] == pytest.approx(1.0) and rev[1][1] == pytest.approx(0.0)
    assert rev[1][2] == pytest.approx(-math.pi / 2)  # yaw pi/2 -> 3pi/2 -> -pi/2
    assert rev[2] == (0.0, 0.0, math.pi)             # yaw 0 -> pi


def test_rotate_toward_sign_and_done():
    params = ReplayParams(max_yaw_rate_rps=0.8, yaw_tol_rad=0.10)
    # 現在 yaw 0 → 目標 pi/2 → 正(+)方向に最大旋回
    w, done = rotate_toward(0.0, math.pi / 2, params)
    assert not done
    assert w == pytest.approx(0.8)
    # 誤差 tol 以内 → done=True, w=0
    w2, done2 = rotate_toward(0.0, 0.05, params)
    assert done2
    assert w2 == pytest.approx(0.0)


def test_pure_pursuit_turns_back_toward_path():
    params = ReplayParams(lookahead_m=0.5, cruise_speed_mps=0.25,
                          max_yaw_rate_rps=0.8)
    # 直線経路 x 軸 (0,0)->(10,0)。ロボットは y=+1 (左にずれ) yaw=0 (経路に平行)
    robot = (0.0, 1.0, 0.0)
    points = [(float(i), 0.0, 0.0) for i in range(0, 11)]
    cmd = pure_pursuit(robot, points, params)
    # 左にずれてる→右(負 w)へ戻る向き
    assert cmd.w < 0.0
    assert not cmd.arrived


def test_pure_pursuit_straight_w_zero():
    params = ReplayParams(lookahead_m=0.5, cruise_speed_mps=0.25,
                          max_yaw_rate_rps=0.8)
    # 経路正上、真直ぐ向いている
    robot = (0.0, 0.0, 0.0)
    points = [(float(i), 0.0, 0.0) for i in range(0, 11)]
    cmd = pure_pursuit(robot, points, params)
    assert cmd.w == pytest.approx(0.0, abs=1e-6)
    assert cmd.v == pytest.approx(params.cruise_speed_mps)


def test_pure_pursuit_arrives_near_end():
    params = ReplayParams(lookahead_m=0.4, arrive_dist_m=0.2)
    # 最終点 (1,0)。ロボットが (0.9, 0) で最終点まで 0.1 <= 0.2 → 到着
    robot = (0.9, 0.0, 0.0)
    points = [(0.0, 0.0, 0.0), (1.0, 0.0, 0.0)]
    cmd = pure_pursuit(robot, points, params)
    assert cmd.arrived
    assert cmd.v == pytest.approx(0.0)
    assert cmd.w == pytest.approx(0.0)
    assert cmd.target_index == 1


def test_pure_pursuit_not_arrived_mid_path():
    params = ReplayParams(lookahead_m=0.4, arrive_dist_m=0.2)
    robot = (0.0, 0.0, 0.0)
    points = [(float(i), 0.0, 0.0) for i in range(0, 11)]
    cmd = pure_pursuit(robot, points, params)
    assert not cmd.arrived


def test_from_index_monotonic_increases_target():
    params = ReplayParams(lookahead_m=0.4)
    points = [(float(i), 0.0, 0.0) for i in range(0, 11)]
    robot = (0.0, 0.0, 0.0)
    c1 = pure_pursuit(robot, points, params, from_index=0)
    c2 = pure_pursuit(robot, points, params, from_index=4)
    c3 = pure_pursuit(robot, points, params, from_index=8)
    assert c1.target_index <= c2.target_index <= c3.target_index


def test_advance_index_moves_past_passed_points():
    params = ReplayParams(arrive_dist_m=0.2)
    points = [(float(i), 0.0, 0.0) for i in range(0, 11)]  # 1m 間隔
    # ロボットが x=4.5 → セグメント 0-1..3-4 の足を越えている → index 4
    assert advance_index((4.5, 0.0, 0.0), points, 0, params) == 4
    # 進んだ index からさらに前進
    assert advance_index((7.2, 0.0, 0.0), points, 4, params) == 7
    # まだ最初のセグメント上 → 進まない
    assert advance_index((0.1, 0.0, 0.0), points, 0, params) == 0
    # index は後退しない
    assert advance_index((1.0, 0.0, 0.0), points, 5, params) == 5
    # 空・単一点で落ちない
    assert advance_index((0.0, 0.0, 0.0), [], 0, params) == 0
    assert advance_index((0.0, 0.0, 0.0), [(0.0, 0.0, 0.0)], 0, params) == 0


def test_advance_index_captures_near_next_point():
    # 密な点列（~0.1m 間隔）。arrive_dist_m 0.2 以内の次点は通過扱いで飛ばす
    params = ReplayParams(arrive_dist_m=0.2)
    points = [(0.1 * i, 0.0, 0.0) for i in range(0, 30)]
    # ロボットが x=1.0 付近 → 次点(index+1)が 0.2 以内の間ずっと進む
    idx = advance_index((1.0, 0.0, 0.0), points, 0, params)
    assert 8 <= idx <= 12   # 1.0m 近傍の点まで進む


def test_pure_pursuit_skips_points_behind_robot():
    # ロボットが経路の途中(x=5)で +x を向いている。from_index が古く 0 のままでも
    # 背後(x<5)の点は目標に選ばず、前方の点を選ぶ（U ターン固着の防止）。
    params = ReplayParams(lookahead_m=0.4, arrive_dist_m=0.2)
    points = [(float(i), 0.0, 0.0) for i in range(0, 11)]
    cmd = pure_pursuit((5.0, 0.0, 0.0), points, params, from_index=0)
    assert cmd.target_index >= 5
    assert not cmd.arrived
    assert cmd.v > 0.0
    assert abs(cmd.w) < 1e-6           # まっすぐ前方 → 旋回なし


def test_pure_pursuit_arrived_when_from_index_at_last():
    params = ReplayParams(lookahead_m=0.4, arrive_dist_m=0.2)
    points = [(float(i), 0.0, 0.0) for i in range(0, 11)]
    # 最終点まで距離があっても from_index が末尾なら到着扱い（過走の吸収）
    cmd = pure_pursuit((9.5, 0.0, 0.0), points, params, from_index=10)
    assert cmd.arrived


def _simulate_replay(points, start_pose, params, *, dt=0.05, max_ticks=4000):
    """pure_pursuit + advance_index を単純なユニサイクルモデルで多ティック回す。
    返り値: (arrived, final_from_index, min_v, total_abs_yaw_change)"""
    x, y, yaw = start_pose
    from_index = 0
    min_v = float('inf')
    total_dyaw = 0.0
    prev_yaw = yaw
    for _ in range(max_ticks):
        from_index = advance_index((x, y, yaw), points, from_index, params)
        cmd = pure_pursuit((x, y, yaw), points, params, from_index)
        if cmd.arrived:
            return True, from_index, min_v, total_dyaw
        min_v = min(min_v, cmd.v)
        x += cmd.v * math.cos(yaw) * dt
        y += cmd.v * math.sin(yaw) * dt
        yaw = normalize_angle(yaw + cmd.w * dt)
        total_dyaw += abs(normalize_angle(yaw - prev_yaw))
        prev_yaw = yaw
    return False, from_index, min_v, total_dyaw


def test_replay_simulation_completes_curved_route_without_uturn():
    # ~0.11m 間隔で緩く左に曲がる経路（実記録 route_1788241427965.json に近い密度）
    params = ReplayParams()
    points = []
    x, y, th = 0.0, 0.0, 0.0
    for _ in range(40):
        points.append((x, y, th))
        x += 0.11 * math.cos(th)
        y += 0.11 * math.sin(th)
        th += 0.05
    arrived, final_idx, min_v, total_dyaw = _simulate_replay(
        points, (0.0, 0.0, 0.0), params)
    assert arrived, f'完走しなかった (from_index={final_idx}/{len(points) - 1})'
    assert final_idx >= len(points) - 2
    assert min_v >= -1e-6, '後退指令が出た（U ターン痕跡）'
    # 経路全体の向き変化は ~2.0rad。U ターンが混ざると数倍に膨らむ
    assert total_dyaw < 4.0, f'旋回量が過大 (U ターンの疑い): {total_dyaw:.2f}'


# ── align_path_to_current（WAIVER W-01 の実害対策）─────────────────
def test_align_identity_when_current_equals_recorded_start():
    pts = [(0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (1.0, 1.0, math.pi / 2)]
    out = align_path_to_current(pts, recorded_start=(0.0, 0.0, 0.0),
                                current=(0.0, 0.0, 0.0))
    for a, b in zip(out, pts):
        assert a[0] == pytest.approx(b[0])
        assert a[1] == pytest.approx(b[1])
        assert a[2] == pytest.approx(b[2])


def test_align_pure_translation():
    pts = [(0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (2.0, 0.0, 0.0)]
    out = align_path_to_current(pts, recorded_start=(0.0, 0.0, 0.0),
                                current=(10.0, 5.0, 0.0))
    assert out[0] == pytest.approx((10.0, 5.0, 0.0))
    assert out[2][0] == pytest.approx(12.0)
    assert out[2][1] == pytest.approx(5.0)


def test_align_rotation_90deg():
    # 記録は +x 方向へ 2m 直進。現在向きは +90°（+y 方向）。
    pts = [(0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (2.0, 0.0, 0.0)]
    out = align_path_to_current(pts, recorded_start=(0.0, 0.0, 0.0),
                                current=(0.0, 0.0, math.pi / 2))
    # 変換後は +y 方向へ 2m 進む形になる。
    assert out[0] == pytest.approx((0.0, 0.0, math.pi / 2))
    assert out[2][0] == pytest.approx(0.0, abs=1e-9)
    assert out[2][1] == pytest.approx(2.0)
    assert out[2][2] == pytest.approx(math.pi / 2)


def test_align_first_point_always_lands_on_current():
    pts = [(3.0, -1.0, 1.2), (4.0, -1.0, 1.0), (5.0, 0.0, 0.5)]
    cur = (7.0, 8.0, -2.0)
    out = align_path_to_current(pts, recorded_start=(3.0, -1.0, 1.2), current=cur)
    assert out[0][0] == pytest.approx(cur[0])
    assert out[0][1] == pytest.approx(cur[1])
    assert out[0][2] == pytest.approx(cur[2])
    # 形（隣接点間の距離）は保存される。
    def seglen(p):
        return [math.hypot(p[i + 1][0] - p[i][0], p[i + 1][1] - p[i][1])
                for i in range(len(p) - 1)]
    assert seglen(out) == pytest.approx(seglen(pts))


# ── scale_replay_params（WS-9T: 再生速度を比率で可変にする）────────────
# 2026-09-05: lookahead_m も cruise/yaw と一緒にスケールするようになった
# （高速再生のふらつき対策。route_replay_core.py の scale_replay_params
# docstring 参照）。_BASE.lookahead_m=0.6 を「高速側」、_LOOKAHEAD_MIN=0.4 を
# 「低速側」の先読み距離とするテスト用の値（本番既定値と揃える必要はない）。
_BASE = ReplayParams(lookahead_m=0.6, cruise_speed_mps=0.45, max_yaw_rate_rps=0.9,
                     arrive_dist_m=0.2, yaw_tol_rad=0.1)
_LOOKAHEAD_MIN = 0.4


def test_scale_replay_params_ratio_1_is_base_max_end():
    p = scale_replay_params(_BASE, 1.0, cruise_min=0.12, yaw_min=0.4,
                             lookahead_min=_LOOKAHEAD_MIN)
    assert p.cruise_speed_mps == pytest.approx(0.45)
    assert p.max_yaw_rate_rps == pytest.approx(0.9)
    assert p.lookahead_m == pytest.approx(0.6)


def test_scale_replay_params_ratio_0_is_min_end():
    p = scale_replay_params(_BASE, 0.0, cruise_min=0.12, yaw_min=0.4,
                             lookahead_min=_LOOKAHEAD_MIN)
    assert p.cruise_speed_mps == pytest.approx(0.12)
    assert p.max_yaw_rate_rps == pytest.approx(0.4)
    assert p.lookahead_m == pytest.approx(0.4)


def test_scale_replay_params_midpoint_is_linear():
    p = scale_replay_params(_BASE, 0.5, cruise_min=0.12, yaw_min=0.4,
                             lookahead_min=_LOOKAHEAD_MIN)
    assert p.cruise_speed_mps == pytest.approx(0.12 + (0.45 - 0.12) * 0.5)
    assert p.max_yaw_rate_rps == pytest.approx(0.4 + (0.9 - 0.4) * 0.5)
    assert p.lookahead_m == pytest.approx(0.4 + (0.6 - 0.4) * 0.5)


def test_scale_replay_params_clamps_out_of_range_ratio():
    lo = scale_replay_params(_BASE, -3.0, cruise_min=0.12, yaw_min=0.4,
                              lookahead_min=_LOOKAHEAD_MIN)
    hi = scale_replay_params(_BASE, 9.0, cruise_min=0.12, yaw_min=0.4,
                              lookahead_min=_LOOKAHEAD_MIN)
    assert lo.cruise_speed_mps == pytest.approx(0.12)
    assert hi.cruise_speed_mps == pytest.approx(0.45)
    assert lo.lookahead_m == pytest.approx(0.4)
    assert hi.lookahead_m == pytest.approx(0.6)


def test_scale_replay_params_leaves_other_fields_untouched():
    p = scale_replay_params(_BASE, 0.3, cruise_min=0.12, yaw_min=0.4,
                             lookahead_min=_LOOKAHEAD_MIN)
    assert p.arrive_dist_m == _BASE.arrive_dist_m
    assert p.yaw_tol_rad == _BASE.yaw_tol_rad
    # 元のインスタンスは変更しない（複製を返す）。
    assert _BASE.cruise_speed_mps == 0.45
    assert _BASE.lookahead_m == 0.6


# ── cross_track_error（S-14 経路からのずれ。Spec-webui.md §3.7）───
def test_cross_track_on_path_is_zero():
    points = [(float(i), 0.0, 0.0) for i in range(0, 11)]
    assert cross_track_error((3.0, 0.0, 0.0), points) == pytest.approx(0.0)
    # 区間の途中（点の真上でなくても 0）
    assert cross_track_error((3.5, 0.0, math.pi / 2), points) == pytest.approx(0.0)


def test_cross_track_lateral_offset():
    points = [(float(i), 0.0, 0.0) for i in range(0, 11)]
    # 真横 1m → 垂線距離 1m（符号なし・非負）
    assert cross_track_error((3.0, 1.0, 0.0), points) == pytest.approx(1.0)
    assert cross_track_error((3.0, -0.25, 0.0), points) == pytest.approx(0.25)


def test_cross_track_diagonal_segment_uses_perpendicular():
    # (0,0)→(4,4) の対角線。点 (0,4) からの垂線距離は 4/√2。
    points = [(0.0, 0.0, 0.0), (4.0, 4.0, 0.0)]
    assert cross_track_error((0.0, 4.0, 0.0), points) == pytest.approx(
        4.0 / math.sqrt(2.0))
    # yaw が違っても位置だけ見る
    assert cross_track_error((0.0, 4.0, 2.1), points) == pytest.approx(
        4.0 / math.sqrt(2.0))


def test_cross_track_clamps_beyond_endpoints():
    # 区間の端を越えた先 → 端点までの距離（無限延長の直線ではない）
    points = [(0.0, 0.0, 0.0), (2.0, 0.0, 0.0)]
    assert cross_track_error((5.0, 0.0, 0.0), points) == pytest.approx(3.0)
    assert cross_track_error((-1.0, 0.0, 0.0), points) == pytest.approx(1.0)


def test_cross_track_empty_single_degenerate():
    assert cross_track_error((1.0, 2.0, 0.0), []) == pytest.approx(0.0)
    assert cross_track_error((1.0, 0.0, 0.0), [(4.0, 0.0, 0.0)]) == pytest.approx(3.0)
    # 同一点の連続（長さ 0 の区間）は 0 除算せず点として測る
    pts = [(1.0, 1.0, 0.0), (1.0, 1.0, 0.0), (3.0, 1.0, 0.0)]
    assert cross_track_error((1.0, 3.0, 0.0), pts) == pytest.approx(2.0)


def test_cross_track_window_ignores_distant_loop():
    # 往復経路: 行き (y=0) と帰り (y=10)。機体は行きの y=0 側のそば (y=0.3)。
    # 全点探索なら帰り側も遠いので問題ないが、逆に機体が帰り側にいるときに
    # 行き側へ吸着しないことを from_index 付きで縛る。
    out = [(float(i), 0.0, 0.0) for i in range(0, 11)]
    back = [(float(10 - i), 10.0, 0.0) for i in range(0, 11)]
    points = out + back
    # 帰り側の区間 (from_index=12) で y=9.7 → 帰り側へのずれ 0.3
    assert cross_track_error((5.0, 9.7, 0.0), points, from_index=12) == pytest.approx(0.3)
    # 同じ位置でも from_index が行き側 (2) なら行き側で測る（窓の存在意義。
    # 窓を狭めて角の区間が入らないようにする）
    assert cross_track_error(
        (5.0, 9.7, 0.0), points, from_index=2,
        window_behind=2, window_ahead=3) == pytest.approx(9.7)


def test_cross_track_window_out_of_range_falls_back():
    points = [(float(i), 0.0, 0.0) for i in range(0, 11)]
    # from_index が末尾より後ろ → 全区間にフォールバックして測れる
    assert cross_track_error((5.0, 2.0, 0.0), points, from_index=99) == pytest.approx(2.0)


# ── 途中復帰（W-01 P4）─────────────────────────────────────
def test_resume_straight_picks_forward_nearest():
    # 直線 x=0..10（東向き）。機体は (3.1, 0.2) で東向き → index 3。
    pts = [(float(i), 0.0, 0.0) for i in range(0, 11)]
    assert select_resume_index(pts, (3.1, 0.2, 0.0)) == 3


def test_resume_at_start_is_zero():
    # 保管場所（始点付近）にいるときは 0 が選ばれ、今と同じ挙動になる。
    pts = [(float(i), 0.0, 0.0) for i in range(0, 11)]
    assert select_resume_index(pts, (0.1, 0.0, 0.0)) == 0


def test_resume_ignores_backward_heading():
    # A-24: 機体の向きは問わない。東向きの直線の上で西を向いていても、
    # 一番近い点（index 5）を選び、その点の向きへ旋回してから走る。
    pts = [(float(i), 0.0, 0.0) for i in range(0, 11)]
    assert select_resume_index(pts, (5.0, 0.0, math.pi)) == 5


def test_resume_l_shape_uses_segment_direction():
    # L 字: (0,0)→(5,0)→(5,5)。角の先 (5.1, 2.0) で北向き → 北向き区間の index 7。
    pts = ([(float(i), 0.0, 0.0) for i in range(0, 6)]
           + [(5.0, float(j), math.pi / 2) for j in range(1, 6)])
    assert select_resume_index(pts, (5.1, 2.0, math.pi / 2)) == 7


def test_resume_round_trip_prefers_earlier_index():
    # 往復: 行き y=0（東向き）→帰り y=2（西向き）。行きのそばで東向きなら行き側。
    out = [(float(i), 0.0, 0.0) for i in range(0, 6)]
    back = [(float(5 - i), 2.0, math.pi) for i in range(0, 6)]
    pts = out + back
    assert select_resume_index(pts, (2.1, 0.2, 0.0)) == 2
    # 帰りのそばで西向きなら帰り側（index 6 以降）。
    assert select_resume_index(pts, (2.9, 1.9, math.pi)) == 8


def test_resume_self_crossing_tie_goes_earlier():
    # 自己交差: 同一点 (5,0) を index 2 と 8 で通る。完全同点の同値は手前優先。
    pts = [(2.0, 0.0, 0.0), (4.0, 0.0, 0.0), (5.0, 0.0, 0.0),
           (6.0, 1.0, 0.5), (6.0, -1.0, -0.5), (4.0, 0.0, 0.0),
           (5.0, 0.0, 0.0), (6.0, 0.0, 0.0), (5.0, 0.0, 0.0),
           (4.0, 0.0, 0.0)]
    got = select_resume_index(pts, (5.0, 0.0, 0.0))
    assert got == 2, got


def test_resume_too_far_returns_minus_one():
    pts = [(float(i), 0.0, 0.0) for i in range(0, 11)]
    assert select_resume_index(pts, (5.0, 5.0, 0.0), max_dist_m=2.0) == -1
    # 境界: ちょうど max_dist_m は復帰する、超えたらしない。
    assert select_resume_index(pts, (5.0, 2.0, 0.0), max_dist_m=2.0) == 5
    assert select_resume_index(pts, (5.0, 2.01, 0.0), max_dist_m=2.0) == -1


def test_resume_empty_is_minus_one():
    assert select_resume_index([], (0.0, 0.0, 0.0)) == -1


def test_resume_on_reversed_points():
    # 逆再生: 反転後の点列に同じ規則を適用する（呼び出し側が反転済みを渡す）。
    fwd = [(float(i), 0.0, 0.0) for i in range(0, 11)]
    rev = reverse_points(fwd)
    # 反転後は西向きの点列。機体は x=7 付近で西向き → 反転後の index 3（=元の 7）。
    assert select_resume_index(rev, (7.1, 0.1, math.pi)) == 3


def test_resume_reverse_endpoint_with_forward_heading():
    # 2026-11-13 T-4: 逆再生の終点（＝反転前の終点）に、終点での向きのまま置く。
    # 反転後の点列は西を向くので、機体の東向きとは全点が逆向きになる。
    # 旧規則（前向きの点だけ）では -1 だった。新規則は index 0 を選ぶ。
    fwd = [(float(i), 0.0, 0.0) for i in range(0, 11)]
    rev = reverse_points(fwd)
    assert select_resume_index(rev, (10.0, 0.0, 0.0)) == 0
    # 終点から少しずれていても（2 m 以内）index 0 付近。
    assert select_resume_index(rev, (9.8, 0.1, 0.0)) == 0


def test_resume_tie_resolved_by_heading():
    # 行き y=0（東向き）と帰り y=0.25（西向き）が重なる。機体は行きの点に
    # わずかに近いが西を向いている。距離の差 0.07 m は resume_tie_m (0.3) 以内
    # なので、向きが合う帰り側（index 6）を選ぶ。
    out = [(float(i), 0.0, 0.0) for i in range(0, 6)]
    back = [(float(5 - i), 0.25, math.pi) for i in range(0, 6)]
    pts = out + back
    assert select_resume_index(pts, (4.9, 0.08, math.pi)) == 6
    # 逆に東を向いていれば行き側（index 5）。
    assert select_resume_index(pts, (4.9, 0.08, 0.0)) == 5
    # tie_m を狭めれば、距離で一番近い行き側のまま。
    assert select_resume_index(
        pts, (4.9, 0.08, math.pi), resume_tie_m=0.05) == 5


# ── replay_runner.py の配線（ast 静的検査。ROS 不要）──────────────────
def _runner_tree():
    with open(REPLAY_RUNNER, encoding='utf-8') as f:
        return ast.parse(f.read(), filename=REPLAY_RUNNER)


def test_replay_runner_subscribes_speed_scale_and_uses_scale_helper():
    """WS-9T: /replay/speed_scale を購読し、受信ハンドラで scale_replay_params を呼ぶ。"""
    src = open(REPLAY_RUNNER, encoding='utf-8').read()
    assert "'/replay/speed_scale'" in src, '/replay/speed_scale の購読が無い'
    tree = _runner_tree()
    handler = next((n for n in ast.walk(tree)
                    if isinstance(n, ast.FunctionDef) and n.name == '_on_speed_scale'), None)
    assert handler is not None, '_on_speed_scale ハンドラが無い'
    calls = [n for n in ast.walk(handler)
             if isinstance(n, ast.Call) and isinstance(n.func, ast.Name)
             and n.func.id == 'scale_replay_params']
    assert calls, '_on_speed_scale が scale_replay_params を呼んでいない'


def test_replay_runner_speed_defaults_raised():
    """WS-9T: cruise/yaw の最大端（既定）を 0.45 / 0.9 に引き上げてあること。"""
    tree = _runner_tree()
    decls = {}
    for n in ast.walk(tree):
        if (isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute)
                and n.func.attr == 'declare_parameter' and len(n.args) >= 2
                and isinstance(n.args[0], ast.Constant)
                and isinstance(n.args[1], ast.Constant)):
            decls[n.args[0].value] = n.args[1].value
    assert decls.get('cruise_speed_mps') == 0.45, decls.get('cruise_speed_mps')
    assert decls.get('max_yaw_rate_rps') == 0.9, decls.get('max_yaw_rate_rps')
    assert 'replay_cruise_min_mps' in decls
    assert 'replay_speed_default_ratio' in decls


def test_replay_runner_lookahead_scales_with_speed():
    """2026-09-05: 高速再生のふらつき対策で lookahead_m も速度スケール対象にした。

    replay_lookahead_min_m（低速側）が宣言されていること、_on_speed_scale が
    scale_replay_params へ渡す引数に self._lookahead_min が含まれること
    （AST 上、キーワード名 lookahead_min= の値が Attribute lookahead_min の
    参照であることまでは検査しないが、呼び出しの引数個数が増えたことは
    scale_replay_params 側のシグネチャ変更で route_replay_core のテストが
    保証する）。
    """
    tree = _runner_tree()
    decls = {}
    for n in ast.walk(tree):
        if (isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute)
                and n.func.attr == 'declare_parameter' and len(n.args) >= 2
                and isinstance(n.args[0], ast.Constant)):
            decls[n.args[0].value] = True
    assert 'replay_lookahead_min_m' in decls


# ── #52 already_at_end ──────────────────────────────────────────
from route_replay_core import already_at_end  # noqa: E402

_P52 = ReplayParams(arrive_dist_m=0.20)
_SLACK = 0.30
_STRAIGHT = [(0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (2.0, 0.0, 0.0)]
_RIGHT = [(0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (1.0, 1.0, math.pi / 2)]
_OUT_BACK = [(0.0, 0.0, 0.0), (2.0, 0.0, 0.0), (0.0, 0.0, math.pi)]
_LOOP = [(0.0, 0.0, 0.0), (2.0, 0.0, 0.0), (2.0, 2.0, math.pi / 2),
         (0.0, 2.0, math.pi), (0.0, 0.0, math.pi / 2)]


def _at_end_cases():
    cases = []
    for name, pts in [('straight', _STRAIGHT), ('right', _RIGHT)]:
        cases.append((name + '_start', pts, pts[0], False))
        cases.append((name + '_mid', pts, pts[1], False))
        cases.append((name + '_end', pts, pts[-1], True))
        rev = reverse_points(pts)
        cases.append((name + '_rev_start_at_orig_end', rev, rev[0], False))
        cases.append((name + '_rev_end_at_orig_start', rev, rev[-1], True))
    return cases


def test_already_at_end_straight_and_right_both_directions():
    for _name, pts, pose, expected in _at_end_cases():
        assert already_at_end(pose, pts, 0, _P52, _SLACK) is expected, _name


def test_already_at_end_start_of_close_routes_is_false():
    # 行って戻る・一周: 始点では終点近接でも「終わりの端」扱いしない（#83 とは別扱い）。
    assert already_at_end(_OUT_BACK[0], _OUT_BACK, 0, _P52, _SLACK) is False
    assert already_at_end(_LOOP[0], _LOOP, 0, _P52, _SLACK) is False
    rev = reverse_points(_OUT_BACK)
    assert already_at_end(rev[0], rev, 0, _P52, _SLACK) is False


def test_already_at_end_no_points_or_no_pose():
    assert already_at_end((0.0, 0.0, 0.0), [], 0, _P52, _SLACK) is False
    assert already_at_end(None, _STRAIGHT, 0, _P52, _SLACK) is False


def test_already_at_end_near_end_within_slack():
    # 終点から arrive_dist 内で、残り道のりも arrive+slack 以下なら True。
    assert already_at_end((1.9, 0.0, 0.0), _STRAIGHT, 0, _P52, _SLACK) is True
    # 途中（残り 1m）は到着判定が false なので False。
    assert already_at_end((1.0, 0.0, 0.0), _STRAIGHT, 0, _P52, _SLACK) is False


# ── #83 始点と終点が近い経路・折り返し ───────────────────────────
import random  # noqa: E402

from route_replay_core import follow_step  # noqa: E402

_DT = 0.05
_LIN_ACCEL = 0.5     # replay_runner の linear_accel_mps2
_ANG_ACCEL = 1.5     # angular_accel_rps2
# replay_runner の既定（scale_replay_params の両端と既定比率）
_REPLAY_BASE = ReplayParams(lookahead_m=0.60, cruise_speed_mps=0.45,
                            max_yaw_rate_rps=0.9, arrive_dist_m=0.20,
                            yaw_tol_rad=0.10)
_SPEEDS = {'low': 0.0, 'mid': 0.6, 'high': 1.0}


def _speed_params(name):
    return scale_replay_params(_REPLAY_BASE, _SPEEDS[name], 0.12, 0.4, 0.40)


def _polyline(vertices, step=0.05):
    """頂点列を step 間隔の (x, y, yaw) にする。yaw は区間の進行方向。"""
    pts = []
    for (ax, ay), (bx, by) in zip(vertices, vertices[1:]):
        yaw = math.atan2(by - ay, bx - ax)
        n = max(1, int(round(math.hypot(bx - ax, by - ay) / step)))
        for k in range(n):
            pts.append((ax + (bx - ax) * k / n, ay + (by - ay) * k / n, yaw))
    pts.append((vertices[-1][0], vertices[-1][1], pts[-1][2]))
    return pts


def _s_curve():
    xs = [0.05 * i for i in range(0, 61)]   # 3 m、振幅 0.25 m のゆるい S 字
    ys = [0.25 * math.sin(2.0 * math.pi * x / 3.0) for x in xs]
    pts = []
    for i in range(len(xs)):
        j = min(i, len(xs) - 2)
        pts.append((xs[i], ys[i], math.atan2(ys[j + 1] - ys[j], xs[j + 1] - xs[j])))
    return pts


# 名前: (点列, 順に通るべき点, 折り返しの数)
_ROUTES = {
    'out_back_0.7': (_polyline([(0, 0), (0.7, 0), (0, 0)]), [(0.7, 0)], 1),
    'out_back_2': (_polyline([(0, 0), (2, 0), (0, 0)]), [(2, 0)], 1),
    'loop_1m': (_polyline([(0, 0), (1, 0), (1, 1), (0, 1), (0, 0)]),
                [(1, 0), (1, 1), (0, 1)], 0),
    'three_round_trips': (
        _polyline([(0, 0), (0.7, 0), (0, 0), (2, 0), (0, 0), (1.2, 0), (0, 0)]),
        [(0.7, 0), (0, 0), (2, 0), (0, 0), (1.2, 0)], 5),
    'straight': (_polyline([(0, 0), (3, 0)]), [(1.5, 0)], 0),
    'right_angle': (_polyline([(0, 0), (1.5, 0), (1.5, 1.5)]), [(1.5, 0)], 0),
    's_curve': (_s_curve(), [(0.75, 0.25), (2.25, -0.25)], 0),
}


def _directed(name, reverse):
    pts, via, turns = _ROUTES[name]
    if reverse:
        pts, via = reverse_points(pts), list(reversed(via))
    return pts, via, turns


def _run_follow(pts, params, *, pause_in_turn_ticks=0, max_s=200.0,
                pose_noise=None, delay_ticks=0):
    """replay_runner._control_timer と同じ順（advance_index → follow_step →
    加減速のランプ）で一輪車モデルを回す。

    pose_noise に random.Random を渡すと、判断に使う姿勢へ雑音（標準偏差
    4 mm・4 mrad）を足す。delay_ticks は指令が機体に効くまでの遅れ。"""
    x, y, yaw = pts[0]
    from_index, turning, v, w = 0, False, 0.0, 0.0
    out = {'arrived': False, 'traj': [], 'min_v': 0.0, 'turn_max_v': 0.0,
           'turns': 0, 'spin_starts_moving': 0, 'seconds': None}
    paused = 0
    pause_done = False
    pending = [(0.0, 0.0)] * delay_ticks
    for tick in range(int(max_s / _DT)):
        pose = (x, y, yaw)
        if pose_noise is not None:
            pose = (x + pose_noise.gauss(0.0, 0.004),
                    y + pose_noise.gauss(0.0, 0.004),
                    yaw + pose_noise.gauss(0.0, 0.004))
        if (pause_in_turn_ticks and not pause_done and turning and v == 0.0
                and w != 0.0):
            paused, pause_done = pause_in_turn_ticks, True
        if paused:
            paused -= 1
            tv, tw = 0.0, 0.0
        else:
            from_index = advance_index(pose, pts, from_index, params)
            was = turning
            cmd, turning = follow_step(pose, pts, params, from_index, turning, v)
            if turning and not was:
                out['turns'] += 1
            if cmd.arrived:
                out['arrived'] = True
                out['seconds'] = tick * _DT
                break
            tv, tw = cmd.v, cmd.w
            if turning and abs(v) > 1e-6:
                assert tw == 0.0, '止まる前に回り始めた'
            if turning:
                assert tv == 0.0, '折り返しで並進を指令した'
        v = ramp_toward(v, tv, _LIN_ACCEL * _DT)
        w = ramp_toward(w, tw, _ANG_ACCEL * _DT)
        if turning and tw != 0.0:
            out['turn_max_v'] = max(out['turn_max_v'], abs(v))
        out['min_v'] = min(out['min_v'], v)
        pending.append((v, w))
        av, aw = pending.pop(0)
        x += av * math.cos(yaw) * _DT
        y += av * math.sin(yaw) * _DT
        yaw = normalize_angle(yaw + aw * _DT)
        out['traj'].append((x, y, yaw))
    # 到着後は 0 へのランプで止まるまで惰行する（runner と同じ）
    while abs(v) > 1e-9 or abs(w) > 1e-9:
        v = ramp_toward(v, 0.0, _LIN_ACCEL * _DT)
        w = ramp_toward(w, 0.0, _ANG_ACCEL * _DT)
        x += v * math.cos(yaw) * _DT
        y += v * math.sin(yaw) * _DT
        yaw = normalize_angle(yaw + w * _DT)
        out['traj'].append((x, y, yaw))
    out['end_dist'] = math.hypot(x - pts[-1][0], y - pts[-1][1])
    out['max_dev'] = max(
        cross_track_error(p, pts, 0, window_behind=0, window_ahead=len(pts))
        for p in out['traj']) if out['traj'] else 0.0
    return out


def _visits_in_order(traj, via, radius=0.25):
    k = 0
    for px, py, _ in traj:
        if k < len(via) and math.hypot(px - via[k][0], py - via[k][1]) <= radius:
            k += 1
    return k == len(via)


def _time_limit(pts, params, turns):
    length = sum(math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in zip(pts, pts[1:]))
    return (length / params.cruise_speed_mps
            + turns * (math.pi / params.max_yaw_rate_rps + 3.0) + 8.0)


@pytest.mark.parametrize('speed', list(_SPEEDS))
@pytest.mark.parametrize('reverse', [False, True], ids=['fwd', 'rev'])
@pytest.mark.parametrize('name', list(_ROUTES))
def test_follow_completes_route(name, reverse, speed):
    pts, via, turns = _directed(name, reverse)
    params = _speed_params(speed)
    r = _run_follow(pts, params)
    assert r['arrived'], '到着しない'
    assert r['end_dist'] <= 0.25, r['end_dist']
    assert _visits_in_order(r['traj'], via), '通っていない区間がある'
    assert r['min_v'] >= 0.0, '後退した'
    assert r['turn_max_v'] == 0.0, '回っている間に並進している'
    assert r['turns'] == turns, r['turns']
    assert r['seconds'] <= _time_limit(pts, params, turns), r['seconds']
    assert r['max_dev'] <= 0.15, r['max_dev']


@pytest.mark.parametrize('speed', list(_SPEEDS))
@pytest.mark.parametrize('name', list(_ROUTES))
def test_follow_with_noisy_points(name, speed):
    """点の位置が ±1 cm ばらついても、折り返しでない所で止まって回らない。"""
    pts, via, turns = _directed(name, False)
    rng = random.Random(83)
    noisy = [(x + rng.uniform(-0.01, 0.01), y + rng.uniform(-0.01, 0.01), yaw)
             for x, y, yaw in pts]
    params = _speed_params(speed)
    r = _run_follow(noisy, params)
    assert r['arrived']
    assert r['turns'] == turns, r['turns']
    assert _visits_in_order(r['traj'], via)
    assert r['end_dist'] <= 0.25, r['end_dist']


@pytest.mark.parametrize('speed', list(_SPEEDS))
@pytest.mark.parametrize('name', ['out_back_0.7', 'three_round_trips'])
def test_follow_resumes_after_pause_in_turn(name, speed):
    pts, via, turns = _directed(name, False)
    r = _run_follow(pts, _speed_params(speed), pause_in_turn_ticks=40)
    assert r['arrived']
    assert r['turns'] == turns
    assert r['turn_max_v'] == 0.0
    assert _visits_in_order(r['traj'], via)
    assert r['max_dev'] <= 0.15, r['max_dev']


def test_follow_turns_in_place_only_after_stopping():
    """後ろへ折り返す点列: 走っている間は旋回せず 0 へ、止まってから回る。"""
    pts = _polyline([(0, 0), (-1, 0)])
    params = _speed_params('mid')
    cmd, turning = follow_step((0.0, 0.0, 0.0), pts, params, 0, False, 0.2)
    assert turning and cmd.v == 0.0 and cmd.w == 0.0
    cmd, turning = follow_step((0.0, 0.0, 0.0), pts, params, 0, turning, 0.0)
    assert turning and cmd.v == 0.0 and abs(cmd.w) > 0.0
    # 向きが 90° を切っても、揃うまでは回り続ける（弧を描かない）
    cmd, turning = follow_step((0.0, 0.0, 2.0), pts, params, 0, turning, 0.0)
    assert turning and cmd.v == 0.0
    cmd, turning = follow_step((0.0, 0.0, math.pi), pts, params, 0, turning, 0.0)
    assert not turning and cmd.v > 0.0


def test_start_of_close_route_is_not_arrived():
    pts = _ROUTES['out_back_0.7'][0]
    assert not pure_pursuit(pts[0], pts, _speed_params('mid')).arrived


# 途中の短い戻り（頂点列, 経路の折り返しの数）。d は戻りの長さ [m]。
_SHORT_RETURNS = {
    'mid': lambda d: ([(0, 0), (1.5, 0), (1.5 - d, 0), (3, 0)], 2),
    'then_corner': lambda d: ([(0, 0), (1.5, 0), (1.5 - d, 0), (1.5 - d, 2)], 1),
    'at_start': lambda d: ([(0, 0), (d, 0), (-2, 0)], 1),
    'before_end': lambda d: ([(0, 0), (2, 0), (2 - d, 0)], 1),
}
_RETURN_LENGTHS = [0.10, 0.15, 0.20, 0.25, 0.30, 0.40, 0.50]


@pytest.mark.parametrize('speed', list(_SPEEDS))
@pytest.mark.parametrize('reverse', [False, True], ids=['fwd', 'rev'])
@pytest.mark.parametrize('length', _RETURN_LENGTHS)
@pytest.mark.parametrize('shape', list(_SHORT_RETURNS))
def test_short_return_does_not_chatter(shape, length, reverse, speed):
    """短い戻りで turning の印がばたつかない。"""
    vertices, folds = _SHORT_RETURNS[shape](length)
    pts = _polyline(vertices)
    if reverse:
        pts = reverse_points(pts)
    r = _run_follow(pts, _speed_params(speed), max_s=120.0)
    assert r['arrived']
    assert r['turns'] <= folds, r['turns']
    assert r['turn_max_v'] == 0.0


@pytest.mark.parametrize('speed', list(_SPEEDS))
@pytest.mark.parametrize('reverse', [False, True], ids=['fwd', 'rev'])
@pytest.mark.parametrize('length', _RETURN_LENGTHS)
@pytest.mark.parametrize('shape', list(_SHORT_RETURNS))
def test_short_return_does_not_chatter_with_noise(shape, length, reverse, speed):
    """点のばらつき ±1 cm・姿勢の雑音・指令の遅れ 3 周期があっても同じ。"""
    vertices, folds = _SHORT_RETURNS[shape](length)
    pts = _polyline(vertices)
    if reverse:
        pts = reverse_points(pts)
    rng = random.Random(83)
    pts = [(x + rng.uniform(-0.01, 0.01), y + rng.uniform(-0.01, 0.01), yaw)
           for x, y, yaw in pts]
    r = _run_follow(pts, _speed_params(speed), max_s=120.0,
                    pose_noise=random.Random(830), delay_ticks=3)
    assert r['arrived']
    assert r['turns'] <= folds, r['turns']


def test_target_is_not_taken_from_a_far_section():
    """3 回往復の先端の手前では、範囲の外（次の往復）の点を目標にしない。"""
    pts = _ROUTES['three_round_trips'][0]
    params = _speed_params('mid')
    cmd = pure_pursuit((0.55, 0.0, 0.0), pts, params, from_index=10)
    assert cmd.target_index == 14, cmd.target_index   # 最初の往復の先端 (0.7, 0)


def test_advance_index_does_not_skip_the_turnback_tip():
    """先端の 0.15 m 手前で、帰りの区間へ移らない（手前で折り返さない）。"""
    pts = _ROUTES['out_back_0.7'][0]
    assert advance_index((0.55, 0.0, 0.0), pts, 0, ReplayParams()) < 14


def test_replay_runner_passes_turning_and_clears_it():
    """配線の静的検査: follow_step に self._turning を渡し、経路を手放す・
    読み込む・途中から再開する所で印を消す（load_route の分はノード試験で
    縛りにくいのでここで見る）。"""
    tree = _runner_tree()
    calls = [n for n in ast.walk(tree)
             if isinstance(n, ast.Call) and isinstance(n.func, ast.Name)
             and n.func.id == 'follow_step']
    assert len(calls) == 1
    assert ast.unparse(calls[0].args[4]) == 'self._turning'
    assert ast.unparse(calls[0].args[5]) == 'self._cur_v'

    def clears(fn_name):
        fn = next(n for n in ast.walk(tree)
                  if isinstance(n, ast.FunctionDef) and n.name == fn_name)
        return sum(1 for n in ast.walk(fn) if isinstance(n, ast.Assign)
                   and ast.unparse(n) == 'self._turning = False')

    assert clears('_on_effect') == 1
    assert clears('_release_loaded_route') == 1
    assert clears('_poll_search') == 1


# ──────────────────────────────────────────────────────────────────
# 向かう端までの残り（D139）
# ──────────────────────────────────────────────────────────────────
def _line(x0, y0, x1, y1, step=0.05):
    n = max(1, int(round(math.hypot(x1 - x0, y1 - y0) / step)))
    yaw = math.atan2(y1 - y0, x1 - x0)
    return [(x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n, yaw)
            for i in range(n + 1)]


def _left(robot, points, idx):
    return remaining_distance(robot, points, cumulative_lengths(points), idx)


def _idx_near(points, x, y, after=0):
    return min(range(after, len(points)),
               key=lambda i: (points[i][0] - x) ** 2 + (points[i][1] - y) ** 2)


def _walk(points, path, params=ReplayParams()):
    """path（機体の姿勢の列）を通りながら添字を進め、残りの列を返す。"""
    cum = cumulative_lengths(points)
    idx, out = 0, []
    for pose in path:
        idx = advance_index(pose, points, idx, params)
        out.append(remaining_distance(pose, points, cum, idx))
    return out


def _assert_non_increasing(values):
    for i, (a, b) in enumerate(zip(values, values[1:])):
        assert b <= a + 1e-6, f'{i}: 残りが増えた {a} -> {b}'


def test_cumulative_lengths_adds_along_the_route():
    pts = [(0, 0, 0), (3, 4, 0), (3, 4, 0), (3, 5, 0)]
    assert cumulative_lengths(pts) == [0.0, 5.0, 5.0, 6.0]
    assert cumulative_lengths([]) == []


def test_remaining_on_a_straight_line_includes_the_way_to_the_robot():
    pts = _line(0, 0, 10, 0)
    assert _left((0.0, 0.0, 0.0), pts, 0) == pytest.approx(10.0)
    # 点の間にいても、射影した位置から数える（目標点の先の長さではない）
    assert _left((2.02, 0.1, 0.0), pts, _idx_near(pts, 2.0, 0)) == pytest.approx(7.98)
    # 添字が先へ進んでいても（次の点の手前）、機体の位置まで含める
    assert _left((2.0, 0.0, 0.0), pts, _idx_near(pts, 2.15, 0)) == pytest.approx(8.0)
    assert _left((10.0, 0.0, 0.0), pts, len(pts) - 1) == pytest.approx(0.0)
    assert _left((10.3, 0.0, 0.0), pts, len(pts) - 1) == 0.0


def test_remaining_out_and_back_does_not_take_the_way_back_for_the_way_out():
    pts = _line(0, 0, 3, 0) + _line(3, 0, 0, 0)[1:]
    half = len(_line(0, 0, 3, 0))
    out_i = _idx_near(pts, 1.0, 0)
    back_i = _idx_near(pts, 1.0, 0, after=half)
    assert _left((1.0, 0.02, 0.0), pts, out_i) == pytest.approx(5.0)
    assert _left((1.0, 0.02, math.pi), pts, back_i) == pytest.approx(1.0)


def test_remaining_out_and_back_never_increases_through_the_tip():
    pts = _line(0, 0, 0.7, 0) + _line(0.7, 0, 0, 0)[1:]
    path = [(0.01 * i, 0.01, 0.0) for i in range(71)]
    path += [(0.7, 0.01, math.pi * k / 10) for k in range(11)]      # その場旋回
    path += [(0.7 - 0.01 * i, 0.01, math.pi) for i in range(71)]
    values = _walk(pts, path)
    _assert_non_increasing(values)
    assert values[0] == pytest.approx(1.4)
    assert values[70] == pytest.approx(0.7, abs=0.02)
    assert values[-1] == pytest.approx(0.0, abs=0.02)


def test_remaining_short_of_the_tip_still_counts_the_way_to_the_tip():
    # 添字が先端まで進んでも、機体が手前にいる間は帰りの区間へ乗せない
    pts = _line(0, 0, 0.7, 0) + _line(0.7, 0, 0, 0)[1:]
    tip = len(_line(0, 0, 0.7, 0)) - 1
    assert _left((0.62, 0.0, 0.0), pts, tip) == pytest.approx(0.78)


def test_remaining_on_a_self_crossing_route_stays_on_the_current_leg():
    # (0,0)→(4,0)→(4,2)→(2,2)→(2,-2): (2,0) を 2 度通る
    pts = (_line(0, 0, 4, 0) + _line(4, 0, 4, 2)[1:]
           + _line(4, 2, 2, 2)[1:] + _line(2, 2, 2, -2)[1:])
    first = _idx_near(pts, 2, 0)
    second = _idx_near(pts, 2, 0, after=first + 10)
    assert _left((2.0, 0.0, 0.0), pts, first) == pytest.approx(10.0)
    assert _left((2.0, 0.0, -math.pi / 2), pts, second) == pytest.approx(2.0)


def test_remaining_does_not_jump_when_the_robot_is_moved_off_the_route():
    # 行き (y=0) と帰り (y=1) が並ぶ経路。行きの途中で手で帰り側へ動かす
    pts = _line(0, 0, 4, 0) + _line(4, 0, 4, 1)[1:] + _line(4, 1, 0, 1)[1:]
    idx = _idx_near(pts, 1.0, 0)
    assert _left((1.0, 0.95, 0.0), pts, idx) == pytest.approx(8.0)
    # 経路に沿って大きく先へ運んでも、添字の近くから離れない
    assert _left((3.5, 0.0, 0.0), pts, idx) == pytest.approx(8.0 - 0.5, abs=0.06)


def test_remaining_reversed_route_counts_toward_the_recorded_start():
    pts = _line(0, 0, 3, 0) + _line(3, 0, 3, 2)[1:]
    rev = reverse_points(pts)
    pose = (1.0, 0.0, math.pi)
    assert _left(pose, rev, _idx_near(rev, 1.0, 0)) == pytest.approx(1.0)
    assert _left(pose, pts, _idx_near(pts, 1.0, 0)) == pytest.approx(4.0)


def test_remaining_from_midway_and_decreases_until_the_end():
    pts = _line(0, 0, 2, 0) + _line(2, 0, 2, 2)[1:]
    params = ReplayParams()
    cum = cumulative_lengths(pts)
    start = (1.0, 0.0, 0.0)
    idx = select_resume_index(pts, start)
    assert remaining_distance(start, pts, cum, idx) == pytest.approx(3.0)
    robot, values = start, []
    for _ in range(2000):
        idx = advance_index(robot, pts, idx, params)
        cmd = pure_pursuit(robot, pts, params, idx)
        values.append(remaining_distance(robot, pts, cum, idx))
        if cmd.arrived:
            break
        x, y, yaw = robot
        robot = (x + cmd.v * math.cos(yaw) * 0.05, y + cmd.v * math.sin(yaw) * 0.05,
                 yaw + cmd.w * 0.05)
    assert cmd.arrived
    _assert_non_increasing(values)
    assert values[-1] <= params.arrive_dist_m + 0.01


def test_remaining_degenerate_inputs():
    assert remaining_distance((0, 0, 0), [], [], 0) is None
    assert _left((5, 5, 0), [(0, 0, 0)], 0) == 0.0
    same = [(0, 0, 0)] * 3 + [(1, 0, 0)] * 3
    assert _left((0.4, 0, 0), same, 2) == pytest.approx(0.6)
    nan = float('nan')
    assert _left((nan, 0.0, 0.0), _line(0, 0, 1, 0), 3) is None
    assert _left((0.0, 0.0, 0.0), _line(0, 0, 1, 0), 99) is not None



@pytest.mark.parametrize('speed, yaw_rate, lookahead',
                         [(0.12, 0.4, 0.40), (0.33, 0.7, 0.52), (0.45, 0.9, 0.60)])
@pytest.mark.parametrize('noise', [0.0, 0.01])
@pytest.mark.parametrize('reverse', [False, True])
def test_remaining_while_following_an_out_and_back_route(
        speed, yaw_rate, lookahead, noise, reverse):
    """実際の追従（先端で止まって回る）で、残りが増えない（点のばらつきあり）。"""
    rng = random.Random(1)
    pts = _line(0, 0, 0.7, 0) + _line(0.7, 0, 0, 0)[1:]
    pts = [(x + rng.uniform(-noise, noise), y + rng.uniform(-noise, noise), w)
           for x, y, w in pts]
    if reverse:
        pts = reverse_points(pts)
    params = ReplayParams(lookahead_m=lookahead, cruise_speed_mps=speed,
                          max_yaw_rate_rps=yaw_rate)
    cum = cumulative_lengths(pts)
    robot, idx, turning, v, w = pts[0], 0, False, 0.0, 0.0
    values = []
    for _ in range(3000):
        idx = advance_index(robot, pts, idx, params)
        cmd, turning = follow_step(robot, pts, params, idx, turning, v)
        values.append(remaining_distance(robot, pts, cum, idx))
        if cmd.arrived:
            break
        v = ramp_toward(v, cmd.v, 0.025)
        w = ramp_toward(w, cmd.w, 0.075)
        x, y, yaw = robot
        robot = (x + v * math.cos(yaw) * 0.05, y + v * math.sin(yaw) * 0.05,
                 yaw + w * 0.05)
    assert cmd.arrived
    lowest = values[0]
    for value in values:
        assert value <= lowest + 0.05, f'残りが増えた {lowest} -> {value}'
        lowest = min(lowest, value)
    assert values[0] == pytest.approx(cum[-1], abs=0.02)
    assert values[-1] <= params.arrive_dist_m + 0.05
