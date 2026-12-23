// parts/placeHandle.js — 仮のピン（D152）の、指でつまむ所の大きさと、回す丸の置き場所。
// 長さは画面の px。地図を拡大・縮小しても変えない。計算は placePin.js。
export const PLACE_PIN_HIT = 34 // ピンの当たりの半径
export const PLACE_HANDLE_HIT = 32 // 丸の当たりの半径
export const PLACE_HANDLE_R = 22 // 丸の見た目の半径
export const PLACE_HANDLE_LEN = 82 // ピンの中心から丸の中心まで
export const PLACE_TAP_SLOP = 8 // これを超えて動いたら、押したのではなく地図の移動
export const PLACE_GRAB_SLOP = 4 // つまんだときの指の揺れ
export const PLACE_EDGE = 14 // ピンの中心を枠の内側に残す幅

const HANDLE_MARGIN = 4
const STEP = Math.PI / 36

function clear([x, y], { w, h, avoid = [] }) {
  const r = PLACE_HANDLE_R + HANDLE_MARGIN
  if (x < r || y < r || x > w - r || y > h - r) return false
  return avoid.every((a) => Math.hypot(
    x - Math.min(Math.max(x, a.x), a.x + a.w), y - Math.min(Math.max(y, a.y), a.y + a.h)) >= r)
}

// 丸は向きの先に出す。枠の外や、地図に重ねたボタンの下に入るときは、入らなくなるまで
// ピンのまわりを回した所に出す（grab がずれを覚えるので、どこに出ていても同じに回せる）。
// at(d) = 向きから d [rad] ずらした丸の位置（画面の px）。どこにも出せなければ 0。
export function handleOffset(at, frame) {
  for (let i = 0; i <= 36; i += 1) {
    for (const d of i ? [i * STEP, -i * STEP] : [0]) if (clear(at(d), frame)) return d
  }
  return 0
}
