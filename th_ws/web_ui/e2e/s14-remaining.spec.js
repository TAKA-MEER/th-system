// D139（Spec-webui.md §3.7）: 右列 ① は「終点へ／始点へ」と「残り 8.3 m」、
// ずれは地図の左上に出し続ける。/route/status を本番の購読（roslib）で受けるよう、
// rosbridge の代役を立てて画面を開く。
import { test, expect } from '@playwright/test'
import { gotoScreenWithRouteRobot } from './helpers.js'

const ROUTES = [{ id: 'r1', name: '試験ブロックC2', length_m: 10, point_count: 3 }]
const PREVIEW = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }]
// 地図があると「全体表示」などの地図の道具が出る。
const MAP = {
  info: { width: 40, height: 40, resolution: 0.1,
    origin: { position: { x: -1, y: -2, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } } },
  data: Array.from({ length: 1600 }, () => 0),
}
const STATUS = {
  current: { id: 'r1', name: '試験ブロックC2' }, points: 3, localize_quality: 'high',
  direction_decided: true, reverse: false, arrived: false, has_map: true,
  cross_track_m: 0.08, cross_track_max_m: 0.21, remaining_m: 8.34,
}

async function openReal(page) {
  const robot = { state: 'RUN', status: STATUS, sockets: [] }
  const send = (topic, msg) => robot.sockets.forEach(({ ws, topics }) => {
    if (topics.has(topic)) ws.send(JSON.stringify({ op: 'publish', topic, msg }))
  })
  robot.publish = () => {
    send('/system/state', { mode: 'REPLAY', state: robot.state, zone: 'OUT' })
    send('/route/catalog', { routes: ROUTES })
    send('/route/status', robot.status)
  }
  await page.routeWebSocket(/:9090/, (ws) => {
    const sock = { ws, topics: new Set() }
    robot.sockets.push(sock)
    ws.onMessage((raw) => {
      const m = JSON.parse(raw)
      if (m.op === 'subscribe') { sock.topics.add(m.topic); robot.publish() }
    })
  })
  await page.goto('/')
  const timer = setInterval(() => { try { robot.publish() } catch { /* 閉じたあと */ } }, 200)
  page.on('close', () => clearInterval(timer))
  await page.locator('#s14').waitFor()
  robot.set = (state, patch = {}) => {
    robot.state = state
    robot.status = { ...robot.status, ...patch }
    robot.publish()
  }
  return robot
}

const where = (page) => page.getByTestId('s14-where')
const remain = (page) => page.getByTestId('s14-remain')
const heading = (page) => page.getByTestId('s14-heading')
const xtrack = (page) => page.getByTestId('s14-xtrack')

test('受けた残りと向き、ずれが走行中・一時停止中・着いたあとに出る', async ({ page }) => {
  const robot = await openReal(page)
  await expect(heading(page)).toHaveText('終点へ')
  await expect(remain(page)).toHaveText('残り 8.3 m')
  await expect(xtrack(page)).toHaveText('ずれ 0.08 m　最大 0.21 m')
  await expect(where(page)).not.toContainText('ずれ')

  robot.set('PAUSE', { remaining_m: 3.04 })
  await expect(remain(page)).toHaveText('残り 3.0 m')
  await expect(heading(page)).toHaveText('終点へ')
  await expect(xtrack(page)).toBeVisible()

  robot.set('PAUSE', { reverse: true, remaining_m: 5 })
  await expect(heading(page)).toHaveText('始点へ')
  await expect(remain(page)).toHaveText('残り 5.0 m')

  robot.set('RUN', { remaining_m: 0 })
  await expect(remain(page)).toHaveText('残り 0.0 m')

  robot.set('PAUSE', { arrived: true, arrived_end: 'end', cross_track_m: 0.02, remaining_m: 0 })
  await expect(page.getByTestId('s14-ended')).toContainText('終点')
  await expect(remain(page)).toHaveCount(0)
  await expect(heading(page)).toHaveCount(0)
  await expect(xtrack(page)).toHaveText('ずれ 0.02 m　最大 0.21 m')
})

for (const [name, patch] of [['負', { remaining_m: -1 }], ['古い機体（項目なし）', { remaining_m: undefined }]]) {
  test(`残りが${name}なら向かう端だけを出す`, async ({ page }) => {
    const robot = await openReal(page)
    await expect(remain(page)).toBeVisible()
    robot.set('RUN', patch)
    await expect(remain(page)).toHaveCount(0)
    await expect(heading(page)).toHaveText('終点へ')
  })
}

test('向きが決まっていなければ端も残りも出さない', async ({ page }) => {
  const robot = await openReal(page)
  await expect(remain(page)).toBeVisible()
  robot.set('RUN', { direction_decided: false })
  await expect(heading(page)).toHaveCount(0)
  await expect(remain(page)).toHaveCount(0)
})

test('位置を探す間と、走り出す前は、残りもずれも出さない', async ({ page }) => {
  const robot = await openReal(page)
  for (const state of ['LOCALIZE', 'READY']) {
    robot.set(state)
    await expect(page.getByTestId('s14-localize-quality')).toBeVisible()
    await expect(remain(page)).toHaveCount(0)
    await expect(xtrack(page)).toHaveCount(0)
  }
})

test('経路から離れて止まっているときは右列は印のまま（ずれは地図に残る）', async ({ page }) => {
  const robot = await openReal(page)
  robot.set('PAUSE', { localize_quality: 'off_route' })
  await expect(page.getByTestId('s14-localize-quality')).toContainText('経路から離れています')
  await expect(remain(page)).toHaveCount(0)
  await expect(xtrack(page)).toBeVisible()
})

// 配置: 地図の左上・操作を通す・ほかの表示と重ならない・回転や拡大で動かない。
for (const [w, h] of [[1280, 720], [960, 1280], [800, 1280]]) {
  for (const font of ['normal', 'xlarge']) {
    test(`ずれの札の配置 ${w}x${h} 文字=${font}`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h })
      await page.addInitScript((f) => window.localStorage.setItem('th.fontScale', f), font)
      await gotoScreenWithRouteRobot(page, 'S14', { mode: 'REPLAY', state: 'PAUSE' },
        { routes: ROUTES, preview: PREVIEW, status: { ...STATUS, direction_note: 'ambiguous' }, map: MAP })
      await page.locator('#s14').waitFor()
      const boxOf = (sel) => page.locator(sel).first().boundingBox()
      const hit = (a, b) => a.x < b.x + b.width - 0.5 && b.x < a.x + a.width - 0.5
        && a.y < b.y + b.height - 0.5 && b.y < a.y + a.height - 0.5
      const badge = await xtrack(page).boundingBox()
      const map = await boxOf('#s14 .mapWrap')
      expect(badge.x - map.x).toBeLessThan(12)
      expect(badge.y - map.y).toBeLessThan(12)
      expect(badge.x + badge.width).toBeLessThanOrEqual(map.x + map.width)
      expect(await xtrack(page).evaluate((e) => e.scrollWidth <= e.clientWidth
        && e.scrollHeight <= e.clientHeight)).toBe(true)
      expect(hit(badge, await boxOf('#s14 .s14-atend-band'))).toBe(false)
      // 字は実寸（舞台の倍率込み）で地図の「全体表示」のボタンより小さくしない
      const realFontPx = (loc) => loc.evaluate((e) => parseFloat(getComputedStyle(e).fontSize)
        * (e.getBoundingClientRect().width / e.offsetWidth))
      const buttonFont = await realFontPx(page.locator('#s14 .mapWrap button', { hasText: '全体表示' }))
      expect(await realFontPx(xtrack(page))).toBeGreaterThanOrEqual(buttonFont - 0.2) // 倍率は整数の幅から出すので丸めの分
      const tools = await page.locator('#s14 .mapWrap button').all()
      expect(tools.length).toBeGreaterThan(0)
      for (const t of tools) expect(hit(badge, await t.boundingBox())).toBe(false)
      // 札の上を押しても下の地図に届く
      expect(await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('.mapWrapInner'),
        [badge.x + badge.width / 2, badge.y + badge.height / 2])).toBe(true)
      // 右列 ① が切れない
      expect(await where(page).evaluate((e) => {
        const box = e.parentElement
        return box.scrollWidth <= box.clientWidth && [...e.querySelectorAll('span:not(.s14-guide), b')]
          .every((c) => c.scrollWidth <= c.clientWidth)
      })).toBe(true)
      // 地図を拡大しても札は動かない
      await page.mouse.move(map.x + map.width / 2, map.y + map.height / 2)
      await page.mouse.wheel(0, -600)
      expect(await xtrack(page).boundingBox()).toEqual(badge)
    })
  }
}
