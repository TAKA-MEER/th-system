// parts/PlacePinMark.jsx — 仮のピン（D152。見本 docs/plan/spec/img/map-place.html の右）。
// 原点がピンの中心、1 単位が画面の 1 px の座標で描く。
import { MAP_PIN, MAP_PIN_EDGE, MAP_PLACE, MAP_WARN } from './mapColors.js'
import { PLACE_HANDLE_R } from './placeHandle.js'

const R = 14

// deg = 印の向き（null は向きがまだ決まっていない。三角の無い四角にする）、upright = 画面で正立させる角度、half = 実寸の機体の半辺、
// handle = 丸の位置（null なら出さない）、number = 登録したらなる番号（待機場所は null）
export default function PlacePinMark({ kind, deg, upright, half, near, handle, number, testId }) {
  // 地図を縮めて点線の機体がピンに隠れるときも、壁に近いことが分かるように縁を黄にする
  const rot = `rotate(${deg ?? upright})`
  const edge = near && half < R + 4 ? MAP_WARN : MAP_PIN_EDGE
  return (
    <>
      <rect
        x={-half} y={-half} width={2 * half} height={2 * half} transform={rot}
        fill={near ? MAP_WARN : MAP_PIN_EDGE} fillOpacity={0.75}
        stroke={MAP_PIN} strokeWidth={2} strokeDasharray="6 4"
        data-near={near ? 'true' : 'false'} data-testid={`${testId}-robot`}
      />
      {handle ? (
        <>
          <path d={`M0 0L${handle[0]} ${handle[1]}`} stroke={MAP_PIN_EDGE} strokeWidth={8} />
          <path d={`M0 0L${handle[0]} ${handle[1]}`} stroke={MAP_PLACE} strokeWidth={4} />
        </>
      ) : null}
      <g transform={rot} fill={MAP_PLACE} stroke={edge} strokeWidth={2} strokeLinejoin="round" data-testid={`${testId}-shape`}>
        {kind === 'HOME' && deg != null ? (
          <path d={`M${R + 8} 0 L${R - 2} ${-R} H${-R} V${R} H${R - 2} Z`} />
        ) : (
          <>
            {deg != null ? <path d={`M${R - 1} ${-R + 5} L${R + 11} 0 L${R - 1} ${R - 5} Z`} /> : null}
            <rect x={-R} y={-R} width={2 * R} height={2 * R} rx={4} />
          </>
        )}
      </g>
      {number != null ? (
        <text
          y={5.5} transform={`rotate(${upright})`} textAnchor="middle" fontSize="16" fontWeight="700"
          fill={MAP_PIN_EDGE} data-testid={`${testId}-number`}
        >
          {number}
        </text>
      ) : null}
      {handle ? (
        <g transform={`translate(${handle.join(' ')}) rotate(${upright})`} data-testid={`${testId}-handle`}>
          <circle r={PLACE_HANDLE_R} fill={MAP_PIN_EDGE} stroke={MAP_PLACE} strokeWidth={4} />
          <path
            d="M-10 5A10 10 0 1 1 8 5M13 -1L8 6L1 2"
            fill="none" stroke={MAP_PLACE} strokeWidth={3} strokeLinecap="round" strokeLinejoin="round"
          />
        </g>
      ) : null}
    </>
  )
}
