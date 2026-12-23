// parts/useNearEdge.js — 近い物の段と点滅を React につなぐ（D137）。
// 判断は nearEdge.js の純関数。ここは時計とタイマーを渡すだけ。
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { stepNear, withBlocking, stageRose, maxStage, blinkStep, BLINK_INIT, SCAN_STALE_MS } from './nearEdge.js'

const NONE = []

// blocking は機体を止めている物の点（追従のレーダーだけ。D148）
export function useNear(scan, points, stopM, blocking = NONE) {
  const seen = useRef({ scan: undefined, at: 0 })
  if (seen.current.scan !== scan) seen.current = { scan, at: performance.now() }
  const [, setTick] = useState(0)
  // 次の受信が無くても、古くなった時点で描き直す
  useEffect(() => {
    const id = setTimeout(() => setTick((n) => n + 1), SCAN_STALE_MS + 20)
    return () => clearTimeout(id)
  }, [scan])

  const prev = useRef(null)
  const bump = useRef(0)
  const nowMs = performance.now()
  const fresh = scan != null && nowMs - seen.current.at <= SCAN_STALE_MS
  const near = withBlocking(stepNear({ prev: prev.current, points, stopM, scanAtMs: seen.current.at, nowMs }), blocking)
  if (stageRose(prev.current, near)) bump.current += 1
  prev.current = near
  return { near, stage: maxStage(near), bump: bump.current, fresh }
}

export function useReducedMotion() {
  const query = '(prefers-reduced-motion: reduce)'
  const [reduced, setReduced] = useState(() => window.matchMedia?.(query).matches === true)
  useEffect(() => {
    const m = window.matchMedia?.(query)
    if (!m) return undefined
    const onChange = () => setReduced(m.matches)
    onChange()
    m.addEventListener('change', onChange)
    return () => m.removeEventListener('change', onChange)
  }, [])
  return reduced
}

// 全部の側でそろえた点け消し。返り値は「いま点いているか」。
export function useBlink(stage, steady, bump) {
  const state = useRef(BLINK_INIT)
  const [on, setOn] = useState(false)
  useLayoutEffect(() => {
    let id = null
    const run = () => {
      const nowMs = performance.now()
      state.current = blinkStep(state.current, { nowMs, stage, steady, bump })
      setOn(state.current.on)
      const { nextAt } = state.current
      if (nextAt != null) id = setTimeout(run, Math.max(0, nextAt - nowMs) + 1)
    }
    run()
    return () => clearTimeout(id)
  }, [stage, steady, bump])
  return on
}
