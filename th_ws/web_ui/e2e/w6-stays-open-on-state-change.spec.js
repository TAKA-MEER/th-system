// e2e/w6-stays-open-on-state-change.spec.js — Spec-webui.md §4.0「自動で閉じる条件」。
// 試験（当日）S-21 ではスティックに触れると機体が C-01 で一時停止（PAUSE）に入る。
// W-6 が「状態の変化」で閉じると、触れた瞬間に窓が消えて手動で寄せられない
// （2026-12-12 試験当日に発生）。状態の変化では閉じず、モードの変化では閉じる。
import { test, expect } from '@playwright/test'
import { gotoScreenWithOnsite, setTestState } from './helpers.js'

const CASES = [
  { mode: 'AT_HOME', from: 'IDLE_H' },
  { mode: 'AT_PANEL', from: 'IDLE_P' },
  { mode: 'PANEL_NAV', from: 'NAV' },
]

for (const { mode, from } of CASES) {
  test(`S-21 ${mode}/${from}: ジョグで PAUSE に入っても W-6 は閉じない`, async ({ page }) => {
    await gotoScreenWithOnsite(page, 'S21', { mode, state: from }, { pins: [], targets: [] })
    await page.locator('#s21').waitFor()
    await page.locator('[data-testid="s21-manual"]').click()
    await expect(page.locator('#jogWin.show')).toBeVisible()
    await setTestState(page, { state: 'PAUSE', jog_active: true })
    await page.waitForTimeout(200)
    await expect(page.locator('#jogWin.show')).toBeVisible()
  })
}

test('S-21: モードが変わったら W-6 は閉じる', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S21', { mode: 'AT_PANEL', state: 'IDLE_P' }, { pins: [], targets: [] })
  await page.locator('#s21').waitFor()
  await page.locator('[data-testid="s21-manual"]').click()
  await expect(page.locator('#jogWin.show')).toBeVisible()
  await setTestState(page, { mode: 'PANEL_NAV', state: 'NAV' })
  await expect(page.locator('#jogWin')).toBeHidden()
})
