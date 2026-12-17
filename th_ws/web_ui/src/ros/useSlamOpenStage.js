// ros/useSlamOpenStage.js — /slam_control/open_stage
// (std_msgs/String, transient_local) の購読フック（#81）。
// 値は ''（開いていない）/ 'restarting'（再起動待ち）/ 'loading'
// （deserialize 中）。届くまでは null。
// TEST_MODE のシードは window.__thTestOpenStage（mutate 用に
// window.__thSetTestOpenStage も足す）。
import { useEffect, useRef, useState } from 'react'

const TEST_MODE = typeof window !== 'undefined' && window.__thTestState !== undefined

const OPEN_STAGE_TOPIC = '/slam_control/open_stage'
const OPEN_STAGE_MSG = 'std_msgs/String'

export function useSlamOpenStage(ros) {
  const topicRef = useRef(null)
  const [stage, setStage] = useState(
    TEST_MODE ? (window.__thTestOpenStage ?? null) : null)

  useEffect(() => {
    if (!TEST_MODE) return undefined
    window.__thSetTestOpenStage = (v) => setStage(v == null ? null : String(v))
    return () => { delete window.__thSetTestOpenStage }
  }, [])

  useEffect(() => {
    if (TEST_MODE || !ros) { topicRef.current = null; return undefined }
    const ROSLIB = window.ROSLIB
    if (!ROSLIB) return undefined
    topicRef.current = new ROSLIB.Topic({
      ros,
      name: OPEN_STAGE_TOPIC,
      messageType: OPEN_STAGE_MSG,
      queue_length: 1,
    })
    topicRef.current.subscribe((msg) => setStage(typeof msg?.data === 'string' ? msg.data : ''))
    return () => {
      topicRef.current?.unsubscribe()
      topicRef.current = null
    }
  }, [ros])

  return stage
}
