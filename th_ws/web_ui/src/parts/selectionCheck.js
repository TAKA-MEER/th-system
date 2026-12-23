// parts/selectionCheck.js — 人を押して送ったあと、機体が押した人を選んだかを確かめる
// （Spec-modes §9.1）。レーダー（機体基準）と地図（地図の座標）で同じ決まりを使う純関数。
//
// 候補の番号は知らせのたびに並び直るので、押した人（sent）と、それまで選ばれていた人
// （prev）を、知らせが届くたびに一番近い候補へ追って見分ける。
import { SAME_PERSON_MAX_M } from './personPlace.js'

// 送ってからこれだけたっても押した人が選ばれなければ、選べなかった
export const VERIFY_MS = 1000

// sent・prev は { x, y }（prev は無ければ null）
export function startSelection(sent, prev) {
  return { sent, prev, msg: null, got: 'pending', ok: false, verdict: null }
}

function nearest(points, p) {
  let best = -1
  let dist = SAME_PERSON_MAX_M
  points.forEach((q, i) => {
    const d = Math.hypot(q.x - p.x, q.y - p.y)
    if (d <= dist) { best = i; dist = d }
  })
  return best
}

// sample = { msg, points: [{x,y}], selected: 番号（いなければ -1） } か null。ms は送ってからの時間。
// verdict: null（選べた・まだ分からない）/ 'failed'（選べなかった）/ 'other'（前の人でも
// 押した人でもない人が選ばれた）
export function stepSelection(state, sample, ms) {
  let { sent, prev, msg, got, ok, verdict } = state
  if (sample && sample.msg !== msg) {
    msg = sample.msg
    const { points, selected } = sample
    const i = nearest(points, sent)
    const j = prev ? nearest(points, prev) : -1
    if (i >= 0) sent = points[i]
    if (j >= 0) prev = points[j]
    got = !points[selected] ? 'pending' : selected === i ? 'ok' : selected === j ? 'prev' : 'other'
  }
  if (got === 'ok') {
    ok = true
    verdict = null
  } else if (got === 'other') {
    verdict = 'other'
  } else if (ms >= VERIFY_MS && msg && !ok) {
    // 知らせを 1 通も確かめられなければ、何も言わない
    verdict = 'failed'
  }
  return { sent, prev, msg, got, ok, verdict }
}
