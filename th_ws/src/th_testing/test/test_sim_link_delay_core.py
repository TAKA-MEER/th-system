"""test_sim_link_delay_core.py — sim の無線の遅れと深度の変換（純コア）。ROS・numpy 不要。

仕様: docs/plan/detailed/DetailedDesign-depthcamera.md §1.1・§2
"""
import math
import os
import random
import sys
from array import array

import pytest

_HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(_HERE, '..', '..', 'th_perception', 'scripts'))

from sim_link_delay_core import DelayLine, depth_m_to_mm  # noqa: E402


class TestDelayLine:
    def test_released_only_after_delay(self):
        d = DelayLine(0.085)
        assert d.push('a', 10.0) is True
        assert d.pop_ready(10.084) == []
        assert d.pop_ready(10.0851) == ['a']
        assert d.pop_ready(11.0) == []          # 2 度出さない

    def test_zero_delay_is_immediate(self):
        d = DelayLine(0.0)
        d.push('a', 5.0)
        assert d.pop_ready(5.0) == ['a']

    def test_all_kept_in_order(self):
        # 遅れより短い間隔で入れても、最新だけにせず全部を順に出す
        d = DelayLine(0.150)
        for i in range(10):
            d.push(i, i * 0.05)
        assert d.pop_ready(0.3001) == [0, 1, 2, 3]
        assert d.pop_ready(10.0) == [4, 5, 6, 7, 8, 9]

    def test_jitter_adds_only_and_keeps_order(self):
        d = DelayLine(0.1, jitter_s=0.2, rng=random.Random(1))
        times = {}
        for i in range(200):
            d.push(i, i * 0.01)
        t, out = 0.0, []
        while t < 5.0:
            for x in d.pop_ready(t):
                times[x] = t
                out.append(x)
            t += 0.001
        assert out == list(range(200))
        lag = [times[i] - i * 0.01 for i in range(200)]
        assert min(lag) >= 0.1 - 1e-6
        assert max(lag) <= 0.3 + 0.002
        assert max(lag) - min(lag) > 0.05       # 実際にばらつく

    def test_drop_rate(self):
        d = DelayLine(0.0, drop_rate=1.0, rng=random.Random(1))
        assert d.push('a', 0.0) is False
        assert d.pop_ready(1.0) == []
        d.drop_rate = 0.0                       # 走行中に戻せる
        assert d.push('b', 1.0) is True
        assert d.pop_ready(1.0) == ['b']
        d.drop_rate = 0.3
        kept = sum(d.push(i, 2.0) for i in range(5000))
        assert 0.65 < kept / 5000 < 0.75

    @pytest.mark.parametrize('kw', [
        {'delay_s': -0.1}, {'delay_s': 0.1, 'jitter_s': -1.0},
        {'delay_s': 0.1, 'drop_rate': 1.1}, {'delay_s': 0.1, 'drop_rate': -0.1},
        {'delay_s': float('nan')}, {'delay_s': float('inf')}])
    def test_bad_values_rejected(self, kw):
        with pytest.raises(ValueError):
            DelayLine(**kw)

    def test_bad_drop_rate_rejected_when_changed(self):
        d = DelayLine(0.1)
        with pytest.raises(ValueError):
            d.drop_rate = 2.0
        assert d.drop_rate == 0.0


def _f32(vals, pad=0):
    return array('f', vals).tobytes() + b'\0' * pad


class TestDepthConversion:
    def test_metres_to_millimetres_rounded(self):
        out = depth_m_to_mm(_f32([0.5, 1.2346, 3.0, 5.9]), 2, 2, 8)
        assert isinstance(out, array) and out.typecode == 'H'
        assert list(out) == [500, 1235, 3000, 5900]

    def test_unmeasured_becomes_zero(self):
        vals = [math.nan, math.inf, -math.inf, 0.0, -1.0, 70.0]
        assert list(depth_m_to_mm(_f32(vals), 6, 1, 24)) == [0] * 6

    def test_row_padding_is_skipped(self):
        buf = _f32([1.0, 2.0], pad=4) + _f32([3.0, 4.0], pad=4)
        assert list(depth_m_to_mm(buf, 2, 2, 12)) == [1000, 2000, 3000, 4000]

    def test_accepts_array_of_bytes(self):
        # rclpy の Image.data は array('B')
        assert list(depth_m_to_mm(array('B', _f32([1.0])), 1, 1, 4)) == [1000]

    def test_short_buffer_rejected(self):
        with pytest.raises(ValueError):
            depth_m_to_mm(_f32([1.0]), 2, 1, 8)

    def test_holes(self):
        n = 10000
        buf = _f32([1.0] * n)
        out = depth_m_to_mm(buf, n, 1, 4 * n, hole_ratio=0.2, rng=random.Random(3))
        assert 0.17 < list(out).count(0) / n < 0.23
        assert set(out) == {0, 1000}
        assert list(depth_m_to_mm(buf, n, 1, 4 * n)).count(0) == 0
