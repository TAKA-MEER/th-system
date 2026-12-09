"""adjust_core.py — measure_adjuster の純粋コア（8-g P3）。

正本は docs/plan/detailed/DetailedDesign-measure.md §6.4 と
docs/plan/spec/Spec-modes.md SM-3.1.2-127・-128・-136・-137。

- 旋回は始点からのヨーの変化を巻き戻さずに積み上げて比べる（目標を
  (-π, π] に丸めると π を超える指示が逆向きの近道を回る）。
- 並進は始点からの進んだ距離で、間は向きを保つ。

ROS2 を import しない（`th_state/state_core.py` と同じ制約）。
"""
from __future__ import annotations

import math


def wrap_pi(angle: float) -> float:
    """角度を (-π, π] へ巻き戻す。"""
    return math.atan2(math.sin(angle), math.cos(angle))


def accumulate_yaw(yaw: float, prev_yaw: float, accumulated: float) -> float:
    """前回のヨーからの増分（巻き戻さずに）を accumulated へ足す。"""
    return accumulated + wrap_pi(yaw - prev_yaw)


def turn_done(accumulated: float, target: float, tolerance: float) -> bool:
    """積み上げた旋回角度が目標に許容差で届いたか（符号を問わず一致）。

    飛び越え（符号を過ぎる方向へ進んだ）も終わりとする。飛び越えたら
    turn_wzr の符号が逆になり戻ってくる（往復）ため、translate のように
    進み続けることはないが、使わない odom の跳びで目標の向こう側に
    落ちたときも戻すより止めるのが安全なため、こちらも超えたら終わる。"""
    if target >= 0:
        return accumulated >= target - tolerance
    return accumulated <= target + tolerance


def measured_rate(accumulated: float, prev_accumulated: float,
                  dt_s: float) -> float:
    """odom の積み上げの差分 ÷ 時間差で測った角速度（TH-AM-04）。

    時間差が 0 以下（最初の周期・時計の乱れ）なら 0（動いていない扱い）。"""
    if dt_s <= 0.0:
        return 0.0
    return (accumulated - prev_accumulated) / dt_s


def turn_stop_now(accumulated: float, target: float, w_meas: float,
                  lead_s: float) -> bool:
    """旋回を止めるか（TH-AM-04）。止めたあとの惰性の分だけ早く止める。

    惰性は odom から測った角速度 × lead_s（指令の角速度ではない。まだ
    動いていなければ 0 で、積み上げが目標に届くまで止めない）。
    `積み上げ + 惰性` が目標に達した（飛び越えた）ら止める。狙いは目標の
    中央で、許容差の手前の端では止めない。"""
    predicted = accumulated + w_meas * lead_s
    if target >= 0:
        return predicted >= target
    return predicted <= target


SETTLE_WAIT = 'wait'
SETTLE_DONE = 'done'
SETTLE_CORRECT = 'correct'


def turn_settle_step(elapsed_s: float, settle_s: float, remaining: float,
                     tolerance: float, corrections: int,
                     correct_max: int) -> str:
    """止めたあとの確かめの段（TH-AM-03）。

    settle_s の間は待つ。そのあと残り（目標 − 積み上げ）が許容差の内なら
    完了、外なら回し直し。回し直しが correct_max 回に達していたら
    今の積み上げのまま完了（fk が見て出し直す）。"""
    if elapsed_s < settle_s:
        return SETTLE_WAIT
    if abs(remaining) <= tolerance:
        return SETTLE_DONE
    if corrections >= correct_max:
        return SETTLE_DONE
    return SETTLE_CORRECT


def translate_done(distance: float, target: float, tolerance: float) -> bool:
    """進んだ距離が目標に許容差で届いたか。

    1 周期で許容差を飛び越えた（odom の跳び・遅れ）ときも終わる。
    abs では二度と終わらず締め切りまで進み続けてしまうため。"""
    return distance >= target - tolerance


def turn_wzr(accumulated: float, target: float, kp: float,
             w_max: float, w_min: float) -> float:
    """旋回の角速度指令（正＝左回り）。大きさは [w_min, w_max] に収める
    （venue_nav_core.align_cmd_wz と同じ，不感帯の上を保つ）。"""
    err = target - accumulated
    if w_min > w_max:
        w_min = w_max
    magnitude = min(w_max, max(w_min, abs(kp * err)))
    return math.copysign(magnitude, err) if err != 0 else 0.0


def heading_hold(yaw: float, start_yaw: float, kp: float, w_max: float) -> float:
    """並進の間の向き保持（yaw のずれを打ち消す角速度）。"""
    err = wrap_pi(start_yaw - yaw)
    return max(-w_max, min(w_max, kp * err))
