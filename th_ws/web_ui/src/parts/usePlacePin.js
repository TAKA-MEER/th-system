// parts/usePlacePin.js — 仮のピン（D152）の状態。計算は placePin.js。
//
// 指の動きは描き直しより速く届くので、いまの値は ref で持ち、画面には state で出す。
import { useCallback, useRef, useState } from 'react'
import { placePinReduce } from './placePin.js'

const EMPTY = { pin: null, rejected: null }
// 直前の「壁の上」の知らせを消さない操作（指を離した・地図が変わった）
const KEEPS_REJECTED = new Set(['release', 'refresh'])

// 戻り値 { pin, rejected, act }。act(action, rotDeg) の action は placePinReduce のものと、
// 'revert'（つまむ前に戻す。2 本目の指が触れてピンチになったとき）。
export function usePlacePin({ map, params }) {
  const [state, setState] = useState(EMPTY)
  const cur = useRef(EMPTY)
  const before = useRef(null)
  const env = useRef({ map, params, rotDeg: 0 })
  env.current.map = map
  env.current.params = params
  const act = useCallback((action, rotDeg) => {
    if (rotDeg != null) env.current.rotDeg = rotDeg
    const prev = cur.current
    let next
    if (action.type === 'revert') {
      if (!prev.pin?.grab) return
      next = { pin: before.current, rejected: null }
    } else {
      if (action.type === 'grab') before.current = prev.pin
      next = placePinReduce(prev.pin, action, env.current)
      if (KEEPS_REJECTED.has(action.type)) next = { ...next, rejected: prev.rejected }
    }
    if (next.pin === prev.pin && next.rejected === prev.rejected) return
    cur.current = next
    setState(next)
  }, [])
  return { ...state, act }
}
