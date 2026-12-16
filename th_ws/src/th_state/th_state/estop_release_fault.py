"""estop_release_fault.py — UI 非常停止の解除判定に渡すフォルトの純粋ロジック（#64）

画面が非常停止を押している間は `/safety/estop_ui` に true を送り続ける。
読み込み直すと送らなくなり、safety_monitor はリース切れで
`UI_DISCONNECTED`（RECOVERABLE）を立てる（ラッチ自体は保つ。設計どおり）。

問題は解除の合図の扱いだった。解除の false は safety_monitor と
state_manager に同時に届く。state_manager が `ui.estop.release` を判定する
時点では `UI_DISCONNECTED` の解消（/safety/fault の active=false）がまだ
届いておらず、`ctx.fault_active` が true のままになる。そのため C-09
（guard `estop_resume_prev`）が偽になり、押下前のモードへ戻れずに
C-09b（IDLE・ラッチ破棄）へ落ちていた。

解除の合図が届いたこと自体が「画面とつながっている」証拠なので、
`ui.estop.release` を判定するときだけ、`UI_DISCONNECTED` を解消済みとして
数える。ただし他のフォルトが残っているときは従来どおり active のままで、
安全側に倒す（物理ボタン押下中は Context の hw_estop が別途塞ぐ）。

rclpy を import しない（`th_testing` から直接 pytest できる）。
呼び出し側（state_manager._build_context）は、ここで計算した値だけを
Context へ詰め、ラッチ済みの `self._fault_*` 自体は書き換えない。
"""
from __future__ import annotations

from typing import NamedTuple, Sequence, Tuple

UI_DISCONNECTED = "UI_DISCONNECTED"
UI_ESTOP_RELEASE = "ui.estop.release"
CRITICAL = "CRITICAL"


class EffectiveFault(NamedTuple):
    """Context へ入れる（fault_active, fault_severity, fault_type）。"""
    active: bool
    severity: str
    fault_type: str


def effective_fault_on_ui_release(
        event: str,
        fault_active: bool,
        fault_severity: str,
        fault_type: str,
        active_faults: Sequence[Tuple[str, str]]) -> EffectiveFault:
    """`ui.estop.release` の判定に使うフォルトを返す。

    入力は event・最新のフォルト（/safety/fault の最後の値）・
    /safety/active_faults の現在の（種別, 重大度）の列。

    - event が `ui.estop.release` 以外 → 最新フォルトをそのまま返す。
    - `UI_DISCONNECTED` 以外のフォルトが 1 つでも残っている → active のまま。
      代表は残っているフォルトから選ぶ（CRITICAL があればそれを優先）。
      最新フォルトが `UI_DISCONNECTED` でも、残っているフォルトの
      type / severity を入れる。
    - 残っているのが `UI_DISCONNECTED` だけ → 解消済み
      （active=False・severity ""・type ""）。
    - active_faults が空（未受信・到着前）で最新フォルトが
      `UI_DISCONNECTED` → 解消済み。空で別の種別 → そのまま。
    """
    unchanged = EffectiveFault(bool(fault_active), fault_severity, fault_type)
    if event != UI_ESTOP_RELEASE:
        return unchanged

    others = [(t, s) for (t, s) in active_faults if t != UI_DISCONNECTED]
    if others:
        # CRITICAL があれば代表にし、無ければ残っている最初のものを代表にする。
        chosen = next(((t, s) for (t, s) in others if s == CRITICAL), others[0])
        return EffectiveFault(True, chosen[1], chosen[0])

    if active_faults:
        # 残っているのは UI_DISCONNECTED だけ。ただし最新フォルトが別の種別で
        # active なら、active_faults の方が古い（到着前）可能性があるため
        # 安全側にそのまま返す。
        if unchanged.active and fault_type not in ("", "NONE", UI_DISCONNECTED):
            return unchanged
        return EffectiveFault(False, "", "")

    # active_faults が空（未受信・到着前）。最新フォルトを見る。
    if unchanged.active and fault_type == UI_DISCONNECTED:
        return EffectiveFault(False, "", "")
    return unchanged
