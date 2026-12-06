// 2026-12-07（F-66）: S-21 の「測定機能へ・カメラ」の画面側の判定。
// Spec-webui §3.11／Spec-onsite §7.2。機体側の遷移（SM-3.1.2-148・-150）と
// 同じ集合を画面が先に見る（機体側が正）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { measureOpenableFor } from '../../src/screens/onsiteSteps.js'
import { isW1Active } from '../../src/shell/limits.js'
import { needsArmConfirmForExit } from '../../src/modes/armConfirm.js'
import { REJECT_REASONS, reasonLabel } from '../../src/i18n/reasons.js'

test('measureOpenableFor: 機体が止まっているとき（-148・-150）だけ押せる', () => {
  for (const [m, s] of [
    ['AT_PANEL', 'IDLE_P'], ['AT_PANEL', 'PAUSE'],
    ['AT_HOME', 'IDLE_H'], ['AT_HOME', 'PAUSE'],
    ['PANEL_NAV', 'PAUSE'], ['SUMMON', 'PAUSE'], ['HOME_NAV', 'PAUSE'],
  ]) assert.equal(measureOpenableFor(m, s), true, `${m}/${s}`)
  for (const [m, s] of [
    ['PANEL_NAV', 'NAV'], ['PANEL_NAV', 'ALIGN'], ['PANEL_NAV', 'BLOCKED'],
    ['SUMMON', 'NAV'], ['SUMMON', 'ALIGN'], ['SUMMON', 'BLOCKED'],
    ['SUMMON', 'POINT'], ['SUMMON', 'WAIT_CLEAR'],
    ['HOME_NAV', 'NAV'], ['HOME_NAV', 'BLOCKED'],
    ['AT_PANEL', 'WORKING'], ['AT_PANEL', 'ADJUST'], ['AT_HOME', 'ADJUST'], ['AT_HOME', 'WORKING'],
    ['IDLE', 'NONE'], ['ESTOP', 'NONE'], ['CARRY', 'NONE'],
  ]) assert.equal(measureOpenableFor(m, s), false, `${m}/${s}`)
})

test('isW1Active: AT_HOME の停止命令でも W-1 を出す（AT_PANEL と同じ）', () => {
  assert.equal(isW1Active('AT_HOME', 'WORKING', true), true)
  assert.equal(isW1Active('AT_HOME', 'ADJUST', true), true)
  assert.equal(isW1Active('AT_HOME', 'WORKING', false), false)
  assert.equal(isW1Active('AT_HOME', 'IDLE_H', true), false)
})

test('armConfirm: AT_HOME の停止命令でも「終了」で W-4 を出す（working のときだけ）', () => {
  assert.equal(
    needsArmConfirmForExit({ trigger: 'ui.finish', currentMode: 'AT_HOME', prevMode: '', working: true }),
    true)
  assert.equal(
    needsArmConfirmForExit({ trigger: 'ui.finish', currentMode: 'AT_HOME', prevMode: '', working: false }),
    false)
  assert.equal(
    needsArmConfirmForExit({ trigger: 'ui.resume_ack', currentMode: 'AT_HOME', prevMode: '', working: true }),
    false)
  assert.equal(
    needsArmConfirmForExit({ trigger: 'ui.resume_no', currentMode: 'ESTOP', prevMode: 'AT_HOME', working: true }),
    true)
})

test('i18n/reasons: measure_needs_stop（-150 の拒否）', () => {
  assert.equal(REJECT_REASONS.measure_needs_stop, '止めてから押してください')
  assert.equal(reasonLabel('measure_needs_stop'), REJECT_REASONS.measure_needs_stop)
})
