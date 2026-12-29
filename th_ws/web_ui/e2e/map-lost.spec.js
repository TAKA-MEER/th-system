// 位置推定が落ちて地図を失ったときの画面（Spec-webui.md §3.7・§3.10。SM-3.1.2-166・-167）。
// 値は機体の /map_session/status（window.__thTestMapSession で種をまく）。
import { test, expect } from '@playwright/test'
import { gotoScreenWithOnsite, onsiteServiceCalls, setTestState, unlockOnsiteMap } from './helpers.js'
import { center } from './mapTouch.js'
import { openWorld, SESSION } from './personWorld.js'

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

// ── SM-3.1.2-103: 位置を探している間の選び直し ─────────────
test('S-14 LOCALIZE: 失っている間は経路を選び直せて明滅し、選ぶと地図の読み込みに進む', async ({ page }) => {
  await openReplay(page, 'LOCALIZE', { route_map_lost: true })
  await page.evaluate(() => { window.__thTestTrigger = { 'ui.route_select': { accepted: true } } })
  const reselect = page.locator('#s14 [data-testid="s14-reselect"]')
  await expect(reselect).toHaveClass(/blink-slow/)
  await expect(reselect).not.toHaveAttribute('aria-disabled', 'true')
  await reselect.click()
  await expect(page.locator('#s14 [data-testid="s14-select-card"]')).toBeVisible()
  await expect(reselect).not.toHaveClass(/blink-slow/)
  await page.locator('#s14 [data-testid="s14-select-r1"]').click()
  await page.locator('#s14 [data-testid="s14-proceed"]').click()
  // 状態は LOCALIZE のままなので、一覧は受け付けられた時点で閉じる
  await expect(page.locator('#s14 [data-testid="s14-select-card"]')).toHaveCount(0)
  expect(await triggers(page)).toContain('ui.route_select')
})

test('S-14 LOCALIZE: 失っていなければ経路を選び直せず、明滅もしない。読み直せたら一覧も閉じる', async ({ page }) => {
  await openReplay(page, 'LOCALIZE', {})
  const reselect = page.locator('#s14 [data-testid="s14-reselect"]')
  await expect(reselect).toHaveAttribute('aria-disabled', 'true')
  await expect(reselect).not.toHaveClass(/blink-slow/)
  await setSession(page, { route_map_lost: true })
  await expect(reselect).toHaveClass(/blink-slow/)
  await reselect.click()
  await expect(page.locator('#s14 [data-testid="s14-select-card"]')).toBeVisible()
  await setSession(page, { route_map_lost: false })
  await expect(page.locator('#s14 [data-testid="s14-select-card"]')).toHaveCount(0)
  await expect(reselect).toHaveAttribute('aria-disabled', 'true')
})

async function reselectRoute(page) {
  await page.locator('#s14 [data-testid="s14-reselect"]').click()
  await page.locator('#s14 [data-testid="s14-select-r1"]').click()
  await page.locator('#s14 [data-testid="s14-proceed"]').click()
}

test('S-14 LOCALIZE: 選び直したら、位置探しの待ち時間は 0 から数え直す', async ({ page }) => {
  await page.clock.install()
  await openReplay(page, 'LOCALIZE', { route_map_lost: true })
  await page.evaluate(() => { window.__thTestTrigger = { 'ui.route_select': { accepted: true } } })
  const stuck = page.locator('#s14 [data-testid="s14-localize-stuck"]')
  await page.clock.fastForward(40000)
  await reselectRoute(page)
  await expect(page.locator('#s14 [data-testid="s14-select-card"]')).toHaveCount(0)
  // 前の待ち時間の残り（約 20 秒）が過ぎても出ない
  await page.clock.fastForward(30000)
  await expect(stuck).toHaveCount(0)
  // 選び直しから 60 秒たつと出る
  await page.clock.fastForward(31000)
  await expect(stuck).toBeVisible()
})

test('S-14 LOCALIZE: 機体に断られた選び直しでは、経路の一覧を閉じない', async ({ page }) => {
  await openReplay(page, 'LOCALIZE', { route_map_lost: true })
  await page.evaluate(() => { window.__thTestTrigger = { 'ui.route_select': { accepted: false } } })
  await reselectRoute(page)
  await expect.poll(() => triggers(page)).toContain('ui.route_select')
  await page.waitForTimeout(300) // 返事を受けたあとの描き直しを待つ
  await expect(page.locator('#s14 [data-testid="s14-select-card"]')).toBeVisible()
})

// ── SM-3.1.2-167: 地図を失っている間の登録 ─────────────────
const PANEL_PIN = (id, x) => ({ ...PIN, id, name: id, kind: 'PANEL', pose: { ...PIN.pose, position: { x, y: 0.3, z: 0 } } })
const MAP = {
  info: {
    resolution: 0.5, width: 8, height: 8,
    origin: { position: { x: -2, y: -2 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
  },
  data: new Array(64).fill(0),
}
const REREG = [
  ['person', 's20-pin-reregister'],
  ['pose', 's20-pin-reregister'],
  ['tap', 's20-pin-reregister-maptap'],
]

async function openRegister(page, state = PREP) {
  await seedSession(page, {})
  await gotoScreenWithOnsite(page, 'S20', state, {
    pins: [PIN, PANEL_PIN('p4', 0.5), PANEL_PIN('p5', -0.5)],
    pose: { x: 0, y: 0, yaw: 0, frame: 'map' }, routeMap: MAP, mappingActive: true,
    targets: { candidates: [], selected_index: -1, confidence: 0, is_lost: false, lost_reason: '' },
  })
  await page.locator('#s20').waitFor()
}
const at = (page, testid) => page.locator(`#s20 [data-testid="${testid}"]`)
const refusedWithReason = async (page, button, reason) => {
  await expect(at(page, button)).toHaveAttribute('aria-disabled', 'true')
  await at(page, button).click({ force: true })
  await expect(page.locator(`[data-testid="${reason}"]`)).toContainText(VENUE_NAME)
}
const sentAny = async (page) => [
  ...await triggers(page),
  ...(await onsiteServiceCalls(page)).map((c) => c.service),
]

for (const [method, rereg] of REREG) {
  test(`S-20 ${method}: 失っている間は登録と位置の登録し直しを理由つきで押せない（名前・順番・削除は押せる）`, async ({ page }) => {
    await openRegister(page)
    await at(page, `s20-method-${method}`).click()
    await at(page, 's20-map-pin-p4').dispatchEvent('click')
    const boxes = async () => Promise.all(['s20-reg-home', 's20-reg-panel', rereg, 's20-pin-rename'].map((id) => at(page, id).boundingBox()))
    const before = await boxes()

    await setSession(page, { venue_map_lost: true })
    await expect(lostBand(page)).toBeVisible()
    await refusedWithReason(page, rereg, 's20-pin-reregister-reason')
    expect(await boxes()).toEqual(before) // 位置も大きさも変えない
    for (const id of ['s20-pin-rename', 's20-pin-move-prev', 's20-pin-move-next', 's20-order-start']) {
      const b = at(page, id)
      if (id !== 's20-pin-move-prev') await expect(b).not.toHaveAttribute('aria-disabled', 'true')
      await expect(b).toBeVisible()
    }
    await expect(at(page, 's20-pin-move-next')).toBeEnabled()
    await expect(at(page, 's20-pin-delete').locator('button')).toBeEnabled()
    await at(page, 's20-pin-close').click()

    await refusedWithReason(page, 's20-reg-home', 's20-reg-home-reason')
    await refusedWithReason(page, 's20-reg-panel', 's20-reg-panel-reason')
    const sent = await sentAny(page)
    expect(sent.filter((s) => /ui\.register|register_pin|edit_pin/.test(s))).toEqual([])
  })
}

test('S-20: 地図で指定の置いている途中で失ったら、仮の印と帯を片付ける', async ({ page }) => {
  await openRegister(page)
  await at(page, 's20-method-tap').click()
  await at(page, 's20-reg-panel').click()
  await expect(at(page, 's20-place')).toBeVisible()
  const map = await at(page, 's20-map-raster').boundingBox()
  await page.mouse.click(map.x + map.width * 0.4, map.y + map.height * 0.4)
  await expect(at(page, 's20-map-place-robot')).toBeVisible()
  await setSession(page, { venue_map_lost: true })
  await expect(at(page, 's20-place')).toHaveCount(0)
  await expect(at(page, 's20-map-place-robot')).toHaveCount(0)
  await expect(at(page, 's20-reg-home')).toBeVisible()
})

test('S-20: 人の位置での登録の途中で失ったら、登録の帯を片付ける', async ({ page }) => {
  await openRegister(page)
  await at(page, 's20-method-person').click()
  await setTestState(page, { mode: 'PREP', state: 'REGISTER', tracker_enabled: true })
  await expect(at(page, 's20-wizard')).toBeVisible()
  await setSession(page, { venue_map_lost: true })
  await expect(at(page, 's20-wizard')).toHaveCount(0)
  await expect(at(page, 's20-register-band')).toBeVisible()
  await expect(at(page, 's20-where-doing')).not.toContainText('登録中')
})

test('S-20 人の位置で: 失ったら、地図の上の人の候補が消えて選べない', async ({ page }) => {
  const people = [{ id: 'a', x: 3.2, y: 2.6 }, { id: 'b', x: 3.0, y: 1.2 }]
  await openWorld(page, 'S20', { world: { people } })
  await at(page, 's20-method-person').click()
  const marks = page.locator('[data-testid^="s20-map-person-"].rv-cand')
  await expect(marks).toHaveCount(2)
  const spot = await center(marks.first())

  await setSession(page, { ...SESSION, venue_map_lost: true })
  await expect(lostBand(page)).toBeVisible()
  await expect(marks).toHaveCount(0)
  await page.mouse.click(spot.x, spot.y)
  await page.waitForTimeout(300)
  expect(await triggers(page)).not.toContain('ui.select_target')
})
