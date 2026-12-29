// shell/stateBand.js — ヘッダ下段の「状態の帯」に何を出すか（Spec-webui.md §1.0.1。D123）。
// ROS も React も持ち込まない純関数。時刻は引数。node --test で直接試験する。
import { faultShortLabel, faultNextLabel, FAULT_DEVICE_LABELS } from '../i18n/faults.js'
import { guideText } from '../i18n/guides.js'
import {
  ESTOP_CAUSE_UI, ESTOP_CAUSE_HW, ESTOP_ACTIVE_LABEL, AUTO_BRAKE_OFF_LABEL,
} from '../i18n/states.js'
import {
  BAND_LINK_DOWN_NAME, BAND_LINK_DOWN_NEXT, BAND_STALE_NAME, BAND_STALE_NEXT,
  BAND_STOP_REASONS, BAND_TARGET_LOST, BAND_GUIDES, BAND_SAVING, BAND_SAVED, BAND_SAVED_LENGTH,
  BAND_BLOCKED_NAME, BAND_BLOCKED_NEXT, BAND_BLOCKED_NEXT_SHORT, BAND_BLOCKED_SEARCHING,
  BAND_BLOCKED_NO_PATH, BAND_BLOCKED_NO_PATH_SHORT, BAND_HELP_HINT, BAND_HELP_OFF,
  BAND_CAMERA_OBSTACLE, BAND_DEPTH_CAMERA_LOST, BAND_VENUE_LOST,
} from '../i18n/band.js'

// 「終わった」（白）が出ている時間
export const BAND_DONE_MS = 5000

// 帯に移した案内。白は時間で消え、黄は原因が無くなると消える。
export const BAND_WHITE_GUIDES = ['route_end', 'home_arrived']
export const BAND_YELLOW_GUIDES = Object.keys(BAND_GUIDES)
export function isBandGuide(key) {
  return BAND_WHITE_GUIDES.includes(key) || BAND_YELLOW_GUIDES.includes(key)
}

// 赤の中の並び（先に確かめるものを先に）。表に無い種別は後ろ。
const FAULT_ORDER = [
  'LIDAR_LOST', 'ESP32_DISCONNECTED', 'DRIVE_RUNAWAY', 'LIMITER_DEAD', 'MUX_DEAD',
  'CONTROLLER_CONFLICT', 'STATE_INCONSISTENT', 'LOCALIZATION_LOST', 'PERSON_TRACKER_LOST',
  'UI_DISCONNECTED', 'ESTOP_BYPASS_ACTIVE',
]

// /safety/active_faults の全種別と /safety/fault（active のとき）の和集合。重複は 1 件。
export function unionFaultTypes(activeFaultTypes, fault) {
  const set = new Set((activeFaultTypes ?? []).filter((t) => t && t !== 'NONE'))
  if (fault?.active && fault.fault_type !== 'NONE') set.add(fault.fault_type || 'UNKNOWN')
  const rank = (t) => {
    const i = FAULT_ORDER.indexOf(t)
    return i < 0 ? FAULT_ORDER.length : i
  }
  return [...set].sort((a, b) => rank(a) - rank(b))
}

// LiDAR と走行制御MCU が両方切れているときの知らせ（異常の窓でも使う）。片方だけなら null。
export function linkDownNotice(faultTypes) {
  const pair = ['LIDAR_LOST', 'ESP32_DISCONNECTED']
  if (!pair.every((t) => (faultTypes ?? []).includes(t))) return null
  return {
    name: BAND_LINK_DOWN_NAME,
    next: BAND_LINK_DOWN_NEXT,
    parts: pair.map((type) => ({ type, name: FAULT_DEVICE_LABELS[type] })),
  }
}

const item = (key, tone, name, extra = {}) => ({
  key, tone, name, next: '', nextShort: '', lead: false, group: null, icon: '', ...extra,
})

function faultItems(types) {
  const link = linkDownNotice(types)
  const out = []
  let rest = types
  if (link) {
    out.push(item('link_down', 'red', link.name, { next: link.next, lead: true, icon: 'ng' }))
    for (const p of link.parts) out.push(item(p.type, 'red', p.name, { group: 'link', icon: 'ng' }))
    rest = types.filter((t) => !link.parts.some((p) => p.type === t))
  }
  for (const t of rest) {
    out.push(item(t, 'red', faultShortLabel(t === 'UNKNOWN' ? '' : t), { next: faultNextLabel(t), icon: 'ng' }))
  }
  return out
}

// 非常停止・手押し（D133）。押された所だけ（両方なら両方）。赤の最後・× 印なし。
function estopItems({ mode, estopUi, estopHw, estopFromUi }) {
  if (mode !== 'ESTOP' && mode !== 'CARRY') return []
  const out = []
  // 解除して「確認」を待つ間は、入った所（画面）を出し続ける
  if (estopUi || (mode === 'ESTOP' && estopFromUi)) out.push(item('estop_ui', 'red', ESTOP_CAUSE_UI))
  if (estopHw || mode === 'CARRY') out.push(item('estop_hw', 'red', ESTOP_CAUSE_HW))
  return out
}

// 教示の保存。save = { phase: 'saving'|'saved', name, meters, savedAtMs } または null
function saveItem(save, nowMs) {
  if (!save) return null
  if (save.phase === 'saving') return item('saving', 'white', BAND_SAVING(save.name))
  if (save.phase === 'saved' && nowMs - save.savedAtMs < BAND_DONE_MS) {
    return item('saved', 'white', BAND_SAVED(save.name), {
      next: save.meters > 0 ? BAND_SAVED_LENGTH(save.meters) : '', icon: 'done',
    })
  }
  return null
}

// 経路が塞がれている（D136）。時間は items に入れない（毎秒の読み直し・測り直しを起こさない）。
// blocked = useBlockedBand の band（{ button, enabled, searching, noPath, error }）または null
function blockedItem(blocked) {
  let next = BAND_BLOCKED_NEXT
  let nextShort = BAND_BLOCKED_NEXT_SHORT
  if (blocked.error) [next, nextShort] = [blocked.error, '']
  else if (blocked.searching) [next, nextShort] = [BAND_BLOCKED_SEARCHING, '']
  else if (blocked.noPath) [next, nextShort] = [BAND_BLOCKED_NO_PATH, BAND_BLOCKED_NO_PATH_SHORT]
  const { button, enabled, searching } = blocked
  return item('path_blocked', 'yellow', BAND_BLOCKED_NAME, {
    next, nextShort, icon: 'warn', blocked: { button, enabled, searching },
  })
}

// stateBandItems(input) -> [{ key, tone, name, next, nextShort, lead, group, icon }]（並び順つき）
export function stateBandItems({
  nowMs = 0, stale = false, activeFaultTypes = [], fault = null, mode = null,
  estopUi = false, estopHw = false, estopFromUi = false, w1Active = false,
  stopReasonKey = null, guides = [], targetLost = false, registerLostShown = false,
  autoBrakeOff = false, save = null, arrivedEnd = '', blocked = null, helpHint = null,
  cameraObstacle = null, depthCameraLost = false, venueMapLost = false,
} = {}) {
  // 「？」を押したときの一言（§3.3.6）。いちばん低い優先度で、並びの最後。
  // 機体からの知らせを縮めずに入るかは StateBand.jsx が測り、入らなければ「？」のそばに出す
  const hint = helpHint && nowMs - helpHint.shownAtMs < BAND_DONE_MS
    ? [item('help_hint', 'white', helpHint.enabled ? BAND_HELP_HINT : BAND_HELP_OFF)] : []

  // 通信が切れている間は、機体の知らせは古いので何も出さない
  if (stale) return [item('stale', 'red', BAND_STALE_NAME, { next: BAND_STALE_NEXT, icon: 'ng' }), ...hint]

  const red = [
    ...faultItems(unionFaultTypes(activeFaultTypes, fault)),
    ...estopItems({ mode, estopUi, estopHw, estopFromUi }),
  ]
  // 重大フォルトで入った非常停止は、原因が解消しても「確認」までは止まったまま。
  // どのボタンも押されていないので、止めたフォルトの名前（無ければ「非常停止中」）を出す
  if (mode === 'ESTOP' && red.length === 0) {
    const type = fault?.fault_type && fault.fault_type !== 'NONE' ? fault.fault_type : null
    red.push(type ? item(type, 'red', faultShortLabel(type), { next: faultNextLabel(type), icon: 'ng' })
      : item('estop', 'red', ESTOP_ACTIVE_LABEL))
  }

  const yellow = []
  if (blocked) yellow.push(blockedItem(blocked))
  // SM-3.1.2-167: 作っていた地図を失った。開き直すか作り直すまで残す（機体の値）。
  // 試験準備と、そこから入った非常停止・手押しの間に出す。
  if (venueMapLost && ['PREP', 'ESTOP', 'CARRY'].includes(mode)) {
    const { name, next, nextShort } = BAND_VENUE_LOST
    yellow.push(item('venue_map_lost', 'yellow', name, { next, nextShort, icon: 'warn' }))
  }
  // W-1 の窓が説明している間は重ねて出さない。塞がれの知らせと同じことを言う理由も重ねない
  const sameAsBlocked = !!blocked && (stopReasonKey === 'obstacle' || stopReasonKey === 'blocked')
  const stop = BAND_STOP_REASONS[stopReasonKey]
  if (stop && !w1Active && !sameAsBlocked) {
    yellow.push(item(stopReasonKey, 'yellow', stop.name, {
      next: stop.next, nextShort: stop.nextShort ?? '', icon: 'warn',
    }))
  }
  // カメラだけが見つけた障害物。LiDAR で止まっているときは、そちらの文だけにする
  const camera = BAND_CAMERA_OBSTACLE[cameraObstacle]
  if (camera && stopReasonKey !== 'obstacle') yellow.push(item('camera_obstacle', 'yellow', camera.name, { ...camera, icon: 'warn' }))
  const has = (key) => guides.some((g) => g.key === key)
  for (const g of guides) {
    const text = BAND_GUIDES[g.key]
    if (!text) continue
    // 見失いの文は 1 か所だけ: 呼び寄せ中の文があれば一般の文は出さない
    if (g.key === 'target_lost' && has('summon_target_lost')) continue
    const next = g.detail ? `${text.next}（${g.detail}）` : text.next
    yellow.push(item(g.key, 'yellow', text.name, { next, nextShort: text.nextShort ?? '', icon: 'warn' }))
  }
  if (targetLost && !registerLostShown && !has('target_lost') && !has('summon_target_lost')) {
    const { name, next, nextShort } = BAND_TARGET_LOST
    yellow.push(item('target_lost', 'yellow', name, { next, nextShort, icon: 'warn' }))
  }
  // デプスカメラの途絶（DC-6）
  if (depthCameraLost) {
    yellow.push(item('depth_camera_lost', 'yellow', BAND_DEPTH_CAMERA_LOST.name, {
      next: BAND_DEPTH_CAMERA_LOST.next, icon: 'warn',
    }))
  }
  // 自動ブレーキなし（D74）はいつも残す
  if (autoBrakeOff) yellow.push(item('auto_brake_off', 'yellow', AUTO_BRAKE_OFF_LABEL, { icon: 'warn' }))

  const white = []
  for (const g of guides) {
    if (!BAND_WHITE_GUIDES.includes(g.key)) continue
    if (nowMs - g.shownAtMs >= BAND_DONE_MS) continue
    // D130: 到着は着いた端の名前で出す（arrivedEnd は /route/status の arrived_end）
    const text = guideText(g.key, g.detail, arrivedEnd)
    if (text) white.push(item(g.key, 'white', text, { icon: 'done' }))
  }
  const saved = saveItem(save, nowMs)
  if (saved) white.push(saved)

  return [...red, ...yellow, ...white, ...hint]
}

// ほかの知らせ（直近の異常を出すかの判定）。「自動ブレーキなし」と「？」の一言は数えない。
export function hasNotices(items) {
  return items.some((i) => i.key !== 'auto_brake_off' && i.key !== 'help_hint')
}

// 次に「終わった」が消える時刻（ms）。無ければ null。時計で描き直すのに使う。
export function nextBandExpiryMs({ nowMs = 0, guides = [], save = null, helpHint = null } = {}) {
  const ends = guides.filter((g) => BAND_WHITE_GUIDES.includes(g.key)).map((g) => g.shownAtMs + BAND_DONE_MS)
  if (save?.phase === 'saved') ends.push(save.savedAtMs + BAND_DONE_MS)
  if (helpHint) ends.push(helpHint.shownAtMs + BAND_DONE_MS)
  const future = ends.filter((t) => t > nowMs)
  return future.length ? Math.min(...future) : null
}

// ── 帯に出した案内の寿命 ─────────────────────────────────────────────
// W-3 の帯と違って閉じるボタンが無いので、原因が無くなる道を案内ごとに持つ。
// stepBandGuide(guide, ctx) -> guide（ラッチを進めた同じ物か新しい物）| null（消す）
//   guide: { key, detail, modeAtOpen, stampMs, shownAtMs, ...ラッチ }
//   ctx:   { nowMs, mode, stateName, sinceMs, estopHw, unsaved, targets, commonClose }
// 黄の案内を出す遷移はどれもモードを変えないので、モードが変われば消える。
export function stepBandGuide(guide, {
  nowMs = 0, mode = null, stateName = null, estopHw = false, unsaved = [], targets = null,
  commonClose = () => false,
} = {}) {
  if (BAND_WHITE_GUIDES.includes(guide.key)) {
    if (nowMs - guide.shownAtMs >= BAND_DONE_MS) return null
    return commonClose(guide) ? null : guide
  }
  if (mode !== guide.modeAtOpen) return null
  const next = { ...guide }
  const selected = !!targets && (targets.selected_index ?? -1) >= 0 && targets.is_lost === false
  switch (guide.key) {
    case 'target_lost':
    case 'line_lost':
    case 'leash_not_connected':
    case 'summon_target_lost': {
      if (guide.key === 'target_lost' || guide.key === 'summon_target_lost') {
        // 一度「選べていない」のを見てから、選び直せたら消す
        if (!selected) next.sawLost = true
        else if (guide.sawLost) return null
      }
      // 案内は新しい状態より先に届くので、いったん止まったのを見てから走り出したら消す
      const running = stateName === 'RUN' || stateName === 'REC' || stateName === 'CONFIRM'
      if (!running) next.sawStopped = true
      else if (guide.sawStopped) return null
      if (guide.key === 'summon_target_lost') {
        if (stateName === 'POINT') next.sawPoint = true
        else if (guide.sawPoint) return null
      }
      break
    }
    case 'summon_clear_timeout':
      if (stateName === 'POINT') next.sawPoint = true
      else if (guide.sawPoint) return null
      break
    case 'teach_save_failed': {
      // 保存し直し・保存できた・記録を捨てて選び直しに戻った
      const retried = stateName === 'SAVING' || stateName === 'SAVING_EXIT' || stateName === 'SAVED'
        || stateName === 'ROUTE_SEL'
      if (!retried) next.leftSaving = true
      else if (guide.leftSaving) return null
      break
    }
    case 'venue_save_failed':
      if (stateName === 'SAVED') return null
      if (unsaved.includes('venue_map')) next.sawUnsaved = true
      else if (guide.sawUnsaved) return null
      break
    case 'estop_held_at_boot':
      if (estopHw) next.seenPressed = true
      else if (guide.seenPressed) return null
      break
    default:
      break
  }
  const changed = Object.keys(next).some((k) => next[k] !== guide[k])
  return changed ? next : guide
}
