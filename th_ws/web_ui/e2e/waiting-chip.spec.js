// D122（#39）: 障害物で止まっている間だけ状態の札を「障害物待ち」にする。
// 表示だけ。モード・状態・ボタン・緑の枠は変えない。
import { test, expect } from '@playwright/test'
import { gotoScreenWithLimiter, gotoScreenWithOnsite, setTestFault, setTestLimiter, setTestState, setTestStale } from './helpers.js'

const LIMITER_STOP = { alive: true, action: 'STOP', nearest_obstacle_m: 0.4, source_class: 'MANUAL', applied_limit_mps: 0, approach_warning: false }
const LIMITER_PASS = { alive: true, action: 'PASS', nearest_obstacle_m: 5.0, source_class: 'MANUAL', applied_limit_mps: 1.0, approach_warning: false }
const MOVING = { zone: 'OUT', speed_limit: 'v_max' }
const pill = (page) => page.locator('#modePill')

// S-20 は地図を開いていないと画面が入口の札「準備中」を差し替える（S20Prep の useHeaderChip）ので、
// PREP/RETURN は地図作成中（mapping_active=true）で開く。
async function openStop(page, name, screen, mode, state) {
  if (name === 'PREP') {
    await gotoScreenWithOnsite(page, screen, { mode, state, ...MOVING }, { mappingActive: true })
    await setTestLimiter(page, LIMITER_STOP)
  } else {
    await gotoScreenWithLimiter(page, screen, { mode, state, ...MOVING }, LIMITER_STOP)
  }
}

// 1. 走っているはずの札が「障害物待ち」になり、PASS に戻ったら 0.5 秒ほどで元の札に戻る。
const WAIT_CASES = [
  ['FOLLOW', 'S10', 'FOLLOW', 'RUN', '走行中'],
  ['MANUAL', 'S11', 'MANUAL', 'RUN', '走行中'],
  ['REPLAY', 'S14', 'REPLAY', 'RUN', '走行中'],
  ['PANEL_NAV', 'S21', 'PANEL_NAV', 'NAV', '移動中'],
  ['PREP', 'S20', 'PREP', 'RETURN', '待機場所へ移動中'],
]
for (const [name, screen, mode, state, original] of WAIT_CASES) {
  test(`${name}/${state}: STOP の間は「障害物待ち」、PASS に戻って 1 秒以内に「${original}」`, async ({ page }) => {
    await openStop(page, name, screen, mode, state)
    await expect(pill(page)).toHaveText('障害物待ち')
    await setTestLimiter(page, LIMITER_PASS)
    // 0.5 秒の保ちの間は残り、そのあと元の札に戻る。
    await expect(pill(page)).toHaveText(original, { timeout: 1000 })
  })
}

// 2. 対象外の状態は STOP でも札を変えない。
for (const [mode, screen] of [['TEACH_MANUAL', 'S13'], ['TEACH_FOLLOW', 'S12']]) {
  test(`${mode}/REC は STOP でも「経路を作成中」のまま`, async ({ page }) => {
    await gotoScreenWithLimiter(page, screen, { mode, state: 'REC', ...MOVING }, LIMITER_STOP)
    await expect(pill(page)).toHaveText('経路を作成中')
  })
}

test('BLOCKED は STOP でも「経路待ち」、PAUSE は STOP でも「一時停止中」のまま', async ({ page }) => {
  await gotoScreenWithLimiter(page, 'S21', { mode: 'PANEL_NAV', state: 'BLOCKED', ...MOVING }, LIMITER_STOP)
  await expect(pill(page)).toHaveText('経路待ち')
  await gotoScreenWithLimiter(page, 'S10', { mode: 'FOLLOW', state: 'PAUSE', ...MOVING }, LIMITER_STOP)
  await expect(pill(page)).toHaveText('一時停止中')
})

// 3. MANUAL で STOP → PAUSE: 下段の帯（#49、5 秒保持）は残り、札は待たずに「一時停止中」。
test('MANUAL で STOP から PAUSE になると、帯は残ったまま札はすぐ「一時停止中」', async ({ page }) => {
  await page.clock.install()
  await gotoScreenWithLimiter(page, 'S11',
    { mode: 'MANUAL', state: 'RUN', ...MOVING, jog_active: true }, LIMITER_PASS)
  await expect(pill(page)).toHaveText('走行中')
  // STOP の前に時計を止める（#49 の 5 秒保持も、札の 0.5 秒の保ちも進まない）。
  await page.clock.pauseAt(new Date(Date.now() + 1000))
  await setTestLimiter(page, LIMITER_STOP)
  await expect(pill(page)).toHaveText('障害物待ち')
  const banner = page.locator('[data-testid="band-item"][data-key="obstacle"]')
  await expect(banner).toContainText('障害物')
  await setTestState(page, { state: 'PAUSE', jog_active: false })
  await expect(pill(page)).toHaveText('一時停止中')
  await expect(banner).toBeVisible()
  await expect(banner).toContainText('障害物')
})

// 4. STOP/PASS を 0.2 秒ごとに 2 秒くり返しても、札の文字が変わるのは最初の 1 回だけ。
test('STOP と PASS を 0.2 秒ごとに 2 秒くり返しても札は点滅しない（文字の変化は最初の 1 回だけ）', async ({ page }) => {
  await page.clock.install()
  await gotoScreenWithLimiter(page, 'S14', { mode: 'REPLAY', state: 'RUN', ...MOVING }, LIMITER_PASS)
  await expect(pill(page)).toHaveText('走行中')
  await page.clock.pauseAt(new Date(Date.now() + 1000))
  await page.evaluate(() => {
    window.__chipChanges = []
    const el = document.getElementById('modePill')
    new MutationObserver(() => {
      const t = el.textContent
      if (window.__chipChanges[window.__chipChanges.length - 1] !== t) window.__chipChanges.push(t)
    }).observe(el, { childList: true, characterData: true, subtree: true })
  })
  await setTestLimiter(page, LIMITER_STOP)
  await expect(pill(page)).toHaveText('障害物待ち')
  for (let i = 0; i < 10; i += 1) {
    await page.clock.fastForward(200)
    await setTestLimiter(page, i % 2 === 0 ? LIMITER_PASS : LIMITER_STOP)
    await expect(pill(page), `i=${i}`).toHaveText('障害物待ち')
  }
  expect(await page.evaluate(() => window.__chipChanges)).toEqual(['障害物待ち'])
  // 最後に PASS のまま 0.5 秒経つと元の札に戻る。
  await setTestLimiter(page, LIMITER_PASS)
  await expect(pill(page)).toHaveText('障害物待ち')
  await page.clock.fastForward(600)
  await expect(pill(page)).toHaveText('走行中')
})

// 5. 非常停止・通信断・異常・在席未確認の間は「障害物待ち」を出さない。
test('非常停止・手押しの間は「障害物待ち」を出さない', async ({ page }) => {
  await gotoScreenWithLimiter(page, 'S01',
    { mode: 'ESTOP', state: 'NONE', zone: 'NA', speed_limit: 'stop' }, LIMITER_STOP)
  await expect(pill(page)).toHaveText('非常停止中')
  await gotoScreenWithLimiter(page, 'S01',
    { mode: 'CARRY', state: 'NONE', prev_mode: 'FOLLOW', estop_hw: true, zone: 'NA', speed_limit: 'stop' }, LIMITER_STOP)
  await expect(pill(page)).toHaveText('非常停止中')
})

test('通信断の間は「障害物待ち」を出さない', async ({ page }) => {
  await gotoScreenWithLimiter(page, 'S10', { mode: 'FOLLOW', state: 'RUN', ...MOVING }, LIMITER_STOP)
  await expect(pill(page)).toHaveText('障害物待ち')
  await setTestStale(page, true)
  await expect(pill(page)).toHaveText('不明')
})

test('異常（fault.active）の間は「障害物待ち」を出さない', async ({ page }) => {
  await gotoScreenWithLimiter(page, 'S10', { mode: 'FOLLOW', state: 'RUN', ...MOVING }, LIMITER_STOP)
  await expect(pill(page)).toHaveText('障害物待ち')
  await setTestFault(page, { active: true, fault_type: 'LIDAR_LOST', severity: 'RECOVERABLE' })
  await expect(pill(page)).toHaveText('走行中')
  await expect(pill(page)).not.toHaveText('障害物待ち')
})

test('在席未確認（zone=NA・speed_limit=stop）の間は「障害物待ち」を出さない', async ({ page }) => {
  await gotoScreenWithLimiter(page, 'S10',
    { mode: 'FOLLOW', state: 'RUN', zone: 'NA', speed_limit: 'stop' }, LIMITER_STOP)
  await expect(pill(page)).toHaveText('走行中')
  await expect(pill(page)).not.toHaveText('障害物待ち')
})

// 6. 緑の枠は待っている間も残す（MANUAL では出ない）。
for (const [mode, screen, state] of [
  ['FOLLOW', 'S10', 'RUN'],
  ['PANEL_NAV', 'S21', 'NAV'],
  ['PREP', 'S20', 'RETURN'],
]) {
  test(`緑の枠は ${mode}/${state} の待機中も出ている`, async ({ page }) => {
    await openStop(page, mode, screen, mode, state)
    await expect(pill(page)).toHaveText('障害物待ち')
    await expect(page.getByTestId('autonomous-frame')).toBeVisible()
  })
}

test('MANUAL/RUN の待機中は緑の枠が出ない', async ({ page }) => {
  await gotoScreenWithLimiter(page, 'S11', { mode: 'MANUAL', state: 'RUN', ...MOVING }, LIMITER_STOP)
  await expect(pill(page)).toHaveText('障害物待ち')
  await expect(page.getByTestId('autonomous-frame')).toHaveCount(0)
})

// 7. 札の色は BLOCKED（経路待ち）と同じ中立。
test('「障害物待ち」の札の色は BLOCKED（経路待ち）と同じ', async ({ page }) => {
  await gotoScreenWithLimiter(page, 'S21', { mode: 'PANEL_NAV', state: 'BLOCKED', ...MOVING }, LIMITER_PASS)
  await expect(pill(page)).toHaveText('経路待ち')
  const styleOf = () => pill(page).evaluate((el) => {
    const cs = getComputedStyle(el)
    return { bg: cs.backgroundColor, color: cs.color, border: cs.borderColor }
  })
  const blockedTone = await pill(page).getAttribute('data-tone')
  const blockedStyle = await styleOf()

  await page.goto('about:blank')
  await gotoScreenWithLimiter(page, 'S10', { mode: 'FOLLOW', state: 'RUN', ...MOVING }, LIMITER_STOP)
  await expect(pill(page)).toHaveText('障害物待ち')
  const waitTone = await pill(page).getAttribute('data-tone')
  const waitStyle = await styleOf()

  expect(blockedTone).toBe('neutral')
  expect(waitTone).toBe('neutral')
  expect(waitStyle).toEqual(blockedStyle)
})
