// shell/StateBand.jsx — ヘッダ下段の「状態の帯」（Spec-webui.md §1.0.1。D123）。
// 何を出すかは stateBand.js、収め方は bandFit.js。ここは一覧を描くだけ。
import { useLayoutEffect, useRef } from 'react'
import { fitBand } from './bandFit.js'
import { hasNotices } from './stateBand.js'
import { BAND_GROUP_MARK } from '../i18n/band.js'

// 赤は ×、黄は !、終わった白は ✓（待てばよい白と非常停止は印なし）
const ICON_PATHS = {
  ng: <><rect x="2.5" y="2.5" width="19" height="19" rx="3" /><path d="M7.5 7.5l9 9M16.5 7.5l-9 9" /></>,
  warn: <><rect x="2.5" y="2.5" width="19" height="19" rx="3" /><path d="M12 6.5v7" /><circle cx="12" cy="17.5" r=".8" fill="currentColor" /></>,
  done: <><circle cx="12" cy="12" r="9.5" /><path d="M7.5 12.5l3 3 6-6.5" /></>,
}

function BandIcon({ name }) {
  if (!ICON_PATHS[name]) return null
  return (
    <svg className="bi-ic" data-icon={name} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICON_PATHS[name]}
    </svg>
  )
}

export default function StateBand({ items, recentText, onRecentClick }) {
  const ref = useRef(null)
  const showRecent = !!recentText && !hasNotices(items)
  const signature = JSON.stringify([items, showRecent ? recentText : null])

  // 中身が変わったら描く前に測り直す
  useLayoutEffect(() => { fitBand(ref.current) }, [signature])
  // 帯の幅（向き・「再表示」の出入り）が変わったときも測り直す
  useLayoutEffect(() => {
    if (typeof ResizeObserver === 'undefined' || !ref.current) return undefined
    const ro = new ResizeObserver(() => fitBand(ref.current))
    ro.observe(ref.current)
    return () => ro.disconnect()
  }, [])

  let grouped = false
  return (
    // aria-atomic=false: 増えた知らせ・変わった文だけを読み、出ているものを繰り返し読まない
    <div id="stateBand" data-testid="state-band" ref={ref} role="status" aria-live="polite" aria-atomic="false">
      {items.map((it) => {
        const mark = it.group === 'link' && !grouped
        if (mark) grouped = true
        return (
          <div
            key={it.key}
            id={it.key === 'auto_brake_off' ? 'autoBrakeOff' : undefined}
            className={`bi${it.lead ? ' lead' : ''}`}
            data-testid="band-item"
            data-key={it.key}
            data-tone={it.tone}
          >
            {mark && <span className="bi-mark" aria-hidden="true">{BAND_GROUP_MARK}</span>}
            <BandIcon name={it.icon} />
            <span className="bi-text">
              <span className="bi-name">{it.name}</span>
              {it.next && <span className="bi-next">{it.next}</span>}
              {it.nextShort && <span className="bi-alt">{it.nextShort}</span>}
            </span>
          </div>
        )
      })}
      {showRecent && (
        <button type="button" id="recentFault" data-testid="recent-fault" onClick={onRecentClick}>
          {recentText}
        </button>
      )}
    </div>
  )
}
