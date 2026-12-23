// ros/useSelectedRouteMap.js — 選んだ 1 件の経路と地図の絵をサービス /route/preview で取る（D157）。
// （トピックの /route/preview〈useRoutePreview.js〉は、開いた経路の点列で別のもの。）
//
// 選んだときに 1 件だけ呼び、返事は経路ごとに覚えておく。録り直し（recorded_at・generation の変化）は
// 別のものとして取り直す。返事は「呼んだときの経路」の所にしまうので、あとから届いた前の経路の返事が
// いまの経路の地図として出ることはない。失敗・返事なしは覚えず、選び直したときにもう一度呼ぶ。
//
// TEST_MODE: window.__thRoutePreviewCalls に記録し、window.__thTestRoutePreviewMap（値か、Promise も
// 返せる関数）を返事に使う。無ければ失敗。
import { useEffect, useRef, useState } from 'react'
import { callRouteService } from './routeServices.js'

const TEST_MODE = typeof window !== 'undefined' && window.__thTestState !== undefined
const REPLY_TIMEOUT_MS = 5000

export function routeKey(route) {
  if (!route) return null
  const t = route.recorded_at
  return JSON.stringify([route.id, route.generation ?? 0, t?.sec ?? t?.secs ?? 0, t?.nanosec ?? t?.nsecs ?? 0])
}

function request(ros, id) {
  if (!TEST_MODE) return callRouteService(window.ROSLIB, ros, 'ROUTE_PREVIEW', id)
  window.__thRoutePreviewCalls = [...(window.__thRoutePreviewCalls ?? []), { id }]
  const stub = window.__thTestRoutePreviewMap
  return Promise.resolve((typeof stub === 'function' ? stub(id) : stub) ?? { success: false, message: '' })
}

// 戻り値: { preview, of(route) }。preview はいまの経路の返事（無ければ null）、
// of(route) は覚えている返事（呼びには行かない）。
export function useSelectedRouteMap(ros, route) {
  const cache = useRef(new Map())
  const pending = useRef(new Set())
  const [, redraw] = useState(0)
  const key = routeKey(route)
  const id = route?.id

  useEffect(() => {
    if (key == null || cache.current.has(key) || pending.current.has(key)) return
    pending.current.add(key)
    const settle = (res) => {
      if (res?.success) cache.current.set(key, res)
      pending.current.delete(key)
      redraw((n) => n + 1)
    }
    const timer = setTimeout(settle, REPLY_TIMEOUT_MS)
    const done = (res) => { clearTimeout(timer); settle(res) }
    request(ros, id).then(done, () => done(null))
  }, [key, id, ros])

  return {
    preview: cache.current.get(key) ?? null,
    of: (r) => cache.current.get(routeKey(r)) ?? null,
  }
}
