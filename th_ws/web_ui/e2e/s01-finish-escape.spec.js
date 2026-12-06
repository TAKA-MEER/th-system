// brief-onsite-fix A: S-01 の「終了して待機に戻る」ボタン（data-testid="s01-finish-escape"）。
// 画面の無いモード（FOLLOW 等）で S-01 が出ているときだけボタンが見え、
// ui.finish を送信することを確かめる。IDLE のときはボタンが無い。
//
// WP-UI-08: 以前は OPCHECK をこの「画面の無いモード」の例に使っていたが、
// S-30 始業点検ができたことで OPCHECK は MODE_TO_SCREEN に載り、
// resolveScreen が S-30 を返すようになった（gotoScreen の第2引数はどの画面を
// 開くかの決め手ではない。読むのは state.mode/state.state だけ -- DRIVE_S11
// の合成画面を除き testScreen は screenRouting.js で使われない）。
// WP-MAINT-03: CALIB も S-40 ができて MODE_TO_SCREEN に載った。
// UIR-P4: FOLLOW も S-10 へ配線された。
// 8-g P5a-ui: AUTO_MEASURE も S-60 へ配線されたので、画面の無いモードは
// ESTOP・CARRY（MODE_TO_SCREEN に載せず、開き直し時に S-01 へ落ちる）だけ。
import { test, expect } from '@playwright/test'
import { gotoScreen, stubTrigger } from './helpers.js'

test('ESTOP: finish-escape ボタンが見え、押すと ui.finish を送る', async ({ page }) => {
  await stubTrigger(page, { 'ui.finish': { accepted: true } })
  await gotoScreen(page, 'S01', { mode: 'ESTOP', state: 'NONE', prev_mode: 'IDLE', estop_ui: false, estop_hw: false, estop_from_ui: true })
  // W-1 が画面の上に重なっているので、先に「確認」で閉じる（S-01 のボタンはその下）。
  await page.locator('[data-testid="w1-confirm"]').click()

  const btn = page.getByTestId('s01-finish-escape')
  await expect(btn).toBeVisible()
  await expect(btn).toBeEnabled()

  await btn.dispatchEvent('click')

  const calls = await page.evaluate(() => window.__thTriggerCalls ?? [])
  expect(calls.some((c) => c.trigger === 'ui.finish')).toBeTruthy()
})

test('IDLE: finish-escape ボタンは存在しない', async ({ page }) => {
  await gotoScreen(page, 'S01', { mode: 'IDLE', tracker_enabled: true })

  const btn = page.getByTestId('s01-finish-escape')
  await expect(btn).toHaveCount(0)
})

test('INIT: finish-escape ボタンは存在しない', async ({ page }) => {
  await gotoScreen(page, 'S01', { mode: 'INIT' })

  const btn = page.getByTestId('s01-finish-escape')
  await expect(btn).toHaveCount(0)
})
