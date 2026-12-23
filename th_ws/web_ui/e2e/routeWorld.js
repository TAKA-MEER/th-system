// e2e/routeWorld.js — 経路の一覧・選んだ経路の地図・会場地図の試験で使う、機体の代役のデータ
// （取り決め: RouteInfo.preview_x/y・GetRoutePreview・MapPicture・VenueMapInfo・/route/trash）。
import { deflateSync } from 'node:zlib'

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
function crc32(buf) {
  let c = 0xffffffff
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const out = Buffer.alloc(body.length + 8)
  out.writeUInt32BE(data.length, 0)
  body.copy(out, 4)
  out.writeUInt32BE(crc32(body), body.length + 4)
  return out
}
// 8 bit グレースケールの PNG（base64。rosbridge が uint8[] を送る形）。at(x, y) は 0／128／255
export function grayPng(w, h, at) {
  const raw = Buffer.alloc((w + 1) * h)
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) raw[y * (w + 1) + 1 + x] = at(x, y)
  const head = Buffer.alloc(13)
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]).toString('base64')
}

// 見本（docs/plan/spec/img/route-list.html）の部屋。14 m × 9 m（y は上が +）で、まわり 1 m は分からない所
const WALLS = [[0.6, 0.6, 13.4, 0.6], [0.6, 8.4, 13.4, 8.4], [0.6, 0.6, 0.6, 8.4], [13.4, 0.6, 13.4, 8.4],
  [0.6, 2.9, 5.4, 2.9], [6.6, 2.9, 13.4, 2.9], [6.2, 5.6, 6.2, 8.4], [6.2, 2.9, 6.2, 4.4],
  [8.6, 4.8, 10.4, 4.8], [8.6, 6, 10.4, 6], [8.6, 4.8, 8.6, 6], [10.4, 4.8, 10.4, 6]]
export function roomPicture(res = 0.05) {
  const [w, h] = [Math.round(16 / res), Math.round(11 / res)]
  const near = (v, a, b) => v >= Math.min(a, b) - 0.07 && v <= Math.max(a, b) + 0.07
  const png = grayPng(w, h, (px, py) => {
    const x = (px + 0.5) * res - 1
    const y = (h - py - 0.5) * res - 1
    if (WALLS.some(([x0, y0, x1, y1]) => near(x, x0, x1) && near(y, y0, y1))) return 0
    return x > 0.6 && x < 13.4 && y > 0.6 && y < 8.4 ? 255 : 128
  })
  return { png, width: w, height: h, resolution: res, origin_x: -1, origin_y: -1 }
}
export const NO_PICTURE = { png: '', width: 0, height: 0, resolution: 0, origin_x: 0, origin_y: 0 }

// 折れ線を n 点に刻む
function along(corners, n) {
  const seg = corners.slice(1).map((c, i) => Math.hypot(c[0] - corners[i][0], c[1] - corners[i][1]))
  const total = seg.reduce((a, b) => a + b, 0)
  return Array.from({ length: n }, (_, k) => {
    let d = (total * k) / (n - 1)
    let i = 0
    while (i < seg.length - 1 && d > seg[i]) { d -= seg[i]; i += 1 }
    const t = Math.min(1, d / seg[i])
    return [0, 1].map((a) => corners[i][a] + (corners[i + 1][a] - corners[i][a]) * t)
  })
}
const SHAPES = {
  route_c2: [[2, 3.4], [2.3, 5.4], [3.6, 6.4], [5.3, 6.7]],
  route_r: [[1.2, 2], [4, 1.9], [8, 2.1], [12.4, 2]],
  route_20261216_171900: [[11.6, 2.6], [11.4, 5], [9.6, 6.8], [7.4, 6.8], [6.8, 4.6]],
  route_c: [[2, 3.6], [2.6, 5.6], [5, 6.2]],
  route_k: [[7.4, 3.8], [7.4, 7.4], [12.2, 7.4], [12.2, 3.8], [7.8, 3.6]],
}
// 端末の現地時刻 → builtin_interfaces/Time
export const stamp = (...ymdhm) => {
  const [y, m, ...rest] = ymdhm
  return { sec: Math.floor(new Date(y, m - 1, ...rest).getTime() / 1000), nanosec: 0 }
}
export function route(id, name, recorded_at, length_m, corners = SHAPES[id]) {
  const pts = corners ? along(corners, 40) : []
  return {
    id, name, generation: 1, length_m, point_count: 100, start_yaw: 0, recorded_at, has_picture: true,
    preview_x: pts.map((p) => p[0]), preview_y: pts.map((p) => p[1]),
  }
}
const YEAR = new Date().getFullYear()
// 機体は順を約束しない（並べ替えは画面）ので、わざと新しい順にしない
export const ROUTES = [
  { ...route('route_c', '試験ブロックC', stamp(YEAR - 1, 12, 16, 16, 30), 4.8), has_picture: false },
  route('route_c2', '試験ブロックC2', stamp(YEAR, 1, 21, 10, 42), 5.1),
  route('route_k', '会議室まわり', stamp(YEAR - 1, 12, 9, 9, 15), 18.2),
  route('route_20261216_171900', 'route_20261216_171900', stamp(YEAR - 1, 12, 16, 17, 19), 8.4),
  route('route_r', '廊下の往復', stamp(YEAR, 1, 18, 15, 7), 12.3),
]
export const byId = (id) => ROUTES.find((r) => r.id === id)

// /route/preview（サービス）の返事
export function previewReply(id, picture = roomPicture()) {
  const pts = along(SHAPES[id], 200)
  return { success: true, message: '', path_x: pts.map((p) => p[0]), path_y: pts.map((p) => p[1]), picture }
}
export const PREVIEWS = Object.fromEntries(
  ROUTES.map((r) => [r.id, previewReply(r.id, r.id === 'route_c' ? NO_PICTURE : undefined)]))

// 会場地図（/map_session/venue_map）とピン（/onsite/pins）
export function venueMap(over = {}) {
  return {
    exists: true, saved_at: stamp(YEAR, 1, 21, 11, 30), instance_id: 'map-1', pin_count: 6, view_rotation_deg: 0,
    picture: roomPicture(), ...over,
  }
}
const pin = (id, kind, x, y, yaw) => ({
  id, kind, name: '', pose: { position: { x, y, z: 0 }, orientation: { x: 0, y: 0, z: Math.sin(yaw / 2), w: Math.cos(yaw / 2) } },
})
export const VENUE_PINS = [
  pin('h', 'HOME', 2.8, 1.8, Math.PI / 2), pin('p1', 'PANEL', 3, 7.6, Math.PI / 2), pin('p2', 'PANEL', 8, 7.6, Math.PI / 2),
  pin('p3', 'PANEL', 12.4, 6.4, 0), pin('p4', 'PANEL', 12.2, 1.6, 0), pin('p5', 'PANEL', 8, 1.4, -Math.PI / 2),
]

// 機体の代役を付けて画面を開く。robot: { routes, trash, status, venue, pins, pinsMapId, mappingActive }。
// 削除・元に戻すは、機体と同じく一覧と /route/trash を配り直してから返事をする。
export async function openWithRobot(page, screen, state, robot = {}) {
  await page.addInitScript(({ screen: scr, state: st, r, previews }) => {
    window.__thTestState = st
    window.__thTestScreen = scr
    if (r.targets) window.__thTestPersonTargets = r.targets
    if (r.status) window.__thTestRouteStatus = r.status
    if (r.venue) window.__thTestVenueMap = r.venue
    if (r.pins) window.__thTestOnsitePins = r.pins
    if (r.pinsMapId) window.__thTestOnsitePinsMapId = r.pinsMapId
    if (r.mappingActive !== undefined) window.__thTestMappingActive = r.mappingActive
    if (!r.routes) return
    // 機体が持つ物なので、読み込み直しても残る
    const saved = JSON.parse(sessionStorage.getItem('robot') ?? 'null')
    let routes = saved?.routes ?? r.routes
    let trash = saved?.trash ?? r.trash ?? []
    window.__thTestRouteCatalog = routes
    window.__thTestRouteTrash = trash
    const publish = () => {
      sessionStorage.setItem('robot', JSON.stringify({ routes, trash }))
      window.__thSetTestRouteCatalog(routes)
      window.__thSetTestRouteTrash(trash)
    }
    window.__thTestDeleteRoute = (id) => {
      const gone = routes.find((x) => x.id === id)
      if (!gone) return { success: false, message: `その経路は存在しません: ${id}` }
      routes = routes.filter((x) => x !== gone)
      trash = [gone, ...trash]
      publish()
      return { success: true, message: '' }
    }
    window.__thTestRestoreRoute = (id) => {
      if (trash[0]?.id !== id) return { success: false, id: '', message: '元に戻す経路が変わりました' }
      const [back, ...rest] = trash
      trash = rest
      routes = [...routes, back]
      publish()
      return { success: true, id, message: '' }
    }
    window.__thTestRoutePreviewMap = (id) => previews[id] ?? { success: false, message: '' }
  }, { screen, state, r: robot, previews: robot.routes ? (robot.previews ?? PREVIEWS) : {} })
  await page.goto('/')
}
