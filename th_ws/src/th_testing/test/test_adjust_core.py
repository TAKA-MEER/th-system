"""test_adjust_core.py — th_measure/adjust_core の純コア試験。ROS 不要。

8-g P3（DetailedDesign-measure.md §6.4）。旋回は巻き戻さずに積み上げる
（3.5 rad が逆向きの近道を回らない）、並進は距離で向きを保つ。
"""
import math
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', 'th_measure'))

from th_measure.adjust_core import (SETTLE_CORRECT, SETTLE_DONE, SETTLE_WAIT,  # noqa: E402
                                    accumulate_yaw, heading_hold, measured_rate,
                                    translate_done,
                                    turn_done, turn_settle_step, turn_stop_now,
                                    turn_wzr, wrap_pi)


def test_wrap_and_accumulate_never_shortcut():
    # +3.5 rad の指示: ヨーが +π を超えて -π 側に回っても積み上げは +3.5 へ向かう。
    acc = 0.0
    prev = 0.0
    for yaw in [1.0, 2.0, 3.0, 3.14, -3.14, -2.5, -2.0]:
        acc = accumulate_yaw(yaw, prev, acc)
        prev = yaw
    # 最終ヨーは -2.0（≡ 4.28 rad）。積み上げは約 4.28 を超えて 3.5 を過ぎる。
    assert acc > 3.5
    assert turn_done(acc, 3.5, 0.9)
    # 負の指示は負に積む。
    acc2 = 0.0
    prev = 0.0
    for yaw in [-1.0, -2.0, -3.0, 3.14, 2.5]:
        acc2 = accumulate_yaw(yaw, prev, acc2)
        prev = yaw
    assert acc2 < -3.5


def test_wrap_boundaries():
    assert abs(wrap_pi(math.pi) - math.pi) < 1e-9
    assert abs(wrap_pi(-math.pi) - math.pi) < 1e-9 or abs(wrap_pi(-math.pi) + math.pi) < 1e-9
    # π をちょうど超えた増分は小さい負に丸まる（近道側）。
    assert abs(wrap_pi(3.2) - (3.2 - 2 * math.pi)) < 1e-9


def test_turn_sign_and_speed_cap():
    assert turn_wzr(0.0, 1.5, 1.2, 0.6, 0.4) > 0   # 左回りが正
    assert turn_wzr(0.0, -1.5, 1.2, 0.6, 0.4) < 0
    assert abs(turn_wzr(0.0, 0.1, 1.2, 0.6, 0.4)) >= 0.4  # 不感帯の上を保つ
    assert abs(turn_wzr(0.0, 10.0, 1.2, 0.6, 0.4)) <= 0.6


def test_done_tolerances():
    assert turn_done(1.5, 1.52, 0.09)
    assert not turn_done(0.0, 1.5, 0.09)
    assert not turn_done(-1.5, 1.5, 0.09)  # 逆向きは届いていない
    assert translate_done(0.30, 0.30, 0.02)
    assert translate_done(0.29, 0.30, 0.02)
    assert not translate_done(0.10, 0.30, 0.02)


def test_turn_tolerance_002_small_turns_move():
    """2026-12-09: ADJUST の旋回の許容差は adjust_turn_tolerance_rad（0.02）で、
    向き合わせの align_tolerance_rad（0.09）ではない。
    許容差 0.02 のとき目標 0.06 rad は 0.04 で終わらず 0.041 以上で終わる
    （許容差 0.09 なら 0.06 は始点で終わり＝動かない）。
    目標 0.05 の meas.turn は動く（積み上げ 0 では終わらない）。"""
    tol = 0.02
    assert not turn_done(0.039, 0.06, tol)      # 目標−許容差（0.04）に届く手前は終わらない
    assert turn_done(0.04, 0.06, tol)           # 目標−許容差で終わる
    assert turn_done(0.041, 0.06, tol)
    assert not turn_done(0.0, 0.05, tol)        # 0.05 の meas.turn は動く
    # 対照: 許容差 0.09 なら 0.05 も 0.06 も始点で終わる（＝動かない）。
    assert turn_done(0.0, 0.05, 0.09)
    assert turn_done(0.0, 0.06, 0.09)
    # 負の旋回も同じ。
    assert not turn_done(-0.039, -0.06, tol)
    assert turn_done(-0.04, -0.06, tol)


def test_done_overshoot_ends():
    # 1 周期で許容差を飛び越えたら終わる（abs では二度と終わらない）。
    assert translate_done(0.45, 0.30, 0.02)
    assert translate_done(1.0, 0.30, 0.02)
    assert not translate_done(0.27, 0.30, 0.02)  # 届く手前は終わらない
    # 旋回も飛び越えたら止める（戻すより止めるのが安全）。
    assert turn_done(1.8, 1.5, 0.09)
    assert not turn_done(-3.4, -3.5, 0.09)  # -3.4 は目標の手前
    assert turn_done(-3.8, -3.5, 0.09)  # 目標を過ぎた


def test_heading_hold():
    assert heading_hold(0.0, 0.0, 1.2, 0.6) == 0.0
    assert heading_hold(0.1, 0.0, 1.2, 0.6) < 0
    assert heading_hold(-0.1, 0.0, 1.2, 0.6) > 0
    assert abs(heading_hold(3.0, 0.0, 1.2, 0.6)) <= 0.6


def test_turn_stop_now_not_moving_does_not_stop_before_target():
    """TH-AM-04: 実測の角速度が 0（まだ動いていない）なら、積み上げが目標に
    届くまで止めない。許容差の手前の端でも止めない。"""
    assert not turn_stop_now(0.0, 0.037, 0.0, 0.14)
    assert not turn_stop_now(0.0, 0.2, 0.0, 0.14)
    assert not turn_stop_now(0.199, 0.2, 0.0, 0.14)
    assert not turn_stop_now(0.181, 0.2, 0.0, 0.14)   # 目標 − 許容差の外側でない
    assert turn_stop_now(0.2, 0.2, 0.0, 0.14)
    assert turn_stop_now(0.21, 0.2, 0.0, 0.14)


def test_turn_stop_now_leads_by_measured_rate_times_lead():
    """実測 0.4 rad/s・lead 0.14 なら 先読み分 0.056。目標 0.2 の 0.056 手前
    （積み上げ 0.144）で止め、それより手前では止めない。"""
    assert turn_stop_now(0.145, 0.2, 0.4, 0.14)
    assert turn_stop_now(0.1441, 0.2, 0.4, 0.14)
    assert not turn_stop_now(0.143, 0.2, 0.4, 0.14)
    assert not turn_stop_now(0.10, 0.2, 0.4, 0.14)
    # 先読み 0 なら積み上げが目標に達したときだけ。
    assert not turn_stop_now(0.199, 0.2, 0.4, 0.0)
    assert turn_stop_now(0.2, 0.2, 0.4, 0.0)
    # 角速度が大きいほど早く止める。
    assert turn_stop_now(0.12, 0.2, 0.6, 0.14)
    # 許容差の手前の端（目標 − 0.02 − 先読み）では止めない（目標の中央を狙う）。
    assert not turn_stop_now(0.2 - 0.02 - 0.056, 0.2, 0.4, 0.14)


def test_turn_stop_now_small_target_waits_for_motion():
    """fk の 0.0367 rad: 最低速 0.40 でも動き出す前（実測 0）には止めない。
    動き出して実測 0.4 になっても 0.0367 − 0.056 < 0 なので積み上げ 0 から止まる
    （先読みが目標より大きいだけで、実測が出るまでは止まらない）。"""
    assert not turn_stop_now(0.0, 0.0367, 0.0, 0.14)
    assert not turn_stop_now(0.005, 0.0367, 0.0, 0.14)
    assert turn_stop_now(0.005, 0.0367, 0.4, 0.14)


def test_turn_stop_now_negative_direction():
    # 負の向き（右回り。実測の角速度も負）。
    assert turn_stop_now(-0.145, -0.2, -0.4, 0.14)
    assert turn_stop_now(-0.1441, -0.2, -0.4, 0.14)
    assert not turn_stop_now(-0.143, -0.2, -0.4, 0.14)
    assert not turn_stop_now(-0.10, -0.2, -0.4, 0.14)
    assert not turn_stop_now(0.0, -0.037, 0.0, 0.14)
    assert not turn_stop_now(-0.199, -0.2, 0.0, 0.14)
    assert turn_stop_now(-0.2, -0.2, 0.0, 0.14)
    # 飛び越えも止める。
    assert turn_stop_now(-0.3, -0.2, -0.40, 0.14)
    assert turn_stop_now(0.3, 0.2, 0.40, 0.14)
    # 逆向きに動いている（実測の符号が逆）なら先読みで早く止めない。
    assert not turn_stop_now(0.15, 0.2, -0.4, 0.14)


def test_measured_rate():
    assert abs(measured_rate(0.02, 0.0, 0.05) - 0.4) < 1e-9
    assert abs(measured_rate(-0.02, 0.0, 0.05) + 0.4) < 1e-9
    # 時間差で割る（固定値でない）。
    assert abs(measured_rate(0.02, 0.0, 0.1) - 0.2) < 1e-9
    # 時間差が 0 以下なら 0。
    assert measured_rate(0.02, 0.0, 0.0) == 0.0
    assert measured_rate(0.02, 0.0, -0.05) == 0.0


def test_turn_settle_waits_then_done_when_inside():
    tol, sett = 0.02, 0.3
    assert turn_settle_step(0.0, sett, 0.0, tol, 0, 3) == SETTLE_WAIT
    # 待つ間は残りが内でも外でも待つ。
    assert turn_settle_step(0.299, sett, 0.0, tol, 0, 3) == SETTLE_WAIT
    assert turn_settle_step(0.299, sett, 0.5, tol, 0, 3) == SETTLE_WAIT
    assert turn_settle_step(0.3, sett, 0.0, tol, 0, 3) == SETTLE_DONE
    assert turn_settle_step(0.3, sett, 0.02, tol, 0, 3) == SETTLE_DONE
    assert turn_settle_step(0.3, sett, -0.02, tol, 0, 3) == SETTLE_DONE


def test_turn_settle_corrects_when_outside():
    tol, sett = 0.02, 0.3
    assert turn_settle_step(0.3, sett, 0.021, tol, 0, 3) == SETTLE_CORRECT
    assert turn_settle_step(0.3, sett, -0.021, tol, 0, 3) == SETTLE_CORRECT  # 行き過ぎも
    assert turn_settle_step(0.5, sett, 0.05, tol, 2, 3) == SETTLE_CORRECT


def test_turn_settle_correct_limit_ends_with_done():
    tol, sett = 0.02, 0.3
    assert turn_settle_step(0.3, sett, 0.05, tol, 3, 3) == SETTLE_DONE
    assert turn_settle_step(0.3, sett, -0.05, tol, 4, 3) == SETTLE_DONE
    # 上限 0 は回し直さない。
    assert turn_settle_step(0.3, sett, 0.05, tol, 0, 0) == SETTLE_DONE
