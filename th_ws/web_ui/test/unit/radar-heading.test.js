// #42: レーダーの「前」が、正面の人の丸（番号）に重ならない。
// radarHeadingPlace(candidatesSvg, rangeM) -> { x, y }（中央そろえ・下端の線。文字の大きさ 11）
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  radarHeadingPlace, radarLabelPlacements, radarTextBox, radarCandidateDisplay, radarRobot,
  RADAR_CX, RADAR_CY,
} from '../../src/parts/radarGeometry.js'

const hit = (a, b) => a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1
const disc = ([x, y]) => ({ x1: x - 12, y1: y - 12, x2: x + 12, y2: y + 12 })
const svg = (cands, range) => cands.map((c) => { const d = radarCandidateDisplay(c.x, c.y, range); return [d.sx, d.sy] })
const boxOf = (p) => radarTextBox(p.x, p.y, 'middle', '前', 11)
const BOUNDS = { minX: 0, minY: 0, maxX: 240, maxY: 240 }

function check(cands, range) {
  const at = svg(cands, range)
  const why = `${range} m ${JSON.stringify(cands)}`
  const h = boxOf(radarHeadingPlace(at, range))
  const { reach } = radarRobot(range)
  const robot = { x1: RADAR_CX - reach, y1: RADAR_CY - reach, x2: RADAR_CX + reach, y2: RADAR_CY + reach }
  assert.ok(!hit(h, robot), `機体と重なる: ${why}`)
  for (const c of at) assert.ok(!hit(h, disc(c)), `丸と重なる: ${why}`)
  assert.ok(h.x1 >= 0 && h.x2 <= 240 && h.y1 >= 0 && h.y2 <= 240, `枠の外: ${why}`)
  assert.ok(h.y2 <= RADAR_CY - reach, `機体より前（上）に無い: ${why}`)
  const { selected } = radarLabelPlacements(at, 0, { selectedText: '対象', bounds: BOUNDS, rangeM: range })
  assert.ok(!hit(h, selected.box), `「対象」と重なる: ${why}`)
}

test('人が正面にいなければ、いまの場所のまま', () => {
  for (const range of [1, 3, 10]) {
    const p = { x: RADAR_CX, y: radarRobot(range).headingY }
    assert.deepEqual(radarHeadingPlace([], range), p)
    assert.deepEqual(radarHeadingPlace(svg([{ x: -range / 2, y: 0 }], range), range), p)
  }
})

test('正面の人がどの距離でも、「前」は丸・機体・「対象」に重ならない', () => {
  for (const range of [1, 1.5, 2, 3, 4, 5, 7.5, 10]) {
    for (let x = 0.3; x <= range + 0.5; x += 0.05) for (const y of [-0.3, -0.15, 0, 0.15, 0.3]) check([{ x, y }], range)
  }
})

test('正面に 3 人並んでも重ならない', () => {
  for (const range of [2, 3, 5]) for (let x = 0.6; x <= range; x += 0.1) check([{ x, y: 0 }, { x, y: 0.7 }, { x, y: -0.7 }], range)
})
