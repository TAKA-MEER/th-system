// ros/useOnsitePins.js — subscribes to /onsite/pins (th_system_msgs/PinList)
// for the S-20 prep-map pin overlay and the Pins subtab (WP-UI-06).
//
// /onsite/pins is a transient_local publisher (recently registered pins +
// latched list on subscribe). Mirrors ros/useRouteCatalog.js: owns its own
// rosbridge Topic and only hands back the latest pins array (msg.pins); in
// TEST_MODE reads window.__thTestOnsitePins (seed) + installs
// window.__thSetTestOnsitePins (mutate) for e2e.
import { useEffect, useRef, useState } from 'react'
import { TOPICS, MSG_TYPES } from './topics'

const TEST_MODE = typeof window !== 'undefined' && window.__thTestState !== undefined

// { pins, received, mapId }。mapId はピンを登録した地図（PinList.map_instance_id）。received は一覧を 1 通でも受け取ったか（空の一覧と、まだ届いていないのを分ける）
export function useOnsitePinsState(ros) {
  const topicRef = useRef(null)
  const [state, setState] = useState(() => {
    const seed = TEST_MODE ? window.__thTestOnsitePins : undefined
    return { pins: seed ?? [], received: seed !== undefined, mapId: (TEST_MODE && window.__thTestOnsitePinsMapId) || '' }
  })

  // TEST_MODE: let e2e mutate the seeded pins after mount.
  useEffect(() => {
    if (!TEST_MODE) return undefined
    window.__thSetTestOnsitePins = (v) => setState((s) => ({ ...s, pins: v, received: true }))
    return () => { delete window.__thSetTestOnsitePins }
  }, [])

  // Real mode: hold a rosbridge Topic across re-renders.
  useEffect(() => {
    if (TEST_MODE || !ros) { topicRef.current = null; return undefined }
    const ROSLIB = window.ROSLIB
    if (!ROSLIB) return undefined
    topicRef.current = new ROSLIB.Topic({
      ros,
      name: TOPICS.ONSITE_PINS,
      messageType: MSG_TYPES.PIN_LIST,
      queue_length: 1,   // 最新のみ
    })
    topicRef.current.subscribe((msg) => setState({
      pins: msg?.pins ?? [], received: true, mapId: msg?.map_instance_id ?? '',
    }))
    return () => {
      topicRef.current?.unsubscribe()
      topicRef.current = null
    }
  }, [ros])

  return state
}
