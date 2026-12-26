// 追従のレーダーの近い物・止めている物・輪の数字・スライダ（Spec-webui §3.5・§6。D148・D149）。
import { test, expect } from '@playwright/test'
import { gotoScreen, gotoScreenWithRouteRobot, stubStopDistance } from './helpers.js'

const H = 0.275
const YELLOW = 'rgb(255, 209, 0)'
const MODES = {
  S10: { mode: 'FOLLOW', state: 'RUN', tracker_enabled: true, zone: 'OUT', speed_limit: 'v_max', auto_brake: true },
  S12: { mode: 'TEACH_FOLLOW', state: 'REC', tracker_enabled: true, zone: 'OUT', speed_limit: 'v_max', auto_brake: true },
}
const TARGETS = { candidates: [{ x: 1.9, y: 1.2 }], selected_index: 0, confidence: 0.87, is_lost: false, lost_reason: '' }
// 機体座標（x=前、y=左）の点だけが返る 1°刻みのスキャン
function scanOf(...points) {
  const ranges = new Array(360).fill(null)
  for (const [x, y] of points) {
    const deg = Math.round((Math.atan2(y, x) * 180) / Math.PI)
    ranges[(deg + 360) % 360] = Math.hypot(x, y)
  }
  return { header: { stamp: { sec: 0, nanosec: 0 } }, angle_min: 0, angle_increment: Math.PI / 180, range_min: 0.05, range_max: 12, ranges }
}
const front = (d) => [H + d, 0]
const left = (d) => [0, H + d]

// 点は 0.5 秒おき、/follow/hold は 5 Hz で届き続ける（__thHoldScan・publishHold(null) で止める）
async function open(page, screen = 'S10', { scan = scanOf(front(2)), speed = 0, wz = 0, targets = TARGETS } = {}) {
  await stubStopDistance(page, 0.575)
  await page.addInitScript((v) => {
    window.__thTestScan = v.scan
    window.__thTestPersonTargets = v.targets
    window.__thTestWheelSpeeds = { measured: [{ t: 0, left: v.speed, right: v.speed }], command: [] }
    window.__thTestOdomTwist = { vx: v.speed, wz: v.wz }
    setInterval(() => {
      const s = window.__thLiveScan ?? v.scan
      if (!window.__thHoldScan) window.__thSetTestScan?.({ ...s })
    }, 500)
  }, { scan, speed, wz, targets })
  if (screen === 'S12') await gotoScreenWithRouteRobot(page, 'S12', MODES.S12, { routes: [], preview: [{ x: 0, y: 0 }] })
  else await gotoScreen(page, 'S10', MODES.S10)
  await expect(page.getByTestId('radar')).toBeVisible()
}
const setScan = (page, scan) => page.evaluate((s) => { window.__thLiveScan = s; window.__thSetTestScan(s) }, scan)
const setSpeed = (page, v) => page.evaluate((s) => window.__thSetTestWheelSpeeds({ measured: [{ t: 0, left: s, right: s }], command: [] }), v)
const publishHold = (page, reason, points = []) => page.evaluate(([r, pts]) => {
  clearInterval(window.__holdTimer)
  if (r === null) return
  const send = () => window.__thSetTestFollowHold({ header: { stamp: { sec: 0, nanosec: 0 }, frame_id: 'base_link' }, reason: r, points: pts })
  send()
  window.__holdTimer = setInterval(send, 200)
}, [reason, points])
const BOX = [-0.1, 0, 0.1].map((y) => ({ x: 1.3, y, z: 0 }))

const edges = (page) => page.getByTestId('radar-near-edges')
const edge = (page, side) => page.getByTestId(`radar-edge-${side}`)
const yellow = (page) => page.getByTestId('radar-near-points').locator('.rv-near circle')
const grey = (page) => page.getByTestId('radar-scan-points').locator('circle')

// 縁の点いた時刻（ms）
async function onsets(page, ms) {
  return page.evaluate((duration) => new Promise((resolve) => {
    const out = []
    let last = null
    const t0 = performance.now()
    const look = () => {
      const on = document.querySelector('[data-testid="radar-near-edges"]')?.getAttribute('data-on') === '1'
      if (last === false && on) out.push(performance.now() - t0)
      last = on
    }
    look()
    const mo = new MutationObserver(look)
    mo.observe(document.querySelector('[data-testid="radar"]'), { subtree: true, childList: true, attributes: true })
    setTimeout(() => { mo.disconnect(); resolve(out) }, duration)
  }), ms)
}

for (const screen of ['S10', 'S12']) {
  test(`${screen}: 近い点は黄、近い側の縁が段の太さで出る。距離の数字は出さない`, async ({ page }) => {
    await open(page, screen, { scan: scanOf(front(2), left(0.12), [-(H + 0.5), 0]) })
    await expect(edge(page, 'left')).toHaveAttribute('data-stage', '3')
    await expect(edge(page, 'back')).toHaveAttribute('data-stage', '1')
    await expect(edges(page).locator('rect')).toHaveCount(2)
    expect(Number(await edge(page, 'left').getAttribute('width'))).toBeGreaterThan(Number(await edge(page, 'back').getAttribute('height')))
    await expect(yellow(page)).toHaveCount(2)
    await expect(yellow(page).first()).toHaveCSS('fill', YELLOW)
    await expect(grey(page)).toHaveCount(1)
    await expect(page.getByTestId('radar')).not.toContainText('cm')
    // 止まっている間は点いたまま
    await expect(edges(page)).toHaveAttribute('data-steady', '1')
    expect(await onsets(page, 1200)).toEqual([])
    await expect(edges(page)).toHaveAttribute('data-on', '1')
    // 走り出すと点滅する
    await setSpeed(page, 0.3)
    await expect(edges(page)).toHaveAttribute('data-steady', '0')
    expect((await onsets(page, 1500)).length).toBeGreaterThanOrEqual(3)
  })

  test(`${screen}: 止めている物は離れていても黄、その側の縁は動いていても点いたまま。解ける・途絶で残らない`, async ({ page }) => {
    await open(page, screen, { speed: 0.3 })
    await expect(grey(page)).toHaveCount(1)
    await expect(edges(page)).toHaveCount(0)
    await expect(yellow(page)).toHaveCount(0)
    await publishHold(page, 'obstacle', BOX)
    await expect(yellow(page)).toHaveCount(3)
    await expect(edge(page, 'front')).toBeVisible()
    await expect(edges(page).locator('rect')).toHaveCount(1)
    await expect(edges(page)).toHaveAttribute('data-steady', '1')
    expect(await onsets(page, 1500)).toEqual([])
    await expect(edges(page)).toHaveAttribute('data-on', '1')
    // 解けて待つ間（点は空）
    await publishHold(page, 'obstacle', [])
    await expect(edges(page)).toHaveCount(0)
    await expect(yellow(page)).toHaveCount(0)
    // 途絶: 1 秒で消える
    await publishHold(page, 'obstacle', BOX)
    await expect(edge(page, 'front')).toBeVisible()
    await publishHold(page, null)
    await expect(edges(page)).toHaveCount(0, { timeout: 1500 })
    await expect(yellow(page)).toHaveCount(0)
    // 人に近づいて止まったときは、点が付いていても示さない
    await publishHold(page, 'obstacle', BOX)
    await expect(edge(page, 'front')).toBeVisible()
    await publishHold(page, 'person_close', BOX)
    await expect(edges(page)).toHaveCount(0)
    await expect(yellow(page)).toHaveCount(0)
  })

  test(`${screen}: 旋回すると、点と止めている物の点がいまの機体基準へ回る`, async ({ page }) => {
    await open(page, screen)
    const pose = (yaw, t) => page.evaluate((p) => window.__thSetTestOdomPose(p), { x: 0, y: 0, yaw, t })
    await pose(0, 0)
    await publishHold(page, 'obstacle', BOX)
    await expect(edge(page, 'front')).toBeVisible()
    const at = (l) => l.evaluate((c) => [+c.getAttribute('cx'), +c.getAttribute('cy')])
    expect((await at(grey(page).first()))[0]).toBeCloseTo(120, 1)
    // 左へ 90° 回ると、前の物は右に見える
    await pose(Math.PI / 2, 0.1)
    await expect(edge(page, 'right')).toBeVisible()
    await expect(edge(page, 'front')).toHaveCount(0)
    for (const l of [grey(page).first(), yellow(page).nth(1)]) {
      const [x, y] = await at(l)
      expect(x).toBeGreaterThan(150)
      expect(y).toBeCloseTo(120, 1)
    }
  })

  test(`${screen}: スティックに触れている間は、止まっていても点滅する`, async ({ page }) => {
    await open(page, screen, { scan: scanOf(front(0.1)) })
    await expect(edges(page)).toHaveAttribute('data-steady', '1')
    await page.keyboard.down('w')
    await expect(edges(page)).toHaveAttribute('data-steady', '0')
    await page.keyboard.up('w')
    await expect(edges(page)).toHaveAttribute('data-steady', '1')
  })
}

test('その場の旋回だけでも点滅する', async ({ page }) => {
  await open(page, 'S10', { scan: scanOf(front(0.1)), wz: 0.5 })
  await expect(edges(page)).toHaveAttribute('data-steady', '0')
})

test('段・側・止めている物が変わり続けても、どの 1 秒も 3 回を超えない', async ({ page }) => {
  await open(page, 'S10', { scan: scanOf(front(0.1)), speed: 0.3 })
  await expect(edges(page)).toBeVisible()
  const recording = onsets(page, 5000)
  const kinds = [scanOf(left(0.5)), scanOf(front(0.1)), scanOf(front(3)), scanOf(front(0.25), left(0.1))]
  for (let i = 0; i < 40; i += 1) {
    await setScan(page, kinds[i % 4])
    await publishHold(page, i % 3 ? '' : 'obstacle', i % 3 ? [] : BOX)
    await page.waitForTimeout(90)
  }
  const t = await recording
  expect(t.length).toBeGreaterThan(3)
  for (let i = 3; i < t.length; i += 1) expect(t[i] - t[i - 3], `${t}`).toBeGreaterThan(1000)
})

test('動きを減らす設定では、動いていても点滅しない', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await open(page, 'S10', { scan: scanOf(front(0.1)), speed: 0.3 })
  await expect(edges(page)).toHaveAttribute('data-on', '1')
  expect(await onsets(page, 1200)).toEqual([])
})

test('点が届かなくなったら、近い物の黄と縁を残さない', async ({ page }) => {
  await open(page, 'S10', { scan: scanOf(front(0.1)) })
  await expect(edges(page)).toBeVisible()
  await expect(yellow(page)).toHaveCount(1)
  await page.evaluate(() => { window.__thHoldScan = true })
  await expect(edges(page)).toHaveCount(0, { timeout: 3000 })
  await expect(yellow(page)).toHaveCount(0)
})

test('重なりの順: 黒い縁が全部先、次に黄、その上に人・機体・縁。縁の間は「前」を出さない', async ({ page }) => {
  await open(page, 'S10', { scan: scanOf(front(0.1), left(0.1), [-2, 0]) })
  await expect(edges(page)).toBeVisible()
  const order = await page.evaluate(() => {
    const all = [...document.querySelectorAll('[data-testid="radar"] *')]
    const at = (s) => all.indexOf(document.querySelector(`[data-testid="radar"] ${s}`))
    return ['.rv-ring', '[data-testid="radar-scan-points"]', '[data-testid="radar-range-label"]', '.rv-near-rim', '.rv-near',
      '[data-testid="radar-cand-0"]', '[data-testid="radar-heading"]', '[data-testid="radar-near-edges"]'].map(at)
  })
  expect(order.every((v) => v >= 0)).toBe(true)
  expect([...order].sort((a, b) => a - b)).toEqual(order)
  await expect(page.getByTestId('radar-heading-text')).toHaveCount(0)
  await setScan(page, scanOf(front(2)))
  await expect(page.getByTestId('radar-heading-text')).toBeVisible()
})

test('縁と黄の点の下にいる候補も押せる', async ({ page }) => {
  await open(page, 'S10', { scan: scanOf(front(0.1)), targets: { ...TARGETS, candidates: [{ x: 0.4, y: 0 }], selected_index: -1 } })
  const b = await edge(page, 'front').boundingBox()
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2)
  const calls = await page.evaluate(() => window.__thTriggerCalls ?? [])
  expect(calls.find((c) => c.trigger === 'ui.select_target')?.argJson).toEqual({ index: 0, x: 0.4, y: 0 })
})

test('止まっている間の姿勢の揺れ（1 mm）と経路の受信では、点を描き直さない', async ({ page }) => {
  await open(page, 'S10', { scan: scanOf(front(2), front(0.1), left(1)) })
  const pose = (x, t) => page.evaluate((p) => window.__thSetTestOdomPose(p), { x, y: 0, yaw: 0, t })
  await pose(0, 0)
  await expect(edges(page)).toBeVisible()
  await page.evaluate(() => {
    window.__thHoldScan = true
    window.__writes = 0
    new MutationObserver((m) => { window.__writes += m.length })
      .observe(document.querySelector('[data-testid="radar-scan-points"]'), { subtree: true, childList: true, attributes: true })
  })
  for (let i = 1; i <= 8; i += 1) {
    await pose(i % 2 ? 0.001 : 0, i * 0.1)
    await page.evaluate((n) => window.__thSetTestFollowPath({ header: { frame_id: 'base_link' }, poses: [0, 1].map((x) => ({ pose: { position: { x, y: (x + n) * 0.1, z: 0 } } })) }), i)
  }
  await expect(page.getByTestId('radar-path')).toBeVisible()
  expect(await page.evaluate(() => window.__writes)).toBe(0)
})

// 数字は後ろ側（機体の下）に中央でそろい、文・「対象」と重ならない
for (const range of [1, 3, 10]) {
  test(`輪の数字は機体の後ろ側（${range} m）で、「起動中」・「対象」と重ならない`, async ({ page }) => {
    await page.addInitScript((r) => localStorage.setItem('th.radarRange.s10', String(r)), range)
    await open(page, 'S10', { targets: { ...TARGETS, candidates: [], selected_index: -1 } })
    const check = async (other) => {
      const r = await page.evaluate((sel) => {
        const bb = (e) => { const b = e.getBBox(); const m = e.getCTM(); return { x1: b.x * m.a + m.e, x2: (b.x + b.width) * m.a + m.e, y: (b.y + b.height * 0.5) * m.d + m.f, h: b.height * m.d } }
        const nums = [...document.querySelectorAll('.rv-ring-label')].map(bb)
        return { nums, robot: bb(document.querySelector('[data-testid="radar-heading"]')), o: bb(document.querySelector(sel)) }
      }, other)
      expect(r.nums.length).toBeGreaterThan(1)
      for (const n of r.nums) {
        expect(n.y).toBeGreaterThan(r.robot.y)
        // 字の箱（getBBox）は字の上下の余白を含むので、字の実の高さ（約 7 割）で見る
        const apart = Math.abs(n.y - r.o.y) >= 0.35 * (n.h + r.o.h) || n.x2 <= r.o.x1 || n.x1 >= r.o.x2
        expect(apart, JSON.stringify([n, r.o])).toBe(true)
      }
    }
    await check('[data-testid="radar-booting"], [data-testid="radar-empty"]')
    // 真後ろの対象（「対象」が数字のそばに来る）
    await page.evaluate((x) => window.__thSetTestPersonTargets({ candidates: [{ x, y: 0 }], selected_index: 0, confidence: 0.9, is_lost: false, lost_reason: '' }), -range * 0.66)
    await expect(page.getByTestId('radar-selected-label')).toBeVisible()
    await check('[data-testid="radar-selected-label"]')
  })
}

const SLIDERS = {
  S10: (page) => open(page, 'S10'),
  S12: (page) => open(page, 'S12'),
  'S12 地図が大きいとき': async (page) => { await open(page, 'S12'); await page.getByTestId('s12-map-swap').click() },
}
for (const size of [{ name: '横長', width: 1280, height: 720 }, { name: '縦長', width: 960, height: 1280 }]) {
  for (const [name, go] of Object.entries(SLIDERS)) {
    test(`${name}（${size.name}・文字特大）: スライダは指で動かせる大きさで、区画に収まりほかを隠さない`, async ({ page }) => {
      await page.setViewportSize(size)
      await page.addInitScript(() => localStorage.setItem('th.fontScale', 'xlarge'))
      await go(page)
      const slider = page.getByTestId('radar-range-slider')
      const s = await slider.boundingBox()
      expect(s.height).toBeGreaterThanOrEqual(44)
      const thumb = await slider.evaluate((e) => [getComputedStyle(e, '::-webkit-slider-thumb').width, getComputedStyle(e).appearance])
      expect(thumb[1]).toBe('none')
      const card = await page.locator('.radar-card').boundingBox()
      const row = page.getByTestId('radar-range')
      for (const l of [slider, row.locator('label'), page.getByTestId('radar-range-value')]) {
        const b = await l.boundingBox()
        expect(b.x).toBeGreaterThanOrEqual(card.x)
        expect(b.x + b.width).toBeLessThanOrEqual(card.x + card.width + 0.5)
        expect(b.y + b.height).toBeLessThanOrEqual(card.y + card.height + 0.5)
        // いちばん上に見えている（ほかの物に隠れていない）
        expect(await l.evaluate((e) => {
          const r = e.getBoundingClientRect()
          return e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
        })).toBe(true)
      }
      // 押せる高さの端（上下 3 px 内側）でもつかめて、動かせる
      const before = await slider.inputValue()
      await page.mouse.move(s.x + 40, s.y + 3)
      await page.mouse.down()
      await page.mouse.move(s.x + s.width - 6, s.y + 3, { steps: 4 })
      await page.mouse.up()
      expect(Number(await slider.inputValue())).toBeGreaterThan(Number(before))
      // 地図の道具が見えている画面では、道具も押せるまま
      for (const b of await page.locator('[data-map-bar] button:visible').all()) {
        expect(await b.evaluate((e) => {
          const r = e.getBoundingClientRect()
          return e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
        })).toBe(true)
      }
    })
  }
}

// #42: 追従で止まる距離（正面 1.2 m）の人の番号に「前」が重ならない
for (const screen of ['S10', 'S12']) {
  test(`正面 1.2 m の人の丸に「前」が重ならない（${screen}）`, async ({ page }) => {
    await open(page, screen, { scan: scanOf([-3, 0]), targets: { ...TARGETS, candidates: [{ x: 1.2, y: 0 }] } })
    const head = page.getByTestId('radar-heading-text')
    await expect(head).toBeVisible()
    const a = await head.boundingBox()
    const b = await page.locator('[data-testid="radar-cand-0"] circle').first().boundingBox()
    const apart = a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y
    expect(apart, JSON.stringify({ a, b })).toBe(true)
  })
}
