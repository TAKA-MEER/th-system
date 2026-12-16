// S-12 教示（追従）（型「走らせる」）。
// FSM: ROUTE_SEL --ui.route_select--> REC、REC --ui.stop--> PAUSE
//   PAUSE --ui.run--> REC、REC/PAUSE --ui.save--> SAVED
import { test, expect } from '@playwright/test'

const TARGETS = {
  candidates: [{ x: 1.2, y: 0.4 }, { x: -0.8, y: 0.6 }],
  selected_index: 0, confidence: 0.87, is_lost: false, lost_reason: '',
}
const ROUTES = [
  { id: 'route_a', name: '廊下の往復', length_m: 12.3, point_count: 40, start_yaw: 0, recorded_at: 0 },
]

const NO_TARGET = {
  candidates: [{ x: 1.2, y: 0.4 }],
  selected_index: -1, confidence: 0, is_lost: false, lost_reason: '',
}

async function openS12(page, state, { routes = ROUTES, status, targets } = {}) {
  await page.addInitScript(({ s, r, st, tg }) => {
    window.__thTestState = s
    window.__thTestScreen = 'S12'
    window.__thTestPersonTargets = tg ?? {
      candidates: [{ x: 1.2, y: 0.4 }, { x: -0.8, y: 0.6 }],
      selected_index: 0, confidence: 0.87, is_lost: false, lost_reason: '',
    }
    window.__thTestRouteCatalog = r
    if (st) window.__thTestRouteStatus = st
  }, { s: state, r: routes, st: status ?? null, tg: targets ?? null })
  await page.goto('/')
  await page.locator('#s12').waitFor()
}

async function triggers(page) {
  return page.evaluate(() => window.__thTriggerCalls ?? [])
}

test('S-12: ROUTE_SEL では入口のカードが出て新規で記録を始める', async ({ page }) => {
  await openS12(page, { mode: 'TEACH_FOLLOW', state: 'ROUTE_SEL', tracker_enabled: true })
  await expect(page.getByTestId('s12-route-name')).toBeVisible()
  await expect(page.getByTestId('s12-route-row')).toHaveCount(1)
  await page.locator('[data-testid="s12-new-start"] button').click()
  const calls = await triggers(page)
  expect(calls.map((c) => c.trigger), '新規開始が ui.route_select を送っていない').toContain('ui.route_select')
})

// Spec-webui §3.5: 「起動中…」は人検出を入にしてから最初の検出（1通）が届くまでだけ。
// 1通届いたあとの候補0人は「試験員が検出されていません」。
test('S-12: 最初の1通が届くまで「起動中…」、届いたあとは候補0人でも検出なし表示', async ({ page }) => {
  await openS12(page, { mode: 'TEACH_FOLLOW', state: 'ROUTE_SEL', tracker_enabled: true }, {
    targets: { candidates: [], selected_index: -1, confidence: 0, is_lost: false, lost_reason: '' },
  })
  await expect(page.locator('[data-testid="radar-booting"]')).toBeVisible()
  await expect(page.locator('[data-testid="radar-booting"]')).toContainText('起動中')
  await expect(page.locator('[data-testid="radar-empty"]')).toHaveCount(0)
  await page.evaluate(() => window.__thSetTestPersonTargets({
    candidates: [], selected_index: -1, confidence: 0, is_lost: false, lost_reason: '',
  }))
  await expect(page.locator('[data-testid="radar-booting"]')).toHaveCount(0)
  await expect(page.locator('[data-testid="radar-empty"]')).toBeVisible()
})

test('S-12: REC で停止、PAUSE で再開、REC/PAUSE で保存を送る', async ({ page }) => {
  await openS12(page, { mode: 'TEACH_FOLLOW', state: 'REC', tracker_enabled: true })
  await page.locator('[data-testid="s12-stop-run-stop"]').click()
  let calls = await triggers(page)
  expect(calls.map((c) => c.trigger), 'REC で停止が ui.stop を送っていない').toContain('ui.stop')

  await page.evaluate(() => window.__thSetTestState({ mode: 'TEACH_FOLLOW', state: 'PAUSE' }))
  await page.locator('[data-testid="s12-stop-run-run"]').click()
  calls = await triggers(page)
  expect(calls.map((c) => c.trigger), 'PAUSE で再開が ui.run を送っていない').toContain('ui.run')

  await page.locator('[data-testid="s12-save"]').click()
  calls = await triggers(page)
  expect(calls.map((c) => c.trigger), '保存が ui.save を送っていない').toContain('ui.save')
})

// H1-4: 外の輪（2 m）より遠い候補が上下で見切れていた（実機）。横長・縦長とも
// 候補の丸がレーダーの枠の中に全部収まること。
for (const size of [{ width: 1280, height: 720 }, { width: 960, height: 1280 }]) {
  test(`H1-4: 遠い候補がレーダーの枠に全部収まる（${size.width}x${size.height}）`, async ({ page }) => {
    await page.setViewportSize(size)
    await page.addInitScript(() => {
      window.__thTestState = { mode: 'TEACH_FOLLOW', state: 'REC', tracker_enabled: true }
      window.__thTestScreen = 'S12'
      window.__thTestPersonTargets = {
        candidates: [{ x: 3.0, y: 0 }, { x: 0, y: 2.6 }, { x: -2.6, y: -2.6 }],
        selected_index: 0, confidence: 0.87, is_lost: false, lost_reason: '',
      }
      window.__thTestRouteCatalog = []
    })
    await page.goto('/')
    await page.locator('#s12').waitFor()
    const svgBox = await page.getByTestId('radar').boundingBox()
    for (const i of [0, 1, 2]) {
      const box = await page.getByTestId(`radar-cand-${i}`).boundingBox()
      expect(box, `候補 ${i} が枠の外`).not.toBeNull()
      expect(box.x, `候補 ${i} の左端`).toBeGreaterThanOrEqual(svgBox.x - 1)
      expect(box.y, `候補 ${i} の上端`).toBeGreaterThanOrEqual(svgBox.y - 1)
      expect(box.x + box.width, `候補 ${i} の右端`).toBeLessThanOrEqual(svgBox.x + svgBox.width + 1)
      expect(box.y + box.height, `候補 ${i} の下端`).toBeLessThanOrEqual(svgBox.y + svgBox.height + 1)
    }
  })
}

test('S-12: 記録の量が出る', async ({ page }) => {
  await openS12(page, { mode: 'TEACH_FOLLOW', state: 'REC', tracker_enabled: true }, {
    status: { recorded_m: 12.4, elapsed_sec: 92, points: 100, start_yaw: 0.5, saved: false },
  })
  // 距離と時間を 1 行で。点数・開始時の向きは出さない。
  await expect(page.getByTestId('s12-record-amount-value')).toHaveText('12.4 m　1:32')
  await expect(page.getByTestId('s12-record-amount')).not.toContainText('点')
})

test('S-12: 地図は小さく出て押すと大小を入れ替える', async ({ page }) => {
  await openS12(page, { mode: 'TEACH_FOLLOW', state: 'REC', tracker_enabled: true })
  await expect(page.getByTestId('s12-map-map')).toBeVisible()
  const m = page.locator('.s12-map')
  await expect(m).toHaveClass(/small/)
  await page.locator('[data-testid="s12-map-swap"]').click()
  await expect(m).toHaveClass(/large/)
})

test('S-12: レーダーのタップが ui.select_target を送る', async ({ page }) => {
  await openS12(page, { mode: 'TEACH_FOLLOW', state: 'REC', tracker_enabled: true })
  // 小さな地図がレーダーの左下を覆うので、そこの候補（1）は押せない。
  // 上の候補（0）を押して確認する。
  await page.locator('[data-testid="radar-cand-0"]').click()
  const calls = await triggers(page)
  expect(calls.map((c) => c.trigger), 'レーダーのタップが ui.select_target を送っていない').toContain('ui.select_target')
})

// WP-TRANSIT-04: 対象なしでは開始できない（押せない見た目＋理由）・再開もできない。
test('S-12: 対象なしでは新しい経路も録り直すも押せず、理由が出る', async ({ page }) => {
  await openS12(page, { mode: 'TEACH_FOLLOW', state: 'ROUTE_SEL', tracker_enabled: true }, { targets: NO_TARGET })
  await expect(page.getByTestId('s12-entry-reason')).toContainText('押せません')
  await expect(page.getByTestId('s12-entry-reason')).toContainText('対象を選んでから')
  await expect(page.locator('[data-testid="s12-new-start"] button')).toBeDisabled()
  await expect(page.getByTestId('s12-route-row')).toBeDisabled()
  const calls = await triggers(page)
  expect(calls.map((c) => c.trigger)).not.toContain('ui.route_select')
})

test('S-12: 対象なしの PAUSE では再開できず理由が出る', async ({ page }) => {
  await openS12(page, { mode: 'TEACH_FOLLOW', state: 'PAUSE', tracker_enabled: true }, { targets: NO_TARGET })
  await expect(page.getByTestId('s12-stop-run-run')).toBeDisabled()
  await page.getByTestId('s12-stop-run-run-why').click()
  await expect(page.getByTestId('s12-stop-run-run-reason')).toContainText('対象を選んでから')
  const calls = await triggers(page)
  expect(calls.map((c) => c.trigger)).not.toContain('ui.run')
})

// WP-TRANSIT-04: CONFIRM でも入口のカードが出て「停止する」が使える。
// CONFIRM_PAUSE は PAUSE と同じ（再開・保存が押せる）。
test('S-12: CONFIRM で入口のカードと停止、CONFIRM_PAUSE で再開と保存が使える', async ({ page }) => {
  await openS12(page, { mode: 'TEACH_FOLLOW', state: 'CONFIRM', tracker_enabled: true })
  await expect(page.getByTestId('s12-route-name')).toBeVisible()
  await expect(page.getByTestId('s12-stop-run-stop')).toBeEnabled()
  await page.locator('[data-testid="s12-stop-run-stop"]').click()
  let calls = await triggers(page)
  expect(calls.map((c) => c.trigger)).toContain('ui.stop')

  await page.evaluate(() => window.__thSetTestState({ mode: 'TEACH_FOLLOW', state: 'CONFIRM_PAUSE' }))
  await expect(page.getByTestId('s12-stop-run-run')).toHaveText('再開する')
  await expect(page.getByTestId('s12-stop-run-run')).toBeEnabled()
  await expect(page.getByTestId('s12-stop-run-stop')).toBeEnabled()
  await expect(page.getByTestId('s12-save')).toBeEnabled()
  await page.locator('[data-testid="s12-stop-run-run"]').click()
  await page.locator('[data-testid="s12-save"]').click()
  calls = await triggers(page)
  expect(calls.map((c) => c.trigger)).toContain('ui.run')
  expect(calls.map((c) => c.trigger)).toContain('ui.save')
})

test('S-12: 状態を変えても右列の位置が動かない', async ({ page }) => {
  await openS12(page, { mode: 'TEACH_FOLLOW', state: 'ROUTE_SEL', tracker_enabled: true })
  const box = async () => page.locator('#s12 .content.g-drv').boundingBox()
  const before = await box()
  await page.evaluate(() => window.__thSetTestState({ mode: 'TEACH_FOLLOW', state: 'REC' }))
  const after = await box()
  expect(Math.abs(before.x - after.x), 'main の左が動いた').toBeLessThan(1)
  expect(Math.abs(before.width - after.width), 'main の幅が動いた').toBeLessThan(1)
  for (const pos of ['where', 'toggle', 'ops', 'jog']) {
    await expect(page.locator(`#s12 [data-pos="${pos}"]`)).toBeVisible()
  }
})

test('S-12: 終了が ui.finish を送る', async ({ page }) => {
  await openS12(page, { mode: 'TEACH_FOLLOW', state: 'REC', tracker_enabled: true })
  await page.locator('[data-testid="s12-finish"]').click()
  const calls = await triggers(page)
  expect(calls.map((c) => c.trigger), '終了が ui.finish を送っていない').toContain('ui.finish')
})

// ---- 差し戻し（見た目）: 小地図・向く│保存・レーダー ----
test('S-12: レーダーは区画いっぱい。小さい地図は左下の枠つき（約 300×200）で道具を出さない', async ({ page }) => {
  await openS12(page, { mode: 'TEACH_FOLLOW', state: 'REC', tracker_enabled: true })
  const main = await page.locator('[data-pos="main"]').boundingBox()
  const radar = await page.getByTestId('radar').boundingBox()
  // 主表示の内側 12 px の白い区画いっぱい（モックアップの .radar.big.full。UIR-F2）
  expect(radar.width, 'レーダーが区画いっぱいでない').toBeGreaterThanOrEqual(main.width - 28)
  const mini = await page.locator('.s12-map.small').boundingBox()
  expect(mini.width).toBeGreaterThan(280)
  expect(mini.width).toBeLessThanOrEqual(310)
  expect(mini.height).toBeGreaterThan(180)
  expect(mini.height).toBeLessThanOrEqual(210)
  expect(mini.x - main.x, '小地図が左に寄っていない').toBeLessThan(30)
  expect((main.y + main.height) - (mini.y + mini.height), '小地図が下に寄っていない').toBeLessThan(30)
  const border = await page.locator('.s12-map.small').evaluate((e) => getComputedStyle(e).borderTopWidth)
  expect(border, '小地図に枠が無い').toBe('1px')
  await expect(page.getByTestId('s12-map-map-tools')).toBeHidden()
  await page.locator('[data-testid="s12-map-swap"]').click()
  await expect(page.getByTestId('s12-map-map-tools')).toBeVisible()
})

test('S-12: 向くと保存は横に 2 つ並んで右列の幅いっぱい', async ({ page }) => {
  await openS12(page, { mode: 'TEACH_FOLLOW', state: 'PAUSE', tracker_enabled: true })
  const face = await page.getByTestId('s12-face').boundingBox()
  const save = await page.getByTestId('s12-save').boundingBox()
  const tog = await page.getByTestId('s12-stop-run').boundingBox()
  expect(Math.abs(face.y - save.y), '向くと保存が横に並んでいない').toBeLessThanOrEqual(2)
  expect(face.x + face.width, '向くが保存の左でない').toBeLessThanOrEqual(save.x + 1)
  expect(face.x, '左端が揃っていない').toBeGreaterThanOrEqual(tog.x - 1)
  expect(save.x + save.width, '右端が幅いっぱいでない').toBeGreaterThanOrEqual(tog.x + tog.width - 4)
  expect(face.y, '向くが停止│走行の下でない').toBeGreaterThanOrEqual(tog.y + tog.height - 1)
})
