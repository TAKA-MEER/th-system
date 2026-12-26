"""
sim_link_delay_core.py
======================
sim の無線遅延と深度画像の 32FC1(m)->16UC1(mm) 変換の純粋ロジック。

ROS への依存を持たず、numpy も使わず標準ライブラリのみで動作する。
th_testing/test/test_sim_link_delay_core.py で検証する。
"""
from __future__ import annotations

import math
import random
import struct
from array import array
from collections import deque


class DelayLine:
    """到着順をそのままに、指定遅れ(+ジッタ)後に出す行。

    push された順番を入れ替えずに出す。jitter_s の乱数は [0, jitter_s] の一様分布。
    """

    def __init__(self, delay_s, jitter_s=0.0, drop_rate=0.0, rng=None):
        if rng is None:
            rng = random
        self._rng = rng
        self._check_time(delay_s, 'delay_s')
        self._check_time(jitter_s, 'jitter_s')
        self._delay_s = float(delay_s)
        self._jitter_s = float(jitter_s)
        self._last_out = float('-inf')
        self._queue = deque()
        self.drop_rate = drop_rate  # プロパティの検証を経由させる

    @staticmethod
    def _check_time(value, name):
        v = float(value)
        if not math.isfinite(v) or v < 0.0:
            raise ValueError(f'{name} は 0 以上の有限な値で指定してください: {value!r}')

    @property
    def drop_rate(self):
        return self._drop_rate

    @drop_rate.setter
    def drop_rate(self, value):
        v = float(value)
        if math.isnan(v) or v < 0.0 or v > 1.0:
            raise ValueError(f'drop_rate は 0.0〜1.0 の範囲で指定してください: {value!r}')
        self._drop_rate = v

    def push(self, item, now):
        """item を now に到着したものとして登録する。落とすと False。"""
        if self._rng.random() < self._drop_rate:
            return False
        t = now + self._delay_s + self._rng.random() * self._jitter_s
        if t < self._last_out:  # 順番を入れ替えない
            t = self._last_out
        self._last_out = t
        self._queue.append((t, item))
        return True

    def pop_ready(self, now):
        """出す時刻になったものを順に全部返す。1e-9 秒の猶予を持つ。"""
        limit = now + 1e-9
        out = []
        queue = self._queue
        while queue and queue[0][0] <= limit:
            out.append(queue.popleft()[1])
        return out


def depth_m_to_mm(buf, width, height, step, hole_ratio=0.0, rng=None):
    """32FC1(little endian, m) の生バイトを 16UC1(mm) の array('H') に変換する。

    step はバイト単位の行幅で、行末の詰め物がある。width*height 画素分だけ
    struct.unpack を行ごとにまとめて呼び出す（画素ごとの関数呼び出しはしない）。
    NaN/無限/0 以下/65535 mm 超は 0 にし、hole_ratio の割合の画素を 0 にする。
    buf が step*height より短ければ ValueError。
    """
    if len(buf) < step * height:
        raise ValueError(
            f'buf が短い: 必要 {step * height} バイト, 実 {len(buf)} バイト')
    v = float(hole_ratio)
    if math.isnan(v) or v < 0.0 or v > 1.0:
        raise ValueError(
            f'hole_ratio は 0.0〜1.0 の範囲で指定してください: {hole_ratio!r}')
    if rng is None:
        rng = random

    n = width * height
    out = array('H', b'\x00' * (2 * n))
    if n == 0:
        return out

    mv = memoryview(buf)
    fmt = '<%df' % width
    pinf = float('inf')
    for row in range(height):
        base = row * width
        vals = struct.unpack_from(fmt, mv, row * step)
        for i in range(width):
            m = vals[i]
            # m == m は NaN を除く（NaN は自分と等しくない）。pinf 比較で
            # 正・負の無限も除き、int() の OverflowError も避ける。
            if m == m and m != pinf and m != -pinf and m > 0.0:
                mm = int(m * 1000.0 + 0.5)  # 四捨五入
                if mm <= 65535:
                    out[base + i] = mm

    if v > 0.0:
        k = int(n * v)
        if k > 0:
            for idx in rng.sample(range(n), k):
                out[idx] = 0
    return out
