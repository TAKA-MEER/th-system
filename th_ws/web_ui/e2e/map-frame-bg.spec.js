// 地図の枠の地は未探索と同じ灰（Spec-webui.md §6.1・D117。H8）。
// 地図の画像の外（viewBox の外のレターボックス・枠の四隅近く）が
// 白や画面の地になっていないことを、計算された色とスクリーンショットの画素で確かめる。
// 縮小・パン・回転しても枠の中に白い所が出ない（回転した viewBox の角は
// OnsiteMap の <rect>（MAP_UNKNOWN）が覆う）。
import { test, expect } from '@playwright/test'
import { inflateSync } from 'node:zlib'
import { gotoScreenWithRoutePreview } from './helpers.js'

const ROUTES = [
  { id: 'route_r1', name: '経路A', length_m: 3.14, point_count: 12 },
]
const PREVIEW = Array.from({ length: 8 }, (_, i) => ({ x: i, y: Math.sin(i) }))
// --map-unk（light）の実値 #dde2e8 → rgb(221, 226, 232)
const UNK = [221, 226, 232]

// 1x1 PNG スクリーンショットの画素を返す（zlib で IDAT を展開し、フィルタを戻す）。
function pngPixel(buf) {
  let pos = 8
  let idat = []
  let width = 0, height = 0, bitDepth = 0, colorType = 0
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos)
    const type = buf.toString('ascii', pos + 4, pos + 8)
    const data = buf.subarray(pos + 8, pos + 8 + len)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4)
      bitDepth = data[8]; colorType = data[9]
    } else if (type === 'IDAT') {
      idat.push(data)
    } else if (type === 'IEND') {
      break
    }
    pos += 12 + len
  }
  expect(width).toBeGreaterThan(0)
  expect(bitDepth).toBe(8)
  const bpp = colorType === 6 ? 4 : 3
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * bpp
  const out = Buffer.alloc(height * stride)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    const prev = y > 0 ? out.subarray((y - 1) * stride, y * stride) : Buffer.alloc(stride)
    const cur = out.subarray(y * stride, (y + 1) * stride)
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0
      const b = prev[x]
      const c = x >= bpp ? prev[x - bpp] : 0
      let v = row[x]
      if (filter === 1) v = (v + a) & 0xff
      else if (filter === 2) v = (v + b) & 0xff
      else if (filter === 3) v = (v + ((a + b) >> 1)) & 0xff
      else if (filter === 4) {
        const p = a + b - c
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
        v = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff
      }
      cur[x] = v
    }
  }
  return [out[0], out[1], out[2]]
}

for (const [name, viewport] of [
  ['横長', { width: 1280, height: 720 }],
  ['縦長', { width: 768, height: 1024 }],
]) {
  test(`地図の枠の地は未探索の灰（${name}）。四隅の画素も白でない`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await gotoScreenWithRoutePreview(
      page, 'S14',
      { mode: 'REPLAY', state: 'RUN' },
      { routes: ROUTES, preview: PREVIEW, status: { target_index: 5 } },
    )
    await page.locator('#s14').waitFor()
    const svg = page.getByTestId('s14-map')
    await expect(svg).toBeVisible()
    await expect(page.getByTestId('s14-map-path')).toBeVisible()

    // 計算された地の色（svg 要素の背景＝viewBox の外のレターボックスに出る色）。
    const bg = await svg.evaluate((el) => getComputedStyle(el).backgroundColor)
    expect(bg).toBe(`rgb(${UNK.join(', ')})`)

    // 四隅近くの画素（svg の boundingBox の内側 2px）。白（255,255,255）や
    // 画面の地（244,246,249）ではなく、未探索の灰に近いこと（±8）。
    const box = await svg.boundingBox()
    expect(box).toBeTruthy()
    for (const [dx, dy] of [[2, 2], [box.width - 3, 2], [2, box.height - 3], [box.width - 3, box.height - 3]]) {
      const shot = await page.screenshot({
        clip: { x: box.x + dx, y: box.y + dy, width: 1, height: 1 },
      })
      const px = pngPixel(shot)
      for (let i = 0; i < 3; i++) {
        expect(Math.abs(px[i] - UNK[i]), `四隅画素 ${px}`).toBeLessThanOrEqual(8)
      }
    }
  })
}
