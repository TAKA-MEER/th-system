// 地図の下に敷くカメラの色（Spec-webui.md §6.1・F-73・DetailedDesign-depthcamera.md §9.3）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { hasMapColor, muteColors, readMapColorVisible, wallPixels, writeMapColorVisible } from '../../src/parts/mapCamColor.js'
import { MAP_OCCUPIED } from '../../src/parts/mapColors.js'
import { occupancyGridToPixels } from '../../src/screens/routePreviewGeom.js'

const WALL = parseInt(MAP_OCCUPIED.slice(1, 3), 16)
const mute = (...c) => { const a = Uint8ClampedArray.from([...c, 255]); muteColors(a); return [...a] }

test('どんな色も薄くなり、状態の緑・黄と紛れず、壁より暗くならない', () => {
  const steps = [0, 51, 102, 153, 204, 255]
  for (const r of steps) for (const g of steps) for (const b of steps) {
    const [x, y, z, a] = mute(r, g, b)
    const chroma = Math.max(x, y, z) - Math.min(x, y, z)
    assert.ok(chroma <= 60, `${[r, g, b]} → 鮮やかさ ${chroma}`)
    assert.ok(Math.min(0.299 * x + 0.587 * y + 0.114 * z) >= WALL, `${[r, g, b]} → 壁より暗い`)
    assert.equal(a, 255)
  }
})

test('色の違いは残る。色の無い所は透明のまま', () => {
  const red = mute(200, 40, 30)
  const blue = mute(20, 60, 210)
  assert.ok(red[0] > red[2] + 20 && blue[2] > blue[0] + 20)
  assert.ok(mute(230, 230, 230)[0] - mute(60, 60, 60)[0] > 60)
  const none = Uint8ClampedArray.from([9, 8, 7, 0])
  muteColors(none)
  assert.equal(none[3], 0)
})

test('壁だけの絵は、地図と同じ所に同じ色で、ほかは透明', () => {
  const data = [0, 100, -1, 80, 50, 255]
  const full = occupancyGridToPixels(data, 3, 2)
  const walls = wallPixels(data, 3, 2)
  let n = 0
  for (let i = 0; i < full.length; i += 4) {
    if (!walls[i + 3]) continue
    n += 1
    assert.deepEqual([...walls.slice(i, i + 4)], [...full.slice(i, i + 4)])
  }
  assert.equal(n, 2)
  assert.equal(walls[(1 * 3 + 1) * 4 + 3], 255) // 格子の下の行＝絵の下の行
})

test('敷ける色があるのは、色の付いたマスが 1 つ以上のときだけ', () => {
  assert.equal(hasMapColor('{"colored":3}'), true)
  for (const d of ['{"colored":0}', '{}', '', undefined, 'x', 'null']) assert.equal(hasMapColor(d), false)
})

test('入切は端末ごとに覚え、既定は切。覚えられない端末でも動く', () => {
  const kept = {}
  globalThis.window = { localStorage: { getItem: (k) => kept[k] ?? null, setItem: (k, v) => { kept[k] = v } } }
  try {
    assert.equal(readMapColorVisible(), false)
    assert.equal(writeMapColorVisible(true), true)
    assert.equal(readMapColorVisible(), true)
    assert.equal(writeMapColorVisible(false), false)
    assert.equal(readMapColorVisible(), false)
    globalThis.window = {}
    assert.equal(readMapColorVisible(), false)
    assert.equal(writeMapColorVisible(true), true)
  } finally { delete globalThis.window }
})
