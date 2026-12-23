// parts/RobotMark.jsx — 機体の印（SVG）。形と色は robotMark.js。
// 原点に、+x を前にして描く。half は四角の半辺（この g の座標の長さ）。
// footprintTestId は実寸の四角（縁まで含む）、headTestId は白い三角に付く。
import { robotMark, headPath } from './robotMark.js'

// 機体だけの絵（始業点検）。上が前。図の中に置くなら RobotMark を使う。
export function RobotPict({ size = 60 }) {
  return (
    <svg viewBox="-30 -30 60 60" width={size} height={size} aria-hidden="true" data-testid="robot-pict">
      <g transform="rotate(-90)"><RobotMark half={24} /></g>
    </svg>
  )
}

export default function RobotMark({ half, minHead, footprintTestId, headTestId }) {
  const { head, layers } = robotMark(half, minHead)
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
