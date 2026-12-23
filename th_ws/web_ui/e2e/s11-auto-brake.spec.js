// 1b-15 SG-B10: S-11 の自動ブレーキ切替（ロックの2回押し）・OFF 中の接近警告。
//
// 「ボタンがある」ではなく「押すと機体へ要求が送られる」ことを見る
// （s11-stop-sends-ui-stop.spec.js と同じ理由。DetailedDesign-wp3.md §11 c6）。
// 送信は ros/useSetFlag.js の本番の経路（TEST_MODE の記録先 window.__thSetFlagCalls）。
import { test, expect } from '@playwright/test'
import { gotoScreenWithLimiter, stubStopDistance } from './helpers.js'

const LIMITER_PASS = {
  alive: true, action: 'PASS', nearest_obstacle_m: 5.0, source_class: 'MANUAL',
  applied_limit_mps: 1.0, approach_warning: false,
}

async function stubAccepted(page) {
  await page.addInitScript(() => {
    window.__thTestSetFlag = { auto_brake: () => ({ accepted: true, reject_reason_key: '' }) }
  })
}

async function flagCalls(page) {
  return page.evaluate(() => window.__thSetFlagCalls ?? [])
}

test('OFF -> ON sends the request without a confirmation', async ({ page }) => {
  await stubAccepted(page)
  await gotoScreenWithLimiter(page, 'S11',
    { mode: 'MANUAL', state: 'PAUSE', zone: 'OUT', auto_brake: false }, LIMITER_PASS)
  await page.locator('#s11').waitFor()
  await expect(page.getByTestId('s11-auto-brake')).toHaveText('OFF')

  // OFF の間は「入」をすぐ押せる（切り替え「切│入」）
  await page.getByTestId('s11-auto-brake-on').click()
  const calls = await flagCalls(page)
  expect(calls.map((c) => [c.flag, c.value])).toEqual([['auto_brake', true]])
})

test('ON -> OFF: ロック2回（黄→「切│入」）＋「切」で送る', async ({ page }) => {
  await stubAccepted(page)
  await gotoScreenWithLimiter(page, 'S11',
    { mode: 'MANUAL', state: 'PAUSE', zone: 'IN', auto_brake: true }, LIMITER_PASS)
  await page.locator('#s11').waitFor()
  await expect(page.getByTestId('s11-auto-brake')).toHaveText('ON')

  await page.getByTestId('s11-auto-brake-toggle').click()

  await expect(page.getByTestId('s11-auto-brake-toggle')).toContainText('もう一度押すと外す')
  expect(await flagCalls(page), '1回目では要求を送ってはいけない').toEqual([])
  await page.getByTestId('s11-auto-brake-toggle').click()
  // 2回目でロックが外れ「切│入」が出る。まだ送らない。
  await expect(page.getByTestId('s11-auto-brake-off')).toBeVisible()
  expect(await flagCalls(page), 'ロックが外れただけでは要求を送ってはいけない').toEqual([])
  await page.getByTestId('s11-auto-brake-off').click()
  const calls = await flagCalls(page)
  expect(calls.map((c) => [c.flag, c.value])).toEqual([['auto_brake', false]])
})

test('ON -> OFF: 押さなければ何も送らない', async ({ page }) => {
  await stubAccepted(page)
  await gotoScreenWithLimiter(page, 'S11',
    { mode: 'MANUAL', state: 'PAUSE', zone: 'IN', auto_brake: true }, LIMITER_PASS)
  await page.locator('#s11').waitFor()
  await page.getByTestId('s11-auto-brake-toggle').click()
  await expect(page.getByTestId('s11-auto-brake-toggle')).toContainText('もう一度押すと外す')
  // 押さなければロックは約3秒で戻り、何も送らない。
  await page.waitForTimeout(3200)
  await expect(page.getByTestId('s11-auto-brake-toggle')).not.toContainText('もう一度押すと外す')
  expect(await flagCalls(page)).toEqual([])
  await expect(page.getByTestId('s11-auto-brake')).toHaveText('ON')
})

test('a request rejected by the vehicle shows the reason and the display stays', async ({ page }) => {
  await page.addInitScript(() => {
    window.__thTestSetFlag = {
      auto_brake: () => ({ accepted: false, reject_reason_key: 'auto_brake_locked' }),
    }
  })
  await gotoScreenWithLimiter(page, 'S11',
    { mode: 'MANUAL', state: 'PAUSE', zone: 'OUT', auto_brake: false }, LIMITER_PASS)
  await page.locator('#s11').waitFor()
  await page.getByTestId('s11-auto-brake-on').click()
  await expect(page.getByTestId('s11-auto-brake-error')).toContainText('切り替えられません')
  await expect(page.getByTestId('s11-auto-brake')).toHaveText('OFF')
})

// 近い物は機体のまわりの図の縁と距離で示す（D137。左上の文は廃止）。
// 根拠は /scan_filtered で、自動ブレーキの入・切には依らない。
const scanAt = (distFromCenterM) => ({
  angle_min: 0, angle_increment: 0.01, range_min: 0.1, range_max: 12, ranges: [distFromCenterM],
})

async function gotoWithScan(page, brake, scan) {
  await stubStopDistance(page)
  await page.addInitScript((v) => { window.__thTestScan = v }, scan)
  await gotoScreenWithLimiter(page, 'S11',
    { mode: 'MANUAL', state: 'RUN', zone: 'OUT', auto_brake: brake }, LIMITER_PASS)
  await page.locator('#s11').waitFor()
}

test('near object is shown while OFF', async ({ page }) => {
  await gotoWithScan(page, false, scanAt(0.775))
  await expect(page.getByTestId('surround-dist-front')).toHaveText('50 cm')
  await expect(page.getByTestId('surround-edge-front')).toHaveCount(1)
  await expect(page.getByTestId('s11-auto-brake-off-hint')).toBeVisible()
  // OFF 中は action が PASS のままでも「障害物なし」と出さない。
  await expect(page.locator('#s11')).not.toContainText('障害物なし')
})

test('near object is shown while ON too', async ({ page }) => {
  await gotoWithScan(page, true, scanAt(0.625))
  await expect(page.getByTestId('surround-dist-front')).toHaveText('35 cm')
  await expect(page.getByTestId('s11-auto-brake-off-hint')).toHaveCount(0)
})

test('no near object: no edge and no distance', async ({ page }) => {
  await gotoWithScan(page, false, scanAt(3))
  await expect(page.getByTestId('surround-slow-ring')).toBeVisible()
  await expect(page.getByTestId('surround-near-edges')).toHaveCount(0)
  await expect(page.getByTestId('surround-dist-front')).toHaveCount(0)
  await expect(page.getByTestId('s11-auto-brake-off-hint')).toBeVisible()
})
