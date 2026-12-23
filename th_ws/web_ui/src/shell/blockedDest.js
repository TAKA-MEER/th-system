// shell/blockedDest.js — 塞がれている間に別の行き先へ出発したことを、帯の時間へ伝える口。
import { createContext, useContext } from 'react'

export const NewDestinationContext = createContext(() => {})

export function useNewDestination() {
  return useContext(NewDestinationContext)
}
