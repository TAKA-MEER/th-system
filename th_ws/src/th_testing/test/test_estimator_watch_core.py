"""test_estimator_watch_core.py — 推定の落ちを数える純コア（Spec-safety §3.5.0 D）。

プロセスは (pid, 起動時刻) の組を偽物で渡す。/proc は読まない（ホストで走る）。
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', 'th_config_manager'))

from th_config_manager.estimator_watch_core import EstimatorWatch  # noqa: E402


class Procs:
    def __init__(self, *ids):
        self.ids = set(ids)
        self.scans = 0

    def scan(self):
        self.scans += 1
        return sorted(self.ids)

    def alive(self, identity):
        return identity in self.ids


A, B, C = (10, 100), (11, 200), (12, 300)


def _observe(w, p, planned=False):
    return w.observe(p.scan, p.alive, planned)


def _watching(*ids):
    w, p = EstimatorWatch(), Procs(*ids)
    _observe(w, p)
    return w, p


def test_never_seen_is_not_counted():
    w, p = EstimatorWatch(), Procs()
    assert not _observe(w, p)
    assert not _observe(w, p)
    assert (w.count, w.seen) == (0, False)


def test_alive_known_does_not_scan_everything():
    w, p = _watching(A)
    scans = p.scans
    _observe(w, p)
    _observe(w, p)
    assert p.scans == scans


def test_disappearance_counts_at_once_and_only_once():
    w, p = _watching(A)
    p.ids = set()
    assert _observe(w, p)
    assert w.count == 1
    assert not _observe(w, p)
    p.ids = {B}                      # 起き直り
    assert not _observe(w, p)
    assert w.count == 1


def test_fast_replacement_between_observations_counts():
    w, p = _watching(A)
    p.ids = {B}
    assert _observe(w, p)
    assert w.count == 1


def test_reused_pid_is_another_process():
    w, p = _watching(A)
    p.ids = {(A[0], 999)}
    assert _observe(w, p)


def test_own_kill_is_not_counted_even_while_dying():
    w, p = _watching(A)
    w.planned_kill([A])
    assert not _observe(w, p)        # 終了の途中（まだ居る）
    p.ids = set()
    assert not _observe(w, p)
    p.ids = {B}
    assert not _observe(w, p)
    assert w.count == 0


def test_successor_of_own_kill_is_watched():
    w, p = _watching(A)
    w.planned_kill([A])
    p.ids = {B}
    _observe(w, p, planned=True)     # 計画の窓の中で後継を覚える
    p.ids = {C}                      # 窓を下ろした直後に落ちて起き直った
    assert _observe(w, p)
    assert w.count == 1


def test_loss_inside_planned_window_counts_after_it():
    w, p = _watching(A)
    p.ids = {B}
    assert not _observe(w, p, planned=True)
    assert w.count == 0
    assert _observe(w, p)
    assert w.count == 1


def test_each_crash_counts():
    w, p = _watching(A)
    p.ids = {B}
    _observe(w, p)
    p.ids = {C}
    _observe(w, p)
    assert w.count == 2
