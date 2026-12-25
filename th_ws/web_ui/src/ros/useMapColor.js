// ros/useMapColor.js — 地図の下に敷くカメラの色（Spec-webui.md §6.1・DetailedDesign-depthcamera.md §9）。
// 戻り値 { on, toggle, picture }。敷ける色が無い（カメラが無い・3D 地図が無い）間は null。
// 絵は大きいので、入の間だけ購読する。
//
// TEST_MODE: window.__thTestMapColor = { status, picture }、window.__thSetTestMapColor(次の値)。
import { useEffect, useState } from 'react'
import { TOPICS, MSG_TYPES } from './topics.js'
import { hasMapColor, readMapColorVisible, writeMapColorVisible } from '../parts/mapCamColor.js'

const TEST_MODE = typeof window !== 'undefined' && window.__thTestState !== undefined

function useLatest(ros, name, messageType, enabled) {
  const [msg, setMsg] = useState(null)
  useEffect(() => {
    const ROSLIB = window.ROSLIB
    if (TEST_MODE || !ros || !ROSLIB || !enabled) return undefined
    const topic = new ROSLIB.Topic({ ros, name, messageType, queue_length: 1 })
    topic.subscribe(setMsg)
    return () => {
      topic.unsubscribe()
      setMsg(null)
    }
  }, [ros, name, messageType, enabled])
  return msg
}

export function useMapColor(ros) {
  const [on, setOn] = useState(readMapColorVisible)
  const [test, setTest] = useState(() => (TEST_MODE ? (window.__thTestMapColor ?? null) : null))
  useEffect(() => {
    if (!TEST_MODE) return undefined
    window.__thSetTestMapColor = setTest
    return () => { delete window.__thSetTestMapColor }
  }, [])

  const status = useLatest(ros, TOPICS.DEPTH_MAP_STATUS, MSG_TYPES.STRING, true)
  const available = hasMapColor(TEST_MODE ? test?.status : status?.data)
  const live = useLatest(ros, TOPICS.DEPTH_MAP_PICTURE, MSG_TYPES.MAP_PICTURE, available && on)
  if (!available) return null
  return {
    on,
    toggle: () => setOn((v) => writeMapColorVisible(!v)),
    picture: on ? (TEST_MODE ? test?.picture : live) ?? null : null,
  }
}
