// 機体の地図の絵（MapPicture）を画面の配色に直し、枠に収める（D157・D159）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { fitPicture, hasPicture, pngDataUrl, recolor } from '../../src/parts/mapPicture.js'
import { MAP_FREE, MAP_OCCUPIED, MAP_UNKNOWN } from '../../src/parts/mapColors.js'

const hex = (a, i) => `#${[0, 1, 2].map((k) => a[i * 4 + k].toString(16).padStart(2, '0')).join('')}`

test('3 値を今の地図の配色に直し、分かっている範囲を返す', () => {
  // 4×3。真ん中に 壁・空き、残りは分からない
  const v = [128, 128, 128, 128, 128, 0, 255, 128, 128, 128, 128, 128]
  const a = Uint8ClampedArray.from(v.flatMap((g) => [g, g, g, 255]))
  assert.deepEqual(recolor(a, 4, 3), { x0: 1, y0: 1, x1: 3, y1: 2 })
  assert.equal(hex(a, 5), MAP_OCCUPIED)
  assert.equal(hex(a, 6), MAP_FREE)
  assert.equal(hex(a, 0), MAP_UNKNOWN)
  assert.equal(recolor(Uint8ClampedArray.from([128, 128, 128, 255]), 1, 1), null)
})

test('png は base64 の文字列でも数の並びでも同じ。空なら画像なし', () => {
  assert.equal(pngDataUrl([1, 2, 3]), pngDataUrl('AQID'))
  for (const png of [undefined, '', []]) {
    assert.equal(pngDataUrl(png), null)
    assert.equal(hasPicture({ png, resolution: 0.05 }), false)
  }
  assert.equal(hasPicture({ png: 'AQID', resolution: 0.05 }), true)
})

const PIC = { width: 100, height: 60, resolution: 0.1, origin_x: -2, origin_y: 5, known: null }
const BOX = { w: 220, h: 140, pad: { x: 10, top: 10, bottom: 10 } }

// <image> の transform で、画素 (px, py) が枠のどこに来るか
function imageAt(image, px, py) {
  const [, tx, ty, deg] = image.transform.match(/translate\((\S+) (\S+)\) rotate\((\S+)\)/).map(Number)
  const x = (px / PIC.width) * image.width
  const y = (py / PIC.height) * image.height
  const r = (deg * Math.PI) / 180
  return [tx + x * Math.cos(r) - y * Math.sin(r), ty + x * Math.sin(r) + y * Math.cos(r)]
}
const near = (a, b) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-6, `${a} と ${b}`))

for (const rotDeg of [0, 30, 90, -45]) {
  test(`絵と点が同じ場所に重なる（${rotDeg}°）`, () => {
    const v = fitPicture({ pic: PIC, rotDeg, ...BOX })
    // 左下の画素の角 = 原点、右上の画素の角 = 原点 + 大きさ
    near(imageAt(v.image, 0, 60), v.toPx(-2, 5))
    near(imageAt(v.image, 100, 0), v.toPx(8, 11))
    for (const [x, y] of [[-2, 5], [8, 5], [8, 11], [-2, 11]]) {
      const [px, py] = v.toPx(x, y)
      assert.ok(px >= 10 - 1e-6 && px <= 210 + 1e-6 && py >= 10 - 1e-6 && py <= 130 + 1e-6)
    }
  })
}

test('回転は時計回りが正（地図の画面と同じ）', () => {
  const v = fitPicture({ pic: PIC, rotDeg: 90, ...BOX })
  const [x0, y0] = v.toPx(0, 6)
  const [x1, y1] = v.toPx(1, 6) // 地図の +x は、90° で画面の下
  assert.ok(Math.abs(x1 - x0) < 1e-6 && y1 > y0)
})

test('絵の外を通る経路も枠に入れ、短い経路は伸ばしすぎない', () => {
  const v = fitPicture({ pic: PIC, points: [{ x: 30, y: 6 }], ...BOX })
  assert.ok(v.toPx(30, 6)[0] <= 210 + 1e-6)
  assert.equal(fitPicture({ points: [{ x: 0, y: 0 }, { x: 0.1, y: 0 }], ...BOX }).pxPerM, 150)
  assert.equal(fitPicture({ ...BOX }), null)
})
