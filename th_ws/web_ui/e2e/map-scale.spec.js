// 地図の縮尺の線と数字（不具合: 「2.4m」の線が実際は約 1 m 分だった）。
// 実装の式は使わず、画面上で測って比べる: 地図上の位置が分かっている 2 点の
// getBoundingClientRect の間隔から「1 m が何 px か」を出し、縮尺の線の幅と
// 数字から出した「1 m が何 px か」と一致することを見る。
// どちらもステージの transform: scale を含んだ値なので、そのまま比べられる。
import { test, expect } from '@playwright/test'
import {
  gotoScreenWithOnsite, unlockOnsiteVenueMap, unlockOnsiteMap, gotoScreenWithRouteRobot,
} from './helpers.js'

const LANDSCAPE = { width: 1600, height: 900 }
const PORTRAIT = { width: 900, height: 1600 }

// 4 m 四方の地図（中心が原点）。
const MAP = {
  info: {
    resolution: 0.5, width: 8, height: 8,
    origin: { position: { x: -2, y: -2 }, orientation: { x: 0, y: 0, w: 1, z: 0 } },
  },
  data: Array(64).fill(0),
}

// 2 点は斜めに 1.0 m 離す（3-4-5）。拡大しても画面の中央付近に残る。
const A = { x: -0.3, y: -0.4 }
const B = { x: 0.3, y: 0.4 }
const KNOWN_M = 1.0

const pin = (id, p) => ({
  id, name: id, kind: 'PANEL', registered_at: '',
  pose: { position: { ...p, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
})

const SCREENS = {
  S20: {
    testId: 's20',
    marks: ['[data-testid="s20-map-pin-a"] circle >> nth=0', '[data-testid="s20-map-pin-b"] circle >> nth=0'],
    async open(page) {
      await gotoScreenWithOnsite(page, 'S20', { mode: 'PREP', state: 'MAPPING', tracker_enabled: true }, {
        pins: [pin('a', A), pin('b', B)], pose: { x: 0, y: 0, yaw: 0 }, routeMap: MAP, mappingActive: true,
      })
      await page.locator('#s20').waitFor()
      await unlockOnsiteMap(page)
    },
  },
  S21: {
    testId: 's21',
    marks: ['[data-testid="s21-map-pin-a"] circle >> nth=0', '[data-testid="s21-map-pin-b"] circle >> nth=0'],
    async open(page) {
      await gotoScreenWithOnsite(page, 'S21', { mode: 'IDLE', state: 'NONE' }, {
        pins: [pin('a', A), pin('b', B)], pose: { x: 0, y: 0, yaw: 0 }, routeMap: MAP,
        openVenueMap: { success: true, message: '' },
      })
      await unlockOnsiteVenueMap(page)
    },
  },
  // S-14 はピンが無いので経路の始点の印と終点の輪を使う。
  S14: {
    testId: 's14',
    marks: ['[data-testid="s14-map-route-start"]', '[data-testid="s14-map-dest"]'],
    async open(page) {
      await gotoScreenWithRouteRobot(page, 'S14', { mode: 'REPLAY', state: 'RUN' }, {
        routes: [{ id: 'r', name: 'r', length_m: 1, point_count: 2 }],
        preview: [A, B], status: { target_index: 0 }, map: MAP, routePose: { x: 0, y: 0, yaw: 0, frame: 'map' },
      })
      await page.locator('#s14').waitFor()
    },
  },
}

const centre = async (loc) => {
  const r = await loc.evaluate((el) => el.getBoundingClientRect().toJSON())
  return [r.x + r.width / 2, r.y + r.height / 2]
}

// 画面上で測った値と数字の比較。数字は丸めて出る（m は小数 1 桁＝±0.05 m、
// cm は整数＝±0.5 cm）ので、許す相対誤差はその丸めの幅＋画素の端数の 0.5%。
async function measure(page, s) {
  const scale = page.locator(`[data-testid="${s.testId}-map-scale"]`)
  const text = (await scale.innerText()).trim()
  const isCm = text.endsWith('cm')
  const labelM = parseFloat(text) / (isCm ? 100 : 1)
  const halfStep = isCm ? 0.005 : 0.05
  const barPx = await scale.locator('span').evaluate((el) => el.getBoundingClientRect().width)
  const [ax, ay] = await centre(page.locator(s.marks[0]))
  const [bx, by] = await centre(page.locator(s.marks[1]))
  const fromMap = Math.hypot(bx - ax, by - ay) / KNOWN_M
  const fromBar = barPx / labelM
  return { text, barPx, error: Math.abs(fromBar / fromMap - 1), tol: halfStep / (labelM - halfStep) + 0.005 }
}

async function expectScaleMatches(page, s, note) {
  // 表示倍率は ResizeObserver で後から反映されるので poll する。
  await expect.poll(async () => {
    const m = await measure(page, s)
    return m.error <= m.tol ? 'ok' : `${note}: 数字 ${m.text} のずれ ${(m.error * 100).toFixed(1)}%（許容 ${(m.tol * 100).toFixed(1)}%）`
  }).toBe('ok')
}

// SVG の箱が「高さで決まる」か「幅で決まる」か（viewBox は 340x250）。
const limitedBy = (page, s) => page.locator(`[data-testid="${s.testId}-map"]`).evaluate(
  (el) => (el.clientWidth / el.clientHeight > 340 / 250 ? 'height' : 'width'))

const zoomIn = (page, s) => page.locator(`[data-testid="${s.testId}-map"]`).evaluate((el) => {
  for (let i = 0; i < 4; i += 1) el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true }))
})

// 縦長では S-21・S-14 の地図が幅で決まる。S-20 は縦長でも地図の箱が横長で高さで決まる
// （S-20 の幅で決まる場合は下の「高さだけ・幅だけ」の試験で作る）。
const PORTRAIT_LIMIT = { S20: 'height', S21: 'width', S14: 'width' }

for (const [name, s] of Object.entries(SCREENS)) {
  for (const [shape, viewport, expected] of [['横長', LANDSCAPE, 'height'], ['縦長', PORTRAIT, PORTRAIT_LIMIT[name]]]) {
    test(`${name} ${shape}: 縮尺の線と数字が地図の距離に合う（拡大後も）`, async ({ page }) => {
      await page.setViewportSize(viewport)
      await s.open(page)
      await expect(page.locator(`[data-testid="${s.testId}-map-scale"]`)).toBeVisible()
      expect(await limitedBy(page, s)).toBe(expected)
      await expectScaleMatches(page, s, '拡大前')
      const before = await measure(page, s)
      await zoomIn(page, s)
      await expect.poll(async () => (await measure(page, s)).text).not.toBe(before.text)
      await expectScaleMatches(page, s, '拡大後')
    })
  }
}

test('S20: 地図を回しても縮尺は地図の距離に合う', async ({ page }) => {
  await page.setViewportSize(LANDSCAPE)
  await SCREENS.S20.open(page)
  const right = page.locator('[data-testid="s20-map-rotate-right"]')
  for (let i = 0; i < 3; i += 1) await right.click()
  await expect(page.locator('[data-testid="s20-map"] > g')).toHaveAttribute('transform', /rotate\(45 /)
  await expectScaleMatches(page, SCREENS.S20, '45°')
})

test('S20: 地図の高さだけ・幅だけが変わっても数字が追従する', async ({ page }) => {
  await page.setViewportSize(LANDSCAPE)
  await SCREENS.S20.open(page)
  await expectScaleMatches(page, SCREENS.S20, '変更前')
  const svg = page.locator('[data-testid="s20-map"]')
  const size = () => svg.evaluate((el) => [el.clientWidth, el.clientHeight])
  const [w0, h0] = await size()
  await svg.evaluate((el, h) => { el.style.height = `${h}px` }, Math.round(h0 * 0.6))
  expect((await size())[0]).toBe(w0)
  await expectScaleMatches(page, SCREENS.S20, '高さだけ縮めた後')
  await svg.evaluate((el, w) => { el.style.width = `${w}px` }, Math.round(w0 * 0.3))
  expect(await limitedBy(page, SCREENS.S20)).toBe('width')
  await expectScaleMatches(page, SCREENS.S20, '幅で決まる状態へ縮めた後')
})

// ピンの当たり判定は画面の論理 60 px（Spec-webui.md §6.1）。縮尺の線も論理 60 px
// なので、画面上で同じ大きさになる（どちらもステージの拡大を受ける）。
for (const [name, shape, viewport, expected] of [['S20', '横長', LANDSCAPE, 'height'], ['S21', '縦長', PORTRAIT, 'width']]) {
  test(`${name} ${shape}: ピンの当たり判定が画面上で 60 論理 px`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await SCREENS[name].open(page)
    expect(await limitedBy(page, SCREENS[name])).toBe(expected)
    const bar = page.locator(`[data-testid="${SCREENS[name].testId}-map-scale"] span`)
    const hit = page.locator(SCREENS[name].marks[0])
    await expect.poll(async () => {
      const barPx = await bar.evaluate((el) => el.getBoundingClientRect().width)
      const hitPx = await hit.evaluate((el) => el.getBoundingClientRect().width)
      return Math.abs(hitPx / barPx - 1) < 0.02 ? 'ok' : `当たり判定 ${hitPx}px / 線 ${barPx}px`
    }).toBe('ok')
  })
}
