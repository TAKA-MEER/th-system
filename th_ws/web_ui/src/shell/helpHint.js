// shell/helpHint.js — 「？」を押したときに状態の帯へ出す一言の頼み口（Spec-webui §3.3.6）。
// AppShell が用意し、parts/HelpButton.jsx が呼ぶ。
import { createContext } from 'react'

export const HelpHintContext = createContext(() => {})
