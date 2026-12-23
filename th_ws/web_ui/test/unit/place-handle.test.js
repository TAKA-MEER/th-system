// parts/placeHandle.js（D152）。回す丸を、枠の中・ボタンの外に出す。
import test from 'node:test'
import assert from 'node:assert/strict'
import { handleOffset, PLACE_HANDLE_HIT, PLACE_HANDLE_LEN, PLACE_HANDLE_R, PLACE_PIN_HIT } from '../../src/parts/placeHandle.js'

const W = 800, H = 500
const at = (x, y, yaw) => (d) => [x + PLACE_HANDLE_LEN * Math.cos(yaw + d), y - PLACE_HANDLE_LEN * Math.sin(yaw + d)]
const inside = ([x, y]) => x >= PLACE_HANDLE_R && y >= PLACE_HANDLE_R && x <= W - PLACE_HANDLE_R && y <= H - PLACE_HANDLE_R

test('広い所では、丸は向きの先に出る', () => {
  for (const yaw of [0, 1, 2, -2.5]) assert.equal(handleOffset(at(400, 250, yaw), { w: W, h: H }), 0)
})

test('枠のどこにピンがあっても、どの向きでも、丸は枠の中に出る', () => {
  for (let x = 14; x <= W - 14; x += 43) {
    for (let y = 14; y <= H - 14; y += 43) {
      for (let yaw = -3.1; yaw < 3.1; yaw += 0.4) {
        const f = at(x, y, yaw)
        assert.ok(inside(f(handleOffset(f, { w: W, h: H }))), `${x},${y},${yaw}`)
      }
    }
  }
})

test('地図に重ねたボタンの下には出さず、ずらすのは要る分だけ', () => {
  const avoid = [{ x: 0, y: 0, w: 250, h: 60 }]
  const f = at(100, 120, Math.PI / 2)
  const d = handleOffset(f, { w: W, h: H, avoid })
  assert.ok(f(d)[1] - PLACE_HANDLE_R >= 60)
  assert.ok(f(d - Math.sign(d) * (Math.PI / 36))[1] - PLACE_HANDLE_R < 64)
})

test('出せる所が無ければ、向きの先のまま', () => {
  assert.equal(handleOffset(at(-300, 250, 1), { w: W, h: H }), 0)
})

test('ピンと丸の当たりは重ならず、どちらも 60 px 以上', () => {
  assert.ok(PLACE_PIN_HIT + PLACE_HANDLE_HIT < PLACE_HANDLE_LEN)
  assert.ok(2 * PLACE_PIN_HIT >= 60 && 2 * PLACE_HANDLE_HIT >= 60)
})
