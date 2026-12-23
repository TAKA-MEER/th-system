// parts/surroundGeom.js — S-11 の計器と機体のまわりの図の純関数
// (Spec-webui.md §3.5・D81・D82)。
//
// ここは計算だけ（ROS/React に依存しない。node:test で直接テストする）。
// 数値はすべて機体から届いた値（WheelFeedback 実速度・指令、/odom の twist、
// LimiterStatus）から求める。届かない値（モーター出力・エンコーダ）は
// ここでも作らない（画面側で「—」を出す）。

import { ROBOT_HALF_M } from './mapColors.js'

export const GUIDE_LENGTH_M = 1.5
export const GUIDE_STEP_M = 0.05
export const GAUGE_HISTORY_SEC = 5
// その場で回っているとみなす回転の下限 (rad/s)。これ未満は止まっている扱い。
export const ROT_EPS = 0.02

// 1 サンプル {left,right} の前進速度 (m/s)。
export function speedOfSample(s) {
  if (!s || typeof s.left !== 'number' || typeof s.right !== 'number') return null
  return (s.left + s.right) / 2
}

// 最新サンプルから速度 (m/s)。無ければ null。
export function latestSpeed(samples) {
  if (!samples || samples.length === 0) return null
  return speedOfSample(samples[samples.length - 1])
}

// 左右の速度差から回転 (rad/s) を求める。track は車輪間距離 (m)。
// track が無い/不正なら null（推測しない）。
export function angularFromWheels(s, trackM) {
  if (!s || typeof s.left !== 'number' || typeof s.right !== 'number') return null
  if (typeof trackM !== 'number' || !(trackM > 0)) return null
  return (s.right - s.left) / trackM
}

// 直近 GAUGE_HISTORY_SEC 秒の履歴（[{t, v}]）。時刻は秒。
export function history5(samples, nowSec) {
  if (!samples || samples.length === 0 || typeof nowSec !== 'number') return []
  const cutoff = nowSec - GAUGE_HISTORY_SEC
  const out = []
  for (const s of samples) {
    const v = speedOfSample(s)
    if (v == null || typeof s.t !== 'number' || s.t < cutoff) continue
    out.push({ t: s.t, v })
  }
  return out
}

// 速度の上限 (m/s)。applied_limit_mps が届いていればそれを、無ければ null。
export function limitOf(limiter) {
  const v = limiter?.applied_limit_mps
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null
}

// 入力より出力が小さい分 (m/s)。action が PASS でないときだけ。
// 加速の途中や速度の段の上限でも正になるので「障害物で減速」の意味には使わない
// （それは slowingOf）。使うのは「障害物で止まっている」の判定（isStoppedOut と組む）だけ。
export function brakeCutOf(limiter) {
  if (!limiter) return 0
  const { in_linear: inL, out_linear: outL, action } = limiter
  if (typeof inL !== 'number' || typeof outL !== 'number') return 0
  if (action == null || action === 'PASS') return 0
  return Math.max(0, inL - outL)
}

// 障害物が理由で速度が落ちていて、まだ止まっていない間だけ true（機体の LimiterStatus.slowing。#50）。
// 欄が無い古い機体では false。
export function slowingOf(limiter) {
  return limiter?.slowing === true
}

// 出力が止まっている（out_linear の絶対値が 0.001 未満）。欄が無ければ false。
export const STOPPED_EPS = 0.001
export function isStoppedOut(limiter) {
  const o = limiter?.out_linear
  return typeof o === 'number' && Math.abs(o) < STOPPED_EPS
}

// 「減速中」を出し続ける秒数（細かい点滅を防ぐ）。
export const SLOWING_HOLD_SEC = 0.5

// 「減速中」の表示の保ち（純関数。時刻は引数。秒）。
//   slowing が true ならすぐ出す。false になってから SLOWING_HOLD_SEC は出したまま。
//   止まったとき（isStoppedOut）はすぐ消し、保ちも捨てる（止まった理由は画面上の帯が出す）。
// prevLastTrueSec: 前回までに slowing が true だった最後の時刻（無ければ null）。
// 返り値 { shown, lastTrueSec }（lastTrueSec は次回の prevLastTrueSec に渡す）。
export function slowingHold(prevLastTrueSec, limiter, nowSec) {
  if (isStoppedOut(limiter)) return { shown: false, lastTrueSec: null }
  if (slowingOf(limiter)) return { shown: true, lastTrueSec: nowSec }
  const held = typeof prevLastTrueSec === 'number' && nowSec - prevLastTrueSec < SLOWING_HOLD_SEC
  return { shown: held, lastTrueSec: held ? prevLastTrueSec : null }
}

// 自動ブレーキで削った分 (m/s)。障害物で減速している（slowing）間だけ |in|-|out|。
// 後退でも出る。slowing が false なら 0。
export function slowCutOf(limiter) {
  if (!slowingOf(limiter)) return 0
  const { in_linear: inL, out_linear: outL } = limiter
  if (typeof inL !== 'number' || typeof outL !== 'number') return 0
  return Math.max(0, Math.abs(inL) - Math.abs(outL))
}

// 目標と実際の乖離 (m/s)。どちらかが無ければ null。
export function gapOf(actual, command) {
  if (actual == null || command == null) return null
  return Math.abs(command - actual)
}

// 進む向きのガイド線（機体座標。x=前方、y=左、原点=機体中心）。
//   止まっている（速度・回転とも小さい）-> null（出さない）
//   その場で回っている -> { kind:'arc', ... }（機体のまわりの弧の矢印）
//   それ以外 -> { kind:'path', points }（いまの速さと回転から予想した進路。
//     前進は前、後退は後ろから 1.5 m、0.5 m ごとに横線を引けるよう点を返す）
// points は機体の外形の縁から始まる（外形の下に隠れない）。
export function guideFor(v, wz) {
  const vv = typeof v === 'number' && Number.isFinite(v) ? v : 0
  const ww = typeof wz === 'number' && Number.isFinite(wz) ? wz : 0
  const moving = Math.abs(vv) >= ROT_EPS
  const turning = Math.abs(ww) >= ROT_EPS
  if (!moving && !turning) return null
  if (!moving && turning) {
    // その場回転: 弧の矢印。半径は機体の外形＋少し外。
    const r = ROBOT_HALF_M + 0.15
    // SVG の sweep-flag（画面座標）: 左回り (wz>0) は上から左へ = 反時計回り = 0
    const sweep = ww > 0 ? 0 : 1
    // 弧は前方から回転方向へ 90°（描画側で sweep を使う）
    return { kind: 'arc', r, sweep, fromDeg: -90, toDeg: -90 + (ww > 0 ? 90 : -90) }
  }
  // 進路は機体の向きが回転しながら進む軌跡（いまの速さと回転で積分する）。
  // 後退 (v<0) は後ろから始まり、速さの符号でそのまま後ろへ進む。
  const dir = vv >= 0 ? 1 : -1
  const dt = GUIDE_STEP_M / Math.abs(vv)
  const x0 = dir * ROBOT_HALF_M
  const points = [{ x: x0, y: 0 }]
  let x = x0
  let y = 0
  let phi = 0
  const steps = Math.round(GUIDE_LENGTH_M / GUIDE_STEP_M)
  for (let i = 0; i < steps; i += 1) {
    phi += ww * dt
    x += vv * Math.cos(phi) * dt
    y += vv * Math.sin(phi) * dt
    points.push({ x, y })
  }
  return { kind: 'path', points }
}
