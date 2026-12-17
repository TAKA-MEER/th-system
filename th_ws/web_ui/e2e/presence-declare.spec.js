// #51 (Spec-safety.md §6.2.2): 開き直した画面は、機体のいまのモードを
// 受け取るまで画面を機体へ申告しない（ui.screen も /ui/active_screen も）。
// 受け取ったらそのモードの画面だけを申告する。触れたら次の周期を待たずに
// すぐ 1 回送り、裏のタブは interacting:false にする。
import { test, expect } from '@playwright/test'
import { gotoReopen, setTestState } from './helpers.js'

const uiScreenCalls = (page) => page.evaluate(
  () => (window.__thTriggerCalls ?? []).filter((c) => c.trigger === 'ui.screen'))
const publishes = (page) => page.evaluate(
  () => window.__thActiveScreenPublishes ?? [])

async function recordPublishesAcrossNavigations(page) {
  const recorded = []
  await page.exposeFunction('__thRecordActiveScreenPublish', (msg) => { recorded.push(msg) })
  await page.addInitScript(() => {
    const arr = []
    const originalPush = arr.push.bind(arr)
    arr.push = (...items) => {
      for (const item of items) window.__thRecordActiveScreenPublish(item)
      return originalPush(...items)
    }
    Object.defineProperty(window, '__thActiveScreenPublishes', {
      configurable: true,
      get: () => arr,
      set: (value) => {
        if (value === arr) return
        arr.length = 0
        if (Array.isArray(value)) {
          for (const item of value) arr.push(item)
        }
      },
    })
  })
  return recorded
}

test('#51: モードを受け取る前は申告せず、受け取ったら S-11 だけを申告する', async ({ page }) => {
  await gotoReopen(page, { mode: null })
  await expect(page.locator('#s00')).toBeVisible()

  // 2Hz の周期を 1 回以上またいでも、何も送らない。
  await page.waitForTimeout(700)
  expect(await publishes(page)).toEqual([])
  expect(await uiScreenCalls(page)).toEqual([])

  await setTestState(page, { mode: 'MANUAL', state: 'RUN' })
  await expect(page.locator('#s11')).toBeVisible()
  await page.waitForFunction(() => (window.__thActiveScreenPublishes ?? []).length > 0)
  await page.waitForFunction(() => (window.__thTriggerCalls ?? []).some((c) => c.trigger === 'ui.screen'))

  const pubs = await publishes(page)
  expect(pubs.length).toBeGreaterThan(0)
  for (const m of pubs) expect(m.screen_id).toBe('S-11')
  const calls = await uiScreenCalls(page)
  expect(calls.length).toBeGreaterThan(0)
  for (const c of calls) expect(c.argJson).toEqual({ screen_id: 'S-11' })
  expect(pubs.some((m) => m.screen_id === 'S-00')).toBe(false)
  expect(calls.some((c) => c.argJson.screen_id === 'S-00')).toBe(false)
})

test('#51: mode が INIT なら S-00 を申告する', async ({ page }) => {
  await gotoReopen(page, { mode: 'INIT', state: 'CHECK' })
  await expect(page.locator('#s00')).toBeVisible()
  await page.waitForFunction(() => (window.__thActiveScreenPublishes ?? []).length > 0)
  await page.waitForFunction(() => (window.__thTriggerCalls ?? []).some((c) => c.trigger === 'ui.screen'))

  const pubs = await publishes(page)
  expect(pubs.length).toBeGreaterThan(0)
  for (const m of pubs) expect(m.screen_id).toBe('S-00')
  const calls = await uiScreenCalls(page)
  expect(calls.length).toBeGreaterThan(0)
  for (const c of calls) expect(c.argJson).toEqual({ screen_id: 'S-00' })
})

test('#51: 触れたら次の周期を待たずにすぐ 1 回増やし、200ms に 1 回までに抑える', async ({ page }) => {
  await page.clock.install()
  await gotoReopen(page, { mode: 'MANUAL', state: 'RUN' })
  await expect(page.locator('#s11')).toBeVisible()
  await page.waitForFunction(() => (window.__thActiveScreenPublishes ?? []).length > 0)
  const before = (await publishes(page)).length

  // fake clock で 2Hz の周期は進めないので、増えた分は即時送信だけ。
  await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })))
  expect((await publishes(page)).length).toBe(before + 1)

  // すぐにもう 1 回触れても 200ms 以内は増やさない。
  await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })))
  expect((await publishes(page)).length).toBe(before + 1)

  await page.clock.fastForward(210)
  await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })))
  expect((await publishes(page)).length).toBe(before + 2)
})

test('#51: 裏のタブ（visibilityState を hidden に差し替え）では interacting:false', async ({ page }) => {
  await gotoReopen(page, { mode: 'MANUAL', state: 'RUN' })
  await expect(page.locator('#s11')).toBeVisible()
  await page.waitForFunction(() => (window.__thActiveScreenPublishes ?? []).length > 0)
  expect((await publishes(page)).at(-1).interacting).toBe(true)

  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'hidden',
    })
  })
  await page.waitForFunction(() => {
    const arr = window.__thActiveScreenPublishes ?? []
    return arr.length > 0 && arr[arr.length - 1].interacting === false
  })
  expect((await publishes(page)).at(-1).interacting).toBe(false)
})

test('#51: hidden への切り替えでは即時送信せず、visible に戻すとすぐ 1 件増やす', async ({ page }) => {
  await page.clock.install()
  await gotoReopen(page, { mode: 'MANUAL', state: 'RUN' })
  await expect(page.locator('#s11')).toBeVisible()
  await page.waitForFunction(() => (window.__thActiveScreenPublishes ?? []).length > 0)
  const before = (await publishes(page)).length

  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'hidden',
    })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  expect((await publishes(page)).length).toBe(before)

  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  expect((await publishes(page)).length).toBe(before + 1)
})

test('#51: 読み込み直しの前後で interacting:false を送らない', async ({ page }) => {
  const recorded = await recordPublishesAcrossNavigations(page)
  await page.clock.install()
  await gotoReopen(page, { mode: 'MANUAL', state: 'RUN' })
  await expect(page.locator('#s11')).toBeVisible()
  await page.waitForFunction(() => (window.__thActiveScreenPublishes ?? []).length > 0)

  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'hidden',
    })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  expect(recorded.filter((m) => m.interacting === false)).toEqual([])
  const beforeReload = recorded.length

  await page.reload()
  await expect(page.locator('#s11')).toBeVisible()
  await page.waitForFunction(() => (window.__thActiveScreenPublishes ?? []).length > 0)
  await expect.poll(() => recorded.length).toBeGreaterThan(beforeReload)
  expect(recorded.filter((m) => m.interacting === false)).toEqual([])
  for (const m of recorded) expect(m.screen_id).toBe('S-11')
})

test('#51: 同じ画面のままモードだけ変わっても ui.screen を送り直さない', async ({ page }) => {
  await page.clock.install()
  await gotoReopen(page, { mode: 'PANEL_NAV', state: 'NAV' })
  await expect(page.locator('#s21')).toBeVisible()
  await page.waitForFunction(() => (window.__thActiveScreenPublishes ?? []).length > 0)
  await page.waitForFunction(() => (window.__thTriggerCalls ?? []).some((c) => c.trigger === 'ui.screen'))
  const beforeCalls = (await uiScreenCalls(page)).length
  const beforePubs = (await publishes(page)).length

  await setTestState(page, { mode: 'SUMMON', state: 'POINT', tracker_enabled: true })
  await expect(page.locator('[data-testid="s21-summon-band"]')).toBeVisible()

  expect((await uiScreenCalls(page)).length).toBe(beforeCalls)
  expect((await publishes(page)).length).toBe(beforePubs)
})
