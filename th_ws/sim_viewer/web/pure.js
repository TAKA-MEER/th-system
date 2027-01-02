// pure.js — ビューアの純関数（DOM を使わない）。node --test で試験する。
//
// 座標系: ワールドは Z 上（x 前・y 左・z 上、yaw は Z 回り）、
// three.js は Y 上。worldToThree は固有回転（行列式 +1）で写す。

export const INTERP_DELAY_MS = 40
export const STALE_MS = 500
// 深度カメラの切替で起動し直すときの待ち時間（§7.2: 120 秒）。
export const DEPTH_RESTART_TIMEOUT_MS = 120000
// カメラの点がこの間来なければ「途絶」にする（§7.3）。
export const DEPTH_STALE_MS = 2000

export function scanPointsShouldBeVisible(checked) {
  return Boolean(checked)
}

export function depthPointsShouldBeVisible(checked, hasCamera) {
  return Boolean(hasCamera) && Boolean(checked)
}

export function shouldEndPointerDrag(buttons) {
  return buttons === 0
}

export const DESTINATION_ARRIVE_M = 0.3

// ツールバーの「クリックで:」の札を、床クリックのメッセージへ対応づける。
// 操作しない（view）と、床クリックでない箱消しは null。
export function floorClickMessage(tool, x, y, speed = 0.8) {
  if (tool === 'person_goto') return { type: 'person_goto', x, y, speed }
  if (tool === 'person_place') return { type: 'person_place', x, y }
  if (tool === 'box_put') return { type: 'box_put', x, y }
  if (tool === 'low_box_put') return { type: 'low_box_put', x, y }
  if (tool === 'desk_put') return { type: 'desk_put', x, y }
  return null
}

// 床クリックの効果を 1 つにまとめる。message を送り、marker が show なら
// 行き先の印を出し、clear なら（人を置き直したので）印を消す。
export function floorClickEffects(tool, x, y, speed = 0.8) {
  const message = floorClickMessage(tool, x, y, speed)
  if (!message) return { message: null, marker: null }
  if (tool === 'person_goto') return { message, marker: 'show' }
  if (tool === 'person_place') return { message, marker: 'clear' }
  return { message, marker: null }
}

// 自由視点のドラッグ種別。右ドラッグか Shift＋左ドラッグで平行移動、
// 左ドラッグは「操作しない」のときだけ回転。視点が自由でなければ none。
export function orbitDragKind({ viewMode, tool = 'view', button = 0, shiftKey = false }) {
  if (viewMode !== 'free') return 'none'
  if (button === 2 || (button === 0 && shiftKey)) return 'pan'
  if (button === 0 && tool === 'view') return 'rotate'
  return 'none'
}

// 自由視点の中心。null のときは今までどおり機体の位置に付いて回る。
export function effectiveOrbitCenter(robotPose, center) {
  if (Array.isArray(center) && Number.isFinite(center[0]) && Number.isFinite(center[1])) {
    return [center[0], center[1]]
  }
  return [robotPose[0], robotPose[1]]
}

// 「機体に戻す」: null に戻して機体追従へ。
export function resetOrbitCenter() {
  return null
}

// 自由視点の中心を床に沿って動かす（ドラッグの掴んだ物が指に付いて来る向き）。
// three のカメラ位置・上方向から、画面上の右と手前をワールドへ写す。
export function panOrbitCenter(center, {
  dx = 0, dy = 0, azimuth = 0, distance = 8, viewportHeight = 600, fovDeg = 55,
} = {}) {
  const x = Array.isArray(center) ? center[0] : 0
  const y = Array.isArray(center) ? center[1] : 0
  if (![x, y, dx, dy, azimuth, distance, viewportHeight, fovDeg].every(Number.isFinite)
      || viewportHeight <= 0) {
    return [x, y]
  }
  const scale = (2 * distance * Math.tan((fovDeg * Math.PI / 180) / 2)) / viewportHeight
  // ワールドは Z 上（x 前・y 左）。右 = [sin az, cos az]、手前 = [-cos az, sin az]。
  const rightX = Math.sin(azimuth)
  const rightY = Math.cos(azimuth)
  const forwardX = -Math.cos(azimuth)
  const forwardY = Math.sin(azimuth)
  return [
    x + (-rightX * dx + forwardX * dy) * scale,
    y + (-rightY * dx + forwardY * dy) * scale,
  ]
}

// 人の行き先の印を消すか。着いた（0.3 m 以内）か、止まった知らせ・
// 置き直し・非表示・停止のどれかで消す。
export function destinationMarkerShouldClear(marker, personPose, event = null) {
  if (!marker) return false
  if (event === 'notice' || event === 'person_stop'
      || event === 'person_place' || event === 'person_hide') {
    return true
  }
  if (!personPose) return false
  const mx = Array.isArray(marker) ? marker[0] : marker.x
  const my = Array.isArray(marker) ? marker[1] : marker.y
  if (!Number.isFinite(mx) || !Number.isFinite(my)
      || !Number.isFinite(personPose[0]) || !Number.isFinite(personPose[1])) {
    return false
  }
  return Math.hypot(personPose[0] - mx, personPose[1] - my) <= DESTINATION_ARRIVE_M
}

export function wrapAngle(angle) {
  let a = (Number(angle) + Math.PI) % (2 * Math.PI)
  if (a < 0) a += 2 * Math.PI
  return a - Math.PI
}

export function lerp(a, b, f) {
  return a + (b - a) * f
}

export function lerpAngle(a, b, f) {
  return a + wrapAngle(b - a) * f
}

// ワールド [x, y, z] → three [x, z, -y]
export function worldToThree(p) {
  return [p[0], p[2] ?? 0, -(p[1] ?? 0)]
}

// three [x, y, z] → ワールド [x, y, z]
export function threeToWorld(p) {
  return [p[0], -(p[2] ?? 0), p[1] ?? 0]
}

export function interpolatePose(a, b, f) {
  return [
    lerp(a[0], b[0], f),
    lerp(a[1], b[1], f),
    lerpAngle(a[2] ?? 0, b[2] ?? 0, f),
  ]
}

function interpolateBoxes(aBoxes, bBoxes, f) {
  const byId = new Map()
  for (const box of aBoxes ?? []) byId.set(box[0], box)
  const out = []
  const seen = new Set()
  for (const box of bBoxes ?? []) {
    seen.add(box[0])
    const prev = byId.get(box[0])
    if (prev) {
      out.push([box[0], lerp(prev[1], box[1], f), lerp(prev[2], box[2], f)])
    } else {
      out.push([box[0], box[1], box[2]])
    }
  }
  for (const box of aBoxes ?? []) {
    if (!seen.has(box[0])) out.push([box[0], box[1], box[2]])
  }
  out.sort((x, y) => (x[0] < y[0] ? -1 : 1))
  return out
}

// samples: [{wallMs, robot, person, boxes, cmd, vel}]（受信順）。
// renderWallMs の姿勢を補間して返す。サンプルが無ければ null。
// 最後より先は外挿せず最後の姿勢を返す（途切れたら止まって見せる）。
export function interpolateSamples(samples, renderWallMs) {
  if (!samples || samples.length === 0) return null
  const first = samples[0]
  if (samples.length === 1 || renderWallMs <= first.wallMs) {
    return {
      robot: [...first.robot], person: [...first.person],
      boxes: (first.boxes ?? []).map((b) => [...b]),
      cmd: [...(first.cmd ?? [0, 0])], vel: [...(first.vel ?? [0, 0])],
    }
  }
  let i = samples.length - 1
  while (i > 0 && samples[i].wallMs > renderWallMs) i -= 1
  const a = samples[i]
  if (i === samples.length - 1) {
    return {
      robot: [...a.robot], person: [...a.person],
      boxes: (a.boxes ?? []).map((b) => [...b]),
      cmd: [...(a.cmd ?? [0, 0])], vel: [...(a.vel ?? [0, 0])],
    }
  }
  const b = samples[i + 1]
  // （ここでは renderWallMs < b.wallMs かつ a.wallMs <= renderWallMs）
  const span = b.wallMs - a.wallMs
  const f = span > 0 ? Math.min(1, Math.max(0, (renderWallMs - a.wallMs) / span)) : 1
  return {
    robot: interpolatePose(a.robot, b.robot, f),
    person: interpolatePose(a.person, b.person, f),
    boxes: interpolateBoxes(a.boxes, b.boxes, f),
    cmd: [lerp(a.cmd?.[0] ?? 0, b.cmd?.[0] ?? 0, f),
          lerp(a.cmd?.[1] ?? 0, b.cmd?.[1] ?? 0, f)],
    vel: [lerp(a.vel?.[0] ?? 0, b.vel?.[0] ?? 0, f),
          lerp(a.vel?.[1] ?? 0, b.vel?.[1] ?? 0, f)],
  }
}

export function isStale(samples, nowMs, staleMs = STALE_MS) {
  if (!samples || samples.length === 0) return true
  return nowMs - samples[samples.length - 1].wallMs > staleMs
}

// three 座標のレイと床（three の y=0）との交点をワールド [x, y] で返す。
export function floorPointFromRay(originThree, dirThree) {
  const dy = dirThree[1]
  if (!Number.isFinite(dy) || dy >= -1e-9) return null
  const t = -originThree[1] / dy
  if (!Number.isFinite(t) || t < 0) return null
  const hitThree = [
    originThree[0] + dirThree[0] * t,
    0,
    originThree[2] + dirThree[2] * t,
  ]
  const world = threeToWorld(hitThree)
  return [world[0], world[1]]
}

export function isInsideBounds(x, y, bounds) {
  if (!bounds) return true
  const [xmin, xmax, ymin, ymax] = bounds
  return Number.isFinite(x) && Number.isFinite(y)
    && x >= xmin && x <= xmax && y >= ymin && y <= ymax
}

export function scanToWorldPoints(scan) {
  if (!scan || !scan.pose || !scan.r) return []
  const [rx, ry, yaw] = scan.pose
  const points = []
  for (let i = 0; i < scan.r.length; i += 1) {
    const range = scan.r[i]
    if (range === null || range === undefined || !Number.isFinite(range)) continue
    const angle = yaw + scan.a0 + scan.da * i
    points.push([rx + range * Math.cos(angle), ry + range * Math.sin(angle)])
  }
  return points
}

// 追いかける視点: 機体の後方上。戻りは three 座標の {position, target}。
export function followCamera(robotPose, distance = 4.2, height = 2.6) {
  const [x, y, yaw] = robotPose
  const behindX = x - Math.cos(yaw) * distance
  const behindY = y - Math.sin(yaw) * distance
  return {
    position: worldToThree([behindX, behindY, height]),
    target: worldToThree([x, y, 0.2]),
  }
}

// 真上視点（少しだけずらして真下の特異点を避ける）。
export function topCamera(robotPose, height = 14) {
  const [x, y] = robotPose
  return {
    position: worldToThree([x, y - 0.8, height]),
    target: worldToThree([x, y, 0]),
  }
}

// 自由視点: 球面座標（azimuth / elevation はラジアン）。
export function orbitCamera(targetPose, azimuth, elevation, distance) {
  const [x, y] = targetPose
  const target = worldToThree([x, y, 0.2])
  const ce = Math.cos(elevation)
  const offset = [
    target[0] + distance * ce * Math.cos(azimuth),
    target[1] + distance * Math.sin(elevation),
    target[2] + distance * ce * Math.sin(azimuth),
  ]
  return { position: offset, target }
}

// 追いかける視点の壁回避（fix5-4）: 機体からカメラへ光線を飛ばし、
// 当たった所の手前まで寄せる。寄せた距離が短ければ真上から見下ろす。
export const FOLLOW_WALL_MARGIN_M = 0.2
export const FOLLOW_TOP_ENTER_M = 1.8
export const FOLLOW_TOP_EXIT_M = 2.2

// ほぼ真上: 高さ 4 m、後方 0.6 m（ワールド座標から three へ）。
export function topDownCamera(robotPose, heightM = 4.0, behindM = 0.6) {
  const [x, y, yaw] = robotPose
  return worldToThree([
    x - Math.cos(yaw) * behindM,
    y - Math.sin(yaw) * behindM,
    heightM,
  ]).map((v) => v + 0) // -0 を 0 にそろえる
}

// desired / robotTop は three 座標、hitDistance は光線の当たった距離（無ければ null）。
// previousTop は前回のモード。戻す側にはヒステリシス（2.2 m）を持たせる。
export function chooseFollowCamera({
  robotPose, robotTop, desired, hitDistance, previousTop = false,
}) {
  const dir = [
    desired[0] - robotTop[0],
    desired[1] - robotTop[1],
    desired[2] - robotTop[2],
  ]
  const dist = Math.hypot(dir[0], dir[1], dir[2])
  let available = dist
  if (hitDistance !== null && hitDistance !== undefined
      && Number.isFinite(hitDistance)) {
    available = Math.min(dist, Math.max(0, hitDistance - FOLLOW_WALL_MARGIN_M))
  }
  const goTop = previousTop
    ? available < FOLLOW_TOP_EXIT_M
    : available < FOLLOW_TOP_ENTER_M
  if (goTop) {
    return { position: topDownCamera(robotPose), mode: 'top' }
  }
  if (dist <= 0) return { position: [...desired], mode: 'follow' }
  const scale = available / dist
  return {
    position: [
      robotTop[0] + dir[0] * scale,
      robotTop[1] + dir[1] * scale,
      robotTop[2] + dir[2] * scale,
    ],
    mode: 'follow',
  }
}

export function clampRightWidth(requested, totalWidth) {
  const min = 320
  const max = Math.max(min, totalWidth - 320)
  const capped = Math.min(requested, 1200)
  return Math.min(Math.max(capped, min), max)
}

// 速度の表示。途切れている（stale）ときは止まった値を実際の速度として
// 出さず「-」にする。
export function formatVelocity(label, values, stale) {
  if (stale || !values || !Number.isFinite(values[0]) || !Number.isFinite(values[1])) {
    return `${label}: -`
  }
  return `${label}: ${values[0].toFixed(2)} m/s, ${values[1].toFixed(2)} rad/s`
}

export function rtfClass(rtf) {
  if (rtf === null || rtf === undefined || !Number.isFinite(rtf)) return 'unknown'
  return rtf >= 0.9 ? 'ok' : 'warn'
}

// ── 深度カメラの選択と起動し直し（§7.1・§7.2）─────────────────

// Xvfb の無い像では選択できない（§7.4）。available が false のときだけ不可。
export function depthModeSelectEnabled(available) {
  return available !== false
}

// 起動し直しの判定。頼んだ値と status（depth_mode・mode）と経過時間で決める:
//   'wait'   … 待つ（まだ揃っていない）
//   'reload' … status の depth_mode が頼んだ値になり mode も届いたので読み直す
//   'guide'  … 120 秒来なかったので黒い窓を見るよう案内する
export function depthRestartDecision({ requested, status, elapsedMs,
                                     timeoutMs = DEPTH_RESTART_TIMEOUT_MS } = {}) {
  if (!requested) return 'wait'
  const ready = Boolean(status)
    && status.depth_mode === requested
    && typeof status.mode === 'string'
    && status.mode.length > 0
  if (ready) return 'reload'
  if (Number.isFinite(elapsedMs) && Number.isFinite(timeoutMs)
      && elapsedMs >= timeoutMs) {
    return 'guide'
  }
  return 'wait'
}

// 上の帯の「カメラ: …」の表示（§7.3）。
// カメラなし → 'カメラ: なし' / 2 秒来ない（まだ来ていない場合も）→ 'カメラ: 途絶'
// それ以外 → 'カメラ: 障害物 N 点'。
export function formatDepthStatus({ hasCamera, count, lastSeenMs, nowMs,
                                  staleMs = DEPTH_STALE_MS } = {}) {
  if (!hasCamera) return 'カメラ: なし'
  const idle = !Number.isFinite(lastSeenMs) || !Number.isFinite(nowMs)
    || nowMs - lastSeenMs > staleMs
  if (idle) return 'カメラ: 途絶'
  const n = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0
  return `カメラ: 障害物 ${n} 点`
}
