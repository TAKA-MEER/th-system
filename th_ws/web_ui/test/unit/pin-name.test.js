// parts/pinName.js — ピンの画面に出す名前（Spec-webui.md §6.1・D150）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { pinName, autoPinName, hasOwnName } from '../../src/parts/pinName.js'

const pin = (id, kind = 'PANEL', name = '') => ({ id, kind, name })
const PINS = [pin('home', 'HOME'), pin('panel_1'), pin('panel_2'), pin('panel_3', 'PANEL', '北の扉')]

test('名前が無いピン: 地点は「地点 N」（いまの順番）、待機場所は「待機場所」', () => {
  assert.deepEqual(PINS.map((p) => pinName(p, PINS)), ['待機場所', '地点 1', '地点 2', '北の扉'])
})

test('順番を入れ替える・消すと自動の名前の番号が変わり、付けた名前は変わらない', () => {
  const swapped = [PINS[0], PINS[3], PINS[2], PINS[1]]
  assert.deepEqual(swapped.map((p) => pinName(p, swapped)), ['待機場所', '北の扉', '地点 2', '地点 3'])
  const removed = [PINS[0], PINS[2], PINS[3]]
  assert.equal(pinName(PINS[2], removed), '地点 1')
})

test('空白だけの名前・名前の欄が無いピンは空とみなす', () => {
  for (const name of ['', '  ', '　', null, undefined]) {
    assert.equal(hasOwnName({ name }), false)
    assert.equal(pinName({ ...PINS[1], name }, PINS), '地点 1')
  }
  assert.equal(pinName(pin('home', 'HOME', ' '), PINS), '待機場所')
})

test('番号が決まらない（一覧に無い）間は番号を付けず、id は出さない', () => {
  assert.equal(pinName(pin('panel_9'), PINS), '地点')
  assert.equal(autoPinName(pin('panel_9'), []), '地点')
  assert.equal(autoPinName(PINS[3], PINS), '地点 3') // 名前の欄に薄く出すのは付けた名前があっても自動の方
})
