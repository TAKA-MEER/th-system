// parts/RadarSelect.jsx — 対象選択レーダー（Spec-webui.md §9.1「対象選択レーダー
// （全画面で同一部品）」、mockup 2055〜2122 行）。S-10 / S-12 / S-20 / S-21 で共用する。
//
// base_link 相対の候補座標（m、前方 +x / 左 +y）を機体中心の SVG に描き、
// selectedIndex を強調する。タップ（Enter/Space も可）で onSelect(index) を呼ぶ。
// 候補 0 件なら「試験員が検出されていません」。
//
// 表示範囲（2026-12-18 決定）: 外の輪の半径（1〜10 m・既定 3 m）を人がピンチと
// スライダで連続に変える。自動では変えない（旧 H1-4 の viewBox 自動補正は廃止。
// 遠くの物を一瞬人と誤認識すると範囲が伸び縮みしてちらついたため）。
// 範囲は storageKey ごとに localStorage に覚え、画面を開き直しても保つ。
// 範囲の外の候補は消さず、外の輪の縁に向きの印（三角）を出し、その印も押せる
// （選択中なら反転の見た目）。スライダはレーダーの区画の中（下端）に置き、
// 右列のボタンも画面の骨組みも動かさない。
//
// 追従系（S-10 / S-12）だけ、props で渡されたとき:
//   scanPoints（/scan_filtered の点・base_link 相対）を小さな点で、nearPoints（近い点・止めている
//   物の点）を黄で、nearEdge（近い側。parts/useNearEdge.js の useNear）を機体の縁の点滅で、
//   pathPoints（/follow/path）を線で、候補の丸より下のレイヤに描く
//   （どちらも pointer-events なし＝タップを妨げない）。S-20・S-21 は渡さない。
//
// 対象を見失っても、候補（脚検出）は届き続けるので隠さずタップで選び直せるようにする
// （2026-09-08 実機で確定。require_explicit_target_selection が既定 true で自動では再取得しない）。
// 見失いの文はここには出さない（ヘッダ下段の状態の帯の 1 か所だけ。D135）。代わりに、最後に
// 見えた位置に点線の丸を残す（機体が動いた分は shell/targetMemory.js が直す。直せなければ無い）。
// 日本語は i18n/screens.js の RADAR_* 定数に置く（parts/ は c4）。onSelect を
// 空関数にしない（e2e/s20-prep.spec.js が「レーダーのタップ → ui.select_target」
// として実在のハンドラであることを検証する）。
import { memo, useContext, useEffect, useRef, useState } from 'react'
import {
  RADAR_ARIA, RADAR_CONFIDENCE, RADAR_EMPTY, RADAR_HEADING,
  RADAR_SELECTED, RADAR_METERS, RADAR_RANGE_ARIA, RADAR_RANGE_LABEL,
  TRACKER_BOOTING,
} from '../i18n/screens.js'
import {
  RADAR_CX, RADAR_CY, RADAR_RANGE_MAX_M, RADAR_RANGE_MIN_M, RADAR_ROBOT_HEAD,
  RADAR_EDGE_EXTRA, RADAR_EDGE_T, radarEdgeHalf, radarRingLabels,
  formatRadarMeters, radarCandidateDisplay, radarLabelPlacements, radarMessageY, radarPxPerM,
  radarRangeForPinch, radarRingDistances, radarRobot, radarToSvg, radarViewBox,
  readRadarRange, roundRadarRange, writeRadarRange,
} from './radarGeometry.js'
import HelpTip from './HelpTip.jsx'
import { TargetGhostContext } from '../shell/targetGhost.js'
import RobotMark from './RobotMark.jsx'
import { MAP_PIN, MAP_WARN, ROBOT_FILL } from './mapColors.js'
import { SIDES, edgeRect } from './nearEdge.js'
import { useBlink } from './useNearEdge.js'

// 論理 viewBox は 240x240（radarGeometry 参照）。範囲によらず常に同じ大きさで、
// 候補が遠くても viewBox を広げない（範囲外の候補は縁の印で出す）。
// 表示サイズは CSS（.radar の width:100% / max-height）が決める。
const CX = RADAR_CX
const CY = RADAR_CY

// localStorage のキー（画面ごとに前の範囲を保つ）。storageKey を渡さない部品単体では既定値。
const rangeStorageKey = (key) => `th.radarRange.${key || 'default'}`

const EMPTY = []

// 点の層。点と範囲が変わったときだけ描き直す（経路や機体の速さの受信では描き直さない）。
// layers は [{ r, className }]。黒い縁のように、全部を先に描く層を分けられる。
const Dots = memo(function Dots({ points, rangeM, layers, ...rest }) {
  const at = points
    .filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y))
    .map((p) => radarToSvg(p.x, p.y, rangeM))
  if (at.length === 0) return null
  return (
    <g pointerEvents="none" {...rest}>
      {layers.map((l) => (
        <g key={l.className} className={l.className}>
          {at.map(([x, y], i) => <circle key={i} cx={x} cy={y} r={l.r} />)}
        </g>
      ))}
    </g>
  )
})
const FAR_LAYERS = [{ r: 1.4, className: 'rv-scan' }]
const NEAR_LAYERS = [{ r: 3.15, className: 'rv-near-rim' }, { r: 2.3, className: 'rv-near' }]

// 近い側の機体の縁（D148）。点け消しは全部の側をそろえる。点滅で描き直すのはここだけ。
function NearEdges({ nearEdge, half }) {
  const { near, stage, bump, steady } = nearEdge
  const lit = useBlink(stage, steady, bump)
  const sides = SIDES.filter((s) => near[s])
  if (sides.length === 0) return null
  return (
    <g data-testid="radar-near-edges" data-on={lit ? '1' : '0'} data-stage={stage} data-steady={steady ? '1' : '0'} opacity={lit ? 1 : 0} pointerEvents="none">
      {sides.map((s) => (
        <rect
          key={s} {...edgeRect(s, { cx: CX, cy: CY, half, t: RADAR_EDGE_T[near[s].stage], extra: RADAR_EDGE_EXTRA })}
          fill={MAP_WARN} stroke={MAP_PIN} strokeWidth="1.2" data-testid={`radar-edge-${s}`} data-stage={near[s].stage}
        />
      ))}
    </g>
  )
}

export default function RadarSelect({
  candidates = [],
  selectedIndex = -1,
  onSelect,
  confidence,
  // 起動中（人検出は入っているが最初の候補がまだ届いていない。Spec-webui §3.5）。
  // true のとき候補 0 件の中心表示を「起動中…」にする（追従系 S-10/S-12 が渡す）。
  booting = false,
  // 円のまわりの余白（viewBox の単位）。S-10・S-12 の区画いっぱいのレーダーは、モックアップと同じく
  // 外の輪を図の 8 割にする（30）。軸の線は輪の外へ 10 だけ伸ばす。既定 0 は従来どおり。
  pad = 0,
  // 表示範囲の保存先（画面別。's10' / 's12' / 's20' / 's21'）。
  storageKey = null,
  // 追従系だけ渡す。base_link 相対の点 [{x,y}]（/scan_filtered）と経路 [{x,y}]（/follow/path）。
  scanPoints = null,
  nearPoints = null,
  nearEdge = null,
  pathPoints = null,
}) {
  const storage = typeof window !== 'undefined' ? window.localStorage : null
  const [rangeM, setRangeState] = useState(() => readRadarRange(storage, rangeStorageKey(storageKey)))
  const setRange = (v) => setRangeState(roundRadarRange(v))

  // 前の範囲を覚える（開き直しても保つ）。保存できなければ表示だけ続ける。
  useEffect(() => {
    writeRadarRange(storage, rangeStorageKey(storageKey), rangeM)
    // storage は描画ごとに同じ実体。storageKey の切替でも保存し直したいだけなので rangeM を依存にする。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rangeM])

  const pxPerM = radarPxPerM(rangeM)
  const ax = pxPerM * rangeM + (pad > 0 ? 10 : 0)
  const viewBox = radarViewBox(pad)
  // 最後に見えた位置（見失ったときだけ。D135）。範囲の外なら縁の印の位置に寄せる。
  const ghost = useContext(TargetGhostContext)
  const [vbX, vbY, vbW, vbH] = viewBox.split(' ').map(Number)
  const displays = candidates.map((c) => radarCandidateDisplay(c?.x ?? 0, c?.y ?? 0, rangeM))
  const coordList = displays.map((d) => [d.sx, d.sy])
  const confText = typeof confidence === 'number' ? RADAR_CONFIDENCE(Math.round(confidence * 100)) : null
  // 小さいレーダー（余白なし）では、読めるように数字を大きめにする
  const ringFont = pad > 0 ? 9 : 12
  const ringLabels = radarRingLabels(rangeM, ringFont)
    .map((l) => ({ ...l, fontSize: ringFont, text: RADAR_METERS(formatRadarMeters(l.d)) }))
  const labelPlace = radarLabelPlacements(coordList, selectedIndex, {
    selectedText: RADAR_SELECTED, confidenceText: confText,
    bounds: { minX: vbX, minY: vbY, maxX: vbX + vbW, maxY: vbY + vbH },
    rangeM, ringLabels,
  })
  const robot = radarRobot(rangeM)
  const msgY = radarMessageY(rangeM)
  const ringDistances = radarRingDistances(rangeM)
  const rangeLabel = RADAR_METERS(formatRadarMeters(rangeM))

  // 点・線（候補より下のレイヤ。タップは透過する）。
  const hasEdges = nearEdge != null && SIDES.some((s) => nearEdge.near[s])
  const pathSvg = (pathPoints ?? [])
    .filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y))
    .map((p) => radarToSvg(p.x, p.y, rangeM))

  // ピンチ（2 本指）で範囲を連続に変える。1 本指のタップ（候補選択）と競合しないよう、
  // 2 本目が触れたところから間隔の比で追う。スライダの操作はここを通らない。
  const pointersRef = useRef(new Map())
  const pinchRef = useRef(null)
  const pinchDist = () => {
    const pts = [...pointersRef.current.values()]
    if (pts.length < 2) return 0
    return Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y)
  }
  const onPointerDown = (e) => {
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (pointersRef.current.size === 2) {
      pinchRef.current = { d0: pinchDist(), r0: rangeM }
    }
  }
  const onPointerMove = (e) => {
    if (!pointersRef.current.has(e.pointerId)) return
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (pinchRef.current) {
      setRange(radarRangeForPinch(pinchRef.current.r0, pinchRef.current.d0, pinchDist()))
    }
  }
  const onPointerEnd = (e) => {
    pointersRef.current.delete(e.pointerId)
    if (pointersRef.current.size < 2) pinchRef.current = null
  }

  return (
    <div className="card radar-card">
      <HelpTip helpKey="s10-radar" flat>
      <svg
        className="radar"
        viewBox={viewBox}
        role="group"
        aria-label={RADAR_ARIA}
        data-testid="radar"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
      >
        {/* 輪。数字は点より上に描く（外の輪の数字が今の表示範囲）。 */}
        {ringDistances.map((d) => {
          return <circle key={d} className="rv-ring" cx={CX} cy={CY} r={d * pxPerM} />
        })}
        {/* 前方（機体 +x / 画面の上）の軸線を強調。F-2。 */}
        <line className="rv-axis rv-axis-fwd" x1={CX} y1={CY - ax} x2={CX} y2={CY} />
        <line className="rv-axis" x1={CX - ax} y1={CY} x2={CX + ax} y2={CY} />
        {/* LiDAR の点と、機体がたどる経路の線（追従系だけ props で渡される）。
            候補の丸より下のレイヤで、タップを透過する（pointer-events は CSS）。 */}
        <Dots points={scanPoints ?? EMPTY} rangeM={rangeM} layers={FAR_LAYERS} data-testid="radar-scan-points" />
        {ringLabels.map((l) => (
          <text
            key={l.d} x={l.x} y={l.y} fontSize={ringFont} textAnchor="middle" className="rv-ring-label"
            data-testid={l.outer ? 'radar-range-label' : 'radar-ring-label'}
          >
            {l.text}
          </text>
        ))}
        {pathSvg.length > 1 && (
          <polyline
            className="rv-path"
            data-testid="radar-path"
            points={pathSvg.map(([x, y]) => `${x},${y}`).join(' ')}
          />
        )}
        {pathSvg.length === 1 && (
          <circle className="rv-path-dot" data-testid="radar-path" cx={pathSvg[0][0]} cy={pathSvg[0][1]} r={3} />
        )}
        {/* 近い点・機体を止めている物の点（黄）。黒い縁を全部先に描いてから黄を重ねる */}
        <Dots points={nearPoints ?? EMPTY} rangeM={rangeM} layers={NEAR_LAYERS} data-testid="radar-near-points" />
        {/* 最後に見えた位置。候補より下に描き、タップを妨げない */}
        {ghost && (() => {
          const g = radarCandidateDisplay(ghost.x, ghost.y, rangeM)
          return <circle className="rv-ghost" cx={g.sx} cy={g.sy} r={13} data-testid="radar-ghost" />
        })()}
        {candidates.length === 0 ? (
          booting ? (
            <text x={CX} y={msgY} textAnchor="middle" className="rv-msg" data-testid="radar-booting">
              {TRACKER_BOOTING}
            </text>
          ) : (
            <text x={CX} y={msgY} textAnchor="middle" className="rv-msg" data-testid="radar-empty">
              {RADAR_EMPTY}
            </text>
          )
        ) : (
          <>
            {displays.map((disp, i) => {
              const { sx, sy, outside } = disp
              const sel = i === selectedIndex
              const handle = {
                role: 'button',
                tabIndex: 0,
                'aria-label': `${RADAR_SELECTED} ${i + 1}`,
                'data-testid': `radar-cand-${i}`,
                ...(outside ? { 'data-outside': 'true' } : {}),
                onClick: () => onSelect?.(i),
                onKeyDown: (e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    onSelect?.(i)
                  }
                },
              }
              if (outside) {
                const deg = (Math.atan2(sy - CY, sx - CX) * 180) / Math.PI
                // 番号と選択ラベルは回転させない（三角だけ向きに合わせる）。番号は縁から中心寄りに置く。
                const numDx = -((sx - CX) / 100) * 17
                const numDy = -((sy - CY) / 100) * 17
                return (
                  <g
                    key={i}
                    className={`rv-cand rv-edge${sel ? ' sel' : ''}`}
                    transform={`translate(${sx} ${sy})`}
                    {...handle}
                  >
                    <g transform={`rotate(${deg})`}>
                      <circle className="rv-hit" r={15} fill="transparent" stroke="none" />
                      <polygon className="rv-tri" points="11,0 -7,-9 -7,9" strokeLinejoin="round" />
                    </g>
                    <text x={numDx} y={numDy + 4} textAnchor="middle" className="rv-num">{i + 1}</text>
                    {sel && labelPlace.selected && (
                      <text x={labelPlace.selected.x - sx} y={labelPlace.selected.y - sy} textAnchor={labelPlace.selected.anchor} className="rv-sel" data-testid="radar-selected-label">{RADAR_SELECTED}</text>
                    )}
                    {sel && confText && labelPlace.confidence && (
                      <text x={labelPlace.confidence.x - sx} y={labelPlace.confidence.y - sy} textAnchor={labelPlace.confidence.anchor} className="rv-cnf" data-testid="radar-confidence">
                        {confText}
                      </text>
                    )}
                  </g>
                )
              }
              return (
                <g
                  key={i}
                  className={`rv-cand${sel ? ' sel' : ''}`}
                  transform={`translate(${sx} ${sy})`}
                  {...handle}
                >
                  <circle r={10} />
                  {sel && <circle r={15} fill="none" stroke={MAP_PIN} strokeWidth="2.5" />}
                  <text y={4} textAnchor="middle" className="rv-num">{i + 1}</text>
                  {sel && labelPlace.selected && (
                    <text x={labelPlace.selected.x - sx} y={labelPlace.selected.y - sy} textAnchor={labelPlace.selected.anchor} className="rv-sel" data-testid="radar-selected-label">{RADAR_SELECTED}</text>
                  )}
                  {/* 信頼度は選択中の候補にだけ添える（左上の見出しに出す画面は confidence を
                      渡さない。D131）。confidence は追跡中の対象 1 つを
                      表すスカラなので、未選択の先頭候補に出すと「信頼度 0%」が
                      対象未選択なだけで出て誤解を招く（2026-09-10 実機フィードバック）。 */}
                  {sel && confText && labelPlace.confidence && (
                    <text x={labelPlace.confidence.x - sx} y={labelPlace.confidence.y - sy} textAnchor={labelPlace.confidence.anchor} className="rv-cnf" data-testid="radar-confidence">
                      {confText}
                    </text>
                  )}
                </g>
              )
            })}
          </>
        )}
        {/* 機体（実寸。上が前）と「前」は一番上のレイヤ。経路の線・点・候補の丸が重なっても
            「前」が隠れたり線で読みにくくなったりしないようにする（文字には地の色の縁取り＝
            .rv-heading-text の paint-order。2026-12-18 差し戻し対応）。 */}
        <g data-testid="radar-heading" pointerEvents="none">
          <g transform={`translate(${CX} ${CY}) rotate(-90)`}>
            <RobotMark half={robot.half} minHead={RADAR_ROBOT_HEAD} footprintTestId="radar-robot-footprint" headTestId="radar-robot-head" />
          </g>
          {/* 縁が出ている間は「前」を出さない（前は白い三角で分かる。点滅に合わせて出し入れしない） */}
          {!hasEdges && (
            <text x={CX} y={robot.headingY} textAnchor="middle" fontSize="11" fontWeight="700" fill={ROBOT_FILL} className="rv-heading-text" data-testid="radar-heading-text">
              {RADAR_HEADING}
            </text>
          )}
        </g>
        {nearEdge && <NearEdges nearEdge={nearEdge} half={radarEdgeHalf(rangeM)} />}
      </svg>
      </HelpTip>
      {/* 表示範囲のスライダ。レーダーの区画の下端に置く（右列も骨組みも動かさない）。 */}
      <HelpTip helpKey="s10-range" flat>
      <div
        className="rv-range"
        data-testid="radar-range"
        onPointerDown={(e) => e.stopPropagation()}
        onPointerMove={(e) => e.stopPropagation()}
      >
        <label htmlFor={`radar-range-${storageKey || 'default'}`}>{RADAR_RANGE_LABEL}</label>
        <input
          id={`radar-range-${storageKey || 'default'}`}
          type="range"
          min={RADAR_RANGE_MIN_M}
          max={RADAR_RANGE_MAX_M}
          step={0.1}
          value={rangeM}
          aria-label={RADAR_RANGE_ARIA}
          data-testid="radar-range-slider"
          onChange={(e) => setRange(Number(e.target.value))}
        />
        <span className="rv-range-value" data-testid="radar-range-value">{rangeLabel}</span>
      </div>
      </HelpTip>
    </div>
  )
}
