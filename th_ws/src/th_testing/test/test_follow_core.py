"""
test_follow_core.py — 追従走行 follow_core（WP-TRANSIT-03 A）の純コア試験。

ROS2 なし・純粋 Python で実行可能。縛るもの:
  - L 字に歩く対象でも機体の通り道が角の 0.3 m 以内を通る（閉ループ簡易シミュ）。
  - 近づくと止まる／帯を越えて再開（再開時に軌跡を始め直す）。
  - 対象の脚では止まらず、手前（＝対象より近い）の障害物では止まる。
    点が obstacle_min_points 未満では止まらない。塞がり解消後は保持時間待つ。
  - CONFIRM は v=0・許容角の内側で w=0。真後ろは v=0 でその場旋回。
  - 軌跡を捨てる条件（reset）と PAUSE からの再開点（添字以降で最近・同近さは手前）。
  - 残りが飛び越えても前進しない／非有限の値を出さない。
"""
import math
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', 'th_planning'))

from th_planning.follow_core import FollowCore, FollowParams, count_obstacle_points  # noqa: E402

DT = 0.05
EMPTY_SCAN = ([0.0], [math.inf])


def _params(**kw):
    base = dict(
        cruise_mps=0.45, lookahead_m=0.6,
        linear_accel_mps2=0.5, yaw_rate_rps=0.9, angular_accel_rps2=1.5,
        yaw_gain=2.0, face_tolerance_rad=0.1,
        stop_from_front_m=0.725, slow_from_front_m=1.225,
        follow_stop_distance_m=0.675, body_half_length_m=0.275,
        body_length_m=0.55, body_width_m=0.55,
        band_margin_m=0.1, avoid_clearance_m=0.05, band_step_m=0.02,
        resume_band_m=0.3,
        trail_sample_interval_m=0.05,
        obstacle_stop_distance_m=0.72, obstacle_cone_half_width_rad=0.5,
        obstacle_min_points=3, unblocked_hold_ms=500)
    base.update(kw)
    return FollowParams(**base)


def _rel(robot, target):
    dx, dy = target[0] - robot[0], target[1] - robot[1]
    c, s = math.cos(-robot[2]), math.sin(-robot[2])
    return (dx * c - dy * s, dx * s + dy * c)


def _run(core, robot, target, now_ms=0, scan=EMPTY_SCAN, state='RUN'):
    angles, ranges = scan
    return core.update(state, robot, target, _rel(robot, target),
                       angles, ranges, DT, now_ms)


class TestClosedLoopCorner:
    def test_l_shape_path_passes_within_03m_of_corner(self):
        """対象が L 字に歩き、角の先 3 m 以上にいても角をショートカットしない。"""
        core = FollowCore(_params())
        corner = (6.0, 0.0)
        end = (6.0, 4.0)

        def person(t):
            # (2,0) → 角 (6,0) → (6,4) を 0.35 m/s で歩く。
            d = 0.35 * t
            if d <= 4.0:
                return (2.0 + d, 0.0)
            return (corner[0], min(end[1], d - 4.0))

        robot = (0.0, 0.0, 0.0)
        core.begin_run(robot, person(0.0))
        path = [robot]
        now = 0
        t_end = (4.0 + 4.0) / 0.35 + 3.0
        t = 0.0
        while t < t_end:
            tgt = person(t)
            out = _run(core, robot, tgt, now)
            assert math.isfinite(out.v) and math.isfinite(out.w)
            assert out.v >= 0.0
            yaw = robot[2] + out.w * DT
            robot = (robot[0] + out.v * math.cos(yaw) * DT,
                     robot[1] + out.v * math.sin(yaw) * DT, yaw)
            path.append(robot)
            now += 50
            t += DT
        # 角への最接近距離（通り道が角の 0.3 m 以内を通る）。
        d_min = min(math.hypot(p[0] - corner[0], p[1] - corner[1]) for p in path)
        assert d_min <= 0.3, f'角への最接近 {d_min:.2f} m（ショートカットしている）'
        # 最終的に人の終点近くまで来ている（止まれている）。
        assert math.hypot(robot[0] - end[0], robot[1] - end[1]) < 2.0


class TestStopAndResume:
    def test_close_stop_and_resume_band(self):
        core = FollowCore(_params())
        robot = (0.0, 0.0, 0.0)
        core.begin_run(robot, (2.0, 0.0))
        now = 0
        out = None
        for _ in range(200):  # 静止した対象へ近づき続ける（対象は動かさない）
            out = _run(core, robot, (0.9, 0.0), now)
            now += 50
            robot = (robot[0] + out.v * DT, 0.0, 0.0)
            if out.reason == 'person_close' and out.v == 0.0:
                break
        assert out.reason == 'person_close' and out.v == 0.0
        # 帯の内側（停止距離+帯 = 1.3 未満）では再開しない。
        for _ in range(20):
            out = _run(core, robot, (robot[0] + 1.2, 0.0), now)
            now += 50
        assert out.v == 0.0 and core.stopped_close
        # 帯を越えたら再開し、軌跡を始め直す（先頭は機体位置）。
        out = _run(core, robot, (robot[0] + 1.5, 0.0), now)
        now += 50
        assert not core.stopped_close
        assert core.trail[0][0] == robot[0] and core.trail[0][1] == robot[1]
        for _ in range(40):
            out = _run(core, robot, (robot[0] + 1.5, 0.0), now)
            now += 50
        assert out.v > 0.0

    def test_remaining_jump_forward_no_advance(self):
        """残りが停止距離以下へ飛び越えても前進しない（後退もしない）。"""
        core = FollowCore(_params())
        robot = (0.0, 0.0, 0.0)
        core.begin_run(robot, (3.0, 0.0))
        out = _run(core, robot, (3.0, 0.0), 0)
        assert out.v > 0.0  # まず走る
        # 対象が急に至近へ（残り 0.2 m）。ランプで 0 へ落ち、負にはならない。
        vs = []
        for i in range(40):
            out = _run(core, robot, (0.2, 0.0), 50 * (i + 1))
            vs.append(out.v)
        assert all(v >= 0.0 for v in vs)
        assert vs[-1] == 0.0 and core.stopped_close


class TestHeldNearPerson:
    """obstacle_limiter が対象の脚で先に止めたときも、停止→再開の帯が効く。"""

    def _hold(self, core, robot, target, ms, now=0):
        out = None
        for now in range(now, now + ms, 50):
            out = _run(core, robot, target, now)
        return out, now + 50

    def test_held_short_of_stop_distance_latches(self):
        core = FollowCore(_params())
        robot = (0.0, 0.0, 0.0)
        core.begin_run(robot, (1.08, 0.0))
        out, now = self._hold(core, robot, (1.08, 0.0), 800)
        assert out.reason == 'tracking'          # 1 秒たつまでは決めつけない
        out, now = self._hold(core, robot, (1.08, 0.0), 600, now)
        assert out.reason == 'person_close'
        out, now = self._hold(core, robot, (1.25, 0.0), 1500, now)
        assert (out.v, out.w) == (0.0, 0.0)      # 帯（1.3）の内側では動かない
        out, now = self._hold(core, robot, (1.35, 0.0), 500, now)
        assert out.v > 0.0                       # 越えたら再開

    def test_far_held_does_not_latch(self):
        """遠くで動けないだけ（別の障害物など）なら「近い」とはみなさない。"""
        core = FollowCore(_params())
        robot = (0.0, 0.0, 0.0)
        core.begin_run(robot, (1.5, 0.0))
        # 一瞬でも停止とみなすと、再開のときに軌跡を捨てて角を近道するので毎回見る
        for now in range(0, 3000, 50):
            assert _run(core, robot, (1.5, 0.0), now).reason == 'tracking', now

    def test_slow_start_inside_band_is_not_held(self):
        """加加速度 0.5 m/s³ のゆっくりした発進を、動けないと取り違えない。"""
        core = FollowCore(_params())
        x = v = 0.0
        core.begin_run((x, 0.0, 0.0), (1.25, 0.0))
        for i in range(60):
            out = _run(core, (x, 0.0, 0.0), (1.25, 0.0), i * 50)
            v = min(out.v, 0.25 * (i * DT) ** 2)
            x += v * DT
        assert x > 0.1

    def test_turning_in_place_is_not_held(self):
        core = FollowCore(_params())
        robot = (0.0, 0.0, math.pi)              # 対象は真後ろ。旋回だけで 1 秒以上
        core.begin_run(robot, (1.2, 0.0))
        out, _ = self._hold(core, robot, (1.2, 0.0), 3000)
        assert not core.stopped_close and abs(out.w) > 0.1


class TestObstacle:
    def test_person_legs_do_not_stop(self):
        core = FollowCore(_params(obstacle_stop_distance_m=2.5))
        robot = (0.0, 0.0, 0.0)
        core.begin_run(robot, (2.0, 0.0))
        scan = ([0.0, 0.01, -0.01], [2.0, 1.95, 2.05])  # 脚（角度・距離とも近い）
        out = None
        for i in range(30):
            out = _run(core, robot, (2.0, 0.0), i * 50, scan=scan)
        assert out.reason == 'tracking' and out.v > 0.0

    def test_front_obstacle_stops_immediately(self):
        core = FollowCore(_params())
        robot = (0.0, 0.0, 0.0)
        core.begin_run(robot, (2.0, 0.0))
        scan = ([0.0, 0.01, -0.01], [0.5, 0.5, 0.5])  # 対象より手前の障害物
        out = None
        for i in range(30):
            out = _run(core, robot, (2.0, 0.0), i * 50, scan=scan)
            if out.reason == 'obstacle':
                break
        assert out.reason == 'obstacle'
        for i in range(30, 60):
            out = _run(core, robot, (2.0, 0.0), i * 50, scan=scan)
        assert out.v == 0.0

    def test_below_min_points_does_not_stop(self):
        core = FollowCore(_params())
        robot = (0.0, 0.0, 0.0)
        core.begin_run(robot, (2.0, 0.0))
        scan = ([0.0, 0.01], [0.5, 0.5])  # 2 点だけでは「あり」にしない
        out = None
        for i in range(30):
            out = _run(core, robot, (2.0, 0.0), i * 50, scan=scan)
        assert out.reason == 'tracking' and out.v > 0.0

    def test_unblocked_hold_delays_resume(self):
        core = FollowCore(_params())
        robot = (0.0, 0.0, 0.0)
        core.begin_run(robot, (2.0, 0.0))
        scan = ([0.0] * 3, [0.5] * 3)
        now = 0
        for _ in range(40):
            out = _run(core, robot, (2.0, 0.0), now, scan=scan)
            now += 50
        assert out.reason == 'obstacle' and out.v == 0.0
        # 解消直後は保持時間（500ms）再開しない。
        out = _run(core, robot, (2.0, 0.0), now)
        assert out.reason == 'obstacle_hold' and out.v == 0.0
        now += 600
        out = None
        for _ in range(10):
            out = _run(core, robot, (2.0, 0.0), now)
            now += 50
        assert out.reason == 'tracking' and out.v > 0.0

    def test_count_excludes_only_near_in_angle_and_range(self):
        # 角度は近いが距離が遠い（＝手前ではなく人の後ろの点）は数える。
        n = count_obstacle_points([0.0], [0.5], 0.0, 0.5, 0.72,
                                  person_angle_rad=0.0, person_range_m=2.0)
        assert n == 1
        # 両方近い（脚）だけ除外する。
        n = count_obstacle_points([0.0], [1.9], 0.0, 0.5, 2.5,
                                  person_angle_rad=0.0, person_range_m=2.0)
        assert n == 0


class TestFrontDistanceDeceleration:
    def test_slow_and_stop_boundaries_use_front_distances(self):
        p = _params(stop_from_front_m=1.0, slow_from_front_m=1.5)
        assert math.isclose(p.stop_distance_m, 1.275)
        assert math.isclose(p.slow_distance_m, 1.775)
        assert math.isclose(p.decel_mps2, 0.45 ** 2 / (2 * 0.5))
        core = FollowCore(p)
        robot = (0.0, 0.0, 0.0)
        core.begin_run(robot, (4.0, 0.0))
        # center distance d_slow boundary: full cruise; just inside d_slow: deceleration.
        for i in range(80):
            full = _run(core, robot, (p.slow_distance_m, 0.0), now_ms=i * 50, scan=EMPTY_SCAN)
        assert math.isclose(full.v, p.cruise_mps, abs_tol=1e-6)
        core = FollowCore(p)
        core.begin_run(robot, (4.0, 0.0))
        for i in range(80):
            below = _run(core, robot, (p.slow_distance_m - 0.01, 0.0),
                         now_ms=i * 50, scan=EMPTY_SCAN)
        assert 0.0 < below.v < p.cruise_mps
        core = FollowCore(p)
        core.begin_run(robot, (4.0, 0.0))
        above_stop = _run(core, robot, (p.stop_distance_m + 0.01, 0.0), scan=EMPTY_SCAN)
        assert above_stop.v > 0.0
        core = FollowCore(p)
        core.begin_run(robot, (4.0, 0.0))
        at_stop = _run(core, robot, (p.stop_distance_m, 0.0), scan=EMPTY_SCAN)
        assert at_stop.v == 0.0 and at_stop.reason == 'person_close'


class TestBandAvoidance:
    def _cluster(self, y, x=0.6):
        pts = [(x, y + dy) for dy in (-0.01, 0.0, 0.01)]
        return ([math.atan2(py, px) for px, py in pts],
                [math.hypot(px, py) for px, py in pts])

    def _run_scan(self, y, offset=0.0, stop=1.0):
        core = FollowCore(_params(obstacle_stop_distance_m=stop,
                                  stop_from_front_m=0.725,
                                  band_step_m=0.02))
        core.begin_run((0.0, 0.0, 0.0), (3.0, 0.0))
        core.lateral_offset_m = offset
        angles, ranges = self._cluster(y)
        out = _run(core, (0.0, 0.0, 0.0), (3.0, 0.0), scan=(angles, ranges))
        return core, out

    def test_cluster_at_030_is_avoided_inside_band_and_offsets_goal(self):
        core, out = self._run_scan(0.30)
        assert out.reason == 'tracking' and out.v > 0.0
        assert core.lateral_offset_m != 0.0
        assert abs(core.lateral_offset_m) <= 0.1
        assert core.follow_path and core.follow_path[0][1] == core.lateral_offset_m
        assert out.w * core.lateral_offset_m > 0.0

    def test_cluster_at_015_cannot_be_avoided_and_stops(self):
        core, out = self._run_scan(0.15)
        assert out.reason == 'obstacle' and out.v == 0.0
        assert all(abs(d) <= 0.1 for d in core._candidate_offsets())

    def test_cluster_at_045_keeps_centerline(self):
        core, out = self._run_scan(0.45)
        assert out.reason == 'tracking' and out.v > 0.0
        assert core.lateral_offset_m == 0.0

    def test_returns_to_zero_when_centerline_clears(self):
        core, out = self._run_scan(0.30)
        assert core.lateral_offset_m != 0.0
        # Same core and trajectory, but empty scan: d=0 is preferred again.
        out = _run(core, (0.0, 0.0, 0.0), (3.0, 0.0), now_ms=100,
                   scan=EMPTY_SCAN)
        assert out.reason == 'tracking' and core.lateral_offset_m == 0.0

    def test_target_leg_is_excluded_but_obstacle_before_target_is_not(self):
        core = FollowCore(_params(obstacle_stop_distance_m=2.5))
        core.begin_run((0.0, 0.0, 0.0), (2.0, 0.0))
        angles = [0.0, 0.01, -0.01]
        legs = ([0.0, 0.01, -0.01], [1.9, 1.95, 2.05])
        out = _run(core, (0.0, 0.0, 0.0), (2.0, 0.0), scan=legs)
        assert out.reason == 'tracking' and out.v > 0.0
        front = ([0.0, 0.01, -0.01], [0.5, 0.51, 0.52])
        out = _run(core, (0.0, 0.0, 0.0), (2.0, 0.0), now_ms=100, scan=front)
        assert out.reason == 'obstacle' and out.v == 0.0


class TestConfirmAndBehind:
    def test_confirm_never_moves_forward(self):
        core = FollowCore(_params())
        robot = (0.0, 0.0, 0.0)
        out = None
        for i in range(20):
            out = _run(core, robot, (1.0, 1.0), i * 50, state='CONFIRM')
            assert out.v == 0.0
        assert out.w > 0.0  # 左前を向く（左旋回）

    def test_confirm_within_tolerance_zero_w(self):
        core = FollowCore(_params())
        robot = (0.0, 0.0, 0.0)
        out = None
        for i in range(40):
            out = _run(core, robot, (2.0, 0.05), i * 50, state='CONFIRM')
            assert out.v == 0.0
        assert out.w == 0.0

    def test_directly_behind_spin_in_place(self):
        core = FollowCore(_params())
        robot = (0.0, 0.0, 0.0)
        core.begin_run(robot, (-2.0, 0.0))
        out = None
        for i in range(20):
            out = _run(core, robot, (-2.0, 0.0), i * 50)
            assert out.v == 0.0
        assert out.w != 0.0


class TestTrailManagement:
    def test_reset_discards_trail(self):
        core = FollowCore(_params())
        core.begin_run((0.0, 0.0, 0.0), (2.0, 0.0))
        core.add_point((2.5, 0.0))
        core.reset()
        assert core.trail == [] and core.index == 0
        assert core.follow_path == [] and core.lateral_offset_m == 0.0

    def test_resume_from_pause_nearest_at_or_after_index_tie_earlier(self):
        core = FollowCore(_params())
        core.trail = [(float(i), 0.0, 0.0) for i in range(6)]
        core.index = 2
        # 添字 2 以降で一番近いのは 4（距離 0.2）。添字 0-1 は見ない。
        core.resume_from_pause((3.8, 0.0, 0.0))
        assert core.index == 4
        # 同じ近さなら手前（x=4 と x=6 から等距離の x=5 では x=4 の方）。
        core.trail = [(0.0, 0.0, 0.0), (2.0, 0.0, 0.0), (4.0, 0.0, 0.0), (6.0, 0.0, 0.0)]
        core.index = 1
        core.resume_from_pause((5.0, 0.0, 0.0))
        assert core.index == 2

    def test_trail_cap_shifts_index(self):
        core = FollowCore(_params(trail_max_points=5))
        core.begin_run((0.0, 0.0, 0.0), (1.0, 0.0))
        core.index = 1
        for i in range(2, 9):
            core.add_point((float(i), 0.0))
        assert len(core.trail) == 5
        assert core.index >= 0


class TestRamp:
    def test_ramp_snaps_near_zero_target_to_exact_zero(self):
        core = FollowCore(_params())
        core._prev_v = 1e-7
        core._prev_w = -1e-7
        out = core._ramp(0.0, 0.0, DT, 'stop')
        assert out.v == 0.0
        assert out.w == 0.0


class TestInvalidInputs:
    def test_no_pose_no_target_no_scan_stop(self):
        core = FollowCore(_params())
        robot = (0.0, 0.0, 0.0)
        core.begin_run(robot, (2.0, 0.0))
        out = core.update('RUN', None, (2.0, 0.0), (2.0, 0.0), [0.0], [math.inf], DT, 0)
        assert out.reason == 'no_pose' and out.v == 0.0 and out.w == 0.0
        out = core.update('RUN', robot, None, None, [0.0], [math.inf], DT, 0)
        assert out.reason == 'no_target'
        out = core.update('RUN', robot, (2.0, 0.0), (2.0, 0.0), None, None, DT, 0)
        assert out.reason == 'no_scan'

    def test_nonfinite_never_produces_nonfinite_output(self):
        core = FollowCore(_params())
        robot = (0.0, 0.0, 0.0)
        core.begin_run(robot, (2.0, 0.0))
        for i in range(10):
            out = _run(core, robot, (2.0, 0.0), i * 50)
        assert out.v > 0.0
        for tgt in [(math.nan, 0.0), (math.inf, 0.0), (2.0, math.nan)]:
            out = core.update('RUN', robot, tgt, (2.0, 0.0), [0.0], [math.inf], DT, 999)
            assert math.isfinite(out.v) and math.isfinite(out.w) and out.v >= 0.0
        out = core.update('RUN', (0.0, 0.0, math.nan), (2.0, 0.0), (2.0, 0.0),
                          [0.0], [math.inf], DT, 1000)
        assert math.isfinite(out.v) and math.isfinite(out.w)
        # 非有限レンジだけのスキャンは障害物にしないが、有限値を出す。
        out = core.update('RUN', robot, (2.0, 0.0), (2.0, 0.0),
                          [0.0, 0.1], [math.nan, math.inf], DT, 1050)
        assert math.isfinite(out.v) and math.isfinite(out.w)
