// 地図の枠の地は未探索と同じ灰（Spec-webui.md §6.1・D117。H8）。
// 地図の画像の外（viewBox の外のレターボックス・枠の四隅近く）が
// 白や画面の地になっていないことを、計算された色とスクリーンショットの画素で確かめる。
// §6.1 のすべての地図（試験準備・試験（当日）・教示（手動・追従）・教示再生）について、
// それぞれどの規則で灰になっているかを縛る（差し戻し対応）:
//   S-20/S-21: theme.css の `.screen#s20/.screen#s21 .mapWrap svg`
//   S-14:      S14Replay.css の `#s14 .mapWrap svg`
//   S-12/S-13: parts/mapTools.css の `.mapWrap,.mapWrapInner,.mapWrap svg`
//              （S-13 は manualRun.css の `.blk.mainv` も灰だが、svg 自身の
//               計算された地は mapTools の規則が決める）
// それぞれの規則を消すと対応するケースが赤になる（変異で確認済み）。
import { test, expect } from '@playwright/test'
import { inflateSync } from 'node:zlib'
import {
  gotoScreenWithRoutePreview, gotoScreenWithOnsite,
  unlockOnsiteVenueMap, unlockOnsiteMap,
} from './helpers.js'

const ROUTES = [
  { id: 'route_r1', name: '経路A', length_m: 3.14, point_count: 12 },
]
const PREVIEW = Array.from({ length: 8 }, (_, i) => ({ x: i, y: Math.sin(i) }))
// --map-unk（light）の実値 #dde2e8 → rgb(221, 226, 232)
const UNK = [221, 226, 232]
const UNK_CSS = `rgb(${UNK.join(', ')})`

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

// 対象要素（svg 本体か、枠の容器 .mapWrapInner か）の計算された地が未探索の灰であること。
// S-13 は svg 自身は透明で、枠の容器（.mapWrapInner）が灰を塗っている（mapTools の規則）。
// どちらが塗っているかを表にする（差し戻し対応）:
//   S-20/S-21: svg 本体（theme.css）/ S-14: svg 本体（S14Replay.css）
//   S-12: svg 本体（mapTools.css）/ S-13: .mapWrapInner（mapTools.css）
// 画素まで見たい画面は四隅の画素も見る。
async function expectFrameGray(page, testId, { pixels = true, target = 'svg' } = {}) {
  const svg = page.getByTestId(testId)
  await expect(svg).toBeVisible()
  const el = target === 'inner' ? svg.locator('..') : svg
  const bg = await el.evaluate((node) => getComputedStyle(node).backgroundColor)
  expect(bg).toBe(UNK_CSS)
  if (!pixels) return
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
}

const TARGETS = {
  candidates: [{ x: 1.2, y: 0.4 }],
  selected_index: 0, confidence: 0.87, is_lost: false, lost_reason: '',
}

for (const [name, viewport] of [
  ['横長', { width: 1280, height: 720 }],
  ['縦長', { width: 768, height: 1024 }],
]) {
  test(`S-14（教示再生）の地図の枠の地は未探索の灰（${name}）`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await gotoScreenWithRoutePreview(
      page, 'S14',
      { mode: 'REPLAY', state: 'RUN' },
      { routes: ROUTES, preview: PREVIEW, status: { target_index: 5 } },
    )
    await page.locator('#s14').waitFor()
    await expect(page.getByTestId('s14-map-path')).toBeVisible()
    await expectFrameGray(page, 's14-map')
  })
}

test('S-20（試験準備）の地図の枠の地は未探索の灰（地図を回した状態でも）', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', { mode: 'PREP', state: 'MAPPING' }, {
    pins: [], targets: TARGETS, mappingActive: true,
  })
  await page.locator('#s20').waitFor()
  await unlockOnsiteMap(page)
  await expectFrameGray(page, 's20-map')
  // 回した状態でも枠の四隅は未探索の灰（地図の画像の外）。
  const rot = page.getByTestId('s20-map-rotate-right')
  await expect(rot).toBeVisible()
  await rot.click()
  await expectFrameGray(page, 's20-map')
})

test('S-21（試験）の地図の枠の地は未探索の灰', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S21', { mode: 'IDLE', state: 'NONE' }, {
    pins: [], targets: TARGETS, routeMap: null, openVenueMap: { success: true, message: '' },
  })
  await page.locator('#s21').waitFor()
  await unlockOnsiteVenueMap(page)
  await expectFrameGray(page, 's21-map')
})

test('S-12（教示・追従）の地図の枠の地は未探索の灰', async ({ page }) => {
  await page.addInitScript(() => {
    window.__thTestState = { mode: 'TEACH_FOLLOW', state: 'REC', tracker_enabled: true }
    window.__thTestScreen = 'S12'
    window.__thTestPersonTargets = {
      candidates: [{ x: 1.2, y: 0.4 }],
      selected_index: 0, confidence: 0.87, is_lost: false, lost_reason: '',
    }
    window.__thTestRouteCatalog = [{ id: 'route_a', name: '経路A', length_m: 12.3, point_count: 40, start_yaw: 0, recorded_at: 0 }]
  })
  await page.goto('/')
  await page.locator('#s12').waitFor()
  await expectFrameGray(page, 's12-map-map', { pixels: false })
})

test('S-13（教示・手動）の地図の枠の地は未探索の灰', async ({ page }) => {
  await page.addInitScript(() => {
    window.__thTestState = { mode: 'TEACH_MANUAL', state: 'REC', tracker_enabled: true }
    window.__thTestScreen = 'S13'
    window.__thTestPersonTargets = {
      candidates: [{ x: 1.2, y: 0.4 }],
      selected_index: 0, confidence: 0.87, is_lost: false, lost_reason: '',
    }
    window.__thTestRouteCatalog = [{ id: 'route_a', name: '経路A', length_m: 12.3, point_count: 40, start_yaw: 0, recorded_at: 0 }]
  })
  await page.goto('/')
  await page.locator('#s13').waitFor()
  await expectFrameGray(page, 's13-map-map', { pixels: false, target: 'inner' })
})
