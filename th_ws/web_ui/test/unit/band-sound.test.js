// 状態の帯の知らせから鳴らす音を決める純関数（Spec-webui.md §1.0.1「タブレットの音」。D132）。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  stepBandSound, initialBandSound, vibrationPattern, toneMs, TONE_SPECS, RED_REPEAT_MS, REFLASH_MS,
} from '../../src/shell/bandSound.js'
import { stateBandItems } from '../../src/shell/stateBand.js'

const red = (key) => ({ key, tone: 'red', icon: 'ng' })
const yellow = (key) => ({ key, tone: 'yellow', icon: 'warn' })
const done = (key) => ({ key, tone: 'white', icon: 'done' })

// 帯の一覧を時刻どおりに流し、各回の play を返す
function run(steps, common = {}) {
  let state = initialBandSound()
  const plays = []
  for (const [nowMs, items, extra = {}] of steps) {
    const r = stepBandSound(state, { nowMs, items, ready: true, ...common, ...extra })
    state = r.state
    plays.push(r.play)
  }
  return plays
}

test('赤は出た時に鳴り、残る間は 10 秒ごと、無くなれば止まる', () => {
  assert.equal(RED_REPEAT_MS, 10000)
  const items = [red('LIDAR_LOST')]
  assert.deepEqual(run([[0, items], [9999, items], [10000, items], [19999, items], [20000, items], [30000, []], [40000, []]]),
    ['red', null, 'red', null, 'red', null, null])
})

test('赤が無くなれば次の繰り返しの時刻も無くなる', () => {
  let r = stepBandSound(initialBandSound(), { nowMs: 0, items: [red('a')], ready: true })
  assert.equal(r.nextAtMs, 10000)
  r = stepBandSound(r.state, { nowMs: 100, items: [], ready: true })
  assert.equal(r.nextAtMs, null)
})

test('新しい赤が加わったら、繰り返しを待たずに鳴る。鳴っている最中なら重ねない', () => {
  const one = [red('LIDAR_LOST')]
  const two = [red('link_down'), red('LIDAR_LOST'), red('ESP32_DISCONNECTED')]
  assert.deepEqual(run([[0, one], [3000, two], [12999, two], [13000, two]]), ['red', 'red', null, 'red'])
  // 両方切れたが 2 件の通知に分かれて続けて届いても、二重に鳴らさない
  assert.deepEqual(run([[0, one], [100, two], [10000, two]]), ['red', null, 'red'])
})

test('帯の文や並びが変わっただけでは鳴らさない', () => {
  const a = [{ ...red('x'), name: 'a' }, { ...yellow('y'), name: 'b' }]
  const b = [{ ...yellow('y'), name: 'c', next: 'd' }, { ...red('x'), name: 'e' }]
  assert.deepEqual(run([[0, a], [1000, b], [2000, a]]), ['red', null, null])
})

test('黄は 1 回。5 秒以内に消えて出直しても鳴らさず、超えたら鳴らす（境目）', () => {
  assert.equal(REFLASH_MS, 5000)
  const items = [yellow('obstacle')]
  assert.deepEqual(run([[0, items], [60000, items]]), ['yellow', null])
  assert.deepEqual(run([[0, items], [1000, []], [1000 + 5000, items]]), ['yellow', null, null])
  assert.deepEqual(run([[0, items], [1000, []], [1000 + 5001, items]]), ['yellow', null, 'yellow'])
  // 出たり消えたりの間は、消えた時刻が新しくなるので鳴らない
  assert.deepEqual(run([[0, items], [3000, []], [6000, items], [9000, []], [12000, items]]),
    ['yellow', null, null, null, null])
  // 別の黄は黙らない
  assert.deepEqual(run([[0, items], [1000, []], [2000, [yellow('target_lost')]]]), ['yellow', null, 'yellow'])
})

test('白は「終わった」だけ 1 回。「保存しています」では鳴らさない', () => {
  const saving = stateBandItems({ save: { phase: 'saving', name: 'a' } })
  const saved = stateBandItems({ nowMs: 100, save: { phase: 'saved', name: 'a', meters: 1, savedAtMs: 0 } })
  assert.equal(saving.length, 1)
  assert.equal(saved.length, 1)
  assert.deepEqual(run([[0, saving], [100, saved], [200, saved], [5100, []]]), [null, 'white', null, null])
})

test('「自動ブレーキなし」は知らせに数えない', () => {
  const items = stateBandItems({ autoBrakeOff: true })
  assert.equal(items.length, 1)
  assert.deepEqual(run([[0, items]]), [null])
})

test('一度に 1 つ。赤を優先し、赤が鳴り始めたら黄と白は捨てる', () => {
  const all = [done('saved'), yellow('obstacle'), red('LIDAR_LOST')]
  assert.deepEqual(run([[0, all], [1000, all], [20000, [yellow('obstacle'), done('saved')]]]), ['red', null, null])
  // 赤が鳴っている最中に出た黄も捨てる
  assert.deepEqual(run([[0, [red('a')]], [100, [red('a'), yellow('y')]], [9000, [red('a'), yellow('y')]]]),
    ['red', null, null])
  // 黄と白が同時なら黄
  assert.deepEqual(run([[0, [done('saved'), yellow('y')]]]), ['yellow'])
  // 黄の最中の赤は鳴る
  assert.deepEqual(run([[0, [yellow('y')]], [50, [yellow('y'), red('a')]]]), ['yellow', 'red'])
  // 赤の合間（次の繰り返しまで）の新しい黄は鳴る
  assert.deepEqual(run([[0, [red('a')]], [3000, [red('a'), yellow('y')]]]), ['red', 'yellow'])
})

test('触れる前は鳴らさない。触れた時点で残る赤だけを鳴らす', () => {
  const both = [red('a'), yellow('y'), done('saved')]
  const off = { ready: false }
  assert.deepEqual(run([[0, both, off], [20000, both, off], [30000, both], [30100, both], [40000, both]]),
    [null, null, 'red', null, 'red'])
  // 黄・白は後から鳴らさない
  assert.deepEqual(run([[0, [yellow('y'), done('saved')], off], [100, [yellow('y'), done('saved')]]]), [null, null])
  // 触れる前に消えた赤は鳴らさない
  assert.deepEqual(run([[0, [red('a')], off], [100, [], off], [200, []]]), [null, null, null])
  // 音を出せない間は繰り返しの予定も持たない
  assert.equal(stepBandSound(initialBandSound(), { nowMs: 0, items: [red('a')], ready: false }).nextAtMs, null)
})

test('長く離れて戻っても、たまった分をまとめて鳴らさない', () => {
  assert.deepEqual(run([[0, [red('a')]], [95000, [red('a')]], [95100, [red('a')]]]), ['red', 'red', null])
})

const PRESSED = { pressedEstop: true }
const uiItems = stateBandItems({ mode: 'ESTOP', estopUi: true, estopFromUi: true })
const hwItems = stateBandItems({ mode: 'ESTOP', estopHw: true })

test('この端末で押した非常停止は、繰り返しも含めて鳴らさない。解除して確認を待つ間も', () => {
  assert.deepEqual(run([[0, uiItems, PRESSED], [10000, uiItems, PRESSED], [20000, uiItems], [30000, uiItems]]),
    [null, null, null, null])
  assert.equal(stepBandSound(initialBandSound(), { nowMs: 0, items: uiItems, ready: true, ...PRESSED }).nextAtMs, null)
})

test('別の端末・機体の非常停止は鳴る', () => {
  assert.deepEqual(run([[0, uiItems], [10000, uiItems]]), ['red', 'red'])
  assert.deepEqual(run([[0, hwItems]]), ['red'])
})

test('機体の非常停止ボタンは赤を 1 回鳴らし、10 秒ごとの繰り返しにしない（D138）', () => {
  assert.deepEqual(run([[0, hwItems], [10000, hwItems], [25000, hwItems]]), ['red', null, null])
  const r = stepBandSound(initialBandSound(), { nowMs: 0, items: hwItems, ready: true })
  assert.equal(r.nextAtMs, null)
})

test('音を出せない間に出た機体の非常停止ボタンは、触れた時点で残っていれば 1 回だけ鳴らす', () => {
  const off = { ready: false }
  assert.deepEqual(run([[0, [], off], [100, hwItems, off], [5000, hwItems, off],
    [6000, hwItems], [16000, hwItems], [26000, hwItems]]),
  [null, null, null, 'red', null, null])
  // 触れる前に消えたら鳴らさない
  assert.deepEqual(run([[0, hwItems, off], [1000, [], off], [9000, [], off], [10000, []]]),
    [null, null, null, null])
})

test('ほかの赤が残っていれば繰り返しは続き、機体の非常停止ボタンが後から加わったらすぐ 1 回鳴る', () => {
  const fault = [red('LIDAR_LOST')]
  const both = [...fault, ...hwItems]
  assert.deepEqual(run([[0, fault], [3000, both], [12999, both], [13000, both], [23000, both]]),
    ['red', 'red', null, 'red', 'red'])
  const fromStart = stateBandItems({ mode: 'ESTOP', estopHw: true, activeFaultTypes: ['LIDAR_LOST'] })
  assert.deepEqual(run([[0, fromStart], [9999, fromStart], [10000, fromStart], [20000, fromStart]]),
    ['red', null, 'red', 'red'])
})

test('ほかの赤が消えて機体の非常停止ボタンだけが残ったら、繰り返しを止めて鳴らし直さない', () => {
  const fault = [red('LIDAR_LOST')]
  const both = [...fault, ...hwItems]
  assert.deepEqual(run([[0, fault], [5000, both], [6000, hwItems], [16000, hwItems], [26000, hwItems]]),
    ['red', 'red', null, null, null])
})

test('故障の赤が鳴っている最中に機体の非常停止ボタンが加わっても、音を重ねない', () => {
  const fault = [red('LIDAR_LOST')]
  const both = [...fault, ...hwItems]
  const r = stepBandSound(initialBandSound(), { nowMs: 0, items: fault, ready: true })
  assert.equal(r.play, 'red')
  assert.ok(100 < toneMs(TONE_SPECS.red))
  const r2 = stepBandSound(r.state, { nowMs: 100, items: both, ready: true })
  assert.equal(r2.play, null)
})

test('赤の音の途中で加わった機体の非常停止ボタンは、故障が消えても鳴らし直さない', () => {
  const fault = [red('LIDAR_LOST')]
  const both = [...fault, ...hwItems]
  const afterTone = toneMs(TONE_SPECS.red) + 100
  assert.deepEqual(run([[0, fault], [100, both], [afterTone, hwItems], [afterTone + 10000, hwItems]]),
    ['red', null, null, null])
})

test('機体の非常停止ボタンを離して押し直すと、また 1 回鳴らす', () => {
  assert.deepEqual(run([[0, hwItems], [10000, hwItems], [11000, []], [12000, hwItems], [22000, hwItems]]),
    ['red', null, null, 'red', null])
})

test('押したあとも、無関係の故障と機体のボタンは鳴る', () => {
  const withFault = stateBandItems({ mode: 'ESTOP', estopUi: true, activeFaultTypes: ['LIDAR_LOST'] })
  assert.deepEqual(run([[0, uiItems], [100, withFault]], PRESSED), [null, 'red'])
  const withHw = stateBandItems({ mode: 'ESTOP', estopUi: true, estopHw: true })
  assert.deepEqual(run([[0, uiItems], [100, withHw], [10100, withHw]], PRESSED), [null, 'red', null])
  assert.deepEqual(run([[0, [yellow('obstacle')]]], PRESSED), ['yellow'])
})

test('一度消えれば、次の非常停止はまた鳴る', () => {
  assert.deepEqual(run([[0, uiItems, PRESSED], [100, []], [20000, uiItems]]), [null, null, 'red'])
})

test('振動は音と同じ区切り。上がる音は高さの違う 2 音', () => {
  assert.deepEqual(vibrationPattern(TONE_SPECS.red), [250, 120, 250])
  assert.deepEqual(vibrationPattern(TONE_SPECS.yellow), [250])
  assert.deepEqual(vibrationPattern(TONE_SPECS.white), [140, 40, 140])
  assert.equal(toneMs(TONE_SPECS.red), 620)
  const [a, b] = TONE_SPECS.white.freq
  assert.ok(b > a)
  assert.ok(TONE_SPECS.red.freq < TONE_SPECS.yellow.freq)
})
