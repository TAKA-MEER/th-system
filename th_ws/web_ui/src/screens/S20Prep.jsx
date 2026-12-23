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
//   主表示: 作成中の地図（OnsiteMap。地図の端の道具込み）＋レーダーを地図の
//     右上に重ねる（人検出が止まっている間は TrackerControl で開始できる）。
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
import { useCallback, useEffect, useRef, useState } from 'react'
import { useSystemState } from '../ros/useSystemState.js'
import { useSlamOpenStage } from '../ros/useSlamOpenStage.js'
import { useTrigger } from '../ros/useTrigger.js'
import { useSetFlag, TRACKER_FLAG } from '../ros/useSetFlag.js'
import { trackerStopAllowed } from '../modes/trackerControlPolicy.js'
import { mapOrParamOpAllowed } from '../modes/stopOnlyGuard.js'
import { useOnsitePinsState } from '../ros/useOnsitePins.js'
import { usePersonTargets } from '../ros/usePersonTargets.js'
import { usePersonStatus } from '../ros/usePersonStatus.js'
import { useScan } from '../ros/useScan.js'
import { useScanOnMap } from '../ros/useScanOnMap.js'
import { useOnsiteService } from '../ros/useOnsiteService.js'
import { usePinWarning } from '../ros/usePinWarning.js'
import { useOnsiteMapView } from '../ros/useOnsiteMapView.js'
import { useOnsiteCostmap } from '../ros/useCostmap.js'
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
import RadarSelect from '../parts/RadarSelect.jsx'
import TrackerControl from '../parts/TrackerControl.jsx'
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
import { baseToWorld, quatToYaw } from '../mapGeometry.js'
import { REJECT_REASONS, reasonLabel, UNKNOWN_REASON_LABEL } from '../i18n/reasons.js'
import {
  S20_MAP_ARIA, S20_MAP_NO_POSE, S20_MAP_ROBOT, S20_MAP_TARGET,
  S20_MAPTAP_CANCEL, S20_MAPTAP_CONFIRM, S20_MAPTAP_PREVIEW, S20_MAPTAP_SHORT,
  S20_PIN_CANCEL, S20_PIN_DELETE, S20_PIN_DELETE_ARMED, S20_PIN_RENAME,
  S20_PIN_REREGISTER_HERE, S20_PIN_REREGISTER_MAPTAP, S20_PIN_REREGISTER_NO_POSE,
  S20_PIN_REREGISTER_PERSON, S20_PIN_YAW,
  S20_PINWARN_CANCEL, S20_PINWARN_MSG, S20_PINWARN_NO_RETREAT, S20_PINWARN_PLACE, S20_PINWARN_RETREAT,
  S20_REG_HERE_OK, S20_REG_FAILED_DEFAULT, S20_REGISTER_TITLE,
  S20_RESET_ARMED, S20_RESET_FAIL, S20_RESET_IDLE,
  S20_RETRY,
  S20_WIZ_MSG_STEP1, S20_WIZ_MSG_STEP2, S20_WIZ_REGISTER,
  S20_UNSAVED,
  S20_METHOD_PERSON, S20_METHOD_POSE, S20_METHOD_TAP,
  S20_REG_HOME_SHORT, S20_REG_PANEL_SHORT, S20_RESUME, S20_RESUME_HINT, S20_START_MAPPING,
  S20_ENTRY_REMAINING, S20_RETURN_HOME_SHORT, S20_MAP_GATE_MSG,
  S20_PIN_COUNT, S20_RESERVED_NOTE, S20_ORDER_FAILED, S20_ORDER_START, S20_ORDER_COUNT,
  S20_ORDER_NEXT, S20_ORDER_DONE, S20_ORDER_COMMIT, S20_ORDER_REDO,
  S20_PIN_CLOSE, S20_PIN_ORDER_POS, S20_PIN_PREV, S20_PIN_NEXT,
  S20_TAPMODE_MSG,
  S20_KIND_HOME, S20_KIND_PANEL, S20_WIZ_STEP_KIND, S20_PINWARN_TITLE, S20_REREG_TITLE,
  S20_WHERE_REG, S20_WHERE_REG_PANEL, S20_WHERE_RETURN, AB_CAP, JOG_HEADING, S20_REASON_RETURNING, S20_REASON_REG_RETURNING, S20_ENTRY_CHIP, S20_REASON_ENTRY,
  S20_REASON_NO_HOME, S20_REASON_STICK_SAVE, S20_REASON_SAVE_STOP,
  S20_REASON_REG_TRACKER, S20_REASON_REG_BUSY,
  S20_REASON_ORDER_PANELS, S20_REASON_FIRST, S20_REASON_LAST,
  S20_REASON_REREG_PERSON,
  TRACKER_OFF,
} from '../i18n/screens.js'
import './S20Prep.css'
import twoPointMinSpacing from '../generated/two_point_min_spacing.json'

// #76: 向きドラッグの下限は registry が正本（生成物から渡す。画面に直書きしない）。
const TAP_MIN_SPACING_M = twoPointMinSpacing.two_point_min_spacing_m

// 登録成功の知らせを自動で消すまでの時間（Spec-webui §3.10）。
const REG_OK_AUTOCLOSE_MS = 3000

function yawDeg(pin) {
  if (!pin?.pose?.orientation) return 0
  const deg = (quatToYaw(pin.pose.orientation) * 180) / Math.PI
  return (deg % 360 + 360) % 360
}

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
  const { pins, received: pinsReceived } = useOnsitePinsState(ros)
  const personTargets = usePersonTargets(ros)
  const personStatus = usePersonStatus(ros)
  const scan = useScan(ros)
  const routeMap = useOnsiteMapView(ros)
  const routePose = useRoutePose(ros)
  // brief-MAP-COSTMAP: 地図に Nav2 の costmap と直近の経路を重ねる。
  const costmapData = useOnsiteCostmap(ros)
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
  // ピン（地図で選択。吹き出しで編集する）。
  const [selectedPinId, setSelectedPinId] = useState(null)
  const [pinNameDraft, setPinNameDraft] = useState('')
  // 2 点指示ウィザード。purpose は押した ui.register の kind（§2.3 の一致規則）。
  const [registerKind, setRegisterKind] = useState('HOME')
  const [wizStep, setWizStep] = useState(1)
  const [wizErr, setWizErr] = useState(null)
  const [wizYaw, setWizYaw] = useState(null)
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
  // 地図タップ登録（方式 tap）。押してドラッグ（押した所＝位置、離した所＝向き）。
  const [tapMode, setTapMode] = useState(false)
  // いまの姿勢での登録（方式「いまの姿勢」）の呼び出し中。その間も登録中として出す（#70）。
  const [poseRegistering, setPoseRegistering] = useState(false)
  const [pendingTap, setPendingTap] = useState(null)
  // #76: ドラッグ中（離す前）に長さが下限より短い間だけ true。
  const [tapDragShort, setTapDragShort] = useState(false)
  // SG-C7: 確定前の数値補正（Spec-onsite.md §3.7）。
  const [tapDraft, setTapDraft] = useState(null)
  // SG-B16: 地図タップで既存ピンを登録し直すときの対象 id。
  const [reregTargetId, setReregTargetId] = useState(null)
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
  const showMap = mapUnlocked || (!entryLatch && mappingActive === true)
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
  const reregPin = reregTargetId != null ? pins.find((p) => p.id === reregTargetId) : null
  const regKindNow = reregPin ? reregPin.kind : registerKind
  const isRegistering = isRegister || tapMode || pendingTap != null || poseRegistering

  // brief-tracker-default-off §3.4: 人検出フラグと「起動中（候補まだ出ない）」判定。
  const trackerEnabled = state?.tracker_enabled === true
  const hasCandidate = Array.isArray(personTargets.candidates)
    && personTargets.candidates.length > 0
  const trackerCanStop = trackerStopAllowed(state?.mode, stateName)
  const trackerStopDenied = trackerCanStop ? null : undefined

  // MAP-1: 追従対象者を地図上に表示。/person/status は base_link 相対なので
  // baseToWorld() で map 座標に変換する（routePose は map フレーム）。is_lost の
  // ときや routePose が未取得のときは変換できないので null（マーカーを出さない）。
  let personPose = null
  if (routePose && personStatus && personStatus.is_lost === false) {
    const [wx, wy] = baseToWorld(personStatus.position.x, personStatus.position.y, routePose)
    personPose = { x: wx, y: wy }
  }

  // MAP-SCAN: LiDAR の生スキャン（/scan_filtered、base_link 相対）を map 座標へ。
  const scanPoints = useScanOnMap(scan, routePose)

  // REGISTER を離れたら（成功・拒否・ロストで MAPPING へ戻る）ウィザードを初期化。
  useEffect(() => {
    if (isRegister) return undefined
    setWizStep(1)
    setWizErr(null)
    setWizYaw(null)
    return undefined
  }, [isRegister])

  // 編集中のピンが消えたら（削除・再読込）吹き出しを閉じる。
  const selectedPin = pins.find((p) => p.id === selectedPinId) ?? null
  useEffect(() => {
    if (selectedPinId != null && !pins.some((p) => p.id === selectedPinId)) {
      setSelectedPinId(null)
    }
  }, [pins, selectedPinId])

  // 選択したピンが変わったら名前の入力をそのピンの名前にする。
  useEffect(() => {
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
      setTapMode(true)
    }
  }

  // REG-2: 機体姿勢での直接登録（/onsite/register_pin, method=ROBOT_POSE）。
  async function handleRegisterHere(kind) {
    setHereMsg(null)
    setPoseRegistering(true)
    try {
      const res = await registerPinHere(kind)
      setHereMsg({ ok: !!res?.success, text: res?.message || (res?.success ? S20_REG_HERE_OK(kind) : S20_REG_FAILED_DEFAULT) })
    } finally {
      setPoseRegistering(false)
    }
  }

  // brief-MAPTAP-FRONTEND: 地図タップのジェスチャー完了。確定ボタンを待つ。
  function handleMapTapConfirm(tap1, tap2) {
    setPendingTap({ tap1, tap2 })
  }

  const previewYawRad = pendingTap
    ? Math.atan2(pendingTap.tap2.y - pendingTap.tap1.y, pendingTap.tap2.x - pendingTap.tap1.x)
    : null
  // #76: 判定はドラッグの長さ（数値の欄で向きを直しても変わらない）。
  const pendingDragLength = pendingTap
    ? Math.hypot(pendingTap.tap2.x - pendingTap.tap1.x, pendingTap.tap2.y - pendingTap.tap1.y)
    : null
  const pendingShort = pendingDragLength != null && pendingDragLength < TAP_MIN_SPACING_M

  // SG-C7: pendingTap が立ったら数値補正の初期値を入れる。キャンセル・確定で消す。
  useEffect(() => {
    if (pendingTap) {
      const yaw = Math.atan2(pendingTap.tap2.y - pendingTap.tap1.y,
        pendingTap.tap2.x - pendingTap.tap1.x)
      setTapDraft({
        x: pendingTap.tap1.x.toFixed(2),
        y: pendingTap.tap1.y.toFixed(2),
        deg: Math.round((yaw * 180) / Math.PI),
      })
    } else {
      setTapDraft(null)
    }
  }, [pendingTap])

  // brief-MAPTAP-FRONTEND: 確定ボタン。MAP_TAP でサービスを呼ぶ。
  // SG-C7: 送る値は数値補正の draft（tapDraft が無ければ pendingTap のまま）。
  async function handleMapTapCommit() {
    if (!pendingTap || pendingShort) return
    const draft = tapDraft ?? {
      x: pendingTap.tap1.x, y: pendingTap.tap1.y,
      deg: Math.round((previewYawRad * 180) / Math.PI),
    }
    const tap1 = { x: Number(draft.x), y: Number(draft.y) }
    // 向きを触っていなければドラッグで得た値をそのまま使う（度への丸めで
    // 微小に変えない）。触ったときは②までの距離 L を保ったまま向きだけ変える
    // （L は 2 点の間隔チェックの対象なので変えない）。
    const dragDeg = Math.round((previewYawRad * 180) / Math.PI)
    const yawRad = Number(draft.deg) === dragDeg
      ? previewYawRad : (Number(draft.deg) * Math.PI) / 180
    const span = Math.hypot(pendingTap.tap2.x - pendingTap.tap1.x,
      pendingTap.tap2.y - pendingTap.tap1.y)
    const tap2 = {
      x: tap1.x + span * Math.cos(yawRad),
      y: tap1.y + span * Math.sin(yawRad),
    }
    let res
    if (reregTargetId != null) {
      // SG-B16: 同じ id・同じ名前のまま位置と向きだけ上書き（新しい id を振らない）。
      res = await editPin({
        id: reregTargetId, new_name: '', is_delete: false, update_pose: true,
        x: tap1.x, y: tap1.y, yaw: yawRad,
      })
    } else {
      res = await registerPinMapTap({ kind: registerKind, tap1, tap2 })
    }
    setHereMsg({ ok: !!res?.success, text: res?.message || (res?.success ? '' : S20_REG_FAILED_DEFAULT) })
    cancelTap()
  }

  function cancelTap() {
    setPendingTap(null)
    setTapMode(false)
    setReregTargetId(null)
    setTapDragShort(false)
  }

  // 2 点指示（index 1 → 2）。拒否されたら理由を出して Step 1 からやり直し（§2.3）。
  async function handleWizPress() {
    setWizErr(null)
    const res = await twoPoint({ purpose: registerKind, index: wizStep })
    if (res?.accepted) {
      if (wizStep === 1) {
        setWizStep(2)
      } else if (res.reject_reason_key === 'pin_close_to_wall') {
        // WS-9AB: 壁に近すぎる。登録は保留され /onsite/pin_warning が立つ。
        setWizYaw(null)
      } else {
        setWizYaw(Math.round(((res.yaw ?? 0) * 180) / Math.PI))
      }
      return
    }
    const key = res?.reject_reason_key
    setWizErr(key ? (REJECT_REASONS[key] ?? key) : null)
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
    const res = await resolvePin(action)
    if (res?.success === false) {
      setHereMsg({ ok: false, text: res?.message || S20_REG_FAILED_DEFAULT })
    } else {
      setHereMsg(null)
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

  // 対象選択（RadarSelect のタップ）。
  function handleSelectTarget(index) {
    sendTrigger('ui.select_target', { index })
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
    } else {
      setReregMsg(res?.message || null)
    }
  }

  // 順番を決める: 押した順に番号 →「決める」（押さなかった盤は現在の順のまま後ろへ。D64）。
  function startOrdering() {
    setSelectedPinId(null)
    setHereMsg(null)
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
  const regBusy = isRegister || pinWarn.active || pendingTap != null
  // 待機場所へ戻る途中（RETURN）は登録を受けない（T-PREP-01 は MAPPING から。モックアップも押せない）
  const regDisabled = disabledAll || regBusy || returning
    || (method === 'person' && !trackerEnabled)
  const regReason = returning ? S20_REASON_REG_RETURNING : regBusy ? S20_REASON_REG_BUSY
    : (method === 'person' && !trackerEnabled) ? S20_REASON_REG_TRACKER
      : null
  // 保存の押せなさと理由（スティックに触れている間は押せない。A-9）。
  const saveDisabled = disabledAll || stickHeld || !mapOpAllowed || !showMap
  const saveReason = !showMap ? S20_REASON_ENTRY : stickHeld ? S20_REASON_STICK_SAVE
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
      {unsaved && <span className="pill ng" data-testid="s20-unsaved">{S20_UNSAVED}</span>}
      {trackerErr && (
        <span className="note" data-testid="s20-tracker-error">{trackerErr}</span>
      )}
    </>
  )

  const entry = !showMap ? (
    <div className="card s20-entry">
      {pins.length > 0 ? (
        <>
          <div className="note" data-testid="s20-map-gate-msg">{S20_ENTRY_REMAINING(pins.length)}</div>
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
        </>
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
              reason={S20_REASON_REREG_PERSON}
              reasonTestId="s20-pin-reregister-reason"
              disabled
            >
              <IconPin />
              <span>{S20_PIN_REREGISTER_PERSON}</span>
            </ReasonButton>
          </HelpTip>
        ) : method === 'tap' ? (
          <HelpTip helpKey="s20-pin-reregister">
            <button
              type="button"
              className="btn sm btn-register wide"
              data-testid="s20-pin-reregister-maptap"
              disabled={disabledAll || isRegister || pinWarn.active}
              onClick={() => {
                setHereMsg(null)
                setReregTargetId(selectedPin.id)
                setSelectedPinId(null)
                setTapMode(true)
              }}
            >
              <IconPin />
              <span>{S20_PIN_REREGISTER_MAPTAP}</span>
            </button>
          </HelpTip>
        ) : (
          <HelpTip helpKey="s20-pin-reregister">
            <button
              type="button"
              className="btn sm btn-register wide"
              data-testid="s20-pin-reregister"
              disabled={disabledAll || !reregPose}
              title={!reregPose ? S20_PIN_REREGISTER_NO_POSE : undefined}
              onClick={doPinReregister}
            >
              <IconPin />
              <span>{S20_PIN_REREGISTER_HERE}</span>
            </button>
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
  } else if (isRegister) {
    band = (
      <div className="s20-bandrow" data-testid="s20-wizard">
        <span className="stp">{S20_WIZ_STEP_KIND(kindLabel, wizStep)}</span>
        <span className="msg mut">{wizStep === 1 ? S20_WIZ_MSG_STEP1 : S20_WIZ_MSG_STEP2}</span>
        {wizErr && <span className="note err" data-testid="s20-wiz-err">{wizErr}</span>}
        {wizYaw != null ? (
          <span className="note" data-testid="s20-wiz-done">{S20_PIN_YAW(wizYaw)}</span>
        ) : (
          <HelpTip helpKey="record" flat>
          <button type="button" className="btn fwd" data-testid="s20-wiz-press" disabled={disabledAll} onClick={handleWizPress}>
            {S20_WIZ_REGISTER}
          </button>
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
  } else if (tapMode && !pendingTap) {
    band = (
      <div className="s20-bandrow" data-testid="s20-tapmode">
        <span className="stp">{reregTargetId ? S20_REREG_TITLE : kindLabel}</span>
        <span className="msg">{tapDragShort ? (
          <span className="note" data-testid="s20-maptap-short-guide">{S20_MAPTAP_SHORT}</span>
        ) : S20_TAPMODE_MSG}</span>
        <HelpTip helpKey="s20-reg-cancel" flat>
        <button type="button" className="btn" data-testid="s20-tapmode-cancel" onClick={cancelTap}>{S20_PIN_CANCEL}</button>
        </HelpTip>
      </div>
    )
  } else if (pendingTap) {
    band = (
      <div className="s20-bandrow" data-testid="s20-maptap-confirm-card">
        <span className="stp">{reregTargetId ? S20_REREG_TITLE : kindLabel}</span>
        <span className="msg s20-maptap-msg">
          <span className="sr" data-testid="s20-maptap-preview">
            {S20_MAPTAP_PREVIEW(pendingTap.tap1.x, pendingTap.tap1.y, Math.round((previewYawRad * 180) / Math.PI))}
          </span>
          {/* SG-C7: 数値で補正する入力欄（Spec-onsite.md §3.7）。短いドラッグの間は入力欄を出さず、同じ場所に案内の1行だけを出す（#76 差し戻し）。ドラッグし直している間（tapDragShort）も入力欄は出さない。 */}
          {(pendingShort || tapDragShort) ? (
            <span className="note" data-testid="s20-maptap-short-guide">{S20_MAPTAP_SHORT}</span>
          ) : (
          <span className="s20-maptap-edit" data-testid="s20-maptap-edit">
            <label>x<input type="number" step="0.01" data-testid="s20-maptap-x" value={tapDraft?.x ?? ''}
              onChange={(e) => setTapDraft((d) => ({ ...d, x: e.target.value }))} />m</label>
            <label>y<input type="number" step="0.01" data-testid="s20-maptap-y" value={tapDraft?.y ?? ''}
              onChange={(e) => setTapDraft((d) => ({ ...d, y: e.target.value }))} />m</label>
            <label>向き<input type="number" step="1" data-testid="s20-maptap-yaw" value={tapDraft?.deg ?? ''}
              onChange={(e) => setTapDraft((d) => ({ ...d, deg: e.target.value }))} />°</label>
          </span>
          )}
        </span>
        <HelpTip helpKey="s20-maptap-confirm" flat>
        <ReasonButton className="fwd" data-testid="s20-maptap-confirm" disabled={pendingShort}
          reason={pendingShort ? S20_MAPTAP_SHORT : null} reasonTestId="s20-maptap-confirm-reason"
          onClick={handleMapTapCommit}>{S20_MAPTAP_CONFIRM}</ReasonButton>
        </HelpTip>
        <HelpTip helpKey="s20-maptap-cancel" flat>
        <button type="button" className="btn" data-testid="s20-maptap-cancel" onClick={cancelTap}>{S20_MAPTAP_CANCEL}</button>
        </HelpTip>
      </div>
    )
  } else {
    band = (
      <>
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
        if (!selectedPinId || tapMode) return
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
              personPose={personPose}
              personLabel={S20_MAP_TARGET}
              costmapData={costmapData}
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
              tapMode={tapMode}
              onTapConfirm={handleMapTapConfirm}
              tapMinSpacingM={TAP_MIN_SPACING_M}
              onTapDragShort={setTapDragShort}
              rotationDeg={mapSession && mapSession.slot === 'VENUE' ? mapSession.view_rotation_deg : null}
              onRotationChange={setRotationSend}
              rotateEnabled
              rotateTopLeft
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
              previewPose={pendingTap ? {
                x: tapDraft != null ? Number(tapDraft.x) : pendingTap.tap1.x,
                y: tapDraft != null ? Number(tapDraft.y) : pendingTap.tap1.y,
                yaw: tapDraft != null
                  ? (Number(tapDraft.deg) * Math.PI) / 180
                  : previewYawRad,
              } : (pinWarn.active && pinWarn.retreat_ok !== false
                && pinWarn.retreat_x != null && pinWarn.retreat_y != null ? {
                // #74 / D62: 退避後のピンを点線で重ねる（効かない向きでは出さない）
                x: pinWarn.retreat_x, y: pinWarn.retreat_y, yaw: pinWarn.retreat_yaw ?? 0,
              } : null)}
            />
            {/* H1-5: 人検出の窓（人の候補を選ぶ窓）は「人の位置で」の登録の間だけ出す。
                いまの姿勢で／地図をタップしての間は出さない（S-21 等の他画面は変えない）。
                登録中（REGISTER＝人の位置での 2 点指示の最中）も出す（候補を選ぶのに要る）。 */}
            {(method === 'person' || isRegister) && (
            <div className="s20-radar">
              {trackerEnabled ? (
                <RadarSelect
                  candidates={personTargets.candidates}
                  selectedIndex={personTargets.selected_index}
                  confidence={personTargets.confidence}
                  onSelect={handleSelectTarget}
                  storageKey="s20"
                />
              ) : (
                <TrackerControl
                  enabled={false}
                  hasCandidate={false}
                  canStop={trackerCanStop}
                  stopDeniedReason={trackerStopDenied}
                  onStart={() => requestTracker(true)}
                  onStop={() => requestTracker(false)}
                  disabled={disabledAll}
                  testId="s20"
                />
              )}
            </div>
            )}
            {balloon}
          </>
        ) : entry}
      </div>
      {/* 登録の結果・拒否の理由: #75 S-20 だけ別の置き場（.s20-notes）。地図の道具・
          人検出の窓・吹き出し・帯と重ならない位置で、折り返して全部見せる */}
      {(hereMsg || returnErr) && (
        <div className="drv-notes s20-notes">
          {hereMsg && (
            <>
              <div className={`note${hereMsg.ok ? '' : ' err'}`} data-testid="s20-reg-here-msg">{hereMsg.text}</div>
              <button type="button" className="btn sm" data-testid="s20-reg-here-msg-close" onClick={() => setHereMsg(null)}>{S20_PIN_CLOSE}</button>
            </>
          )}
          {returnErr && <div className="note err" role="alert" data-testid="s20-return-home-err">{returnErr}</div>}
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
          <div className="row s20-ops">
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
            <HelpTip helpKey="s20-return-home">
              <ReasonButton
                className="go"
                data-testid="s20-return-home"
                reason={!showMap ? S20_REASON_ENTRY : !homePinExists ? S20_REASON_NO_HOME
                  : returning ? S20_REASON_RETURNING : isRegister ? S20_REASON_REG_BUSY : null}
                reasonTestId="s20-return-home-reason"
                disabled={disabledAll || !showMap || !homePinExists || returning || isRegister}
                onClick={handleReturnHome}
              >
                <span>{S20_RETURN_HOME_SHORT}</span>
              </ReasonButton>
            </HelpTip>
          </div>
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
