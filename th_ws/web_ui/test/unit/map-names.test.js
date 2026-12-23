// 地図の印の名前の置き場所（parts/mapNames.js。Spec-webui.md §6.1・D145）と
// 教示の始点の印（screens/recordStart.js。D146）。側を選ぶ決まりは label-place.test.js。
import test from 'node:test'
import assert from 'node:assert/strict'
import { placeName, nameWidth } from '../../src/parts/mapNames.js'
import { recordStart } from '../../src/screens/recordStart.js'

const mark = { x: 200, y: 200, half: 12 }
const at = (x, y, half = 17, yaw = 0) => ({ x, y, yaw, half })
const place = (robot, extra = {}) => placeName({ mark, name: '盤 A-1', number: 1, robot, ...extra })

test('機体が離れていれば下・番号なし', () => {
  const n = place(at(300, 300))
  assert.equal(n.side, 'below')
  assert.equal(n.text, '盤 A-1')
  assert.equal(n.anchor, 'middle')
  assert.ok(n.y > 12)
})

test('番号が隠れるときは「1　盤 A-1」。番号の無い印には付けない', () => {
  assert.equal(place(at(200, 205)).text, '1　盤 A-1')
  assert.equal(place(at(200, 205), { number: null, name: '待機場所' }).text, '待機場所')
})

test('機体が印の真上で 4 つの側が全部重なるときは、機体の外まで離す', () => {
  const n = place(at(200, 200, 25))
  assert.equal(n.side, 'below')
  assert.ok(n.y - 13.5 >= 25, `文字の上端 ${n.y - 13.5} が機体の下端 25 より下`)
  // 離すと枠の外へ出るなら離さない
  const b = place(at(200, 200, 25), { bounds: { x: 0, y: 0, w: 400, h: 235 } })
  assert.ok(b.y < n.y)
})

test('向きの三角が出ている側では、名前を三角の先に置く', () => {
  const plain = place(null)
  const down = placeName({ mark: { ...mark, outline: [[0, 24]] }, name: '盤 A-1' })
  assert.equal(down.side, 'below')
  assert.equal(down.y - plain.y, 12)
})

test('文字の幅: 全角は 15 px、半角はそれより狭い', () => {
  assert.equal(nameWidth('始点'), 30)
  assert.ok(nameWidth('A') > 7 && nameWidth('A') < 11)
})

test('教示の始点: 記録の点が無い間は出さず、出たら最初の点', () => {
  const pts = [{ x: 1, y: 2 }, { x: 3, y: 4 }]
  assert.equal(recordStart([], { points: 0 }), null)
  assert.equal(recordStart(undefined, null), null)
  // 前の記録の線が残っていても、機体の点数が 0 なら出さない
  assert.equal(recordStart(pts, { points: 0 }), null)
  assert.deepEqual(recordStart(pts, { points: 2 }), { start: { x: 1, y: 2 }, startLabel: '始点' })
  assert.deepEqual(recordStart(pts, null).start, { x: 1, y: 2 })
})
