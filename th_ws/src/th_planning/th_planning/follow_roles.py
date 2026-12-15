"""
follow_roles.py — (モード, 状態) → follow_runner の役割の写像（WP-TRANSIT-04）。

DetailedDesign-transit §0.0・§3.8 が正。この表が唯一の定義で、
``follow_runner`` はここを引いて CONFIRM / RUN のどちらを純コアに渡すか、
軌跡を捨てるか保つか、ロストを出し直すかを決める。

役割:
  confirm : 角速度だけ（v=0）で対象を向く。純コアには CONFIRM を渡す。
  run     : 軌跡追従で走る。純コアには RUN を渡す。
  pause   : 出さない。ただし軌跡へ対象の点を足し続ける。
  hold    : 出さない。軌跡は保つ（FINISH。本番では「やめる」で PAUSE へ戻れる）。
  none    : 出さない。軌跡は捨てる（SELECT／ROUTE_SEL／SAVING*／SAVED／モード外）。

FOLLOW の写像は WP-TRANSIT-03 の挙動そのもの（変えない）。
PREP は WP-TRANSIT-04 の範囲外なので現行どおり none（沈黙）。
"""

CONFIRM = "confirm"
RUN = "run"
PAUSE = "pause"
HOLD = "hold"
NONE = "none"

# (mode, state) → 役割。載っていない組は NONE。
_ROLE_TABLE = {
    # FOLLOW（既存の挙動。SELECT は従来どおり軌跡を捨てる）
    ("FOLLOW", "CONFIRM"): CONFIRM,
    ("FOLLOW", "RUN"): RUN,
    ("FOLLOW", "PAUSE"): PAUSE,
    # TEACH_FOLLOW（§3.8）
    ("TEACH_FOLLOW", "CONFIRM"): CONFIRM,
    ("TEACH_FOLLOW", "REC"): RUN,
    ("TEACH_FOLLOW", "PAUSE"): PAUSE,
    ("TEACH_FOLLOW", "CONFIRM_PAUSE"): CONFIRM,
    ("TEACH_FOLLOW", "FINISH"): HOLD,
}


def follow_role(mode: str, state: str) -> str:
    """(mode, state) の役割。表に無い組（TEACH_FOLLOW/RUN 等）は NONE。"""
    return _ROLE_TABLE.get((mode, state), NONE)


# TEACH_FOLLOW で「入るたびに見失いを判定し直す」走る状態（§3.8）。
# PAUSE に入ったときは判定し直さない（選ぶ直すまで evt.target_lost は 1 回だけ）。
LOST_RECHECK_STATES = frozenset({
    ("TEACH_FOLLOW", "REC"),
    ("TEACH_FOLLOW", "CONFIRM"),
    ("TEACH_FOLLOW", "CONFIRM_PAUSE"),
})


def is_lost_recheck(mode: str, state: str) -> bool:
    return (mode, state) in LOST_RECHECK_STATES


# PAUSE の間（CONFIRM_PAUSE を含む）は対象の点を軌跡へ足し続ける（§1.4・§3.8）。
# 記録として残すのは route_recorder の役目で、ここは追従の軌跡だけ。
_TRAIL_ADD_STATES = frozenset({
    ("FOLLOW", "PAUSE"),
    ("TEACH_FOLLOW", "PAUSE"),
    ("TEACH_FOLLOW", "CONFIRM_PAUSE"),
})


def adds_trail_points(mode: str, state: str) -> bool:
    return (mode, state) in _TRAIL_ADD_STATES


def keeps_trail(mode: str, state: str) -> bool:
    """軌跡を保つ役割か（pause / hold / confirm の CONFIRM_PAUSE と run の再開元）。"""
    role = follow_role(mode, state)
    return role in (PAUSE, HOLD, RUN) or adds_trail_points(mode, state)
