// S-14 選んだ経路の削除（D114。Spec-webui §3.7「入口」）。
// - 経路が選ばれていない間は押せない（disabled）。
// - 二段階。1 回目で「もう一度押すと削除」に変わり、サービスは呼ばれない。
//   2 回目で初めて /route/delete が呼ばれて、成功のあとは一覧から消える。
// - 失敗したら機体の message が出る。
// - 別の経路を選んだら 1 回目の状態は戻る（サービスは呼ばれない）。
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

test('1 回ではサービスが呼ばれず、2 回目で初めて呼ばれる。成功で一覧から消える', async ({ page }) => {
  await openS14(page)
  await page.getByTestId('s14-select-route_r1').click()
  const del = page.getByTestId('s14-delete')
  await expect(del).toBeEnabled()

  await del.click()
  await expect(del).toContainText('もう一度押すと削除')
  expect(await deleteCalls(page), '1 回目で /route/delete が呼ばれている').toEqual([])

  await page.evaluate(() => { window.__thTestDeleteRoute = { success: true, message: '' } })
  await del.click()
  await expect.poll(async () => deleteCalls(page))
    .toEqual([{ id: 'route_r1' }])

  // 成功のあとは機体が catalog を作り直す（ここは送り直しで再現する）。
  await page.evaluate(() => window.__thSetTestRouteCatalog([
    { id: 'route_r2', name: '経路B', length_m: 5.55, point_count: 21 },
  ]))
  await expect(page.getByTestId('s14-select-route_r1')).toHaveCount(0)
  await expect(page.getByTestId('s14-select-route_r2')).toBeVisible()
})

test('失敗したら機体の message が出る', async ({ page }) => {
  await openS14(page)
  await page.getByTestId('s14-select-route_r1').click()
  const del = page.getByTestId('s14-delete')
  await del.click()
  await page.evaluate(() => {
    window.__thTestDeleteRoute = { success: false, message: 'この経路は使われています（再生中・教示中）' }
  })
  await del.click()
  await expect(page.getByTestId('s14-delete-msg'))
    .toContainText('この経路は使われています')
  // 失敗では消えない
  await expect(page.getByTestId('s14-select-route_r1')).toBeVisible()
})

test('#80 削除で2→1件になったら残りが選ばれ、消した id を送らない。1回目の状態も引き継がない', async ({ page }) => {
  await openS14(page)
  await page.getByTestId('s14-select-route_r1').click()
  const del = page.getByTestId('s14-delete')
  await del.click()
  await expect(del).toContainText('もう一度押すと削除')
  await page.evaluate(() => { window.__thTestDeleteRoute = { success: true, message: '' } })
  await del.click()
  await expect.poll(async () => deleteCalls(page)).toEqual([{ id: 'route_r1' }])
  await page.evaluate(() => window.__thSetTestRouteCatalog([
    { id: 'route_r2', name: '経路B', length_m: 5.55, point_count: 21 },
  ]))
  await expect(page.getByTestId('s14-select-route_r2')).toHaveAttribute('aria-checked', 'true')
  // 自動で選ばれた経路へ「もう一度押すと削除」が引き継がれていない
  await expect(page.getByTestId('s14-delete')).toContainText('削除')
  await expect(page.getByTestId('s14-delete')).not.toContainText('もう一度押すと削除')
  await page.getByTestId('s14-proceed').click()
  const calls = await page.evaluate(() => window.__thTriggerCalls ?? [])
  const sel = calls.find((c) => c.trigger === 'ui.route_select')
  expect(sel?.argJson?.id).toBe('route_r2')
})

test('別の経路を選んだら 1 回目の状態は戻る（サービスは呼ばれない）', async ({ page }) => {
  await openS14(page)
  await page.getByTestId('s14-select-route_r1').click()
  const del = page.getByTestId('s14-delete')
  await del.click()
  await expect(del).toContainText('もう一度押すと削除')

  await page.getByTestId('s14-select-route_r2').click()
  await expect(del).toContainText('削除')
  await expect(del).not.toContainText('もう一度押すと削除')
  expect(await deleteCalls(page)).toEqual([])
})
