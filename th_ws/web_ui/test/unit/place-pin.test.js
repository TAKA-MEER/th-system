// parts/placePin.js（D152・D153 地図に仮のピンを置く登録の計算）。
// 壁の距離・壁の上・しきい値の判定と 2 点の向きは、機体の Python の関数の答え
// （place-pin-cases.json。gen_place_pin_cases.py で作り直す）と突き合わせる。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  cellOccupied, clearanceState, handleViewPos, hitTestPin, nearestLethalDistance,
  nearestWallYaw, nextPinNumber, pinTapPoints, placePinReduce, screenUpYaw, viewToWorld,
  wrapAngle,
} from '../../src/parts/placePin.js'
import { PIN_PARAM_NAMES, mergePinParams, pinParamsComplete } from '../../src/ros/pinRegistrarParams.js'
import { computeMapView, rotateViewPoint, worldToCanvas } from '../../src/mapGeometry.js'

const CASES = JSON.parse(readFileSync(new URL('./place-pin-cases.json', import.meta.url)))
const RES = CASES.resolution
const PARAMS = {
  minClearanceHomeM: 0.45, minClearancePanelM: 0.81, lethalThreshold: 65,
  searchRadiusM: 1.2, minSpacingM: 0.3,
}
const Q0 = { x: 0, y: 0, z: 0, w: 1 }
const DEG = 180 / Math.PI

function makeMap(width, height, origin, rects, Type = Int8Array) {
  const data = new Type(width * height)
  for (const [i0, j0, i1, j1, v] of rects) {
    for (let j = j0; j <= j1; j += 1) for (let i = i0; i <= i1; i += 1) data[j * width + i] = v
  }
  return {
    info: { width, height, resolution: RES, origin: { position: { x: origin[0], y: origin[1] }, orientation: Q0 } },
    data,
  }
}
// 8 m 四方、原点 (-4,-4)。cell(x) で座標 → マス番号
const cell = (m) => Math.round((m + 4) / RES)
const room = (rects) => makeMap(160, 160, [-4, -4], rects)
// y=1.0〜1.1 の横の壁（北）
const NORTH = [0, cell(1), 159, cell(1) + 1, 100]
const assertDeg = (got, wantDeg, tol, msg) => {
  const diff = Math.abs(wrapAngle(got - wantDeg / DEG)) * DEG
  assert.ok(diff <= tol, `${msg ?? ''} 向き ${(got * DEG).toFixed(2)}° / 期待 ${wantDeg}°±${tol}`)
}

test('機体の Python の関数と、距離・壁の上・判定が一致する', () => {
  assert.ok(CASES.cases.length >= 200)
  const maps = Object.fromEntries(Object.entries(CASES.scenes).map(
    ([n, rects]) => [n, makeMap(CASES.width, CASES.height, CASES.origin, rects)]))
  let occ = 0, warn = 0
  for (const c of CASES.cases) {
    const m = maps[c.scene]
    const d = nearestLethalDistance(m, c.x, c.y, 1.2, 65)
    const at = `${c.scene} (${c.x}, ${c.y})`
    if (c.d == null) assert.equal(d, Infinity, at)
    else assert.ok(Math.abs(d - c.d) < 1e-12, `${at}: ${d} != ${c.d}`)
    assert.equal(cellOccupied(m, c.x, c.y, 65), c.occ, at)
    for (const [kind, key] of [['HOME', 'home'], ['PANEL', 'panel']]) {
      assert.equal(clearanceState(m, c.x, c.y, kind, PARAMS).near, c[key] === 'warn', `${at} ${kind}`)
    }
    occ += c.occ ? 1 : 0
    warn += c.panel === 'warn' ? 1 : 0
  }
  // 場面が片寄って素通りしていないこと
  assert.ok(occ > 5 && warn > 50 && warn < CASES.cases.length - 50, `${occ} ${warn}`)
})

test('しきい値ちょうどは「近い」にしない（機体は >= で ok）', () => {
  const m = room([[cell(0), cell(1), cell(0), cell(1), 100]])
  const wy = -4 + (cell(1) + 0.5) * RES
  const wx = -4 + (cell(0) + 0.5) * RES
  const d = nearestLethalDistance(m, wx, wy - 0.45, 1.2, 65)
  assert.equal(clearanceState(m, wx, wy - 0.45, 'HOME', { ...PARAMS, minClearanceHomeM: d }).near, false)
  assert.equal(clearanceState(m, wx, wy - 0.45, 'HOME', { ...PARAMS, minClearanceHomeM: d + 1e-9 }).near, true)
})

test('しきい値・地図が読めていない間は「近すぎる」と言わない', () => {
  const m = room([NORTH])
  assert.equal(clearanceState(m, 0, 0.9, 'PANEL', PARAMS).near, true)
  for (const k of ['minClearancePanelM', 'lethalThreshold', 'searchRadiusM']) {
    assert.equal(clearanceState(m, 0, 0.9, 'PANEL', { ...PARAMS, [k]: null }).near, false, k)
  }
  assert.equal(clearanceState(null, 0, 0.9, 'PANEL', PARAMS).near, false)
  assert.equal(clearanceState(m, 0, 0.9, 'PANEL', null).near, false)
})

test('種別ごとに別のしきい値を使う', () => {
  const m = room([NORTH])
  assert.equal(clearanceState(m, 0, 0.4, 'HOME', PARAMS).near, false) // 約 0.6 m
  assert.equal(clearanceState(m, 0, 0.4, 'PANEL', PARAMS).near, true)
})

test('未知が 255 で届いても壁と読まない', () => {
  const m = makeMap(160, 160, [-4, -4], [NORTH.slice(0, 4).concat(255)], Uint8Array)
  assert.equal(nearestLethalDistance(m, 0, 0.9, 1.2, 65), Infinity)
  assert.equal(cellOccupied(m, 0, 1.01, 65), false)
  assert.equal(nearestWallYaw(m, 0, 0.9, PARAMS), null)
})

test('まっすぐな壁の前では、壁に垂直な向き（北・南・東・西）', () => {
  const walls = [
    [NORTH, 90, [0, 0.5]],
    [[0, cell(-1) - 2, 159, cell(-1) - 1, 100], -90, [0, -0.5]],
    [[cell(1), 0, cell(1) + 1, 159, 100], 0, [0.5, 0]],
    [[cell(-1) - 2, 0, cell(-1) - 1, 159, 100], 180, [-0.5, 0]],
  ]
  for (const [rect, want, [x, y]] of walls) {
    const m = room([rect])
    for (let k = 0; k < 20; k += 1) {
      const off = k * 0.0137
      const vertical = want === 90 || want === -90
      assertDeg(nearestWallYaw(m, x + (vertical ? off : 0), y + (vertical ? 0 : off), PARAMS), want, 1)
    }
  }
})

test('斜めの壁（45°）でも壁に垂直に近く、1 マス動かしても震えない', () => {
  const m = room(Array.from({ length: 140 }, (_, k) => [k + 10, k + 10, k + 11, k + 10, 100]))
  let prev = null
  for (let k = 0; k < 60; k += 1) {
    const s = -1 + k * RES
    const yaw = nearestWallYaw(m, s + 0.35, s - 0.35, PARAMS, prev)
    assertDeg(yaw, 135, 8)
    if (prev != null) assert.ok(Math.abs(wrapAngle(yaw - prev)) * DEG < 4)
    prev = yaw
  }
})

test('角では 2 つの壁の間を向き、片方に寄れば近い方を向く', () => {
  const m = room([NORTH, [cell(1), 0, cell(1) + 1, 159, 100]])
  assertDeg(nearestWallYaw(m, 0.5, 0.5, PARAMS), 45, 6)
  assertDeg(nearestWallYaw(m, 0.0, 0.6, PARAMS), 90, 1)
  assertDeg(nearestWallYaw(m, 0.6, 0.0, PARAMS), 0, 1)
})

test('柱と細い壁の方を向く', () => {
  const pillar = room([[cell(0), cell(0), cell(0) + 3, cell(0) + 3, 100]])
  assertDeg(nearestWallYaw(pillar, 0.1, -0.6, PARAMS), 90, 3)
  assertDeg(nearestWallYaw(pillar, 0.8, 0.1, PARAMS), 180, 3)
  const post = room([[cell(0), cell(0), cell(0), cell(0), 100]])
  assertDeg(nearestWallYaw(post, 0.525, 0.525, PARAMS), -135, 3)
  const thin = room([[cell(0), 0, cell(0), 159, 100]])
  assertDeg(nearestWallYaw(thin, -0.4, 0.3, PARAMS), 0, 1)
})

test('通路の中央（両側の壁がほぼ同じ距離）では直前の向きを保つ', () => {
  const m = room([NORTH, [0, cell(-1) - 2, 159, cell(-1) - 1, 100]])
  let yaw = nearestWallYaw(m, 0, 0.3, PARAMS)
  assertDeg(yaw, 90, 1)
  for (const y of [0.05, 0.02, 0, -0.02, 0.02, -0.03, 0]) {
    yaw = nearestWallYaw(m, 0, y, PARAMS, yaw)
    assertDeg(yaw, 90, 1, `y=${y}`)
  }
  // 反対側にはっきり寄れば向きが変わる
  assertDeg(nearestWallYaw(m, 0, -0.3, PARAMS, yaw), -90, 1)
  // 直前の向きが壁の無い方なら保たない（どちらかの壁を向く）
  const side = nearestWallYaw(m, 0, 0.001, PARAMS, 0)
  assert.ok(Math.abs(Math.abs(side * DEG) - 90) < 2, `${side * DEG}`)
})

test('近くに壁が無ければ null、機体の探す半径まで', () => {
  const m = room([NORTH])
  assert.equal(nearestWallYaw(m, 0, 1 - 1.25, PARAMS), null)
  assertDeg(nearestWallYaw(m, 0, 1 - 1.15, PARAMS), 90, 1)
  assert.equal(nearestWallYaw(m, 0, 0.5, { ...PARAMS, searchRadiusM: 0.3 }), null)
  assert.equal(nearestWallYaw(room([]), 0, 0, PARAMS), null)
  assert.equal(nearestWallYaw(m, 30, 30, PARAMS), null) // 地図の外
  assert.equal(nearestWallYaw(m, 0, 0.5, { ...PARAMS, lethalThreshold: null }), null)
})

test('画面の上の向きは、回した表示でも見たままの上', () => {
  const info = room([]).info
  const view = computeMapView(info, 600, 400)
  for (const rot of [0, 45, 90, 180, -45]) {
    const yaw = screenUpYaw({ info }, rot)
    const at = (x, y) => rotateViewPoint(...worldToCanvas(x, y, info, view), 300, 200, rot)
    const a = at(0, 0), b = at(Math.cos(yaw), Math.sin(yaw))
    assert.ok(Math.abs(b[0] - a[0]) < 1e-6 && b[1] < a[1], `rot=${rot}`)
  }
})

test('viewToWorld は拡大・移動・回転した表示の点を map の座標へ戻す', () => {
  const info = room([]).info
  const view = computeMapView(info, 600, 400, { zoom: 2.5, panX: 40, panY: -30 })
  for (const rot of [0, 45, 90, 180]) {
    const vb = rotateViewPoint(...worldToCanvas(1.2, -0.7, info, view), 300, 200, rot)
    const w = viewToWorld(vb, { info, view, rotDeg: rot, cx: 300, cy: 200 })
    assert.ok(Math.abs(w.x - 1.2) < 1e-9 && Math.abs(w.y + 0.7) < 1e-9, `rot=${rot}`)
  }
})

test('回すための丸は画面上の長さが一定で、向きの先に出る', () => {
  const info = room([]).info
  const near = (p, q) => assert.ok(Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-9, `${p} != ${q}`)
  near(handleViewPos([100, 100], 0, { info, lengthPx: 80 }), [180, 100])
  near(handleViewPos([100, 100], Math.PI / 2, { info, lengthPx: 80 }), [100, 20])
  near(handleViewPos([100, 100], Math.PI / 2, { info, rotDeg: 90, lengthPx: 80 }), [180, 100])
})

test('押した所で、回す・動かす・地図の移動を分ける（丸が先）', () => {
  const g = { pinView: [100, 100], handleView: [130, 100], handleR: 22, pinR: 30 }
  assert.equal(hitTestPin([140, 100], g), 'rotate')
  assert.equal(hitTestPin([112, 100], g), 'rotate')
  assert.equal(hitTestPin([95, 100], g), 'move')
  assert.equal(hitTestPin([200, 200], g), null)
})

const CTX = { map: room([NORTH]), params: PARAMS, rotDeg: 0 }
const run = (pin, actions, ctx = CTX) => actions.reduce(
  (s, a) => placePinReduce(s.pin, a, ctx), { pin, rejected: null })

test('置くと一番近い壁の方を向き、壁が無ければ画面の上', () => {
  const a = run(null, [{ type: 'place', kind: 'PANEL', x: 0, y: 0.3 }])
  assertDeg(a.pin.yaw, 90, 1)
  assert.equal(a.pin.userRotated, false)
  const b = run(null, [{ type: 'place', kind: 'PANEL', x: 0, y: -2 }], { ...CTX, rotDeg: 90 })
  assertDeg(b.pin.yaw, 180, 0.001)
})

test('壁の上には置けず、動かせない', () => {
  const on = run(null, [{ type: 'place', kind: 'HOME', x: 0, y: 1.02 }])
  assert.equal(on.pin, null)
  assert.equal(on.rejected, 'wall')
  const s = run(null, [{ type: 'place', kind: 'HOME', x: 0, y: 0.3 },
    { type: 'grab', part: 'move', x: 0, y: 0.3 }])
  const moved = placePinReduce(s.pin, { type: 'drag', x: 0, y: 1.02 }, CTX)
  assert.equal(moved.rejected, 'wall')
  assert.deepEqual([moved.pin.x, moved.pin.y], [0, 0.3])
  const back = placePinReduce(moved.pin, { type: 'drag', x: 0.2, y: 0.5 }, CTX)
  assert.equal(back.rejected, null)
  assert.deepEqual([back.pin.x, back.pin.y], [0.2, 0.5])
  assert.equal(placePinReduce(s.pin, { type: 'moveTo', x: 0, y: 1.02 }, CTX).rejected, 'wall')
})

test('つまんで動かすと、つまんだ所と中心のずれを保つ', () => {
  const s = run(null, [{ type: 'place', kind: 'PANEL', x: 0, y: 0 },
    { type: 'grab', part: 'move', x: 0.1, y: -0.05 }, { type: 'drag', x: 0.6, y: 0.15 }])
  assert.ok(Math.abs(s.pin.x - 0.5) < 1e-12 && Math.abs(s.pin.y - 0.2) < 1e-12)
  const rel = placePinReduce(s.pin, { type: 'release' }, CTX)
  assert.equal(rel.pin.grab, null)
  assert.equal(placePinReduce(rel.pin, { type: 'drag', x: 2, y: 0 }, CTX).pin, rel.pin)
})

test('自分で回すまでは動かした先の壁を向き、回したら保つ', () => {
  const ctx = { ...CTX, map: room([NORTH, [cell(1), 0, cell(1) + 1, 159, 100]]) }
  let s = run(null, [{ type: 'place', kind: 'PANEL', x: -1, y: 0.5 }], ctx)
  assertDeg(s.pin.yaw, 90, 1)
  s = run(s.pin, [{ type: 'grab', part: 'move', x: -1, y: 0.5 }, { type: 'drag', x: 0.5, y: -1 }], ctx)
  assertDeg(s.pin.yaw, 0, 1)
  s = run(s.pin, [{ type: 'release' },
    { type: 'grab', part: 'rotate', x: 1.5, y: -1 }, { type: 'drag', x: 0.5, y: 0 }], ctx)
  assertDeg(s.pin.yaw, 90, 0.001)
  assert.equal(s.pin.userRotated, true)
  s = run(s.pin, [{ type: 'release' }, { type: 'grab', part: 'move', x: 0.5, y: -1 },
    { type: 'drag', x: -1, y: -1.5 }, { type: 'refresh' }], ctx)
  assertDeg(s.pin.yaw, 90, 0.001)
})

test('丸をつまんだ所が中心線からずれていても向きが跳ばず、±180° をまたげる', () => {
  let s = run(null, [{ type: 'place', kind: 'PANEL', x: 0, y: -2 }, { type: 'rotateTo', yaw: 175 / DEG }])
  const at = (deg) => ({ x: Math.cos(deg / DEG), y: -2 + Math.sin(deg / DEG) })
  s = run(s.pin, [{ type: 'grab', part: 'rotate', ...at(170) }])
  s = run(s.pin, [{ type: 'drag', ...at(170) }])
  assertDeg(s.pin.yaw, 175, 1e-6)
  s = run(s.pin, [{ type: 'drag', ...at(-178) }])
  assertDeg(s.pin.yaw, -173, 1e-6)
  assert.ok(s.pin.yaw > -Math.PI && s.pin.yaw <= Math.PI)
  assert.equal(run(s.pin, [{ type: 'drag', x: 0, y: -2 }]).pin, s.pin)
})

test('丸を押して離しただけでは「自分で回した」にしない', () => {
  const s = run(null, [{ type: 'place', kind: 'PANEL', x: 0, y: 0.3 }])
  const t = run(s.pin, [{ type: 'grab', part: 'rotate', x: 0.02, y: 0.6 },
    { type: 'drag', x: 0.02, y: 0.6 }, { type: 'release' }])
  assert.equal(t.pin.userRotated, false)
})

test('やめる・登録し直し・種別の切り替え・読み込み後の向き直し', () => {
  const s = run(null, [{ type: 'place', kind: 'PANEL', x: 0, y: 0.3 }])
  assert.equal(run(s.pin, [{ type: 'cancel' }]).pin, null)
  assert.equal(run(s.pin, [{ type: 'kind', kind: 'HOME' }]).pin.kind, 'HOME')
  const saved = {
    id: 'panel_3', kind: 'PANEL',
    pose: { position: { x: 0.5, y: 0.2 }, orientation: { x: 0, y: 0, z: Math.sin(-0.5), w: Math.cos(-0.5) } },
  }
  const r = run(null, [{ type: 'rereg', saved }]).pin
  assert.deepEqual([r.kind, r.x, r.y, r.reregId, r.userRotated], ['PANEL', 0.5, 0.2, 'panel_3', true])
  assert.ok(Math.abs(r.yaw + 1) < 1e-12)
  const moved = run(r, [{ type: 'moveTo', x: -1, y: 0 }]).pin
  assert.ok(Math.abs(moved.yaw + 1) < 1e-12)
  // 地図や値が届く前に置いたピンは画面の上。届いたら壁の方へ
  const early = run(null, [{ type: 'place', kind: 'PANEL', x: 1, y: 0.3 }], { map: CTX.map, params: null })
  assertDeg(early.pin.yaw, 90, 0.001)
  const side = { ...CTX, map: room([[cell(1.5), 0, cell(1.5) + 1, 159, 100]]) }
  assertDeg(run(early.pin, [{ type: 'refresh' }], side).pin.yaw, 0, 1)
  assert.equal(run(s.pin, [{ type: 'refresh' }]).pin, s.pin)
  assert.equal(run(null, [{ type: 'drag', x: 0, y: 0 }]).pin, null)
})

test('送る 2 点から機体が計算する向きが、仮のピンと 0.1° 以内で一致する', () => {
  for (const c of CASES.twoPoint) {
    const { tap1, tap2 } = pinTapPoints({ x: c.x, y: c.y, yaw: c.yaw }, PARAMS)
    assert.deepEqual(tap1, { x: c.x, y: c.y })
    const yaw = Math.atan2(tap2.y - tap1.y, tap2.x - tap1.x)
    assert.ok(Math.abs(wrapAngle(yaw - c.robotYaw)) * DEG < 0.1)
    assert.ok(c.ok)
    assert.ok(Math.hypot(tap2.x - tap1.x, tap2.y - tap1.y) >= 3 * PARAMS.minSpacingM)
  }
})

test('2 点の間隔は、下限が大きくても読めていなくても下限より十分に長い', () => {
  const len = (p) => {
    const { tap1, tap2 } = pinTapPoints({ x: 0, y: 0, yaw: 1 }, p)
    return Math.hypot(tap2.x - tap1.x, tap2.y - tap1.y)
  }
  assert.ok(len({ minSpacingM: 2 }) >= 6 - 1e-9)
  assert.ok(len(null) >= 3 - 1e-9)
})

test('登録したらなる番号', () => {
  const pins = [{ id: 'home', kind: 'HOME' }, { id: 'panel_5', kind: 'PANEL' }, { id: 'panel_2', kind: 'PANEL' }]
  assert.equal(nextPinNumber(pins, 'PANEL'), 3)
  assert.equal(nextPinNumber([], 'PANEL'), 1)
  assert.equal(nextPinNumber(pins, 'HOME'), null)
  assert.equal(nextPinNumber(pins, 'PANEL', 'panel_2'), 2)
  assert.equal(nextPinNumber(pins, 'PANEL', 'panel_5'), 1)
})

test('機体の値は読めた項目だけ入れ替え、失敗では消さない', () => {
  const none = mergePinParams(null, null)
  assert.deepEqual(Object.values(none), [null, null, null, null, null, null])
  const got = mergePinParams(none, { pin_min_clearance_m: 0.45, pin_lethal_threshold: 65 })
  assert.equal(got.minClearanceHomeM, 0.45)
  assert.equal(got.lethalThreshold, 65)
  assert.equal(got.minClearancePanelM, null)
  assert.equal(mergePinParams(got, null), got)
  assert.equal(mergePinParams(got, { pin_min_clearance_m: null }), got)
  assert.equal(pinParamsComplete({ pin_min_clearance_m: 0.45 }), false)
  assert.equal(pinParamsComplete({
    pin_min_clearance_m: 0.45, pin_min_clearance_panel_m: 0.81, pin_lethal_threshold: 65,
    pin_clearance_search_r_m: 1.2, two_point_min_spacing_m: 0.3,
    min_confidence: 0.5,
  }), true)
})

test('20 m 四方・5 cm の地図で、動かすたびの計算は平均 2 ms 以内', () => {
  const W = 400
  const rects = [[0, 0, W - 1, 1, 100], [0, W - 2, W - 1, W - 1, 100]]
  for (let i = 0; i < W; i += 40) rects.push([i, 40, i + 1, W - 40, 100])
  const map = makeMap(W, W, [-10, -10], rects)
  const ctx = { map, params: PARAMS, rotDeg: 0 }
  let pin = run(null, [{ type: 'place', kind: 'PANEL', x: 0.5, y: 0.5 },
    { type: 'grab', part: 'move', x: 0.5, y: 0.5 }], ctx).pin
  const n = 500
  const t0 = performance.now()
  for (let k = 0; k < n; k += 1) {
    pin = placePinReduce(pin, { type: 'drag', x: -8 + k * 0.03, y: 0.5 }, ctx).pin
    clearanceState(map, pin.x, pin.y, 'PANEL', PARAMS)
  }
  const avg = (performance.now() - t0) / n
  assert.ok(avg < 2, `${avg.toFixed(3)} ms`)
})

test('読むパラメータ名は、どれも pin_registrar の registry にある', () => {
  const blocks = readFileSync(
    new URL('../../../src/th_params/config/registry.yaml', import.meta.url), 'utf8')
    .split(/^- name: /m)
  for (const name of Object.values(PIN_PARAM_NAMES)) {
    const block = blocks.find((b) => b.split(/\r?\n/)[0] === name)
    assert.ok(block && /consumers: \[[^\]]*\bpin_registrar\b/.test(block), name)
  }
})
