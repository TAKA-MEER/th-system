// ros/usePanelProgress.js — /onsite/panel_progress（pin_registrar。transient_local）を
// 購読して最新の 1 通を返す。まだ届いていなければ null。
//
// TEST_MODE は useOnsitePins.js と同じ流儀: window.__thTestPanelProgress を種にし、
// window.__thSetTestPanelProgress(msg) で次の 1 通を再現する。
import { useEffect, useState } from 'react'
import { TOPICS, MSG_TYPES } from './topics'
import { parsePanelProgress } from './panelProgressState.js'

const TEST_MODE = typeof window !== 'undefined' && window.__thTestState !== undefined

export function usePanelProgress(ros) {
  const [progress, setProgress] = useState(
    () => (TEST_MODE ? parsePanelProgress(window.__thTestPanelProgress) : null))

  useEffect(() => {
    if (!TEST_MODE) return undefined
    window.__thSetTestPanelProgress = (msg) => setProgress(parsePanelProgress(msg))
    return () => { delete window.__thSetTestPanelProgress }
  }, [])

  useEffect(() => {
    if (TEST_MODE || !ros) return undefined
    const ROSLIB = window.ROSLIB
    if (!ROSLIB) return undefined
    const topic = new ROSLIB.Topic({
      ros,
      name: TOPICS.PANEL_PROGRESS,
      messageType: MSG_TYPES.PANEL_PROGRESS,
      queue_length: 1,   // 最新のみ
    })
    topic.subscribe((msg) => setProgress(parsePanelProgress(msg)))
    return () => topic.unsubscribe()
  }, [ros])

  return progress
}
