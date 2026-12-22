// parts/RouteArrows.jsx — 地図の経路に出す、進む向きの矢印（Spec-webui §3.7。D130）。
// 地図の回転グループの中に置くので、回した地図でも経路に沿う。大きさと間隔は
// 画面上の長さで固定する（displayK＝viewBox の 1 単位が何 CSS px か）。
import { MAP_GO } from './mapColors.js'
import { routeArrowPlacements } from './routeArrowPlacements.js'

const SPACING_PX = 90
const HALF_PX = 10

export default function RouteArrows({ points, displayK = 1, testId }) {
  const k = displayK > 0 ? displayK : 1
  const marks = routeArrowPlacements(points, SPACING_PX / k, HALF_PX / k)
  return (
    <g data-testid={`${testId}-map-arrows`} pointerEvents="none">
      {/* 白抜きの三角（見本 replay-direction.png）。印の番号がそのまま並び順 */}
      {marks.map((m, i) => (
        <path
          key={i}
          data-testid={`${testId}-map-arrow`}
          data-deg={m.deg.toFixed(1)}
          transform={`translate(${m.x} ${m.y}) rotate(${m.deg}) scale(${1 / k})`}
          d="M8 0 L-6 -8 L-6 8 Z"
          fill="#ffffff"
          stroke={MAP_GO}
          strokeWidth={2.5}
          strokeLinejoin="round"
        />
      ))}
    </g>
  )
}
