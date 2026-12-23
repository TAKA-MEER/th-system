// shell/helpHint.js — 「？」を押したときに状態の帯へ出す一言の頼み口（Spec-webui §3.3.6）。
// AppShell が用意し、parts/HelpButton.jsx が呼ぶ。
import { createContext } from 'react'

// { show(): 出す, aside: 帯に入らないときに「？」のそばへ出す文（無ければ null） }
export const HelpHintContext = createContext({ show: () => {}, aside: null })
