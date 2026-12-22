// C-2 (DetailedDesign-wp1.md WP-CARRY-01 §4.3, §7): while in CARRY, the UI
// E-Stop button must not be hidden, must look like it won't work, and W-2
// must say the drive is already cut.
//
// This does NOT go through /system/trigger. The UI estop's own safety path
// is /safety/estop_ui, published unconditionally by AppShell.jsx while the
// button is held (DetailedDesign-safety.md §6.2: th_state must never sit on
// that path -- it must stay able to cut drive even if the FSM hangs).
// state_manager separately subscribes to that same topic and, in CARRY,
// rejects the resulting ui.estop.press event via C-06r
// (test_state_core.py::test_estop_in_carry_rejected), republishing
// reject_reason_key = estop_disabled_in_carry through
// SystemState.last_reject_reason (DetailedDesign-state.md :764). Windows.jsx
// only reads that field back out -- it never calls a service to get it.
//
// This spec has no rosbridge backend (helpers.js -- U-3), so the click
// itself is a no-op wire-wise; setTestState() after it stands in for
// state_manager's side of that round-trip.
//
// Button visibility/clickability in CARRY is already covered by
// estop-clickable.spec.js; W-2's lack of a dismiss control while estop_hw
// stays pressed is already covered by w2-cannot-close.spec.js. This file
// only adds what C-2 needs on top of those.
import { test, expect } from '@playwright/test'
import { gotoWithState, setTestState, setTestFault, setTestActiveFaults } from './helpers.js'

// UIR-F1（Spec-webui §4 W-2・モックアップ abWindow の carry）: 窓は題「機体の非常停止ボタンが押されました」と戻し方の手順。
// 以前の「駆動は既に切れています」は窓から外した（画面の非常停止を押して機体が拒んだときだけ理由を出す。下の試験）。
test('W-2 (機体のボタン) は題「機体の非常停止ボタンが押されました」と戻し方の手順を出し、ヘッダは「機体の非常停止ボタン」', async ({ page }) => {
  await gotoWithState(page, { mode: 'CARRY', estop_hw: true })
  await expect(page.getByTestId('w2-title')).toContainText('機体の非常停止ボタンが押されました')
  await expect(page.locator('.win.carry.show')).toContainText('機体のボタンを回して戻す')
  await expect(page.getByTestId('band-item')).toHaveText(['機体の非常停止ボタン'])
  await expect(page.locator('#modePill')).toHaveText('非常停止中')
})

test('W-2 says ESP32 is disconnected, so the button state is unknown and cannot be released (2026-11-10)', async ({ page }) => {
  // 実機: 物理非常停止を押したまま ESP32 が切れ、ボタンを戻しても解除できなかった。
  // 原因が W-2 の裏のフォルト表示にしか出なかった。
  await gotoWithState(page, { mode: 'CARRY', estop_hw: true })
  const carryWin = page.locator('.win.carry.show')
  const note = carryWin.getByTestId('w2-esp32-lost')
  await expect(note).toHaveCount(0)

  await setTestFault(page, { active: true, fault_type: 'ESP32_DISCONNECTED', severity: 'RECOVERABLE' })
  await expect(note).toHaveText('走行制御MCU との通信が切れているため、非常停止ボタンの状態が分かりません。ボタンを戻しても解除できません')

  // フォルトが解消したら文言は消える。
  await setTestFault(page, { active: false, fault_type: 'ESP32_DISCONNECTED', severity: 'RECOVERABLE' })
  await expect(note).toHaveCount(0)
})

test('LIDAR_LOST が後から来ても、active_faults に ESP32_DISCONNECTED があれば W-2 に出す (2026-11-10)', async ({ page }) => {
  // 実機: ラズパイの電源断で LIDAR_LOST と ESP32_DISCONNECTED が同時に立ち、
  // /safety/fault の最新が LIDAR_LOST だと W-2 の文言が出なかった。
  await gotoWithState(page, { mode: 'CARRY', estop_hw: true })
  const note = page.locator('.win.carry.show').getByTestId('w2-esp32-lost')
  await expect(note).toHaveCount(0)

  await setTestActiveFaults(page, ['ESP32_DISCONNECTED'])
  await setTestFault(page, { active: true, fault_type: 'LIDAR_LOST', severity: 'RECOVERABLE' })
  await expect(note).toHaveText('走行制御MCU との通信が切れているため、非常停止ボタンの状態が分かりません。ボタンを戻しても解除できません')

  // ESP32 が集合から消えたら（LIDAR_LOST だけ残る）文言も消える。
  await setTestActiveFaults(page, ['LIDAR_LOST'])
  await expect(note).toHaveCount(0)
})

test('pressing the UI estop in CARRY surfaces estop_disabled_in_carry via SystemState.last_reject_reason', async ({ page }) => {
  await gotoWithState(page, { mode: 'CARRY', estop_hw: true })

  await page.locator('#estopBtn').click()
  // Stand-in for state_manager's C-06r rejection reaching this client
  // through /system/state (see file header).
  await setTestState(page, { last_reject_reason: 'estop_disabled_in_carry' })

  await expect(page.locator('.win.carry.show')).toContainText('非常停止中は非常停止を操作できません')
})

test('the estop button does not visually claim success (no "engaged" look) while in CARRY', async ({ page }) => {
  await gotoWithState(page, { mode: 'CARRY', estop_hw: true })

  const estopBtn = page.locator('#estopBtn')
  await estopBtn.click()

  // .engaged is the class a *genuinely accepted* press gets (theme.css
  // #estopBtn.engaged). Getting it here would visually claim the press
  // worked when C-06r actually rejected it -- worse than a plainly inert
  // button (the packet's own rationale for C-2). CARRY instead gets its
  // own disabled-in-carry look (theme.css), and the button stays enabled
  // and unhidden -- the safety-path publish to /safety/estop_ui must not
  // be blocked by the UI (§6.2).
  await expect(estopBtn).not.toHaveClass(/engaged/)
  await expect(estopBtn).toHaveClass(/disabled-in-carry/)
  await expect(estopBtn).toBeEnabled()
})

// #90: W-2 のアイコンも、ドームのまわりを回る楕円の矢印（上から見て時計回り＝手前は右から左へ、左寄りに左向きの矢じり）。
// 線だけのアイコンなので奥の弧は描かない（描くと左右の耳に見える）。手前の弧と矢じりだけ。
function parsePoints(points) {
  return points.trim().split(/\s+/).map((p) => p.split(',').map(Number))
}

test('W-2 のアイコンはドームのまわりを回る楕円の矢印で、手前の左寄りに左向きの矢じりがある (#90)', async ({ page }) => {
  await gotoWithState(page, { mode: 'CARRY', estop_hw: true })
  const win = page.locator('.win.carry.show')
  const front = win.getByTestId('estop-knob-arrow')
  await expect(front).toHaveCount(1)

  // 手前の弧の幅が高さより十分大きい（横長の輪）
  const ring = await front.evaluate((el) => {
    const b = el.getBBox()
    return { width: b.width, height: b.height }
  })
  expect(ring.width).toBeGreaterThan(ring.height * 2)

  // 手前の弧は中心より下だけなので、その bbox の上端が楕円の中心の高さ
  const centerY = await front.evaluate((el) => el.getBBox().y)
  // points の先頭が矢じりの先端、残り 2 点が根元（実装の約束）
  const points = parsePoints(await win.getByTestId('estop-knob-arrowhead').getAttribute('points'))
  const [tip, ...roots] = points
  expect(roots).toHaveLength(2)
  expect(tip[0]).toBeLessThan(roots[0][0])
  expect(tip[0]).toBeLessThan(roots[1][0])
  expect(tip[1]).toBeGreaterThan(centerY)
  expect((roots[0][1] + roots[1][1]) / 2).toBeGreaterThan(centerY)
})
