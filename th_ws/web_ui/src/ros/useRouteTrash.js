// ros/useRouteTrash.js — /route/trash（RouteList）を購読する。教示再生で消して、まだ元に戻せる
// 経路の一覧（新しく消した順。D158）。戻せるものは機体が持つので、画面では覚えない。
// 型と QoS は /route/catalog と同じ。戻り値は routes の配列に received（1 通でも受け取ったか）を
// 足したもの（useRouteCatalog.js と同じ形）。
//
// TEST_MODE: window.__thTestRouteTrash を種にし（無ければ「空を受け取った」、null なら
// 「まだ届いていない」）、window.__thSetTestRouteTrash(routes) で次の 1 通を再現する。
import { useEffect, useState } from 'react'
import { TOPICS, MSG_TYPES } from './topics'

const TEST_MODE = typeof window !== 'undefined' && window.__thTestState !== undefined

export function useRouteTrash(ros) {
  const [trash, setTrash] = useState(() => (TEST_MODE && window.__thTestRouteTrash !== null
    ? { routes: window.__thTestRouteTrash ?? [], received: true }
    : { routes: [], received: false }))

  useEffect(() => {
    if (!TEST_MODE) return undefined
    window.__thSetTestRouteTrash = (v) => setTrash({ routes: v ?? [], received: true })
    return () => { delete window.__thSetTestRouteTrash }
  }, [])

  useEffect(() => {
    const ROSLIB = window.ROSLIB
    if (TEST_MODE || !ros || !ROSLIB) return undefined
    const topic = new ROSLIB.Topic({
      ros, name: TOPICS.ROUTE_TRASH, messageType: MSG_TYPES.ROUTE_LIST, queue_length: 1,
    })
    topic.subscribe((msg) => setTrash({ routes: msg?.routes ?? [], received: true }))
    return () => topic.unsubscribe()
  }, [ros])

  return Object.assign([...trash.routes], { received: trash.received })
}
