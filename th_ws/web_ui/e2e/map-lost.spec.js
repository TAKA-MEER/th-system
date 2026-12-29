// 位置推定が落ちて地図を失ったときの画面（Spec-webui.md §3.7・§3.10。SM-3.1.2-166・-167）。
// 値は機体の /map_session/status（window.__thTestMapSession で種をまく）。
import { test, expect } from '@playwright/test'
import { gotoScreenWithOnsite, setTestState, unlockOnsiteMap } from './helpers.js'

const session = (over = {}) => ({
  slot: 'VENUE', mode: 'MAPPING', dirty: false, instance_id: 'x',
  route_map_lost: false, venue_map_lost: false, ...over,
})
const setSession = (page, over) => page.evaluate((m) => window.__thSetTestMapSession(m), session(over))
const seedSession = (page, over) => page.addInitScript((m) => { window.__thTestMapSession = m }, session(over))
const triggers = (page) => page.evaluate(() => (window.__thTriggerCalls ?? []).map((c) => c.trigger ?? c.name ?? c))

const REPLAY_LOST = '位置が分からなくなりました。経路を選び直してください'
const VENUE_NAME = '地図の作成が途切れました。この地図は保存できません'
const VENUE_NEXT = '「終了」して入り直し、前回の続きから始めるか、新しく作る'

// ── S-14 教示再生 ───────────────────────────────────────────
async function openReplay(page, state, over) {
  await page.addInitScript(({ s }) => {
    window.__thTestState = s
    window.__thTestScreen = 'S14'
    window.__thTestRouteCatalog = [{ id: 'r1', name: 'r1', length_m: 5, point_count: 6 }]
    window.__thTestRouteStatus = {
      state: s.state, target_index: 1, points: 6, arrived: false, localize_quality: 'high',
      direction_decided: true, reverse: false, has_map: true,
    }
  }, { s: { mode: 'REPLAY', state } })
  await seedSession(page, over)
  await page.goto('/')
  await page.locator('#s14').waitFor()
}

for (const state of ['PAUSE', 'READY']) {
  test(`S-14 ${state}: 失っている間は再生できず、理由が出て、経路を選び直すが明滅する`, async ({ page }) => {
    await openReplay(page, state, { route_map_lost: true })
    const run = page.locator('#s14 [data-testid="stop-run-toggle-run"]')
    await expect(run).toBeDisabled()
    await page.locator('#s14 [data-testid="stop-run-toggle-run-why"]').click()
    await expect(page.locator('[data-testid="stop-run-toggle-run-reason"]')).toContainText(REPLAY_LOST)

    const global = page.locator('#s14 [data-testid="s14-localize-global"]')
    await expect(global).toHaveAttribute('aria-disabled', 'true')
    await global.click({ force: true })
    await expect(page.locator('[data-testid="s14-global-reason"]')).toContainText(REPLAY_LOST)

    await expect(page.locator('#s14 [data-testid="s14-dir-start"]')).toBeDisabled()
    await expect(page.locator('#s14 [data-testid="s14-dir-end"]')).toBeDisabled()

    const reselect = page.locator('#s14 [data-testid="s14-reselect"]')
    await expect(reselect).toHaveClass(/blink-slow/)
    await expect(reselect).not.toHaveAttribute('aria-disabled', 'true')
    await reselect.click()
    await expect(page.locator('#s14 [data-testid="s14-select-card"]')).toBeVisible()
    await expect(reselect).not.toHaveClass(/blink-slow/)
  })
}

test('S-14 LOCALIZE: 失っている間は「地図全体から探す」を押せない', async ({ page }) => {
  await openReplay(page, 'LOCALIZE', { route_map_lost: true })
  const global = page.locator('#s14 [data-testid="s14-localize-global"]')
  await expect(global).toHaveAttribute('aria-disabled', 'true')
  await global.click({ force: true })
  await expect(page.locator('[data-testid="s14-global-reason"]')).toContainText(REPLAY_LOST)
  expect(await triggers(page)).not.toContain('ui.localize_global')
})

test('S-14: 読み直せたら元どおり再生できる', async ({ page }) => {
  await openReplay(page, 'PAUSE', {})
  const run = page.locator('#s14 [data-testid="stop-run-toggle-run"]')
  const reselect = page.locator('#s14 [data-testid="s14-reselect"]')
  await expect(run).toBeEnabled()
  await expect(reselect).not.toHaveClass(/blink-slow/)
  await setSession(page, { route_map_lost: true })
  await expect(run).toBeDisabled()
  await setSession(page, { route_map_lost: false })
  await expect(run).toBeEnabled()
  await expect(reselect).not.toHaveClass(/blink-slow/)
})

test('S-14: 動きを減らす設定では明滅しない', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await openReplay(page, 'PAUSE', { route_map_lost: true })
  const reselect = page.locator('#s14 [data-testid="s14-reselect"]')
  await expect(reselect).toHaveClass(/blink-slow/)
  expect(await reselect.evaluate((el) => getComputedStyle(el).animationName)).toBe('none')
})

// ── S-20 試験準備 ───────────────────────────────────────────
const PIN = {
  id: 'p3', name: '待機場所', kind: 'HOME', registered_at: '',
  pose: { position: { x: 0, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
}
const PREP = { mode: 'PREP', state: 'MAPPING', tracker_enabled: true }

async function openPrep(page, over) {
  await seedSession(page, over)
  // __thTestReopen: 画面を mode から決める（「終了」→ 入り直しを実際の流れでたどる）
  await page.addInitScript(() => { window.__thTestReopen = true })
  await gotoScreenWithOnsite(page, 'S00', PREP, {
    pins: [PIN], pose: { x: 0, y: 0, yaw: 0 }, mappingActive: true,
  })
  await page.locator('#s20').waitFor()
}

const lostBand = (page) => page.locator('[data-testid="band-item"][data-key="venue_map_lost"]')

test('S-20: 失ったまま開く（読み込み直し・別の PC）と、帯と入口のカードが出て、続きから再開で戻れる', async ({ page }) => {
  await openPrep(page, { venue_map_lost: true })
  await expect(lostBand(page)).toContainText(VENUE_NAME)
  await expect(page.locator('#s20 [data-testid="s20-map-gate-start"]')).toBeVisible()
  await expect(page.locator('#s20 [data-testid="s20-reset-venue"]')).toBeVisible()

  await page.locator('#s20 [data-testid="s20-map-gate-start"]').click()
  await setSession(page, { venue_map_lost: false, dirty: true })
  await expect(page.locator('#s20 [data-testid="s20-register-band"]')).toBeVisible()
  await expect(lostBand(page)).toHaveCount(0)
})

test('S-20: 作っている最中に失うと、地図は出たまま帯が出て、保存と待機場所に戻るは理由つきで押せない', async ({ page }) => {
  await openPrep(page, {})
  await unlockOnsiteMap(page)
  await expect(page.locator('#s20 [data-testid="s20-register-band"]')).toBeVisible()
  await expect(lostBand(page)).toHaveCount(0)

  await setSession(page, { venue_map_lost: true })
  await expect(lostBand(page)).toContainText(VENUE_NAME)
  await expect(lostBand(page)).toContainText(VENUE_NEXT)
  await expect(page.locator('#s20 [data-testid="s20-register-band"]')).toBeVisible()
  for (const [button, reason] of [['s20-save', 's20-save-reason'], ['s20-return-home', 's20-return-home-reason']]) {
    const b = page.locator(`#s20 [data-testid="${button}"]`)
    await expect(b).toHaveAttribute('aria-disabled', 'true')
    await b.click({ force: true })
    await expect(page.locator(`[data-testid="${reason}"]`)).toContainText(VENUE_NAME)
  }
  const sent = await triggers(page)
  expect(sent).not.toContain('ui.save')
  expect(sent).not.toContain('ui.return_home')
})

test('S-20: 「終了」して入り直すと入口のカードが出る', async ({ page }) => {
  await openPrep(page, {})
  await unlockOnsiteMap(page)
  await setSession(page, { venue_map_lost: true })
  await setTestState(page, { mode: 'IDLE', state: 'NONE' })
  await expect(page.locator('#s20')).toHaveCount(0)
  await expect(lostBand(page)).toHaveCount(0)
  await setTestState(page, { mode: 'PREP', state: 'MAPPING' })
  await expect(page.locator('#s20 [data-testid="s20-map-gate-start"]')).toBeVisible()
  await expect(lostBand(page)).toContainText(VENUE_NAME)
})

for (const size of [{ width: 1366, height: 768 }, { width: 800, height: 1280 }]) {
  test(`S-20: 文字「特大」${size.width}×${size.height} でも帯の名前と理由がはみ出さない`, async ({ page }) => {
    await page.setViewportSize(size)
    await page.addInitScript(() => window.localStorage.setItem('th.fontScale', 'xlarge'))
    await openPrep(page, {})
    await unlockOnsiteMap(page)
    await setSession(page, { venue_map_lost: true })
    const inside = (loc) => loc.evaluate((el) => {
      const r = el.getBoundingClientRect()
      return r.left >= -0.5 && r.top >= -0.5 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5
        && el.scrollWidth <= el.clientWidth + 1
    })
    const name = lostBand(page).locator('.bi-name')
    await expect(name).toHaveText(VENUE_NAME)
    await expect.poll(() => inside(name)).toBe(true)
    await page.locator('#s20 [data-testid="s20-save"]').click({ force: true })
    await expect.poll(() => inside(page.locator('[data-testid="s20-save-reason"]'))).toBe(true)
  })
}
