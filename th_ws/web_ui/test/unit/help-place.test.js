import { test } from 'node:test'
import assert from 'node:assert/strict'
import { HELP_GAP, intersects, placeHelp, segmentHits } from '../../src/parts/helpPlace.js'

const R = (x, y, w, h) => ({ x, y, w, h })
const area = R(0, 134, 1280, 586)
const main = R(14, 210, 850, 496)

test('主表示の中のボタンは、すぐそばに出して三角でつなぐ', () => {
  const anchor = R(300, 600, 160, 60)
  const p = placeHelp({ size: { w: 330, h: 280 }, anchor, area, main, hard: [], soft: [] })
  assert.ok(p.triangle && !p.line)
  assert.equal(p.y + 280 + HELP_GAP, anchor.y)
})

test('右列のボタンは主表示の上に出し、ほかのボタンを避けて線でつなぐ', () => {
  const anchor = R(880, 400, 180, 60)
  const hard = [R(880, 300, 380, 80), R(1070, 400, 190, 60), R(880, 480, 380, 220)]
  const p = placeHelp({ size: { w: 330, h: 280 }, anchor, area, main, hard, soft: [] })
  assert.ok(p.x + 330 <= main.x + main.w)
  assert.ok(p.line || p.triangle)
  for (const h of hard) assert.equal(intersects(R(p.x, p.y, 330, 280), h), false)
})

test('線が矩形を通るか', () => {
  assert.equal(segmentHits([0, 50], [100, 50], R(40, 40, 20, 20)), true)
  assert.equal(segmentHits([0, 10], [100, 10], R(40, 40, 20, 20)), false)
})
