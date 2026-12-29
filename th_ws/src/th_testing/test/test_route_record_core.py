"""
test_route_record_core.py
==========================
教示経路記録コア (route_record_core) の単体テスト。

ROS2 なし・純粋 Python で実行可能。
pytest で実行: python3 -m pytest test/test_route_record_core.py -v
"""

import math
import sys
import os
import pytest

# ── パスを通す（colcon build 前にも直接 pytest できるように）
sys.path.insert(0, os.path.join(
    os.path.dirname(__file__), '..', 'th_planning'))
sys.path.insert(0, os.path.join(
    os.path.dirname(__file__),
    '..', '..', 'th_planning', 'th_planning'))

from route_record_core import (
    RecordingClock, RouteRecordParams, RouteData, RouteRecorderCore,
    polyline_length, route_to_dict, route_from_dict, normalize_angle,
    decimate_polyline, pose_gap_broken, pose_jump_broken,
)


def test_start_sets_initial_point_and_start_yaw():
    rec = RouteRecorderCore()
    rec.start(1.0, 2.0, 0.7)
    assert rec.point_count == 1
    assert rec.start_yaw == pytest.approx(0.7)
    assert rec.recorded_m == pytest.approx(0.0)


def test_points_property_returns_a_copy_of_the_recorded_list():
    rec = RouteRecorderCore(RouteRecordParams(sample_min_dist_m=0.1, sample_min_yaw_rad=0.2))
    rec.start(0.0, 0.0, 0.0)
    rec.add_pose(0.2, 0.0, 0.0)
    pts = rec.points
    assert pts == [(0.0, 0.0, 0.0), (0.2, 0.0, 0.0)]
    pts.append((9.0, 9.0, 0.0))          # 返り値をいじっても内部は変わらない
    assert rec.point_count == 2


def test_small_movement_is_thinned_out():
    params = RouteRecordParams(sample_min_dist_m=0.10, sample_min_yaw_rad=0.20)
    rec = RouteRecorderCore(params)
    rec.start(0.0, 0.0, 0.0)
    # 距離 0.05 < 0.10、かつ向きも変わらない → 点は増えない
    assert rec.add_pose(0.05, 0.0, 0.0) is False
    assert rec.add_pose(0.09, 0.01, 0.01) is False
    assert rec.point_count == 1


def test_movement_beyond_min_dist_adds_point():
    params = RouteRecordParams(sample_min_dist_m=0.10, sample_min_yaw_rad=0.20)
    rec = RouteRecorderCore(params)
    rec.start(0.0, 0.0, 0.0)
    assert rec.add_pose(0.12, 0.0, 0.0) is True
    assert rec.point_count == 2


def test_yaw_change_adds_point_even_without_distance():
    params = RouteRecordParams(sample_min_dist_m=0.10, sample_min_yaw_rad=0.20)
    rec = RouteRecorderCore(params)
    rec.start(0.0, 0.0, 0.0)
    # 距離 0.05 < 0.10 だが yaw 差 0.5 >= 0.20 → 追加
    assert rec.add_pose(0.05, 0.0, 0.5) is True
    assert rec.point_count == 2


def test_recorded_m_known_path():
    rec = RouteRecorderCore()
    rec.start(0.0, 0.0, 0.0)
    rec.add_pose(1.0, 0.0, 0.0)
    rec.add_pose(1.0, 1.0, 0.0)
    # (0,0)->(1,0)->(1,1) = 1.0 + 1.0 = 2.0
    assert rec.recorded_m == pytest.approx(2.0)
    assert polyline_length(rec.finalize("r", "n", 0).points) == pytest.approx(2.0)


def test_finalize_route_to_dict_keys_and_length():
    params = RouteRecordParams(sample_min_dist_m=0.001)
    rec = RouteRecorderCore(params)
    rec.start(0.0, 0.0, 0.5)
    rec.add_pose(1.0, 0.0, 0.5)
    data = rec.finalize("route-1", "demo", 1234, frame_id="odom", generation=2)
    d = route_to_dict(data)
    assert set(d.keys()) == {
        'id', 'name', 'generation', 'length_m', 'point_count',
        'start_yaw', 'recorded_at_ms', 'frame_id', 'map_session_id', 'points',
    }
    assert d['id'] == "route-1"
    assert d['length_m'] == pytest.approx(rec.recorded_m)
    assert d['point_count'] == 2
    assert d['points'] == [[0.0, 0.0, 0.5], [1.0, 0.0, 0.5]]


def test_route_dict_round_trip():
    rec = RouteRecorderCore(RouteRecordParams(sample_min_dist_m=0.001))
    rec.start(0.0, 0.0, 0.1)
    rec.add_pose(0.5, 0.3, 0.2)
    rec.add_pose(1.0, 1.0, 0.5)
    data = rec.finalize("route-2", "rt", 999, frame_id="map", generation=3)
    d = route_to_dict(data)
    back = route_from_dict(d)
    assert back.points == data.points
    assert back.points[0] == (0.0, 0.0, 0.1)
    assert back.id == data.id and back.generation == data.generation
    assert back.frame_id == "map"


def test_normalize_angle_range():
    assert normalize_angle(math.pi) == pytest.approx(math.pi)
    assert normalize_angle(3.0 * math.pi) == pytest.approx(math.pi)
    assert normalize_angle(1.5 * math.pi) == pytest.approx(-math.pi / 2)
    assert normalize_angle(2.0 * math.pi) == pytest.approx(0.0)


# ── WS-9F: decimate_polyline（/route/preview の帯域対策・純関数） ──────────

def _pts(n):
    return [(i, i * 0.5, 0.0) for i in range(n)]


def test_decimate_keeps_content_unchanged_when_within_budget():
    pts = _pts(77)
    assert decimate_polyline(pts, 400) == pts   # 「そのまま（中身を変えずに）返す」


def test_decimate_shrinks_and_keeps_first_and_last():
    pts = _pts(1200)
    out = decimate_polyline(pts, 400)
    assert len(out) <= 400
    assert out[0] == pts[0]
    assert out[-1] == pts[-1]


def test_decimate_preserves_order_and_is_a_subsequence_without_duplicates():
    pts = _pts(1200)
    out = decimate_polyline(pts, 400)
    assert len(out) <= 400
    # 元の部分列になっている（並べ替えていない）
    it = iter(pts)
    assert all(any(p == q for q in it) for p in out)
    # 重複しない
    assert len(set(out)) == len(out)


def test_decimate_max_points_zero_or_negative_returns_unchanged():
    pts = _pts(50)
    assert decimate_polyline(pts, 0) == pts
    assert decimate_polyline(pts, -3) == pts


def test_decimate_max_points_one_keeps_only_first():
    pts = _pts(50)
    assert decimate_polyline(pts, 1) == [pts[0]]


def test_decimate_empty_list():
    assert decimate_polyline([], 5) == []


def test_decimate_1200_to_400_school_loop_keeps_endpoints():
    # 校舎 1 周（100m 級・1000 点前後）の実寸に相当
    pts = _pts(1200)
    out = decimate_polyline(pts, 400)
    assert len(out) <= 400
    assert out[0] == (0, 0.0, 0.0)
    assert out[-1] == (1199, 1199 * 0.5, 0.0)


def test_decimate_does_not_mutate_input():
    pts = _pts(1200)
    snapshot = list(pts)
    decimate_polyline(pts, 400)
    assert pts == snapshot


# ============================================================================
# 1b-7 SG-B18: 記録の連続性切れの純判定（SM-3.1.2-019）
# ============================================================================
def test_pose_gap_broken_after_timeout():
    assert pose_gap_broken(1000, 1000 + 3000, 3000) is False  # 境界は切れない
    assert pose_gap_broken(1000, 1000 + 3001, 3000) is True
    assert pose_gap_broken(1000, 1000 + 100, 3000) is False


def test_pose_gap_broken_without_first_pose_is_false():
    """まだ姿勢を一度も得ていない（記録開始直後の未受信）は切れていない。"""
    assert pose_gap_broken(None, 5000, 3000) is False


def test_pose_jump_broken_on_teleport():
    assert pose_jump_broken((0.0, 0.0, 0.0), (0.4, 0.0, 0.0), 0.5) is False
    assert pose_jump_broken((0.0, 0.0, 0.0), (0.5, 0.0, 0.0), 0.5) is False  # 境界は切れない
    assert pose_jump_broken((0.0, 0.0, 0.0), (0.51, 0.0, 0.0), 0.5) is True
    # 斜めの飛びも平面距離で見る。
    assert pose_jump_broken((0.0, 0.0, 0.0), (0.4, 0.4, 0.0), 0.5) is True


# ============================================================================
# #54: 記録の経過時間は REC の間だけ数える
# ============================================================================
def test_recording_clock_counts_only_while_recording():
    c = RecordingClock()
    c.begin(1000)
    assert c.elapsed_sec(6000) == pytest.approx(0.0)   # REC 通知前は数えない
    c.set_counting(True, 6000)
    assert c.elapsed_sec(9000) == pytest.approx(3.0)
    c.set_counting(False, 9000)                        # PAUSE 相当: 止まる
    assert c.elapsed_sec(20000) == pytest.approx(3.0)
    c.set_counting(True, 20000)                        # REC に戻る: そこから足す
    c.set_counting(True, 21000)                        # 同じ状態の繰り返し: 二重に数えない
    assert c.elapsed_sec(23000) == pytest.approx(6.0)
    c.set_counting(False, 24000)                       # 経路選択に戻る
    c.begin(50000)                                     # 新しい記録は 0 から
    assert c.elapsed_sec(52000) == pytest.approx(0.0)  # REC 通知前は数えない
    c.set_counting(True, 52000)
    assert c.elapsed_sec(53500) == pytest.approx(1.5)


def test_recording_clock_state_before_begin_still_counts():
    """REC の通知が start_record より先に届いても、begin から数える。"""
    c = RecordingClock()
    c.set_counting(True, 1000)
    assert c.elapsed_sec(4000) == pytest.approx(0.0)   # 記録が開いていない
    c.begin(4000)
    assert c.elapsed_sec(6500) == pytest.approx(2.5)


def test_recording_clock_close_and_rebegin():
    c = RecordingClock()
    c.begin(0)
    c.set_counting(True, 0)
    c.set_counting(False, 2000)
    c.close(3000)
    assert c.elapsed_sec(99000) == pytest.approx(2.0)  # 閉じたら進まない
    c.begin(100000)
    assert c.elapsed_sec(101000) == pytest.approx(0.0)


def test_pose_jump_ignores_yaw_and_missing_baseline():
    """その場旋回は切らない。初回・再同期直後（基準無し）は切らない。"""
    assert pose_jump_broken((0.0, 0.0, 0.0), (0.0, 0.0, 3.0), 0.5) is False
    assert pose_jump_broken(None, (9.0, 9.0, 0.0), 0.5) is False
    assert pose_jump_broken((0.0, 0.0, 0.0), None, 0.5) is False



# ── D162: 止まりきるまでの区間と終端（SM-3.1.2-165）──────────
def _tail():
    from route_record_core import StopTail
    return StopTail(max_ms=3000, settle_ms=300, linear_eps=0.02,
                    angular_eps=0.05, stale_ms=500)


def _run(tail, samples):
    """samples: (時刻ms, v, w)。区間が終わった時刻を返す（終わらなければ None）。"""
    for now, v, w in samples:
        tail.on_speed(v, w, now)
        if tail.poll(now):
            return now
    return None


def test_stop_tail_ends_after_settled_still():
    t = _tail()
    t.begin(0)
    samples = [(ms, 0.2, 0.0) for ms in range(0, 1000, 100)]
    samples += [(ms, 0.0, 0.0) for ms in range(1000, 2000, 100)]
    assert _run(t, samples) == 1300
    assert t.active is False


@pytest.mark.parametrize('v,w', [(0.03, 0.0), (-0.03, 0.0), (0.0, 0.1), (0.0, -0.1)])
def test_stop_tail_keeps_going_while_moving_until_the_cap(v, w):
    t = _tail()
    t.begin(0)
    assert _run(t, [(ms, v, w) for ms in range(0, 5000, 100)]) == 3000


def test_stop_tail_restarts_the_count_after_a_gap_and_without_samples():
    t = _tail()
    t.begin(0)
    assert _run(t, [(0, 0.0, 0.0), (900, 0.0, 0.0), (1000, 0.0, 0.0),
                    (1100, 0.0, 0.0), (1200, 0.0, 0.0)]) == 1200
    t.begin(0)
    assert t.poll(2999) is False
    assert t.poll(3000) is True


def test_stop_tail_begin_twice_does_not_extend_and_cancel_ends():
    t = _tail()
    t.begin(0)
    t.begin(2000)
    assert t.poll(3000) is True
    t.begin(0)
    t.cancel()
    assert t.active is False and t.poll(9999) is False


def test_add_end_adds_only_past_half_the_sample_distance():
    r = RouteRecorderCore(RouteRecordParams(sample_min_dist_m=0.10))
    r.start(0.0, 0.0, 0.0)
    assert r.add_end(0.04, 0.0, 0.0) is False
    assert r.add_end(0.06, 0.0, 0.0) is True
    assert r.points[-1] == (0.06, 0.0, 0.0)
