// S-20 のピン編集カード: 登録し直すボタンのアイコンは文字の大きさでボタンに収まり、
// カードは地図の左下の「全体表示」と縮尺に重ならない。
// 地図の SVG を広げる CSS（theme.css）がボタンのアイコンにも効いて、はみ出していた。
import { test, expect } from '@playwright/test'
import { gotoScreenWithOnsite } from './helpers.js'

function pin(id, name, kind, x, y) {
  const s = Math.SQRT1_2
  return {
    id, name, kind, registered_at: '',
    pose: { position: { x, y, z: 0 }, orientation: { x: 0, y: 0, z: s, w: s } },
  }
}
const PINS = [
  pin('p1', '盤 A-1', 'PANEL', -0.5, 0.5),
  pin('p2', '盤 A-2', 'PANEL', 0.5, 0.5),
  pin('p3', '待機場所', 'HOME', -0.5, -0.5),
]
const MAP = {
  info: {
    resolution: 0.5, width: 4, height: 4,
    origin: { position: { x: -1, y: -1 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
  },
  data: [0, 100, -1, 0, 100, 0, 0, -1, -1, 0, 100, 0, 0, -1, 100, 0],
}

const METHODS = [
  ['person', 's20-pin-reregister'],
  ['pose', 's20-pin-reregister'],
  ['tap', 's20-pin-reregister-maptap'],
]
const SIZES = [{ width: 1600, height: 900 }, { width: 800, height: 1280 }]

// 接して見えないように、重ならないだけでなく GAP だけ離れていることを見る。
const GAP = 4
const overlaps = (a, b) => a.x < b.x + b.width + GAP && b.x < a.x + a.width + GAP
  && a.y < b.y + b.height + GAP && b.y < a.y + a.height + GAP

for (const size of SIZES) {
  for (const [method, buttonId] of METHODS) {
    // p1 は前へ・後へがあってカードがいちばん高い配電盤、p3 は待機場所。
    for (const pinId of ['p1', 'p3']) {
      test(`ピンのカード ${size.width}x${size.height} ${method} ${pinId}: アイコンが収まり、全体表示と縮尺に重ならない`, async ({ page }) => {
        await page.setViewportSize(size)
        await gotoScreenWithOnsite(page, 'S20', { mode: 'PREP', state: 'MAPPING', tracker_enabled: true }, {
          pins: PINS, pose: { x: 0, y: 0, yaw: 0 }, routeMap: MAP, mappingActive: true,
          targets: { candidates: [], selected_index: -1, confidence: 0, is_lost: false, lost_reason: '' },
        })
        await page.locator(`[data-testid="s20-method-${method}"]`).click()
        await page.locator(`[data-testid="s20-map-pin-${pinId}"]`).dispatchEvent('click')
        const balloon = page.locator('[data-testid="s20-pin-balloon"]')
        await expect(balloon).toBeVisible()

        const button = balloon.locator(`[data-testid="${buttonId}"]`)
        const icon = button.locator('svg.ic')
        const fontPx = await button.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))
        // 画面の拡大（#app の scale）の影響を受けないよう、大きさは計算後のスタイルで比べる。
        const iconPx = await icon.evaluate((el) => parseFloat(getComputedStyle(el).height))
        expect(iconPx, 'アイコンが文字より大きい').toBeLessThanOrEqual(fontPx * 1.1)
        expect(iconPx, 'アイコンが消えている').toBeGreaterThanOrEqual(fontPx * 0.9)
        await expect(icon).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')

        const bb = await button.boundingBox()
        const ib = await icon.boundingBox()
        expect(ib.x).toBeGreaterThanOrEqual(bb.x)
        expect(ib.y).toBeGreaterThanOrEqual(bb.y)
        expect(ib.x + ib.width).toBeLessThanOrEqual(bb.x + bb.width)
        expect(ib.y + ib.height).toBeLessThanOrEqual(bb.y + bb.height)

        const card = await balloon.boundingBox()
        for (const id of ['s20-map-reset-view', 's20-map-scale']) {
          const part = await page.locator(`[data-testid="${id}"]`).boundingBox()
          expect(overlaps(card, part), `カードが ${id} に重なる: ${JSON.stringify({ card, part })}`).toBe(false)
        }
      })
    }
  }
}
