// parts/ReasonBubble.jsx — 押せない理由の吹き出し（Spec-webui §3.3.3）。
// #app の直下に描き、親の overflow と重なり順に左右されないようにする。
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { measureWith } from './anchorRect.js'
import { reasonPlace } from './reasonPlace.js'

// 画面が縮小されていると、同じ場所でも測るたびに小数が揺れる。等号で比べると描き直しが止まらない
const near = (a, b) => Math.abs(a - b) < 0.5
const samePlace = (a, b) => a && b
  && near(a.x, b.x) && near(a.y, b.y) && a.side === b.side && near(a.arrowX, b.arrowX) && a.inWin === b.inWin

export default function ReasonBubble({ anchorRef, testId, children }) {
  const bubbleRef = useRef(null)
  const [place, setPlace] = useState(null)
  // 相手が見えなくなったら DOM から消す（初回だけは測るために描く）
  const [gone, setGone] = useState(false)
  const rafRef = useRef(0)

  const measureNow = useCallback(() => {
    const button = anchorRef?.current
    const app = button?.closest?.('#app') ?? document.getElementById('app')
    if (!button || !app) return
    if (!button.isConnected || button.getClientRects().length === 0) {
      setGone(true)
      setPlace(null)
      return
    }
    setGone(false)
    const bubble = bubbleRef.current
    if (!bubble) return

    const rect = measureWith(app)
    const b = rect(button)
    const size = rect(bubble)
    const hdr = document.getElementById('hdr')
    const h = hdr ? rect(hdr) : { y: 0, h: 0 }
    const top = h.y + h.h
    const frame = { x: 0, y: top, w: app.offsetWidth, h: app.offsetHeight - top }
    if (size.w <= 0 || size.h <= 0) return
    const p = reasonPlace({ button: b, bubble: { w: size.w, h: size.h }, frame })
    const next = { ...p, inWin: !!button.closest('.win') }
    setPlace((prev) => (samePlace(prev, next) ? prev : next))
  }, [anchorRef])

  const schedule = useCallback(() => {
    if (rafRef.current) return
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0
      measureNow()
    })
  }, [measureNow])

  // 親が描き直されたときも測り直す（同じ位置なら state を変えない）
  useLayoutEffect(() => { if (!gone) measureNow() })

  useEffect(() => {
    const button = anchorRef?.current
    const app = button?.closest?.('#app') ?? document.getElementById('app')
    if (!button || !app) return undefined

    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null
    observer?.observe(button)
    observer?.observe(app)
    if (!gone && bubbleRef.current) observer?.observe(bubbleRef.current)
    const mutations = new MutationObserver(schedule)
    mutations.observe(app, {
      subtree: true, childList: true, attributes: true,
      attributeFilter: ['class', 'style', 'hidden'], characterData: true,
    })
    window.addEventListener('resize', schedule)
    window.visualViewport?.addEventListener('resize', schedule)
    document.addEventListener('scroll', schedule, true)
    measureNow()

    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
      rafRef.current = 0
      observer?.disconnect()
      mutations.disconnect()
      window.removeEventListener('resize', schedule)
      window.visualViewport?.removeEventListener('resize', schedule)
      document.removeEventListener('scroll', schedule, true)
    }
  }, [anchorRef, gone, measureNow, schedule])

  if (gone) return null
  const below = place?.side === 'below'
  return createPortal(
    <span
      ref={bubbleRef}
      className={`reason-bubble${below ? ' below' : ''}`}
      data-testid={testId}
      data-in-win={place?.inWin ? '' : undefined}
      style={{
        left: place ? `${place.x}px` : 0,
        top: place ? `${place.y}px` : 0,
        '--reason-arrow-x': place ? `${place.arrowX}px` : '50%',
        visibility: place ? 'visible' : 'hidden',
      }}
    >
      {children}
    </span>,
    document.getElementById('app') ?? document.body,
  )
}
