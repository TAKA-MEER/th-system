// parts/FollowRadar.jsx — 追従系（S-10・S-12）のレーダー。RadarSelect に、いまの機体基準へ
// 直した LiDAR の点と、近い物の示し方（黄の点・機体の縁の点滅。Spec-webui §3.5・D148）を渡す。
//
// 近い物の段・点滅の決まりは機体のまわりの図と同じ物を使う（parts/nearEdge.js・useNearEdge.js）。
// 受信のたびの描き直しを画面全体に広げないよう、購読はここに閉じる。
import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useScan } from '../ros/useScan.js'
import { useScanNow } from '../ros/useScanNow.js'
import { useStopDistance } from '../ros/useStopDistance.js'
import { useWheelSpeeds } from '../ros/useWheelSpeeds.js'
import { useOdomTwist } from '../ros/useOdomTwist.js'
import { FollowHoldContext } from '../shell/followHold.js'
import { ROT_EPS } from './surroundGeom.js'
import { isMoving, outlineDistance, pointFill, stopFromEdge } from './nearEdge.js'
import { useNear, useReducedMotion } from './useNearEdge.js'
import { MAP_NEAR } from './mapColors.js'
import { samePoints } from './scanNow.js'
import RadarSelect from './RadarSelect.jsx'

const NONE = []

// 点がほぼ動いていなければ前の配列を返す（止まっている間の姿勢の受信で点を描き直さない）
function useSettled(points) {
  const ref = useRef(NONE)
  const next = points ?? NONE
  if (!samePoints(ref.current, next)) ref.current = next
  return ref.current
}

// 速さは 1 秒に何度も届くので、動いているかどうかが変わったときだけ知らせる
function MovingProbe({ ros, onChange }) {
  const { measured } = useWheelSpeeds(ros)
  const twist = useOdomTwist(ros)
  const moving = isMoving(measured[measured.length - 1], twist?.wz, ROT_EPS)
  useEffect(() => { onChange(moving) }, [moving, onChange])
  return null
}

export default function FollowRadar({ ros, touched = false, ...radar }) {
  const scan = useScan(ros)
  const hold = useContext(FollowHoldContext)
  const points = useSettled(useScanNow(scan, ros))
  // 機体を止めている物の点（物で止まっている間だけ。離れていても黄）
  const blocking = useSettled(useScanNow(hold, ros))
  const stopM = stopFromEdge(useStopDistance(ros))
  const [moving, setMoving] = useState(false)
  const reduced = useReducedMotion()

  const measured = useMemo(() => (blocking.length ? [...points, ...blocking] : points), [points, blocking])
  const { near, stage, bump, fresh } = useNear(scan, measured, stopM, blocking)
  // 止まっていてスティックにも触れていない間・物で止まっている間・動きを減らす設定では点いたまま
  const steady = reduced || blocking.length > 0 || (!moving && !touched)

  const [farPoints, nearPoints] = useMemo(() => {
    const isNear = (p) => fresh && pointFill(outlineDistance(p.x, p.y), stopM) === MAP_NEAR
    return [points.filter((p) => !isNear(p)), [...points.filter(isNear), ...blocking]]
  }, [points, blocking, stopM, fresh])

  return (
    <>
      <MovingProbe ros={ros} onChange={setMoving} />
      <RadarSelect {...radar} scanPoints={farPoints} nearPoints={nearPoints} nearEdge={{ near, stage, bump, steady }} />
    </>
  )
}
