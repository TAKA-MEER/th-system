import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  EMPTY_TARGET_MEMORY, ODOM_STALE_MS, stepOdom, stepTargetMemory, compensate, ghostPosition,
} from '../../src/shell/targetMemory.js'

const near = (p, x, y) => {
  assert.ok(p, '位置が無い')
  assert.ok(Math.abs(p.x - x) < 1e-9 && Math.abs(p.y - y) < 1e-9, `(${p.x}, ${p.y}) != (${x}, ${y})`)
}
const pose = (x = 0, y = 0, yaw = 0) => ({ x, y, yaw })
const seen = (x, y) => ({ candidates: [{ x, y }], selected_index: 0, is_lost: false, lost_reason: '' })
const gone = { candidates: [], selected_index: -1, is_lost: true, lost_reason: 'tracker_lost' }

test('前進すると、最後に見えた位置は機体に近づく', () => {
  near(compensate({ x: 2, y: 0.5 }, pose(), pose(0.5, 0)), 1.5, 0.5)
})
test('その場で左へ 90 度回ると、前にあった人は右に来る', () => {
  near(compensate({ x: 2, y: 0 }, pose(), pose(0, 0, Math.PI / 2)), 0, -2)
})
test('移動と回転の両方。始めの向きが 0 でなくても直る', () => {
  // 北向きの機体の 2 m 前（世界の (1, 3)）を、(1, 2) で東向きになった機体から見ると左 1 m
  near(compensate({ x: 2, y: 0 }, pose(1, 1, Math.PI / 2), pose(1, 2, 0)), 0, 1)
})

// odom を 100 ms ごとに流し、同じ時刻の見失いを作る
function lose(path, { stepMs = 100 } = {}) {
  let nowMs = 1000
  let odom = stepOdom(null, pose(), nowMs)
  let mem = stepTargetMemory(EMPTY_TARGET_MEMORY, { mode: 'FOLLOW', targets: seen(2, 0), odom, nowMs })
  mem = stepTargetMemory(mem, { mode: 'FOLLOW', targets: gone, odom, nowMs })
  for (const p of path) { nowMs += stepMs; odom = stepOdom(odom, p, nowMs) }
  return { mem, odom, nowMs }
}

test('見失ったあと機体が動いた分を直した位置を返す', () => {
  const { mem, odom, nowMs } = lose([pose(0.1, 0), pose(0.2, 0)])
  near(ghostPosition(mem, odom, nowMs), 1.8, 0)
})
test('位置の更新が途絶えたら出さない。戻っても出さない', () => {
  const { mem, odom, nowMs } = lose([pose(0.1, 0)])
  assert.equal(ghostPosition(mem, odom, nowMs + ODOM_STALE_MS + 1), null)
  const back = stepOdom(odom, pose(0.1, 0), nowMs + ODOM_STALE_MS + 1)
  assert.equal(ghostPosition(mem, back, nowMs + ODOM_STALE_MS + 1), null)
})
test('途中で位置や向きが飛んだら出さない', () => {
  for (const jump of [pose(3, 0), pose(0, 0, 2.5)]) {
    const { mem, odom, nowMs } = lose([jump, jump])
    assert.equal(ghostPosition(mem, odom, nowMs), null)
  }
})
test('機体の位置が無いまま見えていた対象は、丸を出さない（見失いではある）', () => {
  let mem = stepTargetMemory(EMPTY_TARGET_MEMORY, { mode: 'FOLLOW', targets: seen(2, 0) })
  mem = stepTargetMemory(mem, { mode: 'FOLLOW', targets: gone })
  assert.equal(mem.lost, true)
  assert.equal(ghostPosition(mem, stepOdom(null, pose(), 0), 0), null)
})
test('選び直したら見失いも丸も消える', () => {
  const { mem, odom, nowMs } = lose([pose(0.1, 0)])
  const again = stepTargetMemory(mem, { mode: 'FOLLOW', targets: seen(1, 1), odom, nowMs })
  assert.equal(again.lost, false)
  assert.equal(ghostPosition(again, odom, nowMs), null)
})
test('一度も選んでいない・人検出を切った・別のモードは、見失いにしない', () => {
  const never = stepTargetMemory(EMPTY_TARGET_MEMORY, { mode: 'FOLLOW', targets: gone })
  assert.equal(never.lost, false)
  const had = stepTargetMemory(EMPTY_TARGET_MEMORY, { mode: 'FOLLOW', targets: seen(2, 0) })
  assert.equal(stepTargetMemory(had, { mode: 'FOLLOW', targets: { ...gone, lost_reason: 'disabled' } }).lost, false)
  assert.equal(stepTargetMemory(had, { mode: 'MANUAL', targets: gone }).lost, false)
  assert.equal(stepTargetMemory(had, { mode: 'SUMMON', targets: gone }).lost, false)
})
