// e2e/target-ghost.spec.js — 見失った対象の「最後に見えた位置」（Spec-webui.md §3.5。D135）。
// /person/targets と /odom（TEST_MODE の種）→ AppShell → 帯とレーダー、の本番の経路。
// 変異: 直しを外す／回転の向きを逆／途絶えても残す／選び直しても残す／レーダーの文を残す。
import { test, expect } from '@playwright/test'
import { gotoScreen } from './helpers.js'
import { radarToSvg } from '../src/parts/radarGeometry.js'

const SEEN = { candidates: [{ x: 1.5, y: 0 }], selected_index: 0, confidence: 0.9, is_lost: false, lost_reason: '' }
const LOST = { candidates: [], selected_index: -1, confidence: 0, is_lost: true, lost_reason: 'tracker_lost' }
const targets = (page, v) => page.evaluate((x) => window.__thSetTestPersonTargets(x), v)
const ghost = (page) => page.getByTestId('radar-ghost')

// 機体基準 (x 前, y 左) の位置に丸があること
async function ghostAt(page, x, y) {
  const [gx, gy] = radarToSvg(x, y)
  await expect.poll(async () => [
    Math.round(Number(await ghost(page).getAttribute('cx'))),
    Math.round(Number(await ghost(page).getAttribute('cy'))),
  ]).toEqual([Math.round(gx), Math.round(gy)])
}

// /odom は途絶えると丸が消えるので、流し続ける
async function startOdom(page) {
  await page.evaluate(() => {
    window.__odom = { x: 0, y: 0, yaw: 0 }
    window.__odomTimer = setInterval(() => window.__thSetTestOdomPose({ ...window.__odom }), 100)
  })
  await page.waitForTimeout(250)
}
const moveOdom = (page, pose) => page.evaluate((p) => { window.__odom = p }, pose)

async function lose(page) {
  await gotoScreen(page, 'S10', { mode: 'FOLLOW', state: 'PAUSE', tracker_enabled: true, auto_brake: true })
  await page.locator('[data-testid="radar"]').waitFor()
  await startOdom(page)
  await targets(page, SEEN)
  await expect(page.getByTestId('radar-cand-0')).toBeVisible()
  await expect(ghost(page)).toHaveCount(0)
  await targets(page, LOST)
}

test('見失ったら帯に 1 か所だけ出し、レーダーには文ではなく点線の丸を残す', async ({ page }) => {
  await lose(page)
  await expect(page.locator('[data-testid="band-item"][data-key="target_lost"]'))
    .toContainText('立ってほしい位置に立つ・候補を押して選び直す')
  await expect(page.locator('#app').getByText('対象を見失', { exact: false })).toHaveCount(1)
  await ghostAt(page, 1.5, 0)
})

test('機体が前に進んだ分・回った分を直す', async ({ page }) => {
  await lose(page)
  await moveOdom(page, { x: 0.2, y: 0, yaw: 0 })
  await ghostAt(page, 1.3, 0)
  // 左へ 90 度回ると、前にいた人は右に来る
  await moveOdom(page, { x: 0.2, y: 0, yaw: 0.4 })
  await page.waitForTimeout(200)
  await moveOdom(page, { x: 0.2, y: 0, yaw: 0.8 })
  await page.waitForTimeout(200)
  await moveOdom(page, { x: 0.2, y: 0, yaw: 1.2 })
  await page.waitForTimeout(200)
  await moveOdom(page, { x: 0.2, y: 0, yaw: Math.PI / 2 })
  await ghostAt(page, 0, -1.3)
})

test('位置の更新が途絶えたら消す', async ({ page }) => {
  await lose(page)
  await expect(ghost(page)).toBeVisible()
  await page.evaluate(() => clearInterval(window.__odomTimer))
  await expect(ghost(page)).toHaveCount(0, { timeout: 3000 })
})

test('選び直したら消える', async ({ page }) => {
  await lose(page)
  await expect(ghost(page)).toBeVisible()
  await targets(page, SEEN)
  await expect(ghost(page)).toHaveCount(0)
  await expect(page.locator('[data-testid="band-item"][data-key="target_lost"]')).toHaveCount(0)
})
