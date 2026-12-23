// ros/useScanNow.js — 点を「いまの機体基準」にする（parts/scanNow.js）。
// scan は useScan() の LaserScan か useFollowHold() の返り値。返り値は [{x, y}] か null。
import { useRef } from 'react'
import { useOdomPose } from './useOdomPose.js'
import { stepScanNow, SCAN_NOW_INIT } from '../parts/scanNow.js'

export function useScanNow(scan, ros) {
  const pose = useOdomPose(ros)
  const ref = useRef({ scan: undefined, pose: undefined, state: SCAN_NOW_INIT })
  // 同じ入力の描き直しでは同じ配列を返す
  if (ref.current.scan !== scan || ref.current.pose !== pose) {
    ref.current = { scan, pose, state: stepScanNow(ref.current.state, scan, pose) }
  }
  return ref.current.state.points
}
