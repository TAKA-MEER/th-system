// ros/useStopDistance.js — 自動ブレーキが止める距離（obstacle_limiter の
// obstacle_floor_distance_m。LiDAR の中心から・m）を機体から読む（D137）。
//
// 画面に固定値を持たない。読めていない間は null で、読み直しを続ける。
// 読めたあとも、設定を変えて制御系を起動し直した場合に追従するよう読み直す。
import { useEffect, useState } from 'react'
import { useTunableParams } from './useTunableParams.js'

const NODE = 'obstacle_limiter'
const NAME = 'obstacle_floor_distance_m'
export const RETRY_MS = 2000
export const REFRESH_MS = 10000

export function useStopDistance(ros, enabled = true) {
  const { getTunableParams } = useTunableParams(ros)
  const [floorM, setFloorM] = useState(null)
  useEffect(() => {
    if (!enabled) return undefined
    let alive = true
    let timer = null
    const read = () => {
      getTunableParams(NODE, [NAME])
        .then((v) => (typeof v[NAME] === 'number' && v[NAME] > 0 ? v[NAME] : null))
        .catch(() => null)
        .then((value) => {
          if (!alive) return
          // 一度読めた値は、読み直しの失敗では消さない
          if (value != null) setFloorM(value)
          timer = setTimeout(read, value != null ? REFRESH_MS : RETRY_MS)
        })
    }
    read()
    return () => { alive = false; clearTimeout(timer) }
  }, [getTunableParams, enabled])
  return floorM
}
