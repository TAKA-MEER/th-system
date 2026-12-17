// #59: 名前なしの経路は内部の番号を見せず「名前なし M/D H:MM」と出す（S-12・S-13・S-14 の一覧）。
import { test, expect } from '@playwright/test'
import { gotoScreenWithRouteCatalog } from './helpers.js'

const UNNAMED_ID = 'route_20261216_171900'
const ROUTES = [
  { id: UNNAMED_ID, name: UNNAMED_ID, length_m: 3.14, point_count: 12 },
  { id: 'route_named', name: '名前あり経路', length_m: 5.55, point_count: 21 },
]

test('#59 S-13 の一覧で名前なしの経路は番号でなく名前なし＋時刻を出す', async ({ page }) => {
  await gotoScreenWithRouteCatalog(page, 'S13', { mode: 'TEACH_MANUAL', state: 'ROUTE_SEL' }, ROUTES)
  await page.locator('#s13').waitFor()
  const list = page.getByTestId('s13-route-list')
  await expect(list).toContainText('名前なし 12/16 17:19')
  await expect(list).toContainText('名前あり経路')
  await expect(list).not.toContainText(UNNAMED_ID)
})

test('#59 S-14 の一覧で名前なしの経路は番号でなく名前なし＋時刻を出す', async ({ page }) => {
  await gotoScreenWithRouteCatalog(page, 'S14', { mode: 'REPLAY', state: 'ROUTE_SEL' }, ROUTES)
  await page.locator('#s14').waitFor()
  const list = page.getByTestId('s14-route-list')
  await expect(list).toContainText('名前なし 12/16 17:19')
  await expect(list).not.toContainText(UNNAMED_ID)
  // 送る id は表示と無関係にそのまま
  await page.getByTestId(`s14-select-${UNNAMED_ID}`).click()
  await page.getByTestId('s14-proceed').click()
  const calls = await page.evaluate(() => window.__thTriggerCalls ?? [])
  const sel = calls.find((c) => c.trigger === 'ui.route_select')
  expect(sel?.argJson?.id).toBe(UNNAMED_ID)
})

test('#59 S-12 の一覧で名前なしの経路は番号でなく名前なし＋時刻を出す', async ({ page }) => {
  await page.addInitScript(({ r }) => {
    window.__thTestState = { mode: 'TEACH_FOLLOW', state: 'ROUTE_SEL', tracker_enabled: true }
    window.__thTestScreen = 'S12'
    window.__thTestPersonTargets = {
      candidates: [{ x: 1.2, y: 0.4 }], selected_index: 0, confidence: 0.87, is_lost: false, lost_reason: '',
    }
    window.__thTestRouteCatalog = r
  }, { r: ROUTES })
  await page.goto('/')
  await page.locator('#s12').waitFor()
  const list = page.getByTestId('s12-route-list')
  await expect(list).toContainText('名前なし 12/16 17:19')
  await expect(list).not.toContainText(UNNAMED_ID)
})
