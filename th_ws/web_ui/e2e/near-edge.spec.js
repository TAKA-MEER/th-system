// 近い物の示し方（機体のまわりの図の縁の点滅と距離。Spec-webui §3.5・D137）。
import { test, expect } from '@playwright/test'
import { gotoScreen, gotoScreenWithRouteRobot, stubStopDistance } from './helpers.js'

const H = 0.275
// 機体座標（x=前、y=左）の点だけが返る 1°刻みのスキャン
function scanOf(...points) {
  const ranges = new Array(360).fill(null)
  for (const [x, y] of points) {
    const deg = Math.round((Math.atan2(y, x) * 180) / Math.PI)
    ranges[(deg + 360) % 360] = Math.hypot(x, y)
  }
  return { angle_min: 0, angle_increment: Math.PI / 180, range_min: 0.05, range_max: 12, ranges }
}
const front = (d) => [H + d, 0]
const back = (d) => [-(H + d), 0]
const left = (d) => [0, H + d]
const right = (d) => [0, -(H + d)]
const stopped = { measured: [{ t: 0, left: 0, right: 0 }], command: [] }
const driving = { measured: [{ t: 0, left: 0.2, right: 0.2 }], command: [] }

async function openS11(page, { scan = null, wheels = stopped, floor = 0.575, limiter = null, brake = true } = {}) {
  if (floor != null) await stubStopDistance(page, floor)
  await page.addInitScript((v) => {
    window.__thTestScan = v.scan
    window.__thTestWheelSpeeds = v.wheels
    window.__thTestLimiterStatus = v.limiter
    // 種のスキャンも受信し続ける（実機は 0.5 秒ごとに届く。止めるときは __thHoldScan）
    setInterval(() => {
      const s = window.__thLiveScan ?? v.scan
      if (s && !window.__thHoldScan) window.__thSetTestScan?.({ ...s })
    }, 500)
  }, { scan, wheels, limiter })
  await gotoScreen(page, 'S11', { mode: 'MANUAL', state: 'RUN', auto_brake: brake })
  await page.locator('#s11').waitFor()
}
const setScan = (page, scan) => page.evaluate((s) => { window.__thLiveScan = s; window.__thSetTestScan(s) }, scan)
const edges = (page) => page.getByTestId('surround-near-edges')
const dist = (page, side) => page.getByTestId(`surround-dist-${side}`)

// data-on の変化（点け消し）を ms で記録する。縁の g が消える・出るのも点け消し。
async function record(page, ms) {
  return page.evaluate((duration) => new Promise((resolve) => {
    const out = []
    let last = null
    const t0 = performance.now()
    const look = () => {
      const g = document.querySelector('[data-testid="surround-near-edges"]')
      const on = g != null && g.getAttribute('data-on') === '1'
      if (on !== last) { out.push({ t: performance.now() - t0, on }); last = on }
    }
    look()
    const mo = new MutationObserver(look)
    mo.observe(document.querySelector('#s11'), { subtree: true, childList: true, attributes: true })
    setTimeout(() => { mo.disconnect(); resolve(out) }, duration)
  }), ms)
}
const onsets = (changes) => changes.filter((c, i) => i > 0 && c.on).map((c) => c.t)

test('外形からの距離と側: 前後左右に縁と数字が出て、段で太さが変わる', async ({ page }) => {
  await openS11(page, { scan: scanOf(front(0.5), back(0.25), left(0.12)) })
  await expect(dist(page, 'front')).toHaveText('50 cm')
  await expect(dist(page, 'back')).toHaveText('25 cm')
  await expect(dist(page, 'left')).toHaveText('12 cm')
  await expect(dist(page, 'right')).toHaveCount(0)
  await expect(page.getByTestId('surround-edge-right')).toHaveCount(0)
  const thick = {}
  for (const [side, stage, dim] of [['front', 1, 'height'], ['back', 2, 'height'], ['left', 3, 'width']]) {
    const e = page.getByTestId(`surround-edge-${side}`)
    await expect(e).toHaveAttribute('data-stage', String(stage))
    thick[side] = Number(await e.getAttribute(dim))
    await expect(e).toHaveAttribute('fill', '#ffd100')
  }
  expect(thick.front).toBeLessThan(thick.back)
  expect(thick.back).toBeLessThan(thick.left)
})

test('角の外の点は角までの距離で、はみ出しの大きい側に出る', async ({ page }) => {
  await openS11(page, { scan: scanOf([H + 0.4, H + 0.3]) })
  await expect(dist(page, 'front')).toHaveText('50 cm')
  await expect(dist(page, 'left')).toHaveCount(0)
})

test('止める距離は機体から読んだ値: 変えると段・輪・黄の点も動く', async ({ page }) => {
  await openS11(page, { scan: scanOf(front(0.8)) })
  await expect(page.getByTestId('surround-slow-ring')).toHaveAttribute('r', '69')
  await expect(edges(page)).toHaveCount(0)
  await expect(page.getByTestId('surround-point-near')).toHaveCount(0)
  const page2 = await page.context().newPage()
  await openS11(page2, { scan: scanOf(front(0.8)), floor: 0.775 })
  await expect(dist(page2, 'front')).toHaveText('80 cm')
  await expect(page2.getByTestId('surround-point-near')).toHaveCount(1)
  await expect(page2.getByTestId('surround-slow-ring')).toHaveAttribute('r', '93')
})

test('止める距離を読めない間は一言を出し、読めたら消えて示し始める', async ({ page }) => {
  await page.addInitScript(() => { window.__thTunableStubs = {} })
  await openS11(page, { scan: scanOf(front(0.1)), floor: null })
  await expect(page.getByTestId('surround-near-unready')).toHaveText('近い物の表示は準備中')
  await expect(edges(page)).toHaveCount(0)
  await expect(page.getByTestId('surround-slow-ring')).toHaveCount(0)
  await page.evaluate(() => {
    window.__thTunableStubs.obstacle_limiter = { values: { obstacle_floor_distance_m: 0.575 } }
  })
  await expect(dist(page, 'front')).toHaveText('10 cm', { timeout: 5000 })
  await expect(page.getByTestId('surround-near-unready')).toHaveCount(0)
})

test('古いスキャンでは段を出し続けない', async ({ page }) => {
  await openS11(page, { scan: scanOf(front(0.1)) })
  await expect(dist(page, 'front')).toBeVisible()
  await page.evaluate(() => { window.__thHoldScan = true })
  await expect(dist(page, 'front')).toHaveCount(0, { timeout: 3000 })
  await expect(edges(page)).toHaveCount(0)
})

test('自動ブレーキが切でも出る', async ({ page }) => {
  await openS11(page, { scan: scanOf(front(0.1)), brake: false })
  await expect(dist(page, 'front')).toBeVisible()
})

for (const [stage, d, period] of [[1, 0.5, 1000], [2, 0.25, 500], [3, 0.1, 340]]) {
  test(`走行中は段 ${stage} の速さ（${period} ms 周期）で点滅する`, async ({ page }) => {
    await openS11(page, { scan: scanOf(front(d)), wheels: driving })
    await expect(edges(page)).toHaveAttribute('data-stage', String(stage))
    const t = onsets(await record(page, 3200))
    const gaps = t.slice(1).map((v, i) => v - t[i])
    expect(gaps.length).toBeGreaterThanOrEqual(1)
    for (const g of gaps) expect(Math.abs(g - period), `${gaps}`).toBeLessThan(period * 0.2)
  })
}

test('複数の側は最も近い側の速さで同時に点け消しする', async ({ page }) => {
  await openS11(page, { scan: scanOf(front(0.5), left(0.1)), wheels: driving })
  await expect(edges(page)).toHaveAttribute('data-stage', '3')
  // 縁は 1 つの g に入り、点け消しは g だけが持つ（側ごとの速さは作れない）
  await expect(edges(page).locator('rect')).toHaveCount(2)
  // 側ごとの点け消しを持たない（縁そのものは常に不透明で、アニメーションも無い）
  const own = await edges(page).locator('rect').evaluateAll((els) => els.map((e) => {
    const c = getComputedStyle(e)
    return [c.opacity, c.visibility, c.animationName]
  }))
  expect(own).toEqual([['1', 'visible', 'none'], ['1', 'visible', 'none']])
  const t = onsets(await record(page, 2000))
  expect(t.length).toBeGreaterThanOrEqual(4)
})

test('段・側・停止が変わり続けても、どの 1 秒も 3 回を超えない', async ({ page }) => {
  await openS11(page, { scan: scanOf(front(0.1)), wheels: driving })
  await expect(edges(page)).toBeVisible()
  const scans = [
    scanOf(front(0.1)), scanOf(front(0.5)), scanOf(front(3)), scanOf(left(0.25), front(0.5)),
    scanOf(back(0.1)), scanOf(front(3)), scanOf(front(0.25)),
  ]
  await page.evaluate(({ list, moving, still }) => {
    window.__thHoldScan = true
    let i = 0
    window.__thChaos = setInterval(() => {
      i += 1
      window.__thSetTestScan({ ...list[i % list.length] })
      window.__thSetTestWheelSpeeds(i % 5 < 3 ? moving : still)
    }, 90)
  }, { list: scans, moving: driving, still: stopped })
  const t = onsets(await record(page, 4000))
  expect(t.length).toBeGreaterThan(3)
  for (const a of t) {
    const n = t.filter((b) => b >= a && b - a <= 1000).length
    expect(n, `${t.map(Math.round)}`).toBeLessThanOrEqual(3)
  }
})

test('止まっていてスティックに触れていなければ点いたまま。触れると点滅する', async ({ page }) => {
  await openS11(page, { scan: scanOf(front(0.1)) })
  await expect(edges(page)).toHaveAttribute('data-steady', '1')
  expect((await record(page, 1000)).length).toBe(1)
  const box = await page.locator('#s11 .stick svg').boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await expect(edges(page)).toHaveAttribute('data-steady', '0')
  expect((await record(page, 1000)).length).toBeGreaterThan(3)
  await page.mouse.up()
  await expect(edges(page)).toHaveAttribute('data-steady', '1')
  await expect(edges(page)).toHaveAttribute('data-on', '1')
})

test('動きを減らす設定では走行中でも点いたまま', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await openS11(page, { scan: scanOf(front(0.1)), wheels: driving })
  await expect(edges(page)).toHaveAttribute('data-on', '1')
  expect((await record(page, 1000)).length).toBe(1)
})

// ── 本番の経路: rosbridge の購読とサービス呼び出しから縁と数字まで ──
// 試験用の種を使わず、偽の rosbridge（WebSocket）で /scan_filtered を流し、
// obstacle_limiter の get_parameters に答える。
async function fakeRobot(page, { floor = 0.575 } = {}) {
  const robot = { calls: [], scan: scanOf(front(0.5)), ready: true }
  await page.routeWebSocket(/:9090/, (ws) => {
    const subs = new Set()
    const publish = (topic, msg) => subs.has(topic) && ws.send(JSON.stringify({ op: 'publish', topic, msg }))
    const timers = [
      setInterval(() => publish('/system/state', { mode: 'MANUAL', state: 'RUN', zone: 'OUT', auto_brake: true, unsaved: [] }), 100),
      setInterval(() => publish('/scan_filtered', robot.scan), 400),
    ]
    ws.onClose(() => timers.forEach(clearInterval))
    ws.onMessage((raw) => {
      const m = JSON.parse(raw)
      if (m.op === 'subscribe') subs.add(m.topic)
      if (m.op !== 'call_service') return
      robot.calls.push({ service: m.service, args: m.args })
      const ok = m.service === '/obstacle_limiter/get_parameters' && robot.ready
      ws.send(JSON.stringify({
        op: 'service_response', id: m.id, service: m.service, result: ok,
        values: ok ? { values: [{ type: 3, double_value: floor }] } : 'not available',
      }))
    })
  })
  return robot
}

test('本番の経路: 機体の値を読み、スキャンの受信で縁と数字が出る', async ({ page }) => {
  const robot = await fakeRobot(page)
  robot.ready = false
  await page.goto('/')
  await page.locator('#s11').waitFor({ timeout: 10000 })
  await expect(page.getByTestId('surround-near-unready')).toBeVisible()
  robot.ready = true // 読み直しを続けている
  await expect(dist(page, 'front')).toHaveText('50 cm', { timeout: 10000 })
  robot.scan = scanOf(right(0.12))
  await expect(dist(page, 'right')).toHaveText('12 cm')
  await expect(dist(page, 'front')).toHaveCount(0)
  await expect(page.getByTestId('surround-edge-right')).toHaveAttribute('data-stage', '3')
  const call = robot.calls.find((c) => c.service === '/obstacle_limiter/get_parameters')
  expect(call.args).toEqual({ names: ['obstacle_floor_distance_m'] })
})

// ── 地図の点の色（外形から・機体の向きを使う） ──
test('地図の点は機体の外形から約 60 cm で黄（向きを使う）', async ({ page }) => {
  await stubStopDistance(page)
  // 45 度を向いた機体。正面の点は外形まで 0.57 m（黄）。向きを無視すると角の外で 0.6 m より遠い（灰）
  const yaw = Math.PI / 4
  await gotoScreenWithRouteRobot(page, 'S14', { mode: 'REPLAY', state: 'RUN' }, {
    routes: [{ id: 'a', name: 'A', length_m: 3 }],
    preview: [{ x: -1, y: -1 }, { x: 2, y: 2 }],
    status: { target_index: 0 },
    pose: { x: 0, y: 0, yaw, frame: 'odom' },
    scan: scanOf(front(0.57), [H + 0.63, 0.1], [-1.0, 0]),
  })
  const scan = page.getByTestId('s14-map-scan')
  await expect(scan.locator('circle[fill="#ffd100"]')).toHaveCount(1)
  await expect(scan.locator('circle')).toHaveCount(3)
})

// ── はみ出し・重なり ──
const VIEWS = [
  { name: '横長', width: 1280, height: 720, font: 'normal' },
  { name: '横長特大', width: 1280, height: 720, font: 'xlarge' },
  { name: '横長小', width: 1024, height: 768, font: 'normal' },
  { name: '縦長', width: 768, height: 1024, font: 'normal' },
  { name: '縦長特大', width: 960, height: 1280, font: 'xlarge' },
]
for (const v of VIEWS) {
  test(`${v.name}: 縁と 4 つの数字が図の中で、機体・減速中・ガイド線と重ならない`, async ({ page }) => {
    await page.setViewportSize({ width: v.width, height: v.height })
    await page.addInitScript((f) => window.localStorage.setItem('th.fontScale', f), v.font)
    await openS11(page, {
      scan: scanOf(front(0.1), back(0.1), left(0.1), right(0.1)),
      wheels: driving,
      limiter: { action: 'CLAMP', slowing: true, applied_limit_mps: 0.5, in_linear: 0.4, out_linear: 0.13 },
    })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(page.getByTestId('surround-slowing')).toBeVisible()
    await expect(dist(page, 'right')).toBeVisible()
    const r = await page.evaluate(() => {
      const bb = (el) => { const q = el.getBoundingClientRect(); return { x1: q.x, y1: q.y, x2: q.right, y2: q.bottom } }
      const id = (k) => bb(document.querySelector(`[data-testid="${k}"]`))
      const svg = document.querySelector('[data-testid="s11-surround"]')
      const ctm = svg.getScreenCTM()
      const at = (x, y) => new DOMPoint(x, y).matrixTransform(ctm)
      const a = at(0, 0)
      const b = at(600, 620)
      return {
        drawn: { x1: a.x, y1: a.y, x2: b.x, y2: b.y },
        view: { x1: 0, y1: 0, x2: innerWidth, y2: innerHeight },
        cards: ['front', 'back', 'left', 'right'].map((s) => id(`surround-dist-${s}`)),
        edges: ['front', 'back', 'left', 'right'].map((s) => id(`surround-edge-${s}`)),
        slowing: id('surround-slowing'),
        guide: id('surround-guide'),
        robot: id('surround-robot'),
        overflow: document.documentElement.scrollWidth - innerWidth,
      }
    })
    const hit = (a, b) => a.x1 < b.x2 - 0.5 && a.x2 > b.x1 + 0.5 && a.y1 < b.y2 - 0.5 && a.y2 > b.y1 + 0.5
    const inside = (i, o) => i.x1 >= o.x1 - 1 && i.x2 <= o.x2 + 1 && i.y1 >= o.y1 - 1 && i.y2 <= o.y2 + 1
    for (const c of r.cards) {
      expect(inside(c, r.drawn) && inside(c, r.view)).toBe(true)
      for (const other of [r.slowing, r.guide, r.robot, ...r.edges]) expect(hit(c, other)).toBe(false)
      expect(r.cards.filter((o) => hit(c, o)).length).toBe(1) // 自分だけ
    }
    for (const e of r.edges) expect(hit(e, r.slowing)).toBe(false)
    expect(r.overflow).toBeLessThanOrEqual(0)
    await page.screenshot({ path: `../../.briefs/tmp/shots/s11-4sides-${v.width}x${v.height}-${v.font}.png` })
  })
}

test('段ごとのスクリーンショット（横長・縦長）', async ({ page }) => {
  await openS11(page, { scan: scanOf(front(0.5)) })
  for (const size of [{ width: 1280, height: 720 }, { width: 768, height: 1024 }]) {
    await page.setViewportSize(size)
    for (const [stage, d] of [[1, 0.5], [2, 0.25], [3, 0.12]]) {
      await setScan(page, scanOf(front(d)))
      await expect(edges(page)).toHaveAttribute('data-stage', String(stage))
      await page.screenshot({ path: `../../.briefs/tmp/shots/s11-stage${stage}-${size.width}x${size.height}.png` })
    }
  }
})
