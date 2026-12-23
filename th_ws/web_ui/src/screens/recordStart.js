// screens/recordStart.js — 教示の記録を始めた所の印（S-12・S-13。Spec-webui.md §6.1・D146）。
// OnsiteMap の routeEnds に渡す。記録の点が 1 つも無い間は null（印を出さない）。
//
// /route/preview は、次の点が届くまで前の記録の線を持ち続ける（useRoutePreview.js）。
// 機体が数えた点数（/route/status の points）が 0 なら、残っている線は前の記録のもの。
import { S14_START_LABEL } from '../i18n/screens.js'

export function recordStart(preview, status) {
  const first = preview?.[0]
  if (!first || status?.points === 0) return null
  return { start: { x: first.x, y: first.y }, startLabel: S14_START_LABEL }
}
