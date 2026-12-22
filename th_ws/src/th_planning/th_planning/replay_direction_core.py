"""
replay_direction_core.py
========================
教示再生の「向き」を決める純ロジック（D130。ROS2・numpy 非依存）。

正本は docs/plan/spec/Spec-transit.md §4.3。

言葉:
  - 始点・終点 … 経路を**記録した順**の最初と最後。画面の「始点へ／終点へ」もこれ。
  - reverse    … 始点へ向かう（点列を反転して辿る）。False は終点へ。
  - side       … 'start' | 'end'。どちらの端のまわりで探したか／どちらの端にいるか。

迷う場面は「向きを変えない・動かさない」側に倒す。
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Optional, Sequence, Tuple

Pose2D = Tuple[float, float, float]

START = 'start'
END = 'end'

PASSING = ('high', 'low_margin')


def _dist(a, b) -> float:
    return math.hypot(a[0] - b[0], a[1] - b[1])


def near_ends(points: Sequence[Pose2D], end_near_m: float) -> bool:
    """始点と終点が近い経路（一周・行って戻る・ごく短い経路）か。

    端の近い経路では、着いても向きを切り替えず、端の取り違えも判定しない
    （Spec-transit.md §4.3）。2 点に満たない経路もこちら（何も切り替えない）。
    """
    if len(points) < 2:
        return True
    return _dist(points[0], points[-1]) <= end_near_m


def end_side(points: Sequence[Pose2D], pose, end_near_m: float) -> str:
    """機体がどちらの端にいるか。'start'／'end'／''（途中・端の近い経路）。

    points は**記録順**。pose が無ければ ''。
    """
    if pose is None or near_ends(points, end_near_m):
        return ''
    ds = _dist(pose, points[0])
    de = _dist(pose, points[-1])
    if de <= end_near_m and de < ds:
        return END
    if ds <= end_near_m and ds <= de:
        return START
    return ''


def decide_reverse(points: Sequence[Pose2D], pose, end_near_m: float) -> bool:
    """決まった姿勢から向きを選ぶ。終点側にいるときだけ「始点へ」。

    始点側・途中・端の近い経路は「終点へ」。
    """
    return end_side(points, pose, end_near_m) == END


@dataclass
class EndResult:
    """片方の端のまわりを探した結果。"""
    side: str
    s: float
    m: float
    quality: str                # judge_localize の値。'high'/'low_margin'/'low'/'failed'
    pose: Optional[Pose2D]      # base_link の姿勢（map フレーム）。無ければ None
    laser_pose: Optional[Pose2D] = None
    on_route: bool = True       # 経路から resume_max_dist_m 以内か


@dataclass
class EndChoice:
    result: Optional[EndResult]  # 採る方。どちらも成立しなければ None
    quality: str                 # 採った方の quality、または 'low'／'failed'／'off_route'
    s: float
    m: float
    ambiguous: bool              # 「始点側か終点側か確かめてください」


def choose_end(results: Sequence[EndResult], end_near_m: float,
               end_margin: float) -> EndChoice:
    """両端の探索結果から、機体の位置として採る方を決める。

    - 成立（high／low_margin）したもののうち、s の高い方を機体の位置とみなす。
      それが経路の外なら 'off_route'（合い具合の低い経路の上の候補には乗り換えない。
      似た場所を経路の上だと思い込んで走り出さないため）。
    - もう一方が「別の場所」で s の差が end_margin 未満なら ambiguous。
      もう一方が m の不足で不成立（似た場所がある）でも同じに数える。
    - 同じ場所（end_near_m 未満）は 2 つと数えない。
    - 成立が無ければ、s 不足があれば 'low'（範囲を広げる）、無ければ 'failed'。
    """
    if not results:
        return EndChoice(None, 'failed', 0.0, 0.0, False)
    by_s = sorted(results, key=lambda r: -r.s)  # 同点は先（始点側）を先に
    passing = [r for r in by_s if r.quality in PASSING and r.pose is not None]
    if passing and not passing[0].on_route:
        r = passing[0]
        return EndChoice(None, 'off_route', r.s, r.m, False)
    if not passing:
        low = [r for r in by_s if r.quality == 'low']
        r = low[0] if low else by_s[0]
        return EndChoice(None, 'low' if low else 'failed', r.s, r.m, False)
    best = passing[0]
    ambiguous = False
    for other in by_s:
        if other is best or other.pose is None or other.quality == 'low':
            continue
        if _dist(other.pose, best.pose) < end_near_m:
            continue
        if best.s - other.s < end_margin:
            ambiguous = True
    return EndChoice(best, best.quality, best.s, best.m, ambiguous)


def flipped_index(points_new: Sequence[Pose2D], old_index: int, pose,
                  fresh: bool, end_near_m: float) -> int:
    """向きを変えたときの from_index（新しい点列の添字）。

    points_new は反転**後**の点列。old_index は反転前の from_index
    （＝区間 old_index→old_index+1 を辿っていた）。同じ区間は反転後の
    n-2-old_index から始まる。位置は探し直さない。

    fresh（まだ走っていない／着いた後）で、機体が新しい向きの出発端に
    いるときは 0 から（一周の経路の始点で、終わりの端に写らないように）。
    """
    n = len(points_new)
    if n == 0:
        return 0
    if fresh and pose is not None and _dist(pose, points_new[0]) <= end_near_m:
        return 0
    return max(0, min(n - 1, n - 2 - old_index))


def correction_accepts(found_pose, old_pose, end_near_m: float) -> bool:
    """反対の端で見つかった姿勢を「別の場所」として受け入れてよいか。

    向きだけ変わって位置が元のままになる道を作らない（SM-3.1.2-163）。
    """
    if found_pose is None:
        return False
    if old_pose is None:
        return True
    return _dist(found_pose, old_pose) > end_near_m
