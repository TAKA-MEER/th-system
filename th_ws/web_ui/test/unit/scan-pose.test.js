// parts/scanPose.js — 地図の点を測ったときの機体の位置で変換する（D144）。
// 期待値は手で出した数で、実装の関数からは作らない。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  stampSec, addPose, poseAt, stepScanPlace, SCAN_PLACE_INIT,
} from '../../src/parts/scanPose.js'
import { outlineDistanceFromPose } from '../../src/parts/nearEdge.js'

const D = Math.PI / 180
// 機体側の時刻（試験を回す PC の時計とは無関係な値）
const T = 5000
const pose = (t, x = 0, y = 0, yaw = 0, frame = 'map') => ({ t: T + t, x, y, yaw, frame })
const buf = (...poses) => poses.reduce(addPose, [])
// 前方 1 m の 1 点
const scan = (t) => ({
  header: { stamp: { sec: T + Math.floor(t), nanosec: Math.round((t % 1) * 1e9) } },
  angle_min: 0, angle_increment: 0, range_min: 0.05, range_max: 12, ranges: [1],
})
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} != ${b}`)

test('stampSec は秒とナノ秒を足す。無ければ 0', () => {
  close(stampSec({ stamp: { sec: 12, nanosec: 250000000 } }), 12.25)
  assert.equal(stampSec({}), 0)
  assert.equal(stampSec(undefined), 0)
})

test('前後 2 つの位置の間を補間する', () => {
  const p = poseAt(buf(pose(0, 1, 2, 10 * D), pose(0.4, 3, 6, 30 * D)), T + 0.1)
  close(p.x, 1.5); close(p.y, 3); close(p.yaw, 15 * D)
})

test('向きは ±180° をまたいで近いほうへ補間する', () => {
  const p = poseAt(buf(pose(0, 0, 0, 170 * D), pose(0.1, 0, 0, -170 * D)), T + 0.025)
  // 170° から +20° の 1/4。0° の側を回らない
  close(Math.cos(p.yaw), Math.cos(175 * D)); close(Math.sin(p.yaw), Math.sin(175 * D))
})

test('点より新しい位置が届くまでは null（動いている間）', () => {
  assert.equal(poseAt(buf(pose(0), pose(0.1, 0.1)), T + 0.15), null)
})

test('間隔が空きすぎた 2 つの位置の間は補間しない。端に近ければ端', () => {
  const b = buf(pose(0, 0), pose(1, 10))
  assert.equal(poseAt(b, T + 0.5), null)
  close(poseAt(b, T + 0.1).x, 0)
  close(poseAt(b, T + 0.9).x, 10)
})

test('ためた中でいちばん古い位置より前は、0.15 秒まで', () => {
  const b = buf(pose(1, 7), pose(1.1, 8))
  close(poseAt(b, T + 0.9).x, 7)
  assert.equal(poseAt(b, T + 0.8), null)
})

test('1 秒以上止まっていれば、時刻がずれた点もその位置で描ける', () => {
  const still = buf(pose(0, 2), pose(0.5, 2.005), pose(1, 2.01))
  close(poseAt(still, T - 40).x, 2.01)
  close(poseAt(still, T + 40).x, 2.01)
  // 0.9 秒ぶんしか見ていない
  assert.equal(poseAt(buf(pose(0.1, 2), pose(1, 2)), T + 40), null)
  // 回っている
  assert.equal(poseAt(buf(pose(0, 2, 0, 0), pose(0.5, 2, 0, 0.1), pose(1, 2, 0, 0.1)), T + 40), null)
})

test('3 秒より古い位置は捨てる', () => {
  const b = buf(pose(0), pose(2), pose(3.5))
  assert.deepEqual(b.map((p) => p.t), [T + 2, T + 3.5])
})

test('座標系が替わったら捨てる', () => {
  const b = buf(pose(0, 1, 0, 0, 'odom'), pose(0.1, 5, 0, 0, 'map'))
  assert.equal(b.length, 1)
  assert.equal(b[0].x, 5)
})

test('時刻が大きく戻ったら（起動し直し）捨てる', () => {
  const b = buf(pose(100), pose(100.1), pose(0, 9))
  assert.deepEqual(b.map((p) => p.x), [9])
})

test('画面を開いた端末の時計がずれていても結果は同じ', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 0 })
  const st = stepScanPlace(SCAN_PLACE_INIT, scan(0.1), buf(pose(0), pose(0.2, 2)))
  close(st.shown.points[0].x, 2) // 位置 (1,0)＋前方 1 m
})

test('位置が点より遅れて届いたら、そのとき 1 回だけ変換して固定する', () => {
  const s = scan(0.1)
  let b = buf(pose(0, 0))
  let st = stepScanPlace(SCAN_PLACE_INIT, s, buf(pose(-0.2, -1), pose(0, 0)))
  assert.equal(st.shown, null)
  b = addPose(b, pose(0.2, 2))
  st = stepScanPlace(st, s, b)
  close(st.shown.points[0].x, 2)
  const shown = st.shown
  st = stepScanPlace(st, s, addPose(b, pose(0.3, 9, 9, 90 * D)))
  assert.equal(st.shown, shown)
})

test('次の点が合わない間は前の点を残し、1.5 秒を超えたら消す', () => {
  const b = buf(pose(0, 0), pose(0.1, 0.1))
  let st = stepScanPlace(SCAN_PLACE_INIT, scan(0.1), b)
  const first = st.shown
  st = stepScanPlace(st, scan(0.6), b)
  assert.equal(st.shown, first)
  st = stepScanPlace(st, scan(1.7), b)
  assert.equal(st.shown, null)
})

test('待っている点が次の点で追い越されても、合うものを描く', () => {
  let b = buf(pose(-0.2, -1), pose(0, 0))
  let st = stepScanPlace(SCAN_PLACE_INIT, scan(0.1), b)
  st = stepScanPlace(st, scan(0.6), b)
  b = addPose(b, pose(0.2, 2))
  st = stepScanPlace(st, scan(0.6), b)
  close(st.shown.points[0].x, 2)
})

test('座標系が替わったら、描いた点も消す', () => {
  const s = scan(0)
  let st = stepScanPlace(SCAN_PLACE_INIT, s, buf(pose(0, 0, 0, 0, 'odom')))
  assert.ok(st.shown)
  st = stepScanPlace(st, s, buf(pose(5, 0, 0, 0, 'map')))
  assert.equal(st.shown, null)
})

test('近い点の距離は、いまの機体ではなく測ったときの機体から', () => {
  const st = stepScanPlace(SCAN_PLACE_INIT, scan(0), buf(pose(0)))
  const p = st.shown.points[0] // (1, 0)
  // 測ったとき: 1 - 0.275 = 0.725。いまの機体が点のすぐ横でも変わらない
  close(outlineDistanceFromPose(p, { x: 0.7, y: 0, yaw: 0 }), 0.725)
})
