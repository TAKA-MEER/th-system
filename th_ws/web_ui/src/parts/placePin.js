// parts/placePin.js — 地図に仮のピンを置いて直す登録（D152・D153。Spec-onsite §3.7、
// Spec-webui §3.10）の計算。React を持たない純関数だけ。
//
// 壁の判定（距離・壁の上）は機体の th_onsite/pin_clearance_core.py と同じ答えに
// なるように写してある（test/unit/place-pin.test.js が Python の答えと突き合わせる）。
// しきい値は画面に持たない。機体の pin_registrar のパラメータを
// ros/usePinRegistrarParams.js で読み、params として渡す。
//
// 座標は map frame [m]、向きは map の yaw [rad]（反時計回りが正）。
import {
  canvasToWorld, quatToYaw, unrotateViewPoint, panelOrderOf,
} from '../mapGeometry.js'

// ── 地図のマス ─────────────────────────────────────────────
// 機体は origin の回転を見ないので、ここでも見ない（slam_toolbox の地図は回転 0）。
function mapOk(map) {
  const i = map?.info
  return !!(i && map.data && map.data.length > 0 && i.width > 0 && i.height > 0 && i.resolution > 0)
}

// cbor の読み方によって -1（未知）が 255 で来ても占有と読まない（占有は 100 まで）。
const occupied = (v, threshold) => v >= threshold && v <= 100

// pin_clearance_core.nearest_lethal_distance と同じ（マス中心まで・四角い窓）。
export function nearestLethalDistance(map, x, y, searchRadiusM, lethalThreshold) {
  if (!mapOk(map)) return Infinity
  const { width, height, resolution, origin } = map.info
  const ox = origin.position.x, oy = origin.position.y
  const cx = Math.trunc((x - ox) / resolution) // Python の int() は 0 方向へ切り捨て
  const cy = Math.trunc((y - oy) / resolution)
  const span = Math.ceil(searchRadiusM / resolution)
  let best = Infinity
  for (let j = Math.max(0, cy - span); j <= Math.min(height - 1, cy + span); j += 1) {
    for (let i = Math.max(0, cx - span); i <= Math.min(width - 1, cx + span); i += 1) {
      if (!occupied(map.data[j * width + i], lethalThreshold)) continue
      const d = (ox + (i + 0.5) * resolution - x) ** 2 + (oy + (j + 0.5) * resolution - y) ** 2
      if (d < best) best = d
    }
  }
  return Math.sqrt(best)
}

// pin_clearance_core.cell_occupied と同じ（地図の外・地図なしは false）。
export function cellOccupied(map, x, y, lethalThreshold) {
  if (!mapOk(map) || lethalThreshold == null) return false
  const { width, height, resolution, origin } = map.info
  const cx = Math.trunc((x - origin.position.x) / resolution)
  const cy = Math.trunc((y - origin.position.y) / resolution)
  if (cx < 0 || cx >= width || cy < 0 || cy >= height) return false
  return occupied(map.data[cy * width + cx], lethalThreshold)
}

// ── 壁に近すぎるか ─────────────────────────────────────────
export function minClearanceFor(kind, params) {
  return (kind === 'PANEL' ? params?.minClearancePanelM : params?.minClearanceHomeM) ?? null
}

// { near, nearestM, minM }。地図かしきい値が読めていない間は near=false。
export function clearanceState(map, x, y, kind, params) {
  const minM = minClearanceFor(kind, params)
  const { lethalThreshold, searchRadiusM } = params ?? {}
  if (minM == null || lethalThreshold == null || searchRadiusM == null || !mapOk(map)) {
    return { near: false, nearestM: null, minM }
  }
  const nearestM = nearestLethalDistance(map, x, y, searchRadiusM, lethalThreshold)
  return { near: !(nearestM >= minM), nearestM, minM }
}

// ── 一番近い壁の向き（D153）──────────────────────────────────
// 「近くに壁がある」の半径は、機体が壁の近さを探す半径（pin_clearance_search_r_m）
// を使う。2 つのしきい値より大きく、機体にとっての「近く」と同じになるため。
//
// 一番近いマス 1 つの向きはマス目のせいで震えるので、各マスの四角の中で一番
// 近い点を取り、最短距離 + この幅までのマスを近いほど重くして足し合わせる
// （重みは幅の端で 0 になるので、動かしても向きが跳ばない）。
const WALL_BAND_CELLS = 4
// 足し合わせた向きの長さがこれ未満＝反対側の壁がほぼ同じ距離（通路の中央など）。
const AMBIGUOUS_RATIO = 0.5

// 向き [rad]。半径内に壁が無ければ null。prevYaw は直前の向き。
export function nearestWallYaw(map, x, y, params, prevYaw = null) {
  const { lethalThreshold, searchRadiusM } = params ?? {}
  if (lethalThreshold == null || searchRadiusM == null || !mapOk(map)) return null
  const { width, height, resolution: res, origin } = map.info
  const ox = origin.position.x, oy = origin.position.y
  const cx = Math.floor((x - ox) / res), cy = Math.floor((y - oy) / res)
  const span = Math.ceil(searchRadiusM / res) + 1
  const found = []
  let dmin = Infinity
  for (let j = Math.max(0, cy - span); j <= Math.min(height - 1, cy + span); j += 1) {
    for (let i = Math.max(0, cx - span); i <= Math.min(width - 1, cx + span); i += 1) {
      if (!occupied(map.data[j * width + i], lethalThreshold)) continue
      const x0 = ox + i * res, y0 = oy + j * res
      let dx = Math.min(Math.max(x, x0), x0 + res) - x
      let dy = Math.min(Math.max(y, y0), y0 + res) - y
      const d = Math.hypot(dx, dy)
      if (d > searchRadiusM) continue
      if (d < 1e-9) { dx = x0 + res / 2 - x; dy = y0 + res / 2 - y }
      const n = Math.hypot(dx, dy)
      if (n < 1e-9) continue // マスの真ん中（壁の上）は向きを持たない
      found.push({ d, ux: dx / n, uy: dy / n })
      if (d < dmin) dmin = d
    }
  }
  if (found.length === 0) return null
  const band = WALL_BAND_CELLS * res
  let sx = 0, sy = 0, total = 0, nearest = found[0]
  for (const c of found) {
    if (c.d < nearest.d) nearest = c
    const w = dmin + band - c.d
    if (w <= 0) continue
    sx += w * c.ux
    sy += w * c.uy
    total += w
  }
  if (Math.hypot(sx, sy) >= AMBIGUOUS_RATIO * total) return Math.atan2(sy, sx)
  // どちらとも言えない所は、直前の向きの先に壁があるならそのまま保つ
  if (prevYaw != null) {
    const px = Math.cos(prevYaw), py = Math.sin(prevYaw)
    if (found.some((c) => c.d <= dmin + band && c.ux * px + c.uy * py > Math.SQRT1_2)) return prevYaw
  }
  return Math.atan2(nearest.uy, nearest.ux)
}

export function wrapAngle(a) {
  const r = Math.atan2(Math.sin(a), Math.cos(a))
  return r <= -Math.PI ? Math.PI : r
}

// 画面の上を向く yaw。rotDeg は地図の回転表示（D30。SVG の rotate、時計回りが正）。
export function screenUpYaw(map, rotDeg = 0) {
  const q = map?.info?.origin?.orientation
  return wrapAngle(Math.PI / 2 + (rotDeg * Math.PI) / 180 + (q ? quatToYaw(q) : 0))
}

// 自分で回していないピンの向き: 一番近い壁の方。無ければ画面の上。
function autoYaw(x, y, ctx, prevYaw) {
  return nearestWallYaw(ctx.map, x, y, ctx.params, prevYaw)
    ?? screenUpYaw(ctx.map, ctx.rotDeg ?? 0)
}

// ── 画面の点 ───────────────────────────────────────────────
// SVG の viewBox の点 [px,py] → map の {x,y}。view は computeMapView() の戻り値
// （拡大率と移動を含む）、rotDeg と (cx,cy) は回転表示とその中心。
export function viewToWorld([px, py], { info, view, rotDeg = 0, cx = 0, cy = 0 }) {
  const [ux, uy] = unrotateViewPoint(px, py, cx, cy, rotDeg)
  const [x, y] = canvasToWorld(ux, uy, info, view)
  return { x, y }
}

// 回すための丸の位置（viewBox）。pinView はピンの画面上の位置。長さは画面上の px
// なので、地図を拡大・縮小しても丸の離れ方は変わらない。
export function handleViewPos([px, py], yaw, { info, rotDeg = 0, lengthPx }) {
  const originYaw = info?.origin?.orientation ? quatToYaw(info.origin.orientation) : 0
  const a = (rotDeg * Math.PI) / 180 - (yaw - originYaw)
  return [px + lengthPx * Math.cos(a), py + lengthPx * Math.sin(a)]
}

// 押した点が何をつまむか: 'rotate' | 'move' | null（地図の移動）。丸が先。
export function hitTestPin([px, py], { pinView, handleView, handleR, pinR }) {
  if (Math.hypot(px - handleView[0], py - handleView[1]) <= handleR) return 'rotate'
  if (Math.hypot(px - pinView[0], py - pinView[1]) <= pinR) return 'move'
  return null
}

// ── 仮のピンの状態 ─────────────────────────────────────────
// pin = null | { kind, x, y, yaw, userRotated, reregId, grab }
// ctx = { map, params, rotDeg }
// 戻り値 = { pin, rejected }。rejected は null か 'wall'（壁の上なので置けない・
// 動かせない。pin は直前のまま）。
export function placePinReduce(pin, action, ctx = {}) {
  const same = { pin, rejected: null }
  const onWall = (x, y) => cellOccupied(ctx.map, x, y, ctx.params?.lethalThreshold)
  const moved = (x, y) => {
    if (onWall(x, y)) return { pin, rejected: 'wall' }
    const yaw = pin.userRotated ? pin.yaw : autoYaw(x, y, ctx, pin.yaw)
    return { pin: { ...pin, x, y, yaw }, rejected: null }
  }
  switch (action.type) {
    case 'place': {
      const { x, y, kind } = action
      if (onWall(x, y)) return { pin, rejected: 'wall' }
      return {
        pin: { kind, x, y, yaw: autoYaw(x, y, ctx, null), userRotated: false, reregId: null, grab: null },
        rejected: null,
      }
    }
    case 'rereg': {
      // 登録し直しは今の位置と向きから。向きは人が決めたものなので、動かしても保つ。
      const p = action.saved
      return {
        pin: {
          kind: p.kind, x: p.pose.position.x, y: p.pose.position.y,
          yaw: quatToYaw(p.pose.orientation), userRotated: true, reregId: p.id, grab: null,
        },
        rejected: null,
      }
    }
    case 'cancel':
      return { pin: null, rejected: null }
    default:
  }
  if (!pin) return same
  switch (action.type) {
    case 'grab': {
      // つまんだ所と印の中心（向き）のずれを覚える
      const { part, x, y } = action
      const grab = part === 'rotate'
        ? {
          part,
          dyaw: x === pin.x && y === pin.y ? 0 : wrapAngle(pin.yaw - Math.atan2(y - pin.y, x - pin.x)),
        }
        : { part: 'move', dx: pin.x - x, dy: pin.y - y }
      return { pin: { ...pin, grab }, rejected: null }
    }
    case 'drag': {
      const { x, y } = action
      if (!pin.grab) return same
      if (pin.grab.part === 'move') return moved(x + pin.grab.dx, y + pin.grab.dy)
      if (x === pin.x && y === pin.y) return same
      const yaw = wrapAngle(Math.atan2(y - pin.y, x - pin.x) + pin.grab.dyaw)
      if (Math.abs(wrapAngle(yaw - pin.yaw)) < 1e-9) return same
      return { pin: { ...pin, yaw, userRotated: true }, rejected: null }
    }
    case 'release':
      return { pin: { ...pin, grab: null }, rejected: null }
    case 'moveTo': // 数字の欄（開発モード）
      return moved(action.x, action.y)
    case 'rotateTo':
      return { pin: { ...pin, yaw: wrapAngle(action.yaw), userRotated: true }, rejected: null }
    case 'kind':
      return { pin: { ...pin, kind: action.kind }, rejected: null }
    case 'refresh': { // 地図・しきい値・表示の向きが変わった
      if (pin.userRotated) return same
      const yaw = autoYaw(pin.x, pin.y, ctx, pin.yaw)
      return yaw === pin.yaw ? same : { pin: { ...pin, yaw }, rejected: null }
    }
    default:
      return same
  }
}

// ── 機体へ送る ─────────────────────────────────────────────
// ② は向きを伝えるためだけの点。機体（two_point_core.spacing_ok）は下限
// two_point_min_spacing_m だけを見て上限は無いので、下限よりずっと遠くに置く。
const TAP2_DISTANCE_M = 3

export function pinTapPoints(pin, params) {
  const d = Math.max(TAP2_DISTANCE_M, 3 * (params?.minSpacingM ?? 0))
  return {
    tap1: { x: pin.x, y: pin.y },
    tap2: { x: pin.x + d * Math.cos(pin.yaw), y: pin.y + d * Math.sin(pin.yaw) },
  }
}

// ── 登録したらなる番号 ─────────────────────────────────────
// 番号は PinList の並び順（D150）。新しい地点は末尾に足されるので今の数 + 1。
// 登録し直しは今の番号のまま。待機場所は番号なし（null）。
export function nextPinNumber(pins, kind, reregId = null) {
  if (kind !== 'PANEL') return null
  if (reregId != null) return panelOrderOf(pins, reregId)
  return (pins ?? []).filter((p) => p?.kind === 'PANEL').length + 1
}
