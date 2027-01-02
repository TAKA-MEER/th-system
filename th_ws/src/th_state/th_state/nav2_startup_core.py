"""nav2_startup_core.py — Nav2 の起動が途中で止まったかの判断（rclpy を import しない）

Nav2 の lifecycle_manager（Humble）は change_state の返事を時間制限なしで待つ。起動時に
返事が 1 つ失われると待ち続け、残りのノードが有効にならない（#95。経路が一度も出ない）。
全部の状態が分かっていて、動いている途中のノードも無いのに、しばらく進まなければ
「止まった」とみなし、残りの遷移を順に返す。
"""
from __future__ import annotations

# lifecycle_msgs/msg/State の PRIMARY_STATE_*・Transition の TRANSITION_*
# （値は test_nav2_startup_guard_node.py が本物の Nav2 で確かめる）
UNCONFIGURED, INACTIVE, ACTIVE, FINALIZED = 1, 2, 3, 4
CONFIGURE, ACTIVATE = 1, 3

DONE = 'done'          # 全部有効。見張りを終える
WAIT = 'wait'
GIVE_UP = 'give_up'    # 終了したノードがある。起動し直すしかない


class StartupWatch:
    def __init__(self, names, stall_s: float = 20.0):
        self._names = list(names)
        self._stall_s = stall_s
        self._last = None
        self._since = None
        self._took_over = False

    def step(self, states: dict, now: float):
        """states は {名前: 状態 id}。返事の無いノードは None。

        戻り値は DONE / WAIT / GIVE_UP か、(名前, 遷移 id)。
        """
        seen = tuple(states.get(n) for n in self._names)
        if all(s == ACTIVE for s in seen):
            return DONE
        if FINALIZED in seen:
            return GIVE_UP
        # 返事が無い・遷移の途中（TF を待つ activate など）は、止まったのではなく進行中
        if any(s not in (UNCONFIGURED, INACTIVE, ACTIVE) for s in seen):
            self._last = None
            return WAIT
        if seen != self._last:
            self._last, self._since = seen, now
            if not self._took_over:
                return WAIT
        elif now - self._since < self._stall_s:
            return WAIT
        self._took_over = True
        self._since = now  # 同じ状態のままなら、stall_s 後にもう一度試す
        for want, transition in ((UNCONFIGURED, CONFIGURE), (INACTIVE, ACTIVATE)):
            for name, state in zip(self._names, seen):
                if state == want:
                    return name, transition
        return WAIT
