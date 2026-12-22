// shell/targetGhost.js — 見失った対象の「最後に見えた位置」をレーダー（parts/RadarSelect.jsx。
// S-10・S-12・S-20・S-21 で共用）へ渡す文脈。値は { x, y }（機体基準 m）か null。
import { createContext } from 'react'

export const TargetGhostContext = createContext(null)
