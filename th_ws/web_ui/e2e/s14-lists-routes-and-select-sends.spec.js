// P5 / demo-teach-replay: S-14 が /route/catalog（RouteList.routes）を一覧し、
// 経路を選択して「この経路で進む」が実際に ui.route_select {id, reverse:false} を
// 送ること。catalog は e2e に th_state が無いので helpers の
// gotoScreenWithRouteCatalog で window.__thTestRouteCatalog に seed する。
import { test, expect } from '@playwright/test'
import { gotoScreenWithRouteCatalog, setTestStale } from './helpers.js'

const ROUTES = [
  { id: 'route_r1', name: '経路A', length_m: 3.14, point_count: 12, start_yaw: 0.1, recorded_at: 0 },
  { id: 'route_r2', name: '経路B', length_m: 5.55, point_count: 21, start_yaw: 0.2, recorded_at: 0 },
]

test('S-14 lists routes and selecting + proceed sends ui.route_select', async ({ page }) => {
  await gotoScreenWithRouteCatalog(page, 'S14', { mode: 'REPLAY', state: 'ROUTE_SEL' }, ROUTES)
  await page.locator('#s14').waitFor()

  // 2 行表示。
  await expect(page.locator('[data-testid^="s14-select-route_"]')).toHaveCount(2)

  // 1 行選択 → 「この経路で進む」。
  await page.getByTestId('s14-select-route_r2').click()
  await page.getByTestId('s14-proceed').click()

  const calls = await page.evaluate(() => window.__thTriggerCalls ?? [])
  const sel = calls.find((c) => c.trigger === 'ui.route_select')
  expect(sel, 'この経路で進むが ui.route_select を送っていない').toBeTruthy()
  // useTrigger の TEST_MODE は argJson を JSON 文字列ではなく生オブジェクトで記録する。
  const arg = sel.argJson
  expect(arg.id, '選択した経路 id が送られていない').toBe('route_r2')
  expect(arg.reverse, '順再生 (reverse:false) が送られていない').toBe(false)
})

test('S-14 reverse toggle: selecting reverse and proceed sends reverse:true', async ({ page }) => {
  await gotoScreenWithRouteCatalog(page, 'S14', { mode: 'REPLAY', state: 'ROUTE_SEL' }, ROUTES)
  await page.locator('#s14').waitFor()

  // 既定は順再生が選ばれていること。
  await expect(page.getByTestId('s14-dir-fwd')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('s14-dir-rev')).toHaveAttribute('aria-pressed', 'false')

  await page.getByTestId('s14-select-route_r2').click()
  await page.getByTestId('s14-dir-rev').click()
  await expect(page.getByTestId('s14-dir-rev')).toHaveAttribute('aria-pressed', 'true')
  await page.getByTestId('s14-proceed').click()

  const calls = await page.evaluate(() => window.__thTriggerCalls ?? [])
  const sel = calls.find((c) => c.trigger === 'ui.route_select')
  expect(sel, 'この経路で進むが ui.route_select を送っていない').toBeTruthy()
  expect(sel.argJson.id).toBe('route_r2')
  expect(sel.argJson.reverse, '逆再生 (reverse:true) が送られていない').toBe(true)
})

test('S-14 reverse toggle: reverse then forward sends reverse:false', async ({ page }) => {
  await gotoScreenWithRouteCatalog(page, 'S14', { mode: 'REPLAY', state: 'ROUTE_SEL' }, ROUTES)
  await page.locator('#s14').waitFor()

  await page.getByTestId('s14-select-route_r1').click()
  await page.getByTestId('s14-dir-rev').click()
  await page.getByTestId('s14-dir-fwd').click()
  await expect(page.getByTestId('s14-dir-fwd')).toHaveAttribute('aria-pressed', 'true')
  await page.getByTestId('s14-proceed').click()

  const calls = await page.evaluate(() => window.__thTriggerCalls ?? [])
  const sel = calls.find((c) => c.trigger === 'ui.route_select')
  expect(sel, 'この経路で進むが ui.route_select を送っていない').toBeTruthy()
  expect(sel.argJson.id).toBe('route_r1')
  expect(sel.argJson.reverse, '押し戻した順再生 (reverse:false) が送られていない').toBe(false)
})

test('S-14 reverse toggle buttons are disabled while stale', async ({ page }) => {
  await gotoScreenWithRouteCatalog(page, 'S14', { mode: 'REPLAY', state: 'ROUTE_SEL' }, ROUTES)
  await page.locator('#s14').waitFor()
  await setTestStale(page, true)
  await expect(page.getByTestId('s14-dir-fwd')).toBeDisabled()
  await expect(page.getByTestId('s14-dir-rev')).toBeDisabled()
})

test('S-14 shows empty message and disables proceed when no routes', async ({ page }) => {
  await gotoScreenWithRouteCatalog(page, 'S14', { mode: 'REPLAY', state: 'ROUTE_SEL' }, [])
  await page.locator('#s14').waitFor()

  await expect(page.getByTestId('s14-empty')).toBeVisible()
  await expect(page.getByTestId('s14-proceed')).toHaveAttribute('aria-disabled', 'true')
  await page.getByTestId('s14-proceed').click({ force: true })
  await expect(page.getByTestId('s14-proceed-reason')).toContainText('記録した経路がありません')
  const calls = await page.evaluate(() => window.__thTriggerCalls ?? [])
  expect(calls.filter((c) => c.trigger === 'ui.route_select')).toHaveLength(0)
})

test('#80 経路が1件だけなら初めから選ばれ、そのまま進むと正しい id を送る', async ({ page }) => {
  await gotoScreenWithRouteCatalog(page, 'S14', { mode: 'REPLAY', state: 'ROUTE_SEL' }, [ROUTES[0]])
  await page.locator('#s14').waitFor()
  await expect(page.getByTestId('s14-select-route_r1')).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByTestId('s14-proceed')).not.toHaveAttribute('aria-disabled', 'true')
  await page.getByTestId('s14-proceed').click()
  const calls = await page.evaluate(() => window.__thTriggerCalls ?? [])
  const sel = calls.find((c) => c.trigger === 'ui.route_select')
  expect(sel?.argJson?.id).toBe('route_r1')
})

test('#80 経路が2件で選んでいなければ理由が出て何も送らない', async ({ page }) => {
  await gotoScreenWithRouteCatalog(page, 'S14', { mode: 'REPLAY', state: 'ROUTE_SEL' }, ROUTES)
  await page.locator('#s14').waitFor()
  await expect(page.getByTestId('s14-select-route_r1')).toHaveAttribute('aria-checked', 'false')
  await expect(page.getByTestId('s14-proceed')).toHaveAttribute('aria-disabled', 'true')
  await page.getByTestId('s14-proceed').click({ force: true })
  await expect(page.getByTestId('s14-proceed-reason')).toContainText('経路を選んでください')
  const calls = await page.evaluate(() => window.__thTriggerCalls ?? [])
  expect(calls.filter((c) => c.trigger === 'ui.route_select')).toHaveLength(0)
})

// 画面の削除を通さず、一覧（/route/catalog）がほかの端末の削除で 2 件 → 1 件に変わり、
// 選んでいた経路が消えたとき、残りの 1 件が選ばれてその id が送られる。
test('#80 ほかの端末の削除で選んでいた経路が消えたら残りが選ばれ、その id を送る', async ({ page }) => {
  await gotoScreenWithRouteCatalog(page, 'S14', { mode: 'REPLAY', state: 'ROUTE_SEL' }, ROUTES)
  await page.locator('#s14').waitFor()
  await page.getByTestId('s14-select-route_r2').click()
  await expect(page.getByTestId('s14-select-route_r2')).toHaveAttribute('aria-checked', 'true')
  // ほかの端末が route_r2 を消したことにする（一覧の差し替えだけ。画面の削除操作は通さない）
  await page.evaluate((r) => window.__thSetTestRouteCatalog(r), [ROUTES[0]])
  await expect(page.locator('[data-testid^="s14-select-route_"]')).toHaveCount(1)
  await expect(page.getByTestId('s14-select-route_r1')).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByTestId('s14-proceed')).not.toHaveAttribute('aria-disabled', 'true')
  await page.getByTestId('s14-proceed').click()
  const calls = await page.evaluate(() => window.__thTriggerCalls ?? [])
  const sel = calls.find((c) => c.trigger === 'ui.route_select')
  expect(sel?.argJson?.id).toBe('route_r1')
})
