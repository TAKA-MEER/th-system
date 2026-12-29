"""test_manual_jog_lease_core.py — #43 / SM-3.1.2-011 の純関数試験。

MANUAL/RUN ではスティック自体が走行操作で、ジョグ介入（jog_active）は立たない。
そのため介入用のリース満了経路だけでは `sys.jog_lease_expired` が一度も出ず、
スティックを離しても RUN のまま残っていた。ここでは満了判定だけを縛る
（ノード側の配線は test_manual_jog_lease_node.py。ホストでは回さない）。
"""
import pytest

from th_state.state_core import is_manual_run, manual_run_jog_lease_expired

LEASE_MS = 1200
LAST_MS = 10_000


def _expired(mode="MANUAL", state="RUN", jog_active=False,
             now_ms=LAST_MS + LEASE_MS, last_jog_ms=LAST_MS,
             jog_lease_ms=LEASE_MS):
    return manual_run_jog_lease_expired(
        mode, state, jog_active, now_ms, last_jog_ms, jog_lease_ms)


def test_manual_run_at_boundary_expires():
    # 境界の値（ちょうど jog_lease_ms）で満了する。既存経路と同じ >= である。
    assert _expired(now_ms=LAST_MS + LEASE_MS) is True


def test_manual_run_before_boundary_does_not_expire():
    assert _expired(now_ms=LAST_MS + LEASE_MS - 1) is False
    assert _expired(now_ms=LAST_MS) is False


@pytest.mark.parametrize("mode,state", [
    ("MANUAL", "PAUSE"),
    ("IDLE", "NONE"),
    ("FOLLOW", "RUN"),
    ("REPLAY", "RUN"),
    ("TEACH_MANUAL", "PAUSE"),
    ("TEACH_FOLLOW", "REC"),
    ("ESTOP", "NONE"),
])
def test_other_mode_or_state_does_not_expire(mode, state):
    assert _expired(mode=mode, state=state) is False


def test_teach_manual_rec_expires():
    # D162・SM-3.1.2-165: 教示（手動）の REC も手を離したら一時停止。
    assert _expired(mode="TEACH_MANUAL", state="REC") is True


def test_jog_active_is_not_double_reported():
    # jog_active の間は既存経路（C-01/C-02）が落とす。ここから二重に出さない。
    assert _expired(jog_active=True) is False


def test_no_last_lease_does_not_expire():
    assert _expired(last_jog_ms=None) is False


def test_is_manual_run():
    assert is_manual_run("MANUAL", "RUN") is True
    assert is_manual_run("MANUAL", "PAUSE") is False
    assert is_manual_run("FOLLOW", "RUN") is False
