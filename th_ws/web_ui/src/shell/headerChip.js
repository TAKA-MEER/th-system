// shell/headerChip.js — 画面がヘッダの状態の札を差し替える口（UIR-F1）。
// 札は機体の状態（mode・state）から決めるのが既定（Header.jsx）。機体の状態に無い表示だけ、
// 画面がここから渡す（S-00 の「再起動中　n 回目」。Spec-webui §3.1・D21）。非常停止・切断は常に優先。
import { createContext, useContext, useEffect } from 'react'

export const HeaderChipContext = createContext(null)

export function useHeaderChip(text) {
  const set = useContext(HeaderChipContext)
  useEffect(() => {
    if (!set) return undefined
    set(text || null)
    return () => set(null)
  }, [set, text])
}
