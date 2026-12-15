// D112（SM-3.1.1-10）: 教示の「終了」で機体が FINISH（保存の確認待ち）に止まっている間、
// W-4 に「やめる」「破棄して終了」「保存して終了」を出し、それぞれ機体へ
// ui.finish_cancel / ui.discard（二段階）/ ui.save を送る。
// 窓は機体の状態（FINISH）から出す（effect が無くても出る）。本番の購読 hook
// （useSaveConfirm -> Windows）を通す。ソケットは張らず TEST_MODE の種で駆動する。
// 変異: 「やめる」の送信を外す／破棄を一段階にする／保存の送信を外すと赤くなる。
import { test, expect } from '@playwright/test'

async function open(page, { mode = 'TEACH_MANUAL', screen = 'S13', accepted = true } = {}) {
  await page.addInitScript(({ mode, screen, accepted }) => {
    window.__thTestState = { mode, state: 'FINISH', tracker_enabled: true }
    window.__thTestScreen = screen
    window.__thTestRouteStatus = { points: 12, saved: false, state: 'REC', recorded_m: 5.0, elapsed_sec: 30 }
    window.__thTestTrigger = {
      'ui.save': { accepted }, 'ui.discard': { accepted }, 'ui.finish_cancel': { accepted },
    }
  }, { mode, screen, accepted })
  await page.goto('/')
}
const calls = (page) => page.evaluate(() => (window.__thTriggerCalls ?? []).map((c) => c.trigger))

for (const [mode, screen] of [['TEACH_MANUAL', 'S13'], ['TEACH_FOLLOW', 'S12']]) {
  test(`${mode}: FINISH の間は W-4 に 3 つのボタンが出る（効果なしでも状態から出る）`, async ({ page }) => {
    await open(page, { mode, screen })
    await expect(page.getByTestId('w4-save-ask')).toBeVisible()
    await expect(page.getByTestId('w4-save-cancel')).toHaveText('やめる')
    await expect(page.getByRole('button', { name: '破棄して終了' })).toBeVisible()
    await expect(page.getByTestId('w4-save-yes')).toHaveText('保存して終了')
  })
}

test('「やめる」で ui.finish_cancel だけが送られ、保存も破棄も送らない', async ({ page }) => {
  await open(page)
  await page.getByTestId('w4-save-cancel').click()
  await expect.poll(() => calls(page)).toContain('ui.finish_cancel')
  const sent = await calls(page)
  expect(sent).not.toContain('ui.save')
  expect(sent).not.toContain('ui.discard')
  await expect(page.getByTestId('w4-save-ask')).toHaveCount(0)
})

test('「保存して終了」で ui.save が送られる', async ({ page }) => {
  await open(page)
  await page.getByTestId('w4-save-yes').click()
  await expect.poll(() => calls(page)).toContain('ui.save')
  expect(await calls(page)).not.toContain('ui.discard')
  await expect(page.getByTestId('w4-save-ask')).toHaveCount(0)
})

test('「破棄して終了」は二段階: 1 回目は送らず、「もう一度押すと破棄」で ui.discard', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: '破棄して終了' }).click()
  expect(await calls(page)).not.toContain('ui.discard')
  await page.getByRole('button', { name: 'もう一度押すと破棄' }).click()
  await expect.poll(() => calls(page)).toContain('ui.discard')
  expect(await calls(page)).not.toContain('ui.save')
  await expect(page.getByTestId('w4-save-ask')).toHaveCount(0)
})

test('機体が答えを拒否したら窓を残して理由を出す（終えたつもりにしない）', async ({ page }) => {
  await open(page, { accepted: false })
  await page.getByTestId('w4-save-yes').click()
  await expect(page.getByTestId('w4-save-error')).toBeVisible()
  await expect(page.getByTestId('w4-save-ask')).toBeVisible()
})

test('FINISH でなければ「やめる」の 3 択は出ない（教示の記録中）', async ({ page }) => {
  await page.addInitScript(() => {
    window.__thTestState = { mode: 'TEACH_MANUAL', state: 'REC', tracker_enabled: true }
    window.__thTestScreen = 'S13'
  })
  await page.goto('/')
  await expect(page.getByTestId('w4-save-ask')).toHaveCount(0)
})

test('FINISH の窓の本文に、ask_save_if_unsaved の route_id の経路名が出る', async ({ page }) => {
  await page.addInitScript(() => {
    window.__thTestState = { mode: 'TEACH_MANUAL', state: 'FINISH', tracker_enabled: true }
    window.__thTestScreen = 'S13'
    window.__thTestRouteStatus = { points: 12, saved: false, state: 'REC', recorded_m: 5.0, elapsed_sec: 30 }
    window.__thTestSystemEffect = { name: 'ask_save_if_unsaved', dest: 'WebUI', args_json: JSON.stringify({ route_id: 'demo-route' }) }
  })
  await page.goto('/')
  await expect(page.getByTestId('w4-save-ask')).toBeVisible()
  await expect(page.getByTestId('w4-save-body')).toHaveText('demo-route')
})
