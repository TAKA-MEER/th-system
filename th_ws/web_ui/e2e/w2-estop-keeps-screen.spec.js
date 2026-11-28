// D107（2026-11-28。Spec-webui §1「非常停止の見た目」・§4 の W-2）:
// 非常停止の窓は押したときの画面の上に出し、非常停止の間も画面を切り替えない
// （メインメニューへ移らない）。非常停止のボタンは押したあとも赤に黄の地のまま。
// 解除して「確認」で閉じたあとの行き先は従来どおり機体が戻した mode で決まる
// （復帰できる→その方式の一時停止の画面、できない→メインメニュー。§4.1・SM-3.1.1-11／-14）。
//
// 画面を残すようになったので、残った画面から走行の指令が出続けないことも縛る
// （以前は画面ごと外れて、アンマウントで 0 を送って止まっていた）。
//
// S-21 は __thTestScreen='S21'（main.jsx の上書き。ルーティングを通らない）では開かない。
// S-01 から mode AT_HOME で入り、MODE_TO_SCREEN の経路で S-21 を出す。
import { test, expect } from '@playwright/test'
import { gotoScreen, setTestState, downOnStick, jogPublishes } from './helpers.js'

const ESTOP_UI = { mode: 'ESTOP', state: 'NONE', estop_from_ui: true, estop_ui: true, estop_hw: false }
const estopBg = (page) => page.locator('#estopBtn').evaluate((e) => {
  const cs = getComputedStyle(e)
  return `${cs.backgroundColor} ${cs.backgroundImage}`
})

test('手動走行で非常停止にしても S-11 のまま・窓が出る・ボタンは赤のまま', async ({ page }) => {
  await gotoScreen(page, 'S11', { mode: 'MANUAL', state: 'RUN' })
  await expect(page.locator('#s11')).toBeVisible()
  const before = await estopBg(page)

  await page.locator('#estopBtn').click()
  await setTestState(page, { ...ESTOP_UI, prev_mode: 'MANUAL' })

  await expect(page.locator('.win.fault.show')).toBeVisible()
  await expect(page.locator('#s11')).toBeVisible()
  await expect(page.locator('#s01')).toHaveCount(0)
  await expect(page.locator('#screenName')).toHaveText('手動走行')
  await expect(page.locator('#estopBtn')).toHaveClass(/engaged/)
  expect(await estopBg(page)).toBe(before)
  // 残った画面には触れない
  expect(await page.locator('#body').getAttribute('inert')).not.toBeNull()
})

test('試験（当日）で非常停止にしても S-21 のまま・機体のボタン（CARRY）でも同じ', async ({ page }) => {
  await gotoScreen(page, 'S01', { mode: 'AT_HOME', state: 'IDLE_H', zone: 'IN' })
  await expect(page.locator('#screenName')).toHaveText('試験')
  const before = await estopBg(page)

  await page.locator('#estopBtn').click()
  await setTestState(page, { ...ESTOP_UI, prev_mode: 'AT_HOME' })
  await expect(page.locator('.win.fault.show')).toBeVisible()
  await expect(page.locator('#screenName')).toHaveText('試験')
  await expect(page.locator('#s01')).toHaveCount(0)
  expect(await estopBg(page)).toBe(before)

  await setTestState(page, { mode: 'CARRY', state: 'NONE', estop_ui: false, estop_hw: true, prev_mode: 'AT_HOME' })
  await expect(page.locator('#screenName')).toHaveText('試験')
  await expect(page.locator('#s01')).toHaveCount(0)
  expect(await estopBg(page)).toBe(before)
})

test('非常停止の間、残った画面のスティックは指令を出し続けない（0 を 1 回送って止まる）', async ({ page }) => {
  await gotoScreen(page, 'S11', { mode: 'MANUAL', state: 'RUN' })
  const stick = page.locator('#body .stick svg')
  await stick.waitFor()
  await downOnStick(page, stick, { offsetX: 0.45, offsetY: 0 })
  await page.waitForTimeout(400)
  expect((await jogPublishes(page, '/cmd_vel_manual_raw')).length).toBeGreaterThan(0)

  await setTestState(page, { ...ESTOP_UI, prev_mode: 'MANUAL' })
  await expect(page.locator('.win.fault.show')).toBeVisible()
  await expect(page.locator('#s11')).toBeVisible()
  const cmdsAt = (await jogPublishes(page, '/cmd_vel_manual_raw')).length
  const leasesAt = (await jogPublishes(page, '/ui/jog_lease')).length
  await page.waitForTimeout(700)
  const cmds = await jogPublishes(page, '/cmd_vel_manual_raw')
  const leases = await jogPublishes(page, '/ui/jog_lease')
  // 止めたあとは何も来ない。最後に送ったのは 0
  expect(cmds.length).toBe(cmdsAt)
  expect(leases.length).toBe(leasesAt)
  expect(cmds.at(-1).cmd).toEqual({ vx: 0, wz: 0 })
  await page.mouse.up()
})

test('解除して確認したあとは機体が戻した mode の画面（復帰できる→一時停止の画面・できない→メインメニュー）', async ({ page }) => {
  await gotoScreen(page, 'S11', { mode: 'MANUAL', state: 'RUN' })
  await setTestState(page, { ...ESTOP_UI, prev_mode: 'MANUAL' })
  await expect(page.locator('#s11')).toBeVisible()
  await setTestState(page, { mode: 'MANUAL', state: 'PAUSE', estop_ui: false })
  await expect(page.locator('#s11')).toBeVisible()
  await expect(page.locator('.win.fault.show')).toHaveCount(0)

  await setTestState(page, { ...ESTOP_UI, prev_mode: 'MANUAL' })
  await expect(page.locator('#s11')).toBeVisible()
  await setTestState(page, { mode: 'IDLE', state: 'NONE', estop_ui: false })
  await expect(page.locator('#s01')).toBeVisible()
})

test('押す前を覚えていない（非常停止の間に開き直した）ならメインメニューの上に窓', async ({ page }) => {
  await gotoScreen(page, 'S01', { ...ESTOP_UI, prev_mode: 'MANUAL' })
  await expect(page.locator('#s01')).toBeVisible()
  await expect(page.locator('.win.fault.show')).toBeVisible()
})
