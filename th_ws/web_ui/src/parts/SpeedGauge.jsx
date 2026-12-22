// parts/SpeedGauge.jsx — S-11 の計器（Spec-webui.md §3.5 D81・D82）。
//
// 形はモックアップの telemHTML と同じ（D106。.telem: 主表示の左に幅 390 の白い区画）。
//   上: いまの速さ（字 44）と回転（弧の矢印＋字 26）
//   速さの帯（塗り＝実際・太い縦線＝指令・点線＝上限・黄＝自動ブレーキで削った分。目盛は帯の下）
//   直近 5 秒の線（太い＝実際・細い＝指令）
//   左右の車輪の縦の帯を左右に置き（位置で左右を示す）、間に機体の絵とガイド線の縮小。
//   帯の下に実速度（字 26）・目標・出力 %（横棒つき）・エンコーダ /秒。語は間の列に 1 つずつ。
// 色は灰の濃淡だけ。目標と実際が離れたとき（.gap-warn）と自動ブレーキが削ったとき（障害物で減速している間）だけ注意の黄。
// モーター出力とエンコーダは機体から届かないので「—」（値を作らない）。S-13・W-6 には入れない。
import {
  S11_GAUGE_TARGET, S11_GAUGE_OUTPUT, S11_GAUGE_ENCODER, S11_GAUGE_PER_SEC,
  S11_GAUGE_SPEED_UNIT, S11_GAUGE_ROT_UNIT, S11_GAUGE_NO_VALUE,
} from '../i18n/screens.js'
import { latestSpeed, history5, limitOf, slowCutOf, gapOf } from './surroundGeom.js'
import SignedSpeed from './SignedSpeed.jsx'
import { radToDeg } from './angleUnit.js'

const W = 360 // 帯と線の幅（viewBox）
const MIN_SCALE = 0.6 // 帯の右端（m/s）。モックアップは 0〜0.6

// H1-3: 速度の数字は符号の幅を常に確保する（parts/SignedSpeed.jsx）。
// fmt は符号なしの桁だけ要る場所（無い）…速度表示はすべて SignedSpeed を使う。

// 帯の右端: 0.6 m/s（モックアップ）。それより速い値が来たら 0.2 刻みで広げる
function bandScale(values) {
  const max = Math.max(0, ...values.filter((v) => v != null).map((v) => Math.abs(v)))
  return max <= MIN_SCALE ? MIN_SCALE : Math.ceil(max * 5) / 5
}

export default function SpeedGauge({
  measured = [],
  command = [],
  twist = null,
  limiter = null,
  nowSec = null,
  wheelH = 140,
  testId = 's11-gauge',
}) {
  const now = nowSec ?? Date.now() / 1000
  const actual = latestSpeed(measured)
  const target = latestSpeed(command)
  const latestM = measured[measured.length - 1] ?? null
  const latestC = command[command.length - 1] ?? null
  const wz = twist?.wz ?? null
  const limit = limitOf(limiter)
  const cut = slowCutOf(limiter) // 障害物で減速している間だけ（後退でも出る。#50）
  const inLin = typeof limiter?.in_linear === 'number' ? limiter.in_linear : null
  const outLin = typeof limiter?.out_linear === 'number' ? limiter.out_linear : null
  const gap = gapOf(actual, target)
  const gapWarn = gap != null && gap > 0.05

  const scale = bandScale([actual, target, limit, inLin, latestM?.left, latestM?.right, latestC?.left, latestC?.right])
  const X = (v) => 6 + (Math.min(scale, Math.abs(v)) / scale) * (W - 12)
  const ticks = [0, scale / 3, (2 * scale) / 3, scale]
  const cmd = inLin ?? target

  // 直近 5 秒（大きさ。右端がいま）
  const histA = history5(measured, now)
  const histC = history5(command, now)
  const SY = (v) => 48 - (Math.min(scale, Math.abs(v)) / scale) * 42
  const linePts = (hist) => hist.map((s) => {
    const x = 6 + (1 - Math.max(0, Math.min(5, now - s.t)) / 5) * (W - 12)
    return `${x.toFixed(1)},${SY(s.v).toFixed(1)}`
  }).join(' ')

  // 車輪の縦の帯（上が前進）。塗り＝実際、横線＝目標
  const H = wheelH
  const WY = (v) => H / 2 - (Math.max(-scale, Math.min(scale, v)) / scale) * (H / 2 - 6)
  const wheelBand = (side, key) => {
    const act = latestM?.[key] ?? null
    const tgt = latestC?.[key] ?? null
    const off = act != null && tgt != null && Math.abs(tgt - act) > 0.05
    return (
      <div className="g" data-testid={`gauge-wheel-${side}`} style={{ gridColumn: side === 'left' ? 1 : 3, gridRow: 1 }}>
        <svg viewBox={`0 0 70 ${H}`} width="70" height={H} preserveAspectRatio="none" aria-hidden="true">
          <rect x="12" y="3" width="46" height={H - 6} rx="4" fill="var(--inset)" stroke={off ? 'var(--warn)' : 'var(--bd-hi)'} strokeWidth={off ? 3.5 : 1} vectorEffect="non-scaling-stroke" />
          <path d={`M6 ${H / 2}H64`} stroke="var(--mut)" />
          {act != null && (
            <rect x="16" y={Math.min(WY(act), H / 2)} width="38" height={Math.abs(WY(act) - H / 2)} fill="var(--tx)" fillOpacity="0.8" data-testid={`gauge-wheel-${side}-actual`} />
          )}
          {tgt != null && <path d={`M2 ${WY(tgt)}H68`} stroke="var(--tx)" strokeWidth="4" vectorEffect="non-scaling-stroke" data-testid={`gauge-wheel-${side}-target`} />}
        </svg>
      </div>
    )
  }
  const pwb = (
    <svg viewBox="0 0 100 10" width="100%" height="10" preserveAspectRatio="none" aria-hidden="true">
      <rect width="100" height="10" rx="2" fill="var(--inset)" stroke="var(--bd-hi)" />
    </svg>
  )
  const values = (side, key, col) => {
    const act = latestM?.[key] ?? null
    const tgt = latestC?.[key] ?? null
    return (
      <div className="gauge-wheelvals" data-testid={`gauge-wheelvals-${side}`}>
        <b className="v" style={{ gridColumn: col, gridRow: 2 }} data-testid={`gauge-${side}-actual-value`}><SignedSpeed value={act} /></b>
        <span className="v s" style={{ gridColumn: col, gridRow: 3 }} data-testid={`gauge-${side}-target-value`}><SignedSpeed value={tgt} /></span>
        <div className="v" style={{ gridColumn: col, gridRow: 4 }}>
          <b data-testid={`gauge-${side}-output-value`}>{S11_GAUGE_NO_VALUE}%</b>
          {pwb}
        </div>
        <b className="v m" style={{ gridColumn: col, gridRow: 5 }} data-testid={`gauge-${side}-encoder-value`}>{S11_GAUGE_NO_VALUE}</b>
      </div>
    )
  }

  // 間の列の機体の絵（縮小）。動いている間だけ前（後退なら後ろ）にガイド線（自動ブレーキが削っていれば黄）
  const MM = 58
  const moving = actual != null && Math.abs(actual) > 0.01
  const gcol = cut > 0 ? 'var(--warn)' : 'var(--ok)'
  const sg = actual != null && actual < 0 ? 1 : -1
  const body = (
    <svg viewBox={`0 0 60 ${H}`} width="60" height={H} style={{ overflow: 'visible' }} aria-hidden="true">
      {moving && (
        <g stroke={gcol} strokeWidth="3" strokeLinecap="round" opacity="0.5" fill="none">
          <path d={`M14 ${H / 2 + sg * 16}V${H / 2 + sg * (16 + 0.9 * MM)}`} />
          <path d={`M46 ${H / 2 + sg * 16}V${H / 2 + sg * (16 + 0.9 * MM)}`} />
          <path d={`M14 ${H / 2 + sg * (16 + 0.5 * MM)}H46`} strokeWidth="2" />
        </g>
      )}
      <rect x="14" y={H / 2 - 16} width="32" height="32" rx="3" fill="#e8f5e9" stroke="#2e7d32" strokeWidth="2" />
      <rect x="6" y={H / 2 - 12} width="7" height="24" rx="2" fill="var(--tx)" />
      <rect x="47" y={H / 2 - 12} width="7" height="24" rx="2" fill="var(--tx)" />
      <path d={`M24 ${H / 2 + 6}L30 ${H / 2 - 8}L36 ${H / 2 + 6}Z`} fill="#2e7d32" />
    </svg>
  )

  return (
    <div className={`telem gauge${gapWarn ? ' gap-warn' : ''}`} data-testid={testId}>
      <div className="sp">
        <div className="top">
          <div className="big">
            <b data-testid="gauge-speed"><SignedSpeed value={actual} /></b>
            <small>{S11_GAUGE_SPEED_UNIT}</small>
          </div>
          <div className="rot" data-testid="gauge-rot">
            <svg viewBox="0 0 40 40" width="34" height="34" aria-hidden="true">
              <path d="M30 12A13 13 0 1 0 33 24" fill="none" stroke="var(--mut)" strokeWidth="3.5" />
              <path d="M24 6L32 12L24 17Z" fill="var(--mut)" />
            </svg>
            {/* 回転は °/s の整数（小数は静止時にちらつく。D131） */}
            <b><SignedSpeed value={radToDeg(wz)} digits={0} /></b>
            <small>{S11_GAUGE_ROT_UNIT}</small>
          </div>
        </div>
        <svg viewBox={`0 0 ${W} 66`} width="100%" height="66" data-testid="gauge-band" role="img" aria-label="速さの帯">
          <rect x="6" y="8" width={W - 12} height="40" rx="4" fill="var(--inset)" stroke="var(--bd-hi)" />
          {cut > 0 && inLin != null && outLin != null && (
            <rect x={X(outLin)} y="8" width={Math.max(2, X(inLin) - X(outLin))} height="40" fill="#ffd100" fillOpacity="0.6" data-testid="gauge-cut" />
          )}
          {actual != null && <rect x="6" y="8" width={X(actual) - 6} height="40" rx="4" fill="var(--tx)" fillOpacity="0.8" data-testid="gauge-actual" />}
          {cmd != null && <path d={`M${X(cmd)} 2V54`} stroke="var(--tx)" strokeWidth="4" data-testid="gauge-command" />}
          {limit != null && <path d={`M${X(limit)} 4V52`} stroke="var(--mut)" strokeWidth="2.5" strokeDasharray="5 4" data-testid="gauge-limit" />}
          {ticks.map((t) => (
            <text key={t} x={Math.min(Math.max(X(t), 10), W - 12)} y="65" textAnchor="middle" fontSize="12" fill="var(--mut)">{t.toFixed(1)}</text>
          ))}
        </svg>
        <svg viewBox={`0 0 ${W} 52`} width="100%" height="52" data-testid="gauge-history" role="img" aria-label="直近5秒の速さ">
          <rect x="6" y="3" width={W - 12} height="46" fill="none" stroke="var(--bd)" />
          {limit != null && <path d={`M6 ${SY(limit)}H${W - 6}`} stroke="var(--mut)" strokeDasharray="5 4" />}
          {histC.length > 1 && <polyline points={linePts(histC)} fill="none" stroke="var(--tx)" strokeOpacity="0.55" strokeWidth="1.5" data-testid="gauge-history-command" />}
          {histA.length > 1 && <polyline points={linePts(histA)} fill="none" stroke="var(--tx)" strokeWidth="3.5" data-testid="gauge-history-actual" />}
        </svg>
      </div>
      <div className="whs" data-testid="gauge-wheels">
        {wheelBand('left', 'left')}
        <div className="c" style={{ gridColumn: 2, gridRow: 1 }}>{body}</div>
        {wheelBand('right', 'right')}
        {values('left', 'left', 1)}
        <div className="gauge-labels">
          <span className="c u" style={{ gridColumn: 2, gridRow: 2 }} data-testid="gauge-label-unit">{S11_GAUGE_SPEED_UNIT}</span>
          <span className="c" style={{ gridColumn: 2, gridRow: 3 }} data-testid="gauge-label-target">{S11_GAUGE_TARGET}</span>
          <span className="c" style={{ gridColumn: 2, gridRow: 4 }} data-testid="gauge-label-output">{S11_GAUGE_OUTPUT}</span>
          <span className="c" style={{ gridColumn: 2, gridRow: 5 }} data-testid="gauge-label-encoder">{S11_GAUGE_ENCODER}<br />{S11_GAUGE_PER_SEC}</span>
        </div>
        {values('right', 'right', 3)}
      </div>
    </div>
  )
}
