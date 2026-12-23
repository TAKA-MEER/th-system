// parts/twoPointPin.js — 2 点指示の仮のピン（D156。Spec-webui §6「2 点で向きを与える」）の
// 状態。React を持たない純関数。向きと長さは機体の th_onsite/two_point_core.py と同じ。
//
// ① の位置は機体の返事の x・y（has_point のときだけ）。画面で推測しない。
// phase: 'first'（①の前）/ 'sending1' / 'second'（①のあと）/ 'sending2' / 'warn'（壁の警告）
// aim（'second' の間）: 'none'（向きなし）/ 'short'（まだ足りない）/ 'ready'（足りる）
// blocked: ②を押せない理由。null なら押せる。
//   'no_params'（機体の値が読めていない）/ 'no_target'（対象の位置が分からない）/
//   'too_close'（まだ足りない）/ 'low_confidence'

export function twoPointYaw(x1, y1, x2, y2) {
  return Math.atan2(y2 - y1, x2 - x1)
}

export function spacingOk(x1, y1, x2, y2, minSpacingM) {
  const dist = Math.hypot(x2 - x1, y2 - y1)
  return { ok: dist >= minSpacingM, dist }
}

// 向きを出し始める長さ（下限に対する割合）。これより短いと検出の揺れで向きが回る
const AIM_RATIO = 0.5

export const TWO_POINT_INIT = {
  phase: 'first', p1: null, yaw: null, dist: null, aim: 'none', blocked: null, reason: null, seq: 0, mapId: '',
}

// seq は「①からやり直した回数」。古い返事を捨てるために使う。
const restart = (state, reason = null) => ({ ...TWO_POINT_INIT, seq: state.seq + 1, reason })

function aimAt(state, target, params) {
  const min = params?.minSpacingM ?? null
  const base = { ...state, yaw: null, dist: null, aim: 'none' }
  if (!target.pos) return { ...base, blocked: 'no_target' }
  if (min == null || params?.minConfidence == null) return { ...base, blocked: 'no_params' }
  const { ok, dist } = spacingOk(state.p1.x, state.p1.y, target.pos.x, target.pos.y, min)
  const yaw = dist >= min * AIM_RATIO
    ? twoPointYaw(state.p1.x, state.p1.y, target.pos.x, target.pos.y) : null
  const blocked = !ok ? 'too_close'
    : (!(target.confidence >= params.minConfidence) ? 'low_confidence' : null)
  return { ...base, yaw, dist, aim: ok ? 'ready' : (yaw == null ? 'none' : 'short'), blocked }
}

const same = (a, b) => Object.keys(b).every((k) => a[k] === b[k])

// action:
//   { type: 'observe', registering, mapId, target: { lost, disabled, pos, confidence }, params }
//   { type: 'send', index: 1 | 2 }
//   { type: 'result', seq, res }  res は TwoPointPress の返事（送れなければ null）
//   { type: 'reset' }
export function twoPointReduce(state, action) {
  switch (action.type) {
    case 'reset':
      return restart(state)
    case 'send':
      if (action.index === 1) return state.phase === 'first' ? { ...state, phase: 'sending1', reason: null } : state
      return state.phase === 'second' && !state.blocked ? { ...state, phase: 'sending2' } : state
    case 'result': {
      if (action.seq !== state.seq) return state
      const res = action.res
      if (!res?.accepted) return restart(state, res?.reject_reason_key || 'send_failed')
      if (state.phase === 'sending1') {
        if (!res.has_point) return restart(state, 'no_point')
        return { ...state, phase: 'second', p1: { x: res.x, y: res.y }, blocked: 'no_target' }
      }
      if (state.phase !== 'sending2') return state
      // 壁に近いと、受け付けたうえで人の判断待ちになる。位置と向きはここで止める
      if (res.reject_reason_key === 'pin_close_to_wall') return { ...state, phase: 'warn' }
      return restart(state)
    }
    case 'observe': {
      const { registering, mapId = '', target, params } = action
      const reopened = !!state.mapId && !!mapId && state.mapId !== mapId
      const untouched = state.phase === 'first'
      if (!registering || reopened) {
        if (!untouched) return { ...restart(state), mapId }
        return mapId === state.mapId ? state : { ...state, mapId }
      }
      const known = state.mapId === (mapId || state.mapId) ? state : { ...state, mapId }
      // 送っている間と警告の間は、機体が決めるので画面は変えない
      if (state.phase !== 'second') return known
      if (target.lost || target.disabled) {
        return { ...restart(state, target.disabled ? 'disabled' : 'target_lost'), mapId: known.mapId }
      }
      const next = aimAt(known, target, params)
      return same(state, next) ? state : next
    }
    default:
      return state
  }
}
