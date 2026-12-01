// shell/screenFrozen.js — 非常停止の間（mode が ESTOP・CARRY）は画面を切り替えずに残す（D107。
// screens/screenRouting.js の holdRouteForEstop）。以前は画面ごと外れて、スティックの送出も
// アンマウントで止まっていた。残すようになったので、本文は inert にし（AppShell）、
// 走行の指令を出す部品（parts/JogConsole.jsx）はこの文脈で無効にして、その場で 0 を送って止める。
import { createContext, useContext } from 'react'

export const ScreenFrozenContext = createContext(false)

export function useScreenFrozen() {
  return useContext(ScreenFrozenContext)
}
