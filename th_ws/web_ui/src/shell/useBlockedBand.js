// shell/useBlockedBand.js — 「経路が塞がれている」の帯の 1 件（時間・「別の道を探す」）。
// 判断は blockedBand.js。ここは時計・描き直しと、ボタンの送信だけ。
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  stepBlocked, leaveBlocked, blockedShown, blockedElapsedMs, BLOCKED_BRIDGE_MS, BLOCKED_SEARCH_TIMEOUT_MS,
} from './blockedBand.js'
import { stampToMs } from './effectDispatch.js'
import { reasonLabel, UNKNOWN_REASON_LABEL } from '../i18n/reasons.js'

export function useBlockedBand({ state, mode, stateName, noPathSeq, sendTrigger, beforeSend }) {
  const ref = useRef(null)
  const [, setTick] = useState(0)
  const bump = useCallback(() => setTick((x) => x + 1), [])
  const localMs = Date.now()
  const robotMs = stampToMs(state?.header?.stamp)
  ref.current = stepBlocked(ref.current, {
    mode, stateName, sinceMs: stampToMs(state?.since), localMs, noPathSeq,
  })
  const ep = ref.current
  const shown = blockedShown(ep, localMs)

  // 帯を消すとき・探すのを諦めるときは、次の受信を待たず時計で描き直す。
  // 機体の時刻が来ないときは、時間も端末の時計で進める
  const leftAtMs = ep && !ep.blocked ? ep.leftAtMs : null
  const searchAtMs = ep?.searching ? ep.searchAtMs : null
  const needsClock = shown && (robotMs == null || ep.startMs == null)
  useEffect(() => {
    const timers = []
    const after = (ms, fn) => timers.push(setTimeout(fn, Math.max(0, ms) + 1))
    if (leftAtMs != null) after(leftAtMs + BLOCKED_BRIDGE_MS - Date.now(), bump)
    if (searchAtMs != null) {
      after(searchAtMs + BLOCKED_SEARCH_TIMEOUT_MS - Date.now(), () => {
        if (ref.current?.searching) ref.current = { ...ref.current, searching: false }
        bump()
      })
    }
    if (needsClock) timers.push(setInterval(bump, 500))
    return () => timers.forEach((t) => { clearTimeout(t); clearInterval(t) })
  }, [leftAtMs, searchAtMs, needsClock, bump])

  const reroute = useCallback(async () => {
    const cur = ref.current
    // 探している間は重ねて送らない（描き直しを待たず、ここで閉じる）
    if (!cur?.blocked || cur.searching) return
    ref.current = { ...cur, searching: true, searchAtMs: Date.now(), noPath: false, error: null }
    bump()
    beforeSend?.()
    let reason = null
    try {
      const res = await sendTrigger('ui.reroute')
      if (res?.accepted) return
      reason = reasonLabel(res?.reject_reason_key) ?? UNKNOWN_REASON_LABEL
    } catch {
      reason = UNKNOWN_REASON_LABEL
    }
    if (ref.current?.searching) ref.current = { ...ref.current, searching: false, error: reason }
    bump()
  }, [sendTrigger, beforeSend, bump])

  // 別の行き先へ出発した: 今の塞がれは終わり
  const forget = useCallback(() => { ref.current = leaveBlocked(ref.current); bump() }, [bump])

  const band = shown ? {
    button: mode !== 'AUTO_MEASURE',
    enabled: ep.blocked && !ep.searching,
    searching: ep.searching,
    noPath: ep.noPath,
    error: ep.error,
  } : null
  return { band, elapsedMs: shown ? blockedElapsedMs(ep, { robotMs, localMs }) : 0, reroute, forget }
}
