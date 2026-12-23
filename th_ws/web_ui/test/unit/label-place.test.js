// parts/labelPlace.js — ピンの名前の置き場所（D145）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { placeLabel } from '../../src/parts/labelPlace.js'

const pin = { x: 100, y: 100, half: 15 }
// 名前 60x20。下: x70–130 y118–138／上: y62–82／右: x118–178 y90–110／左: x22–82
const run = (robot, prev = null, extra = {}) =>
  placeLabel({ pin, labelW: 60, labelH: 20, robot, bounds: null, prev, ...extra })
const robot = (x, y, yaw = 0, half = 17) => ({ x, y, yaw, half })

test('機体が無ければ下', () => {
  assert.deepEqual(run(null), { side: 'below', withNumber: false })
})

test('重なる側を避けて、上・右・左の順', () => {
  assert.equal(run(robot(100, 150)).side, 'above')
  // 機体がピンの左寄り（x40–100）→ 下と上は重なり、右は空く
  assert.equal(run(robot(70, 100, 0, 30)).side, 'right')
  // 機体がピンの右寄り（x100–160）→ 下・上・右が重なり、左
  assert.equal(run(robot(130, 100, 0, 30)).side, 'left')
})

test('全部重なれば今の側のまま', () => {
  assert.equal(run(robot(100, 100, 0, 200)).side, 'below')
  assert.equal(run(robot(100, 100, 0, 200), { side: 'right', withNumber: true }).side, 'right')
})

test('地図の枠の外へ出る側は選ばない', () => {
  const bounds = { x: 0, y: 0, w: 400, h: 125 } // 下は y138 まで要る
  assert.equal(run(null, null, { bounds }).side, 'above')
})

test('離れたら下へ戻る。境目のすぐ外では戻らない', () => {
  const prev = { side: 'above', withNumber: false }
  // 下の名前の下端は 138。機体の上端が 141 では余裕（8 px）が足りない
  assert.equal(run(robot(100, 158), prev).side, 'above')
  assert.equal(run(robot(100, 170), prev).side, 'below')
})

test('境目で ±3 px 揺れても 1 回しか替わらない', () => {
  // 機体の上端が下の名前の下端（138）をまたいで揺れる
  let prev = run(robot(100, 165))
  assert.equal(prev.side, 'below')
  let changes = 0
  for (let i = 0; i < 200; i += 1) {
    const next = run(robot(100, 155 + (i % 2 ? 3 : -3)), prev)
    if (next.side !== prev.side) changes += 1
    prev = next
  }
  assert.equal(changes, 1)
})

test('向きのある四角で重なりを見る', () => {
  // 右上の角の外側。まっすぐなら外れ、45° 回すと角が届く
  const at = (yaw) => placeLabel({
    pin, labelW: 60, labelH: 20, robot: robot(100, 160, yaw, 20),
  }).side
  assert.equal(at(0), 'below') // 上端 140 > 138
  assert.equal(at(Math.PI / 4), 'above') // 頂点が 160-28.3=131.7
})

test('向きは反時計回り（画面で 30° と 60° は違う）', () => {
  // 30°: 頂点は中心から見て右上 75°・左上 165° の向き。60° では右上 105°・左上 -165°
  const hit = (yaw) => placeLabel({
    pin: { x: 0, y: 0, half: 5 }, labelW: 2, labelH: 2,
    robot: { x: -7, y: 36, yaw, half: 20 },
  }).side !== 'below'
  // 下の名前は x -1..1, y 8..10
  assert.equal(hit(Math.PI / 6), true)
  assert.equal(hit(Math.PI / 3), false)
})

test('番号が隠れるとき withNumber。出入りに余裕を付ける', () => {
  assert.equal(run(robot(100, 100)).withNumber, true)
  assert.equal(run(robot(100, 130)).withNumber, false) // 上端 113 は番号（y92.5–107.5）に届かない
  // 上端が番号の下端（107.5）をまたいで ±3 px
  let prev = run(robot(100, 140))
  assert.equal(prev.withNumber, false)
  let changes = 0
  for (let i = 0; i < 200; i += 1) {
    const next = run(robot(100, 124.5 + (i % 2 ? 3 : -3)), prev)
    if (next.withNumber !== prev.withNumber) changes += 1
    prev = next
  }
  assert.equal(changes, 1)
})
