// D126・D127: /onsite/panel_progress の読み取りと「次の配電盤」の行き先の組み立て。
// 次の行き先の決め方そのものは機体側（th_testing/test/test_panel_progress_core.py）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { parsePanelProgress, destFromProgress } from '../../src/ros/panelProgressState.js'

const PINS = [
  { id: 'p1', kind: 'PANEL' },
  { id: 'p2', kind: 'PANEL' },
  { id: 'h', kind: 'HOME' },
]
const msg = (next_kind, next_id) => ({ visited_ids: ['p1'], last_id: 'p1', next_kind, next_id })

test('parsePanelProgress: 1 通を読む。読めなければ null', () => {
  assert.deepEqual(parsePanelProgress(msg('PANEL', 'p2')),
    { visited: ['p1'], lastId: 'p1', nextKind: 'PANEL', nextId: 'p2' })
  assert.equal(parsePanelProgress(null), null)
  assert.equal(parsePanelProgress(undefined), null)
  assert.equal(parsePanelProgress({}), null)
})

test('destFromProgress: 機体の id のピンへ。画面は自分で決めない', () => {
  const d = destFromProgress(parsePanelProgress(msg('PANEL', 'p2')), PINS)
  assert.deepEqual(d, { kind: 'PANEL', pin: PINS[1] })
  assert.deepEqual(destFromProgress(parsePanelProgress(msg('HOME', 'h')), PINS),
    { kind: 'HOME', pin: PINS[2] })
  assert.deepEqual(destFromProgress(parsePanelProgress(msg('HOME', '')), PINS.slice(0, 2)),
    { kind: 'HOME', pin: null })
})

test('destFromProgress: 未受信・行き先なし・一覧に無い id は null（当て推量しない）', () => {
  assert.equal(destFromProgress(null, PINS), null)
  assert.equal(destFromProgress(parsePanelProgress(msg('', '')), PINS), null)
  assert.equal(destFromProgress(parsePanelProgress(msg('PANEL', 'p9')), PINS), null)
  assert.equal(destFromProgress(parsePanelProgress(msg('PANEL', 'h')), PINS), null)
})
