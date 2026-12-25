// e2e/depth-camera-lost.spec.js — デプスカメラの途絶（DC-6）。異常の窓・帯・S-00 の図。
import { test, expect } from '@playwright/test'
import { gotoWithState } from './helpers.js'

const ok = { ok: true, age_ms: 80, ignored: false, excluded: false }
const LINK = (depth_camera) => ({
  items: { esp32_feedback: ok, esp32_loopback: ok, lidar: { ...ok, points: 720, expected_points: 720 }, nodes: { ...ok, missing: [] } },
  timeout_ms: 3000, estop_hw: { seen: true, pressed: false }, depth_camera,
})
const seed = (page, d) => page.addInitScript((l) => { window.__thTestLinkStatus = l }, LINK(d))
const band = (page) => page.locator('[data-testid="band-item"][data-key="depth_camera_lost"]')

test('一時停止の窓が理由を言い、「確認」で閉じたら帯に残る', async ({ page }) => {
  await seed(page, { state: 'lost', age_ms: 4000 })
  await gotoWithState(page, { mode: 'FOLLOW', state: 'PAUSE', pause_reason: 'depth_camera_lost' })
  const win = page.locator('.win.fault.show')
  await expect(win).toContainText('デプスカメラの映像が途絶えたため一時停止しました')
  await expect(win).not.toContainText('操作端末')
  await expect(band(page)).toHaveCount(0)
  await page.screenshot({ path: 'test-results/depth-lost/window.png' })
  await win.getByRole('button', { name: '確認' }).click()
  await expect(win).toHaveCount(0)
  await expect(band(page)).toContainText('LiDAR だけで走ります')
  const calls = await page.evaluate(() => window.__thTriggerCalls ?? [])
  expect(calls.map((c) => c.trigger)).toContain('ui.resume_ack')
})

test('手動走行では帯だけで、戻ったら消える', async ({ page }) => {
  await seed(page, { state: 'lost', age_ms: 4000 })
  await gotoWithState(page, { mode: 'MANUAL', state: 'RUN' })
  await expect(band(page)).toBeVisible()
  await expect(page.locator('.win.fault.show')).toHaveCount(0)
  for (const [width, height, name] of [[1280, 720, 'landscape'], [960, 1280, 'portrait']]) {
    await page.setViewportSize({ width, height })
    const fit = await band(page).locator('.bi-name').evaluate((e) => e.scrollWidth <= e.clientWidth + 1)
    expect(fit, `${name}: 名前が切れた`).toBe(true)
    await page.screenshot({ path: `test-results/depth-lost/band-${name}.png` })
  }
  await page.evaluate((l) => window.__thSetTestLinkStatus(l), LINK({ state: 'ok', age_ms: 90 }))
  await expect(band(page)).toHaveCount(0)
})

test('S-00: つながったときだけ図に足し、途絶は × にしない', async ({ page }) => {
  await seed(page, null)
  await page.addInitScript(() => { window.__thTestState = { mode: 'INIT' }; window.__thTestScreen = 'S00' })
  await page.goto('/')
  const node = page.getByTestId('s00-node-depth')
  await expect(page.getByTestId('s00-node-cam')).toBeVisible()
  await expect(node).toHaveCount(0)
  await page.evaluate((l) => window.__thSetTestLinkStatus(l), LINK({ state: 'ok', age_ms: 90 }))
  await expect(node).toHaveAttribute('data-m', 'ok')
  // 隣の機器の箱と重ならない
  const box = async (k) => page.getByTestId(`s00-node-${k}`).locator('rect').first().boundingBox()
  const [ap, depth, cam] = [await box('ap'), await box('depth'), await box('cam')]
  expect(ap.y + ap.height).toBeLessThan(depth.y)
  expect(depth.x + depth.width).toBeLessThan(cam.x)
  await page.screenshot({ path: 'test-results/depth-lost/s00-ok.png' })
  await page.evaluate((l) => window.__thSetTestLinkStatus(l), LINK({ state: 'lost', age_ms: 4000 }))
  await expect(node).toHaveAttribute('data-m', 'none')
  await expect(node).toContainText('途絶えています')
  await expect(page.getByTestId('s00-edge-depth')).toHaveAttribute('data-dead', 'false')
  await expect(page.getByTestId('s00-fix')).toHaveCount(0)
  await page.screenshot({ path: 'test-results/depth-lost/s00-lost.png' })
})
