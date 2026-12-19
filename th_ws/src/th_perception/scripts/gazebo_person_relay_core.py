"""
gazebo_person_relay_core.py
================================
ROS2 非依存の純粋ロジック: gazebo_person_relay の is_lost の
False→True の変わり目で evt.target_lost を出すかの判定だけを持つ。

person_tracker_bridge と同じ意味にする:
  - 起動直後から見えていない場合は出さない（まだ対象がいないだけ）。
  - 見えてから見えなくなった瞬間に 1 回だけ出す。
  - 見失っている間は繰り返さない。
  - また見えてから再度見えなくなったら、もう 1 回出す。
"""
from __future__ import annotations

import math
from dataclasses import dataclass

# 「人を消す」で床下（z=-5 など）へ退かした人を見えている扱いにしない境目。
UNDERGROUND_Z_MAX_M = -0.5


def is_actor_underground(z, threshold_m: float = UNDERGROUND_Z_MAX_M) -> bool:
    """人物の高さが床より十分下（床下へ退かした）か。有限でない値は False。"""
    try:
        value = float(z)
    except (TypeError, ValueError):
        return False
    return math.isfinite(value) and value <= float(threshold_m)


@dataclass
class LostEdgeState:
    """直前の publish の is_lost。まだ一度も publish していなければ None。"""
    prev_is_lost: bool | None = None


def lost_edge_step(state: LostEdgeState, is_lost: bool) -> tuple[LostEdgeState, bool]:
    """(新しい状態, evt.target_lost を出すか) を返す。"""
    should_emit = bool(is_lost) and state.prev_is_lost is False
    state.prev_is_lost = bool(is_lost)
    return state, should_emit
