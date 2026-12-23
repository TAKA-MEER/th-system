// 機体の印の形（parts/robotMark.js。Spec-webui.md §6.1・D146）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { robotMark, drawRobotMark } from '../../src/parts/robotMark.js'

const boxes = (half) => robotMark(half).layers.filter((l) => l.kind === 'box')

test('いちばん外の四角（黒の線）がちょうど実寸で、内側へ黒・白・濃い緑の順', () => {
  for (const half of [3, 9, 17, 33, 60]) {
    const b = boxes(half)
    assert.deepEqual(b.map((l) => l.fill), ['#1a1a1a', '#ffffff', '#1f7a35'])
    assert.equal(b[0].half, half)
    assert.ok(b[0].half > b[1].half && b[1].half > b[2].half && b[2].half >= 0, `half=${half}`)
  }
})

test('三角は白で、先端が前（+x）。後ろに切れ込みがあり、前後が見分けられる細長さ', () => {
  const { head, layers } = robotMark(17)
  assert.equal(layers.at(-1).kind, 'head')
  assert.equal(layers.at(-1).fill, '#ffffff')
  const [tip, a, notch, b] = head
  assert.ok(tip[0] > 0 && tip[1] === 0)
  assert.ok(a[0] < 0 && a[0] === b[0] && a[1] === -b[1])
  assert.ok(notch[0] > a[0] && notch[0] < 0, '後ろの辺が前へへこむ')
  assert.ok((tip[0] - a[0]) / (2 * a[1]) > 1.15, '奥行きが幅より長い')
})

test('ふつうの大きさでは三角が四角の緑に収まり、縁の外へ何も出ない', () => {
  for (const half of [10, 17, 33]) {
    const { head, layers } = robotMark(half)
    const green = boxes(half)[2].half
    for (const [x, y] of head) assert.ok(Math.abs(x) <= green && Math.abs(y) <= green, `half=${half}`)
    assert.equal(layers.filter((l) => l.grow > 0).length, 0)
  }
})

test('小さい表示でも三角は 11 px を保ち、四角の外にも濃い緑・白・黒の縁を回す', () => {
  for (const half of [1, 3, 6]) {
    const { head, layers } = robotMark(half)
    assert.ok(Math.abs(head[0][0] - head[1][0] - 11) < 1e-9)
    assert.deepEqual(layers.filter((l) => l.grow > 0).map((l) => l.fill), ['#1a1a1a', '#ffffff', '#1f7a35'])
    assert.equal(boxes(half)[0].half, half, '四角は実寸のまま')
  }
})

test('canvas にも同じ層を同じ順に描く', () => {
  const calls = []
  const ctx = new Proxy({}, {
    get: (t, k) => t[k] ?? ((...a) => { calls.push([k, a, t.fillStyle]) }),
    set: (t, k, v) => { t[k] = v; return true },
  })
  drawRobotMark(ctx, 17)
  const rects = calls.filter(([k]) => k === 'roundRect')
  assert.deepEqual(rects[0][1].slice(0, 4), [-17, -17, 34, 34])
  assert.deepEqual(calls.filter(([k]) => k === 'fill').map((c) => c[2]), ['#1a1a1a', '#ffffff', '#1f7a35', '#ffffff'])
})
