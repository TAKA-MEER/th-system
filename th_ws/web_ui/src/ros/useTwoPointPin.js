// ros/useTwoPointPin.js — 2 点指示の仮のピン（parts/twoPointPin.js）の配線。
import { useCallback, useEffect, useRef, useState } from 'react'
import { twoPointReduce, TWO_POINT_INIT } from '../parts/twoPointPin.js'

// registering: 登録・呼び寄せの 2 点指示の間。target は useTargetOnMap()、
// params は usePinRegistrarParams()、send は useOnsiteService() の twoPoint。
// 返り値 { pin, press, reset }。press(purpose) は押せるときだけ送り、返事を返す。
export function useTwoPointPin({ registering, mapId, target, params, send }) {
  const [pin, setPin] = useState(TWO_POINT_INIT)
  const ref = useRef(pin)
  const act = useCallback((action) => {
    const next = twoPointReduce(ref.current, action)
    if (next !== ref.current) {
      ref.current = next
      setPin(next)
    }
    return next
  }, [])
  useEffect(() => {
    act({ type: 'observe', registering, mapId, target, params })
  })
  const press = useCallback(async (purpose) => {
    const index = ref.current.phase === 'second' ? 2 : 1
    const before = ref.current
    const next = act({ type: 'send', index })
    if (next === before) return null
    let res = null
    try {
      res = await send({ purpose, index })
    } catch { /* 送れなかった */ }
    act({ type: 'result', seq: next.seq, res })
    return res
  }, [act, send])
  const reset = useCallback(() => act({ type: 'reset' }), [act])
  return { pin, press, reset }
}
