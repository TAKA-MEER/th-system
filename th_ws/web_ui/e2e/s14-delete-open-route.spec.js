// S-14 開いている経路の削除（#47 / SM-3.1.2-160）。
// - 終点の PAUSE（arrived）で開いている経路を消す: ui.route_close のあと
//   ROUTE_SEL になってから削除が 1 回。処理中は「進む」・「削除」が押せない。
// - 途中の PAUSE でも同じ。別の経路を消すときは ui.route_close を送らない。
// - ui.route_close が断られたら削除を呼ばず、理由を出す。
// - 1 回目が「使われています」で断られても呼び直して成功する。
// - ROUTE_SEL では従来どおり（route_close は送らない）。
import { test, expect } from '@playwright/test'
import { gotoScreenWithRoutePreview } from './helpers.js'

const ROUTES = [
  { id: 'route_r1', name: '経路A', length_m: 3.14, point_count: 12 },
  { id: 'route_r2', name: '経路B', length_m: 5.55, point_count: 21 },
]
const PREVIEW = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }]

async function openPaused(page, { arrived }) {
  await gotoScreenWithRoutePreview(page, 'S14',
    { mode: 'REPLAY', state: 'PAUSE' },
    {
      routes: ROUTES, preview: PREVIEW,
      status: {
        state: 'PAUSE', arrived, points: 6, target_index: 1,
        current: { id: 'route_r1', name: '経路A' },
      },
    })
  await page.locator('#s14').waitFor()
  // 一時停止中だけ、選択カードをもう一度出す。
  await page.getByTestId('s14-reselect').click()
  await expect(page.getByTestId('s14-select-card')).toBeVisible()
}

async function triggerCalls(page) {
  return page.evaluate(() => window.__thTriggerCalls ?? [])
}

async function deleteCalls(page) {
  return page.evaluate(() => window.__thRouteDeleteCalls ?? [])
}

async function routeCloseCalls(page) {
  return (await triggerCalls(page)).filter((c) => c.trigger === 'ui.route_close')
}

// 機体の代役: ui.route_close を受けたら delayMs 後に ROUTE_SEL へ遷る。
async function stubRouteCloseAccepts(page, delayMs) {
  await page.evaluate((delay) => {
    window.__thTestTrigger = {
      'ui.route_close': () => {
        setTimeout(() => window.__thSetTestState({ state: 'ROUTE_SEL' }), delay)
        return { accepted: true, reject_reason_key: null }
      },
    }
  }, delayMs)
}

async function armAndConfirmDelete(page, routeId) {
  await page.getByTestId(`s14-select-${routeId}`).click()
  const del = page.getByTestId('s14-delete')
  await del.click()
  await expect(del).toContainText('もう一度押すと削除')
  await del.click()
}

test('(a) 終点の PAUSE で開いている経路を消す: route_close の後に削除が 1 回', async ({ page }) => {
  await openPaused(page, { arrived: true })
  await stubRouteCloseAccepts(page, 1200)
  await page.evaluate(() => { window.__thTestDeleteRoute = { success: true, message: '' } })

  await armAndConfirmDelete(page, 'route_r1')

  // route_close は送られたが、ROUTE_SEL になる前は削除しない。処理中は押せない。
  await expect.poll(() => routeCloseCalls(page)).toHaveLength(1)
  expect(await deleteCalls(page), 'ROUTE_SEL を待たずに削除している').toEqual([])
  await expect(page.getByTestId('s14-delete')).toBeDisabled()
  await expect(page.getByTestId('s14-proceed')).toHaveAttribute('aria-disabled', 'true')

  await expect.poll(() => deleteCalls(page)).toEqual([{ id: 'route_r1' }])
  expect(await routeCloseCalls(page)).toHaveLength(1)

  // 成功のあとは一覧に留まり（メインメニューへ抜けない）、選択が外れる。
  await page.evaluate(() => window.__thSetTestRouteCatalog([
    { id: 'route_r2', name: '経路B', length_m: 5.55, point_count: 21 },
  ]))
  await expect(page.getByTestId('s14-select-route_r1')).toHaveCount(0)
  await expect(page.getByTestId('s14-select-card')).toBeVisible()
  // #80: 削除で 2→1 件になったら残りが自動で選ばれる
  await expect(page.getByTestId('s14-select-route_r2')).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByTestId('s14-delete')).toBeEnabled()
})

test('(b) 途中の PAUSE でも開いている経路の削除の前に route_close を送る', async ({ page }) => {
  await openPaused(page, { arrived: false })
  await stubRouteCloseAccepts(page, 300)
  await page.evaluate(() => { window.__thTestDeleteRoute = { success: true, message: '' } })

  await armAndConfirmDelete(page, 'route_r1')

  await expect.poll(() => deleteCalls(page)).toEqual([{ id: 'route_r1' }])
  expect(await routeCloseCalls(page)).toHaveLength(1)
  await expect(page.getByTestId('s14-select-card')).toBeVisible()
  await expect(page.getByTestId('s14-delete')).toBeDisabled()
})

test('(c) 別の経路を消すときは route_close を送らない', async ({ page }) => {
  await openPaused(page, { arrived: false })
  await page.evaluate(() => { window.__thTestDeleteRoute = { success: true, message: '' } })

  await armAndConfirmDelete(page, 'route_r2')

  await expect.poll(() => deleteCalls(page)).toEqual([{ id: 'route_r2' }])
  expect(await routeCloseCalls(page)).toEqual([])
})

test('(d) route_close が断られたら削除を呼ばず理由を出す', async ({ page }) => {
  await openPaused(page, { arrived: true })
  await page.evaluate(() => {
    window.__thTestTrigger = {
      'ui.route_close': () => ({ accepted: false, reject_reason_key: 'not_allowed' }),
    }
    window.__thTestDeleteRoute = { success: true, message: '' }
  })

  const started = Date.now()
  await armAndConfirmDelete(page, 'route_r1')

  await expect(page.getByTestId('s14-delete-msg')).toContainText('削除できませんでした')
  // 断られたら ROUTE_SEL の待ち（上限 3 秒）に入らず、すぐ理由を出す。
  expect(Date.now() - started, '拒否のあと待ちに入っている').toBeLessThan(2500)
  expect(await routeCloseCalls(page)).toHaveLength(1)
  expect(await deleteCalls(page)).toEqual([])
  await expect(page.getByTestId('s14-select-route_r1')).toBeVisible()
})

test('(e) 1 回目が使われていますで断られても呼び直して成功する', async ({ page }) => {
  await openPaused(page, { arrived: false })
  await stubRouteCloseAccepts(page, 100)
  await page.evaluate(() => {
    let n = 0
    window.__thTestDeleteRoute = () => {
      n += 1
      return n === 1
        ? { success: false, message: 'この経路は使われています（再生中・教示中）: route_r1' }
        : { success: true, message: '' }
    }
  })

  await armAndConfirmDelete(page, 'route_r1')

  await expect.poll(() => deleteCalls(page)).toEqual([{ id: 'route_r1' }, { id: 'route_r1' }])
  await expect(page.getByTestId('s14-delete-msg')).toHaveCount(0)
})

test('(f) ROUTE_SEL で消すときは従来どおり（route_close は送らない）', async ({ page }) => {
  await gotoScreenWithRoutePreview(page, 'S14',
    { mode: 'REPLAY', state: 'ROUTE_SEL' },
    {
      routes: ROUTES, preview: PREVIEW,
      status: { state: 'ROUTE_SEL', current: { id: 'route_r1', name: '経路A' } },
    })
  await page.locator('#s14').waitFor()
  await expect(page.getByTestId('s14-select-card')).toBeVisible()
  await page.evaluate(() => { window.__thTestDeleteRoute = { success: true, message: '' } })

  await armAndConfirmDelete(page, 'route_r1')

  await expect.poll(() => deleteCalls(page)).toEqual([{ id: 'route_r1' }])
  expect(await routeCloseCalls(page)).toEqual([])
})
