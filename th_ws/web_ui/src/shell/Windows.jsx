// shell/Windows.jsx — host for W-1..W-6 (DetailedDesign-webui.md §6).
//
// W-1 (fault/estop) and W-2 (carry) are implemented generically from
// /system/state + /safety/fault + generated/attributes.json, per §6.2
// ("the choices come from state + the attribute table; never hardcoded per
// screen", F-34/U-6). All three are derivable from fields already in this
// packet's interface contract (SystemState.mode/state/estop_ui/estop_hw,
// FaultStatus.active/fault_type), so they work with no screens at all.
//
// W-1 originally only fired for mode === 'ESTOP' (WP-UI-01, before
// /safety/fault was in the interface contract). WP-UI-02 generalizes it: a
// recoverable fault also opens W-1 while it holds the current mode in
// PAUSE (C-03 -- DetailedDesign-state.md §4.1), without changing mode. Both
// cases share the same window (per §6.2 "the same window turns into
// resume?", E-5) and the same resumeChoices(mode, attributes) lookup --
// only the body copy (what happened) and the resolved-condition differ.
//
// W-4 (confirm) is a generic host: shell/confirmWindow.js's context gives a
// screen a `mountNode` DOM ref (rendered here, inside #overlay so it shares
// the header's stacking context -- U-1) to portal its own content into.
// This lets the shutdown flow (WP-UI-02) and later screens' confirm/reject
// dialogs share this file's z-order guarantees without Windows.jsx needing
// to know anything about their content.
//
// W-3 (guide banner) is driven by /system/effect via shell/useGuideBanner.js
// (1b-6, SG-B2) and rendered here into #winGuide. W-6 (manual panel)
// still needs screen-supplied content (a jog target); W-6's
// panel body lives below.
//
// All of #overlay / #winGuide / #jogWin are direct children of #app. #winGuide
// と #jogWin は absolute で本文に重ねる（theme.css。流れに入れないので出入りで
// 本文は動かない）ため、JSX のどこに置いても位置は変わらず、同じ Fragment に置ける。
import { useEffect, useState } from 'react'
import { useJogWinPlacement } from './useJogWinPlacement.js'
import { resumeChoices, HOLD_PAUSE_REASONS } from './limits.js'
import { unionFaultTypes } from './stateBand.js'
import { faultWindowPlan } from './faultWindow.js'
import FaultDiagram from './FaultDiagram.jsx'
import { faultShortLabel } from '../i18n/faults.js'
import { needsArmConfirmForExit } from '../modes/armConfirm.js'
import { reasonLabel } from '../i18n/reasons.js'
import {
  W6_TITLE, W6_CLOSE, W6_AUTO_BRAKE_LABEL,
  W6_AUTO_BRAKE_ON, W6_AUTO_BRAKE_OFF, W6_AUTO_BRAKE_UNKNOWN,
  S60_ARM_TOGGLE_TITLE, S60_ARM_QUESTION, S60_ARM_CANCEL, S60_ARM_OK,
} from '../i18n/screens.js'
import { autoBrakeLabelKey } from './autoBrake.js'
import AutoBrakeToggle from '../parts/AutoBrakeToggle.jsx'
import JogConsole from '../parts/JogConsole.jsx'
import { isInZoneScreen } from '../screens/screenZone.js'
import ArmedButton from '../parts/ArmedButton.jsx'
import ReasonButton from '../parts/ReasonButton.jsx'
import { routeDisplayName } from '../parts/routeDisplayName.js'
import GuideBanner from './GuideBanner.jsx'
import WindowShell from './WindowShell.jsx'
import FaultHistoryList from '../parts/FaultHistoryList.jsx'
import { latestResolved, recordsSince, resolvedSummary, formatClock } from '../ros/faultHistoryState.js'
import EstopPict from '../parts/EstopPict.jsx'
import { estopWindowPlan } from './estopWindow.js'
import {
  WIN_HIDE_LABEL, WIN_RESUME_ACK, WIN_RESUME_YES, WIN_RESUME_NO,
  WIN_ESTOP_RESUME_PREV, WIN_ESTOP_TO_MENU,
  WIN_SAVE_TITLE, WIN_SAVE_BODY, WIN_SAVE_YES, WIN_SAVE_TITLE_MAP, WIN_SAVE_TITLE_BOTH, WIN_SAVE_BODY_MAP, WIN_SAVE_NO_IDLE, WIN_SAVE_NO_ARMED, WIN_FINISH_CANCEL, WIN_FINISH_NO_IDLE, WIN_FINISH_NO_ARMED, WIN_FINISH_YES, WIN_SAVING_TITLE, WIN_SAVING_BODY,
  WIN_ESTOP_TITLE, WIN_FAULT_TITLE, WIN_ESTOP_RESOLVED_TITLE, WIN_FAULT_RESOLVED_TITLE,
  WIN_PRESENCE_TITLE, WIN_PRESENCE_BODY, WIN_DEPTH_CAMERA_BODY, WIN_PREP_PAUSE_TITLE, WIN_PREP_PAUSE_BODY,
  WIN_CARRY_TITLE, WIN_CARRY_ESP32_LOST,
  ESTOP_CAUSE_UI, ESTOP_CAUSE_HW, ESTOP_ACTIVE_LABEL,
  FH_RESOLVED_PREFIX, FH_RESOLVED_MORE, FH_WIN_TITLE, FH_WIN_CLOSE,
} from '../i18n/states.js'

// UI 非常停止（重大フォルト無し）解除後に「元のモードに戻る」を出せる押下前モード。
// guards.py の _ESTOP_PREV_NONRESUMABLE と対応（Spec-modes.md §3.1.1 SM-3.1.1-11）。
const _ESTOP_PREV_NONRESUMABLE = new Set(['', 'INIT', 'IDLE', 'ESTOP', 'CARRY'])

// C-06r's reject_reason_key for a UI estop press rejected during CARRY
// (DetailedDesign-state.md :764). Not /system/trigger's business -- the UI
// estop's own safety path is /safety/estop_ui, published unconditionally
// (DetailedDesign-safety.md §6.2: th_state must never sit on that path).
// state_manager subscribes to that same topic and, on a CARRY-time press,
// republishes this key through SystemState.last_reject_reason; Windows.jsx
// only reads it back out, it never calls a service to get it.
const ESTOP_DISABLED_IN_CARRY = 'estop_disabled_in_carry'

// w1Acked / setW1Acked are lifted to AppShell so the header's "reopen"
// badge (outside this component, in the always-on-top layer) can control
// the same flag. It is the local "確認を押した" state (H1-1): pressing
// 確認 closes W-1 without waiting for the machine to leave PAUSE or clear
// pause_reason (Spec-webui §4.1). AppShell reopens it on a new fault /
// estop episode, covering both the ESTOP and fault-caused-PAUSE cases.
export default function Windows({
  ros, w1Active, mode, stateName, prevMode, working = false, estopUi, estopHw, estopFromUi, fault, activeFaultTypes = [], pauseReason, attributes,
  onTrigger, w1Acked, setW1Acked, confirmOpen, onConfirmMount,
  lastRejectReason, jogOpen, onJogClose, guideKey, guideDetail, onGuideClose,
  saveAsk, onSaveYes, onSaveNo, onSaveCancel, saveBusy = false, saveError = null, autoBrake, autoBrakeCanToggle = false, confirmWindow,
  faultRecords = [], w1FaultType = '', w1SinceSec = 0, historyOpen = false, onHistoryClose,
  screenId,
}) {
  const faultActive = !!fault?.active
  // D123: 同時に起きている異常を全部出す。材料と判定は状態の帯と同じ（stateBand.js）。
  // 解消の判定は /safety/fault のまま（機体は何か 1 つでも残る間は active=true を出し続ける。SG-A8）。
  const faultTypes = unionFaultTypes(activeFaultTypes, fault)
  // Mutually exclusive: mode can't be both 'ESTOP' and something else at once.
  const w1IsEstop = mode === 'ESTOP'
  // 1b-1 SG-A12: 在席喪失の一時停止（pause_reason === 'presence_lost'）。
  // フォルトでは無いので、W-1 は最初から「再開しますか」の形で出る
  // （w1Resolved が真。Spec-safety.md §6.2.2）。
  // デプスカメラの途絶（depth_camera_lost。DC-6）も同じ形で、本文だけ違う。
  const w1IsPresencePause = !w1IsEstop && stateName === 'PAUSE'
    && HOLD_PAUSE_REASONS.includes(pauseReason)
  // PREP の帰還の一時停止（ジョグ・非常停止から戻った場合など。pause_reason は問わない）。
  // 端末離脱・フォルトの文言が優先。それ以外で PREP/PAUSE なら帰還の文言にする。
  const w1IsPrepPause = !w1IsEstop && mode === 'PREP' && stateName === 'PAUSE'
    && !w1IsPresencePause && !faultActive
  // WS-9Z: w1Active is computed by AppShell now (latched past a fault that
  // clears before this renders -- see AppShell.jsx's faultPauseSeen). Do not
  // recompute isW1Active(mode, stateName, faultActive) here: that was the
  // exact bug (two independent computations of the same derived value,
  // "risking drift" per this file's own header comment -- and they did
  // drift, since only this copy would have needed the latch fix too).

  // W-6 auto-closes on an estop or fault (Spec-webui.md §4.0 "自動で閉じる").
  // The stick user can keep it open across releases; a drive `ui.stop` /
  // leaving the screen is the open screen's concern (S-14..).
  useEffect(() => {
    if ((mode === 'ESTOP' || faultActive) && jogOpen) onJogClose()
  }, [mode, faultActive, jogOpen, onJogClose])
  useJogWinPlacement(jogOpen)

  // §4.1: W-1 は隠せない（旧「非表示」は廃止）＝異常が続く間は出し続ける。
  // 解消後に「確認」を押したときだけ閉じる（H1-1。閉じた状態は AppShell の
  // w1Acked が持つ。従来は w1Open が w1Active をそのまま見ており、確認を
  // 押しても機体の応答が無い限り閉じなかった）。
  // 8-g P5a-ui（SM-3.1.1-18）: W-1 の IDLE 抜け道の前に挟む腕の格納の確認（W-4）。
  const [armPending, setArmPending] = useState(null) // null | { trigger }

  const w1Open = w1Active && !w1Acked
  const carryOpen = mode === 'CARRY'
  // W-4（保存確認。1b-7 SG-B3）はシェル所有。W-1／W-2 と同じ modal 扱い。
  const saveOpen = !!saveAsk
  const saveRouteDisplay = saveAsk && (saveAsk.routeId || saveAsk.routeName)
    ? routeDisplayName({ id: saveAsk.routeId, name: saveAsk.routeName })
    : null
  const hasModal = !!w1Open || carryOpen || confirmOpen || saveOpen || historyOpen || !!armPending

  // C-09f (ESTOP) / C-04,C-05 (fault-caused PAUSE): once the underlying
  // condition clears, the window becomes a resume confirmation instead of a
  // plain dismiss (§6.2 "the same window turns into 'resume?'", E-5).
  // resumeChoices(mode, ...) is correct for both: in the ESTOP case mode
  // literally is 'ESTOP'; in the fault-caused-PAUSE case mode never changed
  // from whatever it was (C-03's to_mode is '=').
  // fault 起因の ESTOP は fault が消えるまで「確認」を出さない（押しても C-09f が
  // fault_cleared_and_ui_released で弾くだけなので、押せる見た目にしない）。
  const w1Resolved = w1Active && (w1IsEstop
    ? (!estopUi && !estopHw && !faultActive)
    : !faultActive)

  // 2026-09-01 (SM-3.1.1-11): ESTOP は、重大フォルトが無く押下前が復帰可能なモード
  // なら「元のモードに戻る／メインメニューへ」の 2 択を出す。
  //
  // WS-9O (2026-09-04): ここに estopFromUi を要求していたのを撤去した。フォルト起因の
  // ESTOP が「確認」→ IDLE しか選べず、再生中に一瞬のフォルトで落ちると経路選択から
  // やり直しになっていたため（Spec-safety.md §3.5.1・§3.5.2）。guards._estop_resume_prev
  // と同じ条件にそろえる（両方が真でないと押しても FSM に拒否される）。
  //
  // estopFromUi は文言の出し分けにだけ使う。フォルト起因なら「システムが安全のため
  // 停止しました」＋フォルト名、UI ボタン起因なら「非常停止ボタンが押されました」。
  const w1IsFaultEstop = w1IsEstop && !estopFromUi
  // 非常停止の窓の 1 行目: どこで押されたか（ヘッダの文と同じ語。Header.jsx）
  const estopCause = estopFromUi ? ESTOP_CAUSE_UI
    : estopHw ? ESTOP_CAUSE_HW
    : fault?.fault_type ? faultShortLabel(fault.fault_type) : ESTOP_ACTIVE_LABEL
  const estopCanResumePrev = w1IsEstop && !estopUi && !estopHw
    && !faultActive && fault?.severity !== 'CRITICAL'
    && !_ESTOP_PREV_NONRESUMABLE.has(prevMode ?? '')

  // D133: 押されている所（画面／機体のボタン／両方）で題と手順を決める。押されていなければ null
  // （重大フォルトで入った ESTOP は故障の名前と対処のまま）。
  const estopPlan = (w1IsEstop || carryOpen) ? estopWindowPlan({ ui: estopUi, hw: estopHw }) : null
  // C-11/C-12: 手押しは、機体のボタンも画面の非常停止も離れてから「確認」を出す。
  const carryReleased = mode === 'CARRY' && !estopPlan
  // 「開いている間に ESP32 との通信が切れたら」の文（2026-11-10。§4 の W-2 の行）。
  // /safety/fault は最新 1 件しか持たず LIDAR_LOST と同時に立つと見落とすので、集合を正本にする
  // （古い機体向けに最新の fault_type も見る）。フォルトが解消したら消える。
  const esp32LostNote = (activeFaultTypes.includes('ESP32_DISCONNECTED')
    || (faultActive && fault?.fault_type === 'ESP32_DISCONNECTED'))
    ? <p className="wl" data-testid="w2-esp32-lost">{WIN_CARRY_ESP32_LOST}</p> : null

  const fire = (trigger) => onTrigger?.(trigger)

  // 8-g P5a-ui（SM-3.1.1-18）: W-1 の「メインメニューへ」(ui.resume_no)・「確認」
  // (ui.resume_ack) と W-2 の「メインメニューへ」(ui.finish) の前に、腕の格納の
  // 確認（W-4）を挟む。やめる なら送らない。判定は modes/armConfirm.js の 1 か所。
  // 元のモードへ戻るボタン（ui.resume_yes / ui.carry_resume)は IDLE へ抜けないので
  // 確認を挟まない。
  const fireGated = (trigger) => {
    if (needsArmConfirmForExit({ trigger, currentMode: mode, prevMode, working })) {
      setArmPending({ trigger })
      return
    }
    fire(trigger)
  }
  const fireArmConfirm = () => {
    if (armPending) fire(armPending.trigger)
    setArmPending(null)
    setW1Acked?.(true)
  }

  // 解消後の再開確認に添える「解消した異常」（Spec-webui.md §4.1）。その一時停止
  // （W-1 を開いた時点 = SystemState.since）以降に始まって解消した記録だけを対象に、
  // 直近の 1 件（W-1 で見たフォルト種別があればその種別の中で）を出す。再開を押して
  // W-1 が閉じるまで残る。履歴の到着が遅れても、届いた時点で現れる。
  const w1Records = recordsSince(faultRecords, w1SinceSec)
  const resolvedRec = w1Resolved
    ? latestResolved(w1FaultType
      ? w1Records.filter((r) => r.fault_type === w1FaultType) : w1Records)
    : null
  const resolvedInfo = resolvedRec ? resolvedSummary(w1Records, resolvedRec) : null

  // D124: 異常の窓だけ枠と印を赤（×）にする。端末離脱の一時停止の窓は、フォルトが
  // 残っていても色を変えない（黄の枠と ▲ のまま）。
  const w1Look = w1IsEstop ? 'em' : w1Resolved ? '' : w1IsPresencePause ? 'hold' : 'ab'

  // 異常の中身（題・対処・つながりの図・ほかの異常の行）。端末離脱・帰還の一時停止の窓には出さない。
  // 非常停止の窓は、ボタンが押されていない重大フォルトのときだけ出す。
  const w1Plan = !w1Resolved && !w1IsPresencePause && !w1IsPrepPause
    && (w1IsEstop ? w1IsFaultEstop && faultActive && !estopPlan : true)
    ? faultWindowPlan(faultTypes) : null

  return (
    <>
      <div id="overlay" className={hasModal ? 'has-modal' : ''}>
        <div className="backdrop" />

        {/* UIR-F1（Spec-webui §4「窓の題は何が起きたか。その下に対処を 1 行」・モックアップ abWindow）:
            題と 1 行だけにする（以前は本文・補足の箱・「解消しました」の札を重ねて、モックアップより 109 px 高かった）。
            非常停止（W-2）は題「非常停止」の下に、どこで押されたかと時刻を薄く 1 行。解除・解消したら題が
            「非常停止を解除しました」「異常が解消しました」に変わり、「確認」で閉じる（§4.1）。 */}
        {w1Active && (
          <div className={`win fault ${w1Open ? 'show' : ''} ${w1Resolved ? 'resolved' : ''} ${w1Look} ${w1Plan?.diagram ? 'has-diag' : ''}`}>
            <header data-testid="w1-title">
              {w1Look === 'ab' && <span className="win-mark ng" aria-hidden="true">×</span>}
              {w1Look === 'hold' && <span className="win-mark warn" aria-hidden="true">▲</span>}
              {w1Resolved && w1IsEstop ? WIN_ESTOP_RESOLVED_TITLE
                : w1Resolved && !w1IsPresencePause && !w1IsPrepPause && !w1IsEstop ? WIN_FAULT_RESOLVED_TITLE
                : w1IsEstop ? (estopPlan?.title ?? WIN_ESTOP_TITLE)
                : w1IsPresencePause ? WIN_PRESENCE_TITLE
                : w1IsPrepPause ? WIN_PREP_PAUSE_TITLE
                : (w1Plan?.title ?? (fault?.fault_type ? faultShortLabel(fault.fault_type) : WIN_FAULT_TITLE))}
              {w1IsEstop && estopPlan && <EstopTime sec={w1SinceSec} testId="w1-time" />}
            </header>
            <div className="bodyw">
              {w1IsEstop && estopPlan ? (
                <>
                  <EstopSteps plan={estopPlan} />
                  {estopHw && esp32LostNote}
                </>
              ) : w1IsEstop ? (
                <>
                  <p className="wl mut" data-testid="w1-cause">{`${estopCause}　${formatClock(w1SinceSec)}`}</p>
                  {/* 重大フォルトで止まっている間は、そのフォルトの対処を 1 行 */}
                  {w1Plan && <FaultDetail plan={w1Plan} />}
                </>
              ) : w1IsPresencePause ? <p className="wl">{pauseReason === 'depth_camera_lost' ? WIN_DEPTH_CAMERA_BODY : WIN_PRESENCE_BODY}</p>
                : w1IsPrepPause ? <p className="wl">{WIN_PREP_PAUSE_BODY}</p>
                : !w1Resolved ? <FaultDetail plan={w1Plan} />
                : !resolvedInfo ? <p className="wl mut">{fault?.fault_type ? faultShortLabel(fault.fault_type) : ''}</p>
                : null}
              {resolvedInfo && (
                <p className="wl mut fh-resolved" data-testid="w1-resolved-fault">
                  {FH_RESOLVED_PREFIX}{resolvedInfo.label}（{resolvedInfo.duration}・{resolvedInfo.clock}）
                  {resolvedInfo.others > 0 && (
                    <span data-testid="w1-resolved-more"> {FH_RESOLVED_MORE(resolvedInfo.others)}</span>
                  )}
                </p>
              )}
            </div>
            {w1Resolved && (
              <footer>
                <button type="button" className="btn" data-testid="w1-confirm"
                  onClick={() => {
                    const trig = w1IsEstop && estopCanResumePrev ? 'ui.resume_yes' : 'ui.resume_ack'
                    if (needsArmConfirmForExit({ trigger: trig, currentMode: mode, prevMode, working })) {
                      setArmPending({ trigger: trig })
                      return
                    }
                    fire(trig)
                    setW1Acked?.(true) // H1-1: 機体の応答を待たずに窓を閉じる（§4.1）
                  }}>
                  {WIN_RESUME_ACK}
                </button>
              </footer>
            )}
          </div>
        )}

        {historyOpen && (
          <WindowShell className="confirm fh-win" testId="fh-window" title={FH_WIN_TITLE}
            footer={<button type="button" className="btn primary" data-testid="fh-close" onClick={onHistoryClose}>{FH_WIN_CLOSE}</button>}>
            <FaultHistoryList records={faultRecords} />
          </WindowShell>
        )}

        {/* UIR-F1（モックアップ abWindow の carry・resolved）: 題「非常停止」と、機体のボタンの絵＋戻し方を 1 行。
            ボタンを戻したら題が「非常停止を解除しました」に変わり、「確認」で閉じる。 */}
        {carryOpen && (
          <div className={`win carry show ${carryReleased ? 'resolved' : 'em'}`} data-testid="w2-window">
            <header data-testid="w2-title">
              {carryReleased ? WIN_ESTOP_RESOLVED_TITLE : (estopPlan?.title ?? WIN_CARRY_TITLE)}
              {estopPlan && <EstopTime sec={w1SinceSec} testId="w2-time" />}
            </header>
            <div className="bodyw">
              {carryReleased ? (
                <p className="wl mut" data-testid="w2-released">{`${ESTOP_CAUSE_HW}　${formatClock(w1SinceSec)}`}</p>
              ) : (
                <EstopSteps plan={estopPlan} />
              )}
              {/* 2026-11-10: 手押し中に ESP32 が切れると、物理ボタンの状態が分からず、戻しても解除できない。
                  原因を W-2 の中で言う。 */}
              {esp32LostNote}
              {/* C-2: 画面の非常停止を押しても機体が拒む（駆動は既に切れている）。押したときだけ理由を出す */}
              {lastRejectReason === ESTOP_DISABLED_IN_CARRY && (
                <p className="wl">{reasonLabel(lastRejectReason)}</p>
              )}
            </div>
            {carryReleased && (
              <footer>
                <button type="button" className="btn" data-testid="w2-confirm" onClick={() => fire('ui.carry_resume')}>
                  {WIN_RESUME_ACK}
                </button>
              </footer>
            )}
          </div>
        )}

        {/* W-4 腕の格納の確認（8-g P5a-ui。SM-3.1.1-18）。画面のポータルではなく
            シェルが直接描く（W-1／W-2 はその内側のウィンドウが所有する確認）。
            やめる は送らない。メインメニューへで保留していた trigger を送る。 */}
        {armPending && (
          <div className="win confirm show" data-testid="w4-arm-ask">
            <header>{S60_ARM_TOGGLE_TITLE}</header>
            <div className="bodyw">
              <p data-testid="w4-arm-question">{S60_ARM_QUESTION}</p>
            </div>
            <footer>
              <button type="button" className="btn" data-testid="w4-arm-cancel" onClick={() => setArmPending(null)}>
                {S60_ARM_CANCEL}
              </button>
              <button type="button" className="btn primary" data-testid="w4-arm-ok" onClick={fireArmConfirm}>
                {S60_ARM_OK}
              </button>
            </footer>
          </div>
        )}

        {/* W-4 (confirm): generic host. The screen that called
            useConfirmWindow().open() portals its own header/bodyw/footer
            into this node (shell/confirmWindow.js) -- the ref callback
            here is how AppShell learns the mount node exists. */}
        {confirmOpen && <div className="win confirm show" ref={onConfirmMount} />}

        {/* W-4 保存確認（教示の記録。1b-7 SG-B3）。ask_save／ask_save_if_unsaved
            で開くシェル所有の確認窓。「はい」→ ui.save（保存）、
            「いいえ」→ ui.discard（破棄。二段階アーム式。Spec-webui.md §6）。
            画面の portal ではなくシェルが直接描く（「終了」後は画面が S-01 に
            変わっているため）。 */}
        {saveOpen && saveAsk.saving && (
          <WindowShell className="confirm" testId="w4-saving" title={WIN_SAVING_TITLE}>
            <p className="wl" data-testid="w4-saving-body">{WIN_SAVING_BODY}</p>
          </WindowShell>
        )}
        {saveOpen && !saveAsk.saving && (
          <WindowShell className="confirm" testId="w4-save-ask"
            title={saveAsk.venueMap ? (saveAsk.route ? WIN_SAVE_TITLE_BOTH : WIN_SAVE_TITLE_MAP) : WIN_SAVE_TITLE}
            footer={<>
              {/* 進む側（保存）は右（Spec-webui §4 W-4）。どちらも塗らない枠（モックアップ .win .b） */}
              {/* 教示の「終了」（機体が FINISH で待っている間。D112）: 左から やめる／破棄して終了／保存して終了 */}
              {saveAsk.finish && (
                <button type="button" className="btn" data-testid="w4-save-cancel" disabled={saveBusy} onClick={onSaveCancel}>{WIN_FINISH_CANCEL}</button>
              )}
              <ArmedButton idleLabel={saveAsk.finish ? WIN_FINISH_NO_IDLE : WIN_SAVE_NO_IDLE}
                armedLabel={saveAsk.finish ? WIN_FINISH_NO_ARMED : WIN_SAVE_NO_ARMED}
                disabled={saveBusy} onConfirm={onSaveNo} />
              {saveAsk.notStarted ? (
                // まだ経路が無い: 押せない見た目にして、押すと理由を出す（Spec-webui §3.3.3）
                <ReasonButton data-testid="w4-save-yes" disabled reason={reasonLabel('teach_not_started')} reasonTestId="w4-save-reason">{WIN_FINISH_YES}</ReasonButton>
              ) : (
                <button type="button" className="btn" data-testid="w4-save-yes" disabled={saveBusy} onClick={onSaveYes}>{saveAsk.finish ? WIN_FINISH_YES : WIN_SAVE_YES}</button>
              )}
            </>}>
            {/* 記録だけのときは経路の名前の 1 行（モックアップ .wl）。地図を含むときは何が捨てられるかを文で */}
            <p className="wl" data-testid="w4-save-body">
              {saveAsk.venueMap
                ? WIN_SAVE_BODY_MAP({
                    routeId: saveAsk.routeId, route: saveAsk.route, routeDisplay: saveRouteDisplay,
                  })
                : WIN_SAVE_BODY(saveRouteDisplay)}
            </p>
            {saveError && <p className="note" role="alert" data-testid="w4-save-error">{saveError}</p>}
          </WindowShell>
        )}

      </div>

      {/* W-3 guide banner (1b-6, SG-B2): shell/useGuideBanner.js が立てた
          guide だけ出す。中身は GuideBanner.jsx。 */}
      <div id="winGuide" className={guideKey ? 'show' : ''}>
        {guideKey && <GuideBanner guideKey={guideKey} guideDetail={guideDetail} onClose={onGuideClose} />}
      </div>

      {/* W-6 manual-operation panel (DetailedDesign-webui.md §6/§6.3).
          A floating card, `position:absolute` in theme.css, so opening it
          never moves the body's layout (U3-5). Opened by a screen's "手動"
          button via shell/jogPanel.js; same JogConsole as the perpetual
          drive tab so both are the same size (U-14-style reuse).

          brief-onsite-ux2 F-5: keyboard is now enabled here too (WASD /
          arrows), matching the driveTab's perpetual stick. This div is
          always mounted (only `.show` toggles visibility via CSS
          display:none — theme.css), so `disabled={!jogOpen}` is required:
          without it, useKeyboardJog's window-level keydown listener would
          keep reacting to WASD even while the panel is hidden. Passing
          disabled also gates the keyboard hook itself
          (JogConsole.jsx: `useKeyboardJog(keyboard && !disabled)`), so keys
          are only "subscribed" (actually acted upon) while the panel shows.

          No screen currently renders driveTab (kind="manual", keyboard=true)
          and opens W-6 at the same time — S-11/S-13/S-14 render driveTab but
          never show the "手動" button that opens W-6 (their OperationCard
          slots have manual:false); S-20/S-21 open W-6 but never render
          driveTab. So there is no live double-publish risk today, but the
          `keyboard` prop's own contract (parts/JogConsole.jsx) still says
          only one JogConsole per screen may set it — keep that invariant if
          a future screen ever combines both. */}
      <div id="jogWin" className={jogOpen ? 'show' : ''}>
        {/* モックアップの .w6（UIR-F4）: 頭「手動」＋閉じる／上段に自動ブレーキの切り替え／下段に手動の一式 */}
        <div className="jw-hd">
          <b className="jw-t">{W6_TITLE}</b>
          <button type="button" className="btn" onClick={onJogClose}>{W6_CLOSE}</button>
        </div>
        {/* SG-C9: ジョグ中の自動ブレーキの状態は切り替えの見た目で分かるので、文は読み上げ用だけ残す。
            後方の死角の文は出さない（Spec-safety §2.3: 現構成では後方に死角が無い。2026-11-23） */}
        <div className="sr-only" data-testid="w6-status">
          <span data-testid="w6-auto-brake" data-state={autoBrakeLabelKey(autoBrake)}>
            {W6_AUTO_BRAKE_LABEL}：{{
              on: W6_AUTO_BRAKE_ON, off: W6_AUTO_BRAKE_OFF, unknown: W6_AUTO_BRAKE_UNKNOWN,
            }[autoBrakeLabelKey(autoBrake)]}
          </span>
        </div>
        {/* A-15: 表示を切替にする（Spec-webui §3.5 ジョグ介入）。W-6 を開いている間は
            スティックに触れていなくても押せる（開いている間の心拍は AppShell の
            useManualPanelHeartbeat。機体が最終判断。拒否の理由は出す）。ON→OFF はロックの2回押し。
            閉じる・状態が変わる・心拍の途絶で機体が ON に戻す。 */}
        <div className="jw-b">
          <span className="cap">{W6_AUTO_BRAKE_LABEL}</span>
          <AutoBrakeToggle
            brake={autoBrake ?? null}
            canToggle={autoBrakeCanToggle && jogOpen}
            prefix="w6"
            statusTestId="w6-auto-brake-toggle-state"
            mode={mode}
            stateName={stateName}
          />
        </div>
        <JogConsole ros={ros} disabled={!jogOpen} keyboard inZone={isInZoneScreen(screenId)} />
      </div>
    </>
  )
}

// 異常の窓の本文（D123）: 両方切れたときの 1 行／対処の 1 行 → つながりの図 → ほかの異常を 1 行ずつ。
function FaultDetail({ plan }) {
  return (
    <>
      {plan.sub && <p className="wl" data-testid="w1-sub">{plan.sub}</p>}
      {plan.action && <p className="wl" data-testid="w1-action">{plan.action}</p>}
      {plan.diagram && <FaultDiagram strong={plan.diagram.strong} down={plan.diagram.down} />}
      {plan.lines.map((l) => (
        <p className="wl" key={l.type} data-testid="w1-other">{`${l.name}：${l.action}`}</p>
      ))}
    </>
  )
}

// D133: 押された時刻は題の行の右端に小さく。
function EstopTime({ sec, testId }) {
  return <span className="win-time" data-testid={testId}>{formatClock(sec)}</span>
}

// D133: 解除の手順を番号つきで。機体のボタンが押されているときは「回して戻す」絵を添える。
function EstopSteps({ plan }) {
  return (
    <div className="pict">
      <ol className="estop-steps" data-testid="estop-steps">
        {plan.steps.map((text) => <li key={text}>{text}</li>)}
      </ol>
      {plan.knob && (
        <EstopPict backTestId="estop-knob-arrow-back" arrowTestId="estop-knob-arrow" headTestId="estop-knob-arrowhead" />
      )}
    </div>
  )
}
