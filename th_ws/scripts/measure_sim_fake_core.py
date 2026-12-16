"""measure_sim_fake の待ち・送り直しの判断（ROS を使わない純コア。#28）。"""
import time

RETRY_REASON = 'measure_link_lost'  # この理由の間だけ送り直す
RETRY_INTERVAL_S = 0.2
RETRY_LIMIT_S = 10.0


def default_cid(now=None):
    """起動ごとに違う command_id（台帳の重複 bad_argument を避ける）。"""
    t = time.time() if now is None else now
    return 'sim-goal-%d' % int(t * 1000)


def resolve_cid(cid, now=None):
    """--cid を明示したときはそのまま。無ければ起動ごとの番号。"""
    return cid if cid else default_cid(now)


def link_ready(status):
    """/measure/status を受け、測定機能の生存を機体側が認めている。"""
    return status is not None and bool(status.link_ok)


def should_retry(accepted, reason, elapsed_s, limit_s=RETRY_LIMIT_S):
    """ui.goto の拒否を送り直すか。measure_link_lost だけ、上限まで。"""
    if accepted:
        return False
    if reason != RETRY_REASON:
        return False
    return elapsed_s < limit_s


def send_goto_with_retry(send, clock, sleep, interval_s=RETRY_INTERVAL_S,
                         limit_s=RETRY_LIMIT_S):
    """send() が (accepted, reason) を返す。送り直した最後の結果を返す。"""
    start = clock()
    while True:
        accepted, reason = send()
        if not should_retry(accepted, reason, clock() - start, limit_s):
            return accepted, reason
        sleep(interval_s)
