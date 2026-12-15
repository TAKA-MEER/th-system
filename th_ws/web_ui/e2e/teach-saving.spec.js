// 2026-12-15（SM-3.1.2-016・-151〜-155）: 教示の保存は書き出しが終わるまで抜けられない。
// 機体は「保存」で SAVING、「保存して終了」・保存中の「終了」で SAVING_EXIT に入る。
// 画面側の縛り:
//   - SAVING: S-12／S-13 の主表示に「保存しています…」。「保存」は押せず理由は「保存中です」。
//     「保存されていません」は出さない。スティックの拒否（teach_saving）は理由に出す。
//   - SAVING_EXIT: W-4 を機体の状態から出す（再読込でも出る）。題「保存しています」・ボタン無し。
//     IDLE になったら閉じる（古い 2 択が出直さない）。失敗で FINISH に戻ったら 3 つのボタンと失敗の文。
//   - 非常停止（W-1）が優先される。
// 本番の購読 hook（useSaveConfirm -> Windows）を通す。ソケットは張らず TEST_MODE の種で駆動する。
// 変異: AppShell の savingExit を外す／useSaveConfirm の finishAnsweredAt を単純な真偽に戻す／
// S-12・S-13 の savingState を外すと赤くなる。
import { test, expect } from '@playwright/test'

async function open(page, { mode, screen, state, extra = {} }) {
  await page.addInitScript(({ mode, screen, state, extra }) => {
    window.__thTestState = { mode, state, tracker_enabled: true, since: { sec: 1000, nanosec: 0 }, ...extra }
    window.__thTestScreen = screen
    window.__thTestRouteStatus = { points: 12, saved: false, state, recorded_m: 5.0, elapsed_sec: 30 }
    window.__thTestTrigger = { 'ui.save': { accepted: true }, 'ui.discard': { accepted: true }, 'ui.finish_cancel': { accepted: true } }
  }, { mode, screen, state, extra })
  await page.goto('/')
}
const set = (page, patch) => page.evaluate((p) => window.__thSetTestState(p), patch)
const calls = (page) => page.evaluate(() => (window.__thTriggerCalls ?? []).map((c) => c.trigger))

for (const [mode, screen, p] of [['TEACH_MANUAL', 'S13', 's13'], ['TEACH_FOLLOW', 'S12', 's12']]) {
  test(`${mode}: SAVING の間は「保存しています…」を出し、保存済み・未保存の注記を出さない`, async ({ page }) => {
    await open(page, { mode, screen, state: 'SAVING' })
    await expect(page.getByTestId(`${p}-saving`)).toHaveText('保存しています…')
    await expect(page.getByTestId(`${p}-saved`)).toHaveCount(0)
    await expect(page.getByTestId(`${p}-save-failed`)).toHaveCount(0)
    // 「保存」は押せない（押すと理由が出て、機体へは何も送らない）
    const save = page.getByTestId(`${p}-save`)
    await save.click({ force: true })
    expect(await calls(page)).not.toContain('ui.save')
    await expect(page.getByTestId(`${p}-save-reason`)).toContainText('保存中です')
    // 書き出しが終わって SAVED になれば「保存しています」は消える
    await set(page, { state: 'SAVED' })
    await expect(page.getByTestId(`${p}-saving`)).toHaveCount(0)
  })

  test(`${mode}: SAVING 中のスティックの拒否（teach_saving）は理由として出る`, async ({ page }) => {
    await open(page, { mode, screen, state: 'SAVING', extra: { last_reject_reason: 'teach_saving' } })
    await expect(page.getByTestId(`${p}-reject-reason`)).toContainText('保存中です')
  })

  test(`${mode}: SAVING の間も「終了」は押せる（機体が SAVING_EXIT で待つ）`, async ({ page }) => {
    await open(page, { mode, screen, state: 'SAVING' })
    await expect(page.getByTestId(`${p}-finish`)).toBeEnabled()
    await page.getByTestId(`${p}-finish`).click()
    await expect.poll(() => calls(page)).toContain('ui.finish')
  })
}

test('S-12: SAVING の間は走行する・向くも押せない', async ({ page }) => {
  await open(page, { mode: 'TEACH_FOLLOW', screen: 'S12', state: 'SAVING' })
  await expect(page.getByTestId('s12-face')).toBeDisabled()
  await page.getByTestId('s12-face').click({ force: true })
  await expect(page.getByTestId('s12-face-reason')).toContainText('保存中です')
  expect(await calls(page)).not.toContain('ui.confirm')
})

test('SAVING_EXIT の間は W-4「保存しています」をボタン無しで出す（状態から。再読込でも）', async ({ page }) => {
  await open(page, { mode: 'TEACH_MANUAL', screen: 'S13', state: 'SAVING_EXIT' })
  const w = page.getByTestId('w4-saving')
  await expect(w).toBeVisible()
  await expect(w).toContainText('保存しています')
  await expect(page.getByTestId('w4-saving-body')).toHaveText('経路と地図を保存しています。終わったらメインメニューに戻ります')
  await expect(page.getByTestId('w4-save-ask')).toHaveCount(0)
  await expect(page.getByTestId('w4-save-yes')).toHaveCount(0)
  await expect(page.getByTestId('w4-save-cancel')).toHaveCount(0)
  // 成功して IDLE になれば閉じる。古い 2 択の W-4 は出直さない
  await set(page, { mode: 'IDLE', state: 'NONE', since: { sec: 1001, nanosec: 0 } })
  await expect(w).toHaveCount(0)
  await expect(page.getByTestId('w4-save-ask')).toHaveCount(0)
})

test('FINISH →「保存して終了」→ SAVING_EXIT → 失敗で FINISH に戻ると、3 つのボタンと失敗の文を出し直す', async ({ page }) => {
  await open(page, { mode: 'TEACH_MANUAL', screen: 'S13', state: 'FINISH' })
  await page.getByTestId('w4-save-yes').click()
  await expect.poll(() => calls(page)).toContain('ui.save')
  await expect(page.getByTestId('w4-save-ask')).toHaveCount(0)   // 答えたあとは隠れる
  await set(page, { state: 'SAVING_EXIT', since: { sec: 1001, nanosec: 0 } })
  await expect(page.getByTestId('w4-saving')).toBeVisible()
  await set(page, { state: 'FINISH', since: { sec: 1002, nanosec: 0 } })
  await expect(page.getByTestId('w4-saving')).toHaveCount(0)
  await expect(page.getByTestId('w4-save-ask')).toBeVisible()
  await expect(page.getByTestId('w4-save-cancel')).toHaveText('やめる')
  await expect(page.getByTestId('w4-save-yes')).toHaveText('保存して終了')
  await expect(page.getByTestId('w4-save-error')).toBeVisible()
})

test('SAVING_EXIT から FINISH へ戻る更新が 1 つにまとまっても窓が出る（答えた FINISH と区別する）', async ({ page }) => {
  await open(page, { mode: 'TEACH_MANUAL', screen: 'S13', state: 'FINISH' })
  await page.getByTestId('w4-save-yes').click()
  await expect.poll(() => calls(page)).toContain('ui.save')
  await expect(page.getByTestId('w4-save-ask')).toHaveCount(0)
  // FINISH のまま入り直した（入った時刻が違う）
  await set(page, { state: 'FINISH', since: { sec: 1005, nanosec: 0 } })
  await expect(page.getByTestId('w4-save-ask')).toBeVisible()
})

test('保存中の窓より非常停止（W-1）が優先され、解除して戻ればまた保存中の窓が出る', async ({ page }) => {
  await open(page, { mode: 'TEACH_MANUAL', screen: 'S13', state: 'SAVING_EXIT' })
  await expect(page.getByTestId('w4-saving')).toBeVisible()
  await set(page, { mode: 'ESTOP', state: 'NONE', estop_ui: true })
  await expect(page.getByTestId('w4-saving')).toHaveCount(0)
  await set(page, { mode: 'TEACH_MANUAL', state: 'SAVING_EXIT', estop_ui: false, since: { sec: 1002, nanosec: 0 } })
  await expect(page.getByTestId('w4-saving')).toBeVisible()
})

test('「保存して終了」のあと SAVING_EXIT を見ずに since の違う FINISH が来ても、失敗の文を出す', async ({ page }) => {
  await open(page, { mode: 'TEACH_MANUAL', screen: 'S13', state: 'FINISH' })
  await page.getByTestId('w4-save-yes').click()
  await expect.poll(() => calls(page)).toContain('ui.save')
  await expect(page.getByTestId('w4-save-ask')).toHaveCount(0)
  // 書き出しがすぐ失敗し、SAVING_EXIT は購読に届かなかった（FINISH のまま入った時刻だけ変わる）
  await set(page, { state: 'FINISH', since: { sec: 1010, nanosec: 0 } })
  await expect(page.getByTestId('w4-save-ask')).toBeVisible()
  await expect(page.getByTestId('w4-save-error')).toBeVisible()
})

test('「やめる」→ PAUSE → 入り直した FINISH では失敗の文を出さない', async ({ page }) => {
  await open(page, { mode: 'TEACH_MANUAL', screen: 'S13', state: 'FINISH' })
  await page.getByTestId('w4-save-cancel').click()
  await expect.poll(() => calls(page)).toContain('ui.finish_cancel')
  await set(page, { state: 'PAUSE', since: { sec: 1011, nanosec: 0 } })
  await set(page, { state: 'FINISH', since: { sec: 1012, nanosec: 0 } })
  await expect(page.getByTestId('w4-save-ask')).toBeVisible()
  await expect(page.getByTestId('w4-save-error')).toHaveCount(0)
})
