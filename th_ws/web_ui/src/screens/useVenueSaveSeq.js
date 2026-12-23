// screens/useVenueSaveSeq.js — 会場地図を保存できた回数（手順の案内の「保存」の ✓。D140）。
// 押しただけ・受け付けただけでは数えない。保存済みから保存し直したときは画面の状態が変わらないので、
// 機体が保存のあとに出す /map_session/status の 1 通で見る（isVenueSaveAck）。
import { useCallback, useEffect, useRef, useState } from 'react'
import { dispatchEffect } from '../shell/effectDispatch.js'
import { isVenueSaveAck } from './prepGuideView.js'

export function useVenueSaveSeq({ mapSession, effect }) {
  const [seq, setSeq] = useState(0)
  const latest = useRef(mapSession)
  latest.current = mapSession
  const waiting = useRef(null) // { before } 保存の応答を待っている間だけ

  useEffect(() => {
    if (!waiting.current || !isVenueSaveAck(waiting.current.before, mapSession)) return
    waiting.current = null
    setSeq((n) => n + 1)
  }, [mapSession])

  useEffect(() => {
    if (effect?.name === 'guide' && dispatchEffect(effect).key === 'venue_save_failed') waiting.current = null
  }, [effect])

  const pressed = useCallback(() => { waiting.current = { before: latest.current } }, [])
  const rejected = useCallback(() => { waiting.current = null }, [])
  return { seq, pressed, rejected }
}
