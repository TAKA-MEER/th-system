// DC-5: カメラだけが見つけた障害物の知らせ（/depth_camera/brake）の読み取り・途絶・帯。
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseDepthBrake, freshDepthBrake, DEPTH_BRAKE_STALE_MS } from '../../src/ros/depthBrake.js'
import { stateBandItems } from '../../src/shell/stateBand.js'

const msg = (o) => JSON.stringify({ state: 'SLOW', direction: 'forward', camera_ok: true, ...o })

test('知らせるのは SLOW・STOP で、カメラが見えているときだけ', () => {
  assert.equal(parseDepthBrake(msg()), 'forward')
  assert.equal(parseDepthBrake(msg({ state: 'STOP', direction: 'reverse' })), 'reverse')
  for (const o of [{ state: 'NONE' }, { camera_ok: false }, { direction: '' }, { state: undefined }]) {
    assert.equal(parseDepthBrake(msg(o)), null)
  }
  for (const bad of ['', '{', 'null', undefined, '3']) assert.equal(parseDepthBrake(bad), null)
})

test('途絶したら残さない', () => {
  const got = { direction: 'forward', receivedAtMs: 5000 }
  assert.equal(freshDepthBrake(got, 5000 + DEPTH_BRAKE_STALE_MS - 1), 'forward')
  assert.equal(freshDepthBrake(got, 5000 + DEPTH_BRAKE_STALE_MS), null)
  assert.equal(freshDepthBrake(null, 0), null)
})

test('帯: 黄で、自動では止まらないと書く', () => {
  const [f] = stateBandItems({ mode: 'MANUAL', cameraObstacle: 'forward' })
  assert.deepEqual([f.key, f.tone, f.icon], ['camera_obstacle', 'yellow', 'warn'])
  assert.ok(f.name.includes('カメラ') && f.name.includes('前'))
  assert.ok(f.next.includes('自動では止まりません') && f.nextShort.includes('自動では止まりません'))
  assert.ok(stateBandItems({ cameraObstacle: 'reverse' })[0].name.includes('後ろ'))
  assert.deepEqual(stateBandItems({ mode: 'MANUAL' }), [])
})

test('帯: LiDAR で止まっているときは LiDAR の文だけ、通信が切れたら出さない', () => {
  assert.deepEqual(stateBandItems({ cameraObstacle: 'forward', stopReasonKey: 'obstacle' }).map((i) => i.key), ['obstacle'])
  assert.deepEqual(stateBandItems({ cameraObstacle: 'forward', stale: true }).map((i) => i.key), ['stale'])
})
