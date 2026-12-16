"""measure_sim_fake の待ち・送り直し（#28）。ROS 無しで走る。

純コア（measure_sim_fake_core）と、代役の本体が実際にそれを呼ぶ配線の両方を縛る。
"""
import importlib.util
import os
import sys
import types
from types import SimpleNamespace as NS

SCRIPTS = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..', 'scripts'))
if SCRIPTS not in sys.path:
    sys.path.insert(0, SCRIPTS)

import measure_sim_fake_core as core  # noqa: E402


def _load_script():
    """rclpy などを空の代役に差し替えて代役の本体を読み込む。"""
    names = ['rclpy', 'rclpy.node', 'rclpy.qos', 'rclpy.executors',
             'geometry_msgs', 'geometry_msgs.msg', 'th_system_msgs',
             'th_system_msgs.msg', 'th_system_msgs.srv']
    saved = {n: sys.modules.get(n) for n in names}
    try:
        for n in names:
            sys.modules[n] = types.ModuleType(n)
        sys.modules['rclpy.node'].Node = type('Node', (), {})
        for k in ('QoSDurabilityPolicy', 'QoSHistoryPolicy', 'QoSProfile', 'QoSReliabilityPolicy'):
            setattr(sys.modules['rclpy.qos'], k, object)
        sys.modules['geometry_msgs.msg'].Twist = object
        for k in ('ActiveScreen', 'MeasureHeartbeat', 'MeasureResult', 'MeasureStatus', 'SystemState'):
            setattr(sys.modules['th_system_msgs.msg'], k, object)
        for k in ('MeasureCommand', 'UiTrigger'):
            setattr(sys.modules['th_system_msgs.srv'], k, object)
        spec = importlib.util.spec_from_file_location(
            'measure_sim_fake_under_test', os.path.join(SCRIPTS, 'measure_sim_fake.py'))
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod
    finally:
        for n, m in saved.items():
            if m is None:
                sys.modules.pop(n, None)
            else:
                sys.modules[n] = m


script = _load_script()


class Clock:
    def __init__(self):
        self.t = 0.0
        self.sleeps = []

    def now(self):
        return self.t

    def sleep(self, d):
        self.sleeps.append(d)
        self.t += d


# ── 純コア ────────────────────────────────────────────────
def test_link_ready():
    assert not core.link_ready(None)
    assert not core.link_ready(NS(link_ok=False))
    assert core.link_ready(NS(link_ok=True))


def test_should_retry_only_link_lost_within_limit():
    assert core.should_retry(False, 'measure_link_lost', 0.0)
    assert core.should_retry(False, 'measure_link_lost', 9.9)
    assert not core.should_retry(False, 'measure_link_lost', 10.0)
    assert not core.should_retry(True, 'measure_link_lost', 0.0)
    assert not core.should_retry(False, 'bad_argument', 0.0)
    assert not core.should_retry(False, 'measure_version_mismatch', 0.0)
    assert not core.should_retry(False, None, 0.0)


def test_retry_until_accepted_every_200ms():
    c = Clock()
    results = [(False, 'measure_link_lost')] * 3 + [(True, '')]
    calls = []

    def send():
        calls.append(c.now())
        return results[len(calls) - 1]

    assert core.send_goto_with_retry(send, c.now, c.sleep) == (True, '')
    assert len(calls) == 4
    assert c.sleeps == [0.2, 0.2, 0.2]


def test_no_retry_on_other_reason():
    c = Clock()
    calls = []

    def send():
        calls.append(1)
        return False, 'bad_argument'

    assert core.send_goto_with_retry(send, c.now, c.sleep) == (False, 'bad_argument')
    assert len(calls) == 1 and c.sleeps == []


def test_retry_gives_up_after_10s():
    c = Clock()
    calls = []

    def send():
        calls.append(1)
        return False, 'measure_link_lost'

    assert core.send_goto_with_retry(send, c.now, c.sleep) == (False, 'measure_link_lost')
    assert 40 <= len(calls) <= 60
    assert 9.9 <= c.t <= 10.4


def test_default_cid_differs_per_start_and_explicit_kept():
    assert core.default_cid(1000.0) != core.default_cid(1000.5)
    assert core.default_cid(1000.0) != 'sim-goal-1'
    assert core.resolve_cid('mine') == 'mine'
    assert core.resolve_cid(None, now=5.0) == core.default_cid(5.0)


# ── 代役の本体が純コアを呼んでいること ──────────────────────────
class FakeNode:
    def __init__(self, link_after, replies, clock):
        self.link_after = link_after      # この時刻から link_ok
        self.replies = list(replies)
        self.clock = clock
        self.trigger_times = []

    def latest_status(self):
        return NS(link_ok=self.clock.now() >= self.link_after)

    def call_trigger(self, trig, arg, timeout=10.0):
        self.trigger_times.append(self.clock.now())
        acc, reason = self.replies.pop(0) if len(self.replies) > 1 else self.replies[0]
        return NS(accepted=acc, reject_reason_key=reason)


def _step(node, c, deadline=100.0):
    out = {}
    ok = script.goto_step(node, deadline, out, clock=c.now, sleep=c.sleep)
    return ok, out


def test_script_waits_for_link_before_goto():
    c = Clock()
    n = FakeNode(1.0, [(True, '')], c)
    ok, out = _step(n, c)
    assert ok and out['goto_accepted']
    assert n.trigger_times[0] >= 1.0


def test_script_stops_when_link_never_ok():
    c = Clock()
    n = FakeNode(1e9, [(True, '')], c)
    ok, out = _step(n, c, deadline=3.0)
    assert not ok and out['error'] == 'link_not_ok'
    assert n.trigger_times == []


def test_script_retries_link_lost_then_accepts():
    c = Clock()
    n = FakeNode(0.0, [(False, 'measure_link_lost'), (False, 'measure_link_lost'), (True, '')], c)
    ok, out = _step(n, c)
    assert ok and out['goto_accepted'] and len(n.trigger_times) == 3


def test_script_does_not_retry_other_reason():
    c = Clock()
    n = FakeNode(0.0, [(False, 'bad_argument')], c)
    ok, out = _step(n, c)
    assert ok and not out['goto_accepted'] and out['goto_reject_reason'] == 'bad_argument'
    assert len(n.trigger_times) == 1


def test_script_default_cid_unique_and_explicit_kept():
    a = script.parse_args([])
    assert a.cid.startswith('sim-goal-')
    assert a.cid != 'sim-goal-1'
    assert script.parse_args(['--cid', 'x1']).cid == 'x1'
