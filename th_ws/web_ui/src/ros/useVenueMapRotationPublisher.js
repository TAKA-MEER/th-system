// ros/useVenueMapRotationPublisher.js — publishes the S-20 map view rotation
// (degrees, 15° steps) to /venue/map_view_rotation (std_msgs/Float32, latched)
// whenever the user turns the map with 「左へ回す」「右へ回す」(D118).
//
// slam_control subscribes, saves the value next to the venue map
// (map.view_rotation_deg) and reports it back on /map_session/status, so the
// same orientation comes up on S-21 and on a resumed S-20 — from any PC.
// Only user rotations are sent (null until the first turn), so opening a
// screen never overwrites the saved value with 0.
//
// Mirrors ros/useReplaySpeedPublisher.js: under Playwright there is no
// rosbridge, so `ros` stays null and nothing is published; instead each send
// is recorded on window.__thVenueMapRotationPublishes for e2e to inspect.
import { useEffect, useRef } from 'react'

const VENUE_MAP_ROTATION_TOPIC = '/venue/map_view_rotation'
const FLOAT32 = 'std_msgs/Float32'

const TEST_MODE = typeof window !== 'undefined' && window.__thTestState !== undefined

export function useVenueMapRotationPublisher(ros, deg) {
  const topicRef = useRef(null)
  const lastSentRef = useRef(null)

  useEffect(() => {
    if (TEST_MODE || !ros) { topicRef.current = null; return undefined }
    const ROSLIB = window.ROSLIB
    if (!ROSLIB) return undefined
    topicRef.current = new ROSLIB.Topic({
      ros, name: VENUE_MAP_ROTATION_TOPIC, messageType: FLOAT32, latch: true,
    })
    return () => { topicRef.current = null }
  }, [ros])

  useEffect(() => {
    if (typeof deg !== 'number' || Number.isNaN(deg)) return
    if (lastSentRef.current === deg) return
    if (TEST_MODE) {
      window.__thVenueMapRotationPublishes = window.__thVenueMapRotationPublishes ?? []
      window.__thVenueMapRotationPublishes.push(deg)
      lastSentRef.current = deg
      return
    }
    if (topicRef.current && window.ROSLIB) {
      topicRef.current.publish(new window.ROSLIB.Message({ data: deg }))
      lastSentRef.current = deg
    }
  }, [ros, deg])
}
