// 機体の印・印の名前・教示の始点の印（Spec-webui.md §6.1・D145・D146）。
// 画面の位置と大きさの期待値は、地図ラスタの矩形と地図の大きさから出す（実装の変換は使わない）。
import { test, expect } from '@playwright/test'
import {
  gotoScreen, gotoScreenWithOnsite, gotoScreenWithRouteRobot, unlockOnsiteVenueMap,
} from './helpers.js'

const GREEN = '#1f7a35'
// 10 m × 7 m の空き部屋（0.1 m）。原点は (0, 0)
const MAP = {
  info: {
    resolution: 0.1, width: 100, height: 70,
    origin: { position: { x: 0, y: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
  },
  data: new Array(7000).fill(0),
}
const pin = (id, name, x, y, kind = 'PANEL') => ({
  id, name, kind, registered_at: '',
  pose: { position: { x, y, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
})
const PINS = [pin('h', '待機場所', 1.5, 1.5, 'HOME'), pin('a', '盤 A-1', 7, 4)]
const NO_TARGETS = { candidates: [], selected_index: -1, confidence: 0, is_lost: false, lost_reason: '' }
const pose = (x, y, deg = 0) => ({ x, y, yaw: (deg * Math.PI) / 180, frame: 'map' })
const setPose = (page, p) => page.evaluate((v) => window.__thSetTestRoutePose(v), p)
const rect = (loc) => loc.evaluate((el) => {
  const r = el.getBoundingClientRect()
  return { x: r.x, y: r.y, w: r.width, h: r.height }
})
const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

async function open21(page, p, extra = {}) {
  await gotoScreenWithOnsite(page, 'S21', { mode: 'IDLE', state: 'NONE' }, {
    pins: PINS, targets: NO_TARGETS, routeMap: MAP, openVenueMap: { success: true, message: '' }, pose: p, ...extra,
  })
  await unlockOnsiteVenueMap(page)
  await expect(page.getByTestId('s21-map-raster')).toBeVisible()
}
const teach = (page, s, { preview, points }) => gotoScreenWithRouteRobot(page, s,
  { mode: s === 'S13' ? 'TEACH_MANUAL' : 'TEACH_FOLLOW', state: 'REC', tracker_enabled: true }, {
    routes: [], preview, status: { recorded_m: 1, elapsed_sec: 3, points }, map: MAP, pose: pose(3, 3),
  })

test('機体は縁まで含めて実寸の濃い緑の四角に、白い三角', async ({ page }) => {
  await open21(page, pose(4, 3))
  const foot = page.getByTestId('s21-map-robot-footprint')
  const pxPerM = (await rect(page.getByTestId('s21-map-raster'))).w / 10
  const r = await rect(foot)
  expect(Math.abs(r.w - 0.55 * pxPerM)).toBeLessThan(0.6)
  expect(Math.abs(r.h - 0.55 * pxPerM)).toBeLessThan(0.6)
  // 印のどの部分も実寸の外へ出ない
  const all = await rect(page.getByTestId('s21-map-robot'))
  expect(all.w).toBeLessThan(r.w + 0.6)
  await expect(page.getByTestId('s21-map-robot-head')).toHaveAttribute('fill', '#ffffff')
  const fills = await page.getByTestId('s21-map-robot').locator('rect').evaluateAll((els) => els.map((e) => e.getAttribute('fill')))
  expect(fills).toEqual(['#1a1a1a', '#ffffff', GREEN])
})

test('描く順: 点 → 経路 → ピン → 機体 → 名前', async ({ page }) => {
  await gotoScreenWithRouteRobot(page, 'S14', { mode: 'REPLAY', state: 'RUN' }, {
    routes: [{ id: 'r1', name: '経路1', length_m: 5, point_count: 3 }],
    preview: [{ x: 2, y: 2 }, { x: 5, y: 3 }, { x: 8, y: 5 }], status: { localize_quality: 'high' },
    map: MAP, routePose: pose(5, 3), pose: pose(5, 3),
    scan: { angle_min: 0, angle_increment: Math.PI / 2, range_min: 0.05, range_max: 12, ranges: [1, 1, 1, 1] },
  })
  const order = (ids) => page.evaluate((list) => {
    const els = list.map((id) => document.querySelector(`[data-testid="${id}"]`))
    return els.map((e, i) => (e ? i === 0 || !!(els[i - 1].compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING) : `無い ${list[i]}`))
  }, ids)
  await expect(page.getByTestId('s14-map-robot')).toBeVisible()
  expect(await order(['s14-map-path', 's14-map-route-start', 's14-map-robot', 's14-map-route-start-label'])).toEqual([true, true, true, true])
  if (await page.getByTestId('s14-map-scan').count()) {
    expect(await order(['s14-map-scan', 's14-map-robot'])).toEqual([true, true])
  }
  await open21(page, pose(4, 3))
  expect(await order(['s21-map-pin-a', 's21-map-robot', 's21-map-pin-label-a'])).toEqual([true, true, true])
})

test('名前は機体と重なる間だけ空いた側へ移り、番号が隠れたら番号を添える', async ({ page }) => {
  await open21(page, pose(4, 3))
  const label = page.getByTestId('s21-map-pin-label-a')
  const foot = page.getByTestId('s21-map-robot-footprint')
  await expect(label).toHaveAttribute('data-side', 'below')
  await expect(label).toHaveText('盤 A-1')
  // 盤の少し下に着く: 下の名前と番号に重なる
  await setPose(page, pose(7, 3.75))
  await expect(label).not.toHaveAttribute('data-side', 'below')
  await expect(label).toHaveText('1　盤 A-1')
  expect(hit(await rect(label), await rect(foot))).toBe(false)
  // 替わったときに薄く現れる
  expect(await label.locator('xpath=..').evaluate((e) => getComputedStyle(e).animationName)).toBe('map-name-in')
  await setPose(page, pose(4, 3))
  await expect(label).toHaveAttribute('data-side', 'below')
  await expect(label).toHaveText('盤 A-1')
})

test('機体が待機場所の真上にいても名前が読め、ピンを押せる', async ({ page }) => {
  await open21(page, pose(1.5, 1.5, 30))
  const label = page.getByTestId('s21-map-pin-label-h')
  await expect(label).toHaveText('待機場所')
  // 回った四角の外接矩形ではなく、四角そのものと比べる: 名前の箱の四隅と辺の中央が機体に当たらない
  const covered = await label.evaluate((el) => {
    const r = el.getBoundingClientRect()
    const foot = document.querySelector('[data-testid="s21-map-robot-footprint"]')
    const m = foot.getScreenCTM().inverse()
    const h = foot.width.baseVal.value / 2
    const out = []
    for (const fx of [0, 0.25, 0.5, 0.75, 1]) for (const fy of [0.25, 0.75]) {
      const p = new DOMPoint(r.x + r.width * fx, r.y + r.height * fy).matrixTransform(m)
      if (Math.abs(p.x) < h && Math.abs(p.y) < h) out.push([fx, fy])
    }
    return out
  })
  expect(covered).toEqual([])
  const f = await rect(page.getByTestId('s21-map-robot-footprint'))
  const top = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('[data-testid^="s21-map-pin-"]')?.dataset.testid,
    [f.x + f.w / 2, f.y + f.h / 2])
  expect(top).toBe('s21-map-pin-h')
})

test('回した地図でも、画面で見た重なりで側を選び、名前は正立する', async ({ page }) => {
  await open21(page, pose(4, 3), { pins: [pin('a', 'A', 7, 4)] })
  await page.evaluate(() => window.__thSetTestMapSession(
    { slot: 'VENUE', session_id: 'v', mode: 'LOCALIZING', dirty: false, instance_id: 'i', view_rotation_deg: 90 }))
  const label = page.getByTestId('s21-map-pin-label-a')
  await expect(label).toHaveAttribute('data-side', 'below')
  // 時計回りに 90° 回した地図では、map の +x が画面の下、-y が画面の左。
  // 左に並んでいる間は重ならない（回さずに数えると、下の名前に重なる位置）
  await setPose(page, pose(7, 3.5))
  await page.waitForTimeout(100)
  await expect(label).toHaveAttribute('data-side', 'below')
  await setPose(page, pose(7.5, 4))
  await expect(label).not.toHaveAttribute('data-side', 'below')
  expect(hit(await rect(label), await rect(page.getByTestId('s21-map-robot-footprint')))).toBe(false)
  const m = await label.evaluate((el) => { const c = el.getScreenCTM(); return [c.b, c.c] })
  for (const v of m) expect(Math.abs(v)).toBeLessThan(1e-6)
})

for (const s of ['S12', 'S13']) {
  const id = s === 'S12' ? 's12-map' : 's13-map'
  test(`${s}: 記録中は始めた所に「始点」。点が無い間は出さない`, async ({ page }) => {
    await teach(page, s, { preview: [], points: 0 })
    await expect(page.getByTestId(`${id}-map-robot`)).toBeVisible()
    await expect(page.getByTestId(`${id}-map-route-start`)).toHaveCount(0)
    await expect(page.getByTestId(`${id}-map-route-start-label`)).toHaveCount(0)
    await page.evaluate(() => {
      window.__thSetTestRoutePreview([{ x: 2, y: 2 }, { x: 3, y: 3 }])
      window.__thSetTestRouteStatus({ recorded_m: 1.4, elapsed_sec: 5, points: 2 })
    })
    await expect(page.getByTestId(`${id}-map-route-start-label`)).toHaveText('始点')
    const raster = await rect(page.getByTestId(`${id}-map-raster`))
    const mark = await rect(page.getByTestId(`${id}-map-route-start`))
    expect(Math.abs(mark.x + mark.w / 2 - (raster.x + raster.w * 0.2))).toBeLessThan(1.5)
    expect(Math.abs(mark.y + mark.h / 2 - (raster.y + raster.h * (1 - 2 / 7)))).toBeLessThan(1.5)
    // 記録の先端は機体のいる所なので、行き先の輪は出さない
    await expect(page.getByTestId(`${id}-map-dest`)).toHaveCount(0)
  })
}

test('教示の始点の印は教示再生の始点の印と同じ形', async ({ page }) => {
  const look = (tid) => page.getByTestId(tid).locator('circle').evaluateAll((els) => els.map((e) => [e.getAttribute('r'), e.getAttribute('fill')]))
  await teach(page, 'S13', { preview: [{ x: 2, y: 2 }, { x: 3, y: 3 }], points: 2 })
  await expect(page.getByTestId('s13-map-map-route-start')).toBeVisible()
  const a = await look('s13-map-map-route-start')
  await gotoScreenWithRouteRobot(page, 'S14', { mode: 'REPLAY', state: 'READY' }, {
    routes: [], preview: [{ x: 2, y: 2 }, { x: 5, y: 3 }], status: { localize_quality: 'high' }, map: MAP, routePose: pose(5, 3),
  })
  await expect(page.getByTestId('s14-map-route-start')).toBeVisible()
  expect(await look('s14-map-route-start')).toEqual(a)
  expect(a.length).toBe(3)
})

test('レーダーの機体は範囲に合わせた実寸で上向き、手前にいてもタップを通し、文は機体に重ならない', async ({ page }) => {
  await page.addInitScript(() => {
    window.__thTestPersonTargets = { candidates: [{ x: 0.2, y: 0 }], selected_index: 0, confidence: 0.9, is_lost: false, lost_reason: '' }
  })
  await gotoScreen(page, 'S10', { mode: 'FOLLOW', state: 'RUN', tracker_enabled: true })
  const foot = page.getByTestId('radar-robot-footprint')
  await expect(foot).toBeVisible()
  // 外の輪の半径が表示範囲
  const ring = await rect(page.locator('.rv-ring').last())
  const heading = page.getByTestId('radar-heading-text')
  for (const m of [1, 10, 3]) {
    await page.getByTestId('radar-range-slider').fill(String(m))
    await expect(page.getByTestId('radar-range-value')).toContainText(String(m))
    const r = await rect(foot)
    expect(Math.abs(r.w - (ring.w / (2 * m)) * 0.55), `${m} m`).toBeLessThan(0.6)
    expect(hit(await rect(heading), r), `「前」が機体に重なる: ${m} m`).toBe(false)
  }
  const f = await rect(foot)
  const head = page.getByTestId('radar-robot-head')
  expect(await head.evaluate((el) => {
    const p = el.getPointAtLength(0).matrixTransform(el.getScreenCTM())
    const c = new DOMPoint(0, 0).matrixTransform(el.getScreenCTM())
    return [Math.abs(p.x - c.x) < 0.5, p.y < c.y - 2]
  })).toEqual([true, true])
  // 機体は最前面。下に隠れた候補も、機体の上から押せる
  expect(await page.evaluate(() => !!(document.querySelector('[data-testid="radar-heading"]')
    .compareDocumentPosition(document.querySelector('[data-testid="radar-cand-0"]')) & Node.DOCUMENT_POSITION_PRECEDING))).toBe(true)
  expect(await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y).closest('[data-testid="radar-cand-0"]'),
    [f.x + f.w / 2, f.y + f.h / 2])).toBe(true)
  await page.evaluate(() => window.__thSetTestPersonTargets({ candidates: [], selected_index: -1, confidence: 0, is_lost: false, lost_reason: '' }))
  const msg = page.locator('[data-testid="radar-empty"], [data-testid="radar-booting"]')
  await expect(msg).toBeVisible()
  expect(hit(await rect(msg), f)).toBe(false)
})

test('機体のまわりの図: 塗った機体より手前に点と近い側の縁がある', async ({ page }) => {
  await page.addInitScript(() => {
    window.__thTunableStubs = { obstacle_limiter: { values: { obstacle_floor_distance_m: 0.575 } } }
    const scan = { angle_min: 0, angle_increment: Math.PI / 2, range_min: 0.05, range_max: 12, ranges: [0.375, 3, 3, 3] }
    window.__thTestScan = scan
    setInterval(() => window.__thSetTestScan?.({ ...scan }), 400)
  })
  await gotoScreen(page, 'S11', { mode: 'MANUAL', state: 'RUN', auto_brake: true })
  await expect(page.getByTestId('surround-near-edges')).toBeVisible()
  await expect(page.getByTestId('surround-robot-footprint')).toHaveAttribute('width', '66')
  await expect(page.getByTestId('surround-robot').locator(`rect[fill="${GREEN}"]`)).toHaveCount(1)
  const after = (tid) => page.evaluate((id) => !!(document.querySelector('[data-testid="surround-robot"]')
    .compareDocumentPosition(document.querySelector(`[data-testid="${id}"]`)) & Node.DOCUMENT_POSITION_FOLLOWING), tid)
  expect(await after('surround-point-near')).toBe(true)
  expect(await after('surround-near-edges')).toBe(true)
})

test('凡例の「機体」の見本も同じ塗り', async ({ page }) => {
  await open21(page, pose(4, 3))
  await page.getByTestId('s21-map-legend-toggle').click()
  const fills = await page.getByTestId('legend-robot').locator('rect').evaluateAll((els) => els.map((e) => e.getAttribute('fill')))
  expect(fills).toEqual(['#1a1a1a', '#ffffff', GREEN])
})

// 計器の小さな機体と始業点検の絵も、地図と同じ印（濃い緑・白い縁・黒い線・上向きの白い三角）
const markOf = (loc) => loc.evaluate((el) => {
  const last = [...el.querySelectorAll('path')].at(-1)
  const m = last.getScreenCTM()
  const tip = last.getPointAtLength(0).matrixTransform(m)
  const c = new DOMPoint(0, 0).matrixTransform(m)
  return {
    boxes: [...el.querySelectorAll('rect')].map((r) => r.getAttribute('fill')),
    head: last.getAttribute('fill'), up: Math.abs(tip.x - c.x) < 0.5 && tip.y < c.y - 2,
  }
})
const MARK = { boxes: ['#1a1a1a', '#ffffff', GREEN], head: '#ffffff', up: true }

test('S-11 の計器の機体も同じ印で、クローラの帯は残る', async ({ page }) => {
  await gotoScreen(page, 'S11', { mode: 'MANUAL', state: 'RUN' })
  const g = page.getByTestId('gauge-robot')
  await expect(g).toBeVisible()
  expect(await markOf(g)).toEqual(MARK)
  const r = await rect(g)
  const crawlers = await g.evaluate((el) => [...el.parentNode.children].filter((c) => c.tagName === 'rect').map((c) => {
    const b = c.getBoundingClientRect()
    return { x: b.x, w: b.width }
  }))
  expect(crawlers.length).toBe(2)
  expect(crawlers[0].x + crawlers[0].w).toBeLessThanOrEqual(r.x)
  expect(crawlers[1].x).toBeGreaterThanOrEqual(r.x + r.w)
})

test('S-30 のモーターの図の機体も同じ印', async ({ page }) => {
  await gotoScreen(page, 'S30', { mode: 'OPCHECK', state: 'RUNNING_CHECK' })
  await page.getByTestId('s30-item-MOTOR').click()
  const picts = page.getByTestId('robot-pict')
  await expect(picts).toHaveCount(2)
  for (let i = 0; i < 2; i += 1) expect(await markOf(picts.nth(i))).toEqual(MARK)
})
