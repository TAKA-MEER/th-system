// D123（後半）: 異常の窓に出す中身（純関数）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { faultWindowPlan } from '../../src/shell/faultWindow.js'
import { unionFaultTypes } from '../../src/shell/stateBand.js'

const plan = (...types) => faultWindowPlan(unionFaultTypes(types, null))

test('1 件: 装置の切断は図を出し、その装置だけを強める', () => {
  const p = plan('LIDAR_LOST')
  assert.equal(p.title, 'LiDAR 切断')
  assert.equal(p.sub, null)
  assert.deepEqual(p.diagram, { strong: 'lidar', down: ['lidar'] })
  assert.deepEqual(p.lines, [])
  assert.deepEqual(plan('ESP32_DISCONNECTED').diagram, { strong: 'esp', down: ['esp'] })
})

test('両方: 通信装置を強め、題は言い切らない文', () => {
  const p = plan('ESP32_DISCONNECTED', 'LIDAR_LOST')
  assert.equal(p.title, '機体の通信装置から先が切れています')
  assert.equal(p.sub, 'LiDAR と走行制御MCU が、両方切れました')
  assert.deepEqual(p.diagram, { strong: 'ap', down: ['ap', 'lidar', 'esp'] })
  assert.equal(p.action, null)
  assert.deepEqual(p.lines, [])
})

test('切断＋ほかの異常: 図の下に 1 行ずつ。装置の切断は先', () => {
  const p = plan('DRIVE_RUNAWAY', 'LIDAR_LOST')
  assert.equal(p.title, 'LiDAR 切断')
  assert.deepEqual(p.lines.map((l) => l.type), ['DRIVE_RUNAWAY'])
  assert.ok(p.lines[0].name && p.lines[0].action)
  assert.deepEqual(plan('MUX_DEAD', 'ESP32_DISCONNECTED', 'LIDAR_LOST').lines.map((l) => l.type), ['MUX_DEAD'])
})

test('装置の切断でない異常は図なし。2 件目からは行', () => {
  const p = plan('LOCALIZATION_LOST', 'DRIVE_RUNAWAY')
  assert.equal(p.diagram, null)
  assert.equal(p.lines.length, 1)
  assert.ok(p.action)
})

test('異常が無いときは題だけの既定', () => {
  const p = faultWindowPlan([])
  assert.equal(p.diagram, null)
  assert.ok(p.title)
})
