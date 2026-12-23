// parts/routeList.js — 経路の一覧の並びと、行に出す日時・形（Spec-webui §3.6「経路の一覧の行」。D157）。
// 教示の入口（S-12・S-13）と教示再生（S-14）で共通。ROS も React も使わない純関数。
import { routeDisplayName, isUnnamedWithDate } from './routeDisplayName.js'

// builtin_interfaces/Time → ミリ秒。無い（古い経路は 0）・読めないときは null。
export function timeMs(t) {
  const sec = Number(t?.sec ?? t?.secs)
  if (!Number.isFinite(sec) || sec <= 0) return null
  const ns = Number(t.nanosec ?? t.nsecs ?? 0)
  return sec * 1000 + (Number.isFinite(ns) ? ns / 1e6 : 0)
}

// 新しく記録した順。日時が同じ・無いものは名前、名前も同じなら id で決める（日時の無いものは後ろ）。
export function sortRoutes(routes) {
  const name = (r) => String(routeDisplayName(r) ?? '')
  return [...(routes ?? [])].sort((a, b) => {
    const ta = timeMs(a.recorded_at) ?? -1
    const tb = timeMs(b.recorded_at) ?? -1
    if (ta !== tb) return tb - ta
    return name(a).localeCompare(name(b), 'ja', { numeric: true })
      || (String(a.id) < String(b.id) ? -1 : 1)
  })
}

// 「12/21 10:42」。今年でなければ「2025/12/21 10:42」。分からなければ ''。
export function dateText(t, now = new Date()) {
  const ms = timeMs(t)
  if (ms == null) return ''
  const d = new Date(ms)
  const year = d.getFullYear() === now.getFullYear() ? '' : `${d.getFullYear()}/`
  return `${year}${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`
}

// 行に出す日時。名前なしの経路は名前に日時が入っているので出さない。
export const routeDateText = (route, now) => (isUnnamedWithDate(route) ? '' : dateText(route?.recorded_at, now))

// x と y の並び（float32[] 2 本）→ [{x,y}]。長さが違う・2 点に満たない・数でないものは []。
export function pointsFromXY(xs, ys) {
  const n = xs?.length ?? 0
  if (n < 2 || n !== ys?.length) return []
  const pts = Array.from({ length: n }, (_, i) => ({ x: Number(xs[i]), y: Number(ys[i]) }))
  return pts.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)) ? pts : []
}

// 地図の画像が無い経路か（RouteInfo.has_picture）。値を送らない古い機体では「無い」と言わない
export const hasNoPicture = (route) => route?.has_picture === false

export const routeShape = (route) => pointsFromXY(route?.preview_x, route?.preview_y)

// 行の小さな絵。経路を w×h の枠の中央に、縦横同じ倍率で収める（上が +y。地図と同じ向き）。
export const THUMB = { w: 72, h: 60, pad: 10, minSpanM: 0.5 }
export function thumbPoints(pts, { w, h, pad, minSpanM } = THUMB) {
  if (!pts.length) return []
  const xs = pts.map((p) => p.x)
  const ys = pts.map((p) => p.y)
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
  const k = Math.min((w - 2 * pad) / Math.max(x1 - x0, minSpanM), (h - 2 * pad) / Math.max(y1 - y0, minSpanM))
  return pts.map((p) => [w / 2 + (p.x - (x0 + x1) / 2) * k, h / 2 - (p.y - (y0 + y1) / 2) * k])
}
