// parts/SurroundView.jsx — S-11 機体のまわりの図（Spec-webui.md §3.5）。
//
// 機体を中心に LiDAR の点・機体の外形・減速が始まる距離の輪・死角の扇形・
// 進む向きのガイド線・近い物の縁と距離（D137。判断は nearEdge.js）を描く。値はすべて機体から届いたもの（/scan_filtered、
// blind_angle_ranges、WheelFeedback+/odom のガイド、LimiterStatus の距離）。
// 死角の文は出さない（D69）。
import { scanToPoints } from './scanToPoints.js'
import { sectorWidthDeg } from '../screens/calibCore.js'
import { MAP_NEAR, MAP_GO, MAP_WARN, MAP_PIN, ROBOT_HALF_M, ROBOT_SIZE_M } from './mapColors.js'
import { GUIDE_LENGTH_M } from './surroundGeom.js'
import { SIDES, stopFromEdge, outlineDistance, pointFill } from './nearEdge.js'
import { useNear, useBlink, useReducedMotion } from './useNearEdge.js'
import { S11_SLOWING, S11_NEAR_CM, S11_NEAR_UNREADY } from '../i18n/screens.js'

// モックアップの surroundSVG と同じ座標（viewBox 600×620・機体の中心 300,320・1 m＝120）。D106
const VB_W = 600
const VB_H = 620
const CX = 300
const CY = 320
const SCALE = 120 // px / m
const BLIND_R_M = 2.6
const BLIND_R0_M = ROBOT_HALF_M * 1.42 // 扇は機体の角（柱）から外へ

function polarDeg(deg, rPx) {
  const a = (deg * Math.PI) / 180
  return [CX - rPx * Math.sin(a), CY - rPx * Math.cos(a)]
}

function wedge(rg) {
  const [a0] = rg
  const w = sectorWidthDeg(rg[0], rg[1])
  const R = BLIND_R_M * SCALE
  const r0 = BLIND_R0_M * SCALE
  const [x0, y0] = polarDeg(a0, R)
  const [x1, y1] = polarDeg(a0 + w, R)
  const [i0x, i0y] = polarDeg(a0, r0)
  const [i1x, i1y] = polarDeg(a0 + w, r0)
  return `M ${i0x} ${i0y} L ${x0} ${y0} A ${R} ${R} 0 ${w > 180 ? 1 : 0} 0 ${x1} ${y1} L ${i1x} ${i1y} Z`
}

// 機体座標 (x=前方, y=左) -> SVG 座標（上が前方、左が左。ScanMaskView と同じ規約）
const toXY = (p) => [CX - p.y * SCALE, CY - p.x * SCALE]

function offsetPoints(points, halfW) {
  // 各点で進路の接線に垂直な方向へ halfW ずらした 2 本の線を作る。
  const left = []
  const right = []
  for (let i = 0; i < points.length; i += 1) {
    const prev = points[Math.max(0, i - 1)]
    const next = points[Math.min(points.length - 1, i + 1)]
    let tx = next.x - prev.x
    let ty = next.y - prev.y
    const len = Math.hypot(tx, ty) || 1
    tx /= len; ty /= len
    // 法線（左側）
    const nx = -ty
    const ny = tx
    left.push({ x: points[i].x + nx * halfW, y: points[i].y + ny * halfW })
    right.push({ x: points[i].x - nx * halfW, y: points[i].y - ny * halfW })
  }
  return [left, right]
}

function distAlong(points, target) {
  // 進路に沿って target m の所の点と接線を返す（横線用）。
  let acc = 0
  for (let i = 1; i < points.length; i += 1) {
    const seg = Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y)
    if (acc + seg >= target) {
      const f = seg === 0 ? 0 : (target - acc) / seg
      return {
        x: points[i - 1].x + (points[i].x - points[i - 1].x) * f,
        y: points[i - 1].y + (points[i].y - points[i - 1].y) * f,
        tx: points[i].x - points[i - 1].x,
        ty: points[i].y - points[i - 1].y,
      }
    }
    acc += seg
  }
  return null
}

// 段ごとの縁の太さ（px）
const EDGE_PX = { 1: 8, 2: 14, 3: 22 }
const HALF_PX = (ROBOT_SIZE_M / 2) * SCALE
const EDGE_LEN = 2 * HALF_PX + 8
// 縁は外形の線の上に置き、太い分は外へ 3/4 出す
function edgeRect(side, t) {
  const out = HALF_PX + t * 0.75
  if (side === 'front') return { x: CX - EDGE_LEN / 2, y: CY - out, width: EDGE_LEN, height: t }
  if (side === 'back') return { x: CX - EDGE_LEN / 2, y: CY + out - t, width: EDGE_LEN, height: t }
  if (side === 'left') return { x: CX - out, y: CY - EDGE_LEN / 2, width: t, height: EDGE_LEN }
  return { x: CX + out - t, y: CY - EDGE_LEN / 2, width: t, height: EDGE_LEN }
}

// 距離の札の中心（決まった位置）。前はガイド線の先より上、右は「減速中」の外
const CARD_W = 136
const CARD_H = 52
const CARD_AT = { front: [CX, 66], back: [CX, 576], left: [90, CY], right: [510, CY] }

const ptsAttr = (pts) => pts.map((p) => toXY(p).join(',')).join(' ')

export default function SurroundView({
  scan = null,
  blindRanges = [],
  guide = null,
  brakeActive = false,
  slowing = false,
  stopFromLidarM = null,
  moving = false,
  touched = false,
  testId = 's11-surround',
}) {
  const points = scanToPoints(scan)
  const stopM = stopFromEdge(stopFromLidarM)
  const { near, stage, bump } = useNear(scan, points, stopM)
  const reduced = useReducedMotion()
  // 止まっていてスティックにも触れていない間・動きを減らす設定では点いたまま
  const steady = reduced || (!moving && !touched)
  const lit = useBlink(stage, steady, bump)
  const sides = SIDES.filter((s) => near[s])
  const guideStroke = brakeActive ? MAP_WARN : MAP_GO
  const [gLeft, gRight] = guide?.kind === 'path' ? offsetPoints(guide.points, ROBOT_HALF_M) : [[], []]

  return (
    <svg viewBox={`0 0 ${VB_W} ${VB_H}`} preserveAspectRatio="xMidYMid meet" data-testid={testId} className="surround-svg" role="img" aria-label="機体のまわりの図">
      {stopM != null && (
        <circle cx={CX} cy={CY} r={stopFromLidarM * SCALE} fill="none" stroke="var(--bd-hi)" strokeWidth="2" strokeDasharray="8 8" data-testid="surround-slow-ring" />
      )}
      {blindRanges.map((rg, i) => (
        <path key={`b${i}`} d={wedge(rg)} fill="var(--dim)" fillOpacity="0.2" data-testid="surround-blind-wedge" />
      ))}
      {points.map((p, i) => {
        const [x, y] = toXY(p)
        const fill = pointFill(outlineDistance(p.x, p.y), stopM)
        return <circle key={`p${i}`} cx={x} cy={y} r="3.2" fill={fill} data-testid={fill === MAP_NEAR ? 'surround-point-near' : undefined} />
      })}
      {guide?.kind === 'path' && (
        <g data-testid="surround-guide" stroke={guideStroke} strokeWidth="6" strokeLinecap="round" fill="none" opacity="0.5">
          <polyline points={ptsAttr(gLeft)} />
          <polyline points={ptsAttr(gRight)} />
          {[0.5, 1.0, GUIDE_LENGTH_M].map((t) => {
            const at = distAlong(guide.points, t)
            if (!at) return null
            const len = Math.hypot(at.tx, at.ty) || 1
            const nx = (-at.ty / len) * ROBOT_HALF_M
            const ny = (at.tx / len) * ROBOT_HALF_M
            const [x1, y1] = toXY({ x: at.x - nx, y: at.y - ny })
            const [x2, y2] = toXY({ x: at.x + nx, y: at.y + ny })
            return <line key={t} x1={x1} y1={y1} x2={x2} y2={y2} />
          })}
        </g>
      )}
      {guide?.kind === 'arc' && (
        <g data-testid="surround-guide-arc" stroke={guideStroke} strokeWidth="7" strokeLinecap="round" fill="none" opacity="0.5">
          <path d={`M ${CX} ${CY - guide.r * SCALE} A ${guide.r * SCALE} ${guide.r * SCALE} 0 0 ${guide.sweep} ${guide.sweep === 0 ? CX - guide.r * SCALE : CX + guide.r * SCALE} ${CY}`} />
        </g>
      )}
      {/* 機体の外形（0.55 m 角）＋前向き */}
      <g data-testid="surround-robot">
        <rect
          x={CX - (ROBOT_SIZE_M / 2) * SCALE}
          y={CY - (ROBOT_SIZE_M / 2) * SCALE}
          width={ROBOT_SIZE_M * SCALE}
          height={ROBOT_SIZE_M * SCALE}
          rx="4" fill="#e8f5e9" stroke="#2e7d32" strokeWidth="2"
        />
        {/* 前向きの三角（モックアップと同じく機体の中心に 28×34） */}
        <path d={`M${CX - 14} ${CY + 12}L${CX} ${CY - 22}L${CX + 14} ${CY + 12}Z`} fill="#2e7d32" stroke="#fff" strokeWidth="2" />
      </g>
      {/* 近い側の縁。点け消しは全部の側を 1 つの g でそろえる（ばらばらに点滅させない） */}
      {sides.length > 0 && (
        <g data-testid="surround-near-edges" data-on={lit ? '1' : '0'} data-stage={stage} data-steady={steady ? '1' : '0'} opacity={lit ? 1 : 0}>
          {sides.map((s) => (
            <rect key={s} {...edgeRect(s, EDGE_PX[near[s].stage])} fill={MAP_WARN} stroke={MAP_PIN} strokeWidth="3" data-testid={`surround-edge-${s}`} data-stage={near[s].stage} />
          ))}
        </g>
      )}
      {/* #50: 障害物で減速している間、機体のすぐ右に「減速中」を出す。ガイド線（機体の幅の 2 本）の外側で、
          距離の札・機体の絵とは重ならない。点・輪・弧に埋もれないよう地の色の縁取りを付ける */}
      {slowing && (
        <text x={CX + HALF_PX + 24} y={CY} dominantBaseline="central" textAnchor="start" fontSize="26" fontWeight="800" fill="var(--warn-tx)" stroke="var(--bg)" strokeWidth="6" strokeLinejoin="round" paintOrder="stroke" data-testid="surround-slowing">
          {S11_SLOWING}
        </text>
      )}
      {/* 距離（外形から）。数字は点滅させない */}
      {sides.map((s) => {
        const [x, y] = CARD_AT[s]
        return (
          <g key={s} data-testid={`surround-dist-${s}`}>
            <rect x={x - CARD_W / 2} y={y - CARD_H / 2} width={CARD_W} height={CARD_H} rx="8" fill={MAP_WARN} stroke={MAP_PIN} strokeWidth="3" />
            <text x={x} y={y} textAnchor="middle" dominantBaseline="central" fontSize="38" fontWeight="800" fill={MAP_PIN}>
              {S11_NEAR_CM(near[s].distM)}
            </text>
          </g>
        )
      })}
      {/* 止める距離を読めていない間は「近い物は無い」と見分けがつくように一言出す */}
      {stopM == null && (
        <text x={16} y={606} textAnchor="start" fontSize="22" fontWeight="800" fill="var(--warn-tx)" data-testid="surround-near-unready">
          {S11_NEAR_UNREADY}
        </text>
      )}
    </svg>
  )
}
