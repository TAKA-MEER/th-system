// parts/mapColors.js — 地図の配色の定数（Spec-webui.md §6.1・2026-11-27 D78〜D80）。
//
// 地図は色相を使わず濃淡だけで描く。色（緑・黄）は機体の状態と操作の意味に
// だけ使う（Spec-webui.md §3.3.1、JIS B 9960-1）。全ての地図（試験場内地図・
// 教示経路プレビュー・教示再生）はこの 1 ファイルの色を使う。
//   - 未探索: 床の白と見分けられる薄い灰（D117。地図の外側も同じ）。
//     壁の中間の灰より明るく、床の白（#ffffff）より暗い
//   - 床（空き）: 白／壁（占有）: 中間の灰
//   - 点群: 壁より濃い灰。近い点（nearEdge.js の 1 段目）は注意の黄
//   - コストマップの「入れない所」: 薄い灰（内接・致死のセルだけ。costmapPixels.js）
//   - 進むの色（緑）: 経路・行き先の輪。機体は経路に紛れないよう濃い緑（形は robotMark.js）
//   - 注意の黄: 経路が塞がれた所（BLOCKED の円）・近い点
//   - 中立の色（黒・白）: ピン・追跡中の人。選んでいるものは反転
//   - 青: 登録する前の仮のピンだけ（D152）
//
// 緑・黄はモックアップ（docs/plan/spec/mockup/index.html の col-jis）の
// --route/--robot/--dest（#5cc477）と --jis-y（#ffd100）に合わせた。

export const MAP_UNKNOWN = '#dde2e8' // 未探索＝床の白と見分けられる薄い灰（D117。theme.css --map-unk と同じ値）
export const MAP_UNKNOWN_GRAY = 221 // MAP_UNKNOWN の灰度（occupancyGray の未知セル）
export const MAP_FREE = '#ffffff' // 床（空き）＝白
export const MAP_OCCUPIED = '#808080' // 壁（占有）＝中間の灰
export const MAP_SCAN = '#4a4a4a' // 点群＝壁より濃い灰
export const MAP_NEAR = '#ffd100' // 近い点＝注意の黄（JIS yellow）
export const MAP_COST = '#9e9e9e' // 「入れない所」＝薄い灰
export const MAP_GO = '#4caf50' // 進むの色＝緑（経路・行き先の輪）
export const ROBOT_FILL = '#1f7a35' // 機体の塗り＝濃い緑（D146。縁は白・細い黒の線・白い三角）
export const MAP_WARN = '#ffd100' // 注意の黄（塞がれた所の円）
export const MAP_PIN = '#1a1a1a' // ピン・人の中立の塗り（黒）
export const MAP_PIN_EDGE = '#ffffff' // ピン・人の縁（白）
export const MAP_PLACE = '#1f4f96' // 仮のピン（D152。まだ登録していないので、登録済みの黒と違う色）
// 着いたことのある配電盤の塗り（D126・案A）。白い番号との明度比は 4.5:1 以上。
export const MAP_PIN_VISITED = '#6b7380'

  // 機体の大きさ（Spec-webui.md §6.1: 実寸 0.55 m 角・内接半径 0.275 m）
export const ROBOT_SIZE_M = 0.55
export const ROBOT_HALF_M = 0.275

// 占有格子の値 → RGBA の色（occupancyGridToPixels と共有する判定）。
// 未知（-1、cbor 化で 255）→ 薄い灰（D117。床の白と見分けられる）／
// 0（自由）→ 白／100（占有）→ 中間の灰。50 付近の中間値は白と中間の灰の間。
// alpha を返すため、描画側で RGBA に組む。
export function occupancyGray(v) {
  if (v < 0 || v > 100) return MAP_UNKNOWN_GRAY // 未知＝薄い灰（不透明）
  if (v <= 0) return 255
  if (v >= 100) return 128
  return 255 - Math.round((v / 100) * (255 - 128))
}
