// screens/S21Test.jsx — S-21, 試験 (Spec-webui.md §3.11。型「走らせる」。タブは無い)。
//
// 右列のボタンはどの状態でも同じ 9 個・同じ位置（終了・停止│走行・手動・中断・
// 待機場所・次の配電盤・呼び寄せ・測定機能へ・カメラ）。終了と人検出は左上の
// 操作バー。地図のピンを押すと吹き出しに「行き先にする」、押すとそのまま出発。
// 待機場所の宣言は無い（D58）。地図が出せない間は主表示の中央に「会場地図を開く」。
//
// FSM（th_state/config/transitions.yaml）:
//   C-15:      IDLE --ui.goto{kind:PANEL|HOME|SUMMON}--> *（goto_allowed）
//   T-PNAV/T-HNAV: PANEL_NAV / HOME_NAV（--ui.stop/run--> PAUSE/NAV、着地で
//               AT_PANEL / IDLE）
//   T-ATP-01/02（ui.working）: AT_PANEL IDLE_P <-> WORKING。「測定機能へ」が
//               停止命令を立て、「停止を解く」が W-4 の確認のあと解く。
//   T-ATP-05:   AT_PANEL(IDLE_P) --ui.goto--> $arg.kind
//   T-NAV-goto-reject: PANEL_NAV / SUMMON / HOME_NAV の全状態（PAUSE 含む）で ui.goto は拒否（SM-3.1.2-118）
//   T-SUM-01:   SUMMON --evt.two_point_done--> WAIT_CLEAR（2 点指示は
//               /onsite/two_point を purpose='SUMMON' index 1→2 で呼ぶ）
//   T-SUM-05:   SUMMON(WAIT_CLEAR) --ui.abort--> POINT
//   T-SUM-15:   SUMMON(POINT) --ui.select_target--> set_target
//   ui.save は出さない（地図更新は使えない間は出さない。§3.3 (c)）。
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useSystemState } from '../ros/useSystemState.js'
import { useSlamOpenStage } from '../ros/useSlamOpenStage.js'
import { useTrigger } from '../ros/useTrigger.js'
import { useParamsOverrides } from '../ros/useParamsOverrides.js'
import { useSetFlag, TRACKER_FLAG } from '../ros/useSetFlag.js'
import { useOnsitePins } from '../ros/useOnsitePins.js'
import { usePersonTargets } from '../ros/usePersonTargets.js'
import { usePersonStatus } from '../ros/usePersonStatus.js'
import { useScan } from '../ros/useScan.js'
import { useOnsiteService } from '../ros/useOnsiteService.js'
import { useMapSessionStatus } from '../ros/useMapSessionStatus.js'
import { resolveMapOpened, venueMapJustOpened } from '../ros/mapSessionState.js'
import { useWaitClearStatus } from '../ros/useWaitClearStatus.js'
import { useOnsiteMapView } from '../ros/useOnsiteMapView.js'
import { useOnsiteCostmap } from '../ros/useCostmap.js'
import { usePlannedPath } from '../ros/usePlannedPath.js'
import { useRoutePose } from '../ros/useRoutePose.js'
import { useJogPanel } from '../shell/jogPanel.js'
import { venueOpenAllowed } from '../modes/stopOnlyGuard.js'
import { isWorkingActive } from '../shell/limits.js'
import { needsArmConfirmForExit } from '../modes/armConfirm.js'
import { useMeasureUiPort, openMeasureUi } from '../ros/useMeasureUiPort.js'
import { useConfirmWindow } from '../shell/confirmWindow.js'
import { RunLayout } from '../shell/Layouts.jsx'
import StopRunToggle from '../parts/StopRunToggle.jsx'
import ReasonButton from '../parts/ReasonButton.jsx'
import PersonDetectToggle from '../parts/PersonDetectToggle.jsx'
import HelpTip from '../parts/HelpTip.jsx'

import AutoBrakeDevCard from '../parts/AutoBrakeDevCard.jsx'
import RadarSelect from '../parts/RadarSelect.jsx'
import OnsiteMap from '../parts/OnsiteMap.jsx'
import LoadingNote from '../parts/LoadingNote.jsx'
import { scanToPoints } from '../parts/scanToPoints.js'
import attributes from '../generated/attributes.json'
import {
  NAV_MODES, atHomeHeading, measureOpenableFor, nextDest, nextPanelPin, onsiteReasons, abortAvailable,
  pinNearestToPoint, remainingToDest, runBlockedByVenue,
} from './onsiteSteps.js'
import { baseToWorld } from '../mapGeometry.js'
import { REJECT_REASONS, reasonLabel, UNKNOWN_REASON_LABEL } from '../i18n/reasons.js'
import { OP_LABELS, TOGGLE_RESUME, TOGGLE_RUN, stateLabel } from '../i18n/states.js'
import './S21Test.css'
import { useHeaderChip } from '../shell/headerChip.js'
import {
  BADGE_JOG_DENIED, BADGE_NO_HOME_PIN, BADGE_NO_PANEL_PIN,
  BADGE_GOTO_PAUSED, BADGE_GOTO_MOVING, BADGE_VENUE_NOT_LOADED, BADGE_OPEN_VENUE_FIRST,
  S20_MAP_ARIA, S20_MAP_NO_POSE, S20_MAP_ROBOT, S20_MAP_TARGET,
  S20_PIN_YAW, S21_PREP_CHIP, S21_HEAD_DEST, S21_HEAD_PANEL, S21_WIZ_STEP_LABEL,
  S21_SELECT_HINT,
  S21_RETRY, S21_OPEN_VENUE_FAIL,
  S21_OPEN_VENUE_MAP, S21_OPEN_VENUE_HINT, S21_OPEN_VENUE_HOW, S21_OPEN_VENUE_DENY,
  S21_DEST_HOME, S21_DEST_NEXT_DEST, S21_DEST_LAST_HOME, S21_DEST_NEXT_PANEL, S21_DEST_SUMMON_HERE,
  S21_PIN_GO, S21_MEASURE, S21_UNSTOP,
  S21_UNSTOP_TITLE, S21_UNSTOP_BODY, S21_UNSTOP_YES, S21_UNSTOP_NO,
  S21_MEASURE_STOP_FIRST, S21_UNSTOP_ADJUST,
  S21_ABORT_NONE, S21_RECORD, S21_NO_TARGET,
  S21_BLOCKED_TITLE, S21_BLOCKED_BODY, S21_BLOCKED_REROUTE, S21_BLOCKED_ABORT,
  S21_WHERE_REMAIN, S21_WHERE_AT_PANEL, S21_WHERE_TO, S21_WHERE_MIDWAY, S21_SUMMON_POS,
  S21_WIZ_STEP1, S21_WIZ_STEP2,
  S21_WAIT_TITLE, S21_WAIT_DIST, S21_WAIT_CLEARING, S21_WAIT_CANCEL,
  S21_CAMERA, S21_CAMERA_NO_URL, S21_CAMERA_BAD_URL,
  S21_OPEN_MEASURE, S60_ARM_TOGGLE_TITLE, S60_ARM_QUESTION, S60_ARM_CANCEL, S60_ARM_OK,
  TRACKER_OFF, TRACKER_STOP_DENIED,
} from '../i18n/screens.js'

// onsiteReasons() は画面ローカルの意味キーだけを返す。文言解決はここで行う。
// working_in_progress / wait_clear_active は guards.py に実在するキーなので
// その 2 つだけ reasons.js の文言をそのまま使う（新設しない）。
const ONSITE_BADGE_TEXT = {
  jog_denied: BADGE_JOG_DENIED,
  no_panel_pin: BADGE_NO_PANEL_PIN,
  no_home_pin: BADGE_NO_HOME_PIN,
  goto_paused: BADGE_GOTO_PAUSED,
  goto_moving: BADGE_GOTO_MOVING,
  venue_not_loaded: BADGE_VENUE_NOT_LOADED,
  open_venue_first: BADGE_OPEN_VENUE_FIRST,
  working_in_progress: REJECT_REASONS.working_in_progress,
  wait_clear_active: REJECT_REASONS.wait_clear_active,
}

// SG-C8: 退避待ちバーの全体時間は画面に直書きしない（remaining_sec の初回値）。
function waitBarPct(wait, totalSec) {
  if (wait.verdict === 'OK') return 100
  if (wait.verdict === 'NOT_CLEAR') return 4
  if (!(totalSec > 0)) return 4
  const remain = Math.max(0, wait.remaining_sec)
  return Math.max(4, Math.min(96, 100 - (remain / totalSec) * 100))
}

const MOVING_STATES = ['NAV', 'ALIGN', 'BLOCKED']

export default function S21Test({ onExit }) {
  const { ros, state, stale } = useSystemState()
  const openStage = useSlamOpenStage(ros)
  // 1b-5 (SG-A6): 会場地図の読み直しは停止中だけ（Spec.md SD-9）。
  const mapOpAllowed = venueOpenAllowed(state, stale)
  const sendTrigger = useTrigger()
  const setFlag = useSetFlag()
  const [trackerErr, setTrackerErr] = useState(null)
  async function requestTracker(next) {
    setTrackerErr(null)
    try {
      const res = await setFlag(TRACKER_FLAG, next, 's21-target')
      if (!res?.accepted) {
        setTrackerErr(reasonLabel(res?.reject_reason_key) ?? UNKNOWN_REASON_LABEL)
      }
    } catch {
      setTrackerErr(UNKNOWN_REASON_LABEL)
    }
  }
  const pins = useOnsitePins(ros)
  const personTargets = usePersonTargets(ros)
  const personStatus = usePersonStatus(ros)
  const scan = useScan(ros)
  const routeMap = useOnsiteMapView(ros)
  const routePose = useRoutePose(ros)
  const costmapData = useOnsiteCostmap(ros)
  const plannedPath = usePlannedPath(ros, state)
  const mapSession = useMapSessionStatus(ros)
  const wait = useWaitClearStatus(ros)
  const { twoPoint, selectPin, openVenueMap } = useOnsiteService()
  const jogPanel = useJogPanel()
  const confirmWindow = useConfirmWindow()
  const measurePort = useMeasureUiPort(ros)
  const [measureErr, setMeasureErr] = useState(null)

  const disabledAll = stale || state?.mode == null
  const mode = state?.mode ?? null
  const stateName = state?.state ?? null
  const isNavMode = NAV_MODES.includes(mode)
  // 8-g P3-ui: 「停止命令の間」は WORKING と ADJUST（旋回・並進中）。
  // 判定は isWorkingActive の 1 か所（/system/state.working を優先）。
  // 状態名 WORKING/ADJUST でも停止命令の間として扱う（古い機体で
  // working の欄が無い場合に備える。a2 の試験が縛る）。
  const working = isWorkingActive(state) || stateName === 'WORKING' || stateName === 'ADJUST'
  const adjusting = (mode === 'AT_PANEL' || mode === 'AT_HOME') && stateName === 'ADJUST'
  // 2026-12-07（F-66）: 「測定機能へ」が押せる状態（SM-3.1.2-148・-150）。
  // AT_PANEL/IDLE_P、AT_HOME/IDLE_H・PAUSE、PANEL_NAV・SUMMON・HOME_NAV の PAUSE。
  const measureOpenable = measureOpenableFor(mode, stateName)
  const showWizard = mode === 'SUMMON' && stateName === 'POINT'
  const showWait = mode === 'SUMMON' && stateName === 'WAIT_CLEAR'
  const moving = isNavMode && MOVING_STATES.includes(stateName)

  const trackerEnabled = state?.tracker_enabled === true

  let personPose = null
  if (routePose && personStatus && personStatus.is_lost === false) {
    const [wx, wy] = baseToWorld(personStatus.position.x, personStatus.position.y, routePose)
    personPose = { x: wx, y: wy }
  }

  let scanPoints = null
  if (routePose && scan) {
    scanPoints = scanToPoints(scan).map(({ x, y }) => {
      const [wx, wy] = baseToWorld(x, y, routePose)
      return { x: wx, y: wy }
    })
  }

  // 吹き出し（ピン選択）と行き先（右列 ①の「どこへ」）。
  const [selectedPinId, setSelectedPinId] = useState(null)
  const [destPinId, setDestPinId] = useState(null)
  const [goErr, setGoErr] = useState(null)
  const [unstopOpen, setUnstopOpen] = useState(false)

  // 2 点指示ウィザード（SUMMON/POINT。purpose='SUMMON'）。
  const [wizStep, setWizStep] = useState(1)
  const [wizErr, setWizErr] = useState(null)
  const [wizYaw, setWizYaw] = useState(null)

  // SG-C8: 退避待ちバーの全体時間。
  const waitTotalRef = useRef(0)
  // 会場地図の読み直し（/map_session/open）の結果メッセージ。
  const [venueMsg, setVenueMsg] = useState(null)
  // reload は最大 45s+30s かかる間「読み込んでいます…」を出す。
  const [venueBusy, setVenueBusy] = useState(false)

  useEffect(() => {
    if (showWizard) return undefined
    setWizStep(1)
    setWizErr(null)
    setWizYaw(null)
    return undefined
  }, [showWizard])

  useEffect(() => {
    if (showWait && wait.remaining_sec > waitTotalRef.current) {
      waitTotalRef.current = wait.remaining_sec
    }
    if (!showWait) {
      waitTotalRef.current = 0
    }
  }, [showWait, wait.remaining_sec])

  // ── 操作 ─────────────────────────────────────────────
  function handleFinish() {
    if (needsArmConfirmForExit({
      trigger: 'ui.finish', currentMode: mode, prevMode: state?.prev_mode ?? null, working,
    })) {
      setArmPending({ action: 'finish' })
      confirmWindow.open()
      return
    }
    sendTrigger('ui.finish')
    onExit?.()
  }

  // 他の操作を押したら W-6 を閉じる（W-6 を開いたまま別操作で移らない）。
  function fire(trigger, arg) {
    jogPanel.close()
    sendTrigger(trigger, arg)
  }

  // ピンの吹き出し「行き先にする」→ そのまま出発。
  async function handlePinGo(pin) {
    setGoErr(null)
    if (destMoveReason) {
      setGoErr(destMoveReason)
      return
    }
    if (pin.kind === 'HOME') {
      setDestPinId(pin.id)
      setSelectedPinId(null)
      fire('ui.goto', { kind: 'HOME' })
      return
    }
    const res = await selectPin({ panel_id: pin.id })
    if (res?.success) {
      setDestPinId(pin.id)
      setSelectedPinId(null)
      fire('ui.goto', { kind: 'PANEL' })
    } else {
      setGoErr(res?.message ?? null)
    }
  }

  // 「次の配電盤」→ 順番が次に来る盤へそのまま出発。
  async function handleNextPanel() {
    const dest = nextDest(pins, routePose, { forceFirstPanel: nextForceFirstPanel })
    if (!dest) return
    setGoErr(null)
    if (destMoveReason) {
      setGoErr(destMoveReason)
      return
    }
    if (dest.kind === 'HOME') {
      // 最後の配電盤の次は待機場所。「待機場所」ボタンと同じ経路（select_pin は呼ばない）
      if (dest.pin) gotoDest('HOME')
      return
    }
    const next = dest.pin
    const res = await selectPin({ panel_id: next.id })
    if (res?.success) {
      setDestPinId(next.id)
      fire('ui.goto', { kind: 'PANEL' })
    } else {
      setGoErr(res?.message ?? null)
    }
  }

  function gotoDest(kind) {
    setSelectedPinId(null)
    if (kind === 'HOME') {
      const home = pins.find((p) => p?.kind === 'HOME')
      if (home) setDestPinId(home.id)
    }
    fire('ui.goto', { kind })
  }

  function startSummon() {
    setDestPinId(null)
    fire('ui.goto', { kind: 'SUMMON' })
  }

  async function handleWizPress() {
    setWizErr(null)
    const res = await twoPoint({ purpose: 'SUMMON', index: wizStep })
    if (res?.accepted) {
      if (wizStep === 1) {
        setWizStep(2)
      } else {
        setWizYaw(Math.round(((res.yaw ?? 0) * 180) / Math.PI))
      }
      return
    }
    const key = res?.reject_reason_key
    setWizErr(key ? (REJECT_REASONS[key] ?? key) : null)
  }

  function cancelWait() {
    sendTrigger('ui.abort')
  }

  // 呼び寄せ対象（RadarSelect）。SUMMON/POINT のときだけ送る（T-SUM-15）。
  function handleSelectTarget(index) {
    if (mode !== 'SUMMON' || stateName !== 'POINT') return
    sendTrigger('ui.select_target', { index })
  }

  // S-21 の「カメラ」ボタン（Spec-onsite.md §7.2）。開く先は /params/get の
  // effective.camera_ui_url（S-50 の保存が次の起動に反映される）。
  const { getParams } = useParamsOverrides(ros)
  const [cameraUrl, setCameraUrl] = useState(null)
  useEffect(() => {
    let alive = true
    getParams(['camera_ui_url'])
      .then((payload) => {
        if (alive) setCameraUrl(payload?.effective?.camera_ui_url ?? null)
      })
      .catch(() => { if (alive) setCameraUrl(null) })
    return () => { alive = false }
  }, [getParams])
  const cameraUrlValid =
    typeof cameraUrl === 'string' && (cameraUrl.startsWith('http://') || cameraUrl.startsWith('https://'))
  const cameraUrlReason = cameraUrlValid
    ? null
    : (typeof cameraUrl === 'string' && cameraUrl.trim() !== '' ? S21_CAMERA_BAD_URL : S21_CAMERA_NO_URL)
  const cameraOpenable = !disabledAll && cameraUrlValid

  function openCamera() {
    if (!cameraOpenable) return
    window.open(cameraUrl, '_blank', 'noopener')
  }

  // 8-g P2-ui: 「測定機能へ」（AT_PANEL/IDLE_P）・WORKING の表示・「停止を解く」。
  // 「測定機能へ」を送って受理されたあと、/system/state が WORKING になるまで
  // 待ってから測定機能の画面へ移る（受理＝移る ではない）。
  const [workingPending, setWorkingPending] = useState(false)
  useEffect(() => {
    if (workingPending && (mode === 'AT_PANEL' || mode === 'AT_HOME') && stateName === 'WORKING') {
      setWorkingPending(false)
      openMeasureUi(measurePort)
    }
  }, [workingPending, mode, stateName, measurePort])
  async function startMeasure() {
    if (disabledAll) return
    setMeasureErr(null)
    let res
    try {
      res = await sendTrigger('ui.working', { on: true })
    } catch {
      setMeasureErr(UNKNOWN_REASON_LABEL)
      return
    }
    if (!res?.accepted) {
      setMeasureErr(reasonLabel(res?.reject_reason_key) ?? UNKNOWN_REASON_LABEL)
      return
    }
    setWorkingPending(true)
  }

  // 腕の格納の確認（W-4）の保留: { action: 'finish' | 'unlock' } | null
  const [armPending, setArmPending] = useState(null)
  function confirmArm() {
    const action = armPending?.action
    setArmPending(null)
    confirmWindow.close()
    if (action === 'unlock') {
      sendTrigger('ui.working', { on: false })
    } else {
      sendTrigger('ui.finish')
      onExit?.()
    }
  }
  function cancelArm() {
    setArmPending(null)
    confirmWindow.close()
  }

  // 「停止を解く」→ W-4 の確認のあと停止命令を解く（T-ATP-02 → IDLE_P）。
  // この W-4 は腕の格納の確認そのもの（S21_UNSTOP_TITLE/BODY）。
  function openUnstop() {
    setUnstopOpen(true)
    confirmWindow.open()
  }
  function closeUnstop() {
    setUnstopOpen(false)
    confirmWindow.close()
  }
  function confirmUnstop() {
    closeUnstop()
    sendTrigger('ui.working', { on: false })
  }

  // W-5（経路が塞がれた）は本文の中央に出す（§4・D53）。共通の窓の部品で、
  // ヘッダ以外を幕で暗くする（#overlay の幕。confirmWindow の mountNode へ portal）。
  const blockedOpen = isNavMode && stateName === 'BLOCKED'
  const blockedOwnedRef = useRef(false)
  useEffect(() => {
    if (blockedOpen) {
      blockedOwnedRef.current = true
      confirmWindow.open()
    } else if (blockedOwnedRef.current) {
      blockedOwnedRef.current = false
      confirmWindow.close()
    }
  }, [blockedOpen])

  // 保存した会場地図を開く（/map_session/open, slot:VENUE / mode:reload）。
  // 停止中以外は送らない（サーバ側も拒否する。二重の守り）。
  async function handleOpenVenueMap() {
    if (!mapOpAllowed || venueBusy) return   // 押せない見た目・二重に送らない（D121）
    setVenueMsg(null)
    setVenueBusy(true)
    try {
      const res = await openVenueMap()
      setVenueMsg({ ok: !!res?.success, text: res?.success ? (res?.message ?? '') : S21_OPEN_VENUE_FAIL, detail: res?.success ? '' : (res?.message ?? '') })
    } catch {
      setVenueMsg({ ok: false, text: S21_OPEN_VENUE_FAIL })
    } finally {
      setVenueBusy(false)
    }
  }

  // ── 理由バッジ（画面だけで分かる押せない理由）──
  const venueUnloaded = mapSession?.slot === 'VENUE' && mapSession?.mode === 'UNLOADED'
  // 「会場地図を開く」が出ている間（試験準備の地図のまま・経路の地図を含む）は行き先を選ばせない。
  const mapOpened = resolveMapOpened(mapSession, venueMsg?.ok)
  // #66: 会場地図を開いてから一度も出発していない間は「次の配電盤」を順番の先頭にする。
  // 「出発した」は移動のモード（PANEL_NAV等）に入ったのを見て判断する（ボタンを押した
  // だけでは数えない）。盤の前（AT_PANEL）に居ることも出発した証拠として扱う。
  // 地図を開き直すたびに覚えを戻す。読み込み直して覚えが無くなったときは、移動中・
  // 盤の前に居る場合を除き従来の位置での決め方に戻ってよい（この画面の開き直しでも
  // mapOpened の立ち上がりで戻る）。表示（nextD）と行き先（handleNextPanel）は同じ
  // nextForceFirstPanel を渡す。
  // 覚えはこの画面を開いている間に地図が開いたのを見たときだけ作る。最初から開いて
  // いた場合（読み込み直し等）は作らない＝従来の位置での決め方に戻る（ブリーフ許容）。
  const [firstPanelSinceOpen, setFirstPanelSinceOpen] = useState(false)
  const previousMapStatusRef = useRef(mapSession)
  const previousVenueOkRef = useRef(venueMsg?.ok === true)
  useEffect(() => {
    const previousStatus = previousMapStatusRef.current
    const previousVenueOk = previousVenueOkRef.current
    if (mapSession != null) previousMapStatusRef.current = mapSession
    previousVenueOkRef.current = venueMsg?.ok === true
    const travelled = NAV_MODES.includes(mode) || mode === 'AT_PANEL'
    if (mapOpened && travelled) setFirstPanelSinceOpen(false)
    else if (venueMapJustOpened(previousStatus, mapSession, previousVenueOk, venueMsg?.ok === true)) {
      setFirstPanelSinceOpen(true)
    }
  }, [mapSession, mapOpened, mode, venueMsg?.ok])
  const nextForceFirstPanel = mapOpened && firstPanelSinceOpen
  const reasons = onsiteReasons({
    mode, stateName, attributes, pins, working, venueUnloaded, mapOpened,
  })
  const runBlocked = runBlockedByVenue(mode, stateName, venueUnloaded)
  const manualReason = reasons.manual ? (ONSITE_BADGE_TEXT[reasons.manual] ?? reasons.manual) : null
  const destHomeReason = reasons.destHome ? (ONSITE_BADGE_TEXT[reasons.destHome] ?? reasons.destHome) : null
  const destNextPanelReason = reasons.destNextPanel
    ? (ONSITE_BADGE_TEXT[reasons.destNextPanel] ?? reasons.destNextPanel) : null
  const destSummonHereReason = reasons.destSummonHere
    ? (ONSITE_BADGE_TEXT[reasons.destSummonHere] ?? reasons.destSummonHere) : null
  const destMoveReason = reasons.destMove
    ? (ONSITE_BADGE_TEXT[reasons.destMove] ?? reasons.destMove) : null

  // 機体が「会場地図を開いていない」（/map_session/status の UNLOADED）と言っている間は札「準備中」
  // （モックアップの unloaded。機体の状態は待機中のまま）。まだ届いていない間は機体の状態の札のまま
  const venueUnloadedNow = mapSession?.slot === 'VENUE' && mapSession?.mode === 'UNLOADED'
  useHeaderChip(venueUnloadedNow ? S21_PREP_CHIP : null)

  // 停止│走行：走行中は停止、PAUSE からは再開（会場地図が無い間は押せない）。
  const stopEnabled = !disabledAll && moving
  const runEnabled = !disabledAll && isNavMode && stateName === 'PAUSE' && !runBlocked
  const runLabel = stateName === 'PAUSE' ? TOGGLE_RESUME : TOGGLE_RUN

  // 中断：移動中・一時停止中・経路が塞がれた間・呼び寄せの位置指定中に効く。
  const abortOk = abortAvailable(mode, stateName)
  const abortDisabled = disabledAll || !abortOk

  // 右列 ①「どこへ・あとどれだけ」。
  const destPin = pins.find((p) => p.id === destPinId) ?? null
  // 行き先を特定できないまま移動中が始まったとき（画面を開き直した等）も
  // 経路の終端から行き先のピンを引く（§3.11 ①「行き先の名前」）。
  const pathDestPin = destPin
    ?? (plannedPath?.length ? pinNearestToPoint(pins, plannedPath[plannedPath.length - 1]) : null)
  const remain = remainingToDest({ plannedPath, robotPose: routePose, destPin })
  let whereText
  // #77: 一時停止中も移動中と同じ行き先を出す（MOVING_STATES 自体は停止の判定用に変えない）。
  if (isNavMode && (MOVING_STATES.includes(stateName)
    || (stateName === 'PAUSE' && ['SUMMON', 'PANEL_NAV', 'HOME_NAV'].includes(mode)))) {
    if (pathDestPin) {
      whereText = S21_WHERE_TO(pathDestPin.name || pathDestPin.id)
    } else if (mode === 'SUMMON') {
      whereText = S21_SUMMON_POS
    } else if (mode === 'HOME_NAV') {
      whereText = S21_DEST_HOME
    } else {
      whereText = ''
    }
  } else if (mode === 'AT_PANEL') {
    const cur = destPin ?? nextPanelPin(pins, routePose) ?? pins.find((p) => p?.kind === 'PANEL')
    whereText = cur ? S21_WHERE_AT_PANEL(cur.name || cur.id) : S21_SELECT_HINT
  } else if (mode === 'SUMMON') {
    whereText = S21_SUMMON_POS
  } else if (mode === 'AT_HOME') {
    // #68: 行き先が無い待機中は機体の位置で見出しを選ぶ（待機場所の上／途中／不明）。
    const heading = atHomeHeading(pins, routePose)
    whereText = heading === 'HOME' ? S21_DEST_HOME
      : heading === 'MIDWAY' ? S21_WHERE_MIDWAY : S21_SELECT_HINT
  } else {
    whereText = S21_SELECT_HINT
  }
  if (venueUnloadedNow) whereText = ''   // 会場地図が無い間は「どこへ」も無い（モックアップの unloaded）
  const whereRemain = (isNavMode && remain != null) ? S21_WHERE_REMAIN(remain) : null

  // 呼び寄せ：対象を選ばなければ記録しない（対象が見えないまま実行させない）。
  const targetSelected = (personTargets.selected_index ?? -1) >= 0
  const wizDisabled = disabledAll || !trackerEnabled || !targetSelected

  const selectedPin = pins.find((p) => p.id === selectedPinId) ?? null

  // ピン以外を押したら吹き出しを消す（取り消し）。
  function onMapBackgroundClick(e) {
    if (e.target.closest('[data-testid^="s21-map-pin-"]')) return
    if (e.target.closest('[data-testid="s21-pin-bubble"]')) return
    setSelectedPinId(null)
  }

  // 操作バーの直の子として並べる（モックアップの .opbar: 終了・人検出の語・切│入）
  const opbar = (
    <>
      <HelpTip helpKey="finish">
        <button
          type="button"
          className="btn exit"
          data-testid="s21-finish"
          disabled={disabledAll}
          onClick={handleFinish}
        >
          {/* D28: 印はメインメニューの区分だけ。終了は語だけ（モックアップ .b.exit） */}
          <span>{OP_LABELS.finish}</span>
        </button>
      </HelpTip>
      <PersonDetectToggle
        enabled={trackerEnabled}
        canToggle={!disabledAll && !(mode === 'SUMMON' && trackerEnabled)}
        onToggle={requestTracker}
        testId="s21-tracker"
      />
      {/* 呼び寄せ中は切れない（切│入の「切」が押せない見た目）。読み上げ用に理由を残す */}
      {mode === 'SUMMON' && trackerEnabled && (
        <span className="sr" data-testid="s21-tracker-stop-denied">{TRACKER_STOP_DENIED}</span>
      )}
      {trackerErr && (
        <span className="note" data-testid="s21-tracker-error">{trackerErr}</span>
      )}
    </>
  )

  const main = (
    <>
      {!mapOpened && (
        <div className="card" data-testid="s21-map-gate">
          <div className="note" data-testid="s21-map-gate-msg">{S21_OPEN_VENUE_HINT}</div>
          <div className="note mut" data-testid="s21-map-gate-how">{S21_OPEN_VENUE_HOW}</div>
          {venueBusy ? (
            <LoadingNote active stage={openStage} stale={stale} testId="s21-map-gate-busy" />
          ) : (
            <HelpTip helpKey="venueOpen">
              <ReasonButton
                className="wide mt"
                data-testid="s21-map-gate-open"
                disabled={disabledAll || !mapOpAllowed}
                reason={(!mapOpAllowed && !disabledAll) ? S21_OPEN_VENUE_DENY : null}
                reasonTestId="s21-map-gate-reason"
                onClick={() => handleOpenVenueMap()}
              >
                <span>{S21_OPEN_VENUE_MAP}</span>
              </ReasonButton>
            </HelpTip>
          )}
          {venueMsg && !venueMsg.ok && (
            <>
              <div className="note mt err" data-testid="s21-open-venue-msg">
                {venueMsg.text}
                {/* 機体が返した理由（調べるための詳細）。案内の文の下に小さく */}
                {venueMsg.detail && <small className="mut" style={{ display: 'block' }} data-testid="s21-open-venue-detail">{venueMsg.detail}</small>}
              </div>
              {!venueBusy && (
                <button type="button" className="btn wide mt" data-testid="s21-map-gate-retry" onClick={() => handleOpenVenueMap()}>
                  <span>{S21_RETRY}</span>
                </button>
              )}
            </>
          )}
        </div>
      )}

      {mapOpened && (
        <div className="mapWrap" onClick={onMapBackgroundClick}>
          <OnsiteMap
            mapData={routeMap}
            pins={pins}
            robotPose={routePose}
            personPose={personPose}
            personLabel={S20_MAP_TARGET}
            costmapData={costmapData}
            plannedPath={plannedPath}
            scanPoints={scanPoints}
            selectedPinId={selectedPinId}
            onSelectPin={setSelectedPinId}
            ariaLabel={S20_MAP_ARIA}
            noPoseLabel={S20_MAP_NO_POSE}
            robotLabel={S20_MAP_ROBOT}
            rotationDeg={mapSession && mapSession.slot === 'VENUE' ? mapSession.view_rotation_deg : null}
            testId="s21"
            mapKey={mapSession?.instance_id ?? ''}
            blocked={isNavMode && stateName === 'BLOCKED'}
          />
          <LoadingNote
            active={venueBusy}
            stage={openStage}
            stale={stale}
            testId="s21-map-overlay"
            variant="map-overlay"
          />
          {selectedPin && (
            <div className="card s21-pin-bubble" data-testid="s21-pin-bubble">
              <span className="b sm" data-testid="s21-pin-bubble-name">
                {selectedPin.name || selectedPin.id}
              </span>
              <HelpTip helpKey="pinGo">
                <ReasonButton
                  className="go"
                  data-testid="s21-pin-go"
                  disabled={disabledAll || !!destMoveReason}
                  reason={destMoveReason}
                  reasonTestId="s21-pin-go-reason"
                  onClick={() => handlePinGo(selectedPin)}
                >
                    <span>{S21_PIN_GO}</span>
                </ReasonButton>
              </HelpTip>
            </div>
          )}
          {goErr && (
            <div className="note err" data-testid="s21-go-err">{goErr}</div>
          )}
          {/* 呼び寄せ：主表示にレーダーを重ねる（§3.11）。手順の帯は地図の下。 */}
          {showWizard && trackerEnabled && (
            <div className="s21-radar-ovr">
              <RadarSelect
                candidates={personTargets.candidates}
                selectedIndex={personTargets.selected_index}
                isLost={personTargets.is_lost}
                confidence={personTargets.confidence}
                onSelect={handleSelectTarget}
              />
            </div>
          )}
        </div>
      )}

      {/* 呼び寄せの手順・退避待ちは地図の下の帯（§3.11。モックアップの .flow.reg。試験準備の登録の帯と同じ形） */}
      {(showWizard || showWait) && (
        <div className="s21-summon-band" data-testid="s21-summon-band" data-pos="band">
          {!trackerEnabled && showWizard && (
            <span className="msg note" data-testid="s21-summon-tracker-off">{TRACKER_OFF}</span>
          )}
          {trackerEnabled && showWizard && (
            <div className="s21-bandrow" data-testid="s21-wizard">
              <span className="stp">{S21_WIZ_STEP_LABEL(wizStep)}</span>
              <span className="msg mut">{wizStep === 1 ? S21_WIZ_STEP1 : S21_WIZ_STEP2}</span>
              {wizErr && <span className="note err" data-testid="s21-wiz-err">{wizErr}</span>}
              {wizYaw != null ? (
                <span className="note" data-testid="s21-wiz-done">{S20_PIN_YAW(wizYaw)}</span>
              ) : (
                <HelpTip helpKey="record">
                  <ReasonButton
                    className="adv"
                    data-testid="s21-wiz-press"
                    disabled={wizDisabled}
                    reason={(!targetSelected && trackerEnabled) ? S21_NO_TARGET : null}
                    reasonTestId="s21-wiz-reason"
                    onClick={handleWizPress}
                  >
                    <span>{S21_RECORD}</span>
                  </ReasonButton>
                </HelpTip>
              )}
            </div>
          )}
          {showWait && (
            <div className="s21-bandrow" data-testid="s21-clear-box">
              <span className="stp">{S21_WAIT_TITLE}</span>
              <span className="msg s21-wait-msg">
                <span className={`s21-bar ${wait.verdict === 'OK' ? 'ok' : (wait.verdict === 'NOT_CLEAR' ? 'nope' : '')}`} data-testid="s21-clear-bar">
                  <i style={{ width: `${waitBarPct(wait, waitTotalRef.current)}%` }} />
                </span>
                <b className="mono" data-testid="s21-clear-dist">{S21_WAIT_DIST(wait.distance_m)}</b>
                <span className="mut" data-testid="s21-clear-hint">{S21_WAIT_CLEARING}</span>
              </span>
              <button
                type="button"
                className="btn"
                data-testid="s21-wait-cancel"
                disabled={disabledAll}
                onClick={cancelWait}
              >
                {S21_WAIT_CANCEL}
              </button>
            </div>
          )}
        </div>
      )}

      {/* W-5（経路が塞がれた）は #overlay に portal して本文の中央に出す（§4・D53）。 */}
      {blockedOpen && confirmWindow.isOpen && confirmWindow.mountNode && createPortal(
        <>
          <header className="s21-win-head" data-testid="s21-blocked">{S21_BLOCKED_TITLE}</header>
          <div className="bodyw">
            <p className="wl mut" data-testid="s21-blocked-msg">
              {destPin ? `${S21_WHERE_TO(destPin.name || destPin.id)}　` : ''}{S21_BLOCKED_BODY}
            </p>
          </div>
          <footer>
            <HelpTip helpKey="reroute">
              <button
                type="button"
                className="btn"
                data-testid="s21-blocked-reroute"
                onClick={() => fire('ui.reroute')}
              >
                {S21_BLOCKED_REROUTE}
              </button>
            </HelpTip>
            <HelpTip helpKey="abort">
              <button
                type="button"
                className="btn danger abort"
                data-testid="s21-blocked-abort"
                onClick={() => fire('ui.abort')}
              >
                {S21_BLOCKED_ABORT}
              </button>
            </HelpTip>
          </footer>
        </>,
        confirmWindow.mountNode,
      )}
    </>
  )

  // ① 1 行（行き先は左・残りは右。モックアップの .where の span・b）
  const where = (
    <>
      <span data-testid="s21-where">{whereText}</span>
      {whereRemain && <b data-testid="s21-where-remain">{whereRemain}</b>}
    </>
  )

  const toggle = (
    <StopRunToggle
      stopLabel="停止する"
      runLabel={runLabel}
      stopEnabled={stopEnabled}
      runEnabled={runEnabled}
      runDenyReason={runDisabledReason()}
      onStop={() => fire('ui.stop')}
      onRun={() => fire('ui.run')}
      testId="stop-run-toggle"
    />
  )

  function runDisabledReason() {
    if (disabledAll || !isNavMode || stateName !== 'PAUSE') return null
    if (runBlocked) return BADGE_VENUE_NOT_LOADED
    return null
  }

  const nextD = nextDest(pins, routePose, { forceFirstPanel: nextForceFirstPanel })
  const nextIsHome = nextD?.kind === 'HOME' && !destNextPanelReason
  const nextHomeMissing = nextIsHome && !nextD.pin
  const nextPin = nextD?.pin ?? null
  // 移動中・測定中・会場地図なし（destNextPanelReason）が優先。HOME で待機場所ピン無しは no_home_pin
  const nextReason = destNextPanelReason ?? (nextHomeMissing ? (ONSITE_BADGE_TEXT.no_home_pin ?? BADGE_NO_HOME_PIN) : null)
  // 行き先の名前は押せる（押せばそのまま出発する）ときだけ出す。押せない間も 2 行ぶんの高さは保つ（D14・R2）
  const nextPanelOk = !!nextPin && !disabledAll && !nextReason
  // ②の下: 「手動」（W-6）と「中断」を並べる（§3.11・D99）
  const ops = (
    <div className="row">
      <HelpTip helpKey="manual">
        <ReasonButton
          className="manual"
          data-testid="s21-manual"
          disabled={disabledAll || !!manualReason}
          reason={manualReason}
          reasonTestId="reason-manual"
          onClick={() => jogPanel.open()}
        >
          <span>{OP_LABELS.manual}</span>
        </ReasonButton>
      </HelpTip>
      <HelpTip helpKey="abort">
        <ReasonButton
          className="danger abort"
          data-testid="s21-abort"
          disabled={abortDisabled}
          reason={!abortOk ? S21_ABORT_NONE : null}
          reasonTestId="s21-abort-reason"
          onClick={() => fire('ui.abort')}
        >
          <span>{S21_BLOCKED_ABORT}</span>
        </ReasonButton>
      </HelpTip>
    </div>
  )

  // ③ 行き先・盤の前（モックアップの dayView）。地図で埋まるのでスティックは置かず（§3.3）、④ の場所に置く。
  // ボタンは全状態で同じ 7 個・同じ位置（R2）
  const jog = (
    <>
      <h3>{S21_HEAD_DEST}</h3>
      <HelpTip helpKey="nextPanel">
        <ReasonButton
          className={`${nextPanelOk ? "go go-paint wide" : "go wide"}`}
          data-testid="s21-dest-next-panel"
          disabled={disabledAll || !!nextReason || !nextPin}
          reason={nextReason}
          reasonTestId="reason-s21-dest-next-panel"
          onClick={handleNextPanel}
        >
          <span>
            {nextIsHome ? S21_DEST_NEXT_DEST : S21_DEST_NEXT_PANEL}
            <small data-testid="s21-next-panel-name">{nextPin && nextPanelOk ? (nextIsHome ? S21_DEST_LAST_HOME : `${nextPin.name || nextPin.id} へ`) : '\u00a0'}</small>
          </span>
        </ReasonButton>
      </HelpTip>
      <div className="row">
        <HelpTip helpKey="destHome">
          <ReasonButton
            className="go"
            data-testid="s21-dest-home"
            disabled={disabledAll || !!destHomeReason}
            reason={destHomeReason}
            reasonTestId="reason-s21-dest-home"
            onClick={() => gotoDest('HOME')}
          >
              <span>{S21_DEST_HOME}</span>
          </ReasonButton>
        </HelpTip>
        <HelpTip helpKey="summon">
          <ReasonButton
            className="go"
            data-testid="s21-dest-summon-here"
            disabled={disabledAll || !trackerEnabled || !!destSummonHereReason}
            reason={!trackerEnabled ? TRACKER_OFF : destSummonHereReason}
            reasonTestId="reason-s21-dest-summon-here"
            onClick={startSummon}
          >
              <span>{S21_DEST_SUMMON_HERE}</span>
          </ReasonButton>
        </HelpTip>
      </div>
      <h3>{S21_HEAD_PANEL}</h3>
      {measureErr && (
        <div className="note mt" role="alert" data-testid="s21-measure-err">{measureErr}</div>
      )}
      <div className="row">
        {working ? (
          <>
          <HelpTip helpKey="unstop">
            <ReasonButton
              className="stop-unstop"
              data-testid="s21-unstop"
              disabled={disabledAll || stateName === 'ADJUST'}
              reason={stateName === 'ADJUST' ? S21_UNSTOP_ADJUST : null}
              reasonTestId="s21-unstop-reason"
              onClick={openUnstop}
            >
              <span>{S21_UNSTOP}</span>
            </ReasonButton>
          </HelpTip>
          <button
            type="button"
            className="btn"
            data-testid="s21-open-measure"
            disabled={disabledAll}
            onClick={() => openMeasureUi(measurePort)}
          >
            {S21_OPEN_MEASURE}
          </button>
          </>
        ) : (
          <HelpTip helpKey="measure">
            <ReasonButton
              className="measure"
              data-testid="s21-measure"
              disabled={disabledAll || !measureOpenable}
              reason={(!measureOpenable && !disabledAll) ? S21_MEASURE_STOP_FIRST : null}
              reasonTestId="s21-measure-reason"
              onClick={startMeasure}
            >
                  <span>{S21_MEASURE}</span>
            </ReasonButton>
          </HelpTip>
        )}
        {/* 「カメラ」は右端に固定（測定中は「停止を解く」と「測定機能の画面へ」が
            左に増えても、右列の並びとカメラの位置が動かないように。レイアウト安定性）。 */}
        <div style={{ marginLeft: 'auto' }}>
        <HelpTip helpKey="camera">
          <ReasonButton
            className="camera"
            data-testid="s21-camera-open"
            disabled={!cameraOpenable}
            reason={!cameraOpenable && !disabledAll ? cameraUrlReason : null}
            reasonTestId="s21-camera-reason"
            onClick={openCamera}
          >
              <span>{S21_CAMERA}</span>
          </ReasonButton>
        </HelpTip>
        </div>
      </div>
    </>
  )

  return (
    <>
      {/* 左上の操作バーは画面の左上に横 1 列（§3.3・§3.11）。RunLayout の opbar 枠は
          右列の先頭なので、ここでは骨組みの外に置き、枠には空を渡す。 */}
      <RunLayout id="s21" opbar={opbar} main={main} where={where} toggle={toggle} ops={ops} jog={jog} />
      {/* A-15: 開発モードで項目 auto_brake を選んでいるときだけ出る。 */}
      <AutoBrakeDevCard prefix="s21" />
      {armPending && confirmWindow.isOpen && confirmWindow.mountNode && createPortal(
        <>
          <header>{S60_ARM_TOGGLE_TITLE}</header>
          <div className="bodyw">
            <p data-testid="s21-arm-question">{S60_ARM_QUESTION}</p>
          </div>
          <footer>
            <button type="button" className="btn" data-testid="s21-arm-cancel" onClick={cancelArm}>{S60_ARM_CANCEL}</button>
            <button type="button" className="btn primary" data-testid="s21-arm-ok" onClick={confirmArm}>{S60_ARM_OK}</button>
          </footer>
        </>,
        confirmWindow.mountNode,
      )}
      {unstopOpen && confirmWindow.isOpen && confirmWindow.mountNode && createPortal(
        <>
          <header>{S21_UNSTOP_TITLE}</header>
          <div className="bodyw"><p>{S21_UNSTOP_BODY}</p></div>
          <footer>
            <button type="button" className="btn" onClick={closeUnstop}>{S21_UNSTOP_NO}</button>
            <button type="button" className="btn primary" data-testid="s21-unstop-confirm" onClick={confirmUnstop}>{S21_UNSTOP_YES}</button>
          </footer>
        </>,
        confirmWindow.mountNode,
      )}
    </>
  )
}

