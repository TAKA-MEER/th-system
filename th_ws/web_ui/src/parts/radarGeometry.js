// parts/radarGeometry.js — RadarSelect（対象選択レーダー）の座標変換の純関数。
// .jsx から分離して node --test でユニットテストできるようにする
// （parts/stickGeometry.js と同じ流儀）。
//
// base_link（+x 前方 / +y 左）を「前方＝上・左＝左」の見下ろし図に写す。
// 画面 x は右が正なので左（+y）は -y、画面 y は下が正なので前方（+x）は -x。
// 車のパーキングセンサ表示と同じ直感（brief-onsite-fix F-1）。
//
// 表示範囲（2026-12-18 決定・Spec-webui 部品「レーダー」）:
// 範囲は人が変える外の輪の半径（m）。自動では変えない（旧 H1-4 の「候補に
// 合わせて viewBox を広げる」自動補正は廃止）。論理 viewBox は常に同じ大きさで、
// 範囲の変わり方は 1 m あたりの px 数（radarPxPerM = 外の輪の px / 範囲）だけ。
// 範囲の外の候補は縁（外の輪上）の向きの印で出す（radarCandidateDisplay）。
import { ROBOT_HALF_M } from './mapColors.js'
import { markReach } from './robotMark.js'

export const RADAR_CX = 120
export const RADAR_CY = 120
// 論理 viewBox の基準の大きさ（240×240）。pad はこのまわりの余白。
export const RADAR_VIEW_SIZE = 240
// 外の輪の半径（viewBox 単位。範囲によらず常にこれだけの大きさで描く）。
export const RADAR_OUTER_PX = 100

export const RADAR_RANGE_MIN_M = 1
export const RADAR_RANGE_MAX_M = 10
export const RADAR_RANGE_DEFAULT_M = 3

export function clampRadarRange(v) {
  const n = Number(v)
  if (!Number.isFinite(n)) return RADAR_RANGE_DEFAULT_M
  return Math.min(RADAR_RANGE_MAX_M, Math.max(RADAR_RANGE_MIN_M, n))
}

// スライダ・ピンチで連続に変えるときの丸め（0.1 m 刻み。表示と保存を一致させる）。
export function roundRadarRange(v) {
  return Math.round(clampRadarRange(v) * 10) / 10
}

// 保存値の解釈: 範囲外・読めない値は壊れた保存値として既定に戻す
// （人がスライダで入れるのは 1〜10 m だけなので、外れた値は直したものでない）。
export function parseRadarRange(raw) {
  if (raw == null || raw === '') return RADAR_RANGE_DEFAULT_M
  const n = Number(raw)
  if (!Number.isFinite(n) || n < RADAR_RANGE_MIN_M || n > RADAR_RANGE_MAX_M) {
    return RADAR_RANGE_DEFAULT_M
  }
  return n
}

export function readRadarRange(storage, key) {
  if (!storage || !key) return RADAR_RANGE_DEFAULT_M
  try {
    return parseRadarRange(storage.getItem(key))
  } catch {
    return RADAR_RANGE_DEFAULT_M
  }
}

export function writeRadarRange(storage, key, rangeM) {
  if (!storage || !key) return
  try {
    storage.setItem(key, String(roundRadarRange(rangeM)))
  } catch {
    // 保存できなくても表示は続ける（プライベートモード等）。
  }
}

// 1 m あたりの viewBox 単位。外の輪（RADAR_OUTER_PX）が範囲（m）に一致する。
export function radarPxPerM(rangeM = RADAR_RANGE_DEFAULT_M) {
  return RADAR_OUTER_PX / clampRadarRange(rangeM)
}

export function radarToSvg(x, y, rangeM = RADAR_RANGE_DEFAULT_M) {
  const pxPerM = radarPxPerM(rangeM)
  return [RADAR_CX - y * pxPerM, RADAR_CY - x * pxPerM]
}

// 候補 1 件の表示位置。範囲内ならそのままの位置、範囲外なら外の輪の縁で
// 向きだけ示す（その印も候補と同じ <g> で描いて押せるようにする）。
export function radarCandidateDisplay(x, y, rangeM = RADAR_RANGE_DEFAULT_M) {
  const range = clampRadarRange(rangeM)
  const dist = Math.hypot(x ?? 0, y ?? 0)
  if (!Number.isFinite(dist) || dist <= range) {
    const [sx, sy] = radarToSvg(x ?? 0, y ?? 0, range)
    return { sx, sy, outside: false, dist }
  }
  const pxPerM = radarPxPerM(range)
  const ux = -(y ?? 0) / dist // 画面 x（左 +y は左 = -x）
  const uy = -(x ?? 0) / dist // 画面 y（前方 +x は上 = -y）
  return {
    sx: RADAR_CX + ux * RADAR_OUTER_PX,
    sy: RADAR_CY + uy * RADAR_OUTER_PX,
    outside: true,
    dist,
    pxPerM,
  }
}

// viewBox は候補にも範囲にも合わせない（自動補正の廃止）。pad は従来どおり
// 円のまわりの余白（S-10・S-12 が 30 で、外の輪が図の 8 割未満にならない）。
export function radarViewBox(pad = 0) {
  const p = Number(pad) || 0
  return `${-p} ${-p} ${RADAR_VIEW_SIZE + 2 * p} ${RADAR_VIEW_SIZE + 2 * p}`
}

// 輪の目盛り間隔。範囲に対して 2〜4 本引ける「読みやすい」間隔を選ぶ
// （1 m 刻みが基本。狭いときは 0.5 m、広いときは 2.5 m / 5 m）。
export const RADAR_RING_STEPS_M = [0.5, 1, 2, 2.5, 5, 10]

export function radarRingDistances(rangeM = RADAR_RANGE_DEFAULT_M) {
  const range = clampRadarRange(rangeM)
  const step = RADAR_RING_STEPS_M.find((s) => range / s <= 4) ?? range / 2
  const out = []
  for (let k = 1; k * step < range - 1e-9; k += 1) out.push(Math.round(k * step * 10) / 10)
  out.push(range)
  return out
}

// 距離の数字（単位なし。単位は i18n 側が添える）。整数はそのまま、小数は 1 桁。
export function formatRadarMeters(m) {
  const n = Number(m)
  if (!Number.isFinite(n)) return ''
  return Number.isInteger(n) ? String(n) : n.toFixed(1)
}

// ピンチ（2 本指）で範囲を変える: 指の間隔が広がれば範囲は狭く（拡大）、
// 狭まれば広く（縮小）。startDist/curDist の比で連続に変える。
export function radarRangeForPinch(startRangeM, startDistPx, curDistPx) {
  if (!(startDistPx > 0) || !(curDistPx > 0)) return clampRadarRange(startRangeM)
  return clampRadarRange(startRangeM * (startDistPx / curDistPx))
}

// 機体の印は実寸なので、大きさが範囲で変わる。half は四角の半辺、reach は中心から印の外まで、
// headingY は「前」の文字の下端の線。範囲を狭めて機体が大きくなったら、「前」を外へ逃がす。
// レーダーの 1 単位は画面の 1 px 以上あるので、三角の下限は 10 で足りる（既定の 3 m で四角に収まる）。
export const RADAR_ROBOT_HEAD = 10
export function radarRobot(rangeM = RADAR_RANGE_DEFAULT_M) {
  const half = ROBOT_HALF_M * radarPxPerM(rangeM)
  const reach = markReach(half, RADAR_ROBOT_HEAD)
  return { half, reach, headingY: RADAR_CY - Math.max(26, reach + 6) }
}

// 近い物の縁の太さ（段 1〜3）と、機体の幅より両端へ伸ばす長さの和（D148）。範囲によらず同じ
// 太さなので、機体が小さく見える 10 m でも見分けられる。
export const RADAR_EDGE_T = { 1: 4, 2: 5.5, 3: 7 }
export const RADAR_EDGE_EXTRA = 5
// 縁を沿わせる四角の半辺。機体の実寸の外形。範囲を広げて機体の三角が外形からはみ出すときは、
// 縁で三角（前の向き）を隠さないよう三角の外に置く。
const RADAR_EDGE_HALF_MIN = 9
export const radarEdgeHalf = (rangeM = RADAR_RANGE_DEFAULT_M) => Math.max(ROBOT_HALF_M * radarPxPerM(rangeM), RADAR_EDGE_HALF_MIN)

// 輪の距離の数字（D149）。人や経路と重なりにくい後ろ側で、輪の線の上に置く。外の輪と近すぎて
// 数字が重なる内側の輪は、数字を省く。
export function radarRingLabels(rangeM = RADAR_RANGE_DEFAULT_M, fontSize = 9) {
  return radarRingDistances(rangeM)
    .map((d) => ({ d, x: RADAR_CX, y: RADAR_CY + d * radarPxPerM(rangeM) + fontSize * 0.36, outer: d === clampRadarRange(rangeM) }))
    .filter((l, _, all) => l.outer || all[all.length - 1].y - l.y > fontSize * 1.4)
}

// 候補が無いときの文の高さ（下端の線）。機体（近い物の縁まで）の下で、輪と輪のあいだの真ん中に置く。
export function radarMessageY(rangeM = RADAR_RANGE_DEFAULT_M) {
  const robot = radarRobot(rangeM)
  const reach = Math.max(robot.reach, radarEdgeHalf(rangeM) + RADAR_EDGE_T[3] + 1)
  const rings = radarRingDistances(rangeM).map((d) => d * radarPxPerM(rangeM))
  const mids = rings.map((r, i) => (r + (rings[i - 1] ?? 0)) / 2)
  return RADAR_CY + (mids.find((m) => m - 8 > reach) ?? reach + 10) + 4
}

// 選択中ラベル（「対象」・「信頼度 nn」）の置き場所（#42）。正面の候補では信頼度が
// 機体マークの「前」と重なっていた。候補のまわり 12 か所を順に試し、「前」・機体・
// 他の候補・もう一方のラベルと重ならず、viewBox の中にも収まる所を選ぶ純関数。
// 文字の幅は fontSize×文字数で見積もる（日本語はほぼ正方形。実測より広めで安全側）。
export function radarTextBox(x, y, anchor, text, fontSize) {
  const w = fontSize * String(text).length
  const x1 = anchor === 'start' ? x : anchor === 'end' ? x - w : x - w / 2
  return { x1, y1: y - fontSize * 0.85, x2: x1 + w, y2: y + fontSize * 0.2 }
}

const LABEL_SLOTS = [
  { name: 'below', dx: 0, dy: 26, anchor: 'middle' },
  { name: 'right', dx: 18, dy: 4, anchor: 'start' },
  { name: 'left', dx: -18, dy: 4, anchor: 'end' },
  { name: 'above', dx: 0, dy: -18, anchor: 'middle' },
  { name: 'aboveRight', dx: 18, dy: -14, anchor: 'start' },
  { name: 'aboveLeft', dx: -18, dy: -14, anchor: 'end' },
  { name: 'belowRight', dx: 18, dy: 24, anchor: 'start' },
  { name: 'belowLeft', dx: -18, dy: 24, anchor: 'end' },
  { name: 'belowFar', dx: 0, dy: 36, anchor: 'middle' },
  { name: 'aboveFar', dx: 0, dy: -28, anchor: 'middle' },
  // 範囲を狭めて機体が大きいとき、機体のそばの候補の文を横へ逃がす
  { name: 'rightFar', dx: 36, dy: 4, anchor: 'start' },
  { name: 'leftFar', dx: -36, dy: 4, anchor: 'end' },
]

function boxHits(a, b, pad = 2) {
  return a.x1 < b.x2 + pad && a.x2 > b.x1 - pad && a.y1 < b.y2 + pad && a.y2 > b.y1 - pad
}

// soft（輪の数字）は避けられるときだけ避ける。
function placeAvoiding(soft, sx, sy, text, fontSize, order, obstacles, bounds) {
  const p = placeOne(sx, sy, text, fontSize, order, [...obstacles, ...soft], bounds)
  return p.clear ? p : placeOne(sx, sy, text, fontSize, order, obstacles, bounds)
}

function placeOne(sx, sy, text, fontSize, order, obstacles, bounds) {
  let fallback = null
  let fallbackNoHit = null
  for (const name of order) {
    const slot = LABEL_SLOTS.find((s) => s.name === name)
    if (!slot) continue
    const x = sx + slot.dx
    const y = sy + slot.dy
    const box = radarTextBox(x, y, slot.anchor, text, fontSize)
    const hit = obstacles.filter((o) => boxHits(box, o)).length
    const outside = bounds && (box.x1 < bounds.minX || box.x2 > bounds.maxX || box.y1 < bounds.minY || box.y2 > bounds.maxY)
    const placed = { x, y, anchor: slot.anchor, box, slot: name }
    if (!fallback) fallback = placed
    if (hit === 0 && !fallbackNoHit) fallbackNoHit = placed
    if (hit === 0 && !outside) return { ...placed, clear: true }
  }
  return fallbackNoHit ?? fallback
}

// candidatesSvg: 表示位置 [[sx, sy], ...]（範囲外の候補は縁の印の位置）。
// bounds: {minX,minY,maxX,maxY}。返す {selected, confidence} は絶対座標（box 付き）。
// confidenceText が無ければ null。
export function radarLabelPlacements(candidatesSvg = [], selectedIndex = -1, { selectedText = '', confidenceText = null, bounds = null, rangeM = RADAR_RANGE_DEFAULT_M, ringLabels = [] } = {}) {
  const sel = candidatesSvg[selectedIndex]
  if (!sel) return { selected: null, confidence: null }
  const [sx, sy] = sel
  const { reach, headingY } = radarRobot(rangeM)
  const headingPlace = radarHeadingPlace(candidatesSvg, rangeM)
  const obstacles = [
    radarTextBox(headingPlace.x, headingPlace.y, 'middle', '前', 11), // 「前」の文字
    { x1: RADAR_CX - reach, y1: RADAR_CY - reach, x2: RADAR_CX + reach, y2: RADAR_CY + reach }, // 機体の印
    ...candidatesSvg.filter((_, i) => i !== selectedIndex)
      .map(([x, y]) => ({ x1: x - 12, y1: y - 12, x2: x + 12, y2: y + 12 })),
  ]
  const soft = ringLabels.map((l) => radarTextBox(l.x, l.y, 'middle', l.text, l.fontSize))
  const confidence = confidenceText != null
    ? placeAvoiding(soft, sx, sy, confidenceText, 9, ['below', 'right', 'left', 'above', 'belowRight', 'belowLeft', 'aboveRight', 'aboveLeft', 'belowFar', 'aboveFar', 'rightFar', 'leftFar'], obstacles, bounds)
    : null
  const selected = placeAvoiding(
    soft, sx, sy, selectedText, 11,
    ['above', 'below', 'right', 'left', 'aboveRight', 'aboveLeft', 'belowRight', 'belowLeft', 'aboveFar', 'belowFar', 'rightFar', 'leftFar'],
    confidence ? [...obstacles, confidence.box] : obstacles, bounds)
  return { selected, confidence }
}


export function radarHeadingPlace(candidatesSvg = [], rangeM = RADAR_RANGE_DEFAULT_M) {
  const robot = radarRobot(rangeM)
  const base = { x: RADAR_CX, y: robot.headingY }
  const reach = robot.reach
  const robotBox = { x1: RADAR_CX - reach, y1: RADAR_CY - reach, x2: RADAR_CX + reach, y2: RADAR_CY + reach }
  const discs = (candidatesSvg || []).map(([x, y]) => ({ x1: x - 12, y1: y - 12, x2: x + 12, y2: y + 12 }))
  const valid = (p) => {
    const b = radarTextBox(p.x, p.y, 'middle', '前', 11)
    if (b.x1 < 0 || b.x2 > 240 || b.y1 < 0 || b.y2 > 240) return false
    if (b.y2 > RADAR_CY - reach) return false
    if (boxHits(b, robotBox)) return false
    if (discs.some((d) => boxHits(b, d))) return false
    return true
  }
  if (valid(base)) return base
  for (let step = 1; step <= 80; step++) {
    const tries = []
    for (let dx = -step; dx <= step; dx++) tries.push([dx, -step])
    tries.push([step, 0], [-step, 0], [0, -step])
    for (const [dx, dy] of tries) {
      const p = { x: base.x + dx, y: base.y + dy }
      if (valid(p)) return p
    }
  }
  return base
}
