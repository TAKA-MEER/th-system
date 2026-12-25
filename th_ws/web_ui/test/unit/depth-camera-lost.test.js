// DC-6: デプスカメラの途絶（/system/link_status の depth_camera・pause_reason）の読み取り・帯・窓。
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseLinkStatus, linkDownKeys } from '../../src/ros/linkStatusState.js'
import { stateBandItems } from '../../src/shell/stateBand.js'
import { isW1Active } from '../../src/shell/limits.js'

const link = (depth_camera) => parseLinkStatus({ items: {}, depth_camera })

test('無い・古い機体・読めない値は null（だめと示さない）', () => {
  for (const v of [undefined, null, {}, { state: 'none' }, 'ok']) assert.equal(link(v).depthCamera, null)
  assert.deepEqual(link({ state: 'ok', age_ms: 90 }).depthCamera, { state: 'ok', ageMs: 90 })
  assert.deepEqual(link({ state: 'lost', age_ms: 5000 }).depthCamera, { state: 'lost', ageMs: 5000 })
})

test('途絶えても「つながっていない必須の機器」に数えない', () => {
  assert.deepEqual(linkDownKeys(link({ state: 'lost', age_ms: 5000 })), linkDownKeys(link(null)))
})

test('帯: 途絶の間だけ黄で出し、通信が切れたら出さない', () => {
  const [f] = stateBandItems({ mode: 'MANUAL', depthCameraLost: true })
  assert.deepEqual([f.key, f.tone, f.icon], ['depth_camera_lost', 'yellow', 'warn'])
  assert.ok(f.name.includes('デプスカメラ') && f.next.includes('LiDAR だけ'))
  assert.deepEqual(stateBandItems({ mode: 'MANUAL' }), [])
  assert.deepEqual(stateBandItems({ depthCameraLost: true, stale: true }).map((i) => i.key), ['stale'])
})

test('途絶の一時停止は、フォルト無しでも W-1 を出す', () => {
  assert.equal(isW1Active('FOLLOW', 'PAUSE', false, 'depth_camera_lost'), true)
  assert.equal(isW1Active('FOLLOW', 'RUN', false, 'depth_camera_lost'), false)
})
