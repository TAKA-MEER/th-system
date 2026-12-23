// ros/useScanOnMap.js — LiDAR の点を地図の座標にする（S-14・S-20・S-21 で共用。D144）。
// scan は useScan() の LaserScan、pose は useRoutePose() / useOdomPose() の
// { x, y, yaw, t, frame? }。返り値は [{x, y, from}] か null。
import { useRef } from 'react'
import { addPose, stepScanPlace, SCAN_PLACE_INIT } from '../parts/scanPose.js'

export function useScanOnMap(scan, pose) {
  const bufRef = useRef([])
  const placeRef = useRef(SCAN_PLACE_INIT)
  // 描くたびに呼ぶ。同じ位置・同じ点をもう一度入れても結果は変わらない
  bufRef.current = addPose(bufRef.current, pose)
  placeRef.current = stepScanPlace(placeRef.current, scan, bufRef.current)
  return pose ? (placeRef.current.shown?.points ?? null) : null
}
