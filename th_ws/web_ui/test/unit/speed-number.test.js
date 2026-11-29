// H1-3: 速度の数字の符号と桁（parts/speedNumber.js）。
// 停止付近の微小値（-0.001 → -0.00）は 0 として符号を付けない。
// sign + text の textContent は従来どおり（'−0.30'／'0.30'／'—'）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { speedParts } from '../../src/parts/speedNumber.js'

test('正は符号なし・負は −・桁は同じ', () => {
  assert.deepEqual(speedParts(0.3), { sign: '', text: '0.30' })
  assert.deepEqual(speedParts(-0.3), { sign: '−', text: '0.30' })
  assert.deepEqual(speedParts(0), { sign: '', text: '0.00' })
})

test('停止付近の微小値（-0.00 になるもの）は 0 として符号を付けない', () => {
  assert.deepEqual(speedParts(-0.001), { sign: '', text: '0.00' })
  assert.deepEqual(speedParts(-0.004), { sign: '', text: '0.00' })
  assert.deepEqual(speedParts(0.001), { sign: '', text: '0.00' })
  // 丸めた値が 0 でない負は符号を付ける
  assert.deepEqual(speedParts(-0.005), { sign: '−', text: '0.01' })
})

test('値なし・非数値は —', () => {
  assert.deepEqual(speedParts(null), { sign: '', text: '—' })
  assert.deepEqual(speedParts(undefined), { sign: '', text: '—' })
  assert.deepEqual(speedParts(NaN), { sign: '', text: '—' })
})
