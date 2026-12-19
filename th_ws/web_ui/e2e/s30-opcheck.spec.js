// e2e/s30-opcheck.spec.js — S-30 始業点検 (WP-UI-08). Binds the production
// send paths, not just source text:
//   - 一覧で選んで「確かめる」を押すと ui.check_item が送られる
//     （一覧の行を押すだけでは始めない。実行中は別の行を押すと切り替わる）
//   - ESTOP's はい/いいえ send /opcheck/answer
//   - MOTOR's hold buttons repeat /opcheck/motor_hold while held and send
//     NONE exactly once on every kind of release (pointerup, pointercancel,
//     tab hidden, screen unmount, leaving RUNNING_CHECK) -- and never while
//     the gate is closed at all.
//
// Uses a local goto helper instead of e2e/helpers.js's gotoScreen because
// this screen needs two extra test-mode seeds gotoScreen doesn't carry
// (window.__thTestOpcheckStatus, window.__thTestWheelSpeeds) plus a fixed
// window.__thTestOpcheckAnswer stub (a function, so it can't travel through
// addInitScript's serialized argument -- it's defined inline in the page
// script instead).
import { test, expect } from '@playwright/test'
import { stubTrigger } from './helpers.js'

async function gotoS30(page, { state, opcheckStatus, wheelSpeeds, imuCalib, scan, tunables } = {}) {
  await page.addInitScript(({ s, os, ws, ic, sc, tu }) => {
    if (ic != null) window.__thTestImuCalib = ic
    if (sc) window.__thTestScan = sc
    if (tu) window.__thTunableStubs = tu
    window.__thTestState = s
    window.__thTestScreen = 'S30'
    window.__thTestOpcheckAnswer = () => ({ accepted: true })
    if (os) window.__thTestOpcheckStatus = os
    if (ws) window.__thTestWheelSpeeds = ws
  }, { s: { mode: 'OPCHECK', state: 'LIST', ...state }, os: opcheckStatus, ws: wheelSpeeds, ic: imuCalib, sc: scan, tu: tunables })
  await page.goto('/')
}

// Dispatches a synthetic PointerEvent with an explicit, caller-chosen
// pointerId so pointerdown/pointerup/pointercancel always agree on identity
// (a real Playwright page.mouse.* pointerId isn't guaranteed to match what
// a follow-up dispatchEvent() would pick) -- same technique as
// e2e/s20-prep.spec.js's 2-finger pinch test.
async function firePointer(page, testId, type, id = 7) {
  await page.evaluate(({ testId, type, id }) => {
    const el = document.querySelector(`[data-testid="${testId}"]`)
    const rect = el.getBoundingClientRect()
    el.dispatchEvent(new PointerEvent(type, {
      pointerId: id, clientX: rect.x + rect.width / 2, clientY: rect.y + rect.height / 2,
      bubbles: true, cancelable: true,
    }))
  }, { testId, type, id })
}

async function motorHoldPublishes(page) {
  return page.evaluate(() => window.__thMotorHoldPublishes ?? [])
}

test('項目を選んで「確かめる」を押すと ui.check_item が実際に送られる', async ({ page }) => {
  await stubTrigger(page, { 'ui.check_item': { accepted: true } })
  await gotoS30(page, { state: { state: 'LIST' } })

  await page.getByTestId('s30-item-MOTOR').click()
  // 一覧の行を押すだけでは始めない（手順を見て「確かめる」で始める）。
  expect((await page.evaluate(() => window.__thTriggerCalls ?? [])).filter((c) => c.trigger !== 'ui.screen')).toEqual([])
  await page.getByTestId('s30-confirm').click()

  const calls = await page.evaluate(() => window.__thTriggerCalls ?? [])
  expect(calls.some((c) => c.trigger === 'ui.check_item' && c.argJson?.item === 'MOTOR')).toBeTruthy()
})

test('ESTOP: 押下→はい→解除→はい の流れで /opcheck/answer が2回送られる（estop_hw 中も操作できる）', async ({ page }) => {
  await gotoS30(page, {
    state: { state: 'RUNNING_CHECK', estop_hw: false },
    opcheckStatus: { item: 'ESTOP', result: 'UNKNOWN', detail: '', next_screen: '' },
  })

  await expect(page.getByTestId('s30-estop-step')).toContainText('押してください')
  await expect(page.getByTestId('s30-estop-yes')).toHaveCount(0)

  // 物理ボタン押下（estop_hw:true）。W-2/手押しウィンドウは mode==='CARRY' でしか
  // 開かないので、OPCHECK のままここへは被らない -- 「はい」が押せることで確かめる。
  await page.evaluate(() => window.__thSetTestState({ estop_hw: true }))
  await expect(page.getByTestId('s30-estop-step')).toContainText('一致していますか')
  await page.getByTestId('s30-estop-yes').click()

  let calls = await page.evaluate(() => window.__thOpcheckAnswerCalls ?? [])
  expect(calls).toContainEqual({ item: 'ESTOP', ok: true })

  await expect(page.getByTestId('s30-estop-step')).toContainText('解除してください')
  await page.evaluate(() => window.__thSetTestState({ estop_hw: false }))
  await expect(page.getByTestId('s30-estop-step')).toContainText('一致していますか')
  await page.getByTestId('s30-estop-yes').click()

  calls = await page.evaluate(() => window.__thOpcheckAnswerCalls ?? [])
  expect(calls.filter((c) => c.item === 'ESTOP' && c.ok === true).length).toBe(2)
})

test('ESTOP: いいえ で ok:false が送られる', async ({ page }) => {
  await gotoS30(page, {
    state: { state: 'RUNNING_CHECK', estop_hw: true },
    opcheckStatus: { item: 'ESTOP', result: 'UNKNOWN', detail: '', next_screen: '' },
  })
  await page.getByTestId('s30-estop-no').click()
  const calls = await page.evaluate(() => window.__thOpcheckAnswerCalls ?? [])
  expect(calls).toContainEqual({ item: 'ESTOP', ok: false })
})

test('LIST では MOTOR のホールドボタンは押せない（ゲート: 実行中ではない）', async ({ page }) => {
  await gotoS30(page, { state: { state: 'LIST' } })
  await page.getByTestId('s30-item-MOTOR').click()
  await expect(page.getByTestId('s30-motor-forward')).toBeDisabled()
})

// brief-a13（SG-A13）: 4 方向の済み／未は /opcheck/status の detail（done=...）から出す。
// 本番は runner が UNKNOWN の detail 先頭に進捗を載せる。
test('MOTOR: 4方向の済み/未が表示される（done= の進捗）', async ({ page }) => {
  await gotoS30(page, {
    state: { state: 'RUNNING_CHECK' },
    opcheckStatus: { item: 'MOTOR', result: 'UNKNOWN', detail: 'done=FORWARD hold=NONE', next_screen: '' },
  })
  await expect(page.getByTestId('s30-motor-dirs')).toBeVisible()
  await expect(page.getByTestId('s30-motor-dir-FORWARD')).toContainText('済')
  await expect(page.getByTestId('s30-motor-dir-BACK')).toContainText('未')
  await expect(page.getByTestId('s30-motor-dir-LEFT')).toContainText('未')
  await expect(page.getByTestId('s30-motor-dir-RIGHT')).toContainText('未')
})

test('MOTOR: 進捗が届くと済みが増える', async ({ page }) => {
  await gotoS30(page, {
    state: { state: 'RUNNING_CHECK' },
    opcheckStatus: { item: 'MOTOR', result: 'UNKNOWN', detail: 'done= hold=NONE', next_screen: '' },
  })
  await expect(page.getByTestId('s30-motor-dir-FORWARD')).toContainText('未')
  await page.evaluate(() => window.__thSetTestOpcheckStatus(
    { item: 'MOTOR', result: 'UNKNOWN', detail: 'done=FORWARD,BACK hold=NONE', next_screen: '' }))
  await expect(page.getByTestId('s30-motor-dir-FORWARD')).toContainText('済')
  await expect(page.getByTestId('s30-motor-dir-BACK')).toContainText('済')
  await expect(page.getByTestId('s30-motor-dir-LEFT')).toContainText('未')
})

test('MOTOR: 押している間 motor_hold が繰り返し送られ、離すと NONE で止まる（以後増えない）', async ({ page }) => {
  await gotoS30(page, {
    state: { state: 'RUNNING_CHECK' },
    opcheckStatus: { item: 'MOTOR', result: 'UNKNOWN', detail: '', next_screen: '' },
  })
  const btn = page.getByTestId('s30-motor-forward')
  await expect(btn).toBeVisible()

  await firePointer(page, 's30-motor-forward', 'pointerdown')
  await page.waitForTimeout(550) // >= 5 repeats at 100ms

  let pubs = await motorHoldPublishes(page)
  expect(pubs.filter((p) => p.data === 'FORWARD').length).toBeGreaterThanOrEqual(4)
  expect(pubs.every((p) => p.data === 'FORWARD')).toBeTruthy() // 離すまで NONE は出ていない

  await firePointer(page, 's30-motor-forward', 'pointerup')
  await page.waitForTimeout(30)
  pubs = await motorHoldPublishes(page)
  expect(pubs[pubs.length - 1].data).toBe('NONE')
  expect(pubs.filter((p) => p.data === 'NONE').length).toBe(1) // ちょうど1回

  const countAfterRelease = pubs.length
  await page.waitForTimeout(400)
  pubs = await motorHoldPublishes(page)
  expect(pubs.length).toBe(countAfterRelease) // 離した後は増えない
})

test('MOTOR: pointercancel でも NONE で止まる', async ({ page }) => {
  await gotoS30(page, {
    state: { state: 'RUNNING_CHECK' },
    opcheckStatus: { item: 'MOTOR', result: 'UNKNOWN', detail: '', next_screen: '' },
  })
  await firePointer(page, 's30-motor-back', 'pointerdown')
  await page.waitForTimeout(150)
  await firePointer(page, 's30-motor-back', 'pointercancel')
  await page.waitForTimeout(30)
  const pubs = await motorHoldPublishes(page)
  expect(pubs[pubs.length - 1].data).toBe('NONE')
  const countAfter = pubs.length
  await page.waitForTimeout(300)
  expect((await motorHoldPublishes(page)).length).toBe(countAfter)
})

test('MOTOR: タブが隠れる（visibilitychange）と NONE で止まる', async ({ page }) => {
  await gotoS30(page, {
    state: { state: 'RUNNING_CHECK' },
    opcheckStatus: { item: 'MOTOR', result: 'UNKNOWN', detail: '', next_screen: '' },
  })
  await firePointer(page, 's30-motor-left', 'pointerdown')
  await page.waitForTimeout(150)
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await page.waitForTimeout(30)
  const pubs = await motorHoldPublishes(page)
  expect(pubs[pubs.length - 1].data).toBe('NONE')
})

test('MOTOR: 状態が LIST に離脱すると NONE で止まる（画面はまだ開いたまま）', async ({ page }) => {
  await gotoS30(page, {
    state: { state: 'RUNNING_CHECK' },
    opcheckStatus: { item: 'MOTOR', result: 'UNKNOWN', detail: '', next_screen: '' },
  })
  await firePointer(page, 's30-motor-right', 'pointerdown')
  await page.waitForTimeout(150)
  await page.evaluate(() => window.__thSetTestState({ state: 'LIST' }))
  await page.waitForTimeout(30)
  const pubs = await motorHoldPublishes(page)
  expect(pubs[pubs.length - 1].data).toBe('NONE')
  expect(pubs.filter((p) => p.data === 'NONE').length).toBe(1)
})

test('MOTOR: 画面が unmount される（モードが変わる）と NONE で止まる', async ({ page }) => {
  await gotoS30(page, {
    state: { state: 'RUNNING_CHECK' },
    opcheckStatus: { item: 'MOTOR', result: 'UNKNOWN', detail: '', next_screen: '' },
  })
  await firePointer(page, 's30-motor-forward', 'pointerdown')
  await page.waitForTimeout(150)
  await page.evaluate(() => window.__thSetTestState({ mode: 'IDLE', state: 'NONE' }))
  await page.waitForTimeout(30)
  const pubs = await motorHoldPublishes(page)
  expect(pubs[pubs.length - 1].data).toBe('NONE')
})

test('MOTOR: 非常停止(estop_hw)が押されると保持中でも NONE で止まる', async ({ page }) => {
  await gotoS30(page, {
    state: { state: 'RUNNING_CHECK', estop_hw: false },
    opcheckStatus: { item: 'MOTOR', result: 'UNKNOWN', detail: '', next_screen: '' },
  })
  await firePointer(page, 's30-motor-back', 'pointerdown')
  await page.waitForTimeout(150)
  await page.evaluate(() => window.__thSetTestState({ estop_hw: true }))
  await page.waitForTimeout(30)
  const pubs = await motorHoldPublishes(page)
  expect(pubs[pubs.length - 1].data).toBe('NONE')
})

// SM-3.1.2-116/-117（2026-10-04）: 実行中の項目から抜けられる・別の項目へ移れる。
test('実行中に「中断」を押すと ui.abort が実際に送られる', async ({ page }) => {
  await stubTrigger(page, { 'ui.abort': { accepted: true } })
  await gotoS30(page, {
    state: { state: 'RUNNING_CHECK' },
    opcheckStatus: { item: 'LIDAR', result: 'UNKNOWN', detail: '', next_screen: '' },
  })
  await page.getByTestId('s30-abort').click()
  const calls = await page.evaluate(() => window.__thTriggerCalls ?? [])
  expect(calls.some((c) => c.trigger === 'ui.abort')).toBeTruthy()
})

test('実行中に一覧の別の項目を押すと、その項目で ui.check_item が送られ詳細が切り替わる', async ({ page }) => {
  await stubTrigger(page, { 'ui.check_item': { accepted: true } })
  await gotoS30(page, {
    state: { state: 'RUNNING_CHECK' },
    opcheckStatus: { item: 'LIDAR', result: 'UNKNOWN', detail: '', next_screen: '' },
  })
  await expect(page.getByTestId('s30-item-MOTOR')).toBeEnabled()
  await page.getByTestId('s30-item-MOTOR').click()
  const calls = await page.evaluate(() => window.__thTriggerCalls ?? [])
  expect(calls.some((c) => c.trigger === 'ui.check_item' && c.argJson?.item === 'MOTOR')).toBeTruthy()
  // status.item がまだ LIDAR でも、押した MOTOR の詳細（ホールドボタン）が出る
  await expect(page.getByTestId('s30-motor-forward')).toBeVisible()
})

test('実行中の項目そのものを押しても何も送らない', async ({ page }) => {
  await stubTrigger(page, { 'ui.check_item': { accepted: true } })
  await gotoS30(page, {
    state: { state: 'RUNNING_CHECK' },
    opcheckStatus: { item: 'LIDAR', result: 'UNKNOWN', detail: '', next_screen: '' },
  })
  await page.getByTestId('s30-item-LIDAR').click()
  const calls = await page.evaluate(() => window.__thTriggerCalls ?? [])
  expect(calls.some((c) => c.trigger === 'ui.check_item')).toBeFalsy()
})

test('一覧（LIST）では「やめる」は押せない（位置は保つ。実行中だけ）', async ({ page }) => {
  await gotoS30(page, { state: { state: 'LIST' } })
  await expect(page.getByTestId('s30-abort')).toBeVisible()
  await expect(page.getByTestId('s30-abort')).toBeDisabled()
})

// ---- SG-C13: IMU の校正状態・LiDAR のライブスキャンと死角マスク（Spec-checks.md §2.4 #3・#4）----
const RUNNING = (item) => ({ item, result: 'UNKNOWN', detail: '', next_screen: '' })

test('IMU: 校正状態 sys/gyro/accel/mag が届いた値で出て、値が変わると追従する', async ({ page }) => {
  // 0b11_10_01_00 = sys3 / gyro2 / accel1 / mag0
  await gotoS30(page, { state: { state: 'RUNNING_CHECK' }, opcheckStatus: RUNNING('IMU'), imuCalib: 0b11100100 })
  await page.getByTestId('s30-item-IMU').click()
  await expect(page.getByTestId('s30-imu-sys')).toContainText('3/3')
  await expect(page.getByTestId('s30-imu-gyro')).toContainText('2/3')
  await expect(page.getByTestId('s30-imu-accel')).toContainText('1/3')
  await expect(page.getByTestId('s30-imu-mag')).toContainText('0/3')
  await page.evaluate(() => window.__thSetTestImuCalib(0xff))
  await expect(page.getByTestId('s30-imu-mag')).toContainText('3/3')
  await expect(page.getByTestId('s30-imu-gyro')).toContainText('3/3')
})

test('IMU: 校正状態がまだ届かないときはデータ待ち', async ({ page }) => {
  await gotoS30(page, { state: { state: 'RUNNING_CHECK' }, opcheckStatus: RUNNING('IMU') })
  await page.getByTestId('s30-item-IMU').click()
  await expect(page.getByTestId('s30-imu-calib-waiting')).toBeVisible()
})

// 前方 (0°) と左 (+90°) に 1 点ずつ。左 (80〜100°) が死角マスク。
const SCAN = { angle_min: 0, angle_increment: Math.PI / 2, range_min: 0.1, range_max: 10,
  ranges: [1.0, 1.0, null, null] }

test('LIDAR: 生スキャンが出て、機体の死角マスク（registry の値）が扇で重なる。マスク内の点は濃い色', async ({ page }) => {
  await gotoS30(page, {
    state: { state: 'RUNNING_CHECK' }, opcheckStatus: RUNNING('LIDAR'), scan: SCAN,
    tunables: { lidar_filter: { values: { blind_angle_ranges: [80, 100, 170, 190] } } },
  })
  await page.getByTestId('s30-item-LIDAR').click()
  await expect(page.getByTestId('s30-lidar-view')).toBeVisible()
  await expect(page.getByTestId('s30-lidar-mask-wedge')).toHaveCount(2)
  // 90° の点だけがマスクの内側（濃い色）、0° の点は外側
  await expect(page.locator('[data-testid="s30-lidar-view"] circle[fill="#333a48"]')).toHaveCount(1)
})

test('LIDAR: マスクの値が変われば扇も変わる（画面に直書きしていない）', async ({ page }) => {
  await gotoS30(page, {
    state: { state: 'RUNNING_CHECK' }, opcheckStatus: RUNNING('LIDAR'), scan: SCAN,
    tunables: { lidar_filter: { values: { blind_angle_ranges: [40, 50] } } },
  })
  await page.getByTestId('s30-item-LIDAR').click()
  await expect(page.getByTestId('s30-lidar-mask-wedge')).toHaveCount(1)
  await expect(page.locator('[data-testid="s30-lidar-view"] circle[fill="#333a48"]')).toHaveCount(0)
})

test('LIDAR: マスクを取得できないときは扇を出さず、取得できない旨を出す', async ({ page }) => {
  await gotoS30(page, { state: { state: 'RUNNING_CHECK' }, opcheckStatus: RUNNING('LIDAR'), scan: SCAN })
  await page.getByTestId('s30-item-LIDAR').click()
  await expect(page.getByTestId('s30-lidar-mask-unknown')).toBeVisible()
  await expect(page.getByTestId('s30-lidar-mask-wedge')).toHaveCount(0)
})

test('LIDAR: 始める前のプレビューでも、機体から 1 m 以上離れるよう案内する', async ({ page }) => {
  await gotoS30(page, { state: { state: 'LIST' } })
  await page.getByTestId('s30-item-LIDAR').click()
  await expect(page.getByTestId('s30-lidar-keep-away')).toHaveText('機体から 1 m 以上離れてください')
  await expect(page.getByTestId('s30-steps')).toContainText('機体から 1 m 以上離れてください')
})

test('LIDAR: 確かめている間も、機体から 1 m 以上離れるよう案内する', async ({ page }) => {
  await gotoS30(page, {
    state: { state: 'RUNNING_CHECK' }, opcheckStatus: RUNNING('LIDAR'), scan: SCAN,
    tunables: { lidar_filter: { values: { blind_angle_ranges: [80, 100] } } },
  })
  await page.getByTestId('s30-item-LIDAR').click()
  await expect(page.getByTestId('s30-lidar-keep-away')).toHaveText('機体から 1 m 以上離れてください')
})

// --- 判定の保持表示（Spec-webui §3.12「結果」/ 2026-10-12 決定）---
// 実機と同じ順序: 判定（/opcheck/status の最終）が先に届き、その後 state が
// RUNNING_CHECK -> LIST へ変わる（state_manager は effect を先、state を後に publish）。
// 判定の後に opcheck_runner は同じ項目の UNKNOWN を 100ms ごとに流し続ける。
async function finishRun(page, item, result, detail, nextScreen = '', basis = null) {
  await page.evaluate(() => window.__thSetTestState({ state: 'RUNNING_CHECK' }))
  await page.evaluate((v) => window.__thSetTestOpcheckStatus({ item: v.item, result: 'UNKNOWN', detail: '', next_screen: '' }), { item })
  // basis は機体が最終判定にだけ載せる basis_json（JSON 文字列）。null は古い機体（フィールド無し）。
  await page.evaluate((v) => {
    const msg = { item: v.item, result: v.result, detail: v.detail, next_screen: v.nextScreen }
    if (v.basis != null) msg.basis_json = JSON.stringify(v.basis)
    window.__thSetTestOpcheckStatus(msg)
  }, { item, result, detail, nextScreen, basis })
  await page.evaluate((v) => window.__thSetTestOpcheckStatus({ item: v.item, result: 'UNKNOWN', detail: '', next_screen: '' }), { item })
  await page.evaluate(() => window.__thSetTestState({ state: 'LIST' }))
}

test('結果の保持: IMU WARN と LiDAR NG は LIST に戻っても「戻る」まで残り、校正へ導線も出る', async ({ page }) => {
  await stubTrigger(page, { 'ui.check_item': { accepted: true } })
  await gotoS30(page, { state: { state: 'LIST' } })
  await expect(page.getByTestId('s30-held-result')).toHaveCount(0)

  await finishRun(page, 'IMU', 'WARN', 'needs_calibration', 'imu_calib')
  const panel = page.getByTestId('s30-held-result')
  await expect(panel).toBeVisible()
  await expect(panel).toContainText('校正が必要です')
  await expect(panel.getByTestId('s30-goto-calib')).toBeVisible()
  await expect(panel).toContainText('要確認')

  await page.getByTestId('s30-held-back').click()
  await expect(panel).toHaveCount(0)

  await finishRun(page, 'LIDAR', 'NG', 'blind_mismatch', 'lidar_calib')
  await expect(panel).toBeVisible()
  await expect(panel).toContainText('NG')
  await expect(panel).toContainText('人や物が近いと NG になります。1 m 以上離れて、もう一度確かめてください。離れても NG なら校正してください')
  await expect(panel.getByTestId('s30-goto-calib')).toBeVisible()
  // 放置しても機体へは何も送らない（ui.check_item / ui.abort を余計に出さない）
  await page.waitForTimeout(500)
  await expect(panel).toBeVisible()
  const calls = await page.evaluate(() => window.__thTriggerCalls ?? [])
  expect(calls.filter((c) => c.trigger === 'ui.check_item' || c.trigger === 'ui.abort')).toHaveLength(0)
})

test('結果の保持: 「戻る」で消える', async ({ page }) => {
  await gotoS30(page, { state: { state: 'LIST' } })
  await finishRun(page, 'IMU', 'OK', '')
  await expect(page.getByTestId('s30-held-result')).toBeVisible()
  await page.getByTestId('s30-held-back').click()
  await expect(page.getByTestId('s30-held-result')).toHaveCount(0)
})

test('結果の保持: 別の項目を押すと消える', async ({ page }) => {
  await stubTrigger(page, { 'ui.check_item': { accepted: true } })
  await gotoS30(page, { state: { state: 'LIST' } })
  await finishRun(page, 'LIDAR', 'NG', 'blind_mismatch', 'lidar_calib')
  await expect(page.getByTestId('s30-held-result')).toBeVisible()
  await page.getByTestId('s30-item-IMU').click()
  await expect(page.getByTestId('s30-held-result')).toHaveCount(0)
})

// --- 判定の根拠（Spec-webui §3.12「判定の根拠」/ 2026-10-13 決定）---
// 機体（opcheck_runner）が最終判定の CheckStatus.basis_json に載せる形をそのまま流す。
const LIDAR_NG_BASIS = [
  { key: 'coverage_gap_deg', value: 25, threshold: 20, unit: 'deg', cmp: 'lt', ok: false },
  { key: 'scan_period_s', value: 0.1, threshold: 2, unit: 's', cmp: 'le', ok: true },
  { key: 'blind_offset_deg', value: null, threshold: 5, unit: 'deg', cmp: 'le', ok: true },
]
const IMU_WARN_BASIS = [
  { key: 'imu_bias', value: 0.0004, threshold: 0.2, unit: 'rad/s', cmp: 'le', ok: true },
  { key: 'calib_sys', value: 3, threshold: 3, unit: '', cmp: 'ge', ok: true },
  { key: 'calib_gyro', value: 3, threshold: 3, unit: '', cmp: 'ge', ok: true },
  { key: 'calib_accel', value: 2, threshold: 3, unit: '', cmp: 'ge', ok: false },
  { key: 'calib_mag', value: 0, threshold: 3, unit: '', cmp: 'ge', ok: false },
  { key: 'imu_max_wz', value: 0.002, threshold: 10, unit: 'rad/s', cmp: 'le', ok: true },
]

test('判定の根拠: LiDAR NG は測った値と基準が並び、基準を外れた項目だけ強調され、「戻る」まで残る', async ({ page }) => {
  await gotoS30(page, { state: { state: 'LIST' } })
  await finishRun(page, 'LIDAR', 'NG', 'coverage_gap', 'lidar_calib', LIDAR_NG_BASIS)
  const panel = page.getByTestId('s30-held-result')
  await expect(panel).toBeVisible()
  const gap = panel.getByTestId('s30-basis-coverage_gap_deg')
  await expect(gap).toContainText('無効帯の最大幅')
  await expect(gap).toContainText('25°')
  await expect(gap).toContainText('20° 未満')
  await expect(panel.getByTestId('s30-basis-scan_period_s')).toContainText('0.1 秒')
  await expect(panel.getByTestId('s30-basis-scan_period_s')).toContainText('2 秒以内')
  await expect(panel.getByTestId('s30-basis-blind_offset_deg')).toContainText('測れず')
  // 強調は基準を外れた項目だけ（判定と同じ NG のトーンの pill）
  await expect(gap).toHaveAttribute('data-ok', 'false')
  await expect(gap).toHaveClass(/out/)
  await expect(panel.locator('tr[data-ok="false"]')).toHaveCount(1)
  await expect(panel.locator('[data-testid="s30-basis"] tr.out')).toHaveCount(1)
  // 判定の後に UNKNOWN が流れ続けても、時間が経っても残る
  await page.waitForTimeout(500)
  await expect(gap).toBeVisible()
  await page.getByTestId('s30-held-back').click()
  await expect(panel).toHaveCount(0)
})

test('判定の根拠: IMU WARN は校正状態(判定時点の値)が残り、足りない校正だけ強調される', async ({ page }) => {
  await gotoS30(page, { state: { state: 'LIST' } })
  await finishRun(page, 'IMU', 'WARN', 'needs_calibration', 'imu_calib', IMU_WARN_BASIS)
  const panel = page.getByTestId('s30-held-result')
  await expect(panel.getByTestId('s30-basis-calib_sys')).toContainText('3')
  await expect(panel.getByTestId('s30-basis-calib_mag')).toContainText('校正 mag')
  await expect(panel.getByTestId('s30-basis-calib_mag')).toContainText('3 以上')
  await expect(panel.getByTestId('s30-basis-imu_bias')).toContainText('0.000 rad/s')
  const bad = panel.locator('tr[data-ok="false"]')
  await expect(bad).toHaveCount(2) // accel と mag だけ
  await expect(panel.getByTestId('s30-basis-calib_accel')).toHaveClass(/out/)
  await expect(panel.getByTestId('s30-basis-calib_sys')).not.toHaveClass(/out/)
  await expect(panel.getByTestId('s30-goto-calib')).toBeVisible()
})

test('判定の根拠: 基準を満たしていれば強調は出ない', async ({ page }) => {
  await gotoS30(page, { state: { state: 'LIST' } })
  await finishRun(page, 'LIDAR', 'OK', '', '', [
    { key: 'coverage_gap_deg', value: 7.5, threshold: 20, unit: 'deg', cmp: 'lt', ok: true },
  ])
  const panel = page.getByTestId('s30-held-result')
  await expect(panel.getByTestId('s30-basis-coverage_gap_deg')).toContainText('7.5°')
  await expect(panel.locator('tr[data-ok="false"]')).toHaveCount(0)
})

test('判定の根拠: 根拠の無い機体(basis_json なし)は従来どおり判定と理由だけ出る', async ({ page }) => {
  await gotoS30(page, { state: { state: 'LIST' } })
  await finishRun(page, 'LIDAR', 'NG', 'blind_mismatch', 'lidar_calib')
  const panel = page.getByTestId('s30-held-result')
  await expect(panel).toBeVisible()
  await expect(panel.getByTestId('s30-basis')).toHaveCount(0)
  await expect(panel).toContainText('NG')
})

// UIR-F4: 何も選んでいなければ、まだ OK でない最初の項目を選んでおく（モックアップは常にどれかを選んでいる）。
// 手順の文が一覧の下に最初から出るので、点検を始めても一覧と手順の枠が伸び縮みしない
test('一覧: 開いたときにまだ OK でない最初の項目が選ばれ、手順の文が出て「確かめる」を押せる', async ({ page }) => {
  await stubTrigger(page, { 'ui.check_item': { accepted: true } })
  await page.addInitScript(() => {
    window.__thTestState = { mode: 'OPCHECK', state: 'LIST' }
    window.__thTestScreen = 'S30'
  })
  await page.goto('/')
  await expect(page.getByTestId('s30-item-ESTOP')).toHaveClass(/\bon\b/)
  await expect(page.getByTestId('s30-steps')).toBeVisible()
  await page.getByTestId('s30-confirm').click()
  const calls = await page.evaluate(() => window.__thTriggerCalls ?? [])
  expect(calls.some((c) => c.trigger === 'ui.check_item' && c.argJson?.item === 'ESTOP')).toBeTruthy()
})

test('LiDAR: 機体の知らせが 5 秒途切れたら、応答なしと次にすることを出す（届いている間は出さない）', async ({ page }) => {
  await gotoS30(page, { state: { state: 'RUNNING_CHECK' }, opcheckStatus: RUNNING('LIDAR') })
  await expect(page.getByTestId('s30-body')).toContainText('測っています')
  for (let i = 0; i < 7; i += 1) {
    await page.waitForTimeout(1000)
    await page.evaluate((s) => window.__thSetTestOpcheckStatus({ ...s }), RUNNING('LIDAR'))
  }
  await expect(page.getByTestId('s30-no-reply')).toHaveCount(0)
  await expect(page.getByTestId('s30-no-reply')).toContainText('やめる', { timeout: 8000 })
})

// #90: 非常停止の「戻す」の絵は、ボタンのまわりを回る楕円の矢印。
// 右へひねる＝上から見て時計回りなので、手前（下側）の弧は右から左へ動き、左寄りに左向きの矢じりを置く。
// 押す側は下向きの矢印のまま。
function parsePoints(points) {
  return points.trim().split(/\s+/).map((p) => p.split(',').map(Number))
}

// 矢じりの三角形のうち、他の 2 点を結ぶ辺から最も遠い頂点が先端（形から向きを判定する）。
function arrowheadTip(points) {
  let tip = null
  let far = -1
  for (let i = 0; i < points.length; i += 1) {
    const p = points[i]
    const a = points[(i + 1) % points.length]
    const b = points[(i + 2) % points.length]
    const area2 = Math.abs((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]))
    const h = area2 / Math.hypot(b[0] - a[0], b[1] - a[1])
    if (h > far) { far = h; tip = p }
  }
  return { tip, roots: points.filter((p) => p !== tip) }
}

test('ESTOP: 「戻す」の絵はボタンのまわりを回る楕円の矢印で、手前の左寄りに左向きの矢じりがある (#90)', async ({ page }) => {
  await gotoS30(page, { state: { state: 'LIST' } })
  const back = page.getByTestId('s30-estop-release-arrow-back')
  const front = page.getByTestId('s30-estop-release-arrow')
  await expect(back).toHaveCount(1)
  await expect(front).toHaveCount(1)

  // 楕円の輪: 奥と手前の弧を合わせた幅が高さより十分大きい（横長の輪）
  const ring = await page.evaluate(() => {
    const box = (id) => document.querySelector(`[data-testid="${id}"]`).getBBox()
    const a = box('s30-estop-release-arrow-back')
    const b = box('s30-estop-release-arrow')
    return {
      width: Math.max(a.x + a.width, b.x + b.width) - Math.min(a.x, b.x),
      height: Math.max(a.y + a.height, b.y + b.height) - Math.min(a.y, b.y),
    }
  })
  expect(ring.width).toBeGreaterThan(ring.height * 2)

  // 手前の弧は中心より下だけなので、その bbox の上端が楕円の中心の高さ
  const centerY = await front.evaluate((el) => el.getBBox().y)
  const points = parsePoints(await page.getByTestId('s30-estop-release-arrowhead').getAttribute('points'))
  const { tip, roots } = arrowheadTip(points)
  expect(roots).toHaveLength(2)
  // 左向き: 先端の x が根元 2 点の x より小さい
  expect(tip[0]).toBeLessThan(roots[0][0])
  expect(tip[0]).toBeLessThan(roots[1][0])
  // 手前: 先端も根元の中点も楕円の中心より下
  expect(tip[1]).toBeGreaterThan(centerY)
  expect((roots[0][1] + roots[1][1]) / 2).toBeGreaterThan(centerY)
})

test('ESTOP: 「押す」の絵は下向きの矢印のまま (#90)', async ({ page }) => {
  await gotoS30(page, { state: { state: 'LIST' } })
  const push = page.getByTestId('s30-estop-push-arrow')
  await expect(push).toHaveCount(1)
  await expect(push).toHaveAttribute('d', 'M100 10v60M80 50l20 22 20-22')
})
