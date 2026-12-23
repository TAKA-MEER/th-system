// parts/VenueMapCard.jsx — 会場地図の入口（S-20 の入口・S-21 の「会場地図を開く」）の中身
// （Spec-webui §3.10・§3.11。D159）。左に保存した会場地図の小さな絵（ピンつき。向きは保存した
// 表示の向き）、右に「前回の会場地図」「12/21 11:30 に保存　ピン 6 件」と、呼び出し側の語・ボタン。
// 絵や日時が無い古い地図では、その所を出さない。
import { quatToYaw, panelOrderOf, yawToSvgDeg } from '../mapGeometry.js'
import { fitPicture, hasPicture } from './mapPicture.js'
import { useMapPicture } from './useMapPicture.js'
import { dateText } from './routeList.js'
import { MAP_PIN, MAP_PIN_EDGE } from './mapColors.js'
import { S20_PIN_COUNT, VENUE_PREV, VENUE_SAVED_AT } from '../i18n/screens.js'
import './routeList.css'

const W = 350
const H = 240
const PAD = { x: 18, top: 18, bottom: 18 }

function VenueMap({ info, pins }) {
  const pic = useMapPicture(info.picture)
  const rotDeg = Number(info.view_rotation_deg) || 0
  const at = (pin) => ({ x: pin.pose?.position?.x ?? 0, y: pin.pose?.position?.y ?? 0 })
  const view = pic && fitPicture({ pic, points: pins.map(at), rotDeg, w: W, h: H, pad: PAD })
  return (
    <svg className="vm-map" width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden="true" data-testid="venue-map">
      {view && (
        <image
          href={pic.url} {...view.image} preserveAspectRatio="none"
          style={{ imageRendering: view.pxPerM * pic.resolution > 1 ? 'pixelated' : 'auto' }}
          data-testid="venue-map-image"
        />
      )}
      {view && pins.map((pin) => {
        const p = at(pin)
        const home = pin.kind === 'HOME'
        const deg = yawToSvgDeg(pin.pose?.orientation ? quatToYaw(pin.pose.orientation) : 0) + rotDeg
        return (
          <g key={pin.id} transform={`translate(${view.toPx(p.x, p.y).join(' ')})`} data-testid={`venue-map-pin-${pin.id}`}>
            {/* 形は地図のピンと同じ（待機場所＝向きの方へ尖った家形・地点＝番号） */}
            {home
              ? <path transform={`rotate(${deg})`} d="M14 0L8 -9H-9V9H8Z" fill={MAP_PIN} stroke={MAP_PIN_EDGE} strokeWidth="1.5" strokeLinejoin="round" />
              : (
                <>
                  <rect x="-9" y="-9" width="18" height="18" rx="3" fill={MAP_PIN} stroke={MAP_PIN_EDGE} strokeWidth="1.5" />
                  <text y="5" textAnchor="middle" fontSize="14" fontWeight="800" fill={MAP_PIN_EDGE}>{panelOrderOf(pins, pin.id)}</text>
                </>
              )}
          </g>
        )
      })}
    </svg>
  )
}

// info: /map_session/venue_map（届いていなければ null）。pins・pinsMapId: /onsite/pins の一覧と map_instance_id
export default function VenueMapCard({ info, pins, pinsMapId, children }) {
  const shown = info?.exists === true
  // 別の地図に付いたピンは描かない（機体の pin_count も同じ条件で数える）
  const samePins = shown && !!info.instance_id && pinsMapId === info.instance_id
  // 絵を開く前から場所を取っておく（後からボタンが動かないように）
  const withMap = shown && hasPicture(info.picture)
  const saved = shown ? dateText(info.saved_at) : ''
  return (
    <div className={`vm-card${shown ? ' has-info' : ''}${withMap ? ' has-map' : ''}`} data-testid="venue-card">
      {withMap && <VenueMap info={info} pins={samePins ? pins : []} />}
      <div className="vm-body">
        {shown && (
          <div className="vm-head">
            <b>{VENUE_PREV}</b>
            <span data-testid="venue-saved">
              {[saved && VENUE_SAVED_AT(saved), S20_PIN_COUNT(info.pin_count ?? 0)].filter(Boolean).join('　')}
            </span>
          </div>
        )}
        {children}
      </div>
    </div>
  )
}
