// 近い物の示し方（parts/nearEdge.js。Spec-webui.md §3.5・D137）。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  edgeRect, withBlocking, stopFromEdge, thresholds, outlineDistance, outlineDistanceFromPose, pointFill, sideOf,
  stepNear, maxStage, stageRose, blinkStep, BLINK_INIT, isMoving, SCAN_STALE_MS,
} from '../../src/parts/nearEdge.js'
import { MAP_NEAR, MAP_SCAN } from '../../src/parts/mapColors.js'

const H = 0.275
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`)
// 前の面から d m の点（機体座標）
const front = (d) => ({ x: H + d, y: 0 })
const step = (points, prev = null, stopM = 0.3) => stepNear({ prev, points, stopM, scanAtMs: 0, nowMs: 0 })

test('止める距離は LiDAR 中心の値から外形の半分を引く。読めない・意味をなさない値は null', () => {
  close(stopFromEdge(0.575), 0.3)
  close(stopFromEdge(0.775), 0.5)
  for (const v of [null, undefined, NaN, 0, H, -1, '0.575']) assert.equal(stopFromEdge(v), null)
  assert.deepEqual(thresholds(0.3), [0.6, 0.3, 0.15])
})

test('距離は 0.55 m 角の一番近い面まで（角の外は角まで。円で近似しない）', () => {
  close(outlineDistance(0.775, 0), 0.5)
  close(outlineDistance(-0.775, 0.2), 0.5)
  close(outlineDistance(0, -0.575), 0.3)
  close(outlineDistance(H + 0.3, H + 0.4), 0.5) // 角から 3-4-5
  assert.equal(outlineDistance(0.1, -0.2), 0)
})

test('地図の点は機体の向きで機体座標に直して測る', () => {
  // 45 度を向いた機体の正面 1 m の点
  const yaw = Math.PI / 4
  const pose = { x: 2, y: 1, yaw }
  close(outlineDistanceFromPose({ x: 2 + Math.cos(yaw), y: 1 + Math.sin(yaw) }, pose), 1 - H)
  // 向き 0 なら同じ点は角の外
  close(outlineDistanceFromPose({ x: 2 + Math.cos(yaw), y: 1 + Math.sin(yaw) }, { ...pose, yaw: 0 }),
    Math.hypot(Math.SQRT1_2 - H, Math.SQRT1_2 - H))
})

test('点の色は 1 段目（止める距離の 2 倍）で黄。止める距離が無ければ灰', () => {
  assert.equal(pointFill(0.6, stopFromEdge(0.575)), MAP_NEAR)
  assert.equal(pointFill(0.61, 0.3), MAP_SCAN)
  assert.equal(pointFill(0.9, 0.5), MAP_NEAR)
  assert.equal(pointFill(0.0, null), MAP_SCAN)
})

test('4 つの側は対角線で分ける（角の外は、はみ出しの大きい側。45 度は前・後ろ）', () => {
  assert.equal(sideOf(1, 0), 'front')
  assert.equal(sideOf(-1, 0), 'back')
  assert.equal(sideOf(0, 1), 'left')
  assert.equal(sideOf(0, -1), 'right')
  assert.equal(sideOf(0.6, 0.6), 'front')
  assert.equal(sideOf(-0.6, -0.6), 'back')
  assert.equal(sideOf(0.5, 0.6), 'left')
  assert.equal(sideOf(0.5, -0.6), 'right')
})

test('段の境目: 止める距離の 2 倍・1 倍・半分', () => {
  const at = (d) => step([front(d)]).front?.stage ?? 0
  assert.equal(at(0.61), 0)
  assert.equal(at(0.6), 1)
  assert.equal(at(0.31), 1)
  assert.equal(at(0.3), 2)
  assert.equal(at(0.16), 2)
  assert.equal(at(0.15), 3)
  assert.equal(at(0), 3)
})

test('止める距離を変えると段も動く', () => {
  const at = (d, floor) => step([front(d)], null, stopFromEdge(floor)).front?.stage ?? 0
  assert.equal(at(0.8, 0.575), 0)
  assert.equal(at(0.8, 0.775), 1)
  assert.equal(at(0.4, 0.575), 1)
  assert.equal(at(0.4, 0.775), 2)
  assert.equal(at(0.2, 0.775), 3)
})

test('側ごとに最も近い点を使い、側は互いに影響しない', () => {
  const near = step([front(0.5), front(0.12), { x: 0, y: H + 0.25 }, { x: -(H + 2), y: 0 }])
  assert.equal(near.front.stage, 3)
  close(near.front.distM, 0.12)
  assert.equal(near.left.stage, 2)
  assert.equal(near.right, null)
  assert.equal(near.back, null)
  assert.equal(maxStage(near), 3)
})

test('離れるときだけ余裕を持つ。近づくときは遅らせない', () => {
  let near = step([front(0.59)])
  near = step([front(0.62)], near) // 余裕（3 cm）の内は 1 段目のまま
  assert.equal(near.front.stage, 1)
  near = step([front(0.64)], near)
  assert.equal(near.front, null)
  near = step([front(0.62)], near) // 消えたあとは境目を超えて近づくまで出ない
  assert.equal(near.front, null)
  near = step([front(0.14)], near)
  assert.equal(near.front.stage, 3)
  near = step([front(0.17)], near)
  assert.equal(near.front.stage, 3)
  near = step([front(0.19)], near)
  assert.equal(near.front.stage, 2)
  near = step([front(0.15)], near)
  assert.equal(near.front.stage, 3)
  near = step([front(0.62)], near) // 一気に離れたら、余裕の内の一番下の段へ
  assert.equal(near.front.stage, 1)
})

test('境目で行き来しても段は変わらない', () => {
  let near = step([front(0.299)])
  for (let i = 0; i < 20; i += 1) {
    near = step([front(i % 2 ? 0.299 : 0.305)], near)
    assert.equal(near.front.stage, 2)
  }
})

test('古いスキャンと止める距離が無いときは段を出さない', () => {
  const points = [front(0.1)]
  assert.equal(stepNear({ points, stopM: 0.3, scanAtMs: 1000, nowMs: 1000 + SCAN_STALE_MS }).front.stage, 3)
  assert.equal(stepNear({ points, stopM: 0.3, scanAtMs: 1000, nowMs: 1001 + SCAN_STALE_MS }).front, null)
  assert.equal(stepNear({ points, stopM: null, scanAtMs: 0, nowMs: 0 }).front, null)
})

test('stageRose は新しい側・上の段のときだけ', () => {
  const a = step([front(0.5)])
  assert.equal(stageRose(null, a), true)
  assert.equal(stageRose(a, a), false)
  assert.equal(stageRose(a, step([front(0.2)])), true)
  assert.equal(stageRose(a, step([front(0.5), { x: 0, y: H + 1 }])), false)
  assert.equal(stageRose(a, step([front(0.5), { x: 0, y: H + 0.5 }])), true)
})

// 点滅を 1 ms 刻みで回し、消え→点きの時刻を集める
function run(inputAt, durationMs) {
  let s = BLINK_INIT
  const onsets = []
  const changes = []
  for (let t = 0; t < durationMs; t += 1) {
    const before = s.on
    s = blinkStep(s, { nowMs: t, ...inputAt(t) })
    if (s.on !== before) changes.push({ t, on: s.on })
    if (s.on && !before) onsets.push(t)
  }
  return { onsets, changes, s }
}
const maxPerSecond = (onsets) => Math.max(...onsets.map((t) => onsets.filter((u) => u >= t && u - t <= 1000).length))

test('段ごとの速さは 1・2・3 回/秒', () => {
  for (const [stage, period] of [[1, 1000], [2, 500], [3, 340]]) {
    const { onsets } = run(() => ({ stage, steady: false }), 5000)
    assert.equal(onsets[0], 0)
    const gaps = onsets.slice(1).map((t, i) => t - onsets[i])
    assert.ok(gaps.every((g) => g === period), `stage ${stage}: ${gaps}`)
  }
})

test('段・近づき・停止・消える、がどう変わっても、どの 1 秒も 3 回を超えない', () => {
  let seed = 7
  const rand = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n }
  for (let k = 0; k < 40; k += 1) {
    const every = 1 + rand(200)
    let input = { stage: 3, steady: false, bump: 0 }
    const { onsets } = run((t) => {
      if (t % every === 0) input = { stage: rand(4), steady: rand(4) === 0, bump: input.bump + rand(2) }
      return input
    }, 6000)
    if (onsets.length) assert.ok(maxPerSecond(onsets) <= 3, `every=${every}: ${maxPerSecond(onsets)}`)
  }
})

test('近づいたとき（bump）は次の拍を待たずに点く', () => {
  // 1 Hz の消えている間（500〜999 ms）に段が上がる
  const { onsets } = run((t) => (t < 600 ? { stage: 1, steady: false, bump: 1 } : { stage: 2, steady: false, bump: 2 }), 700)
  assert.deepEqual(onsets, [0, 600])
})

test('点いたまま（止まっている・動きを減らす）は消えない。何も無ければ消える', () => {
  const steady = run(() => ({ stage: 3, steady: true }), 3000)
  assert.deepEqual(steady.changes, [{ t: 0, on: true }])
  assert.equal(steady.s.nextAt, null)
  const gone = run((t) => ({ stage: t < 100 ? 3 : 0, steady: true }), 1000)
  assert.deepEqual(gone.changes, [{ t: 0, on: true }, { t: 100, on: false }])
  assert.equal(gone.s.nextAt, null)
})

test('nextAt はタイマーだけで回しても同じ結果になる', () => {
  let s = BLINK_INIT
  let t = 0
  const onsets = []
  while (t < 3000) {
    const before = s.on
    s = blinkStep(s, { nowMs: t, stage: 2, steady: false })
    if (s.on && !before) onsets.push(t)
    t = s.nextAt
  }
  assert.deepEqual(onsets, [0, 500, 1000, 1500, 2000, 2500])
})

test('動いているかは左右の車輪と回転のどれかで見る（その場の旋回も動き）', () => {
  assert.equal(isMoving({ left: 0, right: 0 }, 0, 0.02), false)
  assert.equal(isMoving(null, undefined, 0.02), false)
  assert.equal(isMoving({ left: 0.1, right: -0.1 }, 0, 0.02), true)
  assert.equal(isMoving({ left: 0, right: -0.03 }, 0, 0.02), true)
  assert.equal(isMoving(null, 0.1, 0.02), true)
})

test('止めている物の側は離れていても 1 段目で出し、近い物の段は下げない（D148）', () => {
  const none = { front: null, back: null, left: null, right: null }
  const far = withBlocking(none, [{ x: 1.0, y: 0.1 }, { x: 1.1, y: 0 }])
  assert.equal(far.front.stage, 1)
  assert.deepEqual([far.back, far.left, far.right], [null, null, null])
  const near = { ...none, front: { stage: 3, distM: 0.1 }, left: { stage: 2, distM: 0.2 } }
  assert.deepEqual(withBlocking(near, [{ x: 0.4, y: 0 }]), near)
  assert.equal(withBlocking(near, []), near)
})

test('縁の四角は外形の辺に沿い、太い分だけ外へ出る', () => {
  const at = { cx: 0, cy: 0, half: 10, t: 4, extra: 2 }
  assert.deepEqual(edgeRect('front', at), { x: -11, y: -14, width: 22, height: 4 })
  assert.deepEqual(edgeRect('back', at), { x: -11, y: 10, width: 22, height: 4 })
  assert.deepEqual(edgeRect('left', at), { x: -14, y: -11, width: 4, height: 22 })
  assert.deepEqual(edgeRect('right', at), { x: 10, y: -11, width: 4, height: 22 })
  assert.equal(edgeRect('front', { ...at, out: 0.75 }).y, -13)
})
