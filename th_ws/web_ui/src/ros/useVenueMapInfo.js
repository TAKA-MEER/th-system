// ros/useVenueMapInfo.js — /map_session/venue_map（VenueMapInfo）を購読して最新の 1 通を返す
// （保存した会場地図の絵・日時・ピンの件数・表示の向き。D159）。届いていなければ null。
// transient_local で、変わったときだけ届く。
//
// TEST_MODE: window.__thTestVenueMap を種にし、window.__thSetTestVenueMap(msg) で次の 1 通を再現する。
import { useEffect, useState } from 'react'
import { TOPICS, MSG_TYPES } from './topics'

const TEST_MODE = typeof window !== 'undefined' && window.__thTestState !== undefined

export function useVenueMapInfo(ros) {
  const [info, setInfo] = useState(() => (TEST_MODE ? (window.__thTestVenueMap ?? null) : null))

  useEffect(() => {
    if (!TEST_MODE) return undefined
    window.__thSetTestVenueMap = setInfo
    return () => { delete window.__thSetTestVenueMap }
  }, [])

  useEffect(() => {
    const ROSLIB = window.ROSLIB
    if (TEST_MODE || !ros || !ROSLIB) return undefined
    const topic = new ROSLIB.Topic({
      ros, name: TOPICS.VENUE_MAP, messageType: MSG_TYPES.VENUE_MAP_INFO, queue_length: 1,
    })
    topic.subscribe(setInfo)
    return () => topic.unsubscribe()
  }, [ros])

  return info
}
