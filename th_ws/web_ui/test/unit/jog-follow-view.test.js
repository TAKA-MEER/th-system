// D128: W-6 を開いている間の地図の寄せ方（clearRectOutside・jogFollowView）。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  clearRectOutside, jogFollowView, onsiteMapTransform, rotateViewPoint,
} from '../../src/mapGeometry.js'

const FRAME = { x: 0, y: 0, w: 840, h: 520 }

test('clearRectOutside: 右下のパネルなら左の帯', () => {
  assert.deepEqual(clearRectOutside(FRAME, { x: 406, y: 36, w: 420, h: 470 }),
    { x: 0, y: 0, w: 406, h: 520 })
})

test('clearRectOutside: 横に広いパネルなら上の帯', () => {
  assert.deepEqual(clearRectOutside({ x: 0, y: 0, w: 440, h: 900 }, { x: 10, y: 416, w: 420, h: 470 }),
    { x: 0, y: 0, w: 440, h: 416 })
})

test('clearRectOutside: 重ならなければ枠そのもの', () => {
  assert.deepEqual(clearRectOutside(FRAME, { x: 900, y: 0, w: 420, h: 470 }), FRAME)
})

test('clearRectOutside: 全部隠れていれば null', () => {
  assert.equal(clearRectOutside(FRAME, { x: -1, y: -1, w: 900, h: 600 }), null)
})

// 10 m x 8 m の地図
const MAP = {
  info: {
    resolution: 0.05, width: 200, height: 160,
    origin: { position: { x: -5, y: -4 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
  },
  data: new Array(200 * 160).fill(0),
}
const VW = 340, VH = 250, INSET = 22
const CLEAR = { x: -10, y: 5, w: 180, h: 240 }

// 画面に出る位置（回転を掛けたあと）
function screenPos(v, pose, rotDeg) {
  const t = onsiteMapTransform(MAP, VW, VH, 24, INSET, { zoom: v.zoom, panX: v.pan.x, panY: v.pan.y })
  const [x, y] = t.toPx(pose.x, pose.y)
  return { at: rotateViewPoint(x, y, VW / 2, VH / 2, rotDeg), t }
}
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} != ${b}`)

for (const rotDeg of [0, 90, 30, 195]) {
  test(`jogFollowView: 回転 ${rotDeg}° でも機体が隠れていない所の中央、短い辺に ±2 m`, () => {
    const pose = { x: 1.3, y: -0.7 }
    const v = jogFollowView({ mapData: MAP, viewW: VW, viewH: VH, insetPx: INSET, pose, clear: CLEAR, rotDeg })
    const { at, t } = screenPos(v, pose, rotDeg)
    near(at[0], CLEAR.x + CLEAR.w / 2)
    near(at[1], CLEAR.y + CLEAR.h / 2)
    near(CLEAR.w * t.view.mPerPx, 4) // 短い辺（幅）が 4 m
  })
}

test('jogFollowView: すでに大きく拡大しているときは縮めない（寄せはする）', () => {
  const pose = { x: 1, y: 1 }
  const v = jogFollowView({ mapData: MAP, viewW: VW, viewH: VH, insetPx: INSET, pose, clear: CLEAR, baseZoom: 6 })
  assert.equal(v.zoom, 6)
  near(screenPos(v, pose, 0).at[0], CLEAR.x + CLEAR.w / 2)
})

test('jogFollowView: 拡大の上限を超えない', () => {
  const v = jogFollowView({ mapData: MAP, viewW: VW, viewH: VH, insetPx: INSET, pose: { x: 0, y: 0 }, clear: CLEAR, radiusM: 0.1 })
  assert.equal(v.zoom, 8)
})

test('jogFollowView: 地図が無ければ null', () => {
  assert.equal(jogFollowView({ mapData: null, viewW: VW, viewH: VH, pose: { x: 0, y: 0 }, clear: CLEAR }), null)
})
