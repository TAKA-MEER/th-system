// parts/HelpLayer.jsx — ボタンの説明を描き、消す（Spec-webui §3.3.6。D141）。
// AppShell の根に 1 つ。名前・動く絵・文の箱を主表示の上に出し、相手を黒い枠で囲んで三角か線でつなぐ。
// 置き場所と線は helpPlace.js（DOM を見ない）が決め、ここは測って描くだけ。
//
// 消すのは: × ／ ほかの所を押した（その押下は飲み込まない）／ 画面が変わった ／
// 相手のボタンが消えた ／ 窓（非常停止・確認など）が新しく出た。
// マウスで出したものは、外したときに HelpTip が消す。
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { helpText } from '../i18n/help.js'
import { closeHelp, useHelp } from './helpStore.js'
import { placeHelp } from './helpPlace.js'
import HelpArt, { HELP_ART } from './helpArt/index.jsx'

const WINDOWS = '.win.show, #winGuide.show, #jogWin.show, #release.show'
// 説明を重ねない相手（右列は入れ物ごと）
const HARD = '#hdr, .rcol, .stoprun, .stick, .pfoot .btn, .hold-btn, .win.show, #winGuide.show, #jogWin.show, #release.show'
const SOFT = 'button, input, select, a[href], [role="button"]'
const MARGIN = 8
const MARK_PAD = 4
const COST_WIDE = 300 // ふだんは縦の箱
const REPLACE_MS = 150 // 画面が変わったときに置き直す間隔

// 囲む相手。.help-wrap は display:contents の所や、中のボタンより広い所があるので、中身の方を見る
function boxOf(el) {
  const only = el.childElementCount === 1 ? el.firstElementChild : null
  if (only?.classList.contains('reason-wrap')) return only.querySelector(':scope > button') ?? only
  return only ?? (el.getClientRects().length > 0 ? el : el.firstElementChild)
}

function intersection(a, b) {
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  return { x, y, w: Math.min(a.x + a.w, b.x + b.w) - x, h: Math.min(a.y + a.h, b.y + b.h) - y }
}

// 画面の実寸 → #app の中の論理座標（拡大を戻す）
function measureWith(app) {
  const a = app.getBoundingClientRect()
  const k = a.width / app.offsetWidth || 1
  return (el) => {
    const r = el.getBoundingClientRect()
    return { x: (r.left - a.left) / k, y: (r.top - a.top) / k, w: r.width / k, h: r.height / k }
  }
}

// スクロールで隠れた分を除いた、相手の見えている所
function visibleRect(el, app, rect) {
  let r = rect(el)
  for (let p = el.parentElement; p && p !== app; p = p.parentElement) {
    if (getComputedStyle(p).overflow !== 'visible') r = intersection(r, rect(p))
  }
  return r
}

const round = (r) => [r.x, r.y, r.w, r.h].map(Math.round).join(',')

// 相手・ほかのボタン・重ねてはいけない所を測る
function survey(anchorEl, app) {
  const rect = measureWith(app)
  const target = boxOf(anchorEl)
  const anchor = visibleRect(target, app, rect)
  const shown = (el) => el.getClientRects().length > 0 && !el.closest('[data-help-layer]')
  const hard = [...app.querySelectorAll(HARD)]
    .filter((el) => shown(el) && !(target.contains(el) && el !== target)).map(rect)
  const soft = [...app.querySelectorAll(SOFT)]
    .filter((el) => shown(el) && !target.contains(el) && !el.contains(target))
    .map((el) => ({ ...rect(el), field: el.matches('input, select') }))
    .filter((r) => r.w > 0 && r.h > 0)
  const layout = anchorEl.closest('.layout') ?? app.querySelector('#body .layout')
  const mainEl = layout?.querySelector('[data-pos="main"], [data-pos="body"] .pbody') ?? app.querySelector('#body')
  const body = rect(app.querySelector('#body') ?? app)
  const area = { x: body.x + MARGIN, y: body.y + MARGIN, w: body.w - 2 * MARGIN, h: body.h - 2 * MARGIN }
  const main = intersection(rect(mainEl), area)
  return { anchor, hard, soft, area, main, app: { w: app.offsetWidth, h: app.offsetHeight } }
}

// 縦の箱（絵の下に文）と横の箱（絵の右に文）をためして安い方。どちらも置けないときだけ絵を省く。
// × や字の大きさで変わるので、箱は毎回測る
function solve(help, pop) {
  const app = pop.offsetParent
  if (!app || !boxOf(help.anchorEl)) return null
  const s = survey(help.anchorEl, app)
  const signature = [round(s.anchor), round(s.main), ...s.hard.map(round), ...s.soft.map(round)].join('|')
  return {
    signature,
    place() {
      const attempt = (shape) => {
        pop.dataset.shape = shape
        const spot = placeHelp({ size: { w: pop.offsetWidth, h: pop.offsetHeight }, ...s })
        return spot && { ...spot, shape }
      }
      const tall = attempt('tall')
      const wide = attempt('wide')
      const spot = (tall && wide ? (wide.cost + COST_WIDE < tall.cost ? wide : tall) : tall ?? wide) ?? attempt('text')
      pop.dataset.shape = spot?.shape ?? 'text'
      return { anchor: s.anchor, app: s.app, spot: spot ?? { x: s.main.x, y: s.main.y, line: null, triangle: null } }
    },
  }
}

const path = (pts) => pts.map((p) => p.map((v) => Math.round(v * 10) / 10).join(',')).join(' ')

export default function HelpLayer({ screenId }) {
  const help = useHelp()
  const popRef = useRef(null)
  const signatureRef = useRef(null)
  const [view, setView] = useState(null)

  useEffect(() => () => closeHelp(), [screenId])

  // 置き直すのは、相手や周りのボタンが動いたときだけ（同じなら計算しない）
  const layout = useCallback(() => {
    const solved = help && popRef.current ? solve(help, popRef.current) : null
    if (!solved) { signatureRef.current = null; setView(null); return }
    if (solved.signature === signatureRef.current) return
    signatureRef.current = solved.signature
    setView(solved.place())
  }, [help])

  useLayoutEffect(() => {
    signatureRef.current = null
    layout()
  }, [layout])

  useEffect(() => {
    if (!help) return undefined
    const { anchorEl } = help
    // ほかの所を押したら消すだけ。押下は止めないので、ほかのボタンは 1 回で効く
    const onDown = (e) => { if (!popRef.current?.contains(e.target)) closeHelp() }
    document.addEventListener('pointerdown', onDown, true)
    const before = new Set(document.querySelectorAll(WINDOWS))
    const check = () => {
      const gone = !anchorEl.isConnected || !(boxOf(anchorEl)?.getClientRects().length > 0)
      const covered = [...document.querySelectorAll(WINDOWS)]
        .some((w) => !before.has(w) && !w.contains(anchorEl))
      if (gone || covered) { closeHelp(); return false }
      return true
    }
    let timer = null
    const later = () => {
      if (timer == null) timer = setTimeout(() => { timer = null; layout() }, REPLACE_MS)
    }
    const observer = new MutationObserver(() => { if (check()) later() })
    observer.observe(document.getElementById('app') ?? document.body, {
      subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'],
    })
    window.addEventListener('resize', later)
    document.addEventListener('scroll', later, true)
    check()
    return () => {
      clearTimeout(timer)
      document.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('resize', later)
      document.removeEventListener('scroll', later, true)
      observer.disconnect()
    }
  }, [help, layout])

  if (!help) return null
  const [title, ...rest] = (helpText(help.key) ?? '').split('\n')
  const body = rest.join('\n')
  const { anchor, spot, app } = view ?? {}
  return (
    <>
      <div
        ref={popRef}
        // マウスで出たものは下のボタンをふさがない（× も出さない。外せば消える）
        className={`help-pop${help.via === 'mouse' ? ' hover' : ''}`}
        style={spot ? { left: spot.x, top: spot.y } : { visibility: 'hidden', left: 0, top: 0 }}
        role="tooltip"
        data-help-layer=""
        data-testid={`help-${help.key}`}
      >
        <span className="help-title">{title}</span>
        <HelpArt scene={HELP_ART[help.key]} />
        {body && <span className="help-body">{body}</span>}
        {help.via === 'touch' && (
          <button type="button" className="help-close" aria-label="ヘルプを閉じる" onClick={closeHelp}>×</button>
        )}
      </div>
      {anchor && (
        <>
          <div className="help-mark" data-help-layer="" data-testid="help-mark" aria-hidden="true"
            style={{
              left: anchor.x - MARK_PAD, top: anchor.y - MARK_PAD,
              width: anchor.w + 2 * MARK_PAD, height: anchor.h + 2 * MARK_PAD,
            }} />
          {(spot.line || spot.triangle) && (
            <svg className="help-link" data-help-layer="" data-testid="help-link" aria-hidden="true"
              data-points={path(spot.line ?? spot.triangle)} data-kind={spot.line ? 'line' : 'triangle'}
              width={app.w} height={app.h} viewBox={`0 0 ${app.w} ${app.h}`}>
              {spot.line ? (
                <>
                  <polyline className="halo" points={path(spot.line)} />
                  <polyline points={path(spot.line)} />
                </>
              ) : <polygon points={path(spot.triangle)} />}
            </svg>
          )}
        </>
      )}
    </>
  )
}
