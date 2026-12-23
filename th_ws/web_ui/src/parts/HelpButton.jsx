// parts/HelpButton.jsx — 操作バーの右端の「？」（Spec-webui §3.3.6・§3.3.7。D142）。
// onHelp が無ければ、状態の帯に長押しのことを数秒出す。帯が機体からの知らせで一杯なら、ここのそばに出す。
// helpActive は手順の案内の間（× になる）。
import { useContext } from 'react'
import { HelpHintContext } from '../shell/helpHint.js'

export default function HelpButton({ onHelp, helpActive = false }) {
  const { show, aside } = useContext(HelpHintContext)
  return (
    <>
    {aside && !onHelp && <span className="help-aside" role="status" data-testid="help-aside">{aside}</span>}
    <button
      type="button"
      className="help-q"
      data-testid="help-q"
      aria-label="使い方"
      aria-pressed={helpActive}
      onClick={onHelp ?? show}
    >
      {helpActive ? '×' : '？'}
    </button>
    </>
  )
}
