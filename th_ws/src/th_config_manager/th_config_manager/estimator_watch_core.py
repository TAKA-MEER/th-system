"""estimator_watch_core.py — 自己位置推定のプロセスの落ちを PID で数える純粋コア。

Spec-safety.md §3.5.0 の D（計画していない入れ替わり）。rclpy と /proc を
import しない（調べる手段は呼び出し側が渡す）。

プロセス 1 つは (pid, 起動時刻) で表す（PID の使い回しを別のプロセスとして扱う）。
"""


class EstimatorWatch:
    """覚えたプロセスが居なくなった回数を数える。

    - 一度も見ていない間は数えない（推定を起動しない構成がある）
    - 自分で kill した分（planned_kill）は数えない。サービスの見え方や計画の印の
      上げ下げの順に依らない
    - 計画的な再起動の間（planned=True）は居なくなったかを判定せず、後継を
      覚えるだけ。窓の中で後継が落ちた場合は、窓の後の最初の観測で数える
    - 1 回の落ち（居なくなる→起き直る）で 1 だけ。居なくなった時点で増やす
    """

    def __init__(self):
        self.count = 0
        self.seen = False
        self._known = frozenset()
        self._killed = frozenset()

    def running(self, is_alive) -> bool:
        """覚えたプロセス（自分で kill した分は除く）が今も全部生きているか。"""
        return bool(self._known) and all(is_alive(i) for i in self._known)

    def planned_kill(self, identities) -> None:
        """これから（または今）自分で終了させるプロセスを伝える。"""
        identities = frozenset(identities)
        self._killed |= identities
        self._known -= identities

    def observe(self, scan, is_alive, planned: bool = False) -> bool:
        """1 回観測する。落ちを新しく数えたら True。

        scan() は今いる推定の識別子の一覧（全プロセスを調べる。重い）、
        is_alive(識別子) は覚えた 1 つがまだ同じプログラムで生きているか（軽い）。
        覚えた分が全部生きていれば scan は呼ばない。
        """
        if self._known:
            if all(is_alive(i) for i in self._known):
                return False
            if planned:
                return False
        current = frozenset(scan())
        self._killed &= current   # 消えた分は忘れる
        lost = bool(self._known)
        self._known = current - self._killed
        if self._known:
            self.seen = True
        if lost:
            self.count += 1
        return lost
