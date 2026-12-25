// shell/AppShell.jsx — the shell: fixed header, scrolling body, W-1..W-6,
// and the estop release bar (DetailedDesign-webui.md §1/§2).
// Screens (WP-UI-02+) are rendered as `children`; this packet builds no
// screen content (DetailedDesign-wp1.md WP-UI-01 §1).
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, Component } from 'react'
import { useSystemState } from '../ros/useSystemState.js'
import { useTrigger } from '../ros/useTrigger.js'
import { useActiveScreenPublisher } from '../ros/useActiveScreenPublisher.js'
import { getClientId } from '../ros/clientId.js'
import { useLimiterStatus } from '../ros/useLimiterStatus.js'
import { useFollowHold } from '../ros/useFollowHold.js'
import { useDepthBrake } from '../ros/useDepthBrake.js'
import { useLinkStatus } from '../ros/useLinkStatus.js'
import { TOPICS, MSG_TYPES } from '../ros/topics.js'
import attributes from '../generated/attributes.json'
import Header from './Header.jsx'
import HelpLayer from '../parts/HelpLayer.jsx'
import { readHelpEnabled } from '../parts/helpPrefs.js'
import { HelpHintContext } from './helpHint.js'
import { GuideBandContext } from './guideBand.js'
import GuideFrames from '../parts/GuideFrames.jsx'
import { IconRelease } from '../parts/icons.jsx'
import Windows from './Windows.jsx'
import { useGuideBanner } from './useGuideBanner.js'
import { useSaveConfirm } from './useSaveConfirm.js'
import { useBandSave } from './useBandSave.js'
import { useBlockedBand } from './useBlockedBand.js'
import { NewDestinationContext } from './blockedDest.js'
import { useArrivedEnd } from './useArrivedEnd.js'
import { useTargetMemory } from './useTargetMemory.js'
import { TargetGhostContext } from './targetGhost.js'
import { FollowHoldContext } from './followHold.js'
import { stateBandItems, nextBandExpiryMs } from './stateBand.js'
import { attachTabletSound, updateTabletSound } from './tabletSound.js'
import { usePersonTargets } from '../ros/usePersonTargets.js'
import { stampToMs } from './effectDispatch.js'
import { isW1Active, isWorkingActive, stopReason, showEstopRelease, obstacleHoldReason, OBSTACLE_HOLD_MS, OBSTACLE_MOVING_CLEAR_MS, waitingChip, followStopKind, HOLD_PAUSE_REASONS } from './limits.js'
import { ConfirmWindowContext } from './confirmWindow.js'
import { JogPanelContext } from './jogPanel.js'
import { ScreenFrozenContext } from './screenFrozen.js'
import { HeaderChipContext } from './headerChip.js'
import { ESTOP_RELEASE_NOTE, ESTOP_RELEASE_BUTTON } from '../i18n/states.js'
import { readFontScale, applyFontScale } from '../parts/fontScale.js'
import { readVoiceMaster, applyVoiceMaster } from '../parts/voiceMaster.js'
import { readDevMode, DEV_MODE_EVENT } from '../parts/devMode.js'
import { useDevMode } from '../ros/useDevMode.js'
import { useManualPanelHeartbeat } from '../ros/useManualPanelHeartbeat.js'
import { useFaultHistory } from '../ros/useFaultHistory.js'
import { latestRecord, recentFaultText, isWithinRecentWindow } from '../ros/faultHistoryState.js'
import { isAutonomousRun } from './autonomous.js'
import { canDeclareScreen } from '../screens/screenRouting.js'
import './theme.css'

// DetailedDesign-wp1.md WP-UI-01 §3.1: /safety/estop_ui is republished at
// 2Hz while held, not sent once and latched client-side.
const ESTOP_UI_HZ = 2

/* §0 原則 4: 中身の描画が例外で落ちても非常停止は残って押せる。
   ヘッダをバウンダリの外に置き、本文だけを隔離する。 */
class BodyErrorBoundary extends Component {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() {
    if (this.state.failed) return <div className="body-error-fallback" role="alert">画面を表示できませんでした。非常停止ボタンは押せます。表示を直すには画面を読み直してください。</div>
    return this.props.children
  }
}

function EstopReleaseBar({ show, onRelease }) {
  return (
    <div id="release" className={show ? 'show' : ''}>
      <div className="rt">{ESTOP_RELEASE_NOTE}</div>
      <button type="button" id="releaseBtn" onClick={onRelease}><IconRelease />{ESTOP_RELEASE_BUTTON}</button>
    </div>
  )
}

function AppShellInner({ screenName, screenId, children }) {
  const { ros, state, fault, activeFaultTypes, stale } = useSystemState()
  const sendTrigger = useTrigger()
  const mode = state?.mode ?? null
  // N-15: /ui/active_screen (DetailedDesign-wp1.md WP-UI-01 §3.1). Only
  // publishes once a screen has actually announced its screen_id -- see
  // main.jsx's Screens().
  useActiveScreenPublisher(ros, screenId, mode)
  // A-13: いま開いた画面を機体へ宣言する（ui.screen -> C-14 set_screen）。
  // /ui/active_screen も screen_id を 2Hz で出すが、こちらは画面が決まった
  // 時点で在席の区分（ゾーン）を即座に宣言する。requester は client_id:
  // th_state は requester を端末 ID として _screens に入れるため、固定の
  // 'web_ui' にすると別端末の在席が残って停止判定を鈍らせる。
  const clientIdRef = useRef(null)
  if (clientIdRef.current === null) clientIdRef.current = getClientId()
  const canDeclare = canDeclareScreen({ mode, screenId })
  useEffect(() => {
    if (!canDeclare) return
    sendTrigger('ui.screen', { screen_id: screenId }, clientIdRef.current).catch(() => {})
  }, [sendTrigger, screenId, canDeclare])
  const limiterStatus = useLimiterStatus(ros)
  // D147: 追従が自分から止まった理由（追従走行・教示（追従）の帯と札）。
  const followHold = useFollowHold(ros, mode)
  // DC-5: カメラだけが見つけた障害物の向き（帯に出すだけ）
  const cameraObstacle = useDepthBrake(ros)
  const { link } = useLinkStatus(ros)

  // WS-9X: ?dev=1 か localStorage['th.devMode']。S-50 開発モードタブの
  // トグルが DEV_MODE_EVENT を投げてくるので、リロード無しで追従する。
  // WP-DEV-01B: /system/dev_mode が届いている間はそちらが正
  // (Spec-webui.md §5.1)。localStorage は「見た目の即時反映」と
  // 未接続時の代替だけに残す（?dev=1 は据え置き）。
  const { dev: topicDevMode } = useDevMode(ros)
  const [devLocal, setDevLocal] = useState(readDevMode)
  useEffect(() => {
    const onChange = () => setDevLocal(readDevMode())
    window.addEventListener(DEV_MODE_EVENT, onChange)
    return () => window.removeEventListener(DEV_MODE_EVENT, onChange)
  }, [])
  const devMode = topicDevMode ? topicDevMode.dev_mode : devLocal

  // WS-9X: 文字サイズ（S-50 表示タブ）を起動時に復元。#app は AppShell の
  // 描画後に存在するので effect で当てる。
  useEffect(() => { applyFontScale(readFontScale()) }, [])
  // SG-C14: 音声 ON/OFF（S-50 表示タブ）を起動時に復元。既定 ON。
  useEffect(() => { applyVoiceMaster(readVoiceMaster()) }, [])
  // This client's own intent to hold the UI estop latch up. Deliberately
  // local, not derived from state.estop_ui: a freshly loaded/reloaded page
  // must not start repeating "true" just because some other client is
  // holding it (DetailedDesign-safety.md §6.3 only specifies press/release
  // semantics for a single operator client).
  const [uiEngaged, setUiEngaged] = useState(false)
  // 画面が差し替える札（shell/headerChip.js。S-00 の再起動中）
  const [chipOverride, setChipOverride] = useState(null)
  // H1-1: 「確認」を押したあとの W-1 の閉じ。Spec-webui §4.1 は「確認」で窓を
  // 閉じる（走行は再開しない）と言うが、従来は閉じる状態を持たず、機体が
  // pause_reason を戻す／PAUSE を抜ける副作用にだけ頼っていた。機体がそれを
  // しない場合（resume_state が PAUSE のまま等）は確認を押しても開き直した。
  // ここで閉じ、新しい異常（FAULT の再発・非常停止・pause_reason の再付与）で
  // 開き直す。ヘッダの異常バッジでも開き直せる。
  const [w1Acked, setW1Acked] = useState(false)

  // フォルト履歴（Spec-safety.md §3.5.5）。W-1 の再開確認に「解消した異常」を添え、
  // ヘッダに「直近の異常」を残し、押すと一覧の窓を開く（Spec-webui.md §1・§4.1）。
  const faultRecords = useFaultHistory(ros)
  const [historyOpen, setHistoryOpen] = useState(false)

  // W-6 (manual-operation panel, DetailedDesign-webui.md §6 W-6): open/close
  // is owned here so the shell decides when the panel is legal (it floats
  // above the body and must still let the estop / release bar reach). The
  // panel body lives in Windows.jsx; screens reach this via
  // shell/jogPanel.js's context (a screen's "手動" button calls open()).
  const [jogOpen, setJogOpen] = useState(false)
  // A-15: W-6 を開いている間の心拍（スティックに触れていなくても自動ブレーキを切り替えられる）。
  useManualPanelHeartbeat(ros, jogOpen)
  // モードが変わったら W-6 は閉じる（心拍も止まる）。状態の変化では閉じない:
  // 試験（当日）ではスティックに触れると C-01 で PAUSE に入るので、状態で閉じると
  // 触れた瞬間に窓が消えて手動で寄せられない（Spec-webui §4.0「自動で閉じる条件」に
  // 状態の変化は無い。自動ブレーキを ON に戻すのは機体側が状態の変化で行う §3.5）。
  const jogModeRef = useRef(null)
  useEffect(() => {
    const key = state?.mode
    if (jogModeRef.current != null && jogModeRef.current !== key) setJogOpen(false)
    jogModeRef.current = key
  }, [state?.mode])
  const jogPanelApi = useMemo(() => ({
    isOpen: jogOpen,
    open: () => setJogOpen(true),
    close: () => setJogOpen(false),
  }), [jogOpen])

  // W-4 (confirm window) host state, exposed to screens via
  // shell/confirmWindow.js's context. See that file and shell/Windows.jsx
  // for why this is a portal-mount-node handshake rather than rendered
  // content passed down as a prop.
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [confirmMount, setConfirmMount] = useState(null)

  const estopTopicRef = useRef(null)
  const publishTimerRef = useRef(null)

  const stateName = state?.state ?? null
  const estopUi = !!state?.estop_ui
  const frozen = mode === 'ESTOP' || mode === 'CARRY'
  const estopHw = !!state?.estop_hw

  // 1b-6 (SG-B2): /system/effect の guide を W-3 の帯と状態の帯に出す。since は
  // 今のモード／状態に入った時刻 (自動クローズの比較用)。
  const personTargets = usePersonTargets(ros)
  const { guideKey, guideDetail, closeGuide, bandGuides, noPathSeq } = useGuideBanner(
    ros, mode, stampToMs(state?.since), estopHw, stateName,
    { unsaved: state?.unsaved, targets: personTargets })
  const bandSave = useBandSave(ros, mode, stateName)
  // D136: 経路が塞がれている間の帯の 1 件（時間・「別の道を探す」）
  const closeJog = useCallback(() => setJogOpen(false), [])
  const blocked = useBlockedBand({
    state, mode, stateName, noPathSeq, sendTrigger, beforeSend: closeJog,
  })
  // D130: 到着の案内が出ている間は、着いた端の名前を持ち続ける
  const arrivedEnd = useArrivedEnd(ros, bandGuides.some((g) => g.key === 'route_end') ? 'route_end' : null)
  // D135: 対象を見失ったことと最後に見えた位置。帯の文とレーダーの点線の丸が使う
  const targetMemory = useTargetMemory(ros, mode)

  // 1b-7 (SG-B3): /system/effect の ask_save／ask_save_if_unsaved を W-4 の
  // 保存確認に出す。「はい」→ ui.save（保存）、「いいえ」→ ui.discard（破棄）。
  // D112: 教示の「終了」は機体が FINISH（保存の確認待ち）で止まる。その間は W-4 を状態から出す。
  const finishPending = stateName === 'FINISH'
  // 2026-12-15: 「保存して終了」の書き出しを待っている間は W-4 を「保存しています」で出す（SM-3.1.2-153）。
  const savingExit = stateName === 'SAVING_EXIT'
  const { saveAsk, saveBusy, saveError, closeSaveAsk, saveYes: handleSaveYes, saveNo: handleSaveNo,
    saveCancel: handleSaveCancel } =
    useSaveConfirm(ros, state?.unsaved, sendTrigger, finishPending, stampToMs(state?.since), savingExit)

  // W-6 bottom edge floats above the estop release bar: --dock-h feeds
  // #jogWin's `bottom: calc(var(--dock-h, 0px) + 10px)` (theme.css, ported
  // from the mockup's layoutDock()). Measure the release bar when it's
  // actually shown so the panel never sits under anything reachable.
  const releaseShown = showEstopRelease(uiEngaged, mode, estopUi)
  useLayoutEffect(() => {
    const releaseEl = document.getElementById('release')
    const h = releaseEl && releaseShown ? releaseEl.offsetHeight : 0
    document.getElementById('app')?.style.setProperty('--dock-h', `${h}px`)
  }, [releaseShown])

  const zone = state?.zone && state.zone !== 'NA' ? state.zone : null

  // WS-9Z (2026-09-09): fault 起因の PAUSE が「窓なしで詰む」対策。isW1Active(...)
  // は fault が「今アクティブか」だけを見るが、safety_monitor の RECOVERABLE
  // フォルト（ESP32_DISCONNECTED / LIDAR_LOST。既知の WiFi/シリアルのジッタ）は
  // 実機でおよそ 100ms 以内に自然に消えることが多い。一方 state_manager 側は
  // C-03 で mode/state を PAUSE に固定したまま、resume は ui.resume_*（この窓の
  // ボタン）を待つ（fault_cleared ガード）。fault が「アクティブ→解消」の 2 メッセージが
  // render される前に両方届く/揃うと、isW1Active は false のまま一度も窓を出さない。
  // run_state が無いモード（AT_HOME / AT_PANEL / OPCHECK / CALIB）は他に走行ボタンの
  // 迂回路も無いため、これが唯一の脱出路 ── 窓が出ないと真に詰む。
  // 実機で再現・確認（2026-09-09）: AT_HOME/PAUSE に張り付いたまま窓が一度も出ず、
  // CLI から `ui.resume_ack` を直接送るまで動かなかった（safety_monitor のログでは
  // 同じ区間に ESP32_DISCONNECTED の FAULT→FAULT CLEARED が 100ms 以内で完結していた）。
  //
  // 対策: 「PAUSE 中に fault がアクティブだったことが一度でもある」をラッチし、
  // PAUSE を抜けるまで保持する（ESTOP は mode 自体で判定するのでラッチ不要）。
  // 保険として、画面を開いた/再読込した時点で既に PAUSE ＋ run_state 無しモード ＋
  // ジョグ中でもない場合も救済する（jog.hold 以外に PAUSE へ入る経路が無いモードでは、
  // その組合せは fault 由来としか説明できないため）。
  //
  // 2026-10-13 追補: 「確認」(ui.resume_ack) は走行を再開せずモードだけ戻す（Spec-webui
  // §4.1）ので、MANUAL では確認後も state は PAUSE のまま、pause_reason だけが
  // 'fault' → '' に戻る。ラッチを「PAUSE を抜けるまで」にしていると窓が閉じず、
  // 「確認」を何度押しても開き直った（実機 MANUAL で LiDAR 抜き差し）。そこで機体が
  // pause_reason を 'fault' から別の値へ戻した瞬間（遷移）にラッチを下ろす。
  // 「遷移」だけを見るのは、フォルト直後に pause_reason がまだ '' の状態が一瞬
  // 見えても誤って下ろさないため。pause_reason を持たない古い機体（undefined）は
  // 遷移が起きないので従来どおり PAUSE を抜けるまで保持する。
  const [faultPauseSeen, setFaultPauseSeen] = useState(false)
  // 8-g P2-ui: AT_PANEL / WORKING の回復フォルトも PAUSE と同じラッチで
  // W-1 を保持する（一瞬で消えるフォルトを見落とさない）。WORKING を
  // 抜けるまで保持し、抜けたら下ろす（WORKING の「確認」は WORKING に
  // 留まるので、PAUSE の pause_reason 遷移での解除は使わない）。
  // 8-g P3-ui: ADJUST（旋回・並進中）も停止命令の間なので含める
  // （判定は isWorkingActive の 1 か所）。
  const [faultWorkingSeen, setFaultWorkingSeen] = useState(false)
  useEffect(() => {
    const inWorking = (mode === 'AT_PANEL' || mode === 'AT_HOME') && isWorkingActive(state)
    if (!inWorking) { setFaultWorkingSeen(false); return }
    if (!!fault?.active) setFaultWorkingSeen(true)
  }, [mode, state, fault?.active])
  const prevPauseReasonRef = useRef(undefined)
  const pauseReason = state?.pause_reason
  useEffect(() => {
    const prevReason = prevPauseReasonRef.current
    prevPauseReasonRef.current = pauseReason
    if (stateName !== 'PAUSE') { setFaultPauseSeen(false); return }
    const noRunFallback = attributes?.[mode]?.run_state == null
    const stuckWithNoEscape = noRunFallback && !state?.jog_active
    if (!!fault?.active || stuckWithNoEscape) { setFaultPauseSeen(true); return }
    if (prevReason === 'fault' && pauseReason != null && pauseReason !== 'fault') {
      setFaultPauseSeen(false)
    }
  }, [stateName, fault?.active, mode, state?.jog_active, pauseReason])

  // W-1 が出ている間に最後に見たフォルト種別。解消後の再開確認に添える記録を、
  // その種別に絞る（前の episode の記録を出さない）。履歴の到着が解消より遅くても
  // 早くても揃うよう、render 中に ref で持つ（effect だと同じ batch で
  // active→解消 が来たときに取りこぼす）。
  const w1FaultTypeRef = useRef('')
  if (fault?.active && fault.fault_type) w1FaultTypeRef.current = fault.fault_type

  const w1Active = isW1Active(mode, stateName, !!fault?.active || faultPauseSeen || faultWorkingSeen,
    state?.pause_reason ?? '', !!state?.jog_active)
  // H1-1: 確認済み（閉じた）W-1 を、新しい異常のエピソードでだけ開き直す。
  // W-1 が出ていない間はリセットし、フォルト再発・非常停止・pause_reason の
  // fault／presence_lost／depth_camera_lost への再付与を「新しい異常」とみなす。
  const w1PrevEpisodeRef = useRef({ fault: false, estop: false, pauseReason: '' })
  useEffect(() => {
    const prev = w1PrevEpisodeRef.current
    const faultNow = !!fault?.active
    const estopNow = mode === 'ESTOP' || estopUi || estopHw
    const newEpisode = (!prev.fault && faultNow) || (!prev.estop && estopNow)
      || ((pauseReason === 'fault' || HOLD_PAUSE_REASONS.includes(pauseReason)) && prev.pauseReason !== pauseReason)
    if (!w1Active || newEpisode) setW1Acked(false)
    w1PrevEpisodeRef.current = { fault: faultNow, estop: estopNow, pauseReason }
  }, [w1Active, fault?.active, mode, estopUi, estopHw, pauseReason])
  // W-1 を開いた時点（PAUSE/ESTOP に入った時刻）。「解消した異常」に添えるのは
  // これ以降に起きて解消した記録だけ（Spec-webui.md §4.1。2026-11-10）。
  const w1SinceSec = Number(state?.since?.sec) || 0
  // WS-9R: 速度上限が 0 に落ちている理由（在席未確認・障害物・指令途絶など）。
  // #49: obstacle だけはスティックを離したあとも 5 秒残す（残す判断は limits.js の純関数）。
  // 残すのは安全装置が止めたものだけ。追従の理由は機体が解けるのを待ってから消すので、
  // そのまま従う。person_close になったら、残っていた障害物の文も捨てる（D147）。
  const rawStopReasonKey = stopReason(state, limiterStatus, fault, attributes, followHold)
  const obstacleHoldRef = useRef(null)
  const canMoveSinceRef = useRef(null)
  const [, setObstacleTick] = useState(0)
  const canMoveNow = !!limiterStatus && limiterStatus.action !== 'STOP'
    && ((attributes?.[mode]?.run_state && stateName === attributes[mode].run_state) || state?.jog_active === true)
  useEffect(() => {
    const now = Date.now()
    if (rawStopReasonKey === 'person_close') {
      obstacleHoldRef.current = null
      canMoveSinceRef.current = null
    } else if (rawStopReasonKey === 'obstacle') {
      if (limiterStatus?.action === 'STOP') {
        obstacleHoldRef.current = { untilMs: now + OBSTACLE_HOLD_MS, mode, screenId }
      }
      canMoveSinceRef.current = null
    } else if (canMoveNow) {
      if (canMoveSinceRef.current == null) canMoveSinceRef.current = now
    } else {
      canMoveSinceRef.current = null
    }
  }, [rawStopReasonKey, canMoveNow, mode, screenId, limiterStatus, stateName])
  const stopReasonKey = obstacleHoldReason({
    reason: rawStopReasonKey, nowMs: Date.now(),
    holdUntilMs: obstacleHoldRef.current?.untilMs ?? null,
    heldMode: obstacleHoldRef.current?.mode ?? null,
    heldScreenId: obstacleHoldRef.current?.screenId ?? null,
    mode, screenId, canMove: canMoveNow, canMoveSinceMs: canMoveSinceRef.current,
    estopOrFault: mode === 'ESTOP' || mode === 'CARRY' || !!fault?.active,
  })
  useEffect(() => {
    if (rawStopReasonKey === 'obstacle' || stopReasonKey !== 'obstacle') return undefined
    const hold = obstacleHoldRef.current
    if (!hold) return undefined
    let wake = hold.untilMs
    if (canMoveNow && canMoveSinceRef.current != null) {
      wake = Math.min(wake, canMoveSinceRef.current + OBSTACLE_MOVING_CLEAR_MS)
    }
    const t = setTimeout(() => setObstacleTick((x) => x + 1), Math.max(0, wake - Date.now()) + 1)
    return () => clearTimeout(t)
  }, [stopReasonKey, rawStopReasonKey, canMoveNow])

  // D122（#39）: 障害物で止まっている間だけ、動いているという札を「障害物待ち」に替える。
  // 判断は limits.js の waitingChip（時刻は引数）。ここは時計と、保ちが切れたときの
  // 描き直しだけ（次の受信が無くても 0.5 秒で元の札へ戻す）。
  const waitChipRef = useRef(null)
  const [, setWaitChipTick] = useState(0)
  const waitChip = waitingChip({
    state, limiterStatus, faultActive: !!fault?.active, nowMs: Date.now(), prev: waitChipRef.current,
    followHold,
  })
  waitChipRef.current = waitChip.hold
  const waitChipUntilMs = waitChip.hold ? waitChip.hold.untilMs : null
  useEffect(() => {
    if (!waitChip.shown || waitChip.active || waitChipUntilMs == null) return undefined
    const t = setTimeout(() => setWaitChipTick((x) => x + 1), Math.max(0, waitChipUntilMs - Date.now()) + 1)
    return () => clearTimeout(t)
  }, [waitChip.shown, waitChip.active, waitChipUntilMs])
  // C-2 (WP-CARRY-01 §4/§7): server-side reject reason for a UI estop press
  // rejected during CARRY (C-06r), surfaced to W-2 -- see Windows.jsx.
  const lastRejectReason = state?.last_reject_reason ?? ''

  if (!w1Active) w1FaultTypeRef.current = ''

  // 「？」を押したときの一言（§3.3.6）。押し直すと出し直す。
  const [helpHint, setHelpHint] = useState(null)
  const showHelpHint = useCallback(() => {
    setHelpHint({ shownAtMs: Date.now(), enabled: readHelpEnabled() })
  }, [])
  // 画面が変わったら消す
  useEffect(() => setHelpHint(null), [screenId])
  // 帯に入ったか（StateBand が測る）。入らなければ「？」のそばに出す
  const [hintFits, setHintFits] = useState(true)
  // 試験準備の手順の案内（画面が shell/guideBand.js で渡す。D140）
  // e2e 用の種: 塞がれの知らせ（D136）は試験準備では出ないので、重なりだけを確かめるときに使う
  const [guideBand, setGuideBand] = useState(() => (window.__thTestState !== undefined ? window.__thTestGuideBand ?? null : null))

  // D123: ヘッダ下段の状態の帯。何を出すかは stateBand.js の 1 か所。
  const bandItems = stateBandItems({
    nowMs: Date.now(), stale, activeFaultTypes, fault, mode, blocked: blocked.band,
    estopUi, estopHw, estopFromUi: !!state?.estop_from_ui, w1Active, stopReasonKey,
    guides: bandGuides, registerLostShown: guideKey === 'register_target_lost',
    autoBrakeOff: state?.auto_brake === false, save: bandSave, targetLost: targetMemory.lost,
    arrivedEnd, helpHint, cameraObstacle,
    // 異常の窓が説明している間は重ねない。「確認」で閉じたら帯に出す
    depthCameraLost: link?.depthCamera?.state === 'lost' && !(w1Active && !w1Acked),
  })
  const hintItem = bandItems.find((i) => i.key === 'help_hint')
  const hintAside = hintItem && !hintFits ? hintItem.name : null
  const helpHintApi = useMemo(() => ({ show: showHelpHint, aside: hintAside }), [showHelpHint, hintAside])
  // D132: 帯に出たものをそのまま音と振動にする（鳴らす条件は bandSound.js）。
  useEffect(() => attachTabletSound(), [])
  useEffect(() => { updateTabletSound(bandItems, uiEngaged) })
  // 「保存しました」は次の受信を待たず、時計で消す。
  const [, setBandTick] = useState(0)
  const bandExpiry = nextBandExpiryMs({ nowMs: Date.now(), save: bandSave, helpHint })
  useEffect(() => {
    if (bandExpiry == null) return undefined
    const t = setTimeout(() => setBandTick((x) => x + 1), Math.max(0, bandExpiry - Date.now()) + 1)
    return () => clearTimeout(t)
  }, [bandExpiry])
  // 履歴の窓は W-1／W-2 より下（それらが出ている間は開かない）。
  const historyShown = historyOpen && !(w1Active && !w1Acked) && mode !== 'CARRY'

  // 1b-7 (SG-B3): W-1／W-2 が勝つ。IDLE を離れたら（別の方式に入った）W-4 は
  // 閉じる（答えの送り先 T-IDLE-01/-02 は IDLE でしか受けない）。
  // A-16: ask の effect は「終了」の遷移で /system/state より先に届くので、ask を立てた
  // 時点のモードはまだ元の（PREP など）ことがある。そこで閉じると W-4 が一瞬も出ない。
  // 一度 IDLE を見てから IDLE を離れたときだけ閉じる（W-1／CARRY は即閉じる）。
  const saveAskSawIdleRef = useRef(false)
  useEffect(() => {
    if (!saveAsk) { saveAskSawIdleRef.current = false; return }
    if (mode === 'IDLE') saveAskSawIdleRef.current = true
    if (w1Active || mode === 'CARRY' || (mode !== 'IDLE' && saveAskSawIdleRef.current)) closeSaveAsk()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [w1Active, mode, saveAsk])
  // A higher-priority window (W-1/W-2) always wins; a confirm window a
  // screen opened before the fault/estop landed must not linger underneath
  // it (DetailedDesign-webui.md §2.1 stacking order applies to W-4 too).
  useEffect(() => {
    if (w1Active || mode === 'CARRY') setConfirmOpen(false)
  }, [w1Active, mode])

  const confirmWindowApi = useMemo(() => ({
    isOpen: confirmOpen,
    mountNode: confirmMount,
    open: () => setConfirmOpen(true),
    close: () => setConfirmOpen(false),
  }), [confirmOpen, confirmMount])

  useEffect(() => {
    if (!ros) { estopTopicRef.current = null; return }
    const ROSLIB = window.ROSLIB
    if (!ROSLIB) return
    estopTopicRef.current = new ROSLIB.Topic({
      ros, name: TOPICS.ESTOP_UI, messageType: MSG_TYPES.BOOL,
    })
    return () => { estopTopicRef.current = null }
  }, [ros])

  const publishEstopUi = useCallback((value) => {
    estopTopicRef.current?.publish(new window.ROSLIB.Message({ data: value }))
  }, [])

  // DetailedDesign-safety.md §6.3: "press" must be re-affirmed continuously
  // (2Hz) so a dead UI doesn't leave a false impression of being held;
  // "release" is sent once, explicitly, and only on the release-bar press.
  useEffect(() => {
    if (!uiEngaged) return
    publishEstopUi(true)
    publishTimerRef.current = setInterval(() => publishEstopUi(true), 1000 / ESTOP_UI_HZ)
    return () => clearInterval(publishTimerRef.current)
  }, [uiEngaged, publishEstopUi])

  const handleEstopClick = useCallback(() => setUiEngaged(true), [])

  const handleRelease = useCallback(() => {
    setUiEngaged(false)
    publishEstopUi(false)
  }, [publishEstopUi])

  return (
    // brief-onsite-ux2 F-7: data-screen lets theme.css scope W-6 (#jogWin,
    // rendered as a sibling of #body below via <Windows>, not a DOM
    // descendant of the screen it floats over) to S-20/S-21 without moving
    // any other screen's markup or CSS. screenId is 'S-20'/'S-21' (SCREEN_IDS).
    <div id="app" data-screen={screenId}>
      <Header
        screenName={screenName}
        mode={mode}
        stateName={stateName}
        stale={stale}
        zone={zone}
        devMode={devMode}
        estopEngaged={uiEngaged || mode === 'ESTOP'}
        onEstopClick={handleEstopClick}
        faultBadgeVisible={w1Active && w1Acked}
        onFaultBadgeClick={() => setW1Acked(false)}
        recentFaultText={(()=>{
          const rec = latestRecord(faultRecords)
          return rec && isWithinRecentWindow(rec, Math.floor(Date.now()/1000)) ? recentFaultText(rec) : null
        })()}
        onRecentFaultClick={() => setHistoryOpen(true)}
        bandItems={bandItems}
        blockedElapsedMs={blocked.elapsedMs}
        onReroute={blocked.reroute}
        guide={guideBand}
        onHintFit={setHintFits}
        chipOverride={chipOverride}
        obstacleWaiting={waitChip.shown}
      />
      {/* Screens (WP-UI-02+) read mode/state/stale themselves via
          useSystemState() -- see ros/useSystemState.js -- rather than
          having them threaded through here as props. They reach W-4
          (the confirm window) via useConfirmWindow() -- see
          shell/confirmWindow.js. */}
      <ConfirmWindowContext.Provider value={confirmWindowApi}>
        <JogPanelContext.Provider value={jogPanelApi}>
          {/* WS-9R (2026-09-04): 止まっている理由を必ず画面に出す。
              実機「謎の一時停止。画面をスクロールしたりすると復帰する」の後半。
              速度上限が 0 に落ちても、フォルトでも一時停止でもないので画面に
              何も出ず、操作者に理由が分からなかった。
              非常停止・フォルトは W-1 の窓が別に説明するので、窓が出ている間は
              二重に出さない。 */}
          {/* D107: 非常停止（ESTOP・CARRY）の間は押したときの画面を残す（main.jsx）。触れないよう inert にし、
              走行の指令を出す部品は ScreenFrozenContext で止める（parts/JogConsole.jsx）。 */}
          <HeaderChipContext.Provider value={setChipOverride}>
          <GuideBandContext.Provider value={setGuideBand}>
          <ScreenFrozenContext.Provider value={frozen}>
            <main id="body" inert={frozen ? '' : undefined}>
              <FollowHoldContext.Provider value={followStopKind(state, followHold) === 'obstacle' ? followHold : null}>
              <TargetGhostContext.Provider value={targetMemory.ghost}>
                <NewDestinationContext.Provider value={blocked.forget}>
                  <HelpHintContext.Provider value={helpHintApi}>
                    <BodyErrorBoundary>{children}</BodyErrorBoundary>
                  </HelpHintContext.Provider>
                </NewDestinationContext.Provider>
              </TargetGhostContext.Provider>
              </FollowHoldContext.Provider>
            </main>
          </ScreenFrozenContext.Provider>
          </GuideBandContext.Provider>
          </HeaderChipContext.Provider>
        </JogPanelContext.Provider>
      </ConfirmWindowContext.Provider>
      {isAutonomousRun(mode, stateName) && (
        <div className="autonomous-frame" data-testid="autonomous-frame" aria-hidden="true" />
      )}
      <Windows
        ros={ros}
        screenId={screenId}
        w1Active={w1Active}
        mode={mode}
        stateName={stateName}
        prevMode={state?.prev_mode ?? null}
        working={state?.working ?? false}
        estopUi={estopUi}
        estopHw={estopHw}
        estopFromUi={!!state?.estop_from_ui}
        fault={fault}
        activeFaultTypes={activeFaultTypes}
        pauseReason={state?.pause_reason ?? ''}
        attributes={attributes}
        onTrigger={sendTrigger}
        w1Acked={w1Acked}
        setW1Acked={setW1Acked}
        confirmOpen={confirmOpen}
        onConfirmMount={setConfirmMount}
        lastRejectReason={lastRejectReason}
        jogOpen={jogOpen}
        onJogClose={() => setJogOpen(false)}
        guideKey={guideKey}
        guideDetail={guideDetail}
        onGuideClose={closeGuide}
        saveAsk={saveAsk}
        onSaveYes={handleSaveYes}
        onSaveNo={handleSaveNo}
        onSaveCancel={handleSaveCancel}
        saveBusy={saveBusy}
        saveError={saveError}
        autoBrake={state?.auto_brake}
        autoBrakeCanToggle={!stale && state?.mode != null}
        confirmWindow={confirmWindowApi}
        faultRecords={faultRecords}
        w1FaultType={w1FaultTypeRef.current}
        w1SinceSec={w1SinceSec}
        historyOpen={historyShown}
        onHistoryClose={() => setHistoryOpen(false)}
      />
      <EstopReleaseBar show={releaseShown} onRelease={handleRelease} />
      {guideBand && <GuideFrames targets={guideBand.targets} />}
      <HelpLayer screenId={screenId} />
    </div>
  )
}

// SystemStateProvider はここではなく main.jsx のルート（ルータの外側）に置く。
//
// 2026-09-02: 以前はこの AppShell が画面ごとに Provider を張っていたため、
// ルータ (main.jsx の Screens) が SystemState.mode を読めず、画面遷移が
// ローカル state の一方通行になっていた。その結果「ロボット側でモードが
// 変わっても画面が追随しない」＝ 画面は教示のままなのに FSM は IDLE、という
// 乖離が起き、操作が全部拒否されて動けなくなる不具合になっていた。
// Provider を上へ出して、画面をモードから導出できるようにしている。
export default function AppShell({ screenName, screenId, children }) {
  return (
    <AppShellInner screenName={screenName} screenId={screenId}>{children}</AppShellInner>
  )
}
