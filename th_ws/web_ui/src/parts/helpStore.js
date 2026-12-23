// parts/helpStore.js — いま出ているボタンの説明を 1 つだけ持つ（Spec-webui §3.3.6）。
// 出すのは parts/HelpTip.jsx、描くのと消すのは parts/HelpLayer.jsx。
import { useSyncExternalStore } from 'react'

let current = null // { key, anchorEl, via: 'mouse' | 'touch' }
const listeners = new Set()

function set(next) {
  current = next
  for (const fn of listeners) fn()
}

export function openHelp({ key, anchorEl, via }) {
  set({ key, anchorEl, via })
}

export function closeHelp() {
  if (current) set(null)
}

export function getHelp() {
  return current
}

export function subscribeHelp(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function useHelp() {
  return useSyncExternalStore(subscribeHelp, getHelp, getHelp)
}
