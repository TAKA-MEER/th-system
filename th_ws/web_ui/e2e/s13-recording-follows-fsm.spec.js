// 1b-7 SG-B1/SG-C5: S-13 の「記録中」は FSM の状態から出る。
// 画面ローカルのフラグだった頃は、一度記録を始めると PAUSE・SAVED・ESTOP でも
// 「記録中」が出たままになった。いまは教示系の REC のときだけ出る。
import { test, expect } from '@playwright/test'
import { gotoScreen, setTestState, gotoScreenWithRoutePreview } from './helpers.js'

async function openTeachTab(page) {
  await page.locator('#s13').waitFor()
}

test('S-13 REC のときだけ「記録中」が出る', async ({ page }) => {
  await gotoScreen(page, 'S13', { mode: 'TEACH_MANUAL', state: 'REC' })
  await openTeachTab(page)
  await expect(page.locator('#modePill')).toHaveText(/記録中/)
})

test('S-13 PAUSE では「記録中」が出ない', async ({ page }) => {
  await gotoScreen(page, 'S13', { mode: 'TEACH_MANUAL', state: 'PAUSE' })
  await openTeachTab(page)
  await expect(page.locator('#modePill')).not.toHaveText(/記録中/)
})

test('S-13 SAVED では「記録中」が出ず「保存しました」が出る', async ({ page }) => {
  await gotoScreenWithRoutePreview(
    page, 'S13',
    { mode: 'TEACH_MANUAL', state: 'SAVED' },
    { routes: [], preview: [], status: { state: 'SAVED', saved: true } },
  )
  await openTeachTab(page)
  await expect(page.locator('#modePill')).not.toHaveText(/記録中/)
  await expect(page.locator('[data-testid="s13-saved"]')).toBeVisible()
})

// #46: 接近警告は主表示の中に収まる（折り返す。右端で切れない）。
test('S-13 の接近警告が主表示の中に収まる', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 700 })
  await page.addInitScript(() => {
    window.__thTestLimiterStatus = { action: 'PASS', applied_limit_mps: 0.55, in_linear: 0.5, out_linear: 0.5, approach_warning: true, approach_warning_moving: false, approach_clearance_m: 0.27 }
  })
  await gotoScreen(page, 'S13', { mode: 'TEACH_MANUAL', state: 'REC', auto_brake: false })
  await openTeachTab(page)
  const warn = page.getByTestId('s13-approach-warning')
  await expect(warn).toBeVisible()
  await expect(warn).toContainText('機体の周囲から 27 cm')
  const { warnBox, mainBox } = await page.evaluate(() => {
    const r = (el) => { const b = el.getBoundingClientRect(); return { x1: b.x, y1: b.y, x2: b.x + b.width, y2: b.y + b.height, h: b.height } }
    return { warnBox: r(document.querySelector('[data-testid="s13-approach-warning"]')), mainBox: r(document.querySelector('.s13-main')) }
  })
  expect(warnBox.x1 >= mainBox.x1 && warnBox.x2 <= mainBox.x2, '警告が主表示の外にはみ出ている').toBe(true)
  expect(warnBox.h, '警告が 1 行のまま折り返していない').toBeGreaterThan(55)
})

test('S-13 PAUSE を挟んで REC に戻ると再び「記録中」が出る', async ({ page }) => {
  await gotoScreen(page, 'S13', { mode: 'TEACH_MANUAL', state: 'REC' })
  await openTeachTab(page)
  await expect(page.locator('#modePill')).toHaveText(/記録中/)
  // 一時停止では消える。非常停止・手押しから戻った PAUSE も同じ表示。
  await setTestState(page, { mode: 'TEACH_MANUAL', state: 'PAUSE' })
  await expect(page.locator('#modePill')).not.toHaveText(/記録中/)
  // REC に入ったら再び出る（続きから記録していることと一致）。
  await setTestState(page, { mode: 'TEACH_MANUAL', state: 'REC' })
  await expect(page.locator('#modePill')).toHaveText(/記録中/)
})
