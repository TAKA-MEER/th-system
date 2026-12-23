// shell/blockedBand.js — 経路が塞がれている間の「帯の 1 件」の寿命と時間
// （Spec-webui.md §1.0.1。D136）。ROS も React も持ち込まない純関数。時刻は引数。
//
// 1 回の「塞がれた」は、BLOCKED と、そこから短く NAV へ出て戻る往復（別の道を探す・
// 走り直し）をまたいで続く。機体の since は入り直すたびに替わるので、画面が持つ。
export const BLOCKED_MODES = ['PANEL_NAV', 'SUMMON', 'HOME_NAV', 'AUTO_MEASURE']
// BLOCKED を出てもこの間は帯を残し、戻れば時間を続きから数える（点滅させない）
export const BLOCKED_BRIDGE_MS = 2000
// 「別の道を探す」の結果が何も届かないときに、押せるように戻すまで
export const BLOCKED_SEARCH_TIMEOUT_MS = 10000

export function formatBlockedElapsed(ms) {
  const sec = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000))
  return sec < 60 ? `${sec} 秒` : `${Math.floor(sec / 60)} 分 ${sec % 60} 秒`
}

// 塞がれてからの時間。sinceMs と robotMs はどちらも機体の時計（端末の時計とのずれが入らない）。
// どちらかが無いときだけ、端末の時計で見始めからを数える。
export function blockedElapsedMs(ep, { robotMs = null, localMs = 0 } = {}) {
  if (!ep) return 0
  if (ep.startMs != null && robotMs != null) return Math.max(0, robotMs - ep.startMs)
  return Math.max(0, localMs - ep.startLocalMs)
}

export function blockedShown(ep, localMs) {
  return !!ep && (ep.blocked || localMs - ep.leftAtMs < BLOCKED_BRIDGE_MS)
}

const fresh = (ep, mode, sinceMs, localMs, noPathSeq) => ({
  mode, startMs: sinceMs, startLocalMs: localMs, blocked: true, leftAtMs: null,
  noPath: false, noPathPending: false, searching: false, searchAtMs: 0, error: null,
  seq: noPathSeq, prev: null, lastSinceMs: sinceMs, leaving: false,
})

// この端末で別の行き先へ出発させた（機体が受けた）。走り出したら帯は待たせず消し、
// 次の塞がれは 0 から数える。機体がもう BLOCKED を出ていたら今すぐ消す
export function leaveBlocked(ep) {
  return ep?.blocked ? { ...ep, leaving: true } : null
}

// stepBlocked(ep, input) -> ep | null。noPathSeq は reroute_no_path が届くたびに増える。
export function stepBlocked(ep, {
  mode = null, stateName = null, sinceMs = null, localMs = 0, noPathSeq = 0,
} = {}) {
  if (!BLOCKED_MODES.includes(mode) || (stateName !== 'BLOCKED' && stateName !== 'NAV')) return null
  const cur = ep && ep.mode === mode ? ep : null
  const arrived = !!cur && noPathSeq > cur.seq
  if (stateName === 'NAV') {
    if (!cur || cur.leaving) return null
    // 案内は状態より先に届くことがある。戻るまで持っておく
    const pending = cur.noPathPending || arrived
    if (cur.blocked) {
      return { ...cur, blocked: false, leftAtMs: localMs, noPath: false, noPathPending: arrived, error: null, seq: noPathSeq }
    }
    if (!arrived) return cur
    return { ...cur, noPathPending: pending, searching: false, seq: noPathSeq }
  }
  if (!cur) return fresh(ep, mode, sinceMs, localMs, noPathSeq)
  if (cur.blocked) {
    // 行き先を替えたあとの、別の塞がれ
    if (cur.leaving && sinceMs !== cur.lastSinceMs) return fresh(cur, mode, sinceMs, localMs, noPathSeq)
    if (!arrived) return sinceMs === cur.lastSinceMs ? cur : { ...cur, lastSinceMs: sinceMs }
    // 案内が状態より後に届いた: 数え直していたら元の始まりへ戻す
    const start = cur.prev ?? cur
    return {
      ...cur, startMs: start.startMs, startLocalMs: start.startLocalMs, prev: null,
      noPath: true, searching: false, seq: noPathSeq,
    }
  }
  const noPath = cur.noPathPending || arrived
  if (noPath || localMs - cur.leftAtMs < BLOCKED_BRIDGE_MS) {
    return {
      ...cur, blocked: true, leftAtMs: null, noPath, noPathPending: false, searching: false, seq: noPathSeq,
      lastSinceMs: sinceMs,
    }
  }
  // 走っていた: 新しい塞がれ
  return {
    ...fresh(cur, mode, sinceMs, localMs, noPathSeq),
    prev: { startMs: cur.startMs, startLocalMs: cur.startLocalMs },
  }
}
