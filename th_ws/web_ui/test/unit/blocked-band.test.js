// D136: 経路が塞がれた知らせの寿命と時間（shell/blockedBand.js）。
// 変異: 時間が 0 に戻る／端末の時計で数える／短い往復で消える／案内を無視する。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  stepBlocked, leaveBlocked, blockedShown, blockedElapsedMs, formatBlockedElapsed,
  BLOCKED_BRIDGE_MS, BLOCKED_MODES,
} from '../../src/shell/blockedBand.js'

const at = (stateName, localMs, extra = {}) => ({ mode: 'PANEL_NAV', stateName, sinceMs: 1000, localMs, ...extra })
const run = (steps) => steps.reduce((ep, s) => stepBlocked(ep, s), null)

test('時間の書き方: 60 秒未満は秒だけ、負と数でない値は 0 秒', () => {
  const f = formatBlockedElapsed
  assert.deepEqual([0, 9999, 10000, 59999, 60000, 80000, 540000, 600000].map(f),
    ['0 秒', '9 秒', '10 秒', '59 秒', '1 分 0 秒', '1 分 20 秒', '9 分 0 秒', '10 分 0 秒'])
  assert.equal(f(-5000), '0 秒')
  assert.equal(f(NaN), '0 秒')
})

test('時間は機体の時計の差。端末の時計がずれていても変わらず、負にならない', () => {
  const ep = run([at('BLOCKED', 9e12)])
  assert.equal(blockedElapsedMs(ep, { robotMs: 81000, localMs: 9e12 + 5 }), 80000)
  assert.equal(blockedElapsedMs(ep, { robotMs: 81000, localMs: 3 }), 80000)
  assert.equal(blockedElapsedMs(ep, { robotMs: 500, localMs: 0 }), 0)
})

test('機体の時刻が無いときは、見始めから端末の時計で数える', () => {
  const ep = run([at('BLOCKED', 5000, { sinceMs: null })])
  assert.equal(blockedElapsedMs(ep, { localMs: 12000 }), 7000)
})

test('塞がれるのは 4 つのモードの BLOCKED だけ。一時停止・向き合わせ・ほかの状態で終わる', () => {
  for (const mode of BLOCKED_MODES) assert.ok(stepBlocked(null, { mode, stateName: 'BLOCKED' }), mode)
  assert.equal(stepBlocked(null, { mode: 'REPLAY', stateName: 'BLOCKED' }), null)
  assert.equal(stepBlocked(null, at('NAV', 0)), null)
  for (const st of ['PAUSE', 'ALIGN', 'POINT', 'WAIT_CLEAR', null]) {
    assert.equal(run([at('BLOCKED', 0), at(st, 1)]), null, String(st))
  }
})

test('短い往復は帯を消さず、時間も続ける', () => {
  let ep = run([at('BLOCKED', 0), at('NAV', 100)])
  assert.equal(blockedShown(ep, 100 + BLOCKED_BRIDGE_MS - 1), true)
  assert.equal(blockedShown(ep, 100 + BLOCKED_BRIDGE_MS), false)
  ep = stepBlocked(ep, at('BLOCKED', 1500, { sinceMs: 9000 }))
  assert.equal(ep.startMs, 1000)
})

test('走り出してから塞がれたら数え直す', () => {
  const ep = run([at('BLOCKED', 0), at('NAV', 100), at('BLOCKED', 100 + BLOCKED_BRIDGE_MS, { sinceMs: 30000 })])
  assert.equal(ep.startMs, 30000)
  assert.equal(ep.noPath, false)
})

test('別の道が無かった: 案内が状態より先でも後でも、時間は続きから', () => {
  const before = run([at('BLOCKED', 0), at('NAV', 100), at('NAV', 200, { noPathSeq: 1 }),
    at('BLOCKED', 9000, { sinceMs: 30000, noPathSeq: 1 })])
  assert.equal(before.startMs, 1000)
  assert.equal(before.noPath, true)
  const after = run([at('BLOCKED', 0), at('NAV', 100), at('BLOCKED', 9000, { sinceMs: 30000 }),
    at('BLOCKED', 9100, { sinceMs: 30000, noPathSeq: 1 })])
  assert.equal(after.startMs, 1000)
  assert.equal(after.noPath, true)
})

test('「別の道は見つかりませんでした」は走り出すと消える', () => {
  const ep = run([at('BLOCKED', 0), at('BLOCKED', 1, { noPathSeq: 1 }), at('NAV', 2, { noPathSeq: 1 }),
    at('BLOCKED', 3, { noPathSeq: 1 })])
  assert.equal(ep.noPath, false)
})

test('モードが替わったら別の塞がれ。古い案内は持ち越さない', () => {
  const ep = run([at('BLOCKED', 0), { mode: 'HOME_NAV', stateName: 'BLOCKED', sinceMs: 7000, localMs: 1, noPathSeq: 3 }])
  assert.equal(ep.startMs, 7000)
  assert.equal(ep.noPath, false)
})

test('別の行き先へ出発したら、走り出した時点で消える。塞がれ直しは 0 から', () => {
  const left = leaveBlocked(run([at('BLOCKED', 0)]))
  assert.equal(stepBlocked(left, at('BLOCKED', 1)).startMs, 1000)
  assert.equal(stepBlocked(left, at('NAV', 1)), null)
  assert.equal(stepBlocked(left, at('BLOCKED', 1, { sinceMs: 30000 })).startMs, 30000)
  assert.equal(leaveBlocked(run([at('BLOCKED', 0), at('NAV', 1)])), null)
})
