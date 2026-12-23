import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isVenueSaveAck, prepGuideView } from '../../src/screens/prepGuideView.js'

const G = (over) => ({ phase: 'steps', step: 1, done: [false, false, false, false], panelCount: 0, action: null, targets: [], ...over })

test('入口は、画面に出ているボタンを指す', () => {
  const g = G({ phase: 'entry', step: null, targets: ['s20-resume'] })
  assert.deepEqual(prepGuideView(g).targets, ['s20-start-map'])
  assert.deepEqual(prepGuideView(g, { hasPins: true }).targets, ['s20-resume'])
  assert.equal(prepGuideView(null), null)
})

test('「全て登録した」は配電盤が 1 件も無い間は押せない', () => {
  assert.equal(prepGuideView(G({ step: 2, action: 'all_registered' })).canAct, false)
  const one = prepGuideView(G({ step: 2, action: 'all_registered', panelCount: 1 }))
  assert.deepEqual([one.canAct, one.action, one.count], [true, '全て登録した', '1 件'])
})

test('順番を決める間は、次に押す所だけを指す', () => {
  const g = G({ step: 3, panelCount: 2, action: 'order_ok', targets: ['s20-order-start'] })
  assert.deepEqual(prepGuideView(g).targets, ['s20-order-start'])
  assert.deepEqual(prepGuideView(g, { ordering: [] }).targets, [])
  assert.deepEqual(prepGuideView(g, { ordering: ['p1'] }).targets, ['s20-order-commit'])
  assert.deepEqual(prepGuideView({ ...g, panelCount: 1 }).targets, [])
})

test('待機場所へ戻る途中は、待つと言う', () => {
  for (const step of [1, 2, 3, 4]) {
    assert.equal(prepGuideView(G({ step, panelCount: 2 }), { returning: true }).text, '機体が待機場所に戻るまで待つ')
  }
})

test('保存できた知らせは、押したあとに届いた未保存なしの会場地図だけ', () => {
  const before = { slot: 'VENUE', dirty: true, instance_id: 'a', view_rotation_deg: 0 }
  const ok = { ...before, dirty: false }
  assert.equal(isVenueSaveAck(before, ok), true)
  assert.equal(isVenueSaveAck(ok, ok), false)
  assert.equal(isVenueSaveAck(ok, { ...ok }), true)
  assert.equal(isVenueSaveAck(null, ok), true)
  assert.equal(isVenueSaveAck(before, { ...before }), false)
  assert.equal(isVenueSaveAck(before, { ...ok, slot: 'ROUTE' }), false)
  assert.equal(isVenueSaveAck(before, { ...ok, instance_id: 'b' }), false)
  assert.equal(isVenueSaveAck(before, { ...ok, view_rotation_deg: 90 }), false)
  assert.equal(isVenueSaveAck(before, null), false)
})
