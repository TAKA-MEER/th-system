// parts/mapPicture.js — 機体が送る地図の絵（MapPicture.msg）を画面の配色に直し、枠に収める純関数。
//
// png は 3 値のグレースケール（0＝壁・128＝分からない・255＝空き）。そのまま出さず、いまの地図の
// 配色（mapColors.js）に直す。経路の地図（S-14）と会場地図の小さな絵（S-20・S-21）で共通。
import { rotateViewPoint } from '../mapGeometry.js'
import { MAP_FREE, MAP_OCCUPIED, MAP_UNKNOWN } from './mapColors.js'

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
const [WALL, FREE, UNKNOWN] = [MAP_OCCUPIED, MAP_FREE, MAP_UNKNOWN].map(rgb)

// rosbridge は uint8[] を base64 の文字列で送る（cbor・試験では数の並び）。空なら null。
export function pngDataUrl(png) {
  if (!png?.length) return null
  if (typeof png === 'string') return `data:image/png;base64,${png}`
  let bin = ''
  for (const b of png) bin += String.fromCharCode(b)
  return `data:image/png;base64,${btoa(bin)}`
}

export const hasPicture = (picture) => !!picture?.png?.length && picture.resolution > 0

// RGBA を配色に書き換え、分かっている所（壁・空き）の範囲 { x0, y0, x1, y1 }（画素。無ければ null）を返す。
export function recolor(rgba, width, height) {
  let box = null
  for (let i = 0, y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1, i += 4) {
      const v = rgba[i]
      const c = v < 64 ? WALL : (v > 191 ? FREE : UNKNOWN)
      rgba[i] = c[0]; rgba[i + 1] = c[1]; rgba[i + 2] = c[2]; rgba[i + 3] = 255
      if (c === UNKNOWN) continue
      if (!box) box = { x0: x, y0: y, x1: x + 1, y1: y + 1 }
      else {
        box.x0 = Math.min(box.x0, x); box.x1 = Math.max(box.x1, x + 1); box.y1 = y + 1
      }
    }
  }
  return box
}

// これより大きくは拡大しない（ごく短い経路が枠いっぱいに伸びないように）[px/m]
const MAX_PX_PER_M = 150

// 地図の絵と点（経路・ピン）を w×h の枠に収める。rotDeg は表示の向き（SVG の rotate と同じ符号）。
// pic: { width, height, resolution, origin_x, origin_y, known }（known は recolor の戻り値）。無ければ null。
// pad: 枠の内側の余白 { x, top, bottom }。
// 戻り値 { toPx(x, y), pxPerM, image }。image は <image> の { width, height, transform }。収めるものが無ければ null。
export function fitPicture({ pic = null, points = [], rotDeg = 0, w, h, pad }) {
  const turn = (x, y) => rotateViewPoint(x, -y, 0, 0, rotDeg)
  const corners = points.map((p) => turn(p.x, p.y))
  if (pic) {
    const { x0, y0, x1, y1 } = pic.known ?? { x0: 0, y0: 0, x1: pic.width, y1: pic.height }
    for (const x of [x0, x1]) {
      for (const y of [y0, y1]) {
        corners.push(turn(pic.origin_x + x * pic.resolution, pic.origin_y + (pic.height - y) * pic.resolution))
      }
    }
  }
  if (!corners.length) return null
  const us = corners.map((c) => c[0])
  const vs = corners.map((c) => c[1])
  const [u0, u1, v0, v1] = [Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)]
  const inW = w - 2 * pad.x
  const inH = h - pad.top - pad.bottom
  const k = Math.min(MAX_PX_PER_M, inW / Math.max(u1 - u0, 1e-6), inH / Math.max(v1 - v0, 1e-6))
  const toPx = (x, y) => {
    const [u, v] = turn(x, y)
    return [pad.x + inW / 2 + (u - (u0 + u1) / 2) * k, pad.top + inH / 2 + (v - (v0 + v1) / 2) * k]
  }
  let image = null
  if (pic) {
    const [px, py] = toPx(pic.origin_x, pic.origin_y + pic.height * pic.resolution)
    image = {
      width: pic.width * pic.resolution * k, height: pic.height * pic.resolution * k,
      transform: `translate(${px} ${py}) rotate(${rotDeg})`,
    }
  }
  return { toPx, pxPerM: k, image }
}
