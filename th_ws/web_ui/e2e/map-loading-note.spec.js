// #81: 地図を開く待ちの共通表示（LoadingNote）。
// 段（/slam_control/open_stage）・経過秒（段が変わっても数え直さない）・
// 終わったら消えること・古い状態（stale）で回る印が止まることを、
// S-14（地図の上）/ S-20 / S-21（入口）で確かめる。
import { test, expect } from '@playwright/test'
import {
  gotoScreenWithOnsite, gotoScreenWithRouteRobot, setTestState, setTestStale,
} from './helpers.js'

const ROUTES = [{ id: 'r1', name: '経路1', length_m: 5, point_count: 10 }]
const PREVIEW = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }]
const IDLE = { mode: 'IDLE', state: 'NONE' }
const PREP = { mode: 'PREP', state: 'MAPPING', tracker_enabled: true }
const TARGETS = { candidates: [], selected_index: -1, confidence: 0, is_lost: true, lost_reason: 'no_data' }
const venueStatus = (mode) => ({ slot: 'VENUE', session_id: 'venue', mode, dirty: false, instance_id: 'abc' })

const setOpenStage = (page, v) => page.evaluate((s) => window.__thSetTestOpenStage(s), v)
const elapsedSec = async (page, testId) => {
  const text = await page.getByTestId(`${testId}-elapsed`).innerText()
  return Number.parseInt(text, 10)
}

test('S-14: restarting→loading で文が変わっても秒数は数え直さず、終わったら消える', async ({ page }) => {
  await gotoScreenWithRouteRobot(page, 'S14',
    { mode: 'REPLAY', state: 'LOCALIZE' },
    {
      routes: ROUTES, preview: PREVIEW,
      status: { localize_quality: 'searching' }, openStage: 'restarting',
    })
  await page.locator('#s14').waitFor()
  const overlay = page.getByTestId('s14-map-overlay')
  await expect(overlay).toBeVisible()
  await expect(overlay).toContainText('準備しています')
  await expect(page.getByTestId('s14-map-overlay-elapsed')).toContainText('0 秒')

  await page.waitForTimeout(1200)
  const before = await elapsedSec(page, 's14-map-overlay')
  expect(before).toBeGreaterThanOrEqual(1)

  // 段が loading に変わる: 文は変わるが秒数は数え直さない
  await setOpenStage(page, 'loading')
  await expect(overlay).toContainText('地図を読み込んでいます')
  const after = await elapsedSec(page, 's14-map-overlay')
  expect(after).toBeGreaterThanOrEqual(before)

  // 読み込み完了（READY + high）で消える
  await setOpenStage(page, '')
  await page.evaluate(() => window.__thSetTestRouteStatus({ localize_quality: 'high' }))
  await setTestState(page, { state: 'READY' })
  await expect(overlay).toHaveCount(0)
})

test('S-21: 入口で段の文と経過秒が出て、開いたら消える', async ({ page }) => {
  await page.addInitScript((s) => { window.__thTestMapSession = s }, venueStatus('UNLOADED'))
  await gotoScreenWithOnsite(page, 'S21', IDLE, { pins: [], targets: TARGETS, openStage: 'restarting' })
  await page.locator('#s21').waitFor()
  await page.evaluate(() => {
    let resolve
    const p = new Promise((r) => { resolve = r })
    window.__h7_deferred = { open: { p, resolve } }
    window.__thTestOpenVenueMap = () => p
  })
  await page.getByTestId('s21-map-gate-open').click()
  const busy = page.getByTestId('s21-map-gate-busy')
  await expect(busy).toBeVisible()
  await expect(busy).toContainText('準備しています')
  await expect(page.getByTestId('s21-map-gate-busy-elapsed')).toContainText('0 秒')
  await expect(busy.locator('.loading-spinner')).toBeVisible()

  await setOpenStage(page, 'loading')
  await expect(busy).toContainText('地図を読み込んでいます')

  await page.evaluate(() => window.__h7_deferred.open.resolve({ success: true, message: '' }))
  await page.evaluate((m) => window.__thSetTestMapSession(m), venueStatus('LOCALIZING'))
  await expect(page.getByTestId('s21-map')).toBeVisible()
  await expect(busy).toHaveCount(0)
})

test('S-20: 入口で段の文と経過秒が出て、古い状態では回る印が止まる', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', PREP,
    { pins: [], targets: TARGETS, mappingActive: false, openStage: 'loading' })
  await page.locator('#s20').waitFor()
  await page.evaluate(() => {
    let resolve
    const p = new Promise((r) => { resolve = r })
    window.__h7_deferred = { set: { p, resolve } }
    window.__thTestServices = { '/slam_control/set_mapping': () => p }
  })
  await page.getByTestId('s20-map-gate-start').click()
  const busy = page.getByTestId('s20-map-gate-busy')
  await expect(busy).toBeVisible()
  await expect(busy).toContainText('地図を読み込んでいます')
  await expect(page.getByTestId('s20-map-gate-busy-elapsed')).toContainText('0 秒')
  await expect(busy).not.toHaveClass(/is-stale/)

  await setTestStale(page, true)
  await expect(busy).toHaveClass(/is-stale/)

  await page.evaluate(() => window.__h7_deferred.set.resolve({ success: true, message: '' }))
  await expect(busy).toHaveCount(0)
})

// 画面を開いてしばらくしてから読み込みが始まっても、秒数は読み込みの始まりから数える
// （画面を開いた時刻から数えると、いきなり何十秒と出る）。2 回目の読み込みも 0 から。
test('S-14: 秒数は画面を開いた時刻でなく、読み込みが始まった時刻から数える', async ({ page }) => {
  await gotoScreenWithRouteRobot(page, 'S14',
    { mode: 'REPLAY', state: 'READY' },
    { routes: ROUTES, preview: PREVIEW, status: { localize_quality: 'high' } })
  await page.locator('#s14').waitFor()
  const overlay = page.getByTestId('s14-map-overlay')
  for (let i = 0; i < 2; i += 1) {
    await page.waitForTimeout(3000)
    await page.evaluate(() => window.__thSetTestRouteStatus({ localize_quality: 'searching' }))
    await setTestState(page, { state: 'LOCALIZE' })
    await expect(overlay).toBeVisible()
    // 出た直後はどちらでも 0 秒なので、次に数字が進むまで待ってから読む
    await page.waitForTimeout(1200)
    expect(await elapsedSec(page, 's14-map-overlay')).toBeLessThanOrEqual(2)
    await page.evaluate(() => window.__thSetTestRouteStatus({ localize_quality: 'high' }))
    await setTestState(page, { state: 'READY' })
    await expect(overlay).toHaveCount(0)
  }
})
