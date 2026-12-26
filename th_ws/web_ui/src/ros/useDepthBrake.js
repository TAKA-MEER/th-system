// ros/useDepthBrake.js — /depth_camera/brake の購読。返り値は 'forward' | 'reverse' | null。
// カメラが無い機体では何も届かず、ずっと null。
//
// TEST_MODE: window.__thTestDepthBrake（seed）＋ window.__thSetTestDepthBrake（1 回＝1 通の受信）。
// どちらも本番と同じ JSON 文字列。
import { useEffect, useState } from 'react'
import { TOPICS, MSG_TYPES } from './topics.js'
import { parseDepthBrake, freshDepthBrake, DEPTH_BRAKE_STALE_MS } from './depthBrake.js'

const TEST_MODE = typeof window !== 'undefined' && window.__thTestState !== undefined

const receive = (data) => ({ direction: parseDepthBrake(data), receivedAtMs: Date.now() })

export function useDepthBrake(ros) {
  const [got, setGot] = useState(() => (
    TEST_MODE && window.__thTestDepthBrake ? receive(window.__thTestDepthBrake) : null))

  useEffect(() => {
    if (!TEST_MODE) return undefined
    window.__thSetTestDepthBrake = (data) => setGot(receive(data))
    return () => { delete window.__thSetTestDepthBrake }
  }, [])

  useEffect(() => {
    if (TEST_MODE || !ros) return undefined
    const ROSLIB = window.ROSLIB
    if (!ROSLIB) return undefined
    const topic = new ROSLIB.Topic({
      ros, name: TOPICS.DEPTH_BRAKE, messageType: MSG_TYPES.STRING, queue_length: 1,
    })
    topic.subscribe((msg) => setGot(receive(msg?.data)))
    return () => {
      topic.unsubscribe()
      setGot(null)
    }
  }, [ros])

  // 次の受信が無くても、途絶の時刻で描き直す
  const [, setTick] = useState(0)
  useEffect(() => {
    if (!got?.direction) return undefined
    const t = setTimeout(() => setTick((x) => x + 1),
      Math.max(0, got.receivedAtMs + DEPTH_BRAKE_STALE_MS - Date.now()) + 1)
    return () => clearTimeout(t)
  }, [got])

  return freshDepthBrake(got, Date.now())
}
