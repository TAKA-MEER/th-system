"""
test_slam_scan_core.py
======================
slam_scan_core.py（th_perception。/scan_slam の跳ね返りの無い向きの置き換え）
の単体テスト。ROS2 なし・純粋 Python で実行可能。

満たす仕様: docs/plan/detailed/DetailedDesign-measure.md §6.9「跳ね返りの無い向き」
  - test_replaces_no_return_when_active   : AUTO_MEASURE 鮮度内だけ置き換える
  - test_blind_not_replaced               : 死角は inf のまま
  - test_blind_wraps_array_end            : 死角が配列の端をまたぐ場合も
  - test_finite_unchanged                 : 有限の光線は変えない
  - test_below_range_min_and_zero_kept    : range_min 未満・0 は変えない
  - test_nan_inf_and_over_range_max       : NaN・inf・range_max 超えは置き換える
  - test_not_active_no_replace            : モードが古い・未受信・別モードなら置き換えない
"""
import math

from th_perception.slam_scan_core import (apply_no_return_free,
                                          auto_measure_active,
                                          clamp_over_range_max,
                                          is_no_return, slam_range_max)

FREE = 12.5
ANGLE_MIN = -math.pi
INC = 2 * math.pi / 360.0
RANGE_MIN = 0.2
RANGE_MAX = 12.0


def _is_pos_inf(v):
    return math.isinf(v) and v > 0


def _scan(ranges):
    return dict(ranges=ranges, angle_min=ANGLE_MIN, angle_increment=INC,
                range_min=RANGE_MIN, range_max=RANGE_MAX)


def _apply(ranges, blind_ranges=(), active=True):
    s = _scan(ranges)
    return apply_no_return_free(
        s['ranges'], angle_min=s['angle_min'], angle_increment=s['angle_increment'],
        range_min=s['range_min'], range_max=s['range_max'],
        blind_ranges=list(blind_ranges), active=active, free_range_m=FREE)


def test_replaces_no_return_when_active():
    out = _apply([float('inf'), 5.0, float('nan'), 20.0])
    assert out[0] == FREE and out[2] == FREE and out[3] == FREE
    assert out[1] == 5.0


def test_blind_not_replaced():
    # index 0 の角度は -180°。死角を [-180, -170] にすると index 0..10 が死角。
    out = _apply([float('inf')] * 360, blind_ranges=[(-180.0, -170.0)])
    assert out[0] == float('inf')
    assert out[10] == float('inf')
    assert out[11] == FREE  # 死角の外


def test_blind_wraps_array_end():
    # 死角が 170°..190°（= -170°）で配列の端（±180°）をまたぐ。
    out = _apply([float('inf')] * 360, blind_ranges=[(170.0, 190.0)])
    # angle 175°（index 355）と -175°（index 5）は死角の内側。
    assert out[355] == float('inf')
    assert out[5] == float('inf')
    # angle 0°（index 180）は死角の外。
    assert out[180] == FREE


def test_finite_unchanged():
    out = _apply([0.5, 1.0, 11.9, 12.0])
    assert out == [0.5, 1.0, 11.9, 12.0]


def test_below_range_min_and_zero_kept():
    out = _apply([0.0, 0.1, 0.19, float('-inf')])
    assert out[0] == 0.0
    assert out[1] == 0.1
    assert out[2] == 0.19
    assert out[3] == float('-inf')


def test_nan_inf_and_over_range_max():
    assert is_no_return(float('nan'), RANGE_MAX)
    assert is_no_return(float('inf'), RANGE_MAX)
    assert is_no_return(12.01, RANGE_MAX)
    assert not is_no_return(12.0, RANGE_MAX)
    assert not is_no_return(float('-inf'), RANGE_MAX)
    out = _apply([float('nan'), float('inf'), 99.0])
    assert out == [FREE, FREE, FREE]


def test_not_active_no_replace():
    raw = [float('inf'), 5.0]
    assert _apply(raw, active=False) == raw
    # auto_measure_active: 未受信・鮮度切れ・別モード。
    assert auto_measure_active('AUTO_MEASURE', 100.0, None) is False
    assert auto_measure_active('AUTO_MEASURE', 100.0, 96.9) is False  # 3.1 秒前
    assert auto_measure_active('AUTO_MEASURE', 100.0, 97.0) is True   # 3.0 秒前
    assert auto_measure_active('IDLE', 100.0, 99.9) is False
    assert auto_measure_active(None, 100.0, 99.9) is False


def test_inactive_clamps_over_range_max_finite_to_inf():
    # 置き換えが効いていない間、range_max を超える有限値だけ inf にする
    # （range_max を上げっぱなしでも slam に今までどおり落とさせる）。
    out = _apply([3.0, 12.0, 12.5, 20.0, float('inf'), float('nan'), 0.0, 0.1],
                 active=False)
    assert _is_pos_inf(out[2])
    assert _is_pos_inf(out[3])
    assert out[0] == 3.0
    assert out[1] == 12.0
    assert _is_pos_inf(out[4])
    assert math.isnan(out[5])
    assert out[6] == 0.0
    assert out[7] == 0.1


def test_inactive_blind_stays_inf():
    # 死角は効いていない間も inf のまま（有限の 20.0 でも inf 化で一致）。
    out = _apply([20.0, 3.0], active=False, blind_ranges=[(0.01, 0.02)])
    assert _is_pos_inf(out[0])
    assert out[1] == 3.0


def test_clamp_over_range_max_direct():
    out = clamp_over_range_max([11.0, 12.0, 12.01], 12.0)
    assert out[0] == 11.0
    assert out[1] == 12.0
    assert _is_pos_inf(out[2])


def test_slam_range_max_above_free_value():
    # 置き換え値より大きい range_max にする（slam_toolbox は >= を落とす）。
    assert slam_range_max(12.0, 12.5) == 13.5
    assert slam_range_max(20.0, 12.5) == 20.0
    assert slam_range_max(12.0, 11.0) == 12.0
