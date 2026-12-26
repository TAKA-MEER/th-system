// parts/mapCamColor.js — 地図の下に敷くカメラの色（Spec-webui.md §6.1・F-73）。純関数と入切の記憶。
//
// 機体は真上から見た色の絵（/depth_map/picture）を生の色で送る。緑・黄は機体の状態と操作の意味に
// だけ使う色なので、ここで鮮やかさを落とし、白へ寄せてから敷く。
import { MAP_OCCUPIED, occupancyGray } from './mapColors.js'

const SATURATION = 0.48 // 残す鮮やかさ
const WHITE = 0.52 // 白へ寄せる割合（真っ黒でも壁の灰より明るくなる）

// RGBA を薄める。色の無い所（透明）はそのまま。
export function muteColors(rgba) {
  for (let i = 0; i < rgba.length; i += 4) {
    if (!rgba[i + 3]) continue
    const lum = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]
    for (let k = i; k < i + 3; k += 1) {
      rgba[k] = Math.round(255 * WHITE + (1 - WHITE) * (lum + SATURATION * (rgba[k] - lum)))
    }
  }
  return null
}

// 占有格子の壁だけの RGBA（ほかは透明）。色の上に壁を描き直す。行の並びは occupancyGridToPixels と同じ。
export function wallPixels(data, width, height) {
  const out = new Uint8ClampedArray(width * height * 4)
  const wall = parseInt(MAP_OCCUPIED.slice(1, 3), 16)
  for (let row = 0; row < height; row += 1) {
    for (let col = 0; col < width; col += 1) {
      const v = data[row * width + col]
      if (!(v > 50 && v <= 100)) continue
      const i = ((height - 1 - row) * width + col) * 4
      const g = v === 100 ? wall : occupancyGray(v)
      out[i] = g; out[i + 1] = g; out[i + 2] = g; out[i + 3] = 255
    }
  }
  return out
}

// /depth_map/status（JSON）→ 敷ける色があるか。読めなければ無い。
export function hasMapColor(data) {
  try { return JSON.parse(data)?.colored > 0 } catch { return false }
}

// 入切は端末ごとに覚える。既定は切。
const KEY = 'th.mapColorVisible'

export function readMapColorVisible() {
  try { return window.localStorage.getItem(KEY) === '1' } catch { return false }
}

export function writeMapColorVisible(on) {
  try { window.localStorage.setItem(KEY, on ? '1' : '0') } catch { /* 覚えられないだけ */ }
  return !!on
}
