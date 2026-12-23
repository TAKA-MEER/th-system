// ros/usePeopleOnMap.js — 人の候補と対象を地図の座標にする（D155）。
// 置き方は点群（ros/useScanOnMap.js）と同じ。知らせが止まったら人を消す。
import { useCallback, useEffect, useRef, useState } from 'react'
import { addPose, stepPlace, SCAN_PLACE_INIT } from '../parts/scanPose.js'
import {
  PERSON_STALE_MS, placeCandidates, resolveTap, verifySelection, usablePose,
} from '../parts/personPlace.js'
import { baseToWorld } from '../mapGeometry.js'

// msg を受け取ってから PERSON_STALE_MS たったら true
function useStale(msg) {
  const atRef = useRef({ msg: null, at: null })
  if (msg && atRef.current.msg !== msg) atRef.current = { msg, at: performance.now() }
  const [, setTick] = useState(0)
  useEffect(() => {
    const t = setTimeout(() => setTick((n) => n + 1), PERSON_STALE_MS + 20)
    return () => clearTimeout(t)
  }, [msg])
  const at = atRef.current.at
  return { atRef, stale: at == null || performance.now() - at > PERSON_STALE_MS }
}

function usePlaced(msg, pose, place) {
  const bufRef = useRef([])
  const stateRef = useRef(SCAN_PLACE_INIT)
  bufRef.current = addPose(bufRef.current, pose)
  stateRef.current = stepPlace(stateRef.current, msg, bufRef.current, place)
  const { atRef, stale } = useStale(msg)
  const reason = stale ? 'no_data' : !usablePose(pose) ? 'no_pose'
    : !stateRef.current.shown ? 'pose_unmatched' : null
  return { placed: reason ? null : stateRef.current.shown.points, reason, bufRef, atRef }
}

// targets は usePersonTargets()、pose は useRoutePose()。
// 返り値 { people, reason, resolve, verify }。people が null のとき reason は
// 'no_data' / 'no_pose' / 'pose_unmatched'。
export function usePeopleOnMap(targets, pose) {
  const { placed, reason, bufRef, atRef } = usePlaced(targets, pose, placeCandidates)
  const latestRef = useRef(null)
  latestRef.current = { targets, pose }
  // 押した時点の最新を読む（描いたときの値を持ち続けない）
  const resolve = useCallback((person) => resolveTap({
    person,
    latest: latestRef.current.targets,
    ageMs: atRef.current.at == null ? null : performance.now() - atRef.current.at,
    buf: bufRef.current,
    pose: latestRef.current.pose,
  }), [atRef, bufRef])
  const verify = useCallback((sent) => verifySelection({
    sent, latest: latestRef.current.targets, buf: bufRef.current, pose: latestRef.current.pose,
  }), [bufRef])
  return { people: placed, reason, resolve, verify }
}

const placeStatus = (status, pose) => {
  const [x, y] = baseToWorld(status.position.x, status.position.y, pose)
  return { x, y }
}

// status は usePersonStatus()。2 点指示が使う対象（機体の pin_registrar が②で読むのと
// 同じ知らせ）。{ lost, disabled, pos（地図の座標か null）, confidence }
export function useTargetOnMap(status, pose) {
  const { placed, reason } = usePlaced(status, pose, placeStatus)
  return {
    // 知らせが止まったのも見失い（古い位置で②を押させない）
    lost: status.is_lost !== false || reason === 'no_data',
    disabled: status.lost_reason === 'disabled',
    pos: placed,
    confidence: status.confidence,
  }
}
