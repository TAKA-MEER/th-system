// shell/useTargetMemory.js — 見失いの記憶（targetMemory.js）を、/person/targets と /odom につなぐ。
// シェルに置くので、画面を移っても（同じモードの間は）覚えている。
import { useCallback, useEffect, useRef, useState } from 'react'
import { usePersonTargets } from '../ros/usePersonTargets.js'
import { useOdomListener } from '../ros/useOdomPose.js'
import {
  EMPTY_TARGET_MEMORY, stepTargetMemory, stepOdom, ghostPosition,
} from './targetMemory.js'

// 途絶は受信が無くても分かるように、時計でも見直す
const TICK_MS = 200

export function useTargetMemory(ros, mode) {
  const targets = usePersonTargets(ros)
  const odomRef = useRef(null)
  const memoryRef = useRef(EMPTY_TARGET_MEMORY)
  const [memory, setMemory] = useState(EMPTY_TARGET_MEMORY)
  const [ghost, setGhost] = useState(null)

  const refreshGhost = useCallback(() => {
    const g = ghostPosition(memoryRef.current, odomRef.current, Date.now())
    setGhost((prev) => (prev?.x === g?.x && prev?.y === g?.y ? prev : g))
  }, [])

  useOdomListener(ros, useCallback((pose) => {
    odomRef.current = stepOdom(odomRef.current, pose, Date.now())
    // 丸を出している間だけ描き直す（/odom の速さで画面全体を描き直さない）
    if (memoryRef.current.lost) refreshGhost()
  }, [refreshGhost]))

  useEffect(() => {
    const next = stepTargetMemory(memoryRef.current, {
      mode, targets, odom: odomRef.current, nowMs: Date.now(),
    })
    memoryRef.current = next
    setMemory(next)
    refreshGhost()
  }, [mode, targets, refreshGhost])

  useEffect(() => {
    if (!memory.lost) return undefined
    const t = setInterval(refreshGhost, TICK_MS)
    return () => clearInterval(t)
  }, [memory.lost, refreshGhost])

  return { lost: memory.lost, ghost }
}
