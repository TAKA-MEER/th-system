// parts/personPlace.js — 人の候補を地図の上に出して選ぶ（D155。Spec-webui §6.1）の計算。
// React を持たない純関数だけ。
//
// 候補（/person/targets）は機体基準。点群と同じく、測ったときの機体の位置と向きで
// 地図に置く（parts/scanPose.js）。
//
// 送るのは番号と押した人の機体基準の位置（ui.select_target {index, x, y}）。機体は
// 位置で選ぶ。押した時点の最新の知らせで、どの人かを resolveTap で決め直す。
import { baseToWorld } from '../mapGeometry.js'
import { poseAt, stampSec, LEAD_SEC } from './scanPose.js'

// 知らせがこれだけ届かなければ、古い人を消す。点群（scanPose.HOLD_SEC）と
// 追従走行の経路（useFollowPath の FOLLOW_PATH_STALE_MS）と同じ長さ。
export const PERSON_STALE_MS = 1500

// 同じ人とみなす距離の上限。機体が追跡中の位置と候補を結びつける距離
// （registry の match_tol_m）と同じ。
export const SAME_PERSON_MAX_M = 0.35
// 検出の揺れ（止まっている人でも知らせごとにこのくらい動く）
export const DETECT_NOISE_M = 0.15
// 人が歩く速さの上限（速歩き）
export const WALK_MPS = 1.5
// 出していた知らせが最新よりこれ以上古ければ、誰だったかを決めない
export const MAX_SHOWN_LAG_SEC = 1

// 地図の座標で描ける位置か（odom のときは地図とずれる）
export const usablePose = (pose) => !!pose && pose.frame !== 'odom'

// 1 通の知らせの候補を、pose の位置で地図に置く。
export function placeCandidates(msg, pose) {
  return (msg?.candidates ?? []).map((c, index) => {
    const [x, y] = baseToWorld(c.x, c.y, pose)
    return { index, x, y, selected: index === msg.selected_index && !msg.is_lost, msg, pose }
  })
}

// 出していた候補と今の候補が同じ人とみなせる距離。時間が空くほど広く、上限まで。
export function samePersonRadius(dtSec) {
  return Math.min(SAME_PERSON_MAX_M, DETECT_NOISE_M + WALK_MPS * Math.max(0, dtSec))
}

// 最新の知らせを置く位置。合う位置がまだ届いていなければ、測った時刻に近い
// いまの位置だけを使う。
function latestPose(msg, buf, pose) {
  const t = stampSec(msg.header)
  return poseAt(buf, t) ?? (Math.abs((pose.t ?? 0) - t) <= LEAD_SEC ? pose : null)
}

// 地図の上の人（person = placeCandidates の 1 件）を押したとき、何を送るか。
// latest は押した時点でいちばん新しい知らせ、ageMs はそれを受け取ってからの時間、
// buf / pose は機体の位置の記録と最新。
// 戻り値 { send: true, index, x, y, base } か { send: false, reason }。x・y は地図の座標、
// base は機体へ送る候補の座標（base_link）そのまま。
// reason: 'stale'（知らせが止まった）/ 'disabled'（人検出が切）/ 'no_pose' /
//         'pose_unmatched'（位置がまだ合わない）/ 'old'（出していた人が古い）/
//         'gone'（その場所にもういない）/ 'ambiguous'（近くに別の人がいて決められない）
export function resolveTap({ person, latest, ageMs, buf, pose }) {
  const no = (reason) => ({ send: false, reason })
  if (!latest || ageMs == null || ageMs > PERSON_STALE_MS) return no('stale')
  if (latest.lost_reason === 'disabled') return no('disabled')
  if (!usablePose(pose)) return no('no_pose')
  const at = latestPose(latest, buf, pose)
  if (!at) return no('pose_unmatched')
  const t = stampSec(latest.header)
  const dt = t - stampSec(person.msg.header)
  if (Math.abs(dt) > MAX_SHOWN_LAG_SEC) return no('old')
  const r = samePersonRadius(dt)
  const dist = (p) => Math.hypot(p.x - person.x, p.y - person.y)
  // 出していたときに近くにもう 1 人いたら、今そこにいるのがどちらか分からない
  const crowded = placeCandidates(person.msg, person.pose)
    .some((p) => p.index !== person.index && dist(p) <= 2 * r)
  const near = placeCandidates(latest, at).filter((p) => dist(p) <= r)
  if (near.length === 0) return no('gone')
  if (near.length > 1 || crowded) return no('ambiguous')
  const { index, x, y } = near[0]
  const c = latest.candidates[index]
  return { send: true, index, x, y, base: { x: c.x, y: c.y } }
}

// 送ったあとの確かめ（parts/selectionCheck.js）に渡す、地図の上の今の候補。
// 位置が合わない間は null。
export function sampleSelection({ latest, buf, pose }) {
  if (!latest || !usablePose(pose)) return null
  const at = latestPose(latest, buf, pose)
  if (!at) return null
  return {
    msg: latest, points: placeCandidates(latest, at),
    selected: latest.is_lost ? -1 : latest.selected_index ?? -1,
  }
}

// 見失った位置（shell/targetGhost.js。いまの機体基準）を地図の座標にする。
export function ghostOnMap(ghost, pose) {
  if (!ghost || !usablePose(pose)) return null
  const [x, y] = baseToWorld(ghost.x, ghost.y, pose)
  return { x, y }
}
