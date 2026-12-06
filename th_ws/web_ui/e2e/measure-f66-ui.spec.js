// 2026-12-07（F-66）: S-21 の「測定機能へ」「カメラ」は盤前以外でも使える。
// Spec-webui §3.11／Spec-onsite §7.2。偽 rosbridge の流儀。
import { test, expect } from '@playwright/test'
import {
  gotoScreenWithOnsite, setTestState, setTestFault, stubTrigger,
} from './helpers.js'

function pin(id, name, kind, x, y, yawDeg = 90) {
  const rad = (yawDeg * Math.PI) / 180
  return {
    id, name, kind, registered_at: '',
    pose: {
      position: { x, y, z: 0 },
      orientation: { x: 0, y: 0, z: Math.sin(rad / 2), w: Math.cos(rad / 2) },
    },
  }
}
const PINS = [
  pin('p1', '盤 A-1', 'PANEL', 86, 88, 92),
  pin('p3', '待機場所', 'HOME', 70, 190, 274),
]
const TARGETS = {
  candidates: [{ x: 1.2, y: 0.4 }],
  selected_index: 0,
  confidence: 0.87,
  is_lost: false,
  lost_reason: '',
}
const PARAMS = {
  get: { effective: { measure_ui_port: 18091, camera_ui_url: 'http://192.168.5.129/' }, pending: {} },
}

async function triggers(page) {
  return page.evaluate(() => window.__thTriggerCalls ?? [])
}

async function goto21(page, state, extra = {}) {
  const seed = {
    mode: 'IDLE', state: 'NONE', tracker_enabled: true, ...state,
  }
  await gotoScreenWithOnsite(page, 'S21', seed, {
    pins: PINS, targets: TARGETS, pose: { x: 0, y: 0, yaw: 0 },
    paramsStubs: PARAMS, ...extra,
  })
  await page.locator('#s21').waitFor()
}

async function stubWindowOpen(page) {
  await page.addInitScript(() => {
    window.__thOpened = []
    window.open = (url, target, features) => {
      window.__thOpened.push({ url, target, features })
      return null
    }
  })
}

// ── a. 「測定機能へ」の押せる／押せない（状態ごと）──
for (const [mode, state] of [
  ['AT_HOME', 'IDLE_H'], ['AT_HOME', 'PAUSE'],
  ['PANEL_NAV', 'PAUSE'], ['SUMMON', 'PAUSE'], ['HOME_NAV', 'PAUSE'],
  ['AT_PANEL', 'IDLE_P'],
]) {
  test(`a: ${mode}/${state} では「測定機能へ」が押せる`, async ({ page }) => {
    await goto21(page, { mode, state, working: false })
    await expect(page.locator('[data-testid="s21-measure"]')).toBeEnabled()
  })
}

for (const [mode, state] of [
  ['PANEL_NAV', 'NAV'], ['PANEL_NAV', 'ALIGN'], ['PANEL_NAV', 'BLOCKED'],
  ['SUMMON', 'NAV'], ['SUMMON', 'BLOCKED'], ['HOME_NAV', 'NAV'],
  ['SUMMON', 'POINT'], ['SUMMON', 'WAIT_CLEAR'],
  ['AT_PANEL', 'PAUSE'],
]) {
  test(`a: ${mode}/${state} では「測定機能へ」が押せない`, async ({ page }) => {
    await goto21(page, { mode, state, working: false })
    await expect(page.locator('[data-testid="s21-measure"]')).toBeDisabled()
  })
}

test('a: PANEL_NAV/NAV では理由（止めてから押してください）が出る', async ({ page }) => {
  await goto21(page, { mode: 'PANEL_NAV', state: 'NAV', working: false })
  const btn = page.locator('[data-testid="s21-measure"]')
  await expect(btn).toBeDisabled()
  await btn.click({ force: true })
  await expect(page.locator('[data-testid="s21-measure-reason"]'))
    .toContainText('止めてから押してください')
})

// ── b. 「カメラ」は S-21 ではいつでも押せる ──
for (const [mode, state] of [
  ['PANEL_NAV', 'NAV'], ['SUMMON', 'POINT'],
  ['AT_HOME', 'WORKING'], ['IDLE', 'NONE'],
]) {
  test(`b: ${mode}/${state} でも「カメラ」が押せて開く`, async ({ page }) => {
    await stubWindowOpen(page)
    await goto21(page, { mode, state, working: mode === 'AT_HOME' && state === 'WORKING' })
    const cam = page.locator('[data-testid="s21-camera-open"]')
    await expect(cam).toBeEnabled()
    await cam.click()
    const opened = await page.evaluate(() => window.__thOpened ?? [])
    expect(opened.map((o) => o.url)).toContain('http://192.168.5.129/')
  })
}

// ── c. AT_HOME/IDLE_H の「測定機能へ」→ ui.working、WORKING になって移る ──
test('c: AT_HOME/IDLE_H で「測定機能へ」は ui.working{on:true} を1回送り、AT_HOME/WORKING になってから measure_ui_port へ移る', async ({ page }) => {
  await stubTrigger(page, { 'ui.working': { accepted: true } })
  await goto21(page, { mode: 'AT_HOME', state: 'IDLE_H', working: false })

  const requests = []
  page.on('request', (r) => requests.push(r.url()))

  await page.locator('[data-testid="s21-measure"]').click()
  await expect.poll(async () => (await triggers(page)).filter((c) => c.trigger === 'ui.working')).toHaveLength(1)
  await page.waitForTimeout(300)
  expect(requests.filter((u) => u.includes(':18091'))).toHaveLength(0)

  const [req] = await Promise.all([
    page.waitForEvent('request', (r) => r.url().includes(':18091')),
    setTestState(page, { mode: 'AT_HOME', state: 'WORKING', working: true }),
  ])
  expect(req.url()).toBe('http://localhost:18091/')
})

// ── d. AT_HOME/WORKING の S-21: 「停止を解く」が見え、ADJUST では押せない ──
test('d: AT_HOME/WORKING では「停止を解く」が見え、AT_HOME/ADJUST では押せない', async ({ page }) => {
  await goto21(page, { mode: 'AT_HOME', state: 'WORKING', working: true })
  await expect(page.locator('[data-testid="s21-unstop"]')).toBeVisible()
  await expect(page.locator('[data-testid="s21-unstop"]')).toBeEnabled()
  await expect(page.locator('[data-testid="s21-measure"]')).toHaveCount(0)

  await goto21(page, { mode: 'AT_HOME', state: 'ADJUST', working: true })
  const unlock = page.locator('[data-testid="s21-unstop"]')
  await expect(unlock).toBeDisabled()
  await unlock.click({ force: true })
  await expect(page.locator('[data-testid="s21-unstop-reason"]'))
    .toContainText('測定機能が旋回中なので解けません')
})
