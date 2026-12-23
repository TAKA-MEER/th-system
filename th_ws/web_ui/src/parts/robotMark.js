// parts/robotMark.js — 機体の印の形（Spec-webui.md §6.1・D146）。SVG（RobotMark.jsx）と
// canvas（RoutePreview）が同じ形を描くための、ただ 1 つの定義。
//
// 濃い緑の四角・白い縁・細い黒の線・白い三角。黒の線の外側までが実寸（0.55 m 角）。
// 先端は +x（機体の前）。長さは画面の px で、half は四角の半辺。
//
// 三角は後ろに切れ込みを入れた形にする。正三角形に近いと、30° 前後に傾いたときに
// どの角が前か読めない。
import { ROBOT_FILL, MAP_PIN, MAP_PIN_EDGE } from './mapColors.js'

// 三角の形（四角の半辺に対する比）: 先端・後ろの角の位置・半分の幅・切れ込みの深さ
export const HEAD_TIP = 0.64
export const HEAD_BACK = 0.5
export const HEAD_WIDTH = 0.46
export const HEAD_NOTCH = 0.28
// 縮めて表示しても向きが読める、三角の長さの下限 [px]
export const HEAD_MIN_PX = 11
// 三角が四角からはみ出すとき、三角のまわりに回す緑の太さ [px]
const HEAD_GREEN_PX = 2.6

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

// 奥から手前へ描く層。{ kind:'box', half, rx, fill } か { kind:'head', grow, fill }
// （grow は三角の外へ太らせる幅。角は丸くつなぐ）と、三角の 4 点（最初が先端）。
// minHead は三角の長さの下限（図の単位が画面の px より大きいときに小さくする）。
// 三角が四角に収まらない小ささでは、四角は実寸のまま、三角にも同じ緑・白・黒を回す。
export function robotMark(half, minHead = HEAD_MIN_PX) {
  const line = clamp(half * 0.08, 0.8, 2)
  const edge = clamp(half * 0.14, 1.2, 4)
  const fit = minHead / ((HEAD_TIP + HEAD_BACK) * half)
  const k = half * Math.max(1, fit)
  const head = [
    [HEAD_TIP * k, 0], [-HEAD_BACK * k, HEAD_WIDTH * k],
    [(HEAD_NOTCH - HEAD_BACK) * k, 0], [-HEAD_BACK * k, -HEAD_WIDTH * k],
  ]
  const box = (inset, rx, fill) => ({ kind: 'box', half: Math.max(0, half - inset), rx: half * rx, fill })
  const rim = (grow, fill) => (fit > 1 ? [{ kind: 'head', grow, fill }] : [])
  return {
    head,
    layers: [
      ...rim(HEAD_GREEN_PX + edge + line, MAP_PIN),
      box(0, 0.2, MAP_PIN),
      ...rim(HEAD_GREEN_PX + edge, MAP_PIN_EDGE),
      box(line, 0.15, MAP_PIN_EDGE),
      ...rim(HEAD_GREEN_PX, ROBOT_FILL),
      box(line + edge, 0.1, ROBOT_FILL),
      { kind: 'head', grow: 0, fill: MAP_PIN_EDGE },
    ],
  }
}

export const headPath = (head) => `M${head.map((p) => p.join(' ')).join('L')}Z`

// canvas 用。いまの座標系の原点に、+x を前にして描く。
export function drawRobotMark(ctx, half) {
  const { head, layers } = robotMark(half)
  for (const l of layers) {
    ctx.fillStyle = l.fill
    ctx.beginPath()
    if (l.kind === 'box') {
      if (ctx.roundRect) ctx.roundRect(-l.half, -l.half, 2 * l.half, 2 * l.half, l.rx)
      else ctx.rect(-l.half, -l.half, 2 * l.half, 2 * l.half)
      ctx.fill()
      continue
    }
    head.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)))
    ctx.closePath()
    ctx.fill()
    if (l.grow > 0) {
      ctx.strokeStyle = l.fill
      ctx.lineWidth = 2 * l.grow
      ctx.lineJoin = 'round'
      ctx.stroke()
    }
  }
}

// 印が中心から届く長さ（名前を逃がすときに使う）。小さいと三角の縁のほうが外へ出る。
export const markReach = (half, minHead = HEAD_MIN_PX) => Math.max(half, HEAD_TIP * minHead / (HEAD_TIP + HEAD_BACK) + HEAD_GREEN_PX + 2)
