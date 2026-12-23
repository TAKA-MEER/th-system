// parts/radarGeometry.js — RadarSelect（対象選択レーダー）の座標変換の純関数。
// .jsx から分離して node --test でユニットテストできるようにする
// （parts/stickGeometry.js と同じ流儀）。
//
// base_link（+x 前方 / +y 左）を「前方＝上・左＝左」の見下ろし図に写す。
// 画面 x は右が正なので左（+y）は -y、画面 y は下が正なので前方（+x）は -x。
// 車のパーキングセンサ表示と同じ直感（brief-onsite-fix F-1）。
import { ROBOT_HALF_M } from './mapColors.js'

export const RADAR_PX_PER_M = 60
export const RADAR_CX = 120
export const RADAR_CY = 120
const ROBOT_PX = ROBOT_HALF_M * RADAR_PX_PER_M

export function radarToSvg(x, y) {
  return [RADAR_CX - y * RADAR_PX_PER_M, RADAR_CY - x * RADAR_PX_PER_M]
}

// H1-4: 候補が外の輪（2 m）より遠いと viewBox の外に描かれて上下で見切れていた
// （教示（追従）S-12 で実機確認）。viewBox を「候補全部が見える最小の矩形」にする
// （基準の矩形＝従来の viewBox と、候補＋余裕（選択の輪・番号・信頼度のラベル分）。
// 候補が基準の中に収まるときは従来どおりで、モックアップとの一致を崩さない。
export const RADAR_CAND_MARGIN = 34

// 選択中ラベル（「対象」・「信頼度 nn」）の置き場所（#42）。正面の候補では信頼度が
// 機体マークの「前」と重なっていた。候補のまわり 10 か所を順に試し、「前」・機体・
// 他の候補・もう一方のラベルと重ならず、viewBox の中にも収まる所を選ぶ純関数。
// 文字の幅は fontSize×文字数で見積もる（日本語はほぼ正方形。実測より広めで安全側）。
export function radarTextBox(x, y, anchor, text, fontSize) {
  const w = fontSize * String(text).length
  const x1 = anchor === 'start' ? x : anchor === 'end' ? x - w : x - w / 2
  return { x1, y1: y - fontSize * 0.85, x2: x1 + w, y2: y + fontSize * 0.2 }
}

const LABEL_SLOTS = [
  { name: 'below', dx: 0, dy: 28, anchor: 'middle' },
  { name: 'right', dx: 19, dy: 4, anchor: 'start' },
  { name: 'left', dx: -19, dy: 4, anchor: 'end' },
  { name: 'above', dx: 0, dy: -18, anchor: 'middle' },
  { name: 'aboveRight', dx: 19, dy: -14, anchor: 'start' },
  { name: 'aboveLeft', dx: -19, dy: -14, anchor: 'end' },
  { name: 'belowRight', dx: 19, dy: 24, anchor: 'start' },
  { name: 'belowLeft', dx: -19, dy: 24, anchor: 'end' },
  { name: 'belowFar', dx: 0, dy: 36, anchor: 'middle' },
  { name: 'aboveFar', dx: 0, dy: -28, anchor: 'middle' },
]

function boxHits(a, b, pad = 2) {
  return a.x1 < b.x2 + pad && a.x2 > b.x1 - pad && a.y1 < b.y2 + pad && a.y2 > b.y1 - pad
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
    if (hit === 0 && !outside) return placed
  }
  return fallbackNoHit ?? fallback
}

// candidatesSvg: radarToSvg 済みの [[sx, sy], ...]。bounds: {minX,minY,maxX,maxY}。
// 返す {selected, confidence} は絶対座標（box 付き）。confidenceText が無ければ null。
export function radarLabelPlacements(candidatesSvg = [], selectedIndex = -1, { selectedText = '', confidenceText = null, bounds = null } = {}) {
  const sel = candidatesSvg[selectedIndex]
  if (!sel) return { selected: null, confidence: null }
  const [sx, sy] = sel
  const obstacles = [
    radarTextBox(RADAR_CX, RADAR_CY - 26, 'middle', '前', 11), // 「前」の文字
    { x1: RADAR_CX - ROBOT_PX, y1: RADAR_CY - ROBOT_PX, x2: RADAR_CX + ROBOT_PX, y2: RADAR_CY + ROBOT_PX }, // 機体（実寸）
    ...candidatesSvg.filter((_, i) => i !== selectedIndex)
      .map(([x, y]) => ({ x1: x - 12, y1: y - 12, x2: x + 12, y2: y + 12 })),
  ]
  const confidence = confidenceText != null
    ? placeOne(sx, sy, confidenceText, 9, ['below', 'right', 'left', 'above', 'belowRight', 'belowLeft', 'aboveRight', 'aboveLeft', 'belowFar', 'aboveFar'], obstacles, bounds)
    : null
  const selected = placeOne(
    sx, sy, selectedText, 11,
    ['above', 'below', 'right', 'left', 'aboveRight', 'aboveLeft', 'belowRight', 'belowLeft', 'aboveFar', 'belowFar'],
    confidence ? [...obstacles, confidence.box] : obstacles, bounds)
  return { selected, confidence }
}

export function radarViewBox(candidates = [], pad = 0) {
  let minX = -pad
  let minY = -pad
  let maxX = 240 + pad
  let maxY = 240 + pad
  for (const c of candidates ?? []) {
    const [sx, sy] = radarToSvg(c?.x ?? 0, c?.y ?? 0)
    minX = Math.min(minX, sx - RADAR_CAND_MARGIN)
    minY = Math.min(minY, sy - RADAR_CAND_MARGIN)
    maxX = Math.max(maxX, sx + RADAR_CAND_MARGIN)
    maxY = Math.max(maxY, sy + RADAR_CAND_MARGIN)
  }
  return `${minX} ${minY} ${maxX - minX} ${maxY - minY}`
}
