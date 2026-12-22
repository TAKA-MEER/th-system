// D133: 非常停止の窓の題と手順（純関数）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { estopWindowPlan } from '../../src/shell/estopWindow.js'
import { showEstopRelease } from '../../src/shell/limits.js'

test('画面だけ', () => {
  assert.deepEqual(estopWindowPlan({ ui: true }), {
    title: '画面の「非常停止」が押されました',
    steps: ['機体のまわりが安全か確かめる', '下の「非常停止を解除する」を押す'],
    knob: false,
  })
})
test('機体のボタンだけ', () => {
  assert.deepEqual(estopWindowPlan({ hw: true }), {
    title: '機体の非常停止ボタンが押されました',
    steps: ['機体のまわりが安全か確かめる', '機体のボタンを回して戻す'],
    knob: true,
  })
})
test('両方は 3 手順（ボタンを戻してから画面の解除）', () => {
  const p = estopWindowPlan({ ui: true, hw: true })
  assert.equal(p.title, '画面と機体の非常停止が押されました')
  assert.deepEqual(p.steps, ['機体のまわりが安全か確かめる', '機体のボタンを回して戻す', '下の「非常停止を解除する」を押す'])
  assert.equal(p.knob, true)
})
test('どちらも押されていなければ null', () => {
  assert.equal(estopWindowPlan({}), null)
})
test('手順が案内する解除の帯は、CARRY で画面の非常停止が保持されている間も出る', () => {
  assert.equal(showEstopRelease(false, 'CARRY', true), true)
  assert.equal(showEstopRelease(false, 'CARRY', false), false)
})
