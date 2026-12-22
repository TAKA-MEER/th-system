// parts/WheelSpeedView.jsx — left/right wheel 指令 vs 実測 time-series
// (Spec-webui §3.12: モーターのグラフ。モックアップ motorGraph と同じ中身).
//
// 色を使わず、細い線＝指令・太い線＝実測。左の車輪のグラフを左に置き、
// 位置で左右を示す。グラフの下に実測を大きく、指令を小さく出す。
// 中央の点線が 0。直近 15 秒。機体から届かない値は「—」を出す（値は作らない）。
//
// 一例の hook の真実は ros/useWheelSpeeds.js の形 ({ measured: [{t,left,right}],
// command: [{t,left,right}] })。
import { useMemo } from 'react'
import SignedSpeed from './SignedSpeed.jsx'

const Ws = 250
const Hs = 150
const HISTORY_SEC = 15
const MIN_SPAN_MPS = 0.15

// H1-3: 表示は SignedSpeed（符号の幅を常に確保）。ここは描画の丸め方向だけ合わせる。

// 指令をなぞる（細い線）・実測を追う（太い線）。時刻は秒。
function linePoints(samples, side, now, X, Y) {
  return samples
    .map((s) => {
      const v = side === 'L' ? s.left : s.right
      if (typeof v !== 'number' || typeof s.t !== 'number') return null
      const dt = now - s.t
      if (dt < 0 || dt > HISTORY_SEC) return null
      return `${X(dt).toFixed(1)},${Y(v).toFixed(1)}`
    })
    .filter(Boolean)
    .join(' ')
}

export default function WheelSpeedView({ measured = [], command = [], nowSec = null }) {
  const now = nowSec ?? Date.now() / 1000

  const scaled = useMemo(() => {
    const all = [...measured, ...command].flatMap((s) => [s.left, s.right])
    const max = Math.max(MIN_SPAN_MPS, ...all.map((v) => (typeof v === 'number' ? Math.abs(v) : 0)))
    return Math.ceil(max * 1.15 * 10) / 10
  }, [measured, command])

  const X = (dt) => 4 + ((HISTORY_SEC - dt) / HISTORY_SEC) * (Ws - 8)
  const Y = (v) => Hs / 2 - (v / scaled) * (Hs / 2 - 6)

  const hasData = measured.length > 0 || command.length > 0
  const latestM = measured[measured.length - 1] ?? null
  const latestC = command[command.length - 1] ?? null

  const graph = (side) => (
    <div className="mg" data-testid={`wheel-speed-${side === 'L' ? 'left' : 'right'}`}>
      <svg
        viewBox={`0 0 ${Ws} ${Hs}`}
        className="wheel-speed-svg"
        width="100%" height={Hs}
        role="img"
        aria-label={side === 'L' ? '左のクローラの指令と実測' : '右のクローラの指令と実測'}
        preserveAspectRatio="none"
      >
        <rect x="1" y="1" width={Ws - 2} height={Hs - 2} style={{ fill: 'var(--inset)', stroke: 'var(--bd)' }} />
        <path d={`M4 ${Hs / 2}H${Ws - 4}`} style={{ stroke: 'var(--mut)' }} strokeDasharray="4 4" />
        {linePoints(command, side, now, X, Y) && (
          <polyline
            points={linePoints(command, side, now, X, Y)}
            fill="none" stroke="var(--tx)" strokeWidth="1.6" strokeOpacity="0.6"
            strokeLinejoin="round" data-testid={`wheel-speed-cmd-${side === 'L' ? 'left' : 'right'}`}
          />
        )}
        {linePoints(measured, side, now, X, Y) && (
          <polyline
            points={linePoints(measured, side, now, X, Y)}
            fill="none" stroke="var(--tx)" strokeWidth="3.2"
            strokeLinejoin="round" data-testid={`wheel-speed-meas-${side === 'L' ? 'left' : 'right'}`}
          />
        )}
      </svg>
      <b data-testid={`wheel-speed-meas-value-${side === 'L' ? 'left' : 'right'}`}>
        <SignedSpeed value={side === 'L' ? latestM?.left : latestM?.right} />
      </b>
      <small data-testid={`wheel-speed-cmd-value-${side === 'L' ? 'left' : 'right'}`}>
        指令 <SignedSpeed value={side === 'L' ? latestC?.left : latestC?.right} />
      </small>
    </div>
  )

  // 値が届く前も枠と「—」を出す（待ちの文は出さない。届いた瞬間に図が動かない。D106）
  return (
    <div className="mgs" data-testid="wheel-speed-view" data-has-data={hasData ? 'true' : 'false'}>
      {graph('L')}
      <span className="mgc" aria-hidden="true">
        <svg viewBox="0 0 60 60" width="44" height="44">
          <rect x="6" y="6" width="48" height="48" rx="4" style={{ fill: 'var(--robot-fp,rgba(63,138,224,.25))', stroke: 'var(--robot,#7fb4ee)' }} strokeWidth="2" />
          <path d="M20 40L30 16L40 40Z" style={{ fill: 'var(--robot,#7fb4ee)' }} />
        </svg>
        <small>m/s</small>
      </span>
      {graph('R')}
    </div>
  )
}
