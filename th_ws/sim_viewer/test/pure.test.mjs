import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as pure from '../web/pure.js'

const appSource = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8')
const htmlSource = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8')
const cssSource = readFileSync(new URL('../web/style.css', import.meta.url), 'utf8')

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

test('ツールバーは役割ごとに色と形を分け、札を分かりやすい言葉にする', () => {
  for (const text of ['視点', 'クリックで:', '操作しない', '一度押す:',
    '人を消す', '物を全部消す', '機体に戻す', 'LiDAR の点']) {
    assert.ok(htmlSource.includes(text), text)
  }
  assert.ok(!htmlSource.includes('床をクリック'))
  assert.ok(!htmlSource.includes('視点のみ'))
  for (const role of ['role-view', 'role-click', 'role-once', 'role-display']) {
    assert.ok(htmlSource.includes(role), role)
    assert.ok(cssSource.includes(`.${role}`), role)
  }
  assert.match(cssSource, /button\.seg\.role-click\.active/)
  assert.match(cssSource, /button\.seg\.role-view\.active/)
  assert.match(htmlSource, /id="hidePerson"[^>]*>人を消す/)
  assert.match(htmlSource, /id="resetOrbit"[^>]*>機体に戻す/)
})

test('カメラの選択と新しい物（低い箱・机・物を消す）の札を出す', () => {
  for (const text of ['低い箱を置く', '机を置く', '物を消す', 'カメラの点',
                      'なし', '付ける', '付けて避ける']) {
    assert.ok(htmlSource.includes(text), text)
  }
  assert.match(htmlSource, /id="depthModeSelect"/)
  assert.match(htmlSource, /id="showDepth"[^>]*checked/)
  assert.match(htmlSource, /id="statusDepth"/)
  assert.match(htmlSource, /class="seg role-camera"/)
  assert.match(cssSource, /select\.seg\.role-camera/)
  assert.match(cssSource, /select\.seg\.role-camera:disabled/)
  assert.match(htmlSource, /id="restartBanner"/)
})

test('floorClickMessage は低い箱と机の置く操作をメッセージにする', () => {
  assert.deepEqual(pure.floorClickMessage('low_box_put', 1, 2),
    { type: 'low_box_put', x: 1, y: 2 })
  assert.deepEqual(pure.floorClickMessage('desk_put', 1, 2),
    { type: 'desk_put', x: 1, y: 2 })
})

test('depthRestartDecision は待つ・読み直す・案内を切り替える', () => {
  const ready = { depth_mode: 'on', mode: 'IDLE' }
  // 依頼していなければ待つ。
  assert.equal(pure.depthRestartDecision({ requested: null, status: ready, elapsedMs: 0 }), 'wait')
  // 揃っていれば読み直す。
  assert.equal(pure.depthRestartDecision({ requested: 'on', status: ready, elapsedMs: 1000 }), 'reload')
  // depth_mode が頼んだ値でなければ待つ。
  const notYet = { depth_mode: 'off', mode: 'IDLE' }
  assert.equal(pure.depthRestartDecision({ requested: 'on', status: notYet, elapsedMs: 1000 }), 'wait')
  // mode が届いていなければ待つ。
  assert.equal(pure.depthRestartDecision({ requested: 'on', status: { depth_mode: 'on', mode: '' }, elapsedMs: 1000 }), 'wait')
  assert.equal(pure.depthRestartDecision({ requested: 'on', status: null, elapsedMs: 1000 }), 'wait')
  // 120 秒来なければ案内（ちょうど境界と、揃ったときは120秒後でも読み直しを優先）。
  assert.equal(pure.depthRestartDecision({ requested: 'on', status: notYet, elapsedMs: 119999 }), 'wait')
  assert.equal(pure.depthRestartDecision({ requested: 'on', status: notYet, elapsedMs: 120000 }), 'guide')
  assert.equal(pure.depthRestartDecision({ requested: 'on', status: ready, elapsedMs: 120000 }), 'reload')
})

test('formatDepthStatus はなし・点数・途絶を出し分ける', () => {
  assert.equal(pure.formatDepthStatus({ hasCamera: false, count: 3, lastSeenMs: 0, nowMs: 0 }), 'カメラ: なし')
  assert.equal(pure.formatDepthStatus({ hasCamera: true, count: 42, lastSeenMs: 1000, nowMs: 2000 }), 'カメラ: 障害物 42 点')
  // 2 秒来なければ途絶（ちょうど 2 秒はまだ途絶ではない）。
  assert.equal(pure.formatDepthStatus({ hasCamera: true, count: 42, lastSeenMs: 1000, nowMs: 3000 }), 'カメラ: 障害物 42 点')
  assert.equal(pure.formatDepthStatus({ hasCamera: true, count: 42, lastSeenMs: 1000, nowMs: 3001 }), 'カメラ: 途絶')
  // まだ来ていない場合も途絶にする。
  assert.equal(pure.formatDepthStatus({ hasCamera: true, count: 0, lastSeenMs: null, nowMs: 99999 }), 'カメラ: 途絶')
})

test('カメラの選択は使えない像で押せなくし、点の表示はカメラなしでは出さない', () => {
  assert.equal(pure.depthModeSelectEnabled(true), true)
  assert.equal(pure.depthModeSelectEnabled(false), false)
  assert.equal(pure.depthPointsShouldBeVisible(true, true), true)
  assert.equal(pure.depthPointsShouldBeVisible(true, false), false)
  assert.equal(pure.depthPointsShouldBeVisible(false, true), false)
})

test('floorClickMessage は操作しないを送らず、床クリックの操作をメッセージにする', () => {
  assert.equal(pure.floorClickMessage('view', 1, 2), null)
  assert.equal(pure.floorClickMessage('box_remove', 1, 2), null)
  assert.equal(pure.floorClickMessage('unknown', 1, 2), null)
  assert.deepEqual(pure.floorClickMessage('person_goto', 1, 2, 0.8),
    { type: 'person_goto', x: 1, y: 2, speed: 0.8 })
  assert.deepEqual(pure.floorClickMessage('person_place', 1, 2),
    { type: 'person_place', x: 1, y: 2 })
  assert.deepEqual(pure.floorClickMessage('box_put', 1, 2),
    { type: 'box_put', x: 1, y: 2 })
})

test('floorClickEffects は送る形と印の出す・消すをまとめて返す', () => {
  for (const tool of ['view', 'box_remove', 'unknown']) {
    assert.deepEqual(pure.floorClickEffects(tool, 1, 2), { message: null, marker: null }, tool)
  }
  assert.deepEqual(pure.floorClickEffects('person_goto', 1, 2, 0.8), {
    message: { type: 'person_goto', x: 1, y: 2, speed: 0.8 },
    marker: 'show',
  })
  assert.deepEqual(pure.floorClickEffects('person_place', 1, 2), {
    message: { type: 'person_place', x: 1, y: 2 },
    marker: 'clear',
  })
  assert.deepEqual(pure.floorClickEffects('box_put', 1, 2), {
    message: { type: 'box_put', x: 1, y: 2 },
    marker: null,
  })
  assert.match(appSource, /const effects = pure\.floorClickEffects\(tool, x, y, 0\.8\)/)
  assert.match(appSource, /if \(!effects\.message\) return/)
  assert.match(appSource, /if \(effects\.marker === 'show'\) showDestinationMarker\(x, y\)/)
  assert.match(appSource, /else if \(effects\.marker === 'clear'\) clearDestinationMarker\('person_place'\)/)
  assert.match(appSource, /send\(effects\.message\)/)
})

test('orbitDragKind は自由視点で右ドラッグか Shift＋左ドラッグを平行移動にする', () => {
  const free = (extra) => pure.orbitDragKind({ viewMode: 'free', ...extra })
  assert.equal(free({ tool: 'view', button: 0 }), 'rotate')
  assert.equal(free({ tool: 'view', button: 2 }), 'pan')
  assert.equal(free({ tool: 'person_goto', button: 2 }), 'pan')
  assert.equal(free({ tool: 'person_goto', button: 0, shiftKey: true }), 'pan')
  assert.equal(free({ tool: 'view', button: 0, shiftKey: true }), 'pan')
  assert.equal(free({ tool: 'person_goto', button: 0 }), 'none')
  assert.equal(free({ tool: 'view', button: 1 }), 'none')
  assert.equal(pure.orbitDragKind({ viewMode: 'follow', button: 2 }), 'none')
  assert.match(appSource, /pure\.orbitDragKind\(/)
  assert.match(appSource, /addEventListener\('contextmenu', \(event\) => event\.preventDefault\(\)\)/)
})

test('panOrbitCenter はドラッグと同じ向きに中心を床に沿って動かす', () => {
  const opts = { azimuth: 0, distance: 10, viewportHeight: 100, fovDeg: 90 }
  // 画素あたり 2*10*tan(45°)/100 = 0.2 m。
  let center = pure.panOrbitCenter([1, 2], { ...opts, dx: 10, dy: 0 })
  // 右へ 10 px 引くと、掴んだ床が右へ動くよう中心は左（-y ワールド）へ。
  approx(center[0], 1); approx(center[1], 0)
  center = pure.panOrbitCenter([1, 2], { ...opts, dx: 0, dy: 10 })
  // 下へ 10 px 引くと、中心は手前（+x ワールド）ではなく画面の上側へ。
  approx(center[0], -1); approx(center[1], 2)
  // 動かさなければ同じ。
  assert.deepEqual(pure.panOrbitCenter([1, 2], { ...opts, dx: 0, dy: 0 }), [1, 2])
})

test('panOrbitCenter は方位が変わっても右と手前の向きを回す', () => {
  const opts = { distance: 10, viewportHeight: 100, fovDeg: 90, dx: 10, dy: 0 }
  const center = pure.panOrbitCenter([0, 0], { ...opts, azimuth: Math.PI / 2 })
  // az=90° の画面右は世界の +x。右へ引くと中心は -x へ。
  approx(center[0], -2); approx(center[1], 0)
})

test('effectiveOrbitCenter と resetOrbitCenter は機体追従へ戻せる', () => {
  assert.deepEqual(pure.effectiveOrbitCenter([3, 4, 0], null), [3, 4])
  const moved = pure.effectiveOrbitCenter([9, 9, 0], [1, 2])
  assert.deepEqual(moved, [1, 2])
  assert.equal(pure.resetOrbitCenter(), null)
  assert.match(appSource, /orbit\.center = pure\.resetOrbitCenter\(\)/)
  assert.match(appSource, /pure\.effectiveOrbitCenter\(pose\.robot, orbit\.center\)/)
  assert.match(appSource, /orbit\.center = pure\.panOrbitCenter\(/)
})

test('destinationMarkerShouldClear は到着と各種の解除で印を消す', () => {
  const marker = { x: 5, y: 5 }
  assert.equal(pure.destinationMarkerShouldClear(null, [5, 5], null), false)
  assert.equal(pure.destinationMarkerShouldClear(marker, [4.7, 5], null), true)
  assert.equal(pure.destinationMarkerShouldClear(marker, [4.69, 5], null), false)
  for (const event of ['notice', 'person_stop', 'person_place', 'person_hide']) {
    assert.equal(pure.destinationMarkerShouldClear(marker, [0, 0], event), true, event)
  }
  assert.equal(pure.destinationMarkerShouldClear(marker, null, null), false)
  assert.match(appSource, /pure\.destinationMarkerShouldClear\(/)
})

test('人を消すと非表示にし、サーバの person_hidden に従う', () => {
  assert.match(appSource, /send\(\{ type: 'person_hide' \}\)/)
  assert.match(appSource, /personObj\.visible = !personHidden/)
  assert.match(appSource, /personHidden = Boolean\(msg\.person_hidden\)/)
})
