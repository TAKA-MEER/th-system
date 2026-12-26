// ros/useMapColor.js — 地図の下に敷くカメラの色（Spec-webui.md §6.1・DetailedDesign-depthcamera.md §9）。
// 戻り値 { on, toggle, picture }。敷ける色が無い（カメラが無い・3D 地図が無い）間は null。
// 絵は大きいので、入の間だけ購読する。
//
// TEST_MODE: window.__thTestMapColor = { status, picture }、window.__thSetTestMapColor(次の値)。
import { useEffect, useState, useSyncExternalStore } from 'react'
import { TOPICS, MSG_TYPES } from './topics.js'
import { hasMapColor, readMapColorVisible, writeMapColorVisible } from '../parts/mapCamColor.js'

const TEST_MODE = typeof window !== 'undefined' && window.__thTestState !== undefined

export function useLatest(ros, name, messageType, enabled) {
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

let testMapColor = TEST_MODE ? (window.__thTestMapColor ?? null) : null
const testMapColorListeners = new Set()
const subscribeTestMapColor = (listener) => {
  testMapColorListeners.add(listener)
  return () => testMapColorListeners.delete(listener)
}
const readTestMapColor = () => testMapColor
export function setTestMapColor(next) {
  testMapColor = typeof next === 'function' ? next(testMapColor) : next
  for (const listener of testMapColorListeners) listener()
}
export function useTestMapColor() {
  return useSyncExternalStore(subscribeTestMapColor, readTestMapColor, readTestMapColor)
}

export function useMapColor(ros) {
  const [on, setOn] = useState(readMapColorVisible)
  const test = useTestMapColor()
  useEffect(() => {
    if (!TEST_MODE) return undefined
    window.__thSetTestMapColor = setTestMapColor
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
