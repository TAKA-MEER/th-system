"""test_depth_link_core.py — デプスカメラの途絶の判定（DetailedDesign-depthcamera.md §8）。ROS 不要。"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'th_state'))
from th_state.depth_link_core import DepthLink  # noqa: E402


def feed(d, t0, t1, step=100):
    """t0〜t1 に step ごとに受信し、毎回 update する。update が真を返した時刻の一覧を返す。"""
    hits = []
    for t in range(t0, t1 + 1, step):
        d.on_receive(t)
        if d.update(t):
            hits.append(t)
    return hits


def idle(d, t0, t1, step=100):
    return [t for t in range(t0, t1 + 1, step) if d.update(t)]


def link():
    return DepthLink(lost_ms=2000, back_ms=3000)


def test_never_connected_never_lost():
    d = link()
    assert idle(d, 0, 60000) == []
    assert d.state == 'none' and d.age_ms(60000) is None


def test_becomes_ok_after_back_ms_of_continuous_frames():
    d = link()
    assert feed(d, 1000, 3900) == [] and d.state == 'none'
    feed(d, 4000, 4000)
    assert d.state == 'ok' and d.age_ms(4050) == 50


def test_a_few_frames_at_start_do_not_count():
    d = link()
    feed(d, 0, 1000)
    assert idle(d, 1100, 20000) == [] and d.state == 'none'     # 使えたことが無いので途絶ではない
    feed(d, 20100, 23000)
    assert d.state == 'none'                                     # 数え直し
    feed(d, 23100, 23100)
    assert d.state == 'ok'


def test_lost_is_reported_exactly_once_at_the_limit():
    d = link()
    feed(d, 0, 3000)
    assert idle(d, 3100, 4999) == [] and d.state == 'ok'
    assert d.update(4999) is False
    assert d.update(5000) is True and d.state == 'lost'
    assert idle(d, 5100, 30000) == [] and d.state == 'lost'
    assert d.age_ms(30000) == 27000


def test_short_gap_is_not_lost():
    d = link()
    feed(d, 0, 3000)
    assert idle(d, 3100, 4900) == []
    assert feed(d, 4950, 6000) == [] and d.state == 'ok'


def test_returning_camera_must_be_steady_before_it_can_be_lost_again():
    d = link()
    feed(d, 0, 3000)
    assert d.update(5000) is True
    for k in range(5):                                           # 1 秒映って 4 秒消える
        t = 6000 + k * 5000
        assert feed(d, t, t + 1000) == [] and d.state == 'lost'
        assert idle(d, t + 1100, t + 4900) == []
    assert feed(d, 40000, 43000) == [] and d.state == 'ok'
    assert idle(d, 43100, 46000) == [45000]


def test_a_stalled_receiver_is_not_a_lost_camera():
    """PC が固まって update が呼ばれず、再開した直後に受信が先に来たときは途絶にしない。"""
    d = link()
    feed(d, 0, 3000)
    d.on_receive(9000)
    assert d.update(9000) is False and d.state == 'ok'


def test_clock_going_back_does_not_report_lost():
    d = link()
    feed(d, 100000, 103000)
    assert d.state == 'ok'
    assert d.update(500) is False
    assert feed(d, 600, 2000) == []
    assert d.state == 'ok' and d.age_ms(2000) == 0
    assert idle(d, 2100, 4000) == [4000]


def test_clock_going_back_before_the_camera_is_ready():
    d = link()
    feed(d, 100000, 101000)
    feed(d, 500, 3400)
    assert d.state == 'none'
    feed(d, 3500, 3500)
    assert d.state == 'ok'
