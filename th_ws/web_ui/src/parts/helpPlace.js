// parts/helpPlace.js — ボタンの説明の置き場所と、相手へつなぐ線を決める（Spec-webui §3.3.6。D141）。
// DOM を見ない。座標はすべて #app の中の論理座標、矩形は { x, y, w, h }。測るのは parts/HelpLayer.jsx。
//
// 決め方: 置ける所を格子で全部ためし、いちばん安い所を選ぶ。
//   絶対に重ねない = hard（ヘッダ・右列・停止する・スティック・下端のボタン・相手自身）
//   なるべく重ねない = soft（ほかのボタン）。主表示の外と、相手から遠い所も高くする。
//   線と三角は hard とほかのボタンの上を通さない。すぐ隣に置けたら線の代わりに三角を出す。

export const HELP_GAP = 20 // 隣に置くときの、相手との間（三角の長さ）
const STEP = 16
const CLEAR = 6 // hard との間
const LINE_CLEAR = -3 // 線はボタンの縁（字の無い所）にだけかかってよい
const COST_SOFT = 320 // 重なったボタン 1 つ
const COST_FIELD = 40 // 重なった入力欄 1 つ（soft の field: true）
const COST_OUTSIDE = 260 // 主表示の外
const COST_CROSS = 5000 // 線が何かの上を通る 1 か所
const COST_BEND = 30
const TRI_HALF = 15 // 三角の底辺の半分
const TRI_MIN = 38 // 三角を出すのに要る、向かい合う辺の長さ

export const intersects = (a, b, pad = 0) =>
  a.x < b.x + b.w + pad && a.x + a.w > b.x - pad && a.y < b.y + b.h + pad && a.y + a.h > b.y - pad

const contains = (a, b) => b.x >= a.x && b.y >= a.y && b.x + b.w <= a.x + a.w && b.y + b.h <= a.y + a.h
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))

function distance(a, b) {
  const dx = Math.max(0, a.x - (b.x + b.w), b.x - (a.x + a.w))
  const dy = Math.max(0, a.y - (b.y + b.h), b.y - (a.y + a.h))
  return Math.hypot(dx, dy)
}

// 線分が矩形の中を通るか（Liang–Barsky）
export function segmentHits([x0, y0], [x1, y1], r, pad = 0) {
  const p = [x0 - x1, x1 - x0, y0 - y1, y1 - y0]
  const q = [x0 - (r.x - pad), r.x + r.w + pad - x0, y0 - (r.y - pad), r.y + r.h + pad - y0]
  let t0 = 0
  let t1 = 1
  for (let i = 0; i < 4; i += 1) {
    if (p[i] === 0) {
      if (q[i] <= 0) return false
    } else {
      const t = q[i] / p[i]
      if (p[i] < 0) t0 = Math.max(t0, t)
      else t1 = Math.min(t1, t)
      if (t0 >= t1) return false
    }
  }
  return true
}

// 隣に置けたときの三角（底辺が箱、頂点が相手）
function triangle(box, a) {
  const ox0 = Math.max(box.x, a.x)
  const ox1 = Math.min(box.x + box.w, a.x + a.w)
  const oy0 = Math.max(box.y, a.y)
  const oy1 = Math.min(box.y + box.h, a.y + a.h)
  if (ox1 - ox0 >= TRI_MIN) {
    const c = (ox0 + ox1) / 2
    if (a.y >= box.y + box.h) return [[c - TRI_HALF, box.y + box.h], [c + TRI_HALF, box.y + box.h], [c, a.y]]
    return [[c - TRI_HALF, box.y], [c + TRI_HALF, box.y], [c, a.y + a.h]]
  }
  if (oy1 - oy0 >= TRI_MIN) {
    const c = (oy0 + oy1) / 2
    if (a.x >= box.x + box.w) return [[box.x + box.w, c - TRI_HALF], [box.x + box.w, c + TRI_HALF], [a.x, c]]
    return [[box.x, c - TRI_HALF], [box.x, c + TRI_HALF], [a.x + a.w, c]]
  }
  return null
}

const SIDES = [[-1, 0], [1, 0], [0, -1], [0, 1]]
const STUBS = [0, 3, 6, 9, 14, 22, 34]
const ALONG = [0.5, 0.25, 0.75, 0.08, 0.92]

// 相手の辺から出て箱の辺に着く折れ線のうち、いちばん安いもの。
// 相手の辺から少し出て（ボタンの間の隙間へ）から、まっすぐ・横だけ・縦だけ・かぎ形で向かう。
function route(box, a, obstacles) {
  let best = null
  const consider = (pts) => {
    const path = pts.filter((p, i) => i === 0 || Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) > 0.5)
    if (path.length < 2) return
    let cost = COST_BEND * (path.length - 2)
    for (let i = 1; i < path.length; i += 1) cost += Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1])
    if (best && cost >= best.cost) return
    let crossings = 0
    for (let i = 1; i < path.length; i += 1) {
      for (const o of obstacles) if (segmentHits(path[i - 1], path[i], o, LINE_CLEAR)) crossings += 1
      // 自分の相手と箱の中へ戻らない
      if (i > 1 && segmentHits(path[i - 1], path[i], a, 0)) crossings += 1
      if (i < path.length - 1 && segmentHits(path[i - 1], path[i], box, 0)) crossings += 1
    }
    cost += crossings * COST_CROSS
    if (!best || cost < best.cost) best = { cost, crossings, points: path }
  }
  const inX = (x) => clamp(x, box.x + 12, box.x + box.w - 12)
  const inY = (y) => clamp(y, box.y + 12, box.y + box.h - 12)
  for (const [nx, ny] of SIDES) {
    for (const t of ALONG) {
      const s = nx !== 0
        ? [nx < 0 ? a.x : a.x + a.w, a.y + a.h * t]
        : [a.x + a.w * t, ny < 0 ? a.y : a.y + a.h]
      for (const d of STUBS) {
        const q = [s[0] + nx * d, s[1] + ny * d]
        const ex = q[0] < box.x ? box.x : q[0] > box.x + box.w ? box.x + box.w : null
        const ey = q[1] < box.y ? box.y : q[1] > box.y + box.h ? box.y + box.h : null
        // まっすぐ（斜めも）
        if (ex != null) consider([s, q, [ex, inY(q[1])]])
        if (ey != null) consider([s, q, [inX(q[0]), ey]])
        // かぎ形: 横へ行ってから縦、縦へ行ってから横
        if (ey != null) consider([s, q, [inX(q[0]), q[1]], [inX(q[0]), ey]])
        if (ex != null) consider([s, q, [q[0], inY(q[1])], [ex, inY(q[1])]])
        if (ex != null) {
          // 箱の手前まで横に行き、縦に合わせてから入る
          const near = ex === box.x ? ex - 12 : ex + 12
          consider([s, q, [near, q[1]], [near, inY(q[1])], [ex, inY(q[1])]])
        }
      }
    }
  }
  return best
}

/**
 * @returns {{ cost, x, y, inside, triangle: number[][]|null, line: number[][]|null, crossings }|null}
 *   置ける所が無ければ null（呼ぶ側が別の形をためす）
 */
export function placeHelp({ size, anchor, area, main, hard, soft }) {
  const spots = []
  const maxX = area.x + area.w - size.w
  const maxY = area.y + area.h - size.h
  if (maxX < area.x || maxY < area.y) return null
  const push = (x, y) => {
    const box = { x: clamp(x, area.x, maxX), y: clamp(y, area.y, maxY), w: size.w, h: size.h }
    if (hard.some((r) => intersects(box, r, CLEAR))) return
    const inside = intersects(box, anchor, HELP_GAP - 1)
    // 主表示いっぱいの相手（図など）は、外に置けないので中の隅に置く
    if (inside && !contains(anchor, box)) return
    const d = distance(box, anchor)
    let cost = d + soft.reduce((n, r) => n + (intersects(box, r, 2) ? (r.field ? COST_FIELD : COST_SOFT) : 0), 0)
    if (!contains(main, box)) cost += COST_OUTSIDE
    if (inside) {
      cost += 2000 + Math.min(
        Math.hypot(box.x - anchor.x, box.y - anchor.y),
        Math.hypot(anchor.x + anchor.w - box.x - box.w, box.y - anchor.y),
        Math.hypot(box.x - anchor.x, anchor.y + anchor.h - box.y - box.h),
        Math.hypot(anchor.x + anchor.w - box.x - box.w, anchor.y + anchor.h - box.y - box.h))
    }
    spots.push({ box, inside, d, cost })
  }
  const xs = [maxX, main.x, main.x + main.w - size.w, anchor.x - HELP_GAP - size.w, anchor.x + anchor.w + HELP_GAP,
    anchor.x, anchor.x + anchor.w - size.w, anchor.x + (anchor.w - size.w) / 2]
  const ys = [maxY, main.y, main.y + main.h - size.h, anchor.y - HELP_GAP - size.h, anchor.y + anchor.h + HELP_GAP,
    anchor.y, anchor.y + anchor.h - size.h, anchor.y + (anchor.h - size.h) / 2]
  for (let x = area.x; x <= maxX; x += STEP) xs.push(x)
  for (let y = area.y; y <= maxY; y += STEP) ys.push(y)
  for (const x of xs) for (const y of ys) push(x, y)
  spots.sort((a, b) => a.cost - b.cost)

  const obstacles = [...hard, ...soft].filter((r) => !contains(r, anchor))
  let best = null
  for (const spot of spots) {
    if (best && spot.cost >= best.cost) break
    let link = null
    let extra = 0
    if (!spot.inside) {
      const tri = spot.d <= HELP_GAP + 1 ? triangle(spot.box, anchor) : null
      if (tri) {
        // 三角も、ほかのボタンの上を通さない（底辺の中央から頂点まで）
        const from = [(tri[0][0] + tri[1][0]) / 2, (tri[0][1] + tri[1][1]) / 2]
        const crossings = obstacles.filter((o) => segmentHits(from, tri[2], o, LINE_CLEAR)).length
        extra = crossings * COST_CROSS
        link = { triangle: tri, line: null, crossings }
      }
      else {
        const r = route(spot.box, anchor, obstacles)
        if (!r) continue
        extra = r.cost - spot.d
        link = { triangle: null, line: r.points, crossings: r.crossings }
      }
    } else link = { triangle: null, line: null, crossings: 0 }
    const cost = spot.cost + extra
    if (!best || cost < best.cost) best = { cost, x: spot.box.x, y: spot.box.y, inside: spot.inside, ...link }
  }
  return best
}
