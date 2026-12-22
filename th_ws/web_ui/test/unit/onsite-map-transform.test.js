// brief-onsite-fix C / F-3: onsiteMapTransform() と yawToSvgDeg() のユニットテスト。
// 地図タブの変換は「地図あり（OccupancyGrid の info から等方スケール）／地図なし
// （中央寄せ 1m=24px フォールバック）」の両方で、ピン・ロボット・地図ラスタが同じ
// 変換（toPx）を通ることを保証する。回転は yawToSvgDeg() で符号を反転する。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  canvasToWorld, computeMapView, onsiteMapTransform, worldToCanvas, yawToSvgDeg,
  MAP_ROTATE_STEP_DEG, rotateViewPoint, unrotateViewPoint, unrotateDelta, panelOrderOf,
  svgViewScale, scaleBarMeters,
} from '../../src/mapGeometry.js'

test('yawToSvgDeg: 0 は 0', () => {
  assert.equal(yawToSvgDeg(0), 0)
})

test('yawToSvgDeg: +90°（ROS 左）は -90（SVG では下でなく上...ではなく、符号反転で正しい向き）', () => {
  // SVG の rotate は画面上で時計回りが正、ROS yaw は反時計回りが正。符号を反転する。
  assert.equal(yawToSvgDeg(Math.PI / 2), -90)
})

test('yawToSvgDeg: -90° は +90', () => {
  assert.equal(yawToSvgDeg(-Math.PI / 2), 90)
})

test('yawToSvgDeg: π は -180', () => {
  assert.equal(yawToSvgDeg(Math.PI), -180)
})

test('map rotate: 15° ずつで往復は元に戻る（回した表示のタップでも正しい地図座標）', () => {
  assert.equal(MAP_ROTATE_STEP_DEG, 15)
  const cx = 340 / 2, cy = 250 / 2
  for (const deg of [15, 30, 45, 90, 180, -15, 345]) {
    const [rx, ry] = rotateViewPoint(100, 40, cx, cy, deg)
    const [bx, by] = unrotateViewPoint(rx, ry, cx, cy, deg)
    assert.ok(Math.abs(bx - 100) < 1e-9 && Math.abs(by - 40) < 1e-9,
      `${deg}° 往復で元に: (${bx}, ${by})`)
  }
})

test('map rotate: 表示を 15° 回した点の逆回転で地図タップの座標が正しい', () => {
  // 表示側は toPx(world) を rotate(15) した位置に描く。タップはその逆で戻す。
  const info = smallInfo()
  const grid = { info, data: new Array(25).fill(0) }
  const t = onsiteMapTransform(grid, 340, 250)
  const wx = 0.5, wy = -0.3
  const [vx, vy] = t.toPx(wx, wy)
  const [rx, ry] = rotateViewPoint(vx, vy, 340 / 2, 250 / 2, MAP_ROTATE_STEP_DEG)
  const [ux, uy] = unrotateViewPoint(rx, ry, 340 / 2, 250 / 2, MAP_ROTATE_STEP_DEG)
  const [bw, bh] = canvasToWorld(ux, uy, info, t.view)
  assert.ok(Math.abs(bw - wx) < 1e-9 && Math.abs(bh - wy) < 1e-9,
    `逆回転→canvasToWorld で元に: (${bw}, ${bh})`)
})

// H2-2: 回した地図でドラッグするとき、画面の移動量を逆回転して pan に足す。
// 0° のときは素通し、90° では右へ動かした分が地図座標の下向きになる
// （回した表示の中身は rotate(90) されているため右は地図の「下」に対応する）。
test('unrotateDelta: 回した地図のドラッグ量は逆回転して pan へ', () => {
  const r = (dx, dy, deg) => unrotateDelta(dx, dy, deg).map((v) => (Math.abs(v) < 1e-9 ? 0 : Math.round(v)))
  assert.deepEqual(r(10, 0, 0), [10, 0])
  assert.deepEqual(r(10, 0, 90), [0, -10])
  assert.deepEqual(r(10, 0, 180), [-10, 0])
  assert.deepEqual(r(10, 0, 45), [7, -7])
  // 往復: 逆回転した量を回転で戻すと元の画面量になる
  const [pdx, pdy] = unrotateDelta(10, 4, 90)
  const [bx, by] = rotateViewPoint(pdx, pdy, 0, 0, 90)
  assert.ok(Math.abs(bx - 10) < 1e-9 && Math.abs(by - 4) < 1e-9, `往復で元に: (${bx}, ${by})`)
})

test('panelOrderOf: 配電盤は PinList の並びに 1 から振る', () => {
  const pins = [
    { id: 'h', kind: 'HOME' },
    { id: 'b', kind: 'PANEL' },
    { id: 'a', kind: 'PANEL' },
  ]
  assert.equal(panelOrderOf(pins, 'b'), 1)
  assert.equal(panelOrderOf(pins, 'a'), 2)
  assert.equal(panelOrderOf(pins, 'h'), null)
  assert.equal(panelOrderOf(pins, 'missing'), null)
  assert.equal(panelOrderOf(null, 'a'), null)
})

// 地図なし: 中央寄せ 1m=24px。原点(0,0)はビュー中心、y は反転。
test('onsiteMapTransform: 地図なしなら中央寄せ 24px/m（0,0 が中心）', () => {
  const t = onsiteMapTransform(null, 340, 250)
  assert.equal(t.view, null)
  assert.deepEqual(t.toPx(0, 0), [170, 125])
  assert.deepEqual(t.toPx(1, 0), [170 + 24, 125])   // +x は右
  assert.deepEqual(t.toPx(0, 1), [170, 125 - 24])   // +y は上（SVG y 反転）
})

// 地図あり: info から等方スケール。res=0.2m/cell, 5x5 セル → 1m x 1m の地図。
function smallInfo() {
  return {
    resolution: 0.2,
    width: 5,
    height: 5,
    origin: {
      position: { x: 0, y: 0, z: 0 },
      orientation: { x: 0, y: 0, z: 0, w: 1 },
    },
  }
}

test('onsiteMapTransform: 地図ありなら computeMapView ベース（等方スケール）', () => {
  const info = smallInfo()
  const grid = { info, data: new Array(25).fill(0) }
  const t = onsiteMapTransform(grid, 340, 250)
  assert.ok(t.view, '地図ありなら view が非 null')
  // 1m x 1m の地図を 340x250 に等方フィット → scale = min(340/5, 250/5)/... 
  // computeMapView の scale = min(canvasW/width, canvasH/height) = min(340/5, 250/5)=50。
  assert.equal(t.view.scale, 50)
  // 地図の左下セル(セル0)が map 原点（0,0）。origin 回転なし。
  // worldToCanvas(0,0): gx=0, gy=0 -> px=offX, py=offY+drawH
  const drawW = 5 * 50, drawH = 5 * 50
  const offX = (340 - drawW) / 2, offY = (250 - drawH) / 2
  assert.deepEqual(t.toPx(0, 0), [offX, offY + drawH])
  assert.deepEqual(t.toPx(1, 0), [offX + 1 / 0.2 * 50, offY + drawH])
  assert.deepEqual(t.toPx(0, 1), [offX, offY + drawH - 1 / 0.2 * 50])
})

test('onsiteMapTransform: invalid info（data なし）は地図なし扱い', () => {
  assert.equal(onsiteMapTransform({ info: smallInfo(), data: null }, 340, 250).view, null)
  assert.equal(onsiteMapTransform(undefined, 340, 250).view, null)
})

// brief-MAPTAP-FRONTEND §1.3: canvasToWorld() は worldToCanvas() の逆変換。
// 回転なしの地図で round-trip する。
test('canvasToWorld: round-trip（回転なし）', () => {
  const info = smallInfo()
  const grid = { info, data: new Array(25).fill(0) }
  const { view } = onsiteMapTransform(grid, 340, 250)
  for (const [x, y] of [[0, 0], [0.3, 0.7], [1, 1], [-0.2, 0.5], [0.8, -0.1]]) {
    const [px, py] = worldToCanvas(x, y, info, view)
    const [rx, ry] = canvasToWorld(px, py, info, view)
    assert.ok(Math.abs(rx - x) < 1e-9, `x が戻らない: ${x} -> ${rx}`)
    assert.ok(Math.abs(ry - y) < 1e-9, `y が戻らない: ${y} -> ${ry}`)
  }
})

// 回転あり（yaw=90°）でも round-trip する。回転なしだけでは符号バグを見逃す。
test('canvasToWorld: round-trip（origin yaw=90°）', () => {
  const info = {
    ...smallInfo(),
    origin: {
      position: { x: 1, y: -2, z: 0 },
      orientation: { x: 0, y: 0, z: Math.sin(Math.PI / 4), w: Math.cos(Math.PI / 4) },
    },
  }
  const grid = { info, data: new Array(25).fill(0) }
  const { view } = onsiteMapTransform(grid, 340, 250)
  for (const [x, y] of [[1, -2], [1.3, -1.5], [0.5, -2.8], [2, -1]]) {
    const [px, py] = worldToCanvas(x, y, info, view)
    const [rx, ry] = canvasToWorld(px, py, info, view)
    assert.ok(Math.abs(rx - x) < 1e-9, `x が戻らない: ${x} -> ${rx}`)
    assert.ok(Math.abs(ry - y) < 1e-9, `y が戻らない: ${y} -> ${ry}`)
  }
})

test('onsiteMapTransform: zoom=2 で scale が2倍', () => {
  const info = smallInfo()
  const grid = { info, data: new Array(25).fill(0) }
  const base = onsiteMapTransform(grid, 340, 250, 24, 0)
  const zoomed = onsiteMapTransform(grid, 340, 250, 24, 0, { zoom: 2 })
  assert.equal(zoomed.view.scale, base.view.scale * 2)
})

test('onsiteMapTransform: panX/panY で toPx がずれる', () => {
  const info = smallInfo()
  const grid = { info, data: new Array(25).fill(0) }
  const base = onsiteMapTransform(grid, 340, 250, 24, 0)
  const panned = onsiteMapTransform(grid, 340, 250, 24, 0, { panX: 10, panY: 5 })
  const [bx, by] = base.toPx(0, 0)
  const [px, py] = panned.toPx(0, 0)
  assert.ok(Math.abs((px - bx) - 10) < 1e-9, `panX が +10 ずれていない: ${px - bx}`)
  assert.ok(Math.abs((py - by) - 5) < 1e-9, `panY が +5 ずれていない: ${py - by}`)
})

test('onsiteMapTransform: userView 省略時は従来どおり（zoom=1, pan=0）', () => {
  const info = smallInfo()
  const grid = { info, data: new Array(25).fill(0) }
  const t = onsiteMapTransform(grid, 340, 250, 24, 22)
  const ref = computeMapView(info, 340 - 44, 250 - 44, { panX: 22, panY: 22 })
  assert.equal(t.view.scale, ref.scale)
  assert.deepEqual(t.toPx(0, 0), [ref.offX, ref.offY + ref.drawH])
})

test('svgViewScale: 窮屈な方（横長の箱は高さ・縦長の箱は幅）で決まる', () => {
  assert.equal(svgViewScale(1020, 500, 340, 250), 2) // 幅なら 3 倍だが高さで 2 倍
  assert.equal(svgViewScale(510, 1000, 340, 250), 1.5) // 高さなら 4 倍だが幅で 1.5 倍
  assert.equal(svgViewScale(170, 125, 340, 250), 0.5)
})

test('svgViewScale: 大きさが取れない間は null', () => {
  assert.equal(svgViewScale(0, 500, 340, 250), null)
  assert.equal(svgViewScale(500, 0, 340, 250), null)
  assert.equal(svgViewScale(undefined, undefined, 340, 250), null)
})

test('scaleBarMeters: 表示倍率で割った viewBox の長さを m にする', () => {
  // 1 単位 2 cm の地図が 2 倍で表示 → 画面 60px は 30 単位＝0.6 m
  assert.equal(scaleBarMeters(60, 0.02, 2), 0.6)
  assert.equal(scaleBarMeters(60, 0.02, 0.5), 2.4)
})
