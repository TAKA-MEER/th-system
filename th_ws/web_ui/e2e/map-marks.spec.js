// 機体の印・印の名前・教示の始点の印（Spec-webui.md §6.1・D145・D146）。
// 画面の位置と大きさの期待値は、地図ラスタの矩形と地図の大きさから出す（実装の変換は使わない）。
import { test, expect } from '@playwright/test'
import {
  gotoScreen, gotoScreenWithOnsite, gotoScreenWithRouteRobot, onsiteServiceCalls, unlockOnsiteVenueMap,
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

// ── 呼び出し側（OnsiteMap）が placeName に渡すもの ──
const centerOf = async (loc) => { const r = await rect(loc); return [r.x + r.w / 2, r.y + r.h / 2] }
const pinCenter = (page, id) => page.getByTestId(`s21-map-pin-${id}`).evaluate((el) => { const m = el.getScreenCTM(); return [m.e, m.f] })
// 2 つのピンの画面の位置から、画面の点 → 地図の座標（回転・倍率・y の反転）
async function screenToMap(page, [p, q]) {
  const [a, b] = [await pinCenter(page, p.id), await pinCenter(page, q.id)]
  const w = (n) => [n.pose.position.x, n.pose.position.y]
  const [wa, wb] = [w(p), w(q)]
  const [ux, uy] = [wb[0] - wa[0], wb[1] - wa[1]]
  const [vx, vy] = [b[0] - a[0], -(b[1] - a[1])]
  const d = vx * vx + vy * vy
  const [c, s] = [(ux * vx + uy * vy) / d, (uy * vx - ux * vy) / d]
  return ([x, y]) => {
    const [dx, dy] = [x - a[0], -(y - a[1])]
    return [wa[0] + c * dx - s * dy, wa[1] + s * dx + c * dy]
  }
}
async function putRobot(page, toMap, at, deg = 0) {
  await setPose(page, pose(...toMap(at), deg))
  await expect.poll(async () => {
    const c = await centerOf(page.getByTestId('s21-map-robot-footprint'))
    return Math.hypot(c[0] - at[0], c[1] - at[1])
  }).toBeLessThan(0.5)
}
const SMALL = {
  info: { ...MAP.info, width: 50, height: 35 }, data: new Array(1750).fill(0),
}

test('斜めに回した地図では、機体も画面で見えている向きで名前との重なりを見る', async ({ page }) => {
  const pins = [pin('h', 'H', 1, 1, 'HOME'), pin('a', 'A', 2.5, 2)]
  await open21(page, pose(4, 1), { pins, routeMap: SMALL })
  await page.evaluate(() => window.__thSetTestMapSession(
    { slot: 'VENUE', session_id: 'v', mode: 'LOCALIZING', dirty: false, instance_id: 'i', view_rotation_deg: 45 }))
  const label = page.getByTestId('s21-map-pin-label-a')
  const foot = page.getByTestId('s21-map-robot-footprint')
  // yaw 0 の機体が、画面ではひし形に見える
  await expect.poll(() => foot.evaluate((el) => { const m = el.getScreenCTM(); return Math.round((Math.atan2(m.b, m.a) * 180) / Math.PI) })).toBe(45)
  await expect(label).toHaveAttribute('data-side', 'below')
  const toMap = await screenToMap(page, pins)
  const half = (await rect(foot)).w / 2 / Math.SQRT2
  const l = await rect(label)
  // 名前の右下の角の先。ひし形なら角に届かず、辺が水平・垂直の四角なら重なる
  const at = [l.x + l.w + half * 0.8, l.y + l.h + half * 0.8]
  await putRobot(page, toMap, at, 0)
  await expect(label).toHaveAttribute('data-side', 'below')
  await putRobot(page, toMap, at, 45)
  await expect(label).not.toHaveAttribute('data-side', 'below')
})

test('境目で機体が小さく動いても、名前の側は行き来しない', async ({ page }) => {
  await open21(page, pose(4, 3))
  const label = page.getByTestId('s21-map-pin-label-a')
  const toMap = await screenToMap(page, PINS)
  const half = (await rect(page.getByTestId('s21-map-robot-footprint'))).h / 2
  const l = await rect(label)
  const x = l.x + l.w / 2
  // 下から 1 px ずつ近づけて、名前が移る境目を探す
  let y = l.y + l.h + half + 6
  await putRobot(page, toMap, [x, y])
  await expect(label).toHaveAttribute('data-side', 'below')
  for (let i = 0; i < 16 && await label.getAttribute('data-side') === 'below'; i += 1) {
    y -= 1
    await putRobot(page, toMap, [x, y])
  }
  const side = await label.getAttribute('data-side')
  expect(side).not.toBe('below')
  const seen = []
  for (const d of [3, 0, 4, 1, 3]) {
    await putRobot(page, toMap, [x, y + d])
    seen.push(await label.getAttribute('data-side'))
  }
  expect(seen).toEqual(seen.map(() => side))
  // はっきり離れたら下へ戻る
  await putRobot(page, toMap, [x, y + 16])
  await expect(label).toHaveAttribute('data-side', 'below')
})

test('地図をタップして登録する間は、名前の上を押してもピンを選ばず、その場所を登録する', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', { mode: 'PREP', state: 'MAPPING', tracker_enabled: true }, {
    pins: PINS, targets: NO_TARGETS, routeMap: MAP, mappingActive: true, pose: pose(4, 5.5),
  })
  const label = page.getByTestId('s20-map-pin-label-a')
  const balloon = page.getByTestId('s20-pin-balloon')
  // ふだんは名前を押すとピンの吹き出しが出る
  await label.click()
  await expect(balloon).toBeVisible()
  const m = await rect(page.getByTestId('s20-map'))
  await page.mouse.click(m.x + m.w * 0.55, m.y + m.h * 0.75)
  await expect(balloon).toHaveCount(0)

  await page.evaluate(() => { window.__thTestRegisterPinMapTap = { success: true, pin: {}, message: '登録しました' } })
  await page.getByTestId('s20-method-tap').click()
  await page.getByTestId('s20-reg-panel').click()
  const [x, y] = await centerOf(label)
  const raster = await rect(page.getByTestId('s20-map-raster'))
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.up()
  await expect(page.getByTestId('s20-maptap-confirm-card')).toBeVisible()
  // ポインタを経ない click（支援技術など）でも選ばない
  await label.dispatchEvent('click')
  await expect(balloon).toHaveCount(0)
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x - 120, y, { steps: 5 })
  await page.mouse.up()
  await expect(balloon).toHaveCount(0)
  await page.getByTestId('s20-maptap-confirm').click()
  const { service, request } = (await onsiteServiceCalls(page)).at(-1)
  expect(service).toBe('/onsite/register_pin')
  expect(request.method).toBe('MAP_TAP')
  expect(Math.abs(request.tap1_x - ((x - raster.x) / raster.w) * 10)).toBeLessThan(0.03)
  expect(Math.abs(request.tap1_y - (1 - (y - raster.y) / raster.h) * 7)).toBeLessThan(0.03)
})
