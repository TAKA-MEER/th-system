// D120: 教示（S-12・S-13）の入口のカードは既存の経路の一覧だけをスクロールし、
// 「新しい経路」はスクロールの外に固定する。経路を 30 件流した状態で、
// 一覧の scrollHeight・最後の経路への到達・固定操作の位置・主表示からはみ出さないことを縛る。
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

async function openTeach(page, screen, mode, size) {
  await page.setViewportSize({ width: size.width, height: size.height })
  const extra = screen === 'S12'
    ? {
        __thTestPersonTargets: {
          candidates: [{ x: 1.2, y: 0.4 }, { x: -0.8, y: 0.6 }],
          selected_index: 0, confidence: 0.87, is_lost: false, lost_reason: '',
        },
      }
    : {}
  await page.addInitScript(({ s, scr, r, ex }) => {
    window.__thTestState = s
    window.__thTestScreen = scr
    window.__thTestRouteCatalog = r
    Object.assign(window, ex)
  }, { s: { mode, state: 'ROUTE_SEL', tracker_enabled: true }, scr: screen, r: makeRoutes(30), ex: extra })
  await page.goto('/')
  await page.locator(screen === 'S12' ? '#s12' : '#s13').waitFor()
}

async function routeSelectCalls(page) {
  const calls = await page.evaluate(() => window.__thTriggerCalls ?? [])
  return calls.filter((c) => c.trigger === 'ui.route_select')
}

async function bbox(page, testId) {
  return page.getByTestId(testId).evaluate((el) => {
    const r = el.getBoundingClientRect()
    return { x: r.x, y: r.y, w: r.width, h: r.height }
  })
}

for (const screen of ['S12', 'S13']) {
  const prefix = screen.toLowerCase()
  for (const size of SIZES) {
    test(`${screen} 入口: 一覧だけスクロールし「新しい経路」は固定（${size.name}）`, async ({ page }) => {
      await openTeach(page, screen, screen === 'S12' ? 'TEACH_FOLLOW' : 'TEACH_MANUAL', size)
      const list = page.getByTestId(`${prefix}-route-list`)
      await expect(list).toBeVisible()

      // 一覧の部分の scrollHeight が clientHeight より大きい（枠内スクロールになっている）
      const { clientH, scrollH, overflowY, touchAction } = await list.evaluate((el) => ({
        clientH: el.clientHeight,
        scrollH: el.scrollHeight,
        overflowY: getComputedStyle(el).overflowY,
        touchAction: getComputedStyle(el).touchAction,
      }))
      expect(scrollH, '経路 30 件で一覧が枠内スクロールになっていない').toBeGreaterThan(clientH)
      expect(overflowY).toBe('auto')
      // タッチの操作: 一覧は縦のスクロールだけを許す（ドラッグを押下と取り違えない）
      expect(touchAction).toContain('pan-y')

      // 固定の操作（「新しい経路」）の位置を記録する
      const fixedBefore = await bbox(page, `${prefix}-new-start`)
      // カードが主表示からはみ出さない
      const cardBox = await page.locator('[data-mc="entry-card"]').evaluate((el) => {
        const r = el.getBoundingClientRect()
        const m = el.closest('[data-pos="main"]')?.getBoundingClientRect()
        return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom, mx: m?.x, my: m?.y, mright: m?.right, mBottom: m?.bottom }
      })
      expect(cardBox.x, 'カードが主表示の左にはみ出している').toBeGreaterThanOrEqual(cardBox.mx - 1)
      expect(cardBox.y, 'カードが主表示の上にはみ出している').toBeGreaterThanOrEqual(cardBox.my - 1)
      expect(cardBox.right, 'カードが主表示の右にはみ出している').toBeLessThanOrEqual(cardBox.mright + 1)
      expect(cardBox.bottom, 'カードが主表示の下にはみ出している').toBeLessThanOrEqual(cardBox.mBottom + 1)

      // 一覧を最後までスクロールする（ホイールで。タッチのドラッグと同じく一覧の中だけが動く）
      await list.evaluate((el) => { el.scrollTop = el.scrollHeight })
      await page.waitForTimeout(50)
      const afterScroll = await list.evaluate((el) => ({ top: el.scrollTop, clientH: el.clientHeight, scrollH: el.scrollHeight }))
      expect(afterScroll.top + afterScroll.clientH, '一覧を最後までスクロールしても末尾に届いていない').toBeGreaterThanOrEqual(afterScroll.scrollH - 2)

      // 最後の経路が見えて押せる（1 段目でアーム、2 段目で送る。二段階は今のまま）
      const lastRow = page.getByTestId(`${prefix}-route-row`).last()
      await expect(lastRow).toBeVisible()
      await lastRow.scrollIntoViewIfNeeded()
      await lastRow.click()
      expect(await routeSelectCalls(page), 'アームの1段目で送ってはいけない').toEqual([])
      await lastRow.click()
      const sels = await routeSelectCalls(page)
      expect(sels.length, '最後の経路を押しても ui.route_select が送られていない').toBe(1)
      expect(sels[0].argJson.id).toBe('route_r29')

      // スクロールの前後で固定の操作の bounding box が ±1 px で動かず、画面の内側にある
      const fixedAfter = await bbox(page, `${prefix}-new-start`)
      expect(Math.abs(fixedAfter.x - fixedBefore.x), 'スクロールで「新しい経路」が動いている').toBeLessThanOrEqual(1)
      expect(Math.abs(fixedAfter.y - fixedBefore.y), 'スクロールで「新しい経路」が動いている').toBeLessThanOrEqual(1)
      expect(Math.abs(fixedAfter.w - fixedBefore.w)).toBeLessThanOrEqual(1)
      expect(fixedAfter.x, '「新しい経路」が画面の外にある').toBeGreaterThanOrEqual(0)
      expect(fixedAfter.y, '「新しい経路」が画面の外にある').toBeGreaterThanOrEqual(0)
      expect(fixedAfter.x + fixedAfter.w, '「新しい経路」が画面の外にある').toBeLessThanOrEqual(size.width)
      expect(fixedAfter.y + fixedAfter.h, '「新しい経路」が画面の外にある').toBeLessThanOrEqual(size.height)
    })

    test(`${screen} 入口: 一覧の中のドラッグは押下にならない（${size.name}）`, async ({ page }) => {
      await openTeach(page, screen, screen === 'S12' ? 'TEACH_FOLLOW' : 'TEACH_MANUAL', size)
      const list = page.getByTestId(`${prefix}-route-list`)
      await expect(list).toBeVisible()
      const rows = page.getByTestId(`${prefix}-route-row`)
      const first = await rows.first().boundingBox()
      const second = await rows.nth(1).boundingBox()
      expect(first).not.toBeNull()
      expect(second).not.toBeNull()
      // 上の行で押して下の行までドラッグし、そこで離す。押下として扱われてはいけない。
      await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2)
      await page.mouse.down()
      for (let i = 1; i <= 10; i++) {
        await page.mouse.move(
          first.x + first.width / 2 + (second.x - first.x) / 10 * i,
          first.y + first.height / 2 + (second.y - first.y) / 10 * i,
        )
      }
      await page.mouse.up()
      expect(await routeSelectCalls(page), '一覧の中のドラッグが押下として送られている').toEqual([])
      // ドラッグのあと普通に押せばアームになる（押下の経路自体は壊れていない）
      await rows.first().click()
      expect(await routeSelectCalls(page), '普通の押下でアームにもなっていない').toEqual([])
      await rows.first().click()
      const sels = await routeSelectCalls(page)
      expect(sels.length).toBe(1)
      expect(sels[0].argJson.id).toBe('route_r0')
    })
  }
}
