// parts/RobotMark.jsx — 機体の印（SVG）。形と色は robotMark.js。
// 原点に、+x を前にして描く。half は四角の半辺（この g の座標の長さ）。
// footprintTestId は実寸の四角（縁まで含む）、headTestId は白い三角に付く。
import { robotMark, headPath } from './robotMark.js'

export default function RobotMark({ half, footprintTestId, headTestId }) {
  const { head, layers } = robotMark(half)
  const d = headPath(head)
  const outer = layers.findIndex((l) => l.kind === 'box')
  return layers.map((l, i) => (l.kind === 'box' ? (
    <rect
      key={i} x={-l.half} y={-l.half} width={2 * l.half} height={2 * l.half} rx={l.rx} fill={l.fill}
      data-testid={i === outer ? footprintTestId : undefined}
    />
  ) : (
    <path
      key={i} d={d} fill={l.fill}
      stroke={l.grow > 0 ? l.fill : undefined} strokeWidth={l.grow > 0 ? 2 * l.grow : undefined} strokeLinejoin="round"
      data-testid={i === layers.length - 1 ? headTestId : undefined}
    />
  )))
}
