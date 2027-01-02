// screens/S20Prep.jsx — S-20, 試験準備 (SCREEN_NAMES.S20 in i18n/screens.js;
// Spec-webui.md §3.10。型「走らせる」。タブは無い（2026-11-27 の作り直し）。
//
// 構成（§3.10 の表どおり）:
//   左上の操作バー: 「終了」／人検出 切│入／自動ブレーキ（ロック付き。常に出す）／
//     「未保存」の印。RunLayout の data-pos="opbar"（右列の上）に入る形の骨組みを
//     使う（配置の詳細は src/shell/Layouts.jsx）。
//   入口: 地図作成中（mappingActive===true）でなければ主表示の中央のカード。
//     前回の地図とピンが残っていれば「続きから再開」＋「新しい試験日として
//     開始」（二段階）、無ければ「地図作成を開始」1 つ。どちらも機体は動かない
//     （塗らない）。地図作成中になったら地図を出す（入口かどうかは機体の
//     状態から導く。A-9）。
//   主表示: 作成中の地図（OnsiteMap。地図の端の道具込み）。「人の位置で」の間は
//     人の候補を地図の上に出し、押して対象を選ぶ（D155。ros/usePersonPlacing.js）。
//     地図の左上には「順番を決める」。ピンを押すと吹き出しで編集する。
//   地図の下の帯: 登録（方式の切り替え＋「待機場所を登録」「配電盤を登録」）。
//     登録中・地図タップ・壁に近い・順番決めの手順と警告の帯はこの帯に重ねて
//     出し、地図の大きさを変えない（D62・D66）。
//   右列: ① ピンの件数 ② 停止│走行（予約。待機場所へ戻る途中だけ停止が押せる）
//     ③ 保存（スティックに触れている間は押せない）・待機場所に戻る
//     ④ スティック常設（速度のスライダ＋スティック＋中速・低速）。
//   「次にやること」ボタンは置かない（D87）。地図の修正・LiDAR 平面認識は作らない。
//
// FSM（th_state/config/transitions.yaml T-PREP-01〜18）:
//   MAPPING --ui.register{kind}(target_confident)--> REGISTER（2 点指示）
//           --ui.select_target{index}(candidate_exists)--> set_target
//           --ui.return_home(home_pin_exists)--> RETURN
//           RETURN --ui.stop--> PAUSE（SM-3.1.2-050a。RETURN 以外の停止は inert）
//           PAUSE --ui.resume_yes--> RETURN ／ --ui.resume_no--> MAPPING
//           * --ui.save--> SAVED（+ commit_venue_map effect）
//           * --ui.finish--> IDLE、SAVED --ui.run--> MAPPING
// 2 点指示は /onsite/two_point を index 1→2 で呼ぶ（サーバが evt.register_ok を
// 出して REGISTER を抜け、pin_registrar が place_pin でピンを永続化する。
// UI は待つだけ）。配電盤の順番変更は R-5 の /onsite/edit_pin（move / order_ids）で
// 送る（機体側はマージ済み）。
//
// 終了は ui.finish を送るだけ。受理されれば FSM が IDLE になり main.jsx が S-01 に戻す。
// onTrigger/onClick を空関数にしない（全操作ボタンを e2e/s20-prep.spec.js で検証）。
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useSystemState } from '../ros/useSystemState.js'
import { useSlamOpenStage } from '../ros/useSlamOpenStage.js'
import { useTrigger } from '../ros/useTrigger.js'
import { useSetFlag, TRACKER_FLAG } from '../ros/useSetFlag.js'
import { trackerStopAllowed } from '../modes/trackerControlPolicy.js'
import { mapOrParamOpAllowed } from '../modes/stopOnlyGuard.js'
import { useOnsitePinsState } from '../ros/useOnsitePins.js'
import { useVenueMapInfo } from '../ros/useVenueMapInfo.js'
import VenueMapCard from '../parts/VenueMapCard.jsx'
import { usePersonTargets } from '../ros/usePersonTargets.js'
import { usePersonStatus } from '../ros/usePersonStatus.js'
import { useScan } from '../ros/useScan.js'
import { useScanOnMap } from '../ros/useScanOnMap.js'
import { useOnsiteService } from '../ros/useOnsiteService.js'
import { usePersonPlacing } from '../ros/usePersonPlacing.js'
import { usePinWarning } from '../ros/usePinWarning.js'
import { useOnsiteMapView } from '../ros/useOnsiteMapView.js'
import { useOnsiteCostmap } from '../ros/useCostmap.js'
import { useMapColor } from '../ros/useMapColor.js'
import { usePlannedPath } from '../ros/usePlannedPath.js'
import { useRoutePose } from '../ros/useRoutePose.js'
import { useMappingActive } from '../ros/useMappingActive.js'
import { useMapSessionStatus } from '../ros/useMapSessionStatus.js'
import { useVenueMapRotationPublisher } from '../ros/useVenueMapRotationPublisher.js'
import { useStdTrigger } from '../ros/useStdTrigger.js'
import { useStdSetBool } from '../ros/useStdSetBool.js'
import { useSystemEffect } from '../ros/useSystemEffect.js'
import { useGuideBand } from '../shell/guideBand.js'
import { usePrepGuide } from './usePrepGuide.js'
import { useVenueSaveSeq } from './useVenueSaveSeq.js'
import { prepGuideView } from './prepGuideView.js'
import { RunLayout } from '../shell/Layouts.jsx'
import { useHeaderChip } from '../shell/headerChip.js'
import JogConsole from '../parts/JogConsole.jsx'
import PersonStepText from '../parts/PersonStepText.jsx'
import OnsiteMap from '../parts/OnsiteMap.jsx'
import { pinName, hasOwnName, autoPinName } from '../parts/pinName.js'
import LoadingNote from '../parts/LoadingNote.jsx'
import StopRunToggle from '../parts/StopRunToggle.jsx'
import ReasonButton from '../parts/ReasonButton.jsx'
import PersonDetectToggle from '../parts/PersonDetectToggle.jsx'
import AutoBrakeLockToggle from '../parts/AutoBrakeLockToggle.jsx'
import HelpTip from '../parts/HelpTip.jsx'
import ArmedButton from '../parts/ArmedButton.jsx'
import { IconPin } from '../parts/icons.jsx'
import { OP_LABELS } from '../i18n/states.js'
import { quatToYaw } from '../mapGeometry.js'
import { usePlacePin } from '../parts/usePlacePin.js'
import { clearanceState, nextPinNumber, pinTapPoints } from '../parts/placePin.js'
import PlaceNumbers from '../parts/PlaceNumbers.jsx'
import { usePinRegistrarParams } from '../ros/usePinRegistrarParams.js'
import { useDevMode } from '../ros/useDevMode.js'
import { readDevMode } from '../parts/devMode.js'
import { reasonLabel, UNKNOWN_REASON_LABEL } from '../i18n/reasons.js'
import {
  S20_MAP_ARIA, S20_MAP_NO_POSE, S20_MAP_ROBOT,
  S20_PLACE_CONFIRM, S20_PLACE_EMPTY, S20_PLACE_ADJUST, S20_PLACE_NEAR, S20_PLACE_WALL, S20_PLACE_WALL_MOVE,
  S20_PLACE_SENDING, S20_PLACE_NO_REPLY, S20_PLACE_OK,
  S20_PIN_CANCEL, S20_PIN_DELETE, S20_PIN_DELETE_ARMED, S20_PIN_RENAME,
  S20_PIN_REREGISTER_HERE, S20_PIN_REREGISTER_MAPTAP, S20_PIN_REREGISTER_NO_POSE,
  S20_PIN_REREGISTER_PERSON, S20_PIN_YAW,
  S20_PINWARN_CANCEL, S20_PINWARN_MSG, S20_PINWARN_NO_RETREAT, S20_PINWARN_PLACE, S20_PINWARN_RETREAT,
  S20_REG_HERE_OK, S20_REG_FAILED_DEFAULT, S20_REGISTER_TITLE,
  S20_RESET_ARMED, S20_RESET_FAIL, S20_RESET_IDLE,
  S20_RETRY,
  S20_WIZ_MSG_STEP1, PLACE_STEP2, PLACE_RECORD_1, PLACE_RECORD_2,
  S20_UNSAVED,
  S20_METHOD_PERSON, S20_METHOD_POSE, S20_METHOD_TAP,
  S20_REG_HOME_SHORT, S20_REG_PANEL_SHORT, S20_RESUME, S20_RESUME_HINT, S20_START_MAPPING,
  S20_ENTRY_REMAINING, S20_RETURN_HOME_SHORT, S20_MAP_GATE_MSG,
  S20_PIN_COUNT, S20_RESERVED_NOTE, S20_ORDER_FAILED, S20_ORDER_START, S20_ORDER_COUNT,
  S20_ORDER_NEXT, S20_ORDER_DONE, S20_ORDER_COMMIT, S20_ORDER_REDO,
  S20_PIN_CLOSE, S20_PIN_ORDER_POS, S20_PIN_PREV, S20_PIN_NEXT,
  S20_KIND_HOME, S20_KIND_PANEL, S20_WIZ_STEP_KIND, S20_PINWARN_TITLE, S20_REREG_TITLE,
  S20_WHERE_REG, S20_WHERE_REG_PANEL, S20_WHERE_RETURN, AB_CAP, JOG_HEADING, S20_REASON_RETURNING, S20_REASON_REG_RETURNING, S20_ENTRY_CHIP, S20_REASON_ENTRY,
  S20_REASON_NO_HOME, S20_REASON_STICK_SAVE, S20_REASON_SAVE_STOP,
  S20_REASON_REG_TRACKER, S20_REASON_REG_TARGET, S20_REASON_REG_BUSY,
  S20_REASON_ORDER_PANELS, S20_REASON_FIRST, S20_REASON_LAST,
  S20_REASON_REREG_PERSON,
  TRACKER_OFF,
} from '../i18n/screens.js'
import './S20Prep.css'
// 仮のピンの登録に、機体の返事がこの時間来なければ、押し直せるようにする（D152）。
const PLACE_REPLY_MS = 5000

// 登録成功の知らせを自動で消すまでの時間（Spec-webui §3.10）。
const REG_OK_AUTOCLOSE_MS = 3000

function yawDeg(pin) {
  if (!pin?.pose?.orientation) return 0
  const deg = (quatToYaw(pin.pose.orientation) * 180) / Math.PI
  return (deg % 360 + 360) % 360
}

const REG_FLASH_MS = 500
const METHODS = [
  { id: 'person', label: S20_METHOD_PERSON },
  { id: 'pose', label: S20_METHOD_POSE },
  { id: 'tap', label: S20_METHOD_TAP },
]

export default function S20Prep() {
  const { ros, state, stale } = useSystemState()
  const openStage = useSlamOpenStage(ros)
  const sendTrigger = useTrigger()
  // brief-tracker-default-off §3.4: 人検出の開始/停止（/system/set_flag
  // tracker_enabled）。状態の正本は server（state.tracker_enabled）。
  const setFlag = useSetFlag()
  // fix-setflag-requester: 拒否・通信失敗を押した人に見せる（S-11/S-13 と同じ
  // reasonLabel の流儀。受理されるまで表示は /system/state に従う）。
  const [trackerErr, setTrackerErr] = useState(null)
  async function requestTracker(next) {
    setTrackerErr(null)
    try {
      const res = await setFlag(TRACKER_FLAG, next, 's20-target')
      if (!res?.accepted) {
        setTrackerErr(reasonLabel(res?.reject_reason_key) ?? UNKNOWN_REASON_LABEL)
      }
    } catch {
      setTrackerErr(UNKNOWN_REASON_LABEL)
    }
  }
  const { pins, received: pinsReceived, mapId: pinsMapId } = useOnsitePinsState(ros)
  const venueMap = useVenueMapInfo(ros)
  const personTargets = usePersonTargets(ros)
  const personStatus = usePersonStatus(ros)
  const scan = useScan(ros)
  const routeMap = useOnsiteMapView(ros)
  const routePose = useRoutePose(ros)
  // brief-MAP-COSTMAP: 地図に Nav2 の costmap と直近の経路を重ねる。
  const costmapData = useOnsiteCostmap(ros)
  const camColor = useMapColor(ros)
  const plannedPath = usePlannedPath(ros, state)
  const { twoPoint, editPin, registerPinHere, registerPinMapTap, resolvePin,
    resumeVenueMap } = useOnsiteService()
  const pinWarn = usePinWarning(ros)
  // /slam_control/mapping_active: 地図作成中か（入口かどうかは機体の状態から導く。A-9）。
  // 押したときは set_mapping{data:true} で開始する（冪等。toggle は押下が重なると反転する）。
  const mappingActive = useMappingActive(ros)
  // D118: 機体に保存済みの会場地図の表示の向きを受けて同じ向きで出す。
  // ユーザーが回したらその向きを機体へ送る（publisher は初回 null の間送らない）。
  const mapSession = useMapSessionStatus(ros)
  // SM-3.1.2-167: 地図を作っている間に推定が落ちた（機体の値。帯は shell/stateBand.js）。
  const mapLost = mapSession?.venue_map_lost === true
  // 入った時点（最初の 1 通）で失っていたら、地図ではなく入口のカードから始める
  // （「終了」→ 入り直し・読み込み直し。地図作成は空の地図で動き続けている）。
  const [lostAtEntry, setLostAtEntry] = useState(null)
  useEffect(() => {
    if (lostAtEntry === null && mapSession) setLostAtEntry(mapSession.venue_map_lost === true)
  }, [mapSession, lostAtEntry])
  const [rotationSend, setRotationSend] = useState(null)
  useVenueMapRotationPublisher(ros, rotationSend)
  const setMapping = useStdSetBool('/slam_control/set_mapping')
  const startingRef = useRef(false)
  const [mapUnlocked, setMapUnlocked] = useState(false)
  // D121: 入口で押した直後、機体が地図を開き終わるまで「地図を読み込んでいます」
  // を出し、ボタンを押せない見た目にする（押しても反応が無いように見えた）。
  // 開いたかどうかの判定は機体の状態（mappingActive / showMap）から導く。
  const [entryBusy, setEntryBusy] = useState(false)
  const [entryErr, setEntryErr] = useState(null)
  // H1-2: 入口カードのラッチ。入口（地図作成が始まっていない）が出たあとは、
  // /slam_control/mapping_active の揺れ（再送・順番入れ替え・slam_control の
  // 起動直後の true 等）で勝手に消えないようにする。押すまで出し続け、
  // 押したあと（mapUnlocked）か、機体が本当に地図作成（PREP/MAPPING）へ
  // 入ったとき（別の状態から MAPPING への遷移）だけ消える。
  // 初期値は「入った時点で入口が出ていたか」= mappingActive が true でないこと。
  // fix-37 (#38): mode が ESTOP・CARRY の間の状態は「直前の状態」として
  // 覚えない。非常停止を挟んで PREP/MAPPING へ戻っても、入口は入口のまま
  // （開いていたら開いたまま）で、押していないのに地図が開かない。
  const [entryLatch, setEntryLatch] = useState(() => mappingActive !== true)
  // stateName は下で定義されるので、ここでは state から直接読む（TDZ 回避）。
  const latchStateName = state?.state ?? null
  const latchMode = state?.mode ?? null
  const prevStateNameRef = useRef(latchStateName)
  useEffect(() => {
    if (latchMode === 'ESTOP' || latchMode === 'CARRY') return
    const prev = prevStateNameRef.current
    prevStateNameRef.current = latchStateName
    if (prev !== 'MAPPING' && latchStateName === 'MAPPING') setEntryLatch(false)
  }, [latchStateName, latchMode])
  // WS-9Y: 前回セッションの地図・ピンをまとめて消す「新しい試験日として開始」。
  // discard_map（slam_toolbox 再起動）→ reset_pins（pins.yaml を空にする）の順。
  const discardMap = useStdTrigger('/slam_control/discard_map')
  const resetPins = useStdTrigger('/onsite/reset_pins')
  const [resetBusy, setResetBusy] = useState(false)
  const [resetErr, setResetErr] = useState(null)
  const [returnErr, setReturnErr] = useState(null)
  // スティックに触れている間（JogConsole / キーボード）。保存は押せない（A-9）。
  const [stickHeld, setStickHeld] = useState(false)

  const disabledAll = stale || state?.mode == null
  // 1b-5 (SG-A10): 地図の開始・破棄・保存は停止中だけ（Spec.md SD-9）。サーバ側が
  // 正で、画面は同じ条件で事前に押せなくする。
  const mapOpAllowed = mapOrParamOpAllowed(state, stale)

  // 登録の方式。試験準備に入ったときは「いまの姿勢で」を選んだ状態にする（D115）。
  // 入っている間は選び直した方式を保つ（この state がそのまま保つ）。
  const [method, setMethod] = useState('pose')
  // 「地図で指定」で、どちらを登録するか押さずに地図を押した（#93）: 2 つのボタンの枠を点滅させる
  const [regFlash, setRegFlash] = useState(false)
  const regFlashTimer = useRef(0)
  useEffect(() => () => clearTimeout(regFlashTimer.current), [])
  const flashReg = () => {
    clearTimeout(regFlashTimer.current)
    setRegFlash(true)
    regFlashTimer.current = setTimeout(() => setRegFlash(false), REG_FLASH_MS)
  }
  // ピン（地図で選択。吹き出しで編集する）。
  const [selectedPinId, setSelectedPinId] = useState(null)
  const [pinNameDraft, setPinNameDraft] = useState('')
  // 2 点指示の purpose は押した ui.register の kind（§2.3 の一致規則）。
  const [registerKind, setRegisterKind] = useState('HOME')
  // 機体姿勢での登録（REG-2）の結果メッセージ。
  // 成功の知らせだけ 3 秒で自動で消える（Spec-webui §3.10）。失敗・警告は自動で
  // 消さず、閉じるボタン・次の登録の開始・壁の 3 択の成功で消える。
  // 新しい知らせは別のオブジェクトなので、タイマーは知らせごとに 3 秒を測り直す。
  const [hereMsg, setHereMsg] = useState(null)
  useEffect(() => {
    if (!hereMsg?.ok) return undefined
    const t = setTimeout(() => setHereMsg(null), REG_OK_AUTOCLOSE_MS)
    return () => clearTimeout(t)
  }, [hereMsg])
  // 地図をタップして登録（方式 tap。D152）。{ kind, reregId, mapId }。null でない間、地図に仮のピンを置ける。
  // reregId は登録し直すピンの id（新しく登録するときは null）。
  const [placing, setPlacing] = useState(null)
  const [placeSending, setPlaceSending] = useState(false)
  const placeSeq = useRef(0) // やめた・押し直したあとに届いた、前の返事を見分ける
  // いまの姿勢での登録（方式「いまの姿勢」）の呼び出し中。その間も登録中として出す（#70）。
  const [poseRegistering, setPoseRegistering] = useState(false)
  // 順番を決める（押した順に番号 →「決める」。R-5 の order_ids で機体へ送る）。
  const [ordering, setOrdering] = useState(null)
  const [orderSeq, setOrderSeq] = useState(0) // 順番を機体が受け付けた回数
  const saveSeq = useVenueSaveSeq({ mapSession, effect: useSystemEffect(ros) })

  const stateName = state?.state ?? null
  const isRegister = stateName === 'REGISTER'
  const homePinExists = pins.some((p) => p.kind === 'HOME')
  const panelPins = pins.filter((p) => p.kind === 'PANEL')
  const unsaved = Array.isArray(state?.unsaved) && state.unsaved.length > 0
  // 入口かどうかは機体の状態（地図作成中か）から導く（A-9）。H1-2 のラッチ中は
  // mapping_active の後からの変化では消さない（押す／本当に MAPPING に入るまで）。
  const showMap = mapUnlocked || (!entryLatch && mappingActive === true && lostAtEntry !== true)
  // 入口（地図作成が止まっている間）は札「準備中」（モックアップの entry。機体の状態 MAPPING だけでは入口か分からない）
  useHeaderChip(showMap ? null : S20_ENTRY_CHIP)
  const returning = stateName === 'RETURN'
  // 手順の案内（D140）。登録・順番・保存が済んだかは、押したことではなく機体の応答で決める
  const prepGuide = usePrepGuide({
    showMap, pins, pinsReceived, unsaved, returning,
    saved: stateName === 'SAVED', saveSeq: saveSeq.seq, orderSeq,
  })
  const guide = prepGuideView(prepGuide.guide, { ordering, hasPins: pins.length > 0, returning })
  useGuideBand(guide, { onStep: prepGuide.goTo, onAct: prepGuide.advance })
  // #70: 登録中（3 方式とも）の出し分け。人の位置＝REGISTER、いまの姿勢＝呼び出し中、
  // 地図タップ＝タップ中。登録し直し（タップ）は対象ピンの種類で出す。
  const reregId = placing?.reregId ?? null
  const reregPin = reregId != null ? pins.find((p) => p.id === reregId) : null
  const regKindNow = reregPin ? reregPin.kind : registerKind
  const isRegistering = (isRegister && !mapLost) || placing != null || poseRegistering

  // 仮のピン（D152〜D154）。壁の判定のしきい値は機体から読む
  const pinParams = usePinRegistrarParams(ros, method !== 'pose' || placing != null || isRegister)
  const { pin: placePin, rejected: placeRejected, act: placeAct } = usePlacePin({ map: routeMap, params: pinParams })
  const { dev } = useDevMode(ros)
  const devMode = dev ? dev.dev_mode : readDevMode()
  const placeNear = useMemo(
    () => (placePin ? clearanceState(routeMap, placePin.x, placePin.y, placePin.kind, pinParams).near : false),
    [placePin, routeMap, pinParams])
  // 登録できない状態になったら（非常停止・モードの変化・待機場所へ戻る・別の登録・
  // 地図の開き直し・作っていた地図を失った・登録し直すピンの削除）、仮のピンを残さない
  const mapId = mapSession?.instance_id ?? ''
  const placeStale = placing != null && (
    (state?.mode != null && state.mode !== 'PREP') || returning || isRegister || !showMap
    || mapLost || (placing.mapId !== '' && placing.mapId !== mapId) || (reregId != null && !reregPin))
  useEffect(() => {
    if (placeStale) endPlace()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placeStale])

  // 人の位置で登録（D155・D156）。人を選べるのは、方式が「人の位置で」の間と登録の途中
  const trackerEnabled = state?.tracker_enabled === true
  // SM-3.1.2-167: 失ったら登録の途中も片付ける（機体はピンを立てずに MAPPING へ戻す）
  const registering = isRegister && !mapLost
  const picking = showMap && !(state?.mode != null && state.mode !== 'PREP') && !returning && ordering == null
    && !mapLost && (method === 'person' || isRegister)
  const placingPerson = usePersonPlacing({
    registering: isRegister, picking, keepTarget: true, purpose: registerKind,
    targets: personTargets, status: personStatus, pose: routePose, mapId, params: pinParams,
    trackerEnabled, warnActive: pinWarn.active, twoPoint, sendTrigger,
  })
  // 登録が 1 つ終わったら元の見え方に戻し、次の登録を始めるまで寄せない
  const [personDone, setPersonDone] = useState(false)
  useLayoutEffect(() => {
    if (isRegister) return () => setPersonDone(true)
    return undefined
  }, [isRegister])
  useEffect(() => setPersonDone(false), [method])
  // 壁から離してもまだ近いとき、機体は離した位置を基準に聞き直す
  const [aimMoved, setAimMoved] = useState(null)

  // 壁の警告（機体が出す・取り下げる）。警告と、それを伝える断りの返事は、どちらが先に届くか決まっていない。
  const warnActive = useRef(false)
  warnActive.current = pinWarn.active
  const warnPrev = useRef(pinWarn)
  const warnAnswered = useRef(false) // 3 択をこの画面で選んだ（機体の取り下げと見分ける）
  const placeAsked = useRef(false) // 仮のピンの登録を頼んだ（警告が仮のピンのものか）
  // 描画と同時に済ませる（直後に届いた返事の理由を、あとから消さない）
  useLayoutEffect(() => {
    const prev = warnPrev.current
    warnPrev.current = pinWarn
    if (pinWarn.active && !prev.active) {
      // 理由は帯に出る。吹き出しと断りの文は閉じて 3 択に任せる
      warnAnswered.current = false
      setSelectedPinId(null)
      setHereMsg(null)
    } else if (pinWarn.active && placeAsked.current && pinWarn.nearest_m !== prev.nearest_m) {
      // 離してもまだ近い: 機体は離した位置を基準に聞き直している。仮のピンもそこへ
      placeAct({ type: 'rotateTo', yaw: prev.retreat_yaw ?? placePin?.yaw ?? 0 })
      placeAct({ type: 'moveTo', x: prev.retreat_x, y: prev.retreat_y })
    } else if (pinWarn.active && isRegister && pinWarn.nearest_m !== prev.nearest_m) {
      setAimMoved({ x: prev.retreat_x, y: prev.retreat_y, yaw: prev.retreat_yaw })
    } else if (!pinWarn.active && prev.active) {
      setAimMoved(null)
      setHereMsg((m) => (m?.ok ? m : null))
      if (!warnAnswered.current && placeAsked.current) endPlace()
      warnAnswered.current = false
      placeAsked.current = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pinWarn])

  // brief-tracker-default-off §3.4: 人検出を切ってよいか。
  const trackerCanStop = trackerStopAllowed(state?.mode, stateName)

  // MAP-SCAN: LiDAR の生スキャン（/scan_filtered、base_link 相対）を map 座標へ。
  const scanPoints = useScanOnMap(scan, routePose)

  // 編集中のピンが消えたら（削除・再読込）吹き出しを閉じる。
  const selectedPin = pins.find((p) => p.id === selectedPinId) ?? null
  useEffect(() => {
    if (selectedPinId != null && !pins.some((p) => p.id === selectedPinId)) {
      setSelectedPinId(null)
    }
  }, [pins, selectedPinId])

  // 選択したピンが変わったら名前の入力をそのピンの名前にする。前のピンの断りの理由は持ち越さない。
  useEffect(() => {
    setReregMsg(null)
    if (selectedPin) setPinNameDraft(hasOwnName(selectedPin) ? selectedPin.name : '')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedPinId])

  const handleSelectPin = useCallback((id) => {
    if (ordering != null) {
      // 順番決め中は吹き出しを出さず、配電盤を押した順に番号を付ける。
      if (pins.some((p) => p.id === id && p.kind === 'PANEL')) {
        setOrdering((ord) => (ord && !ord.includes(id) ? [...ord, id] : ord))
      }
      return
    }
    setSelectedPinId(id)
  }, [ordering, pins])

  // ── 操作 ─────────────────────────────────────────────
  // 「続きから再開」（前回のピンがある）は /map_session/open の resume。機体が前回の
  // 会場地図を開いて（持っていればそのまま）地図作成を続ける。開けなければ始めない
  // （Spec-onsite §2）。「地図作成を開始」（前回が無い）は mappingActive が true でも
  // false でも set_mapping{data:true} を呼ぶ。機体側は受理で未保存（dirty）を立てるので、
  // 地図作成が起動時から動いていて入口がラッチで残っている場合（true）も呼ばないと、
  // 終了のときに保存の確認が出ないままになる（fix-37 #37）。true で呼んでも機体側は
  // 冪等で、地図作成は止まらない。null（未受信）のときは今までどおり送らない
  // （入口ボタンも非活性）。
  async function handleStartMapping() {
    if (!mapOpAllowed) return   // 停止中以外は送らない（サーバ側も拒否する）
    if (mappingActive == null) return   // 不明の間は送らない（ボタンも非活性）
    if (startingRef.current) return   // 応答待ちの間の重ねて押下は送らない
    setEntryBusy(true)
    setEntryErr(null)
    try {
      startingRef.current = true
      try {
        const res = pins.length > 0 ? await resumeVenueMap() : await setMapping(true)
        if (res?.success === false) {
          setEntryErr(res?.message || S20_RESET_FAIL)
          return
        }
      } catch {
        setEntryErr(S20_RESET_FAIL)
        return
      } finally {
        startingRef.current = false
      }
      setMapUnlocked(true)
    } finally {
      setEntryBusy(false)
    }
  }

  // WS-9Y: 「新しい試験日として開始」。discard_map → reset_pins の順に呼ぶ。
  // ArmedButton なのでここに来る時点で操作者の二段階確認は済んでいる。
  async function handleResetVenue() {
    if (!mapOpAllowed) return   // 停止中以外は送らない（サーバ側も拒否する）
    setResetErr(null)
    setEntryErr(null)
    setEntryBusy(true)
    setResetBusy(true)
    try {
      const d = await discardMap()
      if (d?.success === false) {
        setResetErr(d?.message || S20_RESET_FAIL)
        return
      }
      const r = await resetPins()
      if (r?.success === false) {
        setResetErr(r?.message || S20_RESET_FAIL)
      } else {
        // D118: 新しい試験日は新しい会場地図を作り始めるので、回した向きは
        // 前の会場のものとして引き継がず 0° に戻す（機体側の付帯ファイルも
        // 0 になるので別の PC から開いても 0°）。「続きから再開」は送らない。
        setRotationSend(0)
      }
    } finally {
      setEntryBusy(false)
      setResetBusy(false)
    }
  }

  // 登録（MAPPING で受理されると FSM が REGISTER にする）。方式で送り方が変わる。
  async function handleRegister(kind) {
    setHereMsg(null)
    setRegisterKind(kind)
    if (method === 'person') {
      await sendTrigger('ui.register', { kind })
    } else if (method === 'pose') {
      await handleRegisterHere(kind)
    } else {
      startPlace(kind)
    }
  }

  // REG-2: 機体姿勢での直接登録（/onsite/register_pin, method=ROBOT_POSE）。
  async function handleRegisterHere(kind) {
    setHereMsg(null)
    setPoseRegistering(true)
    try {
      const res = await registerPinHere(kind)
      if (!res?.success && warnActive.current) return // 理由は壁の警告の帯に出ている
      setHereMsg({ ok: !!res?.success, text: res?.message || (res?.success ? S20_REG_HERE_OK(kind) : S20_REG_FAILED_DEFAULT) })
    } finally {
      setPoseRegistering(false)
    }
  }

  // ── 地図をタップして登録（D152）──
  function startPlace(kind, saved = null) {
    placeSeq.current += 1
    placeAsked.current = false
    setPlaceSending(false)
    placeAct({ type: 'cancel' })
    if (saved) placeAct({ type: 'rereg', saved })
    setPlacing({ kind, reregId: saved?.id ?? null, mapId })
  }

  function endPlace() {
    placeSeq.current += 1
    setPlaceSending(false)
    placeAct({ type: 'cancel' })
    setPlacing(null)
  }

  function cancelPlace() {
    setHereMsg(null)
    endPlace()
  }

  // 「この位置で登録」。断られた・壁に近い（下の 3 択）・返事が無いときは仮のピンを残し、直して押し直せる。
  async function commitPlace() {
    if (!placePin || placeSending) return
    placeSeq.current += 1
    const seq = placeSeq.current
    setHereMsg(null)
    placeAsked.current = true
    setPlaceSending(true)
    const timer = setTimeout(() => {
      if (placeSeq.current !== seq) return
      setPlaceSending(false)
      setHereMsg({ ok: false, text: S20_PLACE_NO_REPLY })
    }, PLACE_REPLY_MS)
    let res = null
    try {
      res = reregId != null
        // SG-B16: 同じ id・同じ名前のまま位置と向きだけ上書き（新しい id を振らない）。
        ? await editPin({
          id: reregId, new_name: '', is_delete: false, update_pose: true,
          x: placePin.x, y: placePin.y, yaw: placePin.yaw,
        })
        : await registerPinMapTap({ kind: placePin.kind, ...pinTapPoints(placePin, pinParams) })
    } catch { /* 送れなかった。下で断られたときと同じに扱う */ }
    clearTimeout(timer)
    if (placeSeq.current !== seq) return
    setPlaceSending(false)
    if (!res?.success && warnActive.current) return // 理由は壁の警告の帯に出ている
    setHereMsg({ ok: !!res?.success, text: res?.message || (res?.success ? S20_PLACE_OK : S20_REG_FAILED_DEFAULT) })
    if (res?.success) endPlace()
  }

  // SM-3.1.2-147（D110）: 登録の途中の「やめる」。機体が REGISTER → MAPPING にし、
  // 途中の 1 点目を捨てる（REGISTER を離れるとウィザードは上の effect で初期化される）。
  function handleWizCancel() {
    sendTrigger('ui.cancel')
  }

  // WS-9AB: 壁近接警告の 3 択。two_point 経由なら resolve で pin_registrar が
  // evt.register_ok / evt.register_rejected を出して FSM が REGISTER を抜け、
  // ウィザードが閉じる。robot_pose 経由は FSM を経由しないのでここで出すだけ。
  async function handlePinWarnResolve(action) {
    let res = null
    const forPlace = placeAsked.current
    warnAnswered.current = true
    try {
      res = await resolvePin(action)
    } catch {
      res = { success: false }
    }
    if (res?.success === false) {
      // 取り下げとほぼ同時に届いた断りは、取り下げを描き終えてから出す（先に出すと一緒に消える）
      await new Promise((done) => { setTimeout(done, 50) })
      warnAnswered.current = false
      setHereMsg({ ok: false, text: res?.message || S20_REG_FAILED_DEFAULT })
      // 押すのと入れ違いに、機体が警告を取り下げていた
      if (forPlace && !warnActive.current) endPlace()
    } else {
      setHereMsg(null)
      // 「やめる」では仮のピンに戻り、位置や向きを直して押し直せる（D152）
      if (action !== 'cancel' && placing) endPlace()
    }
  }

  // 1 ボタンで待機場所に戻す（guard: home_pin_exists。無いときは押せない）。
  async function handleReturnHome() {
    setReturnErr(null)
    const res = await sendTrigger('ui.return_home')
    // SM-3.1.2-144: 戻る先の地図が無いと機体が拒否する。理由を出す。
    if (res && res.accepted === false) {
      setReturnErr(reasonLabel(res.reject_reason_key) ?? UNKNOWN_REASON_LABEL)
    }
  }

  function handleFinish() {
    sendTrigger('ui.finish')
  }

  async function handleSave() {
    saveSeq.pressed()
    try {
      const res = await sendTrigger('ui.save')
      if (!res?.accepted) saveSeq.rejected()
    } catch {
      saveSeq.rejected()
    }
  }

  // ── ピン編集（吹き出し） ───────────────────────────────
  async function doPinRename() {
    if (selectedPinId == null) return
    await editPin({ id: selectedPinId, // D150: 空（空白だけも）で確定すると自動の名前に戻る
      new_name: pinNameDraft.trim() ? pinNameDraft : '', is_delete: false })
    setSelectedPinId(null)
  }

  async function doPinDelete() {
    if (selectedPinId == null) return
    await editPin({ id: selectedPinId, new_name: '', is_delete: true })
    setSelectedPinId(null)
  }

  // R-5（D60）: 配電盤を 1 つ前（move=-1）／後ろ（move=+1）へ動かす。
  async function doPinMove(move) {
    if (selectedPinId == null) return
    await editPin({
      id: selectedPinId, new_name: '', is_delete: false, update_pose: false, move,
    })
  }

  // SG-B16: 同じ id・同じ名前のまま位置と向きを登録し直す。機体の現在姿勢
  // （map 座標の routePose）をそのまま送る。frame が odom のとき・未取得の
  // ときは押せない（map が無いとピンの座標系と合わない）。
  const reregPose = routePose && routePose.frame !== 'odom' ? routePose : null
  const [reregMsg, setReregMsg] = useState(null)

  async function doPinReregister() {
    if (selectedPinId == null || !reregPose) return
    setReregMsg(null)
    setHereMsg(null)
    const res = await editPin({
      id: selectedPinId, new_name: '', is_delete: false, update_pose: true,
      x: reregPose.x, y: reregPose.y, yaw: reregPose.yaw,
    })
    if (res?.success) {
      setSelectedPinId(null)
    } else if (!warnActive.current) { // 警告のときは帯の 3 択に任せる
      setReregMsg(res?.message || null)
    }
  }

  // 順番を決める: 押した順に番号 →「決める」（押さなかった盤は現在の順のまま後ろへ。D64）。
  function startOrdering() {
    setSelectedPinId(null)
    setHereMsg(null)
    if (placing) endPlace()
    setOrdering([])
  }

  async function commitOrdering() {
    if (!ordering || ordering.length === 0) return
    setHereMsg(null)
    let res = null
    try {
      res = await editPin({
        id: ordering[0], new_name: '', is_delete: false, update_pose: false,
        order_ids: ordering,
      })
    } catch { /* 送れなかった。下で断られたときと同じに扱う */ }
    if (!res?.success) {
      // 押した順は残し、理由を見て押し直せるようにする
      setHereMsg({ ok: false, text: res?.message || S20_ORDER_FAILED })
      return
    }
    setOrderSeq((n) => n + 1)
    setOrdering(null)
  }

  // 登録ボタンの押せなさと理由。地図の入口カードが出ている間でも、
  // 機体が MAPPING なら登録は受け付ける（入口カードは表示の段差で、受付の条件ではない）。
  // 候補が 2 人以上なら、選ぶまで登録を始めない（Spec-onsite §3.6）
  const needsPick = placingPerson.people.length > 1 && !placingPerson.selected
  const regBusy = isRegister || pinWarn.active || placing != null
  // 待機場所へ戻る途中（RETURN）は登録を受けない（T-PREP-01 は MAPPING から。モックアップも押せない）
  const regDisabled = disabledAll || mapLost || regBusy || returning
    || (method === 'person' && (!trackerEnabled || needsPick))
  const regReason = mapLost ? reasonLabel('venue_mapping_lost') : returning ? S20_REASON_REG_RETURNING : regBusy ? S20_REASON_REG_BUSY
    : (method === 'person' && !trackerEnabled) ? S20_REASON_REG_TRACKER
      : (method === 'person' && needsPick) ? S20_REASON_REG_TARGET
        : null
  // 保存の押せなさと理由（スティックに触れている間は押せない。A-9）。
  const saveDisabled = disabledAll || stickHeld || !mapOpAllowed || !showMap || mapLost
  const saveReason = mapLost ? reasonLabel('venue_mapping_lost') : !showMap ? S20_REASON_ENTRY : stickHeld ? S20_REASON_STICK_SAVE
    : !mapOpAllowed ? S20_REASON_SAVE_STOP
      : null
  // 順番の前後（配電盤の並びの中での移動）。
  const panelIndex = selectedPin ? panelPins.findIndex((p) => p.id === selectedPin.id) : -1

  const toolbar = (
    <>
      <HelpTip helpKey="finish">
        <button
          type="button"
          className="btn exit"
          data-testid="s20-finish"
          disabled={disabledAll}
          onClick={handleFinish}
        >
          {/* D28: 印はメインメニューの区分だけ。終了は語だけ（モックアップ .b.exit） */}
          <span>{OP_LABELS.finish}</span>
        </button>
      </HelpTip>
      <HelpTip helpKey="save">
        <ReasonButton
          className="save"
          data-testid="s20-save"
          reason={saveReason}
          reasonTestId="s20-save-reason"
          disabled={saveDisabled}
          onClick={handleSave}
        >
          <span>{OP_LABELS.save}</span>
        </ReasonButton>
      </HelpTip>
      {/* 「未保存」の印は保存に添える。無い間も場所を空けておき、右の切り替えを動かさない */}
      {unsaved
        ? <span className="pill ng" data-testid="s20-unsaved">{S20_UNSAVED}</span>
        : <span className="pill ng gap" aria-hidden="true">{S20_UNSAVED}</span>}
      <PersonDetectToggle
        enabled={trackerEnabled}
        canToggle={!disabledAll && (!trackerEnabled || trackerCanStop)}
        onToggle={(next) => requestTracker(next)}
        testId="s20-person-detect"
      />
      <span className="cap">{AB_CAP}</span>
      <HelpTip helpKey="brake">
        <AutoBrakeLockToggle
          brake={state?.auto_brake ?? null}
          canToggle={!disabledAll}
          prefix="s20"
          mode={state?.mode}
          stateName={stateName}
        />
      </HelpTip>
    </>
  )

  const entry = !showMap ? (
    <div className="card s20-entry">
      {pins.length > 0 ? (
        <VenueMapCard info={venueMap} pins={pins} pinsMapId={pinsMapId}>
          {!venueMap?.exists && (
            <div className="note" data-testid="s20-map-gate-msg">{S20_ENTRY_REMAINING(pins.length)}</div>
          )}
          <div className="note" data-testid="s20-map-gate-hint">{S20_RESUME_HINT}</div>
          {entryBusy ? (
            <LoadingNote active stage={openStage} stale={stale} testId="s20-map-gate-busy" />
          ) : (
            <>
          <HelpTip helpKey="s20-resume">
            <button
              type="button"
              className="btn wide mt fwd"
              data-testid="s20-map-gate-start"
              disabled={disabledAll || mappingActive == null || resetBusy || !mapOpAllowed || entryBusy}
              onClick={handleStartMapping}
            >
              <span>{S20_RESUME}</span>
            </button>
          </HelpTip>
            </>
          )}
          {entryErr && <div className="note err mt" data-testid="s20-map-gate-err">{entryErr}</div>}
          {entryErr && !entryBusy && <button type="button" className="btn mt" data-testid="s20-map-gate-retry" onClick={handleStartMapping}><span>{S20_RETRY}</span></button>}
          {resetBusy ? (
            entryBusy ? null : <LoadingNote active stage={openStage} stale={stale} testId="s20-reset-busy" />
          ) : (
            <div className="well mt" data-testid="s20-reset-venue">
              <HelpTip helpKey="s20-reset">
                <ArmedButton
                  className="wide caution"
                  idleLabel={S20_RESET_IDLE}
                  armedLabel={S20_RESET_ARMED}
                  disabled={disabledAll || !mapOpAllowed}
                  onConfirm={handleResetVenue}
                />
              </HelpTip>
              {resetErr && <div className="note err mt" data-testid="s20-reset-err">{resetErr}</div>}
            </div>
          )}
        </VenueMapCard>
      ) : (
        <>
          <div className="note" data-testid="s20-map-gate-msg">{S20_MAP_GATE_MSG}</div>
          {entryBusy ? (
            <LoadingNote active stage={openStage} stale={stale} testId="s20-map-gate-busy" />
          ) : (
            <HelpTip helpKey="s20-start-map">
              <button
                type="button"
                className="btn wide mt"
                data-testid="s20-map-gate-start"
                disabled={disabledAll || mappingActive == null || !mapOpAllowed || entryBusy}
                onClick={handleStartMapping}
              >
                <span>{S20_START_MAPPING}</span>
              </button>
            </HelpTip>
          )}
          {entryErr && !entryBusy && <button type="button" className="btn mt" data-testid="s20-map-gate-retry" onClick={handleStartMapping}><span>{S20_RETRY}</span></button>}
          {entryErr && <div className="note err mt" data-testid="s20-map-gate-err">{entryErr}</div>}
        </>
      )}
    </div>
  ) : null

  const balloon = selectedPin && showMap ? (
    <div className="well s20-balloon" data-testid="s20-pin-balloon">
      <div className="row mb">
        <span className="b sm grow" data-testid={`s20-pin-name-${selectedPin.id}`}>
          {pinName(selectedPin, pins)}
        </span>
        <span className="sm mut">{S20_PIN_YAW(Math.round(yawDeg(selectedPin)))}</span>
        {selectedPin.kind === 'PANEL' && panelIndex >= 0 && (
          <span className="sm mut" data-testid="s20-pin-order-pos">
            {S20_PIN_ORDER_POS(panelIndex + 1, panelPins.length)}
          </span>
        )}
      </div>
      {selectedPin.kind === 'PANEL' && (
        <div className="btnrow n2 mb">
          <HelpTip helpKey="s20-pin-prev">
            <ReasonButton
              className="sm"
              data-testid="s20-pin-move-prev"
              reason={panelIndex === 0 ? S20_REASON_FIRST : null}
              reasonTestId="s20-pin-move-prev-reason"
              disabled={disabledAll || panelIndex === 0}
              onClick={() => doPinMove(-1)}
            >
              <span>{S20_PIN_PREV}</span>
            </ReasonButton>
          </HelpTip>
          <HelpTip helpKey="s20-pin-next">
            <ReasonButton
              className="sm"
              data-testid="s20-pin-move-next"
              reason={panelIndex === panelPins.length - 1 ? S20_REASON_LAST : null}
              reasonTestId="s20-pin-move-next-reason"
              disabled={disabledAll || panelIndex === panelPins.length - 1}
              onClick={() => doPinMove(1)}
            >
              <span>{S20_PIN_NEXT}</span>
            </ReasonButton>
          </HelpTip>
        </div>
      )}
      <div className="row mb">
        <input
          type="text"
          data-testid="s20-pin-edit-name"
          value={pinNameDraft}
          onChange={(e) => setPinNameDraft(e.target.value)}
          placeholder={autoPinName(selectedPin, pins)}
          aria-label="ピンの名前"
        />
      </div>
      {reregMsg && <div className="note err mb" data-testid="s20-pin-rereg-msg">{reregMsg}</div>}
      <div className="btnrow n3">
        <HelpTip helpKey="s20-pin-rename">
          <button
            type="button"
            className="btn sm"
            data-testid="s20-pin-rename"
            onClick={doPinRename}
          >
            {S20_PIN_RENAME}
          </button>
        </HelpTip>
        <span data-testid="s20-pin-delete">
          <HelpTip helpKey="s20-pin-delete">
            <ArmedButton
              className="sm"
              idleLabel={S20_PIN_DELETE}
              armedLabel={S20_PIN_DELETE_ARMED}
              onConfirm={doPinDelete}
            />
          </HelpTip>
        </span>
        <HelpTip helpKey="s20-pin-close" flat>
        <button
          type="button"
          className="btn sm"
          data-testid="s20-pin-close"
          onClick={() => setSelectedPinId(null)}
        >
          {S20_PIN_CLOSE}
        </button>
        </HelpTip>
      </div>
      <div className="mt">
        {method === 'person' ? (
          <HelpTip helpKey="s20-pin-reregister">
            <ReasonButton
              className="sm btn-register wide"
              data-testid="s20-pin-reregister"
              reason={mapLost ? reasonLabel('venue_mapping_lost') : S20_REASON_REREG_PERSON}
              reasonTestId="s20-pin-reregister-reason"
              disabled
            >
              <IconPin />
              <span>{S20_PIN_REREGISTER_PERSON}</span>
            </ReasonButton>
          </HelpTip>
        ) : method === 'tap' ? (
          <HelpTip helpKey="s20-pin-reregister">
            <ReasonButton
              className="sm btn-register wide"
              data-testid="s20-pin-reregister-maptap"
              reason={mapLost ? reasonLabel('venue_mapping_lost') : null}
              reasonTestId="s20-pin-reregister-reason"
              disabled={disabledAll || mapLost || isRegister || pinWarn.active}
              onClick={() => {
                setHereMsg(null)
                startPlace(selectedPin.kind, selectedPin)
                setSelectedPinId(null)
              }}
            >
              <IconPin />
              <span>{S20_PIN_REREGISTER_MAPTAP}</span>
            </ReasonButton>
          </HelpTip>
        ) : (
          <HelpTip helpKey="s20-pin-reregister">
            <ReasonButton
              className="sm btn-register wide"
              data-testid="s20-pin-reregister"
              reason={mapLost ? reasonLabel('venue_mapping_lost') : null}
              reasonTestId="s20-pin-reregister-reason"
              disabled={disabledAll || mapLost || !reregPose}
              title={!reregPose ? S20_PIN_REREGISTER_NO_POSE : undefined}
              onClick={doPinReregister}
            >
              <IconPin />
              <span>{S20_PIN_REREGISTER_HERE}</span>
            </ReasonButton>
          </HelpTip>
        )}
        {!reregPose && method === 'pose' && (
          <div className="sm mut mt" data-testid="s20-pin-rereg-nopose">
            {S20_PIN_REREGISTER_NO_POSE}
          </div>
        )}
      </div>
    </div>
  ) : null

  // 地図の下の帯（Spec-webui §3.10・D62・D66。モックアップの .flow.reg）。ふだんは登録（方式 → 登録先）、
  // 登録中・地図タップ・壁に近い・順番決めの手順と警告は同じ帯に置き換えて出す（高さは同じ。地図の大きさを変えない）。
  const kindLabel = registerKind === 'PANEL' ? S20_KIND_PANEL : S20_KIND_HOME
  let band
  let bandCls = ''
  if (pinWarn.active) {
    bandCls = ' ab'
    band = (
      <div className="s20-bandrow" data-testid="s20-pinwarn">
        <span className="stp">{S20_PINWARN_TITLE}</span>
        {/* #74: retreat_ok===false（古い機体の undefined は従来どおり）では
            「離して登録」と点線ピンを出さず、向き・位置の変え方を案内する。 */}
        <span className="msg note s20-pinwarn-msg">{pinWarn.retreat_ok === false
          ? S20_PINWARN_NO_RETREAT
          : S20_PINWARN_MSG(pinWarn.nearest_m?.toFixed(2), pinWarn.min_m?.toFixed(2))}</span>
        {pinWarn.retreat_ok !== false && (
          <HelpTip helpKey="s20-pinwarn-retreat" flat>
          <button type="button" className="btn fwd" data-testid="s20-pinwarn-retreat" onClick={() => handlePinWarnResolve('retreat')}>
            {S20_PINWARN_RETREAT}
          </button>
          </HelpTip>
        )}
        <HelpTip helpKey="s20-pinwarn-place" flat>
        <button type="button" className="btn" data-testid="s20-pinwarn-place" onClick={() => handlePinWarnResolve('place')}>
          {S20_PINWARN_PLACE}
        </button>
        </HelpTip>
        <HelpTip helpKey="s20-reg-cancel" flat>
        <button type="button" className="btn" data-testid="s20-pinwarn-cancel" onClick={() => handlePinWarnResolve('cancel')}>
          {S20_PINWARN_CANCEL}
        </button>
        </HelpTip>
      </div>
    )
  } else if (ordering != null) {
    band = (
      <div className="s20-bandrow" data-testid="s20-order-band">
        <span className="stp" data-testid="s20-order-count">{S20_ORDER_COUNT(ordering.length, panelPins.length)}</span>
        <span className="msg">{ordering.length < panelPins.length ? S20_ORDER_NEXT(ordering.length + 1) : S20_ORDER_DONE}</span>
        <HelpTip helpKey="s20-order-commit">
          <ReasonButton
            className="fwd"
            data-testid="s20-order-commit"
            reason={ordering.length === 0 ? S20_REASON_ORDER_PANELS : null}
            reasonTestId="s20-order-commit-reason"
            disabled={ordering.length === 0}
            onClick={commitOrdering}
          >
            <span>{S20_ORDER_COMMIT}</span>
          </ReasonButton>
        </HelpTip>
        <HelpTip helpKey="s20-order-redo" flat>
        <button type="button" className="btn" data-testid="s20-order-redo" disabled={ordering.length === 0} onClick={startOrdering}>
          {S20_ORDER_REDO}
        </button>
        </HelpTip>
        <HelpTip helpKey="s20-order-cancel" flat>
        <button type="button" className="btn" data-testid="s20-order-cancel" onClick={() => { setOrdering(null); setHereMsg(null) }}>
          {S20_PIN_CANCEL}
        </button>
        </HelpTip>
      </div>
    )
  } else if (registering) {
    band = (
      <div className="s20-bandrow" data-testid="s20-wizard">
        <span className="stp">{S20_WIZ_STEP_KIND(kindLabel, placingPerson.step)}</span>
        <PersonStepText placing={placingPerson} guide={placingPerson.step === 1 ? S20_WIZ_MSG_STEP1 : PLACE_STEP2} testId="s20" />
        {placingPerson.done ? (
          <span className="note" data-testid="s20-wiz-done">{S20_PIN_YAW(placingPerson.done.deg)}</span>
        ) : (
          <HelpTip helpKey="record" flat>
          <ReasonButton
            className="fwd" data-testid="s20-wiz-press"
            disabled={disabledAll || !!placingPerson.blocked} reason={placingPerson.blocked} reasonTestId="s20-wiz-reason"
            onClick={placingPerson.press}
          >
            <span>{placingPerson.step === 1 ? PLACE_RECORD_1 : PLACE_RECORD_2}</span>
          </ReasonButton>
          </HelpTip>
        )}
        {/* SM-3.1.2-147（D110）: 登録の途中の「やめる」。ピンを立てずに地図作成へ戻る（途中の 1 点目は機体が捨てる）。 */}
        <HelpTip helpKey="s20-reg-cancel" flat>
        <button type="button" className="btn" data-testid="s20-wiz-cancel" disabled={disabledAll} onClick={handleWizCancel}>
          {S20_PIN_CANCEL}
        </button>
        </HelpTip>
      </div>
    )
  } else if (placing) {
    const alert = placeRejected === 'wall' ? (placePin ? S20_PLACE_WALL_MOVE : S20_PLACE_WALL)
      : placeNear ? S20_PLACE_NEAR : null
    const guideText = !placePin ? S20_PLACE_EMPTY : placeSending ? S20_PLACE_SENDING : S20_PLACE_ADJUST
    band = (
      <div className="s20-bandrow" data-testid="s20-place">
        <span className="stp">{reregId != null ? S20_REREG_TITLE : placing.kind === 'PANEL' ? S20_WHERE_REG_PANEL : S20_WHERE_REG}</span>
        <span className="msg s20-place-msg">
          <span className={alert ? 'alert' : undefined} data-testid="s20-place-msg">{alert ?? guideText}</span>
          {devMode && placePin && <PlaceNumbers pin={placePin} disabled={placeSending} act={placeAct} />}
        </span>
        {placePin && (
          <HelpTip helpKey="s20-maptap-confirm" flat>
          <button type="button" className="btn fwd" data-testid="s20-maptap-confirm" disabled={disabledAll || placeSending} onClick={commitPlace}>
            {S20_PLACE_CONFIRM}
          </button>
          </HelpTip>
        )}
        <HelpTip helpKey="s20-reg-cancel" flat>
        <button type="button" className="btn" data-testid="s20-maptap-cancel" onClick={cancelPlace}>{S20_PIN_CANCEL}</button>
        </HelpTip>
      </div>
    )
  } else {
    bandCls = regFlash ? ' reg flash' : ' reg'
    band = (
      <>
        {method === 'person' && (
          <span className={`person-line${placingPerson.alert ? ' alert' : ''}`} data-testid="s20-person-line">
            {placingPerson.alert ?? placingPerson.problem ?? placingPerson.targetText}
          </span>
        )}
        <HelpTip helpKey="s20-method" flat>
        <div className="mseg" role="group" aria-label="登録の方式">
          {METHODS.map((m) => (
            <button
              key={m.id}
              type="button"
              className={`seg${method === m.id ? ' on' : ''}`}
              data-testid={`s20-method-${m.id}`}
              aria-pressed={method === m.id}
              disabled={regBusy}
              onClick={() => setMethod(m.id)}
            >
              <span>{m.label}</span>
            </button>
          ))}
        </div>
        </HelpTip>
        {/* 人検出が止まっている間の「人の位置で」: 登録ボタンは押せない見た目で、押すと理由（§3.10）。読み上げ用の文も残す */}
        {method === 'person' && !trackerEnabled && (
          <span className="sr" data-testid="s20-reg-tracker-off">{TRACKER_OFF}</span>
        )}
        <HelpTip helpKey="s20-reg-home">
          <ReasonButton
            data-testid="s20-reg-home"
            reason={regReason}
            reasonTestId="s20-reg-home-reason"
            disabled={regDisabled}
            onClick={() => handleRegister('HOME')}
          >
            <span>{S20_REG_HOME_SHORT}</span>
          </ReasonButton>
        </HelpTip>
        <HelpTip helpKey="s20-reg-panel">
          <ReasonButton
            data-testid="s20-reg-panel"
            reason={regReason}
            reasonTestId="s20-reg-panel-reason"
            disabled={regDisabled}
            onClick={() => handleRegister('PANEL')}
          >
            <span>{S20_REG_PANEL_SHORT}</span>
          </ReasonButton>
        </HelpTip>
      </>
    )
  }

  const main = (
    <>
      <div className="mapWrap s20-mapwrap" onClick={(e) => {
        // 吹き出しの外を押すと閉じる（§2.3）。ピン・吹き出し自身のクリックは除く。
        if (!selectedPinId || placing) return
        if (e.target.closest('[data-testid="s20-pin-balloon"]')) return
        if (e.target.closest('[data-testid^="s20-map-pin-"]')) return
        setSelectedPinId(null)
      }}>
        {showMap ? (
          <>
            <OnsiteMap
              mapData={routeMap}
              pins={pins}
              robotPose={routePose}
              people={picking ? {
                list: placingPerson.people, ghost: placingPerson.ghost, onSelect: placingPerson.select,
                approach: isRegister || !personDone,
              } : !mapLost && placingPerson.target ? { list: [placingPerson.target] } : null}
              aimPin={!mapLost && placingPerson.aim ? {
                ...placingPerson.aim, ...aimMoved, dist: aimMoved ? 0 : placingPerson.aim.dist, kind: registerKind,
                number: nextPinNumber(pins, registerKind, null),
              } : null}
              costmapData={costmapData}
              camColor={camColor}
              plannedPath={plannedPath}
              scanPoints={scanPoints}
              selectedPinId={selectedPinId}
              onSelectPin={handleSelectPin}
              ariaLabel={S20_MAP_ARIA}
              noPoseLabel={S20_MAP_NO_POSE}
              robotLabel={S20_MAP_ROBOT}
              testId="s20"
              mapKey={mapSession?.instance_id ?? ''}
              trailId={mapSession?.slot === 'VENUE' ? mapSession.instance_id : ''}
              clearButtons
              onShortTap={method === 'tap' && bandCls.startsWith(' reg') && !regDisabled && !selectedPinId ? flashReg : null}
              place={placing ? {
                kind: placing.kind, pin: placePin, near: placeNear, params: pinParams, act: placeAct,
                number: placePin ? nextPinNumber(pins, placePin.kind, placePin.reregId) : null,
                locked: placeSending || pinWarn.active,
              } : null}
              dimPinId={reregId}
              rotationDeg={mapSession && mapSession.slot === 'VENUE' ? mapSession.view_rotation_deg : null}
              onRotationChange={setRotationSend}
              rotateEnabled
              rotateTopLeft
              pointing={regBusy || ordering != null}
              topLeft={(
                <HelpTip helpKey="s20-order-start">
                  <ReasonButton
                    data-testid="s20-order-start"
                    reason={panelPins.length < 2 ? S20_REASON_ORDER_PANELS : null}
                    reasonTestId="s20-order-start-reason"
                    disabled={disabledAll || ordering != null || panelPins.length < 2}
                    onClick={startOrdering}
                  >
                    <span>{S20_ORDER_START}</span>
                  </ReasonButton>
                </HelpTip>
              )}
              previewPose={pinWarn.active && pinWarn.retreat_ok !== false
                && pinWarn.retreat_x != null && pinWarn.retreat_y != null ? {
                // #74 / D62: 退避後のピンを点線で重ねる（効かない向きでは出さない）
                  x: pinWarn.retreat_x, y: pinWarn.retreat_y, yaw: pinWarn.retreat_yaw ?? 0,
                } : null}
            />
            {balloon}
          </>
        ) : entry}
      </div>
      {/* 登録の結果・拒否の理由: #75 S-20 だけ別の置き場（.s20-notes）。地図の道具・
          人検出の窓・吹き出し・帯と重ならない位置で、折り返して全部見せる */}
      {(hereMsg || returnErr || trackerErr) && (
        <div className="drv-notes s20-notes">
          {hereMsg && (
            <>
              <div className={`note${hereMsg.ok ? '' : ' err'}`} data-testid="s20-reg-here-msg">{hereMsg.text}</div>
              <button type="button" className="btn sm" data-testid="s20-reg-here-msg-close" onClick={() => setHereMsg(null)}>{S20_PIN_CLOSE}</button>
            </>
          )}
          {returnErr && <div className="note err" role="alert" data-testid="s20-return-home-err">{returnErr}</div>}
          {trackerErr && <div className="note err" role="alert" data-testid="s20-tracker-error">{trackerErr}</div>}
        </div>
      )}
      {showMap && (
        <section className={`s20-band${bandCls}`} aria-label={S20_REGISTER_TITLE} data-testid="s20-register-band" data-pos="band">
          {band}
        </section>
      )}
    </>
  )

  return (
    <div id="s20" className="screen">
      <RunLayout
        opbar={toolbar}
        onHelp={guide ? prepGuide.stop : prepGuide.start}
        helpActive={!!guide}
        main={main}
        where={(
          <>
            <span data-testid="s20-where-doing">{isRegistering ? (regKindNow === 'PANEL' ? S20_WHERE_REG_PANEL : S20_WHERE_REG) : returning ? S20_WHERE_RETURN : ' '}</span>
            <b data-testid="s20-pin-count">{S20_PIN_COUNT(pins.length)}</b>
          </>
        )}
        toggle={(
          // 予約（§3.3.2）の説明は押したときだけ理由として出す（下に文を出すと ③④ が上下した。layout-stability）
          <StopRunToggle
            testId="s20-stop-run"
            reserved={!returning}
            stopEnabled={returning}
            runEnabled={false}
            runDenyReason={!returning ? S20_RESERVED_NOTE : null}
            onStop={() => sendTrigger('ui.stop')}
            onRun={() => sendTrigger('ui.run')}
          />
        )}
        ops={(
          <HelpTip helpKey="s20-return-home">
            <ReasonButton
              className="go"
              data-testid="s20-return-home"
              reason={mapLost ? reasonLabel('venue_mapping_lost') : !showMap ? S20_REASON_ENTRY : !homePinExists ? S20_REASON_NO_HOME
                : returning ? S20_REASON_RETURNING : isRegister ? S20_REASON_REG_BUSY : null}
              reasonTestId="s20-return-home-reason"
              disabled={disabledAll || mapLost || !showMap || !homePinExists || returning || isRegister}
              onClick={handleReturnHome}
            >
              <span>{S20_RETURN_HOME_SHORT}</span>
            </ReasonButton>
          </HelpTip>
        )}
        jog={(
          <>
          <h3>{JOG_HEADING}</h3>
          <JogConsole
            ros={ros}
            inZone
            keyboard
            disabled={disabledAll}
            onHeldChange={setStickHeld}
          />
          </>
        )}
      />
    </div>
  )
}
