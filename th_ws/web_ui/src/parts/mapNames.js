// parts/mapNames.js — 地図の印（ピン・始点・終点）の名前を置く場所（Spec-webui.md §6.1・D145）。
// 側を選ぶ決まりは labelPlace.js。ここは印の形と文字の大きさを画面の px で渡し、
// 選ばれた側の文字の座標（印の中心から）を返す純関数。
import { placeLabel, labelBox, robotHits } from './labelPlace.js'

export const NAME_FONT_PX = 15
const NAME_H = 17
const NAME_BASELINE = 13.5 // 文字の箱の上端から
const NUMBER_SEP = '　' // 番号と名前の間（全角の空き。「1　盤 A-1」）

// 文字の幅の見積もり [px]。全角は 1 文字ぶん、半角は太字で約 0.62 文字ぶん。
export function nameWidth(text) {
  let w = 0
  for (const ch of text) w += ch.codePointAt(0) > 0xff ? NAME_FONT_PX : NAME_FONT_PX * 0.62
  return w
}

const DIRS = { below: [0, 1], above: [0, -1], right: [1, 0], left: [-1, 0] }
// 印の輪郭（中心からの点の並び）が、その側へどこまで届くか
const reachOf = (outline, side, half) => (outline?.length
  ? Math.max(half, ...outline.map(([x, y]) => x * DIRS[side][0] + y * DIRS[side][1])) : half)

// 機体が印の真上にいると 4 つの側が全部重なる。そのときは選んだ側のまま、機体の外まで離す [px]。
// 枠の外へ出てしまうなら離さない。
function pushOut(side, boxAt, robot, bounds) {
  const max = Math.ceil(robot.half * 3)
  for (let out = 0; out <= max; out += 1) {
    const b = boxAt(out)
    if (robotHits(robot, b)) continue
    const inside = !bounds || (b.x >= bounds.x && b.y >= bounds.y
      && b.x + b.w <= bounds.x + bounds.w && b.y + b.h <= bounds.y + bounds.h)
    return out === 0 || inside ? out : 0
  }
  return 0
}

// mark: { x, y, half, outline } 画面の px。outline は向きの三角まで含む輪郭（中心から。無ければ half だけ）
// number: 印の中の番号（無ければ null）
// 戻り値 { side, withNumber, text, x, y, anchor }（x・y は印の中心から文字の基準点まで）。
// そのまま次の prev に渡す。
export function placeName({ mark, name, number = null, robot = null, bounds = null, prev = null }) {
  const full = (withNumber) => (withNumber && number != null ? `${number}${NUMBER_SEP}${name}` : name)
  const { x, y, half, outline } = mark
  // 向きの三角が上下に出ている分は、名前をその先へ置く（重なりもその分を見る）
  const extra = Math.max(reachOf(outline, 'below', half), reachOf(outline, 'above', half)) - half
  const run = (withNumber) => placeLabel({
    pin: { x, y, half }, labelW: nameWidth(full(withNumber)), labelH: NAME_H + extra, robot, bounds, prev,
  })
  let r = run(prev?.withNumber)
  if (number != null && r.withNumber !== !!prev?.withNumber) r = run(r.withNumber)
  const text = full(r.withNumber)
  const w = nameWidth(text)
  const boxAt = (out) => labelBox(r.side, { x: 0, y: 0, half: reachOf(outline, r.side, half) + out }, w, NAME_H)
  const push = robot ? pushOut(r.side, (out) => {
    const b = boxAt(out)
    return { ...b, x: b.x + x, y: b.y + y }
  }, robot, bounds) : 0
  const box = boxAt(push)
  const anchor = { right: 'start', left: 'end' }[r.side] ?? 'middle'
  return {
    side: r.side, withNumber: number != null && r.withNumber, text, anchor,
    x: { start: box.x, end: box.x + box.w, middle: 0 }[anchor], y: box.y + NAME_BASELINE,
  }
}
