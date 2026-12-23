// parts/RouteRow.jsx — 経路の一覧の行の中身（Spec-webui §3.6「経路の一覧の行」。D157）。
// 形の小さな絵（始点の印つき）・名前・記録した日時・長さ。S-12・S-13・S-14 で共通。
// 行そのもの（押したときの動き・選んだときの色）は使う側が持つ。
import { routeDisplayName } from './routeDisplayName.js'
import { THUMB, hasNoPicture, routeDateText, routeShape, thumbPoints } from './routeList.js'
import { MAP_GO, MAP_PIN, MAP_PIN_EDGE } from './mapColors.js'
import { ROUTE_LEN, S14_NO_MAP_TAG } from '../i18n/screens.js'
import './routeList.css'

function RouteThumb({ route }) {
  const pts = thumbPoints(routeShape(route))
  return (
    <svg className="rr-thumb" width={THUMB.w} height={THUMB.h} viewBox={`0 0 ${THUMB.w} ${THUMB.h}`} aria-hidden="true" data-testid="route-thumb">
      {pts.length > 0 && (
        <>
          <polyline
            points={pts.map((p) => p.map((v) => v.toFixed(1)).join(',')).join(' ')}
            fill="none" stroke={MAP_GO} strokeWidth="4" strokeLinecap="round" strokeLinejoin="round"
          />
          <circle cx={pts[0][0]} cy={pts[0][1]} r="5.5" fill={MAP_PIN_EDGE} stroke={MAP_PIN} strokeWidth="3" />
        </>
      )}
    </svg>
  )
}

export default function RouteRow({ route }) {
  const date = routeDateText(route)
  const length = Number(route.length_m)
  return (
    <>
      <RouteThumb route={route} />
      <span className="rr-text">
        <span className="rr-name">
          <b>{routeDisplayName(route)}</b>
          {/* 印は名前の行の右端。2 行目だと、年の付いた日時の後ろで切れる */}
          {hasNoPicture(route) && <span className="rr-tag" data-testid="route-no-map">{S14_NO_MAP_TAG}</span>}
        </span>
        <span className="rr-meta">
          {date && <span data-testid="route-date">{date}</span>}
          {route.length_m != null && Number.isFinite(length) && <span>{ROUTE_LEN(length)}</span>}
        </span>
      </span>
    </>
  )
}
