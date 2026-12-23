// shell/guideBand.js — 画面が「手順の案内」を状態の帯に出す口（Spec-webui §3.3.6。D140）。
// 出すのは試験準備（S-20）だけ。帯は shell/StateBand.jsx、緑の枠は parts/GuideFrames.jsx が描く。
import { createContext, useContext, useEffect, useRef } from 'react'

export const GuideBandContext = createContext(null)

// view: screens/prepGuideView.js の戻り値か null。onStep(n)・onAct() は最新のものを呼ぶ
export function useGuideBand(view, { onStep, onAct }) {
  const set = useContext(GuideBandContext)
  const handlers = useRef(null)
  handlers.current = { onStep, onAct }
  const signature = view ? JSON.stringify(view) : null
  useEffect(() => {
    set?.(signature ? {
      ...JSON.parse(signature),
      onStep: (n) => handlers.current.onStep(n),
      onAct: () => handlers.current.onAct(),
    } : null)
  }, [set, signature])
  useEffect(() => () => set?.(null), [set])
}
