// D149: 点をいまの機体基準へ直す（parts/scanNow.js と ros/useScanNow.js）。
// 期待値は手で計算した値（実装の関数からは作らない）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { samePoints, stepScanNow, SCAN_NOW_INIT } from '../../src/parts/scanNow.js'

const stamp = (t) => ({ sec: Math.floor(t), nanosec: Math.round((t % 1) * 1e9) })
const hold = (t, points) => ({ header: { stamp: stamp(t) }, points })
const laser = (t, range) => ({
  header: { stamp: stamp(t) }, angle_min: 0, angle_increment: 0, range_min: 0.05, range_max: 12, ranges: [range],
})
const pose = (t, x = 0, y = 0, yaw = 0) => ({ t, x, y, yaw })
const near = (got, want) => {
  assert.equal(got?.length, want.length, JSON.stringify(got))
  want.forEach(([x, y], i) => {
    assert.ok(Math.abs(got[i].x - x) < 1e-5 && Math.abs(got[i].y - y) < 1e-5,
      `点 ${i}: (${got[i].x}, ${got[i].y}) != (${x}, ${y})`)
  })
}
// [source, pose] の列を順に届ける
const run = (steps, state = SCAN_NOW_INIT) => steps.reduce((s, [src, p]) => stepScanNow(s, src, p), state)

test('旋回中（0.5 rad/s）: 止まっている壁の点は、0.4 秒後には右へ 0.2 rad 回る', () => {
  const src = hold(10, [{ x: 1, y: 0 }, { x: 1, y: 0.5 }])
  const s = run([[src, pose(10)], [src, pose(10.4, 0, 0, 0.2)]])
  near(s.points, [[0.980067, -0.198669], [1.079401, 0.291364]])
})

test('LaserScan も同じように直す', () => {
  const src = laser(10, 1)
  const s = run([[src, pose(10)], [src, pose(10.4, 0, 0, 0.2)]])
  near(s.points, [[0.980067, -0.198669]])
})

test('直進: 0.2 m 進んだら点は 0.2 m 手前', () => {
  const src = hold(10, [{ x: 1, y: 0.5 }])
  near(run([[src, pose(10)], [src, pose(10.4, 0.2)]]).points, [[0.8, 0.5]])
})

test('斜めの向き・位置でも戻し方が合う（測った所と同じ姿勢なら変わらない）', () => {
  const src = hold(10, [{ x: 1, y: 0.5 }])
  near(run([[src, pose(10, 2, -3, 1.2)]]).points, [[1, 0.5]])
})

test('折り返し（±180°）: 3.1 → -3.1 rad は 0.083185 rad の左旋回', () => {
  const src = hold(10, [{ x: 1, y: 0 }])
  near(run([[src, pose(10, 0, 0, 3.1)], [src, pose(10.4, 0, 0, -3.1)]]).points, [[0.996542, -0.083089]])
})

test('折り返しをまたぐ補間: 中間の時刻の向きは π', () => {
  const src = hold(10.05, [{ x: 1, y: 0 }])
  const s = run([[null, pose(10, 0, 0, 3.1)], [null, pose(10.1, 0, 0, -3.1)], [src, pose(10.1, 0, 0, -3.1)]])
  near(s.points, [[0.999135, -0.041581]])
})

test('測ったときの姿勢が無い間は、前の点をいまの機体基準へ直し続け、約 1.5 秒で消す', () => {
  const a = hold(10, [{ x: 1, y: 0 }])
  let s = run([[a, pose(10)]])
  // 姿勢より新しい点（姿勢がまだ来ない）。前の点を、動いたぶん直して出し続ける
  const b = hold(11.4, [{ x: 5, y: 0 }])
  s = run([[b, pose(10)], [b, pose(10.3, 0.2)]], s)
  near(s.points, [[0.8, 0]])
  const c = hold(11.6, [{ x: 5, y: 0 }])
  s = run([[c, pose(10.3, 0.2)]], s)
  assert.equal(s.points, null)
})

test('止まっているときは時刻が合わなくても出す', () => {
  const src = hold(100, [{ x: 1, y: 0.5 }])
  const s = run([[null, pose(10)], [null, pose(10.5)], [null, pose(11.2)], [src, pose(11.2)]])
  near(s.points, [[1, 0.5]])
})

test('/odom が届いていなければ、受け取った点をそのまま返す。点が無ければ null', () => {
  near(run([[laser(10, 1), null]]).points, [[1, 0]])
  near(run([[hold(10, [{ x: 2, y: -1 }]), null]]).points, [[2, -1]])
  assert.equal(run([[null, pose(10)]]).points, null)
})

// 配線: useScanNow が useOdomPose の姿勢を使って直すこと（React の 1 回の描画で確かめる）
test('useScanNow: odom の姿勢が無ければそのまま、合う姿勢があれば出す、合わなければ null', async () => {
  globalThis.window = { __thTestState: {} }
  const { createElement } = await import('react')
  const { renderToString } = await import('react-dom/server')
  const { useScanNow } = await import('../../src/ros/useScanNow.js')
  const call = (odom, src) => {
    globalThis.window.__thTestOdomPose = odom
    let out
    renderToString(createElement(() => { out = useScanNow(src, null); return null }))
    return out
  }
  near(call(undefined, laser(10, 1)), [[1, 0]])
  near(call(pose(10, 3, 4, 0.7), laser(10, 1)), [[1, 0]])
  assert.equal(call(pose(10), laser(20, 1)), null)
  delete globalThis.window
})

test('samePoints: 2 mm までの差は同じ、数や位置が違えば別', () => {
  const a = [{ x: 1, y: 2 }, { x: 0, y: 0 }]
  assert.ok(samePoints(a, [{ x: 1.0015, y: 2 }, { x: 0, y: -0.0015 }]))
  assert.ok(!samePoints(a, [{ x: 1.003, y: 2 }, { x: 0, y: 0 }]))
  assert.ok(!samePoints(a, [{ x: 1, y: 2 }, { x: 0, y: 0.003 }]))
  assert.ok(!samePoints(a, a.slice(0, 1)))
})
