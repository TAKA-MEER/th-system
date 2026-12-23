// ros/useFollowHold.js — /follow/hold の購読（発行者は機体の follow_runner。reliable・
// depth 1・5 Hz）。返り値は { reason, points, stampSec, receivedAtMs } | null。
// 1.0 秒受け取らなければ null、モードが変わったら・切断したら残さない。
//
// TEST_MODE: window.__thTestFollowHold（seed）＋ window.__thSetTestFollowHold（1 回の
// 呼び出し＝1 通の受信。途絶の扱いも本番と同じ）。null で消す。
import { useEffect, useRef, useState } from 'react'
import { TOPICS, MSG_TYPES } from './topics.js'
import { parseFollowHold, freshFollowHold, FOLLOW_HOLD_STALE_MS } from './followHold.js'

const TEST_MODE = typeof window !== 'undefined' && window.__thTestState !== undefined

export function useFollowHold(ros, mode = null) {
  const [hold, setHold] = useState(() => (
    TEST_MODE ? parseFollowHold(window.__thTestFollowHold, Date.now()) : null))

  useEffect(() => {
    if (!TEST_MODE) return undefined
    const setters = (window.__thFollowHoldSetters ??= new Set())
    setters.add(setHold)
    window.__thSetTestFollowHold = (v) => {
      const next = parseFollowHold(v, Date.now())
      for (const set of setters) set(next)
    }
    return () => {
      setters.delete(setHold)
      if (setters.size === 0) delete window.__thSetTestFollowHold
    }
  }, [])

  useEffect(() => {
    if (TEST_MODE || !ros) return undefined
    const ROSLIB = window.ROSLIB
    if (!ROSLIB) return undefined
    const topic = new ROSLIB.Topic({
      ros, name: TOPICS.FOLLOW_HOLD, messageType: MSG_TYPES.FOLLOW_HOLD, queue_length: 1,
    })
    topic.subscribe((msg) => setHold(parseFollowHold(msg, Date.now())))
    return () => {
      topic.unsubscribe()
      setHold(null)
    }
  }, [ros])

  // 次の受信が無くても、途絶の時刻で描き直す（途絶かどうかは下の freshFollowHold が決める）
  const [, setTick] = useState(0)
  useEffect(() => {
    if (!hold) return undefined
    const t = setTimeout(() => setTick((x) => x + 1),
      Math.max(0, hold.receivedAtMs + FOLLOW_HOLD_STALE_MS - Date.now()) + 1)
    return () => clearTimeout(t)
  }, [hold])

  const modeRef = useRef(mode)
  useEffect(() => {
    if (modeRef.current === mode) return
    if (modeRef.current != null) setHold(null)
    modeRef.current = mode
  }, [mode])

  return freshFollowHold(hold, Date.now())
}
