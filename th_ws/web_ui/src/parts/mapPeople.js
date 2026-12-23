// parts/mapPeople.js — 地図の上の人の印（MapPeople.jsx）の、大きさと置き場所の純関数。
// 座標と長さは画面の px（地図を拡大・縮小しても変えない）。
import { offscreenMarkers } from './personView.js'
import { PERSON_R, PERSON_NUM_GAP } from './personSize.js'

export const PERSON_SCALE = 1.6 // レーダーの印の単位 → 画面の px
export const PERSON_HIT_R = 30 // 押せる円の半径
const SEL_R = PERSON_R * PERSON_SCALE
const EDGE_INSET = 30 // 枠の端から三角の中心まで
export const PERSON_LABEL_PX = 17
const LABEL_GAP = 5

// people: [{ key, x, y, ... }]。見えている範囲（area）の外の人は edge: { deg, numAt } を付けて端に置く。
// 戻り値の並びは people と同じ
export function layoutPeople(people, { frame, area, avoid = [] }) {
  const inset = {
    l: area.x + EDGE_INSET, t: area.y + EDGE_INSET,
    r: frame.w - area.x - area.w + EDGE_INSET, b: frame.h - area.y - area.h + EDGE_INSET,
  }
  const gap = 2 * PERSON_HIT_R
  const mark = (blocks) => new Map(offscreenMarkers(people, frame, { inset, avoid: blocks, gap }).map((m) => [m.key, m]))
  let edges = mark(avoid)
  // 三角は、見えている人の丸にも重ねない（どちらを押したか分からなくなる）
  const seen = people.filter((p) => !edges.has(p.key))
  if (edges.size && seen.length) {
    edges = mark([...avoid, ...seen.map((p) => ({ x: p.x - PERSON_HIT_R, y: p.y - PERSON_HIT_R, w: gap, h: gap }))])
  }
  return people.map((p) => {
    const m = edges.get(p.key)
    if (!m) return { ...p, edge: null }
    const a = (m.angleDeg * Math.PI) / 180
    return { ...p, x: m.x, y: m.y, edge: { deg: m.angleDeg, numAt: [-Math.cos(a) * PERSON_NUM_GAP, -Math.sin(a) * PERSON_NUM_GAP] } }
  })
}

// 押した所の人。丸が重なっているときは、上に描いた方ではなく近い方
export function personAt(placed, [x, y]) {
  let best = null
  for (const p of placed) {
    const d = Math.hypot(p.x - x, p.y - y)
    if (d <= PERSON_HIT_R && (!best || d < best.d)) best = { p, d }
  }
  return best?.p ?? null
}

// 選んだ人に添える「対象」の置き場所（印の中心から。anchor は textAnchor）。右・左・上・下の順に、
// 枠の中で、ほかの人・ボタンに重ならない側。前回の側がまだ使えるなら変えない
export function labelSpot(sel, placed, { width, area, avoid = [], prev = null }) {
  const h = PERSON_LABEL_PX
  const num = sel.edge ? sel.edge.numAt.map((v) => v * PERSON_SCALE) : null
  const reach = (dx, dy) => Math.max(SEL_R, num ? num[0] * dx + num[1] * dy + 10 : 0) + LABEL_GAP
  const sides = {
    right: { x: reach(1, 0), y: -h / 2, anchor: 'start' },
    left: { x: -reach(-1, 0) - width, y: -h / 2, anchor: 'end' },
    above: { x: -width / 2, y: -reach(0, -1) - h, anchor: 'middle' },
    below: { x: -width / 2, y: reach(0, 1), anchor: 'middle' },
  }
  const fits = (s) => {
    const b = { x: sel.x + s.x, y: sel.y + s.y, w: width, h }
    if (b.x < area.x || b.y < area.y || b.x + b.w > area.x + area.w || b.y + b.h > area.y + area.h) return false
    if (avoid.some((a) => b.x < a.x + a.w && a.x < b.x + b.w && b.y < a.y + a.h && a.y < b.y + b.h)) return false
    return placed.every((p) => p === sel || Math.hypot(
      p.x - Math.min(Math.max(p.x, b.x), b.x + b.w), p.y - Math.min(Math.max(p.y, b.y), b.y + b.h)) >= SEL_R)
  }
  const order = ['right', 'left', 'above', 'below']
  const side = [prev, ...order].find((k) => k && fits(sides[k])) ?? 'right'
  const s = sides[side]
  return { side, anchor: s.anchor, x: { start: s.x, end: s.x + width, middle: 0 }[s.anchor], y: s.y + h * 0.82 }
}
