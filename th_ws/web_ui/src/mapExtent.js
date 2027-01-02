// mapExtent.js — 地図の「全体表示」の範囲と見え方（Spec-webui.md §6.1「地図の大きさ」・D129）。
//
// ふだんは地図データの全部ではなく「機体を使う所」を枠いっぱいに出す。ここは純関数だけ。
//
// 座標は 3 つ。
//   map 座標 [m]     ピン・機体・経路。
//   画面の向き [m]   地図の原点の向きと表示の回転を掛けたあと（u は右、v は下）。
//                    外接矩形・余白・枠への収めはこの座標で考える。
//   viewBox          OnsiteMap の SVG の座標。
// 見え方は「カメラ」{ x, y, ppm } で持つ。(x, y) は枠の中央に来る map 座標、ppm は
// 1 m が viewBox の何単位か。地図の更新で格子の大きさや原点が変わっても動かない。
import {
  quatToYaw, rotateViewPoint, computeMapView, worldToCanvas, canvasToWorld,
} from './mapGeometry.js'

// ── 会場の地図で見て決め直す値（仮）──────────────────────────────
export const EXTENT_MARGIN_RATIO = 0.2 // 使う所の長いほうの辺に対する、四方の余白
export const EXTENT_KNOWN_FRACTION = 0.5 // 余白の線がこの割合以上見えていれば数える
export const EXTENT_MIN_RADIUS_M = 3 // 使う所が狭いときに出す、機体のまわりの広さ

// 指で拡大できる限り: 枠の短い辺に映る広さ [m]（地図の広さによらない）。
export const ZOOM_IN_MIN_SPAN_M = 1
// 印と名前が枠の端で切れないための内側の余白 [CSS px]。
export const MARK_INSET_PX = { l: 44, r: 44, t: 24, b: 36 }
// 使う所が端からこの距離 [CSS px] より近くなったら広げる。
export const EDGE_GUARD_PX = 14
// 広げるときに持たせる余裕（いま見えている長いほうの辺に対する割合）。
export const EXPAND_HEADROOM = 0.15
// 既知の判定で線を取る数の上限（大きな地図でも重くしない）。
const SCAN_STEPS = 400

function originOf(info) {
  const yaw = quatToYaw(info.origin.orientation)
  return { x: info.origin.position.x, y: info.origin.position.y, cos: Math.cos(yaw), sin: Math.sin(yaw) }
}

export function orientedFromWorld(info, rotDeg, x, y) {
  const o = originOf(info)
  const dx = x - o.x, dy = y - o.y
  return rotateViewPoint(dx * o.cos + dy * o.sin, dx * o.sin - dy * o.cos, 0, 0, rotDeg)
}

export function worldFromOriented(info, rotDeg, u, v) {
  const o = originOf(info)
  const [gx, sy] = rotateViewPoint(u, v, 0, 0, -rotDeg)
  const gy = -sy
  return [o.x + gx * o.cos - gy * o.sin, o.y + gx * o.sin + gy * o.cos]
}

export function boundsOf(points) {
  if (!points.length) return null
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const [x, y] of points) {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y)
    x1 = Math.max(x1, x); y1 = Math.max(y1, y)
  }
  return { x0, y0, x1, y1 }
}

const union = (a, b) => ({
  x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0),
  x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1),
})

// 地図データ全体の外接矩形（画面の向き）。
export function gridBounds(info, rotDeg) {
  const o = originOf(info)
  const w = info.width * info.resolution, h = info.height * info.resolution
  return boundsOf([[0, 0], [w, 0], [0, h], [w, h]].map(([gx, gy]) =>
    rotateViewPoint(gx, -gy, 0, 0, rotDeg)))
}

// 見えている所（未知 -1 でないマス）の外接矩形（画面の向き）。無ければ null。
function knownBounds(info, data, rotDeg) {
  const { width, height, resolution: res } = info
  const corners = []
  for (let row = 0; row < height; row += 1) {
    let first = -1, last = -1
    for (let col = 0; col < width; col += 1) {
      if (data[row * width + col] === -1) continue
      if (first < 0) first = col
      last = col
    }
    if (first < 0) continue
    for (const gx of [first, last + 1]) {
      for (const gy of [row, row + 1]) {
        corners.push(rotateViewPoint(gx * res, -gy * res, 0, 0, rotDeg))
      }
    }
  }
  return boundsOf(corners)
}

// 使う所の矩形 core から四方に余白を足した pad を、見えている所までで切る。
function cutToKnown(info, data, rotDeg, core, pad) {
  const { width, height, resolution: res } = info
  const [ax, ay] = rotateViewPoint(1, 0, 0, 0, -rotDeg)
  const [bx, by] = rotateViewPoint(0, 1, 0, 0, -rotDeg)
  const known = (u, v) => {
    const col = Math.floor((u * ax + v * bx) / res)
    const row = Math.floor(-(u * ay + v * by) / res)
    return col >= 0 && row >= 0 && col < width && row < height && data[row * width + col] !== -1
  }
  const step = Math.max(res, Math.max(pad.x1 - pad.x0, pad.y1 - pad.y0) / SCAN_STEPS)
  // その側の線（幅 [from, to]）のうち見えている割合が足りる、いちばん外の位置
  const limit = (start, end, from, to, at) => {
    const dir = end >= start ? 1 : -1
    const n = Math.ceil(Math.abs(end - start) / step - 1e-9)
    const m = Math.max(1, Math.round((to - from) / step))
    let best = start
    for (let i = 0; i < n; i += 1) {
      const line = start + dir * step * (i + 0.5)
      let hit = 0
      for (let j = 0; j < m; j += 1) if (at(line, from + ((to - from) * (j + 0.5)) / m)) hit += 1
      if (hit >= m * EXTENT_KNOWN_FRACTION) {
        best = dir > 0 ? Math.min(end, start + step * (i + 1)) : Math.max(end, start - step * (i + 1))
      }
    }
    return best
  }
  let r = pad
  // 2 回通す: 上下を切ったあとの幅で左右を測り直す（壁の外の余白で割合が薄まらないように）
  for (let pass = 0; pass < 2; pass += 1) {
    r = {
      x0: limit(core.x0, pad.x0, r.y0, r.y1, (u, v) => known(u, v)),
      x1: limit(core.x1, pad.x1, r.y0, r.y1, (u, v) => known(u, v)),
      y0: limit(core.y0, pad.y0, r.x0, r.x1, (v, u) => known(u, v)),
      y1: limit(core.y1, pad.y1, r.x0, r.x1, (v, u) => known(u, v)),
    }
  }
  return r
}

// 出す範囲（画面の向き）。points は使う所（map 座標 [{x,y}]）、robot は機体（無ければ null）。
// 戻り値 { rect, core }。core は切れてはいけない所（使う所そのもの）。
export function extentRect({ mapData, points, robot = null, rotDeg = 0 }) {
  const { info, data } = mapData
  const core = boundsOf(points.map((p) => orientedFromWorld(info, rotDeg, p.x, p.y)))
  if (!core) {
    const all = knownBounds(info, data, rotDeg) ?? gridBounds(info, rotDeg)
    return { rect: all, core: null }
  }
  const m = EXTENT_MARGIN_RATIO * Math.max(core.x1 - core.x0, core.y1 - core.y0)
  const pad = { x0: core.x0 - m, y0: core.y0 - m, x1: core.x1 + m, y1: core.y1 + m }
  let rect = cutToKnown(info, data, rotDeg, core, pad)
  const min = 2 * EXTENT_MIN_RADIUS_M
  if (rect.x1 - rect.x0 < min || rect.y1 - rect.y0 < min) {
    const [u, v] = robot
      ? orientedFromWorld(info, rotDeg, robot.x, robot.y)
      : [(core.x0 + core.x1) / 2, (core.y0 + core.y1) / 2]
    const R = EXTENT_MIN_RADIUS_M
    rect = union(rect, { x0: u - R, y0: v - R, x1: u + R, y1: v + R })
  }
  return { rect, core }
}

// rect のうち地図ができている所（使う所 core は必ず含める）
function shownRange(info, data, rotDeg, rect, core) {
  const known = knownBounds(info, data, rotDeg)
  if (!known) return rect
  const cut = {
    x0: Math.max(rect.x0, known.x0), y0: Math.max(rect.y0, known.y0),
    x1: Math.min(rect.x1, known.x1), y1: Math.min(rect.y1, known.y1),
  }
  if (!(cut.x1 > cut.x0 && cut.y1 > cut.y0)) return rect
  return core ? union(cut, core) : cut
}

const clamp = (v, lo, hi) => (lo > hi ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, v)))

// 範囲を枠 { w, h }（viewBox）に収めるカメラ。k は viewBox の 1 単位が何 CSS px か。
// marks は印と名前を出す点（map 座標）、avoid は枠に重ねたボタンの矩形（viewBox）。
// clearRange なら、印だけでなく出す範囲そのものもボタンの下に入れない（その分縮める）。
export function fitCamera({
  mapData, points, robot = null, rotDeg = 0, frame, k = 1, marks = [], avoid = [], clearRange = false,
}) {
  const { info } = mapData
  const { rect, core } = extentRect({ mapData, points, robot, rotDeg })
  const maxPpm = Math.min(frame.w, frame.h) / ZOOM_IN_MIN_SPAN_M
  const at = marks.map((p) => orientedFromWorld(info, rotDeg, p.x, p.y))
  // 余白 ins のときのカメラ（画面の向き）
  const place = (ins, clear) => {
    if (clear) return placeClear(ins, clear)
    const innerW = Math.max(frame.w * 0.2, frame.w - ins.l - ins.r)
    const innerH = Math.max(frame.h * 0.2, frame.h - ins.t - ins.b)
    const ppm = Math.min(
      maxPpm,
      frame.w / (rect.x1 - rect.x0), frame.h / (rect.y1 - rect.y0),
      core && core.x1 > core.x0 ? innerW / (core.x1 - core.x0) : Infinity,
      core && core.y1 > core.y0 ? innerH / (core.y1 - core.y0) : Infinity,
    )
    let u = (rect.x0 + rect.x1) / 2
    let v = (rect.y0 + rect.y1) / 2
    if (core) {
      u = clamp(u, core.x1 - (frame.w / 2 - ins.r) / ppm, core.x0 + (frame.w / 2 - ins.l) / ppm)
      v = clamp(v, core.y1 - (frame.h / 2 - ins.b) / ppm, core.y0 + (frame.h / 2 - ins.t) / ppm)
    }
    return { u, v, ppm }
  }
  // ボタンの下に入れない範囲。地図ができている所の外（何も無い所）は隠れてもよい
  const shown = clearRange ? shownRange(info, mapData.data, rotDeg, rect, core) : rect
  // 出す範囲は clear、使う所は ins の内側に入る、いちばん大きいカメラ
  const placeClear = (ins, clear) => {
    const boxes = core ? [[shown, clear], [core, ins]] : [[shown, clear]]
    let ppm = Math.min(maxPpm, frame.w / (rect.x1 - rect.x0), frame.h / (rect.y1 - rect.y0))
    for (const [a, i] of boxes) {
      for (const [b, j] of boxes) {
        const w = a.x1 - b.x0, h = a.y1 - b.y0
        if (w > 0) ppm = Math.min(ppm, Math.max(frame.w * 0.2, frame.w - i.r - j.l) / w)
        if (h > 0) ppm = Math.min(ppm, Math.max(frame.h * 0.2, frame.h - i.b - j.t) / h)
      }
    }
    const axis = (lo, hi, size, near, far) => clamp(
      (shown[lo] + shown[hi]) / 2 + (clear[far] - clear[near]) / 2 / ppm,
      Math.max(...boxes.map(([b, i]) => b[hi] - (size / 2 - i[far]) / ppm)),
      Math.min(...boxes.map(([b, i]) => b[lo] + (size / 2 - i[near]) / ppm)),
    )
    return { u: axis('x0', 'x1', frame.w, 'l', 'r'), v: axis('y0', 'y1', frame.h, 't', 'b'), ppm }
  }
  const m = {
    l: MARK_INSET_PX.l / k, r: MARK_INSET_PX.r / k, t: MARK_INSET_PX.t / k, b: MARK_INSET_PX.b / k,
  }
  // 印や名前がボタンの下に入るなら、余白を広げて取り直す。上下と左右のうち大きく出せる方
  const hitOf = (cam) => {
    for (const [mu, mv] of at) {
      const x = frame.w / 2 + (mu - cam.u) * cam.ppm, y = frame.h / 2 + (mv - cam.v) * cam.ppm
      for (const a of avoid) {
        if (x + m.r <= a.x + 1e-6 || x - m.l >= a.x + a.w - 1e-6) continue
        if (y + m.b <= a.y + 1e-6 || y - m.t >= a.y + a.h - 1e-6) continue
        return a
      }
    }
    return null
  }
  const fits = (i) => i.l + i.r < frame.w * 0.8 && i.t + i.b < frame.h * 0.8
  // 印や名前がボタンの下に入らなくなるまで、余白を広げて取り直したカメラ
  const settle = (clear) => {
    let ins = { ...m }
    let cam = place(ins, clear)
    for (let pass = 0; pass < 6; pass += 1) {
      const a = hitOf(cam)
      if (!a) break
      const vertical = a.y + a.h / 2 > frame.h / 2
        ? { ...ins, b: Math.max(ins.b, frame.h - a.y + m.b) }
        : { ...ins, t: Math.max(ins.t, a.y + a.h + m.t) }
      const sideways = a.x + a.w / 2 > frame.w / 2
        ? { ...ins, r: Math.max(ins.r, frame.w - a.x + m.r) }
        : { ...ins, l: Math.max(ins.l, a.x + a.w + m.l) }
      ins = fits(sideways) && place(sideways, clear).ppm > place(vertical, clear).ppm ? sideways : vertical
      cam = place(ins, clear)
    }
    return cam
  }
  let cam = null
  if (clearRange) {
    // ボタンごとに上下と左右のどちらへよけるかを全部試し、いちばん大きく出せるものを選ぶ。
    // 大きさがほぼ同じ（5% 以内）なら、枠の中央に近い方
    let options = [{ l: 0, r: 0, t: 0, b: 0 }]
    for (const a of avoid) {
      options = options.flatMap((i) => [
        a.y + a.h / 2 > frame.h / 2
          ? { ...i, b: Math.max(i.b, frame.h - a.y) } : { ...i, t: Math.max(i.t, a.y + a.h) },
        a.x + a.w / 2 > frame.w / 2
          ? { ...i, r: Math.max(i.r, frame.w - a.x) } : { ...i, l: Math.max(i.l, a.x + a.w) },
      ])
    }
    const offCentre = (c) => Math.hypot(
      ((shown.x0 + shown.x1) / 2 - c.u) * c.ppm, ((shown.y0 + shown.y1) / 2 - c.v) * c.ppm)
    const cams = options.filter(fits).map(settle)
    const best = Math.max(...cams.map((c) => c.ppm))
    cam = cams.filter((c) => c.ppm >= best * 0.95).sort((a, b) => offCentre(a) - offCentre(b))[0]
  }
  cam ??= settle(null)
  const [x, y] = worldFromOriented(info, rotDeg, cam.u, cam.v)
  return { x, y, ppm: cam.ppm }
}

// 使う所が枠の外へ出そうなときだけ、いま見えている所を保ったまま広げる。
// 出そうでなければ cam をそのまま返す。狭める方向には変えない。
export function expandCamera({ cam, mapData, points, rotDeg = 0, frame, k = 1 }) {
  const { info } = mapData
  const [cu, cv] = orientedFromWorld(info, rotDeg, cam.x, cam.y)
  const hw = frame.w / 2 / cam.ppm, hh = frame.h / 2 / cam.ppm
  const guard = EDGE_GUARD_PX / k / cam.ppm
  const all = points.map((p) => orientedFromWorld(info, rotDeg, p.x, p.y))
  const out = all.filter(([u, v]) => Math.abs(u - cu) > hw - guard || Math.abs(v - cv) > hh - guard)
  if (!out.length) return cam
  const grow = (b, m) => ({ x0: b.x0 - m, y0: b.y0 - m, x1: b.x1 + m, y1: b.y1 + m })
  const room = EXPAND_HEADROOM * 2 * Math.max(hw, hh)
  let r = union({ x0: cu - hw, y0: cv - hh, x1: cu + hw, y1: cv + hh }, grow(boundsOf(out), room))
  const fitPpm = () => Math.min(cam.ppm, frame.w / (r.x1 - r.x0), frame.h / (r.y1 - r.y0))
  // 縮めると、いま端から離れている点も画面の上では端に寄る。全部が端から離れるまで広げる
  for (let i = 0; i < 2; i += 1) {
    r = union(r, grow(boundsOf(all), (2 * EDGE_GUARD_PX) / k / fitPpm()))
  }
  const [x, y] = worldFromOriented(info, rotDeg, (r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2)
  return { x, y, ppm: fitPpm() }
}

// 画面の上で (dx, dy)（viewBox の単位）だけ地図を動かしたカメラ。
export function panCamera(info, rotDeg, cam, dx, dy) {
  const [u, v] = orientedFromWorld(info, rotDeg, cam.x, cam.y)
  const [x, y] = worldFromOriented(info, rotDeg, u - dx / cam.ppm, v - dy / cam.ppm)
  return { x, y, ppm: cam.ppm }
}

// 拡大の倍率を factor 倍する。下限は floorPpm（地図の全部が入る所）、上限は広さで決める。
export function zoomCamera(cam, factor, frame, floorPpm) {
  const lo = Math.min(floorPpm, cam.ppm)
  const hi = Math.max(Math.min(frame.w, frame.h) / ZOOM_IN_MIN_SPAN_M, cam.ppm)
  return { ...cam, ppm: Math.min(hi, Math.max(lo, cam.ppm * factor)) }
}

// 地図の全部が入る ppm。
export function wholeMapPpm(info, rotDeg, frame) {
  const b = gridBounds(info, rotDeg)
  return Math.min(frame.w / (b.x1 - b.x0), frame.h / (b.y1 - b.y0))
}

// カメラ ⇄ onsiteMapTransform / jogFollowView の { zoom, pan }（insetPx 0）。
export function cameraToView(info, frame, cam) {
  const fit = computeMapView(info, frame.w, frame.h)
  const zoom = (cam.ppm * info.resolution) / fit.scale
  const [px, py] = worldToCanvas(cam.x, cam.y, info, computeMapView(info, frame.w, frame.h, { zoom }))
  return { zoom, pan: { x: frame.w / 2 - px, y: frame.h / 2 - py } }
}

export function viewToCamera(info, frame, view) {
  const mv = computeMapView(info, frame.w, frame.h,
    { zoom: view.zoom, panX: view.pan.x, panY: view.pan.y })
  const [x, y] = canvasToWorld(frame.w / 2, frame.h / 2, info, mv)
  return { x, y, ppm: mv.scale / info.resolution }
}

// ── 機体が走った所（試験準備）───────────────────────────────────
// 凸包だけ持つ（外接矩形を回した地図でも正しく取れて、量も増えない）。
const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

export function convexHull(points) {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  if (p.length < 3) return p
  const half = (list) => {
    const h = []
    for (const q of list) {
      while (h.length >= 2 && cross(h[h.length - 2], h[h.length - 1], q) <= 0) h.pop()
      h.push(q)
    }
    h.pop()
    return h
  }
  return [...half(p), ...half([...p].reverse())]
}

// 走った所に 1 点を足す。ほぼ同じ点・内側の点なら同じ配列を返す。
export function addToTrail(hull, x, y, minStepM = 0.2) {
  if (hull.some(([a, b]) => Math.hypot(a - x, b - y) < minStepM)) return hull
  const next = convexHull([...hull, [x, y]])
  return next.some(([a, b]) => a === x && b === y) ? next : hull
}
