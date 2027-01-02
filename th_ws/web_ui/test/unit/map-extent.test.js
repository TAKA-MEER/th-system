// D129: 地図の「全体表示」の範囲（mapExtent.js）。期待値は手で数えた値。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  extentRect, fitCamera, expandCamera, panCamera, zoomCamera, wholeMapPpm,
  orientedFromWorld, worldFromOriented, cameraToView, viewToCamera, addToTrail,
} from '../../src/mapExtent.js'
import { onsiteMapTransform } from '../../src/mapGeometry.js'

// 40 m × 30 m（1 マス 1 m、原点 0,0）。部屋は x=10..30, y=10..20。
// 右の開口部から y=15 の 1 列だけが x=40 まで見えている。
function mapOf(known, { w = 40, h = 30, res = 1, ox = 0, oy = 0, qz = 0, qw = 1 } = {}) {
  const data = new Array(w * h).fill(-1)
  for (let row = 0; row < h; row += 1) {
    for (let col = 0; col < w; col += 1) if (known(col, row)) data[row * w + col] = 0
  }
  return {
    info: { resolution: res, width: w, height: h,
      origin: { position: { x: ox, y: oy }, orientation: { x: 0, y: 0, z: qz, w: qw } } },
    data,
  }
}
const ROOM = mapOf((c, r) => (c >= 10 && c < 30 && r >= 10 && r < 20) || (r === 15 && c >= 30))
const OPEN = mapOf(() => true)
const WALLSIDE = [{ x: 11, y: 11 }, { x: 29, y: 19 }]
const box = (x0, y0, x1, y1) => ({ x0, y0, x1, y1 })
function near(actual, expected, tol = 1e-3) {
  for (const k of Object.keys(expected)) {
    assert.ok(Math.abs(actual[k] - expected[k]) < tol, `${k}: ${actual[k]} != ${expected[k]}`)
  }
}

// 画面の向きは u=x, v=-y
test('壁ぎわのピン: 壁の外と、開口部の細い筋の先は数えない', () => {
  near(extentRect({ mapData: ROOM, points: WALLSIDE }).rect, box(10, -20, 30, -10))
})

test('壁から離れていれば 長い辺 18 m の 20% = 3.6 m を四方に足す', () => {
  near(extentRect({ mapData: OPEN, points: WALLSIDE }).rect, box(7.4, -22.6, 32.6, -7.4))
})

test('ピンが 1 つだけ: 機体のまわり 3 m', () => {
  near(extentRect({ mapData: OPEN, points: [{ x: 20, y: 15 }], robot: { x: 20, y: 15 } }).rect,
    box(17, -18, 23, -12))
})

test('横一列・縦一列: 足りない向きは機体のまわり 3 m まで', () => {
  // 横: 余白 2 m で u=13..27, v=-17..-13。高さが 6 m 未満なので機体 (15,15) の ±3 を含める
  near(extentRect({ mapData: OPEN, points: [{ x: 15, y: 15 }, { x: 25, y: 15 }], robot: { x: 15, y: 15 } }).rect,
    box(12, -18, 27, -12))
  near(extentRect({ mapData: OPEN, points: [{ x: 20, y: 10 }, { x: 20, y: 20 }], robot: { x: 20, y: 10 } }).rect,
    box(17, -22, 23, -7))
})

test('ピンも機体も無ければ、見えている所の外接矩形', () => {
  near(extentRect({ mapData: ROOM, points: [] }).rect, box(10, -20, 40, -10))
})

test('未知だけの地図: 落ちずに地図全体／使う所は切らない', () => {
  const unknown = mapOf(() => false)
  near(extentRect({ mapData: unknown, points: [] }).rect, box(0, -30, 40, 0))
  near(extentRect({ mapData: unknown, points: WALLSIDE }).rect, box(11, -19, 29, -11))
})

test('地図の外に出ている機体は切らずに入れる', () => {
  const r = extentRect({ mapData: ROOM, points: [...WALLSIDE, { x: 45, y: 15 }] }).rect
  near(r, { x1: 45 })
})

test('90° 回した地図: 画面の向き（u=y, v=x）で範囲を取る', () => {
  near(extentRect({ mapData: ROOM, points: WALLSIDE, rotDeg: 90 }).rect, box(10, 10, 20, 30))
})

test('45° 回した地図: 回した向きの外接矩形に余白', () => {
  // 原点から (31,31)→(43.841,0)、(49,39)→(62.225,7.071)。長い辺 18.385 の 20% = 3.677
  near(extentRect({ mapData: mapOf(() => true, { w: 80, h: 80, ox: -20, oy: -20 }), points: WALLSIDE, rotDeg: 45 }).rect,
    box(40.164, -3.677, 65.902, 10.748))
})

test('枠の縦横比どおりに収める（横長・縦長）', () => {
  const wide = fitCamera({ mapData: OPEN, points: WALLSIDE, frame: { w: 1000, h: 400 } })
  near(wide, { x: 20, y: 15, ppm: 400 / 15.2 })
  const tall = fitCamera({ mapData: OPEN, points: WALLSIDE, frame: { w: 400, h: 1000 } })
  near(tall, { x: 20, y: 15, ppm: 400 / 25.2 })
})

test('印と名前の大きさの分を内側に取る（画面の大きさで）', () => {
  // 部屋 20 m 幅に切れる。使う所 18 m は左右 44 px を除いた 142 px に収める
  near(fitCamera({ mapData: ROOM, points: WALLSIDE, frame: { w: 230, h: 1000 } }), { ppm: 142 / 18 })
  // viewBox 1 単位 = 2 CSS px なら余白は半分の 22
  near(fitCamera({ mapData: ROOM, points: WALLSIDE, frame: { w: 230, h: 1000 }, k: 2 }), { ppm: 186 / 18 })
})

test('ボタンの下に印が入るときは、下の余白を広げて避ける', () => {
  const frame = { w: 1000, h: 400 }
  const avoid = [{ x: 0, y: 340, w: 400, h: 60 }]
  const cam = fitCamera({ mapData: OPEN, points: WALLSIDE, frame, marks: WALLSIDE, avoid })
  // (11,11) の印の中心がボタンの上端から 36 px 上（y=304）になる
  near({ y: 200 + (cam.y - 11) * cam.ppm }, { y: 304 }, 0.01)
  near(cam, { ppm: 400 / 15.2 })
})

test('横に空きがあるときは、縮めずに横へよけてボタンを避ける', () => {
  const frame = { w: 1000, h: 400 }
  const points = [{ x: 18, y: 11 }, { x: 22, y: 19 }, { x: 18, y: 19 }]
  const cam = fitCamera({ mapData: OPEN, points, frame, marks: points, avoid: [{ x: 0, y: 0, w: 450, h: 80 }] })
  // 縦 8 m + 20% = 11.2 m の倍率のまま、左の点がボタンの右端から 44 px
  near(cam, { ppm: 400 / 11.2 })
  near({ x: 500 + (18 - cam.x) * cam.ppm }, { x: 494 }, 0.01)
})

test('枠の中にあれば何も変えない', () => {
  const cam = { x: 20, y: 15, ppm: 20 } // 400×400 の枠に 20 m 四方
  const args = { cam, mapData: OPEN, frame: { w: 400, h: 400 } }
  assert.equal(expandCamera({ ...args, points: [{ x: 29, y: 15 }] }), cam)
})

test('端（14 px 以内）に来たら、いま見えている所を保って余裕を持って広げる', () => {
  const cam = { x: 20, y: 15, ppm: 20 }
  const next = expandCamera({ cam, mapData: OPEN, points: [{ x: 29.5, y: 15 }], frame: { w: 400, h: 400 } })
  // 右は 29.5 + 3（見えている 20 m の 15%）= 32.5、左は 10 のまま
  near(next, { x: 21.25, y: 15, ppm: 400 / 22.5 })
  assert.equal(expandCamera({ cam: next, mapData: OPEN, points: [{ x: 30, y: 15 }], frame: { w: 400, h: 400 } }), next)
})

test('大きく広げたあとは、前から見えていた点も端に寄りすぎず、もう広げ直さない', () => {
  const frame = { w: 400, h: 400 }
  const points = [{ x: 11, y: 15 }, { x: 150, y: 15 }] // 11 は左端から 1 m（20 px）
  const args = { mapData: OPEN, points, frame }
  const next = expandCamera({ cam: { x: 20, y: 15, ppm: 20 }, ...args })
  for (const p of points) assert.ok(Math.abs(p.x - next.x) * next.ppm <= 200 - 14, `${p.x}: ${JSON.stringify(next)}`)
  assert.equal(expandCamera({ cam: next, ...args }), next)
})

test('画面の向きの変換は往復し、原点が回った地図でも合う', () => {
  const info = mapOf(() => true, { ox: -3, oy: 2, qz: Math.sin(0.3), qw: Math.cos(0.3) }).info
  const [u, v] = orientedFromWorld(info, 30, 4, -5)
  const [x, y] = worldFromOriented(info, 30, u, v)
  near({ x, y }, { x: 4, y: -5 }, 1e-9)
})

test('カメラは地図の格子が変わっても同じ所を同じ位置に出す', () => {
  const frame = { w: 500, h: 300 }
  const cam = { x: 14, y: 12, ppm: 25 }
  const grids = [ROOM, mapOf(() => true, { w: 90, h: 70, res: 0.5, ox: -12, oy: -7 })]
  for (const g of grids) {
    const view = cameraToView(g.info, frame, cam)
    const t = onsiteMapTransform(g, frame.w, frame.h, 24, 0,
      { zoom: view.zoom, panX: view.pan.x, panY: view.pan.y })
    const [a, b] = t.toPx(14, 12)
    near({ a, b }, { a: 250, b: 150 }, 1e-6)
    const [c] = t.toPx(16, 12)
    near({ c }, { c: 300 }, 1e-6)
    near(viewToCamera(g.info, frame, view), cam, 1e-6)
  }
})

test('パン: 画面で右下へ動かすと中央の座標は左上へ（回した地図でも画面の向き）', () => {
  near(panCamera(OPEN.info, 0, { x: 20, y: 15, ppm: 20 }, 40, 20), { x: 18, y: 16 })
  // 90°: u=y, v=x
  near(panCamera(OPEN.info, 90, { x: 20, y: 15, ppm: 20 }, 40, 20), { x: 19, y: 13 })
})

test('拡大の上限は枠の短い辺に 1 m（地図の広さによらない）、下限は地図の全部', () => {
  const frame = { w: 800, h: 500 }
  const wide = mapOf(() => true, { w: 92, h: 64 })
  assert.equal(zoomCamera({ x: 0, y: 0, ppm: 400 }, 4, frame, 1).ppm, 500)
  near({ f: wholeMapPpm(wide.info, 0, frame) }, { f: 500 / 64 })
  near(zoomCamera({ x: 0, y: 0, ppm: 10 }, 0.1, frame, 500 / 64), { ppm: 500 / 64 })
})

test('走った所は凸包で持つ: 内側や同じ所では増えない', () => {
  let hull = []
  for (const [x, y] of [[0, 0], [4, 0], [4, 4], [0, 4]]) hull = addToTrail(hull, x, y)
  assert.equal(hull.length, 4)
  assert.equal(addToTrail(hull, 2, 2), hull)
  assert.equal(addToTrail(hull, 4.05, 0.05), hull)
  assert.equal(addToTrail(hull, 8, 2).length, 5)
})

test('clearRange: 出す範囲も重ねたボタンの下に入れず、枠の中央に置く（#94）', () => {
  const avoid = [
    { x: 0, y: 0, w: 300, h: 60 }, { x: 0, y: 350, w: 350, h: 50 }, { x: 900, y: 250, w: 100, h: 150 },
  ]
  for (const frame of [{ w: 1000, h: 400 }, { w: 1000, h: 900 }]) {
    for (const rotDeg of [0, 30]) {
      const args = { mapData: ROOM, points: WALLSIDE, rotDeg, frame, marks: WALLSIDE, avoid }
      const { rect } = extentRect({ mapData: ROOM, points: WALLSIDE, rotDeg })
      const screen = (cam) => {
        const [u, v] = orientedFromWorld(ROOM.info, rotDeg, cam.x, cam.y)
        const x = (e) => frame.w / 2 + (e - u) * cam.ppm, y = (e) => frame.h / 2 + (e - v) * cam.ppm
        return { x0: x(rect.x0), x1: x(rect.x1), y0: y(rect.y0), y1: y(rect.y1) }
      }
      const r = screen(fitCamera({ ...args, clearRange: true }))
      assert.ok(r.x0 > -0.01 && r.y0 > -0.01 && r.x1 < frame.w + 0.01 && r.y1 < frame.h + 0.01)
      // 回した地図は壁の端まで含めて中央に置くので、rect の中心とは比べない
      if (!rotDeg) near({ x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2 }, { x: frame.w / 2, y: frame.h / 2 }, 0.01)
      for (const a of avoid) {
        assert.ok(r.x1 < a.x + 0.01 || r.x0 > a.x + a.w - 0.01 || r.y1 < a.y + 0.01 || r.y0 > a.y + a.h - 0.01)
      }
    }
  }
  // 避けるボタンが無ければ今までと同じ
  const plain = { mapData: ROOM, points: WALLSIDE, frame: { w: 1000, h: 400 } }
  near(fitCamera({ ...plain, clearRange: true }), fitCamera(plain))
})

test('clearRange: ピンが片側に寄っていても、部屋を枠の中央に置く（#94）', () => {
  // 40 m × 30 m の部屋。余白 20%（6 m）は左の壁の 2 m 手前で切れる
  const cam = fitCamera({
    mapData: OPEN, points: [{ x: 8, y: 3 }, { x: 38, y: 27 }], frame: { w: 1000, h: 800 }, clearRange: true,
  })
  near(cam, { x: 20, y: 15 })
})
