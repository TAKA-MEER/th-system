// parts/personView.js — 人を地図に出すときの見え方（D155）の純関数。
// 見えている範囲の外の人を指す端の三角と、始めに一度だけ機体のまわりへ寄せる扱い。
import { rotateViewPoint, worldToCanvas } from '../mapGeometry.js'

// map の (x, y) → OnsiteMap の SVG の viewBox の点（回した表示を含む）。
export function worldToViewBox(x, y, { info, view, rotDeg = 0, cx = 0, cy = 0 }) {
  return rotateViewPoint(...worldToCanvas(x, y, info, view), cx, cy, rotDeg)
}

// ── 端の三角 ───────────────────────────────────────────────
// 内側の長方形の周を、左上から時計回りに測った長さ s で表す。
function onEdge(rect, s) {
  const w = rect.x1 - rect.x0, h = rect.y1 - rect.y0
  let d = ((s % (2 * (w + h))) + 2 * (w + h)) % (2 * (w + h))
  if (d <= w) return [rect.x0 + d, rect.y0]
  d -= w
  if (d <= h) return [rect.x1, rect.y0 + d]
  d -= h
  if (d <= w) return [rect.x1 - d, rect.y1]
  return [rect.x0, rect.y1 - (d - w)]
}

// 中心から (px, py) へ向かう線が周と交わる所の s
function edgeParam(rect, px, py) {
  const w = rect.x1 - rect.x0, h = rect.y1 - rect.y0
  const mx = (rect.x0 + rect.x1) / 2, my = (rect.y0 + rect.y1) / 2
  const dx = px - mx, dy = py - my
  const k = 1 / Math.max(Math.abs(dx) / (w / 2), Math.abs(dy) / (h / 2))
  const x = mx + dx * k, y = my + dy * k
  if (Math.abs(y - rect.y0) < 1e-9) return x - rect.x0
  if (Math.abs(x - rect.x1) < 1e-9) return w + (y - rect.y0)
  if (Math.abs(y - rect.y1) < 1e-9) return w + h + (rect.x1 - x)
  return 2 * w + h + (rect.y1 - y)
}

// 見えている範囲の外の点に出す三角。items は [{ key, x, y }]（viewBox）、frame は { w, h }。
// inset は端から三角の中心までの余白 { l, r, t, b }、avoid はボタンの矩形
// [{ x, y, w, h }]、gap は三角どうしの中心の間隔（押せる大きさ）。
// 戻り値は外の点ぶんの [{ key, x, y, angleDeg }]（angleDeg は SVG の rotate。右が 0）。
export function offscreenMarkers(items, frame, { inset = {}, avoid = [], gap = 0 } = {}) {
  const rect = {
    x0: inset.l ?? 0, y0: inset.t ?? 0,
    x1: frame.w - (inset.r ?? 0), y1: frame.h - (inset.b ?? 0),
  }
  if (!(rect.x1 > rect.x0 && rect.y1 > rect.y0)) return []
  const per = 2 * (rect.x1 - rect.x0 + rect.y1 - rect.y0)
  const half = gap / 2
  const blocked = (x, y) => avoid.some((a) => (
    x > a.x - half && x < a.x + a.w + half && y > a.y - half && y < a.y + a.h + half))
  const out = []
  for (const it of items) {
    if (it.x >= rect.x0 && it.x <= rect.x1 && it.y >= rect.y0 && it.y <= rect.y1) continue
    const s0 = edgeParam(rect, it.x, it.y)
    const free = (s) => {
      const [x, y] = onEdge(rect, s)
      return !blocked(x, y) && out.every((m) => Math.hypot(m.x - x, m.y - y) >= gap - 1e-6)
    }
    let s = s0
    // 本来の所から近い順に、空いている所を探す。どこも空いていなければ本来の所
    for (let k = 0; k <= per / 2; k += 1) {
      if (free(s0 + k)) { s = s0 + k; break }
      if (free(s0 - k)) { s = s0 - k; break }
    }
    const [x, y] = onEdge(rect, s)
    out.push({ key: it.key, x, y, angleDeg: (Math.atan2(it.y - y, it.x - x) * 180) / Math.PI })
  }
  return out
}

// ── 始めに一度だけ寄せる ───────────────────────────────────
export const APPROACH_RADIUS_M = 3

// 機体が中央で、まわり APPROACH_RADIUS_M が枠に入るカメラ（mapExtent.js の { x, y, ppm }）。
export function approachCamera(robot, frame) {
  return { x: robot.x, y: robot.y, ppm: Math.min(frame.w, frame.h) / (2 * APPROACH_RADIUS_M) }
}

export const APPROACH_INIT = { active: false, saved: null, applied: false, done: false, mapKey: '' }

// 登録・呼び寄せの出入りと、機体の位置が届くたびに呼ぶ。
// input = { active, robot（地図の座標で分かるときだけ）, frame, manual, follow, mapKey }
// 戻り値 { state, set }。set は null か、画面がそのまま入れる { manual, follow }。
export function stepApproach(state, { active, robot, frame, manual, follow, mapKey = '' }) {
  if (!active) {
    if (!state.active) return { state, set: null }
    // 寄せたときだけ元へ戻す。地図を開き直したあとは、前の地図の見え方を戻さない
    const reopened = state.mapKey !== '' && mapKey !== '' && state.mapKey !== mapKey
    return { state: APPROACH_INIT, set: state.applied && !reopened ? state.saved : null }
  }
  let next = state.active ? state
    : { active: true, saved: { manual, follow }, applied: false, done: false, mapKey }
  if (!next.mapKey && mapKey) next = { ...next, mapKey }
  if (next.done || !robot || !frame) return { state: next, set: null }
  // 位置が届くのを待つ間に人が地図を動かしたら、寄せない
  if (manual !== next.saved.manual) return { state: { ...next, done: true }, set: null }
  return {
    state: { ...next, done: true, applied: true },
    set: { manual: approachCamera(robot, frame), follow: null },
  }
}
