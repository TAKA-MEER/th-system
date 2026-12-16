// S-14「削除」の判定（#47 / SM-3.1.2-160）の unit。
// screens/s14Delete.js の純関数と、待ち・呼び直しの制御を試す。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  shouldCloseOpenRoute, isRouteInUseMessage,
  waitForRouteSel, deleteWithInUseRetry,
} from '../../src/screens/s14Delete.js'

test('開いている経路を一時停止中に選んだときだけ再生を終える', () => {
  assert.equal(shouldCloseOpenRoute('r1', 'r1', 'PAUSE'), true)
  // 別の経路
  assert.equal(shouldCloseOpenRoute('r2', 'r1', 'PAUSE'), false)
  // 開いている経路でも一時停止中でない
  for (const st of ['RUN', 'LOCALIZE', 'READY', 'ROUTE_SEL', 'SAVED', null]) {
    assert.equal(shouldCloseOpenRoute('r1', 'r1', st), false, `state=${String(st)}`)
  }
  // 開いている経路が無い／選んでいない
  assert.equal(shouldCloseOpenRoute('r1', null, 'PAUSE'), false)
  assert.equal(shouldCloseOpenRoute(null, 'r1', 'PAUSE'), false)
})

test('「使われています」のときだけ呼び直しの対象になる', () => {
  assert.equal(isRouteInUseMessage('この経路は使われています（再生中・教示中）: r1'), true)
  assert.equal(isRouteInUseMessage('その経路は存在しません: r1'), false)
  assert.equal(isRouteInUseMessage(''), false)
  assert.equal(isRouteInUseMessage(undefined), false)
})

test('ROUTE_SEL になるまで待つ', async () => {
  const seq = ['PAUSE', 'PAUSE', 'ROUTE_SEL']
  let i = 0
  const ok = await waitForRouteSel(() => seq[Math.min(i++, seq.length - 1)], {
    timeoutMs: 3000, pollMs: 100, sleep: async () => {},
  })
  assert.equal(ok, true)
})

test('ROUTE_SEL が来なければ上限で打ち切る', async () => {
  let sleeps = 0
  const ok = await waitForRouteSel(() => 'PAUSE', {
    timeoutMs: 300, pollMs: 100,
    sleep: async () => { sleeps += 1 },
  })
  assert.equal(ok, false)
  assert.equal(sleeps, 3)
})

test('1 回目が使われていますなら呼び直して成功する', async () => {
  const calls = []
  const fn = async (id) => {
    calls.push(id)
    return calls.length === 1
      ? { success: false, message: 'この経路は使われています（再生中・教示中）: r1' }
      : { success: true, message: '' }
  }
  const res = await deleteWithInUseRetry(fn, 'r1', {
    retryMs: 200, retryWindowMs: 2000, sleep: async () => {},
  })
  assert.equal(res.success, true)
  assert.deepEqual(calls, ['r1', 'r1'])
})

test('使われています以外の失敗では呼び直さない', async () => {
  const calls = []
  const fn = async (id) => {
    calls.push(id)
    return { success: false, message: 'その経路は存在しません: r1' }
  }
  const res = await deleteWithInUseRetry(fn, 'r1', {
    retryMs: 200, retryWindowMs: 2000, sleep: async () => {},
  })
  assert.equal(res.success, false)
  assert.deepEqual(calls, ['r1'])
})

test('呼び直しは合計 2 秒以内で打ち切る', async () => {
  let n = 0
  const fn = async () => {
    n += 1
    return { success: false, message: 'この経路は使われています: r1' }
  }
  const res = await deleteWithInUseRetry(fn, 'r1', {
    retryMs: 200, retryWindowMs: 2000, sleep: async () => {},
  })
  assert.equal(res.success, false)
  // 初回 + 2000/200 回の呼び直し
  assert.equal(n, 1 + 2000 / 200)
})
