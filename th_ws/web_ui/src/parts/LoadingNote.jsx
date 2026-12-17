// LoadingNote (#81) — 地図を開く待ちの共通部品（S-20/S-21/S-14）。
// 回る印 + 段の文（/slam_control/open_stage）+ 経過秒。
// 秒数は開始時刻との差で求め、段が変わっても数え直さない
// （loadingNote.js の純関数で決める）。段の文だけを aria-live に載せ、
// 秒数は aria-hidden（読み上げで毎秒割り込まない）。
// stale（古い状態）のときは回る印を止める。
import { useEffect, useRef, useState } from 'react'
import { loadingElapsedSec, loadingStartMs, loadingStageText } from './loadingNote.js'
import './LoadingNote.css'

export default function LoadingNote({
  active,
  stage,
  localizeQuality,
  stale = false,
  testId,
  variant = 'inline',
}) {
  const [nowMs, setNowMs] = useState(() => Date.now())
  const startRef = useRef(null)
  // 描画中に直す（React の「props 変化での state 調整」相当）。
  // active の間は開始時刻を保ち、段が変わっても数え直さない。起点は読み込みが始まった
  // 時刻（nowMs は画面を開いた時刻や前回の最後のままなので使わない）。
  startRef.current = loadingStartMs(startRef.current, !!active, Date.now())

  useEffect(() => {
    if (!active) return undefined
    const id = setInterval(() => setNowMs(Date.now()), 250)
    return () => clearInterval(id)
  }, [active])

  if (!active) return null
  const text = loadingStageText(stage, localizeQuality)
  const elapsedSec = loadingElapsedSec(startRef.current, nowMs)
  const className = [
    'loading-note',
    stale ? 'is-stale' : '',
    variant === 'map-overlay' ? 'loading-note-map-overlay' : '',
  ].filter(Boolean).join(' ')
  return (
    <div className={className} data-testid={testId}>
      <span className="loading-spinner" aria-hidden="true" />
      <span aria-live="polite" aria-atomic="true">{text}</span>
      <span aria-hidden="true" data-testid={testId ? `${testId}-elapsed` : undefined}>
        {`${elapsedSec} 秒`}
      </span>
    </div>
  )
}
