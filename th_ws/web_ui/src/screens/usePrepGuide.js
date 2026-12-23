// screens/usePrepGuide.js — 試験準備の手順の案内の状態と localStorage を持つフック（D140）。
// 判定は prepGuide.js の純関数だけを使う。
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  advancePrepGuide,
  derivePrepGuide,
  goToPrepGuideStep,
  readPrepGuide,
  serializePrepGuide,
  startPrepGuide,
  stopPrepGuide,
  updatePrepGuide,
  writePrepGuide,
} from './prepGuide.js'

export function usePrepGuide(input = {}) {
  const [rawState, setRawState] = useState(() => readPrepGuide())
  const inputRef = useRef(input)
  inputRef.current = input

  const state = useMemo(() => updatePrepGuide(rawState, input), [
    rawState,
    input?.showMap,
    input?.pins,
    input?.pinsReceived,
    input?.unsaved,
    input?.returning,
    input?.saved,
    input?.saveSeq,
    input?.orderSent,
    input?.orderSeq,
  ])

  useEffect(() => {
    if (state !== rawState) setRawState(state)
  }, [state, rawState])

  const persisted = JSON.stringify(serializePrepGuide(state))
  useEffect(() => {
    writePrepGuide(state)
    // persisted が同じなら書く内容も同じ。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [persisted])

  const apply = (fn) => {
    setRawState((prev) => fn(updatePrepGuide(prev, inputRef.current), inputRef.current))
  }

  return {
    guide: derivePrepGuide(state, input),
    start: () => apply(startPrepGuide),
    stop: () => apply(stopPrepGuide),
    goTo: (n) => apply((s, inp) => goToPrepGuideStep(s, inp, n)),
    advance: () => apply(advancePrepGuide),
  }
}
