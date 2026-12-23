// parts/scanPose.js — 地図の点を「測ったときの機体の位置と向き」で変換する純関数
// （Spec-webui.md §6.1・D144）。ROS/React に依存しない（node:test で直接テストする）。
//
// 時刻はどちらも機体側の header.stamp（点＝LiDAR を読むラズパイ、位置＝制御 PC。
// 時刻は合わせてある）だけを比べる。画面を開いた端末の時計は使わない。
import { scanToPoints } from './scanToPoints.js'
import { baseToWorld } from '../mapGeometry.js'

// 位置をためる長さ
export const KEEP_SEC = 3
// 補間に使う 2 つの位置の間隔の上限。位置は 0.1 秒おき（registry の pose_period_ms）に
// 届くので、5 回ぶん抜けるまでは埋める
export const MAX_GAP_SEC = 0.5
// ためた中でいちばん古い位置などへ寄せてよい時刻の差（位置の 1.5 周期）
export const LEAD_SEC = 0.15
// これだけの間ずっと動いていなければ、時刻が合わなくてもいまの位置で描く
// （どの時刻でも位置は同じ。2 台の時計がずれても止まっている間は点が出る）
export const STILL_SPAN_SEC = 1
export const STILL_M = 0.02
export const STILL_RAD = 0.02
// 次の点を変換できないまま、描いた点を残してよい長さ（点は 0.5 秒おきに届く）
export const HOLD_SEC = 1.5
const PENDING_MAX = 4
const EPS = 1e-6

// header.stamp を秒にする。無いものは 0（実機の機体側の時刻と合うことは無い）
export function stampSec(header) {
  const s = header?.stamp
  return s ? (s.sec ?? 0) + (s.nanosec ?? 0) * 1e-9 : 0
}

function angleDelta(from, to) {
  return Math.atan2(Math.sin(to - from), Math.cos(to - from))
}

// buf は時刻の順の [{ t, x, y, yaw, frame }]。座標系が替わったとき・時刻が大きく
// 戻ったとき（機体側の起動し直し）は、ためた分を捨てる。
export function addPose(buf, pose) {
  if (!pose) return buf
  const e = { t: pose.t ?? 0, x: pose.x, y: pose.y, yaw: pose.yaw, frame: pose.frame ?? '' }
  const last = buf[buf.length - 1]
  if (!last || last.frame !== e.frame || e.t < last.t - KEEP_SEC) return [e]
  const out = buf.filter((p) => p.t !== e.t)
  out.push(e)
  out.sort((a, b) => a.t - b.t)
  const from = out[out.length - 1].t - KEEP_SEC
  return out.filter((p) => p.t >= from)
}

function isStill(buf) {
  const last = buf[buf.length - 1]
  if (!last || last.t - buf[0].t < STILL_SPAN_SEC - EPS) return false
  return buf.every((p) => Math.hypot(p.x - last.x, p.y - last.y) <= STILL_M
    && Math.abs(angleDelta(last.yaw, p.yaw)) <= STILL_RAD)
}

function matched(buf, t) {
  const i = buf.findIndex((p) => p.t >= t - EPS)
  if (i < 0) return null // 点より新しい位置がまだ届いていない
  const b = buf[i]
  if (b.t - t <= EPS) return b
  if (i === 0) return b.t - t <= LEAD_SEC ? b : null
  const a = buf[i - 1]
  if (b.t - a.t > MAX_GAP_SEC + EPS) {
    if (t - a.t <= LEAD_SEC) return a
    return b.t - t <= LEAD_SEC ? b : null
  }
  const u = (t - a.t) / (b.t - a.t)
  return {
    x: a.x + (b.x - a.x) * u,
    y: a.y + (b.y - a.y) * u,
    yaw: a.yaw + angleDelta(a.yaw, b.yaw) * u,
  }
}

// 時刻 t の位置と向き。合うものが無ければ null。
export function poseAt(buf, t) {
  const p = matched(buf, t) ?? (isStill(buf) ? buf[buf.length - 1] : null)
  return p ? { x: p.x, y: p.y, yaw: p.yaw } : null
}

// base_link の点群を、測ったときの位置で地図の座標にする。各点は from（測ったときの
// 機体）を持ち、近い点の色はそこからの距離で決める（parts/nearEdge.js）。
export function placeScan(scan, pose) {
  return scanToPoints(scan).map(({ x, y }) => {
    const [wx, wy] = baseToWorld(x, y, pose)
    return { x: wx, y: wy, from: pose }
  })
}

export const SCAN_PLACE_INIT = { last: null, pending: [], shown: null, frame: null }

// 点と位置が届くたびに呼ぶ 1 歩。位置が遅れて届く点は pending で待ち、合う位置が
// 来たら 1 回だけ変換する。変換した点は次の変換まで動かさない。
// place は点の置き方（parts/scanNow.js が /follow/hold の点にも同じ決まりを使う）。
export function stepScanPlace(state, scan, buf, place = placeScan) {
  return stepPlace(state, scan, buf, place)
}

// 測った時刻を持つ知らせ（LiDAR の点・人の候補）を、合う位置が届いてから地図に置く。
// place(msg, pose) の結果が shown.points。
export function stepPlace(state, scan, buf, place) {
  if (!scan) return SCAN_PLACE_INIT
  let { pending, shown } = state
  const frame = buf.length ? buf[buf.length - 1].frame : null
  if (frame !== state.frame) shown = null // 座標系が替わった点は描かない
  if (scan !== state.last) pending = [...pending, scan].slice(-PENDING_MAX)
  for (let i = pending.length - 1; i >= 0; i -= 1) {
    const t = stampSec(pending[i].header)
    const pose = poseAt(buf, t)
    if (pose) {
      shown = { t, points: place(pending[i], pose) }
      pending = pending.slice(i + 1)
      break
    }
  }
  if (shown && pending.length
    && stampSec(pending[pending.length - 1].header) - shown.t > HOLD_SEC) shown = null
  return { last: scan, pending, shown, frame }
}
