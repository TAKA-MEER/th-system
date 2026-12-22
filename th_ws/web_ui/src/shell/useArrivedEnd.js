// shell/useArrivedEnd.js — 経路の端に着いた案内（状態の帯の route_end）がどちらの端かを持つ（D130）。
import { useEffect, useState } from 'react'
import { useRouteStatus } from '../ros/useRouteStatus.js'

// 案内を出している間は、次の再生で arrived が下りても語を変えない。
export function useArrivedEnd(ros, guideKey) {
  const status = useRouteStatus(ros)
  const [end, setEnd] = useState('')
  const arrived = status?.arrived === true
  const value = status?.arrived_end ?? ''
  useEffect(() => {
    if (arrived) setEnd(value)
    else if (guideKey !== 'route_end') setEnd('')
  }, [arrived, value, guideKey])
  return end
}
