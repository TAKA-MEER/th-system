// #51 (Spec-safety.md §6.2.2): 開き直した画面は、機体のいまのモードを受け取る
// まで画面を機体へ申告しない（ui.screen と /ui/active_screen の共通判定）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { canDeclareScreen } from '../../src/screens/screenRouting.js'

test('mode を受け取っていない（未受信）あいだは申告しない', () => {
  assert.equal(canDeclareScreen({ mode: null, screenId: 'S-00' }), false)
  assert.equal(canDeclareScreen({ mode: undefined, screenId: 'S-00' }), false)
  assert.equal(canDeclareScreen({ screenId: 'S-00' }), false)
})

test('mode が INIT なら S-00 を申告する（起動直後は今までどおり）', () => {
  assert.equal(canDeclareScreen({ mode: 'INIT', screenId: 'S-00' }), true)
})

test('mode が INIT でも S-50 を申告する', () => {
  assert.equal(canDeclareScreen({ mode: 'INIT', screenId: 'S-50' }), true)
})

test('mode が MANUAL なら S-11 を申告する', () => {
  assert.equal(canDeclareScreen({ mode: 'MANUAL', screenId: 'S-11' }), true)
})

test('利用者が開いた S-00 は mode を受け取ったあと申告する', () => {
  assert.equal(canDeclareScreen({ mode: 'MANUAL', screenId: 'S-00' }), true)
  assert.equal(canDeclareScreen({ mode: 'IDLE', screenId: 'S-00' }), true)
})

test('一度受け取ったあと通信が途切れても（stale）申告を続ける', () => {
  assert.equal(canDeclareScreen({ mode: 'PANEL_NAV', screenId: 'S-21', stale: true }), true)
})
