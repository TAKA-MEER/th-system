// D133: 非常停止の窓は「何が起きたか」の題と、番号つきの解除の手順を出す（画面／機体のボタン／両方）。
import { test, expect } from '@playwright/test'
import { gotoWithState, setTestState, setTestFault } from './helpers.js'

const UI = '画面の「非常停止」が押されました'
const HW = '機体の非常停止ボタンが押されました'
const BOTH = '画面と機体の非常停止が押されました'
const CHECK = '機体のまわりが安全か確かめる'
const KNOB = '機体のボタンを回して戻す'
const REL = '下の「非常停止を解除する」を押す'
const SINCE = { sec: Math.floor(new Date('2026-12-23T12:34:00').getTime() / 1000), nanosec: 0 }

const estop = (page) => page.locator('.win.fault.show')
const carry = (page) => page.locator('.win.carry.show')
const steps = (page) => page.getByTestId('estop-steps').locator('li')
const title = (win) => win.locator('header').first()

test('画面で押した: 題・手順 2 つ・時刻。絵は出さない', async ({ page }) => {
  await gotoWithState(page, { mode: 'ESTOP', state: 'NONE', estop_ui: true, estop_from_ui: true, since: SINCE })
  await expect(title(estop(page))).toHaveText(`${UI}12:34:00`)
  await expect(page.getByTestId('w1-time')).toHaveText('12:34:00')
  await expect(steps(page)).toHaveText([CHECK, REL])
  await expect(page.getByTestId('estop-knob-arrow')).toHaveCount(0)
  await expect(page.locator('#releaseBtn')).toBeVisible()
  await expect(page.getByTestId('w1-confirm')).toHaveCount(0)
})

test('機体のボタン（手押し）: 手順 2 つと「回して戻す」絵。解除の帯は出ない', async ({ page }) => {
  await gotoWithState(page, { mode: 'CARRY', state: 'NONE', estop_hw: true, since: SINCE })
  await expect(title(carry(page))).toHaveText(`${HW}12:34:00`)
  await expect(page.getByTestId('w2-time')).toHaveText('12:34:00')
  await expect(steps(page)).toHaveText([CHECK, KNOB])
  await expect(page.getByTestId('estop-knob-arrow')).toBeVisible()
  await expect(page.locator('#releaseBtn')).toBeHidden()
  await expect(page.getByTestId('w2-confirm')).toHaveCount(0)
})

test('両方: 手順 3 つ。片方ずつ解除すると題と手順がその場で変わる（手押し）', async ({ page }) => {
  await gotoWithState(page, { mode: 'CARRY', state: 'NONE', estop_hw: true, estop_ui: true })
  await expect(title(carry(page))).toContainText(BOTH)
  await expect(steps(page)).toHaveText([CHECK, KNOB, REL])
  await expect(page.locator('#releaseBtn')).toBeVisible()
  // ボタンを戻した: 画面の非常停止だけが残る。確認はまだ出ない
  await setTestState(page, { estop_hw: false })
  await expect(title(carry(page))).toContainText(UI)
  await expect(steps(page)).toHaveText([CHECK, REL])
  await expect(page.getByTestId('w2-confirm')).toHaveCount(0)
  // 画面の非常停止も解除: 解除した窓に変わって「確認」
  await setTestState(page, { estop_ui: false })
  await expect(page.getByTestId('w2-title')).toHaveText('非常停止を解除しました')
  await expect(page.getByTestId('w2-time')).toHaveCount(0)
  await expect(page.getByTestId('w2-confirm')).toBeVisible()
})

test('画面で止めたあと機体のボタンも押されたら「両方」に変わる（ESTOP のまま）', async ({ page }) => {
  await gotoWithState(page, { mode: 'ESTOP', state: 'NONE', estop_ui: true, estop_from_ui: true })
  await expect(title(estop(page))).toContainText(UI)
  await setTestState(page, { estop_hw: true })
  await expect(title(estop(page))).toContainText(BOTH)
  await expect(steps(page)).toHaveText([CHECK, KNOB, REL])
  await setTestState(page, { estop_ui: false, estop_hw: true })
  await expect(title(estop(page))).toContainText(HW)
  await expect(steps(page)).toHaveText([CHECK, KNOB])
})

test('ボタンが押されていない重大フォルトは、手順を出さず故障の名前と対処', async ({ page }) => {
  await gotoWithState(page, { mode: 'ESTOP', state: 'NONE', prev_mode: 'MANUAL' })
  await setTestFault(page, { active: true, fault_type: 'DRIVE_RUNAWAY', severity: 'CRITICAL' })
  await expect(page.getByTestId('w1-title')).toHaveText('非常停止')
  await expect(page.getByTestId('w1-cause')).toContainText('駆動の暴走')
  await expect(page.getByTestId('w1-action')).toBeVisible()
  await expect(page.getByTestId('estop-steps')).toHaveCount(0)
  await expect(page.getByTestId('w1-time')).toHaveCount(0)
})

test('始業点検で機体のボタンを確かめている間（OPCHECK）は窓を出さない（D71）', async ({ page }) => {
  await gotoWithState(page, { mode: 'OPCHECK', state: 'RUNNING_CHECK', estop_hw: true })
  await expect(page.locator('.win.carry')).toHaveCount(0)
  await expect(page.locator('.win.fault')).toHaveCount(0)
})

test('手押し中の通信断の文は、画面のボタンも押された非常停止の窓でも出る', async ({ page }) => {
  await gotoWithState(page, { mode: 'ESTOP', state: 'NONE', estop_ui: true, estop_from_ui: true, estop_hw: true })
  await setTestFault(page, { active: true, fault_type: 'ESP32_DISCONNECTED', severity: 'RECOVERABLE' })
  await expect(estop(page).getByTestId('w2-esp32-lost')).toContainText('非常停止ボタンの状態が分かりません')
})

const SIZES = [['横長', 1280, 720], ['縦長', 800, 1280]]
for (const [label, w, h] of SIZES) {
  for (const font of ['normal', 'xlarge']) {
    test(`${label}・文字 ${font}: 両方の窓がはみ出さず、非常停止と解除の帯が押せる`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h })
      await page.addInitScript((f) => localStorage.setItem('th.fontScale', f), font)
      await gotoWithState(page, { mode: 'CARRY', state: 'NONE', estop_hw: true, estop_ui: true, since: SINCE })
      await expect(carry(page)).toBeVisible()
      const box = await carry(page).boundingBox()
      expect(box.y + box.height).toBeLessThanOrEqual(h)
      expect(await carry(page).locator('.bodyw').evaluate((e) => [e.scrollWidth - e.clientWidth, e.scrollHeight - e.clientHeight])).toEqual([0, 0])
      // 題と時刻が同じ行に収まる（時刻が右端）
      const t = await page.getByTestId('w2-time').boundingBox()
      const head = await carry(page).locator('header').boundingBox()
      expect(t.x + t.width).toBeGreaterThan(head.x + head.width - 4)
      await page.locator('#estopBtn').click({ trial: true })
      await page.locator('#releaseBtn').click({ trial: true })
    })
  }
}
