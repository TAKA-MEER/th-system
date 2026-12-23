// parts/useSlowingHold.js — S-11 の「減速中」の表示を保つ（#50）。
//
// 判断は surroundGeom.slowingHold（純関数。時刻は引数）。ここは時計を渡し、
// 次の受信が無くても保ちが切れた時点で描き直すだけ。
import { useEffect, useRef, useState } from 'react'
import { slowingHold, slowingOf, SLOWING_HOLD_SEC } from './surroundGeom.js'

export function useSlowingHold(limiter) {
  const lastTrue = useRef(null)
  const [, setTick] = useState(0)
  const nowSec = Date.now() / 1000
  const r = slowingHold(lastTrue.current, limiter, nowSec)
  lastTrue.current = r.lastTrueSec
  const waiting = r.shown && !slowingOf(limiter)
  const waitFrom = r.lastTrueSec

  useEffect(() => {
    if (!waiting || waitFrom == null) return undefined
    const ms = Math.max(0, (waitFrom + SLOWING_HOLD_SEC) * 1000 - Date.now()) + 20
    const id = setTimeout(() => setTick((n) => n + 1), ms)
    return () => clearTimeout(id)
  }, [waiting, waitFrom])

  return r.shown
}
