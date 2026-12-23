// parts/MapPeople.jsx — 地図の上の人（D155。Spec-webui §6.1「人の候補」）。
// 地図の回転の外側に、画面の px で描く。印の形はレーダーと同じ（PersonMark.jsx）。
// 押した判定は OnsiteMap がまとめて行う（ドラッグ・ピンチと見分けるため）。キーボードだけここで受ける。
import { PersonMark, PersonEdgeMark } from './PersonMark.jsx'
import { PERSON_SCALE, PERSON_HIT_R, PERSON_LABEL_PX } from './mapPeople.js'
import { PERSON_R } from './personSize.js'
import { MAP_PIN, MAP_PIN_EDGE } from './mapColors.js'
import { RADAR_SELECTED } from '../i18n/screens.js'

const HIT = PERSON_HIT_R / PERSON_SCALE

// placed: mapPeople.js の layoutPeople()。ghost: 見失った所（px）か null。
// label: labelSpot()。onSelect が無ければ見せるだけ
export default function MapPeople({ placed, ghost, label, onSelect, testId }) {
  // 選んだ人を最後に描く（重なっても見える）
  const order = [...placed].sort((a, b) => Number(a.selected) - Number(b.selected))
  return (
    <>
      {ghost ? (
        <circle
          className="rv-ghost" cx={ghost[0]} cy={ghost[1]} r={PERSON_R * PERSON_SCALE}
          data-testid={`${testId}-map-ghost`}
        />
      ) : null}
      {order.map((p) => (
        <g
          key={p.key}
          className={`rv-cand${p.edge ? ' rv-edge' : ''}${p.selected ? ' sel' : ''}`}
          transform={`translate(${p.x} ${p.y})`}
          data-testid={onSelect ? `${testId}-map-person-${p.key}` : `${testId}-map-person`}
          data-outside={p.edge ? 'true' : undefined}
          {...(onSelect ? {
            role: 'button',
            tabIndex: 0,
            'aria-label': `${RADAR_SELECTED} ${p.number}`,
            'aria-pressed': p.selected,
            onKeyDown: (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                onSelect(p.person)
              }
            },
          } : { pointerEvents: 'none' })}
        >
          <g transform={`scale(${PERSON_SCALE})`}>
            {p.edge ? (
              <PersonEdgeMark number={p.number} deg={p.edge.deg} numAt={p.edge.numAt} hitR={HIT} />
            ) : (
              <>
                <circle className="rv-hit" r={HIT} />
                <PersonMark number={p.number} selected={p.selected} />
              </>
            )}
          </g>
          {p.selected && label ? (
            <text
              className="map-person-label" x={label.x} y={label.y} textAnchor={label.anchor} fontSize={PERSON_LABEL_PX}
              fill={MAP_PIN} stroke={MAP_PIN_EDGE} data-side={label.side} data-testid={`${testId}-map-person-label`}
            >
              {RADAR_SELECTED}
            </text>
          ) : null}
        </g>
      ))}
    </>
  )
}
