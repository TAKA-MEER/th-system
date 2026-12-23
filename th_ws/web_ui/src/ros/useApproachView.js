// ros/useApproachView.js — 人を選ぶ間、始めに一度だけ機体のまわりへ寄せる
// （parts/personView.js）。見え方（manual・follow）は OnsiteMap が持つものを受け取る。
import { useEffect, useRef } from 'react'
import { stepApproach, APPROACH_INIT } from '../parts/personView.js'

export function useApproachView({ active, robot, frame, manual, follow, mapKey, setManual, setFollow }) {
  const ref = useRef(APPROACH_INIT)
  useEffect(() => {
    const { state, set } = stepApproach(ref.current, { active, robot, frame, manual, follow, mapKey })
    ref.current = state
    if (set) {
      setManual(set.manual)
      setFollow(set.follow)
    }
  })
}
