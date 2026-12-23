// D152〜D154: 地図に仮のピンを置き、動かす・回すで直してから登録する（Spec-onsite §3.7・Spec-webui §3.10）。
// 計算（壁の近さ・一番近い壁の向き・2 点）は test/unit/place-pin.test.js。ここは画面の操作とつなぎ込みを見る。
import { test, expect } from '@playwright/test'
import {
  gotoScreenWithOnsite, onsiteServiceCalls, setTestDevMode, setTestOnsitePins, setTestState,
} from './helpers.js'
import { MAP, PINS } from './helpPlaceCases.js'

const PREP = { mode: 'PREP', state: 'MAPPING', tracker_enabled: true, auto_brake: true }
const PARAMS = {
  pin_min_clearance_m: 0.45, pin_min_clearance_panel_m: 0.81, pin_lethal_threshold: 65,
  pin_clearance_search_r_m: 1.2, two_point_min_spacing_m: 0.3,
}
const SESSION = { slot: 'VENUE', mode: 'MAPPING', dirty: true, instance_id: 'v1', view_rotation_deg: 0 }
const OK = { success: true, pin: {}, message: '登録しました' }
const id = (page, name) => page.getByTestId(name)
const placed = (page) => id(page, 's20-map-place')
const band = (page) => id(page, 's20-place-msg')

async function center(locator) {
  const r = await locator.boundingBox()
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
}
const pinAt = (page) => center(id(page, 's20-map-place-robot')) // 実寸の四角の中心＝ピンの中心
const handleAt = (page) => center(id(page, 's20-map-place-handle').locator('circle'))

// map 座標 ⇔ 画面。登録済みのピン 3 つの画面の位置から一次式を作る（回していても使える）
async function geometry(page) {
  const world = ['h1', 'p1', 'p3'].map((k) => PINS.find((p) => p.id === k).pose.position)
  const scr = []
  for (const k of ['h1', 'p1', 'p3']) scr.push(await center(page.locator(`[data-testid="s20-map-pin-${k}"] circle`).first()))
  const [a, b, c] = world, [A, B, C] = scr
  const D = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y)
  const toScreen = (x, y) => {
    const s = ((x - a.x) * (c.y - a.y) - (y - a.y) * (c.x - a.x)) / D
    const t = ((y - a.y) * (b.x - a.x) - (x - a.x) * (b.y - a.y)) / D
    return { x: A.x + s * (B.x - A.x) + t * (C.x - A.x), y: A.y + s * (B.y - A.y) + t * (C.y - A.y) }
  }
  const o = toScreen(0, 0), ex = toScreen(1, 0), ey = toScreen(0, 1)
  const u = [ex.x - o.x, ex.y - o.y], v = [ey.x - o.x, ey.y - o.y], E = u[0] * v[1] - v[0] * u[1]
  const vec = (dx, dy) => [(dx * v[1] - dy * v[0]) / E, (dy * u[0] - dx * u[1]) / E]
  return {
    toScreen, scale: Math.hypot(...u),
    toWorld: (p) => { const [x, y] = vec(p.x - o.x, p.y - o.y); return { x, y } },
    // 画面の a から b への向き（map の yaw）
    yaw: (p, q) => { const [x, y] = vec(q.x - p.x, q.y - p.y); return Math.atan2(y, x) },
  }
}
// 印の向き（丸は地図の端やボタンの近くで、向きの先からずれる）
const shapeDeg = async (page) => Number(/rotate\((-?[\d.]+)/.exec(await id(page, 's20-map-place-shape').getAttribute('transform'))[1])
const angleDiff = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)))

async function open(page, { kind = 'panel', rot = 0, font = 'normal', seeds = {}, state = PREP, start = true } = {}) {
  await page.addInitScript(([f, v, s, sd, ok]) => {
    localStorage.setItem('th.fontScale', f)
    window.__thTunableStubs = { pin_registrar: { values: v } }
    window.__thTestMapSession = s
    window.__thTestRegisterPinMapTap = ok
    window.__thTestEditPin = ok
    Object.assign(window, sd)
  }, [font, PARAMS, SESSION, seeds, OK])
  await gotoScreenWithOnsite(page, 'S20', state, {
    pins: PINS, routeMap: MAP, mappingActive: true, pose: { x: 0.6, y: 0.8, yaw: 0, frame: 'map' },
  })
  await id(page, 's20-map-raster').waitFor()
  for (let i = 0; i < rot; i += 1) await id(page, 's20-map-rotate-right').click()
  await id(page, 's20-method-tap').click()
  await page.waitForTimeout(150)
  const g = await geometry(page)
  if (start) await id(page, `s20-reg-${kind}`).click()
  return g
}

// マウスと指で同じ操作をする
async function mouse(page) {
  return {
    down: async (p) => { await page.mouse.move(p.x, p.y); await page.mouse.down() },
    move: (p) => page.mouse.move(p.x, p.y, { steps: 6 }),
    up: () => page.mouse.up(),
  }
}
async function finger(page) {
  const cdp = await page.context().newCDPSession(page)
  let at = null
  const send = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts })
  return {
    down: async (p) => { at = p; await send('touchStart', [p]) },
    move: async (p) => {
      // 人の速さで動かす（一瞬で動かして離すと、ブラウザがはじいた扱いにして次のタップを捨てる）
      for (let i = 1; i <= 6; i += 1) {
        await send('touchMove', [{ x: at.x + ((p.x - at.x) * i) / 6, y: at.y + ((p.y - at.y) * i) / 6 }])
        await page.waitForTimeout(25)
      }
      at = p
    },
    up: () => send('touchEnd', []),
    many: send,
  }
}
const tap = async (d, p) => { await d.down(p); await d.up() }
const drag = async (d, a, b) => { await d.down(a); await d.move(b); await d.up() }
const near = (a, b, tol = 1.5) => expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(tol)
const lastCall = async (page) => (await onsiteServiceCalls(page)).at(-1)
const regCalls = async (page) => (await onsiteServiceCalls(page)).filter((c) => /register_pin|edit_pin/.test(c.service))

for (const [device, make] of [['マウス', mouse], ['指', finger]]) {
  test.describe(device, () => {
    test.use({ hasTouch: device === '指' })

    test('置く → 動かす → 回す → 登録。機体へ送る 2 点は、画面の仮のピンの位置と向き', async ({ page }) => {
      const g = await open(page)
      const d = await make(page)
      await expect(band(page)).toHaveText('地図を押して、仮のピンを置く')
      await expect(id(page, 's20-maptap-confirm')).toHaveCount(0)
      const a = g.toScreen(3, 2.4)
      await tap(d, a)
      near(await pinAt(page), a)
      await expect(band(page)).toHaveText('ピンを動かし、丸を回して向きを合わせる')
      await expect(id(page, 's20-map-place-number')).toHaveText('4')
      expect(await regCalls(page)).toHaveLength(0) // まだ登録しない

      // 右の壁の近くへ動かすと、向きが壁の方へついてくる（自分で回すまで）
      const b = g.toScreen(5.9, 2.4)
      const raster = await id(page, 's20-map-raster').boundingBox()
      const from = { x: a.x + 6, y: a.y + 5 } // 端をつまんでも飛ばない
      await drag(d, from, { x: b.x + 6, y: b.y + 5 })
      near(await pinAt(page), b)
      expect(angleDiff(g.yaw(await pinAt(page), await handleAt(page)), 0)).toBeLessThan(0.05)

      // 丸を回す。以後は動かしても向きを保つ
      const p = await pinAt(page)
      const h = await handleAt(page)
      await drag(d, h, { x: p.x - 60, y: p.y - 60 })
      const yaw = g.yaw(p, { x: p.x - 60, y: p.y - 60 })
      expect(angleDiff(g.yaw(await pinAt(page), await handleAt(page)), yaw)).toBeLessThan(0.05)
      near(await pinAt(page), p)
      const c = g.toScreen(3.2, 3.2)
      await drag(d, p, c)
      near(await pinAt(page), c)
      expect(await id(page, 's20-map-raster').boundingBox()).toEqual(raster) // つまんでいる間、地図は動かない

      const shown = { at: await pinAt(page), handle: await handleAt(page) }
      await tap(d, await center(id(page, 's20-maptap-confirm')))
      await expect(placed(page)).toHaveCount(0)
      await expect(id(page, 's20-reg-here-msg')).toHaveText('登録しました')
      const { service, request: r } = await lastCall(page)
      expect(service).toBe('/onsite/register_pin')
      expect(r).toMatchObject({ kind: 'PANEL', method: 'MAP_TAP' })
      near(g.toScreen(r.tap1_x, r.tap1_y), shown.at)
      expect(angleDiff(Math.atan2(r.tap2_y - r.tap1_y, r.tap2_x - r.tap1_x), g.yaw(shown.at, shown.handle))).toBeLessThan(0.03)
      expect(Math.hypot(r.tap2_x - r.tap1_x, r.tap2_y - r.tap1_y)).toBeGreaterThan(1)
      expect(await regCalls(page)).toHaveLength(1)
    })

    test('「やめる」で仮のピンが消え、何も送らない。次に始めても残っていない', async ({ page }) => {
      const g = await open(page)
      const d = await make(page)
      await tap(d, g.toScreen(3, 2.4))
      await expect(placed(page)).toBeVisible()
      await tap(d, await center(id(page, 's20-maptap-cancel')))
      await expect(placed(page)).toHaveCount(0)
      await id(page, 's20-reg-home').click()
      await expect(band(page)).toHaveText('地図を押して、仮のピンを置く')
      await expect(placed(page)).toHaveCount(0)
      expect(await regCalls(page)).toHaveLength(0)
    })

    test('何も無い所のドラッグは地図の移動。ピンを置かず、置いたピンも動かさない', async ({ page }) => {
      const g = await open(page)
      const d = await make(page)
      const raster = async () => id(page, 's20-map-raster').boundingBox()
      const r0 = await raster()
      const a = g.toScreen(3, 1.4)
      await drag(d, a, { x: a.x + 50, y: a.y + 30 })
      expect((await raster()).x - r0.x).toBeCloseTo(50, 0)
      await expect(placed(page)).toHaveCount(0)

      const p = { x: a.x + 40, y: a.y - 60 }
      await tap(d, p)
      near(await pinAt(page), p)
      const q = { x: p.x - 130, y: p.y + 40 }
      await drag(d, q, { x: q.x + 40, y: q.y - 20 })
      near(await pinAt(page), { x: p.x + 40, y: p.y - 20 }) // 地図と一緒に動く（地図の上では同じ所）
      expect(Math.abs((await raster()).x - r0.x - 90)).toBeLessThan(1.5)
      // 置いたあとに別の所を押すと、そこへ動く
      const z = { x: p.x + 40, y: p.y + 90 }
      await tap(d, z)
      near(await pinAt(page), z)
    })

    test('登録し直しは今の位置と向きから始まり、同じ id へ送る。元のピンは薄く残る', async ({ page }) => {
      const g = await open(page, { start: false })
      const d = await make(page)
      await id(page, 's20-map-pin-p2').click()
      await id(page, 's20-pin-reregister-maptap').click()
      const old = g.toScreen(5.4, 3.4)
      near(await pinAt(page), old)
      expect(angleDiff(g.yaw(await pinAt(page), await handleAt(page)), Math.PI)).toBeLessThan(0.05)
      await expect(id(page, 's20-map-place-number')).toHaveText('2')
      await expect(id(page, 's20-map-pin-p2')).toHaveAttribute('opacity', '0.4')
      await expect(id(page, 's20-map-pin-p1')).not.toHaveAttribute('opacity', '0.4')
      const to = g.toScreen(3.4, 2.4)
      await drag(d, old, to)
      expect(angleDiff(g.yaw(await pinAt(page), await handleAt(page)), Math.PI)).toBeLessThan(0.05) // 向きを保つ
      await tap(d, await center(id(page, 's20-maptap-confirm')))
      await expect(placed(page)).toHaveCount(0)
      const calls = await regCalls(page)
      expect(calls).toHaveLength(1)
      expect(calls[0].service).toBe('/onsite/edit_pin')
      expect(calls[0].request).toMatchObject({ id: 'p2', new_name: '', is_delete: false, update_pose: true })
      near(g.toScreen(calls[0].request.x, calls[0].request.y), to)
      expect(angleDiff(calls[0].request.yaw, Math.PI)).toBeLessThan(0.01)
      await expect(id(page, 's20-map-pin-p2')).not.toHaveAttribute('opacity', '0.4')
    })
  })
}

test.describe('2 本の指', () => {
  test.use({ hasTouch: true })

  for (const first of ['何も無い所', 'ピン', '丸']) {
    test(`1 本目が${first}でも、ピンチは拡大だけ。ピンを置かず・動かさず・回さない`, async ({ page }) => {
      const g = await open(page)
      const f = await finger(page)
      const c = g.toScreen(3, 2.4)
      if (first !== '何も無い所') await tap(f, c)
      const before = first === '何も無い所' ? null : { p: g.toWorld(await pinAt(page)), deg: await shapeDeg(page) }
      const scale = await id(page, 's20-map-scale').innerText()
      const p1 = first === '丸' ? await handleAt(page) : { x: c.x, y: c.y }
      const slid = { x: p1.x + 14, y: p1.y } // 2 本目が触れる前に、少しずれる
      const p2 = { x: p1.x - 60, y: p1.y + 40 }
      await f.many('touchStart', [{ ...p1, id: 0 }])
      if (first !== '何も無い所') await f.many('touchMove', [{ ...slid, id: 0 }])
      const q1 = first === '何も無い所' ? p1 : slid
      await f.many('touchStart', [{ ...q1, id: 0 }, { ...p2, id: 1 }])
      for (let i = 1; i <= 5; i += 1) await f.many('touchMove', [{ x: q1.x + 12 * i, y: q1.y, id: 0 }, { x: p2.x - 12 * i, y: p2.y, id: 1 }])
      await f.many('touchEnd', [{ x: q1.x + 60, y: q1.y, id: 0 }])
      await f.many('touchMove', [{ x: q1.x + 90, y: q1.y + 30, id: 0 }]) // 残った 1 本が動いても何もしない
      await f.many('touchEnd', [])
      expect(await id(page, 's20-map-scale').innerText()).not.toBe(scale)
      if (!before) {
        await expect(placed(page)).toHaveCount(0)
        return
      }
      const g2 = await geometry(page)
      const w = g2.toWorld(await pinAt(page))
      expect(Math.hypot(w.x - before.p.x, w.y - before.p.y)).toBeLessThan(0.03)
      expect(await shapeDeg(page)).toBeCloseTo(before.deg, 3)
    })
  }
})

test('ホイールの拡大でも、ピンは地図の同じ所にあり、丸の離れ方と大きさは変わらない', async ({ page }) => {
  const g = await open(page)
  const d = await mouse(page)
  await tap(d, g.toScreen(3, 2.4))
  const dist = async () => { const p = await pinAt(page), h = await handleAt(page); return Math.hypot(p.x - h.x, p.y - h.y) }
  const size = async () => (await id(page, 's20-map-place-handle').locator('circle').boundingBox()).width
  const [d0, s0] = [await dist(), await size()]
  for (let i = 0; i < 3; i += 1) await page.mouse.wheel(0, -100)
  // ホイールは届くのを待たずに戻るので、3 回分（1.15 倍ずつ）の拡大が出そろってから測る
  await expect.poll(async () => (await geometry(page)).scale / g.scale).toBeGreaterThan(1.15 ** 3 - 0.02)
  const g2 = await geometry(page)
  const w = g2.toWorld(await pinAt(page))
  expect(Math.hypot(w.x - 3, w.y - 2.4)).toBeLessThan(0.03)
  expect(await dist()).toBeCloseTo(d0, 0)
  expect(await size()).toBeCloseTo(s0, 0)
  // 点線の機体は実寸（0.55 m 角。破線の太さ 2 px を除く）
  const robot = await id(page, 's20-map-place-robot').boundingBox()
  expect(Math.abs(robot.width - 0.55 * g2.scale)).toBeLessThan(3)
})

test('ピンを押しただけ（わずかな手ぶれ）では動かず、つまんでいる間のホイールで地図も動かない', async ({ page }) => {
  const g = await open(page)
  const d = await mouse(page)
  await tap(d, g.toScreen(3, 2.4))
  const p0 = await pinAt(page)
  await d.down(p0)
  await page.mouse.move(p0.x + 2, p0.y + 1)
  await d.up()
  near(await pinAt(page), p0, 0.2)
  await d.down(p0)
  await d.move({ x: p0.x + 50, y: p0.y })
  await page.mouse.wheel(0, -100)
  await page.waitForTimeout(150)
  expect((await geometry(page)).scale).toBeCloseTo(g.scale, 1)
  await d.up()
  near(await pinAt(page), { x: p0.x + 50, y: p0.y })
})

for (const rot of [3, 6]) {
  test(`地図を ${rot * 15}° 回していても、押した所に立ち、見た向きで登録する`, async ({ page }) => {
    const g = await open(page, { rot })
    const d = await mouse(page)
    const a = g.toScreen(3.4, 2.4)
    await tap(d, a)
    near(await pinAt(page), a)
    // 近くに壁が無い所では、画面の上を向く
    const h = await handleAt(page)
    expect(Math.abs(h.x - a.x)).toBeLessThan(1.5)
    expect(h.y).toBeLessThan(a.y - 60)
    const b = { x: a.x + 50, y: a.y + 24 }
    await drag(d, a, b)
    near(await pinAt(page), b)
    await drag(d, await handleAt(page), { x: b.x + 80, y: b.y }) // 画面の右へ向ける
    const h2 = await handleAt(page)
    expect(h2.x).toBeGreaterThan(b.x + 60)
    expect(Math.abs(h2.y - b.y)).toBeLessThan(2)
    await id(page, 's20-maptap-confirm').click()
    const r = (await lastCall(page)).request
    near(g.toScreen(r.tap1_x, r.tap1_y), b)
    expect(angleDiff(Math.atan2(r.tap2_y - r.tap1_y, r.tap2_x - r.tap1_x), g.yaw(b, { x: b.x + 80, y: b.y }))).toBeLessThan(0.03)
  })
}

test('待機場所は家形で番号が無く、kind は HOME で送る', async ({ page }) => {
  const g = await open(page, { kind: 'home' })
  const d = await mouse(page)
  await tap(d, g.toScreen(3, 2.4))
  await expect(id(page, 's20-map-place-shape').locator('rect')).toHaveCount(0)
  await expect(id(page, 's20-map-place-number')).toHaveCount(0)
  await expect(page.getByTestId('s20-place').locator('.stp')).toHaveText('待機場所を登録')
  await id(page, 's20-maptap-confirm').click()
  expect((await lastCall(page)).request.kind).toBe('HOME')
})

test('壁に近い間は点線の機体と帯が黄になり、それでも押せる。離すと戻る', async ({ page }) => {
  const g = await open(page)
  const d = await mouse(page)
  const robot = id(page, 's20-map-place-robot')
  await tap(d, g.toScreen(6.3, 2.4))
  await expect(robot).toHaveAttribute('data-near', 'true')
  await expect(robot).toHaveAttribute('fill', '#ffd100')
  await expect(band(page)).toHaveText('壁に近すぎます　壁から離す')
  await expect(id(page, 's20-maptap-confirm')).toBeEnabled()
  await d.down(await pinAt(page))
  await d.move(g.toScreen(3.4, 2.4))
  await expect(robot).toHaveAttribute('data-near', 'false') // 離す前（動かしている間）に変わる
  await expect(band(page)).toHaveText('ピンを動かし、丸を回して向きを合わせる')
  await d.up()
})

test('壁の上には置けず・動かせず、その場で理由が出る', async ({ page }) => {
  const g = await open(page)
  const d = await mouse(page)
  await tap(d, g.toScreen(6.93, 2.4))
  await expect(placed(page)).toHaveCount(0)
  await expect(band(page)).toHaveText('壁の上には置けません　壁の無い所を押す')
  const a = g.toScreen(6, 2.4)
  await tap(d, a)
  await expect(band(page)).not.toContainText('壁の上')
  await d.down(a)
  await d.move(g.toScreen(6.93, 2.4))
  await expect(band(page)).toHaveText('壁の上には動かせません　壁の無い所へ')
  await d.up()
  await expect(band(page)).toHaveText('壁の上には動かせません　壁の無い所へ') // 離しても理由が残る
  expect(g.toWorld(await pinAt(page)).x).toBeLessThan(6.86)
  await d.down(await pinAt(page))
  await d.move(g.toScreen(3.4, 2.4))
  await d.up()
  await expect(band(page)).toHaveText('ピンを動かし、丸を回して向きを合わせる')
})

test('機体の上・ほかのピンの上でもつまめ、ほかのピンは選ばれない', async ({ page }) => {
  const g = await open(page)
  const d = await mouse(page)
  for (const [x, y] of [[0.6, 0.8], [4.2, 1.4]]) {
    await tap(d, g.toScreen(x, y))
    near(await pinAt(page), g.toScreen(x, y))
    await drag(d, g.toScreen(x, y), g.toScreen(3, 2.6))
    near(await pinAt(page), g.toScreen(3, 2.6))
  }
  await expect(id(page, 's20-pin-balloon')).toHaveCount(0)
})

test('地図の端へ動かしても枠の外へ出ず、丸も枠の中・ボタンの外に出てつまめる', async ({ page }) => {
  // 壁の無い地図（どこへでも動かせる）
  const g = await open(page)
  await page.evaluate((m) => window.__thSetTestOnsiteMap(m), { ...MAP, data: MAP.data.map(() => 0) })
  const d = await mouse(page)
  const frame = await id(page, 's20-map').boundingBox()
  await tap(d, g.toScreen(3, 2.4))
  const buttons = []
  for (const sel of ['.mapctl', '.mapTools', '[data-map-bar]']) buttons.push(await page.locator(`#s20 ${sel}`).first().boundingBox())
  for (const [fx, fy] of [[-0.2, 0.5], [0.5, -0.3], [1.3, 0.6], [0.55, 1.4]]) {
    const p = await pinAt(page)
    await d.down(p)
    await d.move({ x: frame.x + frame.width * fx, y: frame.y + frame.height * fy })
    await d.up()
    const q = await pinAt(page)
    expect(q.x).toBeGreaterThan(frame.x + 10)
    expect(q.x).toBeLessThan(frame.x + frame.width - 10)
    expect(q.y).toBeGreaterThan(frame.y + 10)
    expect(q.y).toBeLessThan(frame.y + frame.height - 10)
    const h = await id(page, 's20-map-place-handle').locator('circle').boundingBox()
    expect(h.x).toBeGreaterThanOrEqual(frame.x)
    expect(h.y).toBeGreaterThanOrEqual(frame.y)
    expect(h.x + h.width).toBeLessThanOrEqual(frame.x + frame.width)
    expect(h.y + h.height).toBeLessThanOrEqual(frame.y + frame.height)
    for (const b of buttons) {
      expect(h.x + h.width <= b.x || h.x >= b.x + b.width || h.y + h.height <= b.y || h.y >= b.y + b.height).toBe(true)
    }
    // 丸が向きの先に無くても、回した分だけ向きが変わる（跳ばない）
    const h0 = await handleAt(page)
    const [t0, a0] = [await shapeDeg(page), Math.atan2(h0.y - q.y, h0.x - q.x)]
    const a1 = a0 + 0.3
    await drag(d, h0, { x: q.x + 82 * Math.cos(a1), y: q.y + 82 * Math.sin(a1) })
    expect(angleDiff((((await shapeDeg(page)) - t0) * Math.PI) / 180, 0.3)).toBeLessThan(0.05)
  }
})

test('帯の高さと地図の大きさは、置く前・置いたあと・警告・拒否で変わらない', async ({ page }) => {
  const g = await open(page, { start: false })
  const d = await mouse(page)
  const boxes = async () => [await id(page, 's20-register-band').boundingBox(), await id(page, 's20-map').boundingBox(), await id(page, 's20-map-raster').boundingBox()]
  const first = await boxes()
  await id(page, 's20-reg-panel').click()
  expect(await boxes()).toEqual(first)
  await tap(d, g.toScreen(6.93, 2.4))
  expect(await boxes()).toEqual(first)
  await tap(d, g.toScreen(3, 2.4))
  expect(await boxes()).toEqual(first)
  await drag(d, g.toScreen(3, 2.4), g.toScreen(6.3, 2.4))
  expect(await boxes()).toEqual(first)
  await page.evaluate(() => { window.__thTestRegisterPinMapTap = { success: false, message: '登録できません' } })
  await id(page, 's20-maptap-confirm').click()
  await expect(id(page, 's20-reg-here-msg')).toHaveText('登録できません')
  expect(await boxes()).toEqual(first)
})

for (const [name, w, h] of [['横長', 1280, 720], ['縦長', 800, 1280]]) {
  test(`文字「特大」の${name}で、帯の文とボタンが切れず・重ならない（開発モードの欄も）`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h })
    const g = await open(page, { font: 'xlarge', kind: 'home' })
    const d = await mouse(page)
    const check = async () => {
      const bad = await id(page, 's20-register-band').evaluate((el) => {
        const out = []
        const b = el.getBoundingClientRect()
        const items = [...el.querySelectorAll('.stp, .s20-place-msg > *, button')].map((e) => [e.textContent, e.getBoundingClientRect()])
        items.forEach(([t, r], i) => {
          if (r.left < b.left || r.right > b.right || r.top < b.top || r.bottom > b.bottom) out.push(`${t} が帯の外`)
          items.slice(i + 1).forEach(([u, q]) => {
            if (r.left < q.right - 1 && q.left < r.right - 1 && r.top < q.bottom - 1 && q.top < r.bottom - 1) out.push(`${t} と ${u} が重なる`)
          })
        })
        const m = el.querySelector('.s20-place-msg')
        if (m.scrollWidth > m.clientWidth + 1 || m.scrollHeight > m.clientHeight + 1) out.push('文が切れている')
        return out
      })
      expect(bad).toEqual([])
    }
    await check()
    await tap(d, g.toScreen(6.93, 2.4)); await check()
    await tap(d, g.toScreen(3, 2.4)); await check()
    await drag(d, g.toScreen(3, 2.4), g.toScreen(6.6, 2.4)); await check()
    await setTestDevMode(page, { dev_mode: true })
    await expect(id(page, 's20-place-nums')).toBeVisible()
    await check()
  })
}

test('「この位置で登録」は塗らない（機体が動かないボタン。D103）', async ({ page }) => {
  const g = await open(page)
  await tap(await mouse(page), g.toScreen(3, 2.4))
  const css = (n) => id(page, n).evaluate((e) => { const c = getComputedStyle(e); return [c.backgroundColor, c.borderTopWidth] })
  const [ok, no] = [await css('s20-maptap-confirm'), await css('s20-maptap-cancel')]
  expect(ok[0]).toBe(no[0])
  expect(ok[1]).toBe('3px')
})

// ── 数字の欄（D154）──
test('x・y・向きの欄は開発モードのときだけ出て、打った値で登録する', async ({ page }) => {
  const g = await open(page)
  await tap(await mouse(page), g.toScreen(3, 2.4))
  await expect(id(page, 's20-place-nums')).toHaveCount(0)
  await setTestDevMode(page, { dev_mode: true })
  await id(page, 's20-place-x').fill('3.25')
  await id(page, 's20-place-y').fill('')
  await id(page, 's20-place-y').fill('2.1')
  await id(page, 's20-place-yaw').fill('180')
  near(await pinAt(page), g.toScreen(3.25, 2.1))
  await id(page, 's20-maptap-confirm').click()
  const r = (await lastCall(page)).request
  expect(r.tap1_x).toBeCloseTo(3.25, 6)
  expect(r.tap1_y).toBeCloseTo(2.1, 6)
  expect(angleDiff(Math.atan2(r.tap2_y - r.tap1_y, r.tap2_x - r.tap1_x), Math.PI)).toBeLessThan(1e-6)
})

// ── 断られた・3 択・返事が無い ──
test('断られたら理由を出して仮のピンを残し、直して押し直せる', async ({ page }) => {
  const g = await open(page)
  const d = await mouse(page)
  await page.evaluate(() => { window.__thTestRegisterPinMapTap = { success: false, message: '地図がまだありません' } })
  await tap(d, g.toScreen(3, 2.4))
  await id(page, 's20-maptap-confirm').click()
  await expect(id(page, 's20-reg-here-msg')).toHaveText('地図がまだありません')
  near(await pinAt(page), g.toScreen(3, 2.4))
  await drag(d, g.toScreen(3, 2.4), g.toScreen(3.4, 2.8))
  await page.evaluate((ok) => { window.__thTestRegisterPinMapTap = ok }, OK)
  await id(page, 's20-maptap-confirm').click()
  await expect(placed(page)).toHaveCount(0)
  await expect(id(page, 's20-reg-here-msg')).toHaveText('登録しました')
  expect(await regCalls(page)).toHaveLength(2)
})

test('送れなかったとき（通信の失敗）も、仮のピンが残る', async ({ page }) => {
  const g = await open(page)
  await page.evaluate(() => { window.__thTestRegisterPinMapTap = () => Promise.reject(new Error('x')) })
  await tap(await mouse(page), g.toScreen(3, 2.4))
  await id(page, 's20-maptap-confirm').click()
  await expect(id(page, 's20-reg-here-msg')).toHaveText('登録できませんでした')
  await expect(placed(page)).toBeVisible()
  await expect(id(page, 's20-maptap-confirm')).toBeEnabled()
})

test('返事を待つ間は動かせず二重に送らない。返事が無ければ知らせて押し直せる', async ({ page }) => {
  const g = await open(page)
  const d = await mouse(page)
  await page.evaluate(() => { window.__replies = []; window.__thTestRegisterPinMapTap = () => new Promise((r) => { window.__replies.push(r) }) })
  const a = g.toScreen(3, 2.4)
  await tap(d, a)
  await page.clock.install()
  await id(page, 's20-maptap-confirm').click()
  await expect(band(page)).toHaveText('登録しています')
  await expect(id(page, 's20-maptap-confirm')).toBeDisabled()
  await tap(d, g.toScreen(3.4, 3)) // 待つ間は動かない
  near(await pinAt(page), a)
  await page.clock.runFor(5100)
  await expect(id(page, 's20-reg-here-msg')).toContainText('機体から返事がありません')
  near(await pinAt(page), a)
  await tap(d, g.toScreen(3.4, 3))
  near(await pinAt(page), g.toScreen(3.4, 3))
  await id(page, 's20-maptap-confirm').click()
  // 1 回目の返事が今ごろ届いても、2 回目の途中を終わらせない
  await page.evaluate(() => window.__replies[0]({ success: true, message: '古い返事' }))
  await page.clock.runFor(100)
  await expect(placed(page)).toBeVisible()
  await expect(band(page)).toHaveText('登録しています')
  await page.evaluate(() => window.__replies[1]({ success: true, message: '登録しました' }))
  await expect(placed(page)).toHaveCount(0)
})

test('返事を待つ間に「やめる」と、あとから断りが届いても何も出さない', async ({ page }) => {
  const g = await open(page)
  await page.evaluate(() => { window.__thTestRegisterPinMapTap = () => new Promise((r) => { window.__reply = r }) })
  await tap(await mouse(page), g.toScreen(3, 2.4))
  await id(page, 's20-maptap-confirm').click()
  await id(page, 's20-maptap-cancel').click()
  await expect(placed(page)).toHaveCount(0)
  await page.evaluate(() => window.__reply({ success: false, message: '断り' }))
  await page.waitForTimeout(150)
  await expect(id(page, 's20-reg-here-msg')).toHaveCount(0)
  await expect(id(page, 's20-reg-panel')).toBeVisible()
})

for (const rereg of [false, true]) {
  test(`壁に近いときの 3 択（${rereg ? '登録し直し' : '新しい登録'}）: 決めるまで仮のピンが残り、「やめる」で直しに戻る`, async ({ page }) => {
    const g = await open(page, { start: !rereg })
    const d = await mouse(page)
    if (rereg) {
      await id(page, 's20-map-pin-p2').click()
      await id(page, 's20-pin-reregister-maptap').click()
    }
    const at = g.toScreen(6.3, 2.4)
    await tap(d, at)
    const warn = {
      active: true, nearest_m: 0.55, min_m: 0.81, retreat_ok: true, retreat_x: 6, retreat_y: 2.4, retreat_yaw: 0,
    }
    await page.evaluate(() => {
      window.__thTestRegisterPinMapTap = { success: false, message: '壁に近すぎます' }
      window.__thTestEditPin = { success: false, message: '壁に近すぎます' }
      window.__thTestResolvePin = { success: true, message: '' }
    })
    const ask = async () => {
      await id(page, 's20-maptap-confirm').click()
      await page.evaluate((w) => window.__thSetTestPinWarning(w), warn)
      await expect(id(page, 's20-pinwarn')).toBeVisible()
    }
    await ask()
    near(await pinAt(page), at)
    await expect(id(page, 's20-map-preview')).toBeVisible() // 離して登録したときの位置
    if (rereg) await expect(id(page, 's20-map-pin-p2')).toHaveAttribute('opacity', '0.4')
    await expect(id(page, 's20-map-place-handle')).toHaveCount(0) // 決めるまでは動かせない
    await drag(d, at, g.toScreen(3, 2.4))
    const still = await geometry(page)
    near(still.toScreen(6.3, 2.4), await pinAt(page))
    // やめる → 仮のピンに戻り、直せる
    await id(page, 's20-pinwarn-cancel').click()
    await page.evaluate(() => window.__thSetTestPinWarning({ active: false }))
    await expect(id(page, 's20-place')).toBeVisible()
    await expect(id(page, 's20-map-place-handle')).toBeVisible()
    await expect(id(page, 's20-reg-here-msg')).toHaveCount(0)
    // 決める → 仮のピンが消える
    await ask()
    await id(page, rereg ? 's20-pinwarn-place' : 's20-pinwarn-retreat').click()
    await page.evaluate(() => window.__thSetTestPinWarning({ active: false }))
    await expect(placed(page)).toHaveCount(0)
    await expect(id(page, 's20-reg-panel')).toBeVisible()
    const all = await onsiteServiceCalls(page)
    expect(all.filter((c) => c.service === '/onsite/resolve_pin').map((c) => c.request.action))
      .toEqual(['cancel', rereg ? 'place' : 'retreat'])
    expect(all.filter((c) => c.service === (rereg ? '/onsite/register_pin' : '/onsite/edit_pin'))).toHaveLength(0)
  })
}

// ── 機体側（pin_registrar.py の _reregister・_on_resolve_pin）の返事と順番に合わせた確認 ──
// 機体は警告を出してから success=false を返すが、画面に届く順はどちらもありうる。
const WARN = {
  active: true, kind: 'PANEL', nearest_m: 0.55, min_m: 0.81, retreat_ok: true, retreat_x: 6, retreat_y: 2.4, retreat_yaw: 0,
}
const WARN_TEXT = '壁から 0.55m しかありません。このまま登録 / 離して登録 / やめる を選んでください'
const setWarn = (page, w) => page.evaluate((v) => window.__thSetTestPinWarning(v), w)
// 警告と断りの返事を、決めた順で届ける
async function robotWarns(page, order, press) {
  await page.evaluate(() => {
    const hold = () => new Promise((r) => { window.__reply = r })
    window.__thTestEditPin = hold
    window.__thTestRegisterPinMapTap = hold
  })
  await press()
  const reply = () => page.evaluate((message) => window.__reply({ success: false, pin: {}, message }), WARN_TEXT)
  if (order === '警告が先') { await setWarn(page, WARN); await expect(id(page, 's20-pinwarn')).toBeVisible(); await reply() } else { await reply(); await page.waitForTimeout(100); await setWarn(page, WARN) }
  await expect(id(page, 's20-pinwarn')).toBeVisible()
  await page.waitForTimeout(100)
}
const noOldReason = async (page) => {
  await expect(id(page, 's20-reg-here-msg')).toHaveCount(0)
  await expect(id(page, 's20-pin-rereg-msg')).toHaveCount(0)
}

for (const order of ['警告が先', '返事が先']) {
  test(`いまの姿勢での登録し直しで壁の警告（${order}）: 吹き出しを閉じ、決めたあとも理由が残らない`, async ({ page }) => {
    await open(page, { start: false })
    await id(page, 's20-method-pose').click()
    const press = async () => {
      await id(page, 's20-map-pin-p2').click()
      await noOldReason(page)
      await id(page, 's20-pin-reregister').click()
    }
    for (const action of ['cancel', 'place', 'retreat']) {
      await robotWarns(page, order, press)
      await expect(id(page, 's20-pin-close')).toHaveCount(0)
      await noOldReason(page)
      await page.evaluate(() => { window.__thTestResolvePin = { success: true, message: 'そのまま登録しました' } })
      await id(page, `s20-pinwarn-${action}`).click()
      await setWarn(page, { active: false })
      await expect(id(page, 's20-reg-panel')).toBeVisible()
      await expect(id(page, 's20-pin-close')).toHaveCount(0)
      await noOldReason(page)
    }
  })

  test(`仮のピンの登録し直しで壁の警告（${order}）: 理由は帯だけに出て、「やめる」のあとも残らない`, async ({ page }) => {
    await open(page, { start: false })
    await id(page, 's20-map-pin-p2').click()
    await id(page, 's20-pin-reregister-maptap').click()
    await robotWarns(page, order, () => id(page, 's20-maptap-confirm').click())
    await noOldReason(page)
    await expect(placed(page)).toBeVisible()
    await page.evaluate(() => { window.__thTestResolvePin = { success: true, message: '登録をやめました' } })
    await id(page, 's20-pinwarn-cancel').click()
    await setWarn(page, { active: false })
    await expect(id(page, 's20-place')).toBeVisible()
    await expect(placed(page)).toBeVisible()
    await noOldReason(page)
  })
}

test('いまの姿勢での登録し直しを断られただけなら、理由を吹き出しに出し、ほかのピンへ持ち越さない', async ({ page }) => {
  await open(page, { start: false })
  await id(page, 's20-method-pose').click()
  await page.evaluate(() => { window.__thTestEditPin = { success: false, message: '壁の上には登録できません' } })
  await id(page, 's20-map-pin-p2').click()
  await id(page, 's20-pin-reregister').click()
  await expect(id(page, 's20-pin-rereg-msg')).toHaveText('壁の上には登録できません')
  await id(page, 's20-pin-close').click()
  await id(page, 's20-map-pin-p3').click()
  await expect(id(page, 's20-pin-close')).toBeVisible()
  await expect(id(page, 's20-pin-rereg-msg')).toHaveCount(0)
})

// 機体が判断待ちを取り下げる場面。mode・世代・ピンの知らせと active=false は別々に届く
const DROPS = {
  モードの変化: (p) => setTestState(p, { mode: 'ESTOP', state: 'ACTIVE' }),
  地図の世代の変化: (p) => p.evaluate((s) => window.__thSetTestMapSession({ ...s, instance_id: 'v2' }), SESSION),
  ピンの削除: (p) => setTestOnsitePins(p, PINS.filter((q) => q.id !== 'p2')),
  別の登録の開始: async () => {},
}
for (const [name, drop] of Object.entries(DROPS)) {
  for (const first of ['取り下げが先', '変化が先']) {
    test(`3 択の途中で${name}（${first}）: 3 択・仮のピン・古い理由が残らない`, async ({ page }) => {
      await open(page, { start: false })
      await id(page, 's20-map-pin-p2').click()
      await id(page, 's20-pin-reregister-maptap').click()
      await robotWarns(page, '警告が先', () => id(page, 's20-maptap-confirm').click())
      // 「壁から離して登録」が断られた理由が出ているところから
      await page.evaluate(() => { window.__thTestResolvePin = { success: false, message: '退避しても近い' } })
      await id(page, 's20-pinwarn-retreat').click()
      await expect(id(page, 's20-reg-here-msg')).toHaveText('退避しても近い')
      if (first === '変化が先') await drop(page)
      await setWarn(page, { active: false })
      if (first !== '変化が先') await drop(page)
      await expect(id(page, 's20-pinwarn')).toHaveCount(0)
      await expect(placed(page)).toHaveCount(0)
      await noOldReason(page)
      await setTestState(page, { mode: 'PREP', state: 'MAPPING' })
      await expect(id(page, 's20-reg-panel')).toBeVisible()
      await expect(placed(page)).toHaveCount(0)
    })
  }
}

test('取り下げと入れ違いに「このまま登録」を押したら、断りの理由だけを出して仮のピンを残さない', async ({ page }) => {
  await open(page, { start: false })
  await id(page, 's20-map-pin-p2').click()
  await id(page, 's20-pin-reregister-maptap').click()
  await robotWarns(page, '警告が先', () => id(page, 's20-maptap-confirm').click())
  await page.evaluate(() => { window.__thTestResolvePin = () => new Promise((r) => { window.__reply = r }) })
  await id(page, 's20-pinwarn-place').click()
  await setWarn(page, { active: false })
  await page.evaluate(() => window.__reply({ success: false, message: '処理待ちのピン警告がありません' }))
  await expect(id(page, 's20-reg-here-msg')).toHaveText('処理待ちのピン警告がありません')
  await expect(placed(page)).toHaveCount(0)
  await expect(id(page, 's20-reg-panel')).toBeVisible()
})

test('離してもまだ近く、機体が離した位置で聞き直したら、仮のピンもその位置へ動く（向きは保つ）', async ({ page }) => {
  const g = await open(page)
  await tap(await mouse(page), g.toScreen(6.3, 2.4))
  await robotWarns(page, '警告が先', () => id(page, 's20-maptap-confirm').click())
  const deg = await shapeDeg(page)
  await page.evaluate(() => { window.__thTestResolvePin = { success: false, message: '退避しても近い' } })
  await id(page, 's20-pinwarn-retreat').click()
  await setWarn(page, { ...WARN, nearest_m: 0.7, retreat_x: 5.8 })
  await expect(id(page, 's20-reg-here-msg')).toHaveText('退避しても近い')
  near(await pinAt(page), g.toScreen(6, 2.4))
  expect(await shapeDeg(page)).toBeCloseTo(deg, 1)
})

test('3 択の返事が失敗なら、仮のピンを残して理由を出す', async ({ page }) => {
  const g = await open(page)
  await tap(await mouse(page), g.toScreen(6.3, 2.4))
  await page.evaluate(() => {
    window.__thTestResolvePin = { success: false, message: 'まだ壁に近い' }
    window.__thSetTestPinWarning({ active: true, nearest_m: 0.5, min_m: 0.81, retreat_ok: true, retreat_x: 6, retreat_y: 2.4 })
  })
  await id(page, 's20-pinwarn-retreat').click()
  await expect(id(page, 's20-reg-here-msg')).toHaveText('まだ壁に近い')
  await page.evaluate(() => { window.__thTestResolvePin = () => Promise.reject(new Error('x')) })
  await id(page, 's20-pinwarn-place').click()
  await expect(id(page, 's20-reg-here-msg')).toHaveText('登録できませんでした')
  await expect(placed(page)).toBeVisible()
})

// ── 途中で状態が変わる ──
const INTERRUPTS = {
  非常停止: { to: (p) => setTestState(p, { mode: 'ESTOP', state: 'ACTIVE' }), back: (p) => setTestState(p, { mode: 'PREP', state: 'MAPPING' }) },
  手押し: { to: (p) => setTestState(p, { mode: 'CARRY', state: 'ACTIVE' }), back: (p) => setTestState(p, { mode: 'PREP', state: 'MAPPING' }) },
  待機場所へ戻る: { to: (p) => setTestState(p, { state: 'RETURN' }), back: (p) => setTestState(p, { state: 'MAPPING' }) },
  人の位置での登録: { to: (p) => setTestState(p, { state: 'REGISTER' }), back: (p) => setTestState(p, { state: 'MAPPING' }) },
  順番を決める: { to: (p) => id(p, 's20-order-start').click(), back: (p) => id(p, 's20-order-cancel').click() },
  地図の開き直し: { to: (p) => p.evaluate((s) => window.__thSetTestMapSession({ ...s, instance_id: 'v2' }), SESSION), back: async () => {} },
}
for (const [name, { to, back }] of Object.entries(INTERRUPTS)) {
  test(`登録の途中で「${name}」になったら、仮のピンを残さない`, async ({ page }) => {
    const g = await open(page)
    await tap(await mouse(page), g.toScreen(3, 2.4))
    await expect(placed(page)).toBeVisible()
    await to(page)
    await expect(placed(page)).toHaveCount(0)
    await back(page)
    await expect(id(page, 's20-reg-panel')).toBeVisible()
    await expect(placed(page)).toHaveCount(0)
  })
}

test('つまんでいる途中で非常停止になっても、仮のピンは残らず、離しても何も起きない', async ({ page }) => {
  const g = await open(page)
  const d = await mouse(page)
  await tap(d, g.toScreen(3, 2.4))
  await d.down(await pinAt(page))
  await d.move(g.toScreen(3.4, 2.4))
  await setTestState(page, { mode: 'ESTOP', state: 'ACTIVE' })
  await expect(placed(page)).toHaveCount(0)
  await d.move(g.toScreen(3.4, 3))
  await d.up()
  await setTestState(page, { mode: 'PREP', state: 'MAPPING' })
  await expect(id(page, 's20-reg-panel')).toBeVisible()
  await expect(placed(page)).toHaveCount(0)
})

test('登録し直すピンが消えたら、登録し直しをやめる', async ({ page }) => {
  await open(page, { start: false })
  await id(page, 's20-map-pin-p2').click()
  await id(page, 's20-pin-reregister-maptap').click()
  await expect(placed(page)).toBeVisible()
  await setTestOnsitePins(page, PINS.filter((p) => p.id !== 'p2'))
  await expect(placed(page)).toHaveCount(0)
  await expect(id(page, 's20-reg-panel')).toBeVisible()
})

test('「全体表示」を押すと、枠の外へ行った仮のピンも入る', async ({ page }) => {
  const g = await open(page)
  const d = await mouse(page)
  await tap(d, g.toScreen(6.5, 4.4))
  const f = await id(page, 's20-map').boundingBox()
  await drag(d, g.toScreen(2.6, 2.2), { x: f.x + f.width - 5, y: f.y + 20 })
  await id(page, 's20-map-reset-view').click()
  const p = await pinAt(page)
  expect(p.x > f.x && p.x < f.x + f.width && p.y > f.y && p.y < f.y + f.height).toBe(true)
})
