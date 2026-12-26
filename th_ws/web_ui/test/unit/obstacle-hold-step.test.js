// #49: 障害物で止まった理由を、スティックを離しても 5 秒残す。1 回の描画ごとに 1 歩進める純関数。
// obstacleHoldStep(hold, input) -> { reason, hold, wakeAtMs }
//   hold は次の呼び出しにそのまま渡す（最初は null）。wakeAtMs は次に描き直す時刻（無ければ null）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { obstacleHoldStep, limiterMoving } from '../../src/shell/limits.js'

const BASE = { mode: 'MANUAL', screenId: 'S-11', running: true, estopOrFault: false }
const STOPPED = { reason: 'obstacle', limiterStatus: { action: 'STOP', in_linear: 0.3, out_linear: 0 } }
const RELEASED = { reason: null, limiterStatus: { action: 'PASS', in_linear: 0, out_linear: 0 } }
const PAUSED = { reason: null, running: false, limiterStatus: { action: 'ZERO_STALE', in_linear: 0, out_linear: 0 } }
const BACKING = { reason: null, limiterStatus: { action: 'PASS', in_linear: -0.15, out_linear: -0.15 } }

function run(steps) {
  let hold = null
  return steps.map(([nowMs, input]) => {
    const r = obstacleHoldStep(hold, { ...BASE, ...input, nowMs })
    hold = r.hold
    return r.reason
  })
}

test('limiterMoving: 実際に速度が出ているときだけ。値が無ければ動いていない', () => {
  assert.equal(limiterMoving(BACKING.limiterStatus), true)
  assert.equal(limiterMoving({ action: 'CLAMP', out_linear: 0.05 }), true)
  assert.equal(limiterMoving(RELEASED.limiterStatus), false)
  assert.equal(limiterMoving({ action: 'STOP', out_linear: 0.1 }), false)
  assert.equal(limiterMoving({ action: 'PASS', out_linear: 0.0005 }), false)
  for (const v of [null, undefined, { action: 'PASS' }, { action: 'PASS', out_linear: null }, { action: 'PASS', out_linear: NaN }]) {
    assert.equal(limiterMoving(v), false)
  }
})

test('離しても、途中で一時停止に変わっても、途切れず 5 秒残って消える', () => {
  const at = [0, 100, 1200, 1500, 2900].map((t) => [t, RELEASED])
  const paused = [3000, 3100, 4900].map((t) => [t, PAUSED])
  const got = run([[0, STOPPED], ...at, ...paused, [5000, PAUSED], [6000, PAUSED]])
  assert.deepEqual(got, [...Array(9).fill('obstacle'), null, null])
})

test('止まっている間は期限が延び、最後に止められた時刻から数える', () => {
  assert.deepEqual(run([[0, STOPPED], [4000, STOPPED], [8900, RELEASED], [9000, RELEASED]]),
    ['obstacle', 'obstacle', 'obstacle', null])
})

test('離れる向きに動けたら約 1 秒で消え、そのあと離しても一時停止しても出直さない', () => {
  assert.deepEqual(
    run([[0, STOPPED], [200, BACKING], [1100, BACKING], [1200, BACKING], [1500, RELEASED], [2000, PAUSED], [4000, PAUSED]]),
    ['obstacle', 'obstacle', 'obstacle', null, null, null, null])
})

test('消えたあとでも、また止められたら出る', () => {
  assert.deepEqual(run([[0, STOPPED], [100, BACKING], [1100, BACKING], [1500, STOPPED], [1600, RELEASED]]),
    ['obstacle', 'obstacle', null, 'obstacle', 'obstacle'])
})

test('短い点滅では消さない（動いた時間は続けて数える）', () => {
  assert.deepEqual(run([[0, STOPPED], [100, BACKING], [900, RELEASED], [1000, BACKING], [1900, BACKING], [2000, BACKING]]),
    ['obstacle', 'obstacle', 'obstacle', 'obstacle', 'obstacle', null])
})

test('モード・画面が変わったり、非常停止・異常になったら消え、戻っても出直さない', () => {
  for (const patch of [{ mode: 'IDLE' }, { screenId: 'S-01' }, { estopOrFault: true }]) {
    assert.deepEqual(run([[0, STOPPED], [100, { ...RELEASED, ...patch }], [200, RELEASED]]),
      ['obstacle', null, null], JSON.stringify(patch))
  }
})

test('対象の人が近い（person_close）ときは、残っていた障害物の理由も捨てる', () => {
  assert.deepEqual(run([[0, STOPPED], [100, { ...RELEASED, reason: 'person_close' }], [200, RELEASED]]),
    ['obstacle', 'person_close', null])
})

test('安全装置の STOP でない障害物の理由（追従）は、機体が消したらすぐ消す', () => {
  assert.deepEqual(run([[0, { reason: 'obstacle', limiterStatus: { action: 'PASS', out_linear: 0 } }], [100, RELEASED]]),
    ['obstacle', null])
})

test('描き直す時刻: 残している間は期限、動き出したら消える時刻、残していなければ無し', () => {
  const s = obstacleHoldStep(null, { ...BASE, ...STOPPED, nowMs: 0 })
  assert.equal(s.wakeAtMs, null) // 理由が生きている間は受信で描き直される
  const r = obstacleHoldStep(s.hold, { ...BASE, ...RELEASED, nowMs: 100 })
  assert.equal(r.wakeAtMs, 5000)
  assert.equal(obstacleHoldStep(r.hold, { ...BASE, ...BACKING, nowMs: 200 }).wakeAtMs, 1200)
  assert.equal(obstacleHoldStep(null, { ...BASE, ...RELEASED, nowMs: 0 }).wakeAtMs, null)
})
