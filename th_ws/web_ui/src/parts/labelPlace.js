// parts/labelPlace.js — 地図のピンの名前を置く側を選ぶ純関数（Spec-webui.md §6.1・D145）。
//
// placeLabel({ pin, labelW, labelH, robot, bounds, prev }) → { side, withNumber }
//   すべて画面の px（x は右、y は下が正）。
//   pin    : { x, y, half }        ピンの中心と半分の大きさ
//   labelW / labelH                表示する名前の大きさ
//   robot  : { x, y, yaw, half } | null
//            yaw は画面に見えている向き [rad]。0＝右、反時計回りが正（地図の yaw と同じ向き。
//            地図を rotDeg 度回して描くときは pose.yaw - rotDeg*π/180）
//   bounds : { x, y, w, h } | null 地図の枠
//   prev   : 前回の戻り値 | null
export const LABEL_GAP = 3
// 移る先・下へ戻る先は、この余裕を持って空いていること（いまの側から出るのは重なったら）
export const LABEL_HYST = 8
const SIDE_ORDER = ['below', 'above', 'right', 'left']

export function labelBox(side, pin, labelW, labelH) {
  const d = pin.half + LABEL_GAP
  if (side === 'above') return { x: pin.x - labelW / 2, y: pin.y - d - labelH, w: labelW, h: labelH }
  if (side === 'right') return { x: pin.x + d, y: pin.y - labelH / 2, w: labelW, h: labelH }
  if (side === 'left') return { x: pin.x - d - labelW, y: pin.y - labelH / 2, w: labelW, h: labelH }
  return { x: pin.x - labelW / 2, y: pin.y + d, w: labelW, h: labelH }
}

// 回った機体の四角と、軸に沿った四角が重なるか（分離軸。接するだけは重ならない）
export function robotHits(robot, box) {
  const c = Math.cos(robot.yaw)
  const s = Math.sin(robot.yaw)
  const bx = box.x + box.w / 2 - robot.x
  const by = box.y + box.h / 2 - robot.y
  const hw = box.w / 2
  const hh = box.h / 2
  const h = robot.half
  // 画面は y が下なので、機体の軸は (c, -s) と (s, c)
  const reach = h * (Math.abs(c) + Math.abs(s))
  if (Math.abs(bx) >= hw + reach || Math.abs(by) >= hh + reach) return false
  return Math.abs(bx * c - by * s) < h + hw * Math.abs(c) + hh * Math.abs(s)
    && Math.abs(bx * s + by * c) < h + hw * Math.abs(s) + hh * Math.abs(c)
}

function grow(box, m) {
  return { x: box.x - m, y: box.y - m, w: box.w + 2 * m, h: box.h + 2 * m }
}

function outside(box, bounds) {
  return box.x < bounds.x || box.y < bounds.y
    || box.x + box.w > bounds.x + bounds.w || box.y + box.h > bounds.y + bounds.h
}

export function placeLabel({ pin, labelW, labelH, robot = null, bounds = null, prev = null }) {
  const blocked = (side, margin) => {
    const box = grow(labelBox(side, pin, labelW, labelH), margin)
    return (bounds != null && outside(box, bounds)) || (robot != null && robotHits(robot, box))
  }
  const cur = prev?.side ?? 'below'
  const need = prev ? LABEL_HYST : 0
  let side = cur
  if (cur !== 'below' && !blocked('below', need)) side = 'below'
  else if (blocked(cur, 0)) side = SIDE_ORDER.find((s) => s !== cur && !blocked(s, need)) ?? cur

  // 番号はピンの真ん中（半分の大きさの四角）
  const n = pin.half / 2
  const numberBox = { x: pin.x - n, y: pin.y - n, w: 2 * n, h: 2 * n }
  const withNumber = robot != null
    && robotHits(robot, grow(numberBox, prev?.withNumber ? LABEL_HYST : 0))
  return { side, withNumber }
}
