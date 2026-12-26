// brief-onsite-fix F-1: radarToSvg() のユニットテスト。
// base_link（+x 前方 / +y 左）を「前方＝上・左＝左」の見下ろし図に写す
// （車のパーキングセンサ表示と同じ直感）。変更前は「前方として右」に描かれる
// 90°ずれの写像だった。
// 2026-12-18: 表示範囲は人が変える（自動補正の廃止）。範囲→倍率・輪の刻み・
// 範囲外候補の縁の位置・localStorage 保存値の解釈を縛る。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  radarLabelPlacements, radarHeadingPlace, radarTextBox, radarToSvg, radarViewBox, radarCandidateDisplay,
  radarMessageY, radarRingLabels, radarEdgeHalf, RADAR_EDGE_T, radarPxPerM, radarRobot, radarRingDistances, radarRangeForPinch, formatRadarMeters,
  clampRadarRange, parseRadarRange, readRadarRange, writeRadarRange,
  RADAR_CX, RADAR_CY, RADAR_OUTER_PX, RADAR_RANGE_DEFAULT_M,
} from '../../src/parts/radarGeometry.js'

const CX = RADAR_CX
const CY = RADAR_CY

test('radarToSvg: 機体真正面（x=1, y=0）は中心より上', () => {
  const [px, py] = radarToSvg(1, 0)
  assert.equal(px, CX)                       // 左右は不変
  assert.ok(py < CY, '前方（+x）は画面上側（y が小さい）')      // 上
  assert.equal(py, CY - 1 * radarPxPerM())
})

test('radarToSvg: 機体左（x=0, y=1）は中心より左', () => {
  const [px, py] = radarToSvg(0, 1)
  assert.ok(px < CX, '左（+y）は画面左側（x が小さい）')
  assert.equal(px, CX - 1 * radarPxPerM())
  assert.equal(py, CY)
})

test('radarToSvg: 機体右（x=0, y=-1）は中心より右', () => {
  const [px, py] = radarToSvg(0, -1)
  assert.ok(px < CX + 2 * radarPxPerM(), '右（y=-1）は画面右側')
  assert.equal(px, CX + 1 * radarPxPerM())
  assert.equal(py, CY)
})

test('radarToSvg: 機体中心（0,0）はビュー中心', () => {
  assert.deepEqual(radarToSvg(0, 0), [CX, CY])
})

// 表示範囲 → 倍率: 外の輪（RADAR_OUTER_PX）が常に「範囲」に対応する。
test('radarPxPerM: 範囲が広がるほど 1 m は短くなる（外の輪は範囲に一致）', () => {
  for (const range of [1, 2, 3, 5, 10]) {
    assert.equal(radarPxPerM(range) * range, RADAR_OUTER_PX, `範囲 ${range} m`)
  }
  assert.ok(radarPxPerM(10) < radarPxPerM(1))
  // 既定範囲では外の輪の上（前方 = 範囲）が中心から外の輪の半径だけ上にある
  assert.deepEqual(radarToSvg(RADAR_RANGE_DEFAULT_M, 0), [CX, CY - RADAR_OUTER_PX])
  // 同じ点でも範囲で位置が変わる（自動補正ではなく人が決める）
  assert.ok(radarToSvg(1, 0, 10)[1] > radarToSvg(1, 0, 1)[1])
})

test('clampRadarRange: 1〜10 m に収め、壊れた値は既定（3 m）', () => {
  assert.equal(clampRadarRange(0.2), 1)
  assert.equal(clampRadarRange(99), 10)
  assert.equal(clampRadarRange(3), 3)
  assert.equal(clampRadarRange(NaN), RADAR_RANGE_DEFAULT_M)
  assert.equal(clampRadarRange('x'), RADAR_RANGE_DEFAULT_M)
  assert.equal(clampRadarRange(undefined), RADAR_RANGE_DEFAULT_M)
})

// 画面ごとの localStorage 保存: 書き込み→読み込みで同じ値、壊れた値は既定。
test('localStorage: 範囲を画面ごとに保存して開き直しても保つ', () => {
  const store = new Map()
  const storage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, v),
  }
  writeRadarRange(storage, 'th.radarRange.s10', 5)
  writeRadarRange(storage, 'th.radarRange.s12', 2)
  assert.equal(readRadarRange(storage, 'th.radarRange.s10'), 5)
  assert.equal(readRadarRange(storage, 'th.radarRange.s12'), 2, '画面ごとに別の値')
  assert.equal(readRadarRange(storage, 'th.radarRange.other'), RADAR_RANGE_DEFAULT_M, '未保存は既定')
})

test('保存値の解釈: 壊れた保存値は既定に戻す', () => {
  for (const raw of [null, '', 'abc', 'NaN', '0', '-2', '0.5', '42', '{}']) {
    assert.equal(parseRadarRange(raw), RADAR_RANGE_DEFAULT_M, `保存値 ${JSON.stringify(raw)}`)
  }
  assert.equal(parseRadarRange('1'), 1)
  assert.equal(parseRadarRange('3.5'), 3.5)
  assert.equal(parseRadarRange('10'), 10)
  // 保存先が使えない（例外）ときも既定で続ける
  const bad = { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') } }
  assert.equal(readRadarRange(bad, 'k'), RADAR_RANGE_DEFAULT_M)
  writeRadarRange(bad, 'k', 5) // 例外を外に出さない
  assert.equal(readRadarRange(null, 'k'), RADAR_RANGE_DEFAULT_M)
})

// viewBox は候補にも範囲にも合わせない（自動補正の廃止＝今回の主眼）。
test('radarViewBox: 候補・範囲によらず常に同じ大きさ', () => {
  assert.equal(radarViewBox(30), '-30 -30 300 300')
  assert.equal(radarViewBox(0), '0 0 240 240')
  assert.equal(radarViewBox(), '0 0 240 240')
})

// 範囲の外の候補: 縁（外の輪）の向きの印の位置に寄せる。
test('radarCandidateDisplay: 範囲内はそのまま、範囲外は外の輪の縁', () => {
  const inside = radarCandidateDisplay(1.2, 0.4, 3)
  assert.equal(inside.outside, false)
  assert.deepEqual([inside.sx, inside.sy], radarToSvg(1.2, 0.4, 3))

  // 前方 6 m（範囲 3 m）→ 真上の縁
  const front = radarCandidateDisplay(6, 0, 3)
  assert.equal(front.outside, true)
  assert.deepEqual([front.sx, front.sy], [CX, CY - RADAR_OUTER_PX])
  // 左 6 m → 真左の縁
  const left = radarCandidateDisplay(0, 6, 3)
  assert.deepEqual([left.sx, left.sy], [CX - RADAR_OUTER_PX, CY])
  // 斜め遠い候補も外の輪の上にあり、向き（斜め45°）を保つ
  const diag = radarCandidateDisplay(-6, 6, 3)
  assert.equal(diag.outside, true)
  assert.ok(Math.abs(Math.hypot(diag.sx - CX, diag.sy - CY) - RADAR_OUTER_PX) < 1e-9)
  assert.ok(diag.sx < CX && diag.sy > CY, '右後ろ（x=-6,y=6 は画面右下）の向き')
  // 範囲ぴったりの候補は範囲内（縁の印にしない）
  assert.equal(radarCandidateDisplay(3, 0, 3).outside, false)
  // 範囲を広げれば同じ候補が範囲内に戻る
  assert.equal(radarCandidateDisplay(6, 0, 10).outside, false)
})

// 輪の刻み: 範囲に合わせて読みやすい間隔で 2〜4 本。
test('radarRingDistances: 範囲に合わせた刻みで外の輪まで', () => {
  assert.deepEqual(radarRingDistances(3), [1, 2, 3])
  assert.deepEqual(radarRingDistances(1), [0.5, 1])
  assert.deepEqual(radarRingDistances(2), [0.5, 1, 1.5, 2])
  assert.deepEqual(radarRingDistances(10), [2.5, 5, 7.5, 10])
  assert.deepEqual(radarRingDistances(6), [2, 4, 6])
  for (const r of [1.5, 4, 7, 9]) {
    const ds = radarRingDistances(r)
    assert.equal(ds[ds.length - 1], r, `範囲 ${r} の最後は外の輪`)
    assert.ok(ds.length >= 2 && ds.length <= 5, `範囲 ${r} の輪の数 ${ds.length}`)
  }
  assert.equal(formatRadarMeters(3), '3')
  assert.equal(formatRadarMeters(2.5), '2.5')
  assert.equal(formatRadarMeters(0.5), '0.5')
})

// ピンチ: 指が広がれば範囲は狭く、狭まれば広く（連続）。
test('radarRangeForPinch: 間隔の比で連続に変える', () => {
  assert.equal(radarRangeForPinch(3, 100, 200), 1.5, '2倍広げれば範囲は半分（拡大）')
  assert.equal(radarRangeForPinch(3, 200, 100), 6, '半分に狭めれば範囲は2倍')
  assert.equal(radarRangeForPinch(3, 100, 150), 2)
  assert.equal(radarRangeForPinch(3, 100, 10000), 1, '下限 1 m')
  assert.equal(radarRangeForPinch(3, 10000, 100), 10, '上限 10 m')
  assert.equal(radarRangeForPinch(3, 0, 100), 3, '壊れた間隔は変えない')
})

// #42: 選択中ラベルが「前」・機体・他の候補と重ならず viewBox に収まる。
function overlaps(a, b) {
  return a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1
}
test('radarLabelPlacements: 正面近・正面遠・左右端・隣接候補でもラベルが重ならない', () => {
  const cases = [
    [{ x: 0.5, y: 0 }], [{ x: 1, y: 0 }], [{ x: 3, y: 0 }], [{ x: 6, y: 0 }],
    [{ x: 0.2, y: 1.8 }], [{ x: 0.2, y: -1.8 }], [{ x: 0, y: 0 }],
    [{ x: 1, y: 0 }, { x: 1, y: -0.7 }], // 右隣がいる正面
    [{ x: 1, y: 0 }, { x: 1, y: 0.7 }], // 左隣がいる正面
  ]
  // 機体は実寸なので、範囲で印の大きさが変わる
  for (const range of [3, 1, 1.5, 10]) for (const cands of cases) {
    // 表示位置（範囲外は縁の印の位置）でラベルを置く
    const coords = cands.map((c) => {
      const d = radarCandidateDisplay(c.x, c.y, range)
      return [d.sx, d.sy]
    })
    const vb = radarViewBox(30).split(' ').map(Number)
    const bounds = { minX: vb[0], minY: vb[1], maxX: vb[0] + vb[2], maxY: vb[1] + vb[3] }
    const { selected, confidence } = radarLabelPlacements(coords, 0, {
      selectedText: '対象', confidenceText: '信頼度 92%', bounds, rangeM: range,
    })
    const mark = radarRobot(range)
    const at = radarHeadingPlace(coords, range) // 正面に人がいれば「前」はずれる（#42）
    const heading = radarTextBox(at.x, at.y, 'middle', '前', 11)
    const robot = { x1: RADAR_CX - mark.reach, y1: RADAR_CY - mark.reach, x2: RADAR_CX + mark.reach, y2: RADAR_CY + mark.reach }
    assert.ok(!overlaps(heading, robot), `「前」が機体と重なる: ${range} m`)
    const others = coords.slice(1).map(([x, y]) => ({ x1: x - 12, y1: y - 12, x2: x + 12, y2: y + 12 }))
    for (const [name, p] of [['selected', selected], ['confidence', confidence]]) {
      assert.ok(p, `${name} が無い: ${JSON.stringify(cands)}`)
      assert.ok(!overlaps(p.box, heading), `${name} が「前」と重なる: ${JSON.stringify(cands)} ${p.slot}`)
      assert.ok(!overlaps(p.box, robot), `${name} が機体と重なる: ${JSON.stringify(cands)} ${p.slot}`)
      for (const o of others) assert.ok(!overlaps(p.box, o), `${name} が他の候補と重なる: ${JSON.stringify(cands)} ${p.slot}`)
      assert.ok(p.box.x1 >= bounds.minX && p.box.x2 <= bounds.maxX && p.box.y1 >= bounds.minY && p.box.y2 <= bounds.maxY,
        `${name} が枠外: ${JSON.stringify(cands)} ${p.slot} ${JSON.stringify(p.box)}`)
    }
    assert.ok(!overlaps(selected.box, confidence.box), `selected と confidence が重なる: ${JSON.stringify(cands)}`)
  }
})

test('機体の印は範囲に合わせた実寸で、「前」と候補が無いときの文がどの範囲でも重ならない', () => {
  for (let range = 1; range <= 10; range += 0.1) {
    const { half, reach, headingY } = radarRobot(range)
    assert.ok(Math.abs(half * 2 - 0.55 * radarPxPerM(range)) < 1e-9, `実寸でない: ${range}`)
    assert.ok(reach >= half)
    assert.ok(headingY + 2.2 <= CY - reach, `「前」: ${range}`)
    const box = radarTextBox(CX, radarMessageY(range), 'middle', '試験員が検出されていません', 11)
    assert.ok(box.y1 >= CY + reach, `文が機体に重なる: ${range}`)
    assert.ok(box.y2 <= CY + RADAR_OUTER_PX, `文が外の輪を出る: ${range}`)
  }
})

// ---- D148・D149（近い物の縁・輪の数字） ----
const FONTS = [9, 12] // 追従の大きいレーダー・試験準備と試験の小さいレーダー
const METERS = (d) => `${formatRadarMeters(d)} m`
const ringBoxes = (range, font) => radarRingLabels(range, font)
  .map((l) => radarTextBox(l.x, l.y, 'middle', METERS(l.d), font))

test('輪の数字は後ろ側の輪の上にあり、どの範囲でも数字どうし・文・縁と重ならない', () => {
  for (const font of FONTS) for (let i = 10; i <= 100; i += 1) {
    const range = i / 10
    const labels = radarRingLabels(range, font)
    assert.equal(labels.filter((l) => l.outer).length, 1, `外の輪の数字: ${range}`)
    assert.equal(labels.at(-1).d, range)
    for (const l of labels) {
      assert.equal(l.x, CX)
      assert.ok(Math.abs(l.y - font * 0.36 - (CY + l.d * radarPxPerM(range))) < 1e-9, `輪の上でない: ${range}`)
    }
    const boxes = ringBoxes(range, font)
    boxes.forEach((b, k) => boxes.slice(k + 1).forEach((c) => assert.ok(!overlaps(b, c), `数字どうし: ${range} ${font}`)))
    const msg = radarTextBox(CX, radarMessageY(range), 'middle', '試験員が検出されていません', 11)
    // 文字の実際の高さ（ベースラインより下は 0.12）で見る
    msg.y2 = radarMessageY(range) + 11 * 0.12
    for (const b of boxes) assert.ok(!overlaps({ ...b, y1: b.y2 - font * 0.95 }, msg), `文と数字: ${range} ${font}`)
    assert.ok(msg.y1 >= CY + radarEdgeHalf(range) + RADAR_EDGE_T[3], `文と縁: ${range}`)
  }
})

test('縁は機体の実寸の外形に沿い、10 m でも太さが変わらず機体の三角を隠さない', () => {
  for (const range of [1, 2, 3]) assert.equal(radarEdgeHalf(range), radarRobot(range).half)
  assert.ok(radarEdgeHalf(10) > radarRobot(10).half)
  assert.ok(radarRobot(10).reach - radarEdgeHalf(10) < 1.5)
})

test('「対象」は、避けられるときは輪の数字を避け、避けられなければ機体や他の候補を優先して避ける', () => {
  // 真後ろ 1 m 弱。先に試す「下」は 1 m の数字の上になる
  const at = [[CX, CY + 60]]
  const opt = { selectedText: '対象', bounds: { minX: -30, minY: -30, maxX: 270, maxY: 270 }, rangeM: 3 }
  const lab = { x: CX, y: CY + 42, text: '1 m', fontSize: 9 }
  assert.equal(radarLabelPlacements(at, 0, opt).selected.slot, 'above')
  const p = radarLabelPlacements(at, 0, { ...opt, ringLabels: [lab] }).selected
  assert.notEqual(p.slot, 'above')
  assert.ok(!overlaps(p.box, radarTextBox(lab.x, lab.y, 'middle', lab.text, 9)))
  const wall = Array.from({ length: 30 }, (_, i) => ({ x: CX, y: i * 9, text: '数字数字数字数字数字数字', fontSize: 9 }))
  assert.equal(radarLabelPlacements(at, 0, { ...opt, ringLabels: wall }).selected.slot, 'above')
})
