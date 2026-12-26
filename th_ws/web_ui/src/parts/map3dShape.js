// parts/map3dShape.js — 3D 地図の形と見え方（純関数。DetailedDesign-depthcamera.md §11）。
export const HEIGHT_MIN = 0.2
export const HEIGHT_MAX = 4
const WALL_H = 0.8
const SMALL_H = 0.25

const emptyShape = () => ({
  position: new Float32Array(0),
  normal: new Float32Array(0),
  color: new Float32Array(0),
  outward: new Float32Array(0),
  index: new Uint32Array(0),
})

function infoOf(mapData) {
  const info = mapData?.info
  const data = mapData?.data
  if (!info || !(Array.isArray(data) || ArrayBuffer.isView(data))) return null
  const { width, height } = info
  const resolution = Number(info.resolution)
  const x = Number(info.origin?.position?.x ?? 0)
  const y = Number(info.origin?.position?.y ?? 0)
  if (!(width > 0 && height > 0 && resolution > 0)) return null
  return { width, height, resolution, x, y, data }
}

export function wallFaces(mapData) {
  const map = infoOf(mapData)
  if (!map) return { position: new Float32Array(0), normal: new Float32Array(0) }
  const { width, height, resolution, x: originX, y: originY, data } = map
  const occ = (x, y) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return false
    const v = data[y * width + x]
    return v > 50 && v <= 100
  }
  const seen = new Uint8Array(width * height)
  const small = new Uint8Array(width * height)
  for (let i = 0; i < width * height; i += 1) {
    const x = i % width
    const y = Math.floor(i / width)
    if (seen[i] || !occ(x, y)) continue
    const part = [i]
    seen[i] = 1
    for (let k = 0; k < part.length; k += 1) {
      const px = part[k] % width
      const py = Math.floor(part[k] / width)
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = px + dx
          const ny = py + dy
          if (!occ(nx, ny)) continue
          const n = ny * width + nx
          if (seen[n]) continue
          seen[n] = 1
          part.push(n)
        }
      }
    }
    if (part.length < 20) for (const p of part) small[p] = 1
  }
  const pos = []
  const nor = []
  const quad = (a, b, c, d, n) => {
    pos.push(...a, ...b, ...c, ...a, ...c, ...d)
    for (let i = 0; i < 6; i += 1) nor.push(...n)
  }
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!occ(x, y)) continue
      const h = small[y * width + x] ? SMALL_H : WALL_H
      const x0 = originX + x * resolution
      const y0 = originY + y * resolution
      const x1 = x0 + resolution
      const y1 = y0 + resolution
      quad([x0, y0, h], [x1, y0, h], [x1, y1, h], [x0, y1, h], [0, 0, 1])
      if (!occ(x, y - 1)) quad([x0, y0, 0], [x1, y0, 0], [x1, y0, h], [x0, y0, h], [0, -1, 0])
      if (!occ(x, y + 1)) quad([x1, y1, 0], [x0, y1, 0], [x0, y1, h], [x1, y1, h], [0, 1, 0])
      if (!occ(x - 1, y)) quad([x0, y1, 0], [x0, y0, 0], [x0, y0, h], [x0, y1, h], [-1, 0, 0])
      if (!occ(x + 1, y)) quad([x1, y0, 0], [x1, y1, 0], [x1, y1, h], [x1, y0, h], [1, 0, 0])
    }
  }
  return { position: new Float32Array(pos), normal: new Float32Array(nor) }
}

const FACES = [
  [0, 0, 1, [0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1]],
  [0, -1, 0, [0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1]],
  [0, 1, 0, [1, 1, 0, 0, 1, 0, 0, 1, 1, 1, 1, 1]],
  [-1, 0, 0, [0, 1, 0, 0, 0, 0, 0, 0, 1, 0, 1, 1]],
  [1, 0, 0, [1, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1]],
]

// マスの番号（int16 × 3）を 1 つの数にする
const cellKey = (x, y, z) => (x + 32768) * 4294967296 + (y + 32768) * 65536 + z + 32768

// 見せる高さによらない下ごしらえ（隣の引き当て・外側の向き・色）
export function prepareVoxels(voxels, mapData) {
  const count = Number(voxels?.count) || 0
  const res = Number(voxels?.resolution) || 0.05
  if (count <= 0 || !voxels?.xyz || !voxels?.rgb) return null
  const P = voxels.xyz
  const C = voxels.rgb
  const map = infoOf(mapData)
  const freeAt = (x, y) => {
    if (!map) return false
    const i = Math.floor((x - map.x) / map.resolution)
    const j = Math.floor((y - map.y) / map.resolution)
    return i >= 0 && j >= 0 && i < map.width && j < map.height && map.data[j * map.width + i] === 0
  }
  const outwardAt = (x, y) => {
    let ox = 0
    let oy = 0
    let n = 0
    for (let k = 0; k < 16; k += 1) {
      const c = Math.cos((k * Math.PI) / 8)
      const s = Math.sin((k * Math.PI) / 8)
      if (!freeAt(x + 0.5 * c, y + 0.5 * s)) { ox += c; oy += s; n += 1 }
    }
    const d = Math.hypot(ox, oy)
    return n >= 6 && d > 2 ? [ox / d, oy / d] : [0, 0]
  }

  const at = new Map()
  const outs = new Float32Array(count * 2)
  const cols = new Float32Array(count * 3)
  for (let i = 0; i < count; i += 1) {
    const x = P[i * 3]
    const y = P[i * 3 + 1]
    const z = P[i * 3 + 2]
    at.set(cellKey(x, y, z), i)
    if (z >= 3) {
      const [ox, oy] = outwardAt((x + 0.5) * res, (y + 0.5) * res)
      outs[i * 2] = ox
      outs[i * 2 + 1] = oy
    }
    const r = C[i * 3]
    const g = C[i * 3 + 1]
    const b = C[i * 3 + 2]
    const l = 0.299 * r + 0.587 * g + 0.114 * b
    const f = (v) => (40 + 0.84 * (l + 0.55 * (v - l))) / 255
    cols[i * 3] = f(r)
    cols[i * 3 + 1] = f(g)
    cols[i * 3 + 2] = f(b)
  }
  return { count, res, P, at, outs, cols }
}

// 外から見える面だけの形。cut [m] より上は作らない
export function facesBelow(prepared, cut = Infinity) {
  if (!prepared) return emptyShape()
  const { count, res, P, at, outs, cols } = prepared
  const limit = Number.isFinite(cut) ? Math.round(cut / res) : Infinity
  const pos = []
  const nor = []
  const col = []
  const out = []
  const idx = []
  for (let i = 0; i < count; i += 1) {
    const x = P[i * 3]
    const y = P[i * 3 + 1]
    const z = P[i * 3 + 2]
    if (z >= limit) continue
    for (const [dx, dy, dz, q] of FACES) {
      const n = at.get(cellKey(x + dx, y + dy, z + dz))
      if (n !== undefined && z + dz < limit
        && outs[n * 2] === outs[i * 2] && outs[n * 2 + 1] === outs[i * 2 + 1]) continue
      const v = pos.length / 3
      for (let k = 0; k < 12; k += 3) {
        pos.push((x + q[k]) * res, (y + q[k + 1]) * res, (z + q[k + 2]) * res)
        nor.push(dx, dy, dz)
        col.push(cols[i * 3], cols[i * 3 + 1], cols[i * 3 + 2])
        out.push(outs[i * 2], outs[i * 2 + 1])
      }
      idx.push(v, v + 1, v + 2, v, v + 2, v + 3)
    }
  }
  return {
    position: new Float32Array(pos),
    normal: new Float32Array(nor),
    color: new Float32Array(col),
    outward: new Float32Array(out),
    index: new Uint32Array(idx),
  }
}

export const voxelFaces = (voxels, mapData, cut) => facesBelow(prepareVoxels(voxels, mapData), cut)

export function startView({ x, y, ppm, rotDeg = 0 }) {
  return {
    cx: x,
    cy: y,
    ppm,
    az: -0.6 + (rotDeg * Math.PI) / 180,
    el: 0.85,
  }
}

export function projectPoint(view, w, h, x, y, z = 0) {
  const { az, el, cx, cy, ppm } = view
  const ca = Math.cos(az)
  const sa = Math.sin(az)
  const ce = Math.cos(el)
  const se = Math.sin(el)
  const dx = x - cx
  const dy = y - cy
  const sx = w / 2 + ppm * (dx * ca + dy * sa)
  const sy = h / 2 - ppm * (-dx * se * sa + dy * se * ca + z * ce)
  return [sx, sy]
}

export function turnView(view, dx, dy) {
  return {
    ...view,
    az: view.az - dx * 0.008,
    el: Math.min(1.5, Math.max(0.3, view.el + dy * 0.006)),
  }
}

export function panView(view, dx, dy) {
  const { az, el, ppm } = view
  const ca = Math.cos(az)
  const sa = Math.sin(az)
  const u = -dx / ppm
  const v = dy / (ppm * Math.sin(el))
  return {
    ...view,
    cx: view.cx + u * ca - v * sa,
    cy: view.cy + u * sa + v * ca,
  }
}

export function zoomView(view, factor) {
  return {
    ...view,
    ppm: Math.min(1000, Math.max(2, view.ppm * factor)),
  }
}

// 点（床の上の [x, y]）と、その上の壁の高さまでが、枠の余白 inset の内側に入る見え方（「全体表示」）
export function fitView(points, w, h, { rotDeg = 0, inset = { l: 0, r: 0, t: 0, b: 0 }, maxPpm = Infinity } = {}) {
  const unit = startView({ x: 0, y: 0, ppm: 1, rotDeg })
  const seen = points.flatMap(([x, y]) => [0, WALL_H].map((z) => projectPoint(unit, 0, 0, x, y, z)))
  if (!seen.length) return null
  const [xs, ys] = [seen.map((p) => p[0]), seen.map((p) => p[1])]
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
  const [iw, ih] = [Math.max(1, w - inset.l - inset.r), Math.max(1, h - inset.t - inset.b)]
  const ppm = Math.min(iw / Math.max(x1 - x0, 1e-6), ih / Math.max(y1 - y0, 1e-6), maxPpm)
  const toX = inset.l + iw / 2 - w / 2
  const toY = inset.t + ih / 2 - h / 2
  return panView({ ...unit, ppm }, toX - (ppm * (x0 + x1)) / 2, toY - (ppm * (y0 + y1)) / 2)
}
