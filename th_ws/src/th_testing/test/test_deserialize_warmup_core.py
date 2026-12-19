"""
test_deserialize_warmup_core.py
================================
#92: 会場地図を開くとき、deserialize_map の返事の通り道がつながるのを
確かめる呼び直し（response_retry_call）の使い方を縛る純ロジック試験。

作り直した直後は、地図は読めているのに slam_toolbox が返事を捨てる
（"failed to send response to /slam_toolbox/deserialize_map (timeout)"）。
本物を呼ぶ前に、ファイル名を空にした deserialize_map で返事が返ることを
短い間隔で確かめる。ここはその土台の response_retry_call の振る舞いだけを見る
（rclpy は import しない。ホストで走る）。
"""
import os
import sys

sys.path.insert(0, os.path.join(
    os.path.dirname(__file__), '..', '..', 'th_config_manager',
    'th_config_manager'))

from slam_control_logic import (  # noqa: E402
    localization_retry_call, response_retry_call)


class _Clock:
    def __init__(self):
        self.t = 0.0

    def now(self):
        return self.t


def _scripted(clock, outcomes):
    """call_once の代役。1 回ごとに timeout_s だけ時計を進め outcomes を返す。"""
    timeouts = []
    remaining = list(outcomes)

    def call_once(timeout_s):
        timeouts.append(timeout_s)
        clock.t += timeout_s
        if remaining:
            return remaining.pop(0)
        return None, '応答がタイムアウトしました'
    return call_once, timeouts


def test_third_attempt_response_stops():
    """1・2 回目は応答なし → 3 回目で返事 → そこで止まる。"""
    clock = _Clock()
    call_once, timeouts = _scripted(clock, [
        (None, '応答がタイムアウトしました'),
        (None, '応答がタイムアウトしました'),
        ('RESPONSE', None),
    ])
    result, err = response_retry_call(
        call_once, total_timeout_sec=20.0, attempt_timeout_sec=2.0,
        now=clock.now)
    assert (result, err) == ('RESPONSE', None)
    assert timeouts == [2.0, 2.0, 2.0]


def test_stops_at_total_timeout():
    """返事が来なければ上限（20 秒）で打ち切る。1 回は 2 秒。"""
    clock = _Clock()
    call_once, timeouts = _scripted(clock, [])
    result, err = response_retry_call(
        call_once, total_timeout_sec=20.0, attempt_timeout_sec=2.0,
        now=clock.now)
    assert result is None and err is not None
    assert sum(timeouts) == 20.0
    assert all(t == 2.0 for t in timeouts)
    assert len(timeouts) == 10


def test_response_content_does_not_cause_retry():
    """返事が来たら中身に関わらず（失敗の result でも）呼び直さない。"""
    clock = _Clock()
    call_once, timeouts = _scripted(clock, [('FAILED', None)])
    result, err = response_retry_call(
        call_once, total_timeout_sec=20.0, attempt_timeout_sec=2.0,
        now=clock.now)
    assert (result, err) == ('FAILED', None)
    assert timeouts == [2.0]


def test_localization_retry_call_is_same_function():
    """既存の名前は汎用版へ委譲し、挙動が変わらないこと。"""
    clock = _Clock()
    call_once, timeouts = _scripted(clock, [
        (None, '応答がタイムアウトしました'),
        ('OK', None),
    ])
    result, err = localization_retry_call(
        call_once, total_timeout_sec=20.0, attempt_timeout_sec=3.0,
        now=clock.now)
    assert (result, err) == ('OK', None)
    assert timeouts == [3.0, 3.0]
