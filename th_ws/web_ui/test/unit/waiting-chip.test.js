// D122（#39）: 障害物で止まっている間の札「障害物待ち」の判定（limits.js の waitingChip）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { waitingChip, OBSTACLE_WAIT_STATES, OBSTACLE_WAIT_HOLD_MS } from '../../src/shell/limits.js'
import { OBSTACLE_WAIT_LABEL } from '../../src/i18n/states.js'

const STOP = { action: 'STOP' }
const PASS = { action: 'PASS' }

function st(mode, state, extra = {}) {
  return { mode, state, zone: 'OUT', speed_limit: 'v_max', ...extra }
}

test('語は「障害物待ち」、対象は走行中・移動中・待機場所へ移動中・旋回中の 4 つ', () => {
  assert.equal(OBSTACLE_WAIT_LABEL, '障害物待ち')
  assert.deepEqual([...OBSTACLE_WAIT_STATES].sort(), ['ADJUST', 'NAV', 'RETURN', 'RUN'])
  assert.equal(OBSTACLE_WAIT_HOLD_MS, 500)
})

test('対象の 4 状態は STOP の間すぐ「障害物待ち」になる', () => {
  for (const s of [
    st('FOLLOW', 'RUN'), st('MANUAL', 'RUN'), st('REPLAY', 'RUN'),
    st('PANEL_NAV', 'NAV'), st('PREP', 'RETURN'), st('AT_PANEL', 'ADJUST'), st('AUTO_MEASURE', 'ADJUST'),
  ]) {
    const r = waitingChip({ state: s, limiterStatus: STOP, nowMs: 1000 })
    assert.equal(r.shown, true, `${s.mode}/${s.state}`)
    assert.equal(r.active, true, `${s.mode}/${s.state}`)
    assert.deepEqual(r.hold, { key: `${s.mode}:${s.state}`, untilMs: 1500 })
  }
})

test('REC・PAUSE・BLOCKED などほかの状態は STOP でも対象にしない', () => {
  for (const s of [
    st('TEACH_MANUAL', 'REC'), st('TEACH_FOLLOW', 'REC'), st('FOLLOW', 'PAUSE'),
    st('MANUAL', 'PAUSE'), st('PANEL_NAV', 'BLOCKED'), st('PANEL_NAV', 'ALIGN'),
    st('PREP', 'MAPPING'), st('IDLE', 'NONE'), st('AUTO_MEASURE', 'WORKING'),
  ]) {
    const r = waitingChip({ state: s, limiterStatus: STOP, nowMs: 1000 })
    assert.equal(r.shown, false, `${s.mode}/${s.state}`)
    assert.equal(r.hold, null)
  }
})

test('STOP でなければ出さない（PASS・ZERO_STALE・未受信）', () => {
  const s = st('FOLLOW', 'RUN')
  for (const lim of [PASS, { action: 'ZERO_STALE' }, null]) {
    assert.equal(waitingChip({ state: s, limiterStatus: lim, nowMs: 1000 }).shown, false)
  }
})

test('状態が未受信なら出さない', () => {
  assert.equal(waitingChip({ state: null, limiterStatus: STOP, nowMs: 1000 }).shown, false)
})

test('STOP が消えてから 0.5 秒は保ち、境界を過ぎたら元に戻す', () => {
  const s = st('FOLLOW', 'RUN')
  const on = waitingChip({ state: s, limiterStatus: STOP, nowMs: 1000 })
  assert.equal(on.active, true)
  // STOP が続く間は保ちの終わりが更新される
  const stillOn = waitingChip({ state: s, limiterStatus: STOP, nowMs: 1200, prev: on.hold })
  assert.equal(stillOn.hold.untilMs, 1700)
  // PASS に戻った直後はまだ「障害物待ち」（active ではない）
  const held = waitingChip({ state: s, limiterStatus: PASS, nowMs: 1300, prev: stillOn.hold })
  assert.equal(held.shown, true)
  assert.equal(held.active, false)
  assert.equal(held.hold.untilMs, 1700)
  // 境界の直前は残り、境界で戻る
  assert.equal(waitingChip({ state: s, limiterStatus: PASS, nowMs: 1699, prev: held.hold }).shown, true)
  const done = waitingChip({ state: s, limiterStatus: PASS, nowMs: 1700, prev: held.hold })
  assert.equal(done.shown, false)
  assert.equal(done.hold, null)
})

test('状態が変わったら保ちを待たずすぐやめる（一時停止など）', () => {
  const s = st('MANUAL', 'RUN')
  const on = waitingChip({ state: s, limiterStatus: STOP, nowMs: 1000 })
  const paused = waitingChip({ state: st('MANUAL', 'PAUSE'), limiterStatus: PASS, nowMs: 1010, prev: on.hold })
  assert.equal(paused.shown, false)
  assert.equal(paused.hold, null)
})

test('モードが変わったら保ちを待たずすぐやめる', () => {
  const on = waitingChip({ state: st('FOLLOW', 'RUN'), limiterStatus: STOP, nowMs: 1000 })
  const moved = waitingChip({ state: st('REPLAY', 'RUN'), limiterStatus: PASS, nowMs: 1010, prev: on.hold })
  assert.equal(moved.shown, false)
})

test('異常（fault.active）の間は STOP でも出さず、保ちも捨てる', () => {
  const s = st('FOLLOW', 'RUN')
  const on = waitingChip({ state: s, limiterStatus: STOP, nowMs: 1000 })
  const faulted = waitingChip({ state: s, limiterStatus: PASS, faultActive: true, nowMs: 1010, prev: on.hold })
  assert.equal(faulted.shown, false)
  assert.equal(faulted.hold, null)
  assert.equal(waitingChip({ state: s, limiterStatus: STOP, faultActive: true, nowMs: 1010 }).shown, false)
  // 解消して STOP が続いているならすぐ戻す
  assert.equal(waitingChip({ state: s, limiterStatus: STOP, faultActive: false, nowMs: 1020 }).shown, true)
})

test('在席未確認（zone=NA かつ speed_limit=stop）は障害物ではないので出さない', () => {
  const s = st('FOLLOW', 'RUN', { zone: 'NA', speed_limit: 'stop' })
  assert.equal(waitingChip({ state: s, limiterStatus: STOP, nowMs: 1000 }).shown, false)
  // zone=NA でも speed_limit が stop でなければ在席未確認ではない
  assert.equal(waitingChip({ state: st('FOLLOW', 'RUN', { zone: 'NA', speed_limit: 'v_max' }), limiterStatus: STOP, nowMs: 1000 }).shown, true)
  // 保ちの途中で在席未確認になったら即やめる
  const on = waitingChip({ state: st('FOLLOW', 'RUN'), limiterStatus: STOP, nowMs: 1000 })
  const lost = waitingChip({ state: s, limiterStatus: PASS, nowMs: 1010, prev: on.hold })
  assert.equal(lost.shown, false)
})

test('STOP/PASS を 0.2 秒ごとに繰り返しても保ちでチラつかない', () => {
  const s = st('REPLAY', 'RUN')
  // 1000ms で STOP、以降 1500, 1700, 1900, ... のように
  // 「STOP が 0.5 秒以上空く」ことはないので、shown は true のまま。
  let prev = null
  let now = 1000
  let on = waitingChip({ state: s, limiterStatus: STOP, nowMs: now, prev })
  prev = on.hold
  assert.equal(on.shown, true)
  for (let i = 0; i < 10; i += 1) {
    now += 200
    const lim = i % 2 === 0 ? PASS : STOP
    const r = waitingChip({ state: s, limiterStatus: lim, nowMs: now, prev })
    assert.equal(r.shown, true, `now=${now} lim=${lim.action}`)
    prev = r.hold
  }
  // 最後の STOP（now=3000）から 0.5 秒経ったら戻る
  assert.equal(waitingChip({ state: s, limiterStatus: PASS, nowMs: 3499, prev }).shown, true)
  assert.equal(waitingChip({ state: s, limiterStatus: PASS, nowMs: 3500, prev }).shown, false)
})
