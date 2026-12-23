// parts/nearEdge.js — 近い物の示し方の純関数（Spec-webui.md §3.5・D137）。
//
// 距離は機体の外形（0.55 m 角）の一番近い面まで。止める距離は機体側の
// obstacle_floor_distance_m（LiDAR の中心から）から外形の半分を引いたもので、
// 画面に固定値を持たない。ROS/React に依存しない（node:test で直接テストする）。
import { ROBOT_HALF_M, MAP_NEAR, MAP_SCAN } from './mapColors.js'

export const SIDES = ['front', 'back', 'left', 'right']
// 離れるときだけ持たせる余裕（止める距離に対する割合。30 cm なら 3 cm）
export const HYST_RATIO = 0.1
// これより古いスキャンでは段を出さない（画面の受信は 0.5 秒に 1 回へ間引いている）
export const SCAN_STALE_MS = 1500
// 点滅の半周期 (ms)。段 1・2・3 ＝ 1・2・約 3 Hz。3 段目は 3 Hz を超えないよう 340 ms 周期
export const HALF_PERIOD_MS = { 1: 500, 2: 250, 3: 170 }
// 点く瞬間どうしの最小の間隔。どの 1 秒を取っても 3 回を超えない（3 × 340 > 1000）
export const MIN_ONSET_MS = 340
const EPS = 1e-9

// 外形から測った「自動ブレーキが止める距離」。読めていない・意味をなさない値は null。
export function stopFromEdge(floorM) {
  if (typeof floorM !== 'number' || !Number.isFinite(floorM)) return null
  const d = floorM - ROBOT_HALF_M
  return d > 0 ? d : null
}

// 段 1・2・3 の上限（外形から。止める距離の 2 倍・1 倍・半分）
export function thresholds(stopM) {
  return [stopM * 2, stopM, stopM / 2]
}

// 機体座標（x=前、y=左）の点から、外形の一番近い面（角の外は角）まで。内側は 0。
export function outlineDistance(x, y) {
  return Math.hypot(Math.max(Math.abs(x) - ROBOT_HALF_M, 0), Math.max(Math.abs(y) - ROBOT_HALF_M, 0))
}

// 地図の座標の点を、機体の位置と向きで機体座標に直してから測る。LiDAR の点は
// 測ったときの機体（p.from。parts/scanPose.js）から測る（D144）。
export function outlineDistanceFromPose(p, robotPose) {
  const pose = p.from ?? robotPose
  const dx = p.x - pose.x
  const dy = p.y - pose.y
  const c = Math.cos(pose.yaw ?? 0)
  const s = Math.sin(pose.yaw ?? 0)
  return outlineDistance(c * dx + s * dy, -s * dx + c * dy)
}

// 点の色。1 段目（止める距離の 2 倍）より近ければ注意の黄。stopM が無ければ灰。
export function pointFill(distM, stopM) {
  return stopM != null && distM <= stopM * 2 + EPS ? MAP_NEAR : MAP_SCAN
}

// 点がどの側か。機体の 2 本の対角線で 4 つに分ける（角の外は、はみ出しの大きい方の側。
// ちょうど 45 度は前・後ろ）。
export function sideOf(x, y) {
  if (Math.abs(x) >= Math.abs(y)) return x >= 0 ? 'front' : 'back'
  return y > 0 ? 'left' : 'right'
}

function stageOf(distM, th) {
  if (distM <= th[2] + EPS) return 3
  if (distM <= th[1] + EPS) return 2
  if (distM <= th[0] + EPS) return 1
  return 0
}

// 4 つの側の段。prev は前回の戻り値（無ければ null）。近づくときはすぐ上げ、
// 離れるときは上限に余裕を足した所まで下げない。
// 返り値 { front: { stage, distM } | null, ... }
export function stepNear({ prev = null, points, stopM, scanAtMs, nowMs }) {
  const out = { front: null, back: null, left: null, right: null }
  if (stopM == null || !(nowMs - scanAtMs <= SCAN_STALE_MS)) return out
  const nearest = {}
  for (const p of points) {
    const side = sideOf(p.x, p.y)
    const d = outlineDistance(p.x, p.y)
    if (nearest[side] === undefined || d < nearest[side]) nearest[side] = d
  }
  const th = thresholds(stopM)
  const margin = stopM * HYST_RATIO
  for (const side of SIDES) {
    const d = nearest[side]
    if (d === undefined) continue
    let stage = stageOf(d, th)
    const before = prev?.[side]?.stage ?? 0
    if (before > stage) {
      let held = before
      while (held > stage && d > th[held - 1] + margin + EPS) held -= 1
      stage = held
    }
    if (stage > 0) out[side] = { stage, distM: d }
  }
  return out
}

// 全部の側でそろえる点滅の速さ（最も近い側の段。何も無ければ 0）。
export function maxStage(near) {
  return Math.max(0, ...SIDES.map((s) => near[s]?.stage ?? 0))
}

// 機体を止めている物の側（D148）。離れていても 1 段目として出す。近ければ近い方の段のまま。
export function withBlocking(near, blockingPoints) {
  if (!blockingPoints.length) return near
  const out = { ...near }
  for (const p of blockingPoints) {
    const side = sideOf(p.x, p.y)
    if (!out[side]) out[side] = { stage: 1, distM: outlineDistance(p.x, p.y) }
  }
  return out
}

// 縁の四角。外形（中心 cx, cy・半辺 half）の辺に沿わせ、太さ t のうち out の割合を外へ出す。
// extra は両端へ伸ばす長さの和。
export function edgeRect(side, { cx, cy, half, t, out = 1, extra = 0 }) {
  const len = 2 * half + extra
  const o = half + t * out
  if (side === 'front') return { x: cx - len / 2, y: cy - o, width: len, height: t }
  if (side === 'back') return { x: cx - len / 2, y: cy + o - t, width: len, height: t }
  if (side === 'left') return { x: cx - o, y: cy - len / 2, width: t, height: len }
  return { x: cx + o - t, y: cy - len / 2, width: t, height: len }
}

// どれかの側が新しく出た・段が上がった。
export function stageRose(prev, near) {
  return SIDES.some((s) => (near[s]?.stage ?? 0) > (prev?.[s]?.stage ?? 0))
}

export const BLINK_INIT = { on: false, lastOnAt: -Infinity, toggledAt: -Infinity, bump: 0, pending: false, nextAt: null }

// 点滅の 1 歩（全部の側で 1 つ）。stage は maxStage、steady は点いたままにする、
// bump は stageRose のたびに増える数（近づいたら次の拍を待たずに点ける）。
// どんな入力の並びでも、消え→点きの間隔は MIN_ONSET_MS 以上になる。
export function blinkStep(s, { nowMs, stage, steady, bump = 0 }) {
  let { on, lastOnAt, toggledAt, pending } = s
  if (bump !== s.bump) pending = true
  const half = HALF_PERIOD_MS[stage]
  if (!half) {
    if (on) { on = false; toggledAt = nowMs }
    return { on, lastOnAt, toggledAt, bump, pending: false, nextAt: null }
  }
  if (on) {
    pending = false
    if (!steady && nowMs - toggledAt >= half) { on = false; toggledAt = nowMs }
  } else if ((steady || pending || nowMs - toggledAt >= half) && nowMs - lastOnAt >= MIN_ONSET_MS) {
    on = true
    pending = false
    lastOnAt = nowMs
    toggledAt = nowMs
  }
  let nextAt = null
  if (on) nextAt = steady ? null : toggledAt + half
  else nextAt = Math.max(lastOnAt + MIN_ONSET_MS, steady || pending ? nowMs : toggledAt + half)
  return { on, lastOnAt, toggledAt, bump, pending, nextAt }
}

// 実測の左右の車輪の速さと回転から、動いているか（どちらかが ROT_EPS 以上）。
export function isMoving(wheel, wz, eps) {
  return [wheel?.left, wheel?.right, wz].some((v) => typeof v === 'number' && Math.abs(v) >= eps)
}
