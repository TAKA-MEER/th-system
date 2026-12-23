// parts/scanNow.js — 機体基準の点（/scan_filtered の点群、/follow/hold の点）を
// 「いまの機体基準」へ直す純関数（Spec-webui.md §6。D149）。
// 測ったときの odom の姿勢でいったん odom の座標に置き、いまの odom の姿勢から見直す。
// 「測ったときの姿勢」の選び方・待ち方・消し方は parts/scanPose.js と同じ。
import { addPose, stepScanPlace, SCAN_PLACE_INIT } from './scanPose.js'
import { scanToPoints } from './scanToPoints.js'
import { baseToWorld } from '../mapGeometry.js'

export const SCAN_NOW_INIT = { buf: [], place: SCAN_PLACE_INIT, points: null }

// source は LaserScan か、{ header, points } の形（useFollowHold の返り値）
function basePoints(source) {
  return Array.isArray(source.ranges) ? scanToPoints(source) : (source.points ?? [])
}

function placeInOdom(source, pose) {
  return basePoints(source).map(({ x, y }) => {
    const [wx, wy] = baseToWorld(x, y, pose)
    return { x: wx, y: wy }
  })
}

// odom の座標の点を、pose の機体基準にする（baseToWorld の逆）
export function odomToBase({ x, y }, pose) {
  const cos = Math.cos(pose.yaw)
  const sin = Math.sin(pose.yaw)
  const dx = x - pose.x
  const dy = y - pose.y
  return { x: dx * cos + dy * sin, y: -dx * sin + dy * cos }
}

// 点か姿勢が届くたびに呼ぶ 1 歩。返り値の points が描く点（[{x, y}] か null）。
export function stepScanNow(prev, source, odomPose) {
  const buf = addPose(prev.buf, odomPose)
  const place = stepScanPlace(prev.place, source, buf, placeInOdom)
  let points = null
  if (source) {
    // /odom が届いていなければ、受け取った点のまま出す（点を消さない）
    if (!buf.length) points = basePoints(source)
    else if (place.shown) points = place.shown.points.map((p) => odomToBase(p, buf[buf.length - 1]))
  }
  return { buf, place, points }
}

// 2 組の点が同じ所にあるか（差が 2 mm まで。10 m の範囲でも 1 m でも画面の 1 px に満たない）
const SAME_M = 0.002
export function samePoints(a, b) {
  return a === b || (a.length === b.length
    && a.every((p, i) => Math.abs(p.x - b[i].x) <= SAME_M && Math.abs(p.y - b[i].y) <= SAME_M))
}
