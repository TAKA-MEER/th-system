// shell/StateBand.jsx — ヘッダ下段の「状態の帯」（Spec-webui.md §1.0.1。D123）。
// 何を出すかは stateBand.js、収め方は bandFit.js。ここは一覧を描くだけ。
import { useLayoutEffect, useRef } from 'react'
import { fitHint, fitWithGuide } from './bandFit.js'
import { formatBlockedElapsed } from './blockedBand.js'
import HelpTip from '../parts/HelpTip.jsx'
import { hasNotices } from './stateBand.js'
import GuideBand from './GuideBand.jsx'
import { BAND_GROUP_MARK, BAND_REROUTE, BAND_REROUTE_BUSY } from '../i18n/band.js'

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

// 測り直す。手順の案内を出している間は「？」の一言は出ない（「？」が「×」になる）
function fitAll(root, onHintFit) {
  if (!root) return
  const box = root.parentElement
  if (box.querySelector(':scope > .pg')) {
    fitWithGuide(box, root)
    return
  }
  delete box.dataset.guide
  onHintFit?.(fitHint(root))
}

// guide: 試験準備の手順の案内（GuideBand.jsx）。onHintFit(ok): 「？」の一言が帯に入ったか
export default function StateBand({
  items, recentText, onRecentClick, blockedElapsedMs = 0, onReroute, guide = null, onHintFit,
}) {
  const ref = useRef(null)
  const showRecent = !!recentText && !hasNotices(items) && !guide
  const signature = JSON.stringify([items, showRecent ? recentText : null, guide])
  const blocked = items.find((it) => it.blocked)
  const others = items.filter((it) => !it.blocked)

  // 中身が変わったら描く前に測り直す（塞がれの時間は signature に入れない）
  useLayoutEffect(() => { fitAll(ref.current, onHintFit) }, [signature, onHintFit])
  // 帯の幅（向き・「再表示」の出入り）が変わったときも測り直す
  useLayoutEffect(() => {
    if (typeof ResizeObserver === 'undefined' || !ref.current) return undefined
    const ro = new ResizeObserver(() => fitAll(ref.current, onHintFit))
    ro.observe(ref.current)
    // 案内だけのときは帯が場所を持たないので、入れ物も見る
    ro.observe(ref.current.parentElement)
    return () => ro.disconnect()
  }, [onHintFit])

  let grouped = false
  const renderItem = (it) => {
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
  }
  const recent = showRecent && (
    <button type="button" id="recentFault" data-testid="recent-fault" onClick={onRecentClick}>
      {recentText}
    </button>
  )
  const className = blocked
    ? `blocked${blocked.blocked.button ? '' : ' no-btn'}${others.length || guide ? ' has-rest' : ''}`
    : 'band-fit'
  return (
    <>
    {/* aria-atomic=false: 増えた知らせ・変わった文だけを読み、出ているものを繰り返し読まない */}
    <div id="stateBand" data-testid="state-band" ref={ref} className={className}
      role="status" aria-live="polite" aria-atomic="false">
      {blocked ? (
        <>
          {/* 塞がれの知らせは並び順に関係なく先頭に固定する（ボタンを動かさない） */}
          <div key={blocked.key} className="bi bk" data-testid="band-item" data-key={blocked.key} data-tone={blocked.tone}>
            <BandIcon name={blocked.icon} />
            <span className="bi-text">
              <span className="bk-head">
                <span className="bi-name">{blocked.name}</span>
                {/* 毎秒替わるので読み上げない */}
                <span className="bk-time" data-testid="band-blocked-time" aria-hidden="true">
                  {formatBlockedElapsed(blockedElapsedMs)}
                </span>
              </span>
              <span className="bi-next">{blocked.next}</span>
              {blocked.nextShort && <span className="bi-alt">{blocked.nextShort}</span>}
            </span>
          </div>
          {blocked.blocked.button && (
            <div className="bk-act">
              <HelpTip helpKey="reroute">
                <button type="button" className="bk-btn" data-testid="band-reroute"
                  disabled={!blocked.blocked.enabled} aria-busy={blocked.blocked.searching}
                  onClick={onReroute}>
                  {blocked.blocked.searching ? BAND_REROUTE_BUSY : BAND_REROUTE}
                </button>
              </HelpTip>
            </div>
          )}
          {others.length > 0 && <div className="band-rest band-fit">{others.map(renderItem)}</div>}
        </>
      ) : (
        <>
          {others.map(renderItem)}
          {recent}
        </>
      )}
    </div>
    {guide && <GuideBand guide={guide} />}
    </>
  )
}
