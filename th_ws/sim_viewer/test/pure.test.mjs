import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as pure from '../web/pure.js'

const appSource = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8')

const approx = (actual, expected, eps = 1e-9) => {
  assert.ok(Math.abs(actual - expected) <= eps, `${actual} != ${expected}`)
}

test('LiDAR 表示の初期値はチェック状態に従い、表示時は点の更新を行う', () => {
  assert.equal(pure.scanPointsShouldBeVisible(true), true)
  assert.equal(pure.scanPointsShouldBeVisible(false), false)
  assert.match(appSource, /window\.addEventListener\('pageshow', syncScanVisibility\)/)
  assert.match(appSource, /window\.addEventListener\('pageshow', syncScanVisibility\)\s+syncScanVisibility\(\)/)
  assert.match(appSource, /if \(scanPoints\.visible\) updateScanPoints\(\)/)
})

test('ポインタの取りこぼしではドラッグを終了し、app が capture と cancel を配線する', () => {
  assert.equal(pure.shouldEndPointerDrag(0), true)
  assert.equal(pure.shouldEndPointerDrag(1), false)
  assert.match(appSource, /renderer\.domElement\.setPointerCapture\(event\.pointerId\)/)
  assert.match(appSource, /pure\.shouldEndPointerDrag\(event\.buttons\)/)
  assert.match(appSource, /addEventListener\('pointercancel',[^\n]*downInfo = null/)
  assert.match(appSource, /addEventListener\('lostpointercapture',[^\n]*downInfo = null/)
})

test('worldToThree / threeToWorld は互いに戻る', () => {
  assert.deepEqual(pure.worldToThree([1, 2, 3]), [1, 3, -2])
  assert.deepEqual(pure.threeToWorld([1, 3, -2]), [1, 2, 3])
  const w = [0.5, -1.5, 0.25]
  assert.deepEqual(pure.threeToWorld(pure.worldToThree(w)), w)
})

test('worldToThree は固有回転（前方向の yaw が three の rotation.y に対応する）', () => {
  // ワールドで yaw=裏（-x を向く）機体の前方向ベクトルは (-1, 0)。
  // three の rotation.y=pi は +x を (-1, 0) へ写す。
  const fwd = pure.worldToThree([Math.cos(Math.PI), Math.sin(Math.PI), 0])
  approx(fwd[0], -1)
  approx(fwd[2], 0)
})

test('wrapAngle と lerpAngle は最短回転をする', () => {
  // ±π は同じ向き（範囲の端の揺れは ± で吸収する）。
  approx(Math.abs(pure.wrapAngle(3 * Math.PI)), Math.PI)
  approx(Math.abs(pure.wrapAngle(-3 * Math.PI)), Math.PI)
  // 170° から -170° へは 20° だけ回る（340° 大回りしない）。
  const mid = pure.lerpAngle((170 * Math.PI) / 180, (-170 * Math.PI) / 180, 0.5)
  approx(Math.abs(pure.wrapAngle(mid)), Math.PI)
})

test('interpolateSamples は2受信の間を補間する', () => {
  const samples = [
    { wallMs: 0, robot: [0, 0, 0], person: [1, 1, 0], boxes: [['sim_box_1', 0, 0]], cmd: [0, 0], vel: [0, 0] },
    { wallMs: 100, robot: [2, 4, 1], person: [3, 1, 2], boxes: [['sim_box_1', 2, 2], ['sim_box_2', 5, 5]], cmd: [0.4, 0.2], vel: [0.2, 0.1] },
  ]
  const pose = pure.interpolateSamples(samples, 50)
  assert.deepEqual(pose.robot, [1, 2, 0.5])
  assert.deepEqual(pose.person, [2, 1, 1])
  assert.deepEqual(pose.boxes, [['sim_box_1', 1, 1], ['sim_box_2', 5, 5]])
  assert.deepEqual(pose.cmd, [0.2, 0.1])
})

test('interpolateSamples は最後より先で外挿しない（止まって見せる）', () => {
  const samples = [
    { wallMs: 0, robot: [0, 0, 0], person: [0, 0, 0], boxes: [], cmd: [0, 0], vel: [0, 0] },
    { wallMs: 100, robot: [1, 0, 0], person: [0, 0, 0], boxes: [], cmd: [0.3, 0], vel: [0.3, 0] },
  ]
  assert.deepEqual(pure.interpolateSamples(samples, 1000).robot, [1, 0, 0])
  assert.deepEqual(pure.interpolateSamples(samples, -50).robot, [0, 0, 0])
  assert.equal(pure.interpolateSamples([], 0), null)
  assert.equal(pure.interpolateSamples(null, 0), null)
})

test('isStale は最終受信からの経過で判定する', () => {
  const samples = [{ wallMs: 1000, robot: [0, 0, 0], person: [0, 0, 0], boxes: [] }]
  assert.equal(pure.isStale(samples, 1400), false)
  assert.equal(pure.isStale(samples, 1600), true)
  assert.equal(pure.isStale([], 0), true)
})

test('floorPointFromRay は three の床との交点をワールドで返す', () => {
  // 斜め下向きのレイ: three (0,2,0) から (0,-1,-1) 方向 → 床は three (0,0,-2) → world (0,2)。
  const hit = pure.floorPointFromRay([0, 2, 0], [0, -1, -1])
  approx(hit[0], 0)
  approx(hit[1], 2)
  // 上向きなら交点なし。
  assert.equal(pure.floorPointFromRay([0, 2, 0], [0, 1, 0]), null)
})

test('isInsideBounds は範囲外と非有限を弾く', () => {
  const bounds = [-5, 5, -5, 5]
  assert.equal(pure.isInsideBounds(5, 0, bounds), true)
  assert.equal(pure.isInsideBounds(5.1, 0, bounds), false)
  assert.equal(pure.isInsideBounds(Number.NaN, 0, bounds), false)
})

test('scanToWorldPoints は無効な点を捨ててワールド座標にする', () => {
  const scan = {
    pose: [1, 2, 0], a0: 0, da: Math.PI / 2,
    r: [1, 2, null, Number.NaN],
  }
  const pts = pure.scanToWorldPoints(scan)
  assert.equal(pts.length, 2)
  approx(pts[0][0], 2); approx(pts[0][1], 2) // 前方 1m
  approx(pts[1][0], 1); approx(pts[1][1], 4) // 左方 2m
})

test('followCamera は機体の後方上に置く', () => {
  // yaw=0（+x 向き）ならカメラは -x 側。
  const cam = pure.followCamera([0, 0, 0])
  assert.ok(cam.position[0] < 0)
  approx(cam.position[1], 2.6) // three の高さ
  // yaw=90°（+y 向き）ならカメラは -y（world）側 → three では +z 側。
  const cam2 = pure.followCamera([0, 0, Math.PI / 2])
  assert.ok(cam2.position[2] > 0)
})

test('topCamera と orbitCamera は有限な three 座標を返す', () => {
  for (const cam of [pure.topCamera([1, 2, 0.3]), pure.orbitCamera([1, 2, 0.3], 0.5, 0.7, 9)]) {
    assert.ok(cam.position.every(Number.isFinite))
    assert.ok(cam.target.every(Number.isFinite))
  }
})

test('chooseFollowCamera は壁に当たったら手前まで寄せる', () => {
  const base = { robotPose: [0, 0, 0], robotTop: [0, 0, 0], desired: [5, 0, 0] }
  // 当たらなければ希望どおり。
  let c = pure.chooseFollowCamera({ ...base, hitDistance: null })
  assert.deepEqual(c.position, [5, 0, 0])
  assert.equal(c.mode, 'follow')
  // 希望より遠くで当たっても希望どおり。
  c = pure.chooseFollowCamera({ ...base, hitDistance: 99 })
  assert.deepEqual(c.position, [5, 0, 0])
  // 3 m で当たれば 0.2 m 手前の 2.8 m まで寄せる。
  c = pure.chooseFollowCamera({ ...base, hitDistance: 3 })
  assert.deepEqual(c.position, [2.8, 0, 0])
  assert.equal(c.mode, 'follow')
})

test('chooseFollowCamera は短いとき真上へ替わりヒステリシスで戻る', () => {
  const base = { robotPose: [0, 0, 0], robotTop: [0, 0, 0], desired: [5, 0, 0] }
  // 寄せた距離 1.7 m（hit 1.9）なら真上（three の高さ 4・後方 0.6）。
  let c = pure.chooseFollowCamera({ ...base, hitDistance: 1.9 })
  assert.equal(c.mode, 'top')
  assert.deepEqual(c.position, [-0.6, 4, 0])
  // 境界 1.8 m（hit 2.0）では真上に入らない。
  c = pure.chooseFollowCamera({ ...base, hitDistance: 2.0 })
  assert.equal(c.mode, 'follow')
  // 真上中は 2.0 m（hit 2.2）でも戻らず、2.2 m（hit 2.4）で戻る。
  c = pure.chooseFollowCamera({ ...base, hitDistance: 2.2, previousTop: true })
  assert.equal(c.mode, 'top')
  c = pure.chooseFollowCamera({ ...base, hitDistance: 2.45, previousTop: true })
  assert.equal(c.mode, 'follow')
  approx(c.position[0], 2.25)
  approx(c.position[1], 0)
  approx(c.position[2], 0)
  // 真上中で当たらなくなれば希望の位置へ戻る。
  c = pure.chooseFollowCamera({ ...base, hitDistance: null, previousTop: true })
  assert.equal(c.mode, 'follow')
  assert.deepEqual(c.position, [5, 0, 0])
})

test('clampRightWidth は右ペインの幅を画面内に収める', () => {
  assert.equal(pure.clampRightWidth(2000, 1366), 1046)
  assert.equal(pure.clampRightWidth(100, 1366), 320)
  assert.equal(pure.clampRightWidth(820, 1366), 820)
})

test('formatVelocity は stale のとき速度を出さない', () => {
  assert.equal(pure.formatVelocity('実際', [0.3, 0.1], false), '実際: 0.30 m/s, 0.10 rad/s')
  assert.equal(pure.formatVelocity('実際', [0.3, 0.1], true), '実際: -')
  assert.equal(pure.formatVelocity('指令', null, false), '指令: -')
})

test('rtfClass は 0.9 未満で警告色', () => {
  assert.equal(pure.rtfClass(0.99), 'ok')
  assert.equal(pure.rtfClass(0.85), 'warn')
  assert.equal(pure.rtfClass(null), 'unknown')
})
