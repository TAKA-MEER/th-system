// parts/RoutePane.jsx — S-14 の入口で、選んだ経路を大きく見せる地図（Spec-webui §3.7「入口」。D157）。
// 経路を開かずに見る絵なので、機体・スキャンは描かない。地図の画像が無い・まだ届いていない・
// 取れなかったときは、一覧の形（preview_x／preview_y）で経路の線だけを描く。
import { useLayoutEffect, useRef, useState } from 'react'
import { fitPicture } from './mapPicture.js'
import { useMapPicture } from './useMapPicture.js'
import { hasNoPicture, pointsFromXY, routeShape } from './routeList.js'
import { MAP_GO, MAP_PIN, MAP_PIN_EDGE } from './mapColors.js'
import { S14_END, S14_NO_MAP_LINE, S14_START_LABEL } from '../i18n/screens.js'
import './routeList.css'

// 印と名前が枠から出ない余白。下の 1 行（note）があるときは、その分を空ける
const PAD = { x: 28, top: 32, bottom: 32 }
const NOTE_H = 84

function useSize() {
  const ref = useRef(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  useLayoutEffect(() => {
    const el = ref.current
    const read = () => setSize((s) => (s.w === el.clientWidth && s.h === el.clientHeight
      ? s : { w: el.clientWidth, h: el.clientHeight }))
    read()
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, size]
}

// emptyText: 選んでいないときに出す語。preview: /route/preview の返事（この経路のもの。無ければ null）
export default function RoutePane({ route, preview, emptyText }) {
  const [ref, { w, h }] = useSize()
  const noMap = hasNoPicture(route) // 返事を待たずに分かる
  const pic = useMapPicture(route ? preview?.picture : null)
  const full = pointsFromXY(preview?.path_x, preview?.path_y)
  const pts = !route ? [] : (full.length ? full : routeShape(route))
  const view = w > 0 && (pts.length || pic)
    ? fitPicture({ pic, points: pts, w, h, pad: noMap ? { ...PAD, bottom: PAD.bottom + NOTE_H } : PAD }) : null
  const px = view ? pts.map((p) => view.toPx(p.x, p.y)) : []
  const start = px[0]
  const end = px[px.length - 1]
  // 名前は始点と終点の外側（上の点は上・下の点は下）に置き、近くても重ねない
  const startAbove = px.length > 0 && start[1] < end[1]

  return (
    <div className="rmap" ref={ref} data-testid="s14-route-map" data-route-id={route?.id ?? ''} data-mc="entry-map">
      {!route && emptyText && <div className="rmap-empty" data-testid="s14-route-map-empty">{emptyText}</div>}
      {view && (
        <svg viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
          {pic && (
            <image
              href={pic.url} {...view.image} preserveAspectRatio="none"
              style={{ imageRendering: view.pxPerM * pic.resolution > 1 ? 'pixelated' : 'auto' }}
              data-testid="s14-route-map-image"
            />
          )}
          {px.length > 0 && (
            <>
              <polyline
                points={px.map((p) => p.map((v) => v.toFixed(1)).join(',')).join(' ')}
                fill="none" stroke={MAP_GO} strokeWidth="5" strokeLinecap="round" strokeLinejoin="round"
                data-testid="s14-route-map-line"
              />
              <rect x={end[0] - 6} y={end[1] - 6} width="12" height="12" fill={MAP_PIN} stroke={MAP_PIN_EDGE} strokeWidth="1.5" data-testid="s14-route-map-end" />
              <circle cx={start[0]} cy={start[1]} r="7" fill={MAP_PIN_EDGE} stroke={MAP_PIN} strokeWidth="4" data-testid="s14-route-map-start" />
              <text className="rmap-name" x={start[0]} y={start[1] + (startAbove ? -14 : 25)}>{S14_START_LABEL}</text>
              <text className="rmap-name" x={end[0]} y={end[1] + (startAbove ? 25 : -14)}>{S14_END}</text>
            </>
          )}
        </svg>
      )}
      {noMap && <div className="note" data-testid="s14-select-no-map">{S14_NO_MAP_LINE}</div>}
    </div>
  )
}
