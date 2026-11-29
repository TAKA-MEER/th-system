// D120: 教示再生（S-14）の入口のカードは経路の一覧だけをスクロールし、
// 順再生│逆再生のトグル・「この経路で進む」・「削除」はスクロールの外に固定する。
// 経路を 30 件流した状態で、一覧の scrollHeight・最後の経路への到達・固定操作の位置・
// 選んだ経路が一覧の外にスクロールしても固定の操作が選んだ経路に効くこと・主表示からはみ出さないことを縛る。
// 縦長・横長の両方で回す。
import { test, expect } from '@playwright/test'
import { gotoScreenWithRouteCatalog } from './helpers.js'

const makeRoutes = (n) =>
  Array.from({ length: n }, (_, i) => ({
    id: `route_r${i}`,
    name: `経路 ${i}`,
    length_m: 3 + i * 0.1,
    point_count: 10 + i,
    start_yaw: 0,
    recorded_at: 0,
  }))

const SIZES = [
  { name: '横長', width: 1280, height: 720 },
  { name: '縦長', width: 960, height: 1280 },
]

const FIXED = ['s14-dir-fwd', 's14-dir-rev', 's14-proceed', 's14-delete']

async function bbox(page, testId) {
  return page.getByTestId(testId).evaluate((el) => {
    const r = el.getBoundingClientRect()
    return { x: r.x, y: r.y, w: r.width, h: r.height }
  })
}

async function routeSelectCalls(page) {
  const calls = await page.evaluate(() => window.__thTriggerCalls ?? [])
  return calls.filter((c) => c.trigger === 'ui.route_select')
}

for (const size of SIZES) {
  test(`S-14 入口: 一覧だけスクロールし固定の操作は動かない（${size.name}）`, async ({ page }) => {
    await page.setViewportSize({ width: size.width, height: size.height })
    await gotoScreenWithRouteCatalog(page, 'S14', { mode: 'REPLAY', state: 'ROUTE_SEL' }, makeRoutes(30))
    await page.locator('#s14').waitFor()
    const list = page.getByTestId('s14-route-list')
    await expect(list).toBeVisible()

    const { clientH, scrollH, overflowY, touchAction } = await list.evaluate((el) => ({
      clientH: el.clientHeight,
      scrollH: el.scrollHeight,
      overflowY: getComputedStyle(el).overflowY,
      touchAction: getComputedStyle(el).touchAction,
    }))
    expect(scrollH, '経路 30 件で一覧が枠内スクロールになっていない').toBeGreaterThan(clientH)
    expect(overflowY).toBe('auto')
    expect(touchAction).toContain('pan-y')

    // カードが主表示からはみ出さない
    const cardBox = await page.getByTestId('s14-select-card').evaluate((el) => {
      const r = el.getBoundingClientRect()
      const m = el.closest('[data-pos="main"]')?.getBoundingClientRect()
      return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, mx: m?.x, my: m?.y, mright: m?.right, mBottom: m?.bottom }
    })
    expect(cardBox.x, 'カードが主表示の左にはみ出している').toBeGreaterThanOrEqual(cardBox.mx - 1)
    expect(cardBox.y, 'カードが主表示の上にはみ出している').toBeGreaterThanOrEqual(cardBox.my - 1)
    expect(cardBox.right, 'カードが主表示の右にはみ出している').toBeLessThanOrEqual(cardBox.mright + 1)
    expect(cardBox.bottom, 'カードが主表示の下にはみ出している').toBeLessThanOrEqual(cardBox.mBottom + 1)

    // 最初の経路を選ぶ（1 件目）。固定の操作の位置を記録する。
    await page.getByTestId('s14-select-route_r0').click()
    await expect(page.getByTestId('s14-select-route_r0')).toHaveAttribute('aria-checked', 'true')
    const fixedBefore = {}
    for (const id of FIXED) fixedBefore[id] = await bbox(page, id)

    // 一覧を最後までスクロールする。選んだ経路（1 件目）は見えなくなる。
    await list.evaluate((el) => { el.scrollTop = el.scrollHeight })
    await page.waitForTimeout(50)
    const afterScroll = await list.evaluate((el) => ({ top: el.scrollTop, clientH: el.clientHeight, scrollH: el.scrollHeight }))
    expect(afterScroll.top + afterScroll.clientH, '一覧を最後までスクロールしても末尾に届いていない').toBeGreaterThanOrEqual(afterScroll.scrollH - 2)
    const firstVisible = await page.getByTestId('s14-select-route_r0').evaluate((el) => {
      const r = el.getBoundingClientRect()
      return r.bottom <= 0 || r.top >= innerHeight
    })
    expect(firstVisible, '選んだ経路が一覧の外にスクロールしていない（一覧のスクロールが効いていない）').toBe(true)

    // 固定の操作の bounding box が ±1 px で動かず、画面の内側にある
    for (const id of FIXED) {
      const after = await bbox(page, id)
      const before = fixedBefore[id]
      expect(Math.abs(after.x - before.x), `スクロールで ${id} が動いている`).toBeLessThanOrEqual(1)
      expect(Math.abs(after.y - before.y), `スクロールで ${id} が動いている`).toBeLessThanOrEqual(1)
      expect(after.x, `${id} が画面の外にある`).toBeGreaterThanOrEqual(0)
      expect(after.y, `${id} が画面の外にある`).toBeGreaterThanOrEqual(0)
      expect(after.x + after.w, `${id} が画面の外にある`).toBeLessThanOrEqual(size.width)
      expect(after.y + after.h, `${id} が画面の外にある`).toBeLessThanOrEqual(size.height)
    }

    // 選んだ経路が見えなくなっても、「この経路で進む」は選んだ経路に効く
    await page.getByTestId('s14-proceed').click()
    const sels = await routeSelectCalls(page)
    expect(sels.length, '「この経路で進む」が ui.route_select を送っていない').toBe(1)
    expect(sels[0].argJson.id, '選んだ経路（route_r0）が送られていない').toBe('route_r0')
    expect(sels[0].argJson.reverse).toBe(false)
  })

  test(`S-14 入口: 最後の経路までスクロールして選べる・ドラッグは選択にならない（${size.name}）`, async ({ page }) => {
    await page.setViewportSize({ width: size.width, height: size.height })
    await gotoScreenWithRouteCatalog(page, 'S14', { mode: 'REPLAY', state: 'ROUTE_SEL' }, makeRoutes(30))
    await page.locator('#s14').waitFor()
    const list = page.getByTestId('s14-route-list')
    await expect(list).toBeVisible()

    // 一覧の中のドラッグは選択にならない。上の行で押して下の行までドラッグし、そこで離す。
    const first = await page.getByTestId('s14-select-route_r0').boundingBox()
    const second = await page.getByTestId('s14-select-route_r1').boundingBox()
    expect(first).not.toBeNull()
    expect(second).not.toBeNull()
    await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2)
    await page.mouse.down()
    for (let i = 1; i <= 10; i++) {
      await page.mouse.move(
        first.x + first.width / 2 + (second.x - first.x) / 10 * i,
        first.y + first.height / 2 + (second.y - first.y) / 10 * i,
      )
    }
    await page.mouse.up()
    await expect(page.getByTestId('s14-select-route_r0')).toHaveAttribute('aria-checked', 'false')
    await expect(page.getByTestId('s14-select-route_r1')).toHaveAttribute('aria-checked', 'false')

    // 最後までスクロールして最後の経路を押せる
    await list.evaluate((el) => { el.scrollTop = el.scrollHeight })
    const last = page.getByTestId('s14-select-route_r29')
    await expect(last).toBeVisible()
    await last.click()
    await expect(last).toHaveAttribute('aria-checked', 'true')

    // 固定の「削除」も選んだ（最後の）経路に効く（1 段目では送らない）
    await page.getByTestId('s14-delete').click()
    await expect(page.getByTestId('s14-delete')).toContainText('もう一度押すと削除')
  })
}
