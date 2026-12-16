// SG-B8: 効いている値と保存済み上書きの差分表示（ros/useParamsOverrides.js
// の pendingDiff）。差があるものだけを names 順に抜き出す。
import test from 'node:test'
import assert from 'node:assert/strict'
import { pendingDiff, saveChanges, nextBootValue } from '../../src/ros/paramsPending.js'

const NAMES = ['speed_preset_low', 'speed_preset_mid', 'speed_preset_high']

test('差が無いときは空（再起動の必要なし）', () => {
  const eff = { speed_preset_low: 0.27, speed_preset_mid: 0.55, speed_preset_high: 1.0 }
  assert.deepEqual(pendingDiff(NAMES, eff, {}), [])
})

test('保存済みでまだ効いていない値だけを抜き出す', () => {
  const eff = { speed_preset_low: 0.27, speed_preset_mid: 0.55, speed_preset_high: 1.0 }
  const pending = { speed_preset_mid: 0.6 }
  assert.deepEqual(pendingDiff(NAMES, eff, pending), [
    { name: 'speed_preset_mid', effective: 0.55, pending: 0.6 },
  ])
})

test('pending が null でも落ちない', () => {
  const eff = { speed_preset_low: 0.27 }
  assert.deepEqual(pendingDiff(['speed_preset_low'], eff, null), [])
  assert.deepEqual(pendingDiff(['speed_preset_low'], eff, undefined), [])
})

// 保存の判定: 比べる相手は「次に効く値」（pending があれば pending、無ければ effective）。
test('次に効く値: pending があれば pending、無ければ effective', () => {
  const eff = { a: 0.55, b: 'on' }
  assert.equal(nextBootValue('a', eff, { a: 0.45 }), 0.45)
  assert.equal(nextBootValue('a', eff, {}), 0.55)
  assert.equal(nextBootValue('a', eff, null), 0.55)
  assert.equal(nextBootValue('b', eff, { a: 0.45 }), 'on')
})

test('保存: pending がある状態で effective の値へ戻すと送られる（0.55→0.45 保存のあと 0.55 へ戻す）', () => {
  const eff = { speed_preset_mid: 0.55 }
  const pending = { speed_preset_mid: 0.45 }
  assert.deepEqual(saveChanges(['speed_preset_mid'], { speed_preset_mid: 0.55 }, eff, pending),
    { speed_preset_mid: 0.55 })
  // pending と同じ値なら送らない
  assert.deepEqual(saveChanges(['speed_preset_mid'], { speed_preset_mid: 0.45 }, eff, pending), {})
})

test('保存: pending が無ければ effective と比べる（従来どおり送らない）', () => {
  const eff = { speed_preset_mid: 0.55, a: 'on' }
  assert.deepEqual(saveChanges(['speed_preset_mid'], { speed_preset_mid: 0.55 }, eff, {}), {})
  assert.deepEqual(saveChanges(['speed_preset_mid'], { speed_preset_mid: 0.65 }, eff, {}),
    { speed_preset_mid: 0.65 })
  assert.deepEqual(saveChanges(['a'], { a: 'off' }, eff, {}), { a: 'off' })
  assert.deepEqual(saveChanges(['a'], { a: 'on' }, eff, null), {})
})

test('保存: draft に無い名前は送らない', () => {
  assert.deepEqual(saveChanges(['x'], {}, { x: 1 }, { x: 2 }), {})
  assert.deepEqual(saveChanges(['x'], null, { x: 1 }, { x: 2 }), {})
})

test('前回起動時に適用済みの値は pending に入らない（サーバ側の約束）', () => {
  // /params/get が適用済みを pending から外して返すので、ここでは
  // pending に残ったものは全部「次回から」と表示してよい。
  const eff = { speed_preset_low: 0.3, speed_preset_mid: 0.55, speed_preset_high: 1.0 }
  const pending = { speed_preset_low: 0.35 }
  const diffs = pendingDiff(NAMES, eff, pending)
  assert.equal(diffs.length, 1)
  assert.equal(diffs[0].effective, 0.3)
  assert.equal(diffs[0].pending, 0.35)
})
