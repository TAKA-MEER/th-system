// T-6 (2026-10-10) SM-3.1.2-003 / CL-B-6: 物理非常停止が押されたまま起動したときの案内。
// 一回きりの /system/effect に頼らず、/system/state (INIT かつ estop_hw) から導いて
// 疎通確認 (S-00) に出る。effect は一切流さない (画面を開く前に出た effect を
// 取りこぼした実機の状況の再現)。本番の hook (useGuideBanner) を通す。
// 変異: 状態からの導出を外す／INIT の条件を外す／閉じた後の出し直しを外すと赤くなること。
import { test, expect } from '@playwright/test'
import { gotoScreen, setTestState } from './helpers.js'

const held = (page) => page.locator('[data-testid="band-item"][data-key="estop_held_at_boot"]')

test('effect が無くても S-00 に案内が出て、IDLE へ進む導線が無い', async ({ page }) => {
  await gotoScreen(page, 'S00', { mode: 'INIT', state: 'CHECK', estop_hw: true })
  await expect(held(page).locator('.bi-name')).toHaveText('起動時に非常停止ボタンが押されたままです')
  await expect(held(page).locator('.bi-next')).toHaveText('戻してください')
  await expect(page.getByTestId('s00-advance')).toBeVisible()
  await expect(page.getByTestId('s00-advance')).toHaveClass(/dis/)
  // D123: 状態の帯に 1 か所だけ。W-3 には出さない
  await expect(page.getByTestId('w3-guide')).toHaveCount(0)
})

test('ボタンを戻すと案内が消える', async ({ page }) => {
  await gotoScreen(page, 'S00', { mode: 'INIT', state: 'CHECK', estop_hw: true })
  await expect(held(page)).toBeVisible()
  await setTestState(page, { estop_hw: false })
  await expect(held(page)).toHaveCount(0)
})

test('押されていない INIT では案内が出ない', async ({ page }) => {
  await gotoScreen(page, 'S00', { mode: 'INIT', state: 'CHECK', estop_hw: false })
  await expect(page.locator('#stateBand')).toBeAttached()
  await expect(held(page)).toHaveCount(0)
})

// 帯には閉じるボタンが無い（原因がある間は出し続ける）
test('戻してから押し直すと出し直す', async ({ page }) => {
  await gotoScreen(page, 'S00', { mode: 'INIT', state: 'CHECK', estop_hw: true })
  await setTestState(page, { estop_hw: false })
  await expect(held(page)).toHaveCount(0)
  await setTestState(page, { estop_hw: true })
  await expect(held(page)).toBeVisible()
})

test('INIT 以外 (IDLE) で押下されても起動時の案内は出ない', async ({ page }) => {
  await gotoScreen(page, 'S01', { mode: 'IDLE', state: 'NONE', estop_hw: true })
  await expect(page.locator('#stateBand')).toBeAttached()
  await expect(held(page)).toHaveCount(0)
})
