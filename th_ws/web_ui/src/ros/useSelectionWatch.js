// ros/useSelectionWatch.js — 送ったあと、機体が押した人を選んだかを見張る
// （判定は parts/selectionCheck.js）。
import { useCallback, useEffect, useRef, useState } from 'react'
import { VERIFY_MS, startSelection, stepSelection } from '../parts/selectionCheck.js'

const STEP_MS = 100

// read() は今の候補（stepSelection の sample）。selectable は人を選べる状態の間 true。
// 返り値:
//   verdict  null / 'failed' / 'other'
//   stop()   次に押したとき。見張りと文を消し、このあと start に渡す番号を返す
//   start(番号, sent, prev)  送ったあと。番号が古ければ何もしない
//   dismiss()  文が出ていれば消す（まだ判定の途中なら見張りは続ける）
export function useSelectionWatch(read, selectable) {
  const [verdict, setVerdict] = useState(null)
  const live = useRef({})
  live.current.read = read
  live.current.selectable = selectable
  const timer = useRef(null)
  const gen = useRef(0)
  const shown = useRef(null)

  const show = useCallback((v) => { shown.current = v; setVerdict(v) }, [])
  const stop = useCallback(() => {
    clearInterval(timer.current)
    gen.current += 1
    show(null)
    return gen.current
  }, [show])
  const dismiss = useCallback(() => { if (shown.current) stop() }, [stop])

  const start = useCallback((mine, sent, prev) => {
    if (mine !== gen.current || !live.current.selectable) return
    let s = startSelection(sent, prev)
    const from = performance.now()
    timer.current = setInterval(() => {
      const ms = performance.now() - from
      s = stepSelection(s, live.current.read(), ms)
      show(s.verdict)
      // 文を出した後は、遅れて選ばれたら消せるように見続ける
      if (ms >= VERIFY_MS && !s.verdict) clearInterval(timer.current)
    }, STEP_MS)
  }, [show])

  useEffect(() => { if (!selectable) stop() }, [selectable, stop])
  useEffect(() => () => { clearInterval(timer.current); gen.current += 1 }, [])

  return { verdict, start, stop, dismiss }
}
