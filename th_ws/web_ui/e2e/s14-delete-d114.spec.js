// S-14 選んだ経路の削除（D114。D158 で 1 回押しに改めた。Spec-webui §3.7「経路の削除」）。
// - 経路が選ばれていない間は押せない（disabled）。
// - 1 回押すと /route/delete が呼ばれて、成功のあとは一覧から消える。残りが 1 件でも選ばない。
// - 失敗したら機体の message が出る。
// 「元に戻す」は e2e/route-list-d157.spec.js。
import { test, expect } from '@playwright/test'
import { gotoScreenWithRouteCatalog } from './helpers.js'

const ROUTES = [
  { id: 'route_r1', name: '経路A', length_m: 3.14, point_count: 12 },
  { id: 'route_r2', name: '経路B', length_m: 5.55, point_count: 21 },
]

async function openS14(page) {
  await gotoScreenWithRouteCatalog(
    page, 'S14', { mode: 'REPLAY', state: 'ROUTE_SEL' }, ROUTES)
  await page.locator('#s14').waitFor()
  await expect(page.getByTestId('s14-select-card')).toBeVisible()
}

async function deleteCalls(page) {
  return page.evaluate(() => window.__thRouteDeleteCalls ?? [])
}

test('経路を選んでいない間は削除を押せない', async ({ page }) => {
  await openS14(page)
  await expect(page.getByTestId('s14-delete')).toBeDisabled()
})

test('1 回押すとサービスが選んだ経路の id で 1 回呼ばれ、成功で一覧から消える。残りは選ばない', async ({ page }) => {
  await openS14(page)
  await page.getByTestId('s14-select-route_r1').click()
  await page.evaluate(() => { window.__thTestDeleteRoute = { success: true, message: '' } })
  await page.getByTestId('s14-delete').click()
  await expect.poll(async () => deleteCalls(page)).toEqual([{ id: 'route_r1' }])

  // 成功のあとは機体が catalog を作り直す（ここは送り直しで再現する）。
  await page.evaluate(() => window.__thSetTestRouteCatalog([
    { id: 'route_r2', name: '経路B', length_m: 5.55, point_count: 21 },
  ]))
  await expect(page.getByTestId('s14-select-route_r1')).toHaveCount(0)
  await expect(page.getByTestId('s14-select-route_r2')).toHaveAttribute('aria-checked', 'false')
  // 続けて押しても、次の経路は消えない
  await page.getByTestId('s14-delete').click({ force: true })
  expect(await deleteCalls(page)).toEqual([{ id: 'route_r1' }])
})

test('失敗したら機体の message が出る', async ({ page }) => {
  await openS14(page)
  await page.getByTestId('s14-select-route_r1').click()
  await page.evaluate(() => {
    window.__thTestDeleteRoute = { success: false, message: 'この経路は使われています（再生中・教示中）' }
  })
  await page.getByTestId('s14-delete').click()
  await expect(page.getByTestId('s14-delete-msg'))
    .toContainText('この経路は使われています')
  // 失敗では消えない
  await expect(page.getByTestId('s14-select-route_r1')).toBeVisible()
})
