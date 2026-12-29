// parts/PersonDetectToggle.jsx — 人検出 切│入（Spec-webui §3.5・D9/D35/D96）。
//
// 左上の操作バーに置く（試験準備・試験で同じ場所）。
// 状態の正本は機体（tracker_enabled）。ここは表示と要求だけを持つ。
import HelpTip from './HelpTip.jsx'
import OnOffSwitch from './OnOffSwitch.jsx'
import { TRACKER_CAP } from '../i18n/screens.js'

export default function PersonDetectToggle({
  enabled = false,
  canToggle = true,
  onToggle,
  testId = 'person-detect',
}) {
  // D106: 操作バーの直の子として「語」と「切│入」を並べる（モックアップの .opbar .cap ＋ .sw）
  return (
    <>
      <span className="cap tracker-cap">{TRACKER_CAP}</span>
      <HelpTip helpKey="tracker" flat>
        <OnOffSwitch value={!!enabled} disabled={!canToggle} onChange={onToggle} label={TRACKER_CAP} testId={testId} />
      </HelpTip>
    </>
  )
}
