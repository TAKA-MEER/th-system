// 地図の緑の線（/plan の経路）を出す期間の判定 ros/plannedPathState.js の試験。
// React を import しない純粋モジュールなので node --test で直接回る。
import test from 'node:test'
import assert from 'node:assert/strict'
import { plannedPathPhase } from '../../src/ros/plannedPathState.js'

test('PANEL_NAV と HOME_NAV は全状態で trip（向き合わせ・一時停止・塞がれ・未知の状態も）', () => {
  for (const mode of ['PANEL_NAV', 'HOME_NAV']) {
    for (const st of ['NAV', 'ALIGN', 'PAUSE', 'BLOCKED', 'NO_SUCH_STATE', null, undefined]) {
      assert.equal(plannedPathPhase(mode, st), 'trip', `${mode}/${st}`)
    }
  }
})

test('SUMMON: NAV/ALIGN/BLOCKED/PAUSE は trip、POINT/WAIT_CLEAR などは none', () => {
  for (const st of ['NAV', 'ALIGN', 'BLOCKED', 'PAUSE']) {
    assert.equal(plannedPathPhase('SUMMON', st), 'trip', st)
  }
  for (const st of ['POINT', 'WAIT_CLEAR', 'NONE', null, undefined]) {
    assert.equal(plannedPathPhase('SUMMON', st), 'none', String(st))
  }
})

test('PREP: RETURN/PAUSE は trip、他の状態は none', () => {
  for (const st of ['RETURN', 'PAUSE']) {
    assert.equal(plannedPathPhase('PREP', st), 'trip', st)
  }
  for (const st of ['MAPPING', 'REGISTER', 'EDIT', 'NONE', null]) {
    assert.equal(plannedPathPhase('PREP', st), 'none', String(st))
  }
})

test('モードが読めない間・ESTOP・CARRY は hold（消さず、持っていれば出す）', () => {
  for (const mode of [null, undefined, '']) {
    assert.equal(plannedPathPhase(mode, 'NAV'), 'hold', String(mode))
  }
  for (const st of ['NONE', 'NAV', null]) {
    assert.equal(plannedPathPhase('ESTOP', st), 'hold', `ESTOP/${st}`)
    assert.equal(plannedPathPhase('CARRY', st), 'hold', `CARRY/${st}`)
  }
})

test('到着後・待機・その他のモードは none', () => {
  const cases = [
    ['AT_PANEL', 'IDLE_P'], ['AT_PANEL', 'WORKING'], ['AT_HOME', 'IDLE_H'], ['AT_HOME', 'PAUSE'],
    ['IDLE', 'NONE'], ['MANUAL', 'RUN'], ['TEACH', 'RECORD'], ['REPLAY', 'RUN'],
  ]
  for (const [m, s] of cases) assert.equal(plannedPathPhase(m, s), 'none', `${m}/${s}`)
})
