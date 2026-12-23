// 経路の一覧の並び・日時・形（Spec-webui §3.6「経路の一覧の行」。D157）。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  dateText, pointsFromXY, routeDateText, sortRoutes, thumbPoints, THUMB,
} from '../../src/parts/routeList.js'

const at = (...a) => ({ sec: new Date(...a).getTime() / 1000, nanosec: 0 })
const NOW = new Date(2026, 11, 24)

test('新しく記録した順。日時が同じ・無いものは名前で、無いものは後ろ', () => {
  const t = at(2026, 11, 21, 10, 42)
  const list = [
    { id: 'o2', name: '経路 10', recorded_at: { sec: 0, nanosec: 0 } },
    { id: 'b', name: '経路 B', recorded_at: t },
    { id: 'new', name: 'z', recorded_at: { ...t, nanosec: 5e8 } },
    { id: 'o1', name: '経路 2' },
    { id: 'a', name: '経路 A', recorded_at: t },
    { id: 'old', name: 'a', recorded_at: at(2025, 0, 1) },
  ]
  const want = ['new', 'a', 'b', 'old', 'o1', 'o2']
  assert.deepEqual(sortRoutes(list).map((r) => r.id), want)
  assert.deepEqual(sortRoutes([...list].reverse()).map((r) => r.id), want)
  assert.equal(list[0].id, 'o2', '元の一覧は並べ替えない')
})

test('日時は 12/21 10:42 の形。今年でなければ年を付け、無ければ空', () => {
  assert.equal(dateText(at(2026, 11, 21, 10, 42), NOW), '12/21 10:42')
  assert.equal(dateText(at(2026, 0, 3, 9, 5), NOW), '1/3 9:05')
  assert.equal(dateText(at(2025, 11, 21, 10, 42), NOW), '2025/12/21 10:42')
  for (const t of [undefined, null, { sec: 0, nanosec: 0 }]) assert.equal(dateText(t, NOW), '')
})

test('名前なしの経路は、名前に日時が入っているので日時を重ねない', () => {
  const t = at(2026, 11, 16, 17, 19)
  const id = 'route_20261216_171900'
  assert.equal(routeDateText({ id, name: id, recorded_at: t }, NOW), '')
  assert.equal(routeDateText({ id, name: '', recorded_at: t }, NOW), '')
  assert.equal(routeDateText({ id, name: '廊下', recorded_at: t }, NOW), '12/16 17:19')
})

test('x と y の長さが違う・足りない・数でない形は使わない', () => {
  assert.deepEqual(pointsFromXY([0, 1], [2, 3]), [{ x: 0, y: 2 }, { x: 1, y: 3 }])
  for (const [x, y] of [[[], []], [undefined, undefined], [[0], [0]], [[0, 1], [0]], [[0, null], [0, NaN]]]) {
    assert.deepEqual(pointsFromXY(x, y), [])
  }
})

test('小さな絵は上が +y で、縦横同じ倍率のまま枠の中に収まる', () => {
  const p = thumbPoints([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 2 }])
  assert.ok(p[2][1] < p[1][1], 'y が大きいほど上')
  assert.ok(Math.abs((p[1][0] - p[0][0]) / (p[1][1] - p[2][1]) - 5) < 1e-9)
  for (const [x, y] of p) {
    assert.ok(x >= THUMB.pad - 1e-9 && x <= THUMB.w - THUMB.pad + 1e-9)
    assert.ok(y >= THUMB.pad - 1e-9 && y <= THUMB.h - THUMB.pad + 1e-9)
  }
  // 動いていない経路でも割り算が壊れない
  assert.deepEqual(thumbPoints([{ x: 3, y: 3 }, { x: 3, y: 3 }]), [[36, 30], [36, 30]])
})
