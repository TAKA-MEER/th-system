// parts/PersonMark.jsx — 人の候補の印（番号の丸と、範囲の外を指す三角）。レーダー
// （RadarSelect.jsx）と地図（MapPeople.jsx）で同じ見た目にするための部品。
// 色は theme.css の .rv-cand（選んだ人は .sel で反転）が決めるので、その g の中に置く。
// 原点が人の位置で、1 単位はレーダーの viewBox の 1。
import { MAP_PIN } from './mapColors.js'
import { PERSON_R } from './personSize.js'

export function PersonMark({ number, selected }) {
  return (
    <>
      <circle r={10} />
      {selected && <circle r={PERSON_R} fill="none" stroke={MAP_PIN} strokeWidth="2.5" />}
      <text y={4} textAnchor="middle" className="rv-num">{number}</text>
    </>
  )
}

// deg: 三角の向き（右が 0）。番号は回さず、numAt（三角の中心から）に置く。hitR: 押せる円の半径
export function PersonEdgeMark({ number, deg, numAt, hitR = 15 }) {
  return (
    <>
      <g transform={`rotate(${deg})`}>
        <circle className="rv-hit" r={hitR} fill="transparent" stroke="none" />
        <polygon className="rv-tri" points="11,0 -7,-9 -7,9" strokeLinejoin="round" />
      </g>
      <text x={numAt[0]} y={numAt[1] + 4} textAnchor="middle" className="rv-num">{number}</text>
    </>
  )
}
