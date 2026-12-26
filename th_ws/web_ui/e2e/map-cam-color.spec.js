// e2e/map-cam-color.spec.js — 地図の下に敷くカメラの色（DC-7。Spec-webui.md §6.1）。
import { test, expect } from '@playwright/test'
import zlib from 'node:zlib'
import { gotoScreenWithOnsite, setTestState, unlockOnsiteVenueMap } from './helpers.js'

// 8 m × 6 m の部屋（壁つき）。原点は (-1, -1)
const W = 160
const H = 120
const grid = Array.from({ length: W * H }, (_, i) => {
  const x = i % W
  const y = Math.floor(i / W)
  return x < 2 || y < 2 || x >= W - 2 || y >= H - 2 || (x > 100 && x < 104 && y < 60) ? 100 : 0
})
const origin = { position: { x: -1, y: -1 }, orientation: { x: 0, y: 0, z: 0, w: 1 } }
const MAP = { info: { resolution: 0.05, width: W, height: H, origin }, data: grid }

const chunk = (kind, body) => {
  const d = Buffer.concat([Buffer.from(kind), body])
  const [n, crc] = [Buffer.alloc(4), Buffer.alloc(4)]
  n.writeUInt32BE(body.length)
  crc.writeUInt32BE(zlib.crc32(d) >>> 0)
  return Buffer.concat([n, d, crc])
}
// 会場全体の床（木の茶と、鮮やかな緑・黄の敷物）。左上の 1/4 は色なし。機体と同じ RGBA の PNG
function floorPicture() {
  const rows = []
  for (let y = 0; y < H; y += 1) {
    const row = [0]
    for (let x = 0; x < W; x += 1) {
      const c = y > 70 && x < 50 ? [0, 255, 0] : (y > 70 && x > 110 ? [255, 209, 0] : [150 + ((x >> 3) % 2) * 20, 105, 60])
      row.push(...c, x < W / 2 && y < H / 2 ? 0 : 255)
    }
    rows.push(Buffer.from(row))
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(W, 0)
  head.writeUInt32BE(H, 4)
  head.set([8, 6, 0, 0, 0], 8)
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head),
    chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))])
  return { png: png.toString('base64'), width: W, height: H, resolution: 0.05, origin_x: -1, origin_y: -1 }
}
// 壁のまわりの「入れない所」
const COST = { info: MAP.info, data: grid.map((v, i) => (v === 100 || (i % W > 95 && i % W < 109 && i / W < 65) ? 99 : 0)) }
const STATUS = JSON.stringify({ colored: 9000 })
const pose = { position: { x: 1, y: 1, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } }

async function open(page, mapColor) {
  await page.addInitScript((c) => { window.__thTestMapColor = c }, mapColor)
  await gotoScreenWithOnsite(page, 'S21', { mode: 'IDLE', state: 'NONE' }, {
    pins: [{ id: 'p1', name: '盤 1', kind: 'PANEL', registered_at: '', pose }],
    pose: { x: 3, y: 2, yaw: 0.4 }, routeMap: MAP, costmap: COST,
    openVenueMap: { success: true, message: '' },
  })
  await unlockOnsiteVenueMap(page)
  await expect(page.locator('[data-testid="s21-map-raster"]')).toBeVisible()
}
const btn = (page) => page.locator('[data-testid="s21-map-camcolor-toggle"]')
const layer = (page) => page.locator('[data-testid="s21-map-camcolor"]')

test('3D 地図が無いときは、入切のボタンを置かない', async ({ page }) => {
  await open(page, null)
  await expect(page.locator('[data-testid="s21-map-costmap-toggle"]')).toBeVisible()
  await expect(btn(page)).toHaveCount(0)
  await page.evaluate((s) => window.__thSetTestMapColor({ status: s, picture: null }), STATUS)
  await expect(btn(page)).toBeVisible()
  await btn(page).click() // 絵がまだ届いていない
  await expect(btn(page)).toHaveAttribute('aria-pressed', 'true')
  await expect(layer(page)).toHaveCount(0)
})

for (const [width, height, name] of [[1280, 720, 'landscape'], [960, 1280, 'portrait']]) {
  test(`既定は切。入れると壁・経路の下に薄く敷き、開き直しても覚えている（${name}）`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await open(page, { status: STATUS, picture: floorPicture() })
    await expect(btn(page)).toHaveAttribute('aria-pressed', 'false')
    await expect(btn(page)).toHaveAttribute('aria-label', 'カメラの色を表示')
    await expect(layer(page)).toHaveCount(0)
    await btn(page).click()
    await expect(layer(page)).toBeVisible()
    await setTestState(page, { mode: 'PANEL_NAV', state: 'NAV' })
    await page.evaluate(() => window.__thSetTestPlannedPath([{ x: 3, y: 2 }, { x: 2, y: 1.5 }, { x: 1.2, y: 1 }]))
    await expect(page.locator('[data-testid="s21-map"] polyline').first()).toBeVisible()
    // 地図と同じ所・同じ大きさ（原点と広さが同じ絵）。地図より上、壁・経路より下
    const box = async (id) => page.locator(`[data-testid="s21-map-${id}"]`).boundingBox()
    const [a, b] = [await box('raster'), await box('camcolor')]
    for (const k of ['x', 'y', 'width', 'height']) expect(Math.abs(a[k] - b[k])).toBeLessThan(1)
    const order = await page.locator('[data-testid="s21-map"] image, [data-testid="s21-map"] polyline')
      .evaluateAll((els) => els.map((e) => e.dataset.testid ?? e.tagName))
    expect(order.slice(0, 4)).toEqual(['s21-map-raster', 's21-map-camcolor', 's21-map-walls', 's21-map-costmap'])
    expect(order.length).toBeGreaterThan(4) // 経路は色より上
    // 道具が重ならず、枠の中に入る
    const tools = await page.locator('[data-testid="s21-map-tools"] button').evaluateAll((els) => els.map((e) => {
      const r = e.getBoundingClientRect(); return [r.left, r.right]
    }))
    tools.slice(1).forEach((t, i) => expect(t[0]).toBeGreaterThanOrEqual(tools[i][1]))
    await page.screenshot({ path: `test-results/map-cam-color/${name}.png` })

    // 絵が入れ替わる間も消えない
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="s21-map"]')
      window.__gone = 0
      new MutationObserver(() => {
        if (!el.querySelector('[data-testid="s21-map-camcolor"]')) window.__gone += 1
      }).observe(el, { childList: true, subtree: true })
    })
    const before = await layer(page).getAttribute('href')
    const next = floorPicture()
    next.origin_x = 0
    await page.evaluate((c) => window.__thSetTestMapColor(c), { status: STATUS, picture: next })
    await expect.poll(async () => (await box('camcolor')).x - b.x).toBeGreaterThan(5)
    expect(before).toBeTruthy()
    expect(await page.evaluate(() => window.__gone)).toBe(0)

    // 3D 地図が無くなったら、ボタンも色も消える
    await page.evaluate(() => window.__thSetTestMapColor({ status: '{"colored":0}', picture: { png: '' } }))
    await expect(btn(page)).toHaveCount(0)
    await expect(layer(page)).toHaveCount(0)

    await page.reload()
    await expect(page.locator('body')).toBeVisible()
    await unlockOnsiteVenueMap(page)
    await expect(layer(page)).toBeVisible()
    await btn(page).click()
    await expect(layer(page)).toHaveCount(0)
    await expect(page.locator('[data-testid="s21-map-walls"]')).toHaveCount(0)
  })
}

test('本番の経路: 入の間だけ絵を購読する', async ({ page }) => {
  const subs = []
  await page.routeWebSocket(/:9090/, (ws) => {
    const send = (topic, msg) => ws.send(JSON.stringify({ op: 'publish', topic, msg }))
    let timer = null
    let n = 0
    ws.onMessage((raw) => {
      const m = JSON.parse(raw)
      if (m.op === 'unsubscribe') subs.push(['-', m.topic])
      if (m.op !== 'subscribe') return
      subs.push(['+', m.topic, m.type])
      timer ??= setInterval(() => send('/system/state', { mode: 'PREP', state: n++ < 3 ? 'ENTRY' : 'MAPPING', zone: 'IN', speed_limit: 'v_slow', auto_brake: true, since: { sec: 0, nanosec: 0 } }), 200)
      if (m.topic === '/depth_map/status') send(m.topic, { data: STATUS })
      if (m.topic === '/depth_map/picture') send(m.topic, floorPicture())
      if (m.topic === '/onsite/map_view') send(m.topic, MAP)
      if (m.topic === '/slam_control/mapping_active') send(m.topic, { data: true })
    })
    ws.onClose(() => clearInterval(timer))
  })
  await page.goto('/')
  const toggle = page.locator('[data-testid="s20-map-camcolor-toggle"]')
  await expect(toggle).toBeVisible()
  expect(subs).toContainEqual(['+', '/depth_map/status', 'std_msgs/String'])
  expect(subs.some((s) => s[1] === '/depth_map/picture')).toBe(false)
  await toggle.click()
  await expect(page.locator('[data-testid="s20-map-camcolor"]')).toBeVisible()
  expect(subs).toContainEqual(['+', '/depth_map/picture', 'th_system_msgs/MapPicture'])
  await toggle.click()
  await expect.poll(() => subs).toContainEqual(['-', '/depth_map/picture'])
})
