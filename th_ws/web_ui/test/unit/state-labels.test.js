// UIR-P3（Spec-webui.md §8・§8.1）: ヘッダの状態の札に内部の記号を出さない。
// 試験（当日）の状態（モード×状態）は語の表に在り、表に無いものは札を出さない。
import test from 'node:test'
import assert from 'node:assert/strict'
import { STATE_NAMES, stateLabel, stateChipTone, UNKNOWN_STATE_LABEL } from '../../src/i18n/states.js'

// 試験（当日）の状態。札の語はモックアップの札に合わせる。
const TRIAL_DAY = {
  IDLE_H: '待機中',
  IDLE_P: '配電盤前',
  NAV: '移動中',
  ALIGN: '配電盤前',
  BLOCKED: '経路待ち',
  PAUSE: '一時停止中',
  WORKING: '測定中',
  ADJUST: '旋回中',
  POINT: '位置指示中',
  WAIT_CLEAR: '退避待ち',
}

test('試験（当日の状態は語の表に在り、記号そのままでは無い', () => {
  for (const [state, word] of Object.entries(TRIAL_DAY)) {
    assert.equal(STATE_NAMES[state], word, `${state} の札の語`)
    assert.equal(stateLabel(state), word, `${state} の表示`)
    assert.notEqual(stateLabel(state), state, `${state} は記号を出さない`)
  }
})

test('表に無い状態は札を出さない（記号を出さない）', () => {
  assert.equal(stateLabel('NO_SUCH_STATE'), '')
  assert.equal(stateLabel('IDLE_X'), '')
})

test('状態が無いときは「不明」を出す', () => {
  assert.equal(stateLabel(''), UNKNOWN_STATE_LABEL)
  assert.equal(stateLabel(null), UNKNOWN_STATE_LABEL)
})

// UIR-F1: 経路待ち・退避待ちもモックアップの札は中立（白）。注意の黄は地図の塞いでいる所が受け持つ
test('札の色は §3.3.1: 自分で走るときだけ緑、それ以外（一時停止・待機・経路待ち・退避待ち）は中立', () => {
  for (const state of ['NAV', 'ALIGN', 'ADJUST']) {
    assert.equal(stateChipTone(state), 'go', `${state} は緑`)
  }
  for (const state of ['IDLE_H', 'IDLE_P', 'PAUSE', 'WORKING', 'POINT', 'BLOCKED', 'WAIT_CLEAR', 'LOCALIZE']) {
    assert.equal(stateChipTone(state), 'neutral', `${state} は中立`)
  }
})

// UIR-F1: 平常の選んでいる途中・一覧は札を出さない（§0 原則 10）。画面名称と同じ語も出さない（§1.3 D88）
test('経路選択・一覧・故障診断は札を出さない。位置合わせは札を出す', () => {
  for (const state of ['ROUTE_SEL', 'LIST', 'REPAIR']) assert.equal(stateLabel(state), '', `${state} は札なし`)
  assert.equal(stateLabel('LOCALIZE'), '位置合わせ中')
})

// WP-TRANSIT-04: 教示（追従）の一時停止中の「向く」は PAUSE と同じ札・色。
// #40: 「向く」を押したあとの CONFIRM は「向いている」の札を出す（空にしない）。
test('CONFIRM_PAUSE は PAUSE と同じ「一時停止中」・中立', () => {
  assert.equal(stateLabel('CONFIRM_PAUSE'), '一時停止中')
  assert.equal(stateChipTone('CONFIRM_PAUSE'), 'neutral')
  assert.equal(stateLabel('CONFIRM'), '向いている')
  assert.equal(stateChipTone('CONFIRM'), 'neutral')
})

// 2026-12-15（SM-3.1.2-016・-153）: 教示の保存の書き出し中。札は「保存中」・中立の色。
test('SAVING／SAVING_EXIT は「保存中」の札（中立）', async () => {
  const { stateLabel, STATE_CHIP_TONE } = await import('../../src/i18n/states.js')
  const { reasonLabel } = await import('../../src/i18n/reasons.js')
  const { guideLabel } = await import('../../src/i18n/guides.js')
  assert.equal(stateLabel('SAVING'), '保存中')
  assert.equal(stateLabel('SAVING_EXIT'), '保存中')
  assert.equal(STATE_CHIP_TONE.SAVING, 'neutral')
  assert.equal(STATE_CHIP_TONE.SAVING_EXIT, 'neutral')
  assert.equal(reasonLabel('teach_saving'), '保存中です。終わるまでお待ちください')
  assert.ok(reasonLabel('teach_finish_pending'))
  assert.equal(guideLabel('teach_save_failed'), '教示を保存できませんでした。記録は残っています')
})
