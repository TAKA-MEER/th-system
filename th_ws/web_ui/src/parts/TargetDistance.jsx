// parts/TargetDistance.jsx — 右列 ①「対象まで」（追従系の S-10・S-12。Spec-webui §3.4）。
// 機体からの直線距離（候補は base_link 相対）。届かない値は作らず、未選択なら「対象を選んでいません」。
import HelpTip from './HelpTip.jsx'
import { S10_DISTANCE_LABEL, S10_NO_TARGET, S10_DIST } from '../i18n/screens.js'

export default function TargetDistance({ prefix, target }) {
  const dist = target ? Math.hypot(target.x ?? 0, target.y ?? 0) : null
  return (
    <HelpTip helpKey="s10-distance">
      <span className="s10-where" data-testid={`${prefix}-distance`}>
        {dist != null && Number.isFinite(dist) ? (
          <>
            <span>{S10_DISTANCE_LABEL}</span>
            <b data-testid={`${prefix}-distance-value`}>{S10_DIST(dist)}</b>
          </>
        ) : (
          <span className="warn" data-testid={`${prefix}-no-target`}>{S10_NO_TARGET}</span>
        )}
      </span>
    </HelpTip>
  )
}
