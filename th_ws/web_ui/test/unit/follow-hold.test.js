// D147: 追従が自分から止まった理由（/follow/hold）の途絶・帯・札の判定。
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseFollowHold, freshFollowHold, FOLLOW_HOLD_STALE_MS } from '../../src/ros/followHold.js'
import { stopReason, waitingChip, obstacleHoldReason, followStopKind } from '../../src/shell/limits.js'
import { stateBandItems } from '../../src/shell/stateBand.js'

const ATTRS = { FOLLOW: { run_state: 'RUN' }, TEACH_FOLLOW: { run_state: 'REC' }, REPLAY: { run_state: 'RUN' } }
const st = (mode, state, extra = {}) => ({ mode, state, zone: 'OUT', speed_limit: 'v_max', ...extra })
const FOLLOW = st('FOLLOW', 'RUN')
const TEACH = st('TEACH_FOLLOW', 'REC')
const PASS = { action: 'PASS' }
const STOP = { action: 'STOP' }
const obstacle = { reason: 'obstacle' }
const close = { reason: 'person_close' }
const bandKeys = (stopReasonKey) => stateBandItems({ stopReasonKey }).map((i) => i.key)

test('1 通の読み取り: 点は x/y だけ、時刻は header.stamp、受信時刻は画面の時計', () => {
  const header = { stamp: { sec: 12, nanosec: 500000000 }, frame_id: 'base_link' }
  const h = parseFollowHold({ header, reason: 'obstacle', points: [{ x: 1, y: -0.5, z: 0 }] }, 7000)
  assert.deepEqual(h.points, [{ x: 1, y: -0.5 }])
  assert.equal(h.reason, 'obstacle')
  assert.equal(h.stampSec, 12.5)
  assert.equal(h.header, header)
  assert.equal(h.receivedAtMs, 7000)
  assert.equal(parseFollowHold(null, 0), null)
  assert.equal(parseFollowHold(undefined, 0), null)
})

test('途絶: 0.9 秒では残り、1.0 秒からは null', () => {
  const h = parseFollowHold({ reason: 'obstacle' }, 10000)
  assert.equal(FOLLOW_HOLD_STALE_MS, 1000)
  assert.equal(freshFollowHold(h, 10900), h)
  assert.equal(freshFollowHold(h, 11000), null)
  assert.equal(freshFollowHold(h, 11100), null)
  assert.equal(freshFollowHold(null, 0), null)
})

test('理由は FOLLOW・TEACH_FOLLOW だけに効く', () => {
  assert.equal(followStopKind(FOLLOW, obstacle), 'obstacle')
  assert.equal(followStopKind(TEACH, close), 'person_close')
  assert.equal(followStopKind(FOLLOW, { reason: '' }), null)
  assert.equal(followStopKind(FOLLOW, null), null)
  assert.equal(followStopKind(st('REPLAY', 'RUN'), obstacle), null)
  assert.equal(stopReason(st('REPLAY', 'RUN'), PASS, null, ATTRS, obstacle), null)
  assert.equal(stopReason(st('REPLAY', 'RUN'), STOP, null, ATTRS, close), 'obstacle')
})

for (const [name, state] of [['FOLLOW', FOLLOW], ['TEACH_FOLLOW', TEACH]]) {
  test(`${name}: obstacle は安全装置が PASS・未受信でも帯に出る`, () => {
    for (const lim of [PASS, null]) {
      const r = stopReason(state, lim, null, ATTRS, obstacle)
      assert.equal(r, 'obstacle')
      assert.deepEqual(bandKeys(r), ['obstacle'])
    }
  })

  test(`${name}: person_close は安全装置が STOP でも帯に何も出さない`, () => {
    for (const lim of [STOP, PASS, null]) {
      const r = stopReason(state, lim, null, ATTRS, close)
      assert.equal(r, 'person_close')
      assert.deepEqual(bandKeys(r), [])
    }
  })

  test(`${name}: 届いていない・途絶・理由が空なら安全装置の STOP だけで決める`, () => {
    for (const hold of [null, { reason: '' }]) {
      assert.equal(stopReason(state, STOP, null, ATTRS, hold), 'obstacle')
      assert.equal(stopReason(state, PASS, null, ATTRS, hold), null)
    }
  })
}

test('厳しい理由は追従の理由より先に出る', () => {
  for (const hold of [obstacle, close]) {
    assert.equal(stopReason(st('FOLLOW', 'BLOCKED'), PASS, null, ATTRS, hold), 'blocked')
    assert.equal(stopReason(FOLLOW, PASS, { active: true }, ATTRS, hold), 'fault')
    assert.equal(stopReason(st('FOLLOW', 'RUN', { zone: 'NA', speed_limit: 'stop' }), PASS, null, ATTRS, hold), 'presence')
    assert.equal(stopReason(FOLLOW, { action: 'BLOCKED_UNCALIBRATED' }, null, ATTRS, hold), 'uncalibrated')
    // 走るはずでない間は出さない
    assert.equal(stopReason(st('FOLLOW', 'PAUSE'), PASS, null, ATTRS, hold), null)
    assert.equal(stopReason(st('ESTOP', 'NONE'), PASS, null, ATTRS, hold), null)
  }
})

test('帯の 5 秒の保ちで残っていた障害物の文は、person_close で消える', () => {
  const base = { holdUntilMs: 10000, heldMode: 'FOLLOW', heldScreenId: 'S-10', mode: 'FOLLOW', screenId: 'S-10', nowMs: 6000 }
  assert.equal(obstacleHoldReason({ ...base, reason: null }), 'obstacle')
  assert.equal(obstacleHoldReason({ ...base, reason: 'person_close' }), 'person_close')
})

test('札: obstacle は安全装置が PASS でも出し、消えてから 0.5 秒保つ', () => {
  const on = waitingChip({ state: FOLLOW, limiterStatus: PASS, nowMs: 1000, followHold: obstacle })
  assert.equal(on.shown, true)
  assert.equal(on.active, true)
  const kept = waitingChip({ state: FOLLOW, limiterStatus: PASS, nowMs: 1499, prev: on.hold, followHold: null })
  assert.equal(kept.shown, true)
  const off = waitingChip({ state: FOLLOW, limiterStatus: PASS, nowMs: 1500, prev: on.hold, followHold: null })
  assert.equal(off.shown, false)
})

test('札: person_close は STOP でも保ちの間でも出さない', () => {
  const on = waitingChip({ state: FOLLOW, limiterStatus: STOP, nowMs: 1000 })
  const r = waitingChip({ state: FOLLOW, limiterStatus: STOP, nowMs: 1100, prev: on.hold, followHold: close })
  assert.deepEqual(r, { shown: false, active: false, hold: null })
})

test('札: 教示（追従）の「経路を作成中」は変えない。追従以外は理由を見ない。異常が先', () => {
  assert.equal(waitingChip({ state: TEACH, limiterStatus: PASS, followHold: obstacle }).shown, false)
  assert.equal(waitingChip({ state: st('MANUAL', 'RUN'), limiterStatus: PASS, followHold: obstacle }).shown, false)
  assert.equal(waitingChip({ state: st('MANUAL', 'RUN'), limiterStatus: STOP, followHold: close }).shown, true)
  assert.equal(waitingChip({ state: FOLLOW, limiterStatus: PASS, faultActive: true, followHold: obstacle }).shown, false)
})
