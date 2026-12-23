// parts/HelpLayer.jsx — ボタンの説明を描き、消す（Spec-webui §3.3.6。D141）。
// AppShell の根に 1 つ。見た目は仮（主表示の左上に文だけの箱。ボタンを指す線は後で作る）。
//
// 消すのは: × ／ ほかの所を押した（その押下は飲み込まない）／ 画面が変わった ／
// 相手のボタンが消えた ／ 窓（非常停止・確認など）が新しく出た。
// マウスで出したものは、外したときに HelpTip が消す。
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { helpText } from '../i18n/help.js'
import { closeHelp, useHelp } from './helpStore.js'

const WINDOWS = '.win.show, #winGuide.show, #jogWin.show, #release.show'

// .help-wrap は display:contents の所があり、そのときは箱を持たない
function boxOf(el) {
  return el.getClientRects().length > 0 ? el : el.firstElementChild
}

// 主表示の左上。相手のボタンに重なるなら左下。座標は #app の中の論理座標（拡大を戻す）。
function place(anchorEl, popEl) {
  const app = popEl.offsetParent
  if (!app) return null
  const layout = anchorEl.closest('.layout') ?? app.querySelector('#body .layout')
  const main = layout?.querySelector('[data-pos="main"], [data-pos="body"] .pbody')
    ?? app.querySelector('#body')
  const a = app.getBoundingClientRect()
  const scale = a.width / app.offsetWidth || 1
  const m = main.getBoundingClientRect()
  const b = boxOf(anchorEl)?.getBoundingClientRect()
  const left = (m.left - a.left) / scale + 8
  const width = Math.min(300, m.width / scale - 16)
  let top = (m.top - a.top) / scale + 8
  popEl.style.width = `${width}px`
  const height = popEl.offsetHeight
  if (b) {
    const x = (b.left - a.left) / scale
    const y = (b.top - a.top) / scale
    if (x < left + width && x + b.width / scale > left && y < top + height && y + b.height / scale > top) {
      top = Math.max(top, (m.bottom - a.top) / scale - 8 - height)
    }
  }
  return { left, top, width }
}

export default function HelpLayer({ screenId }) {
  const help = useHelp()
  const popRef = useRef(null)
  const [pos, setPos] = useState(null)

  useEffect(() => () => closeHelp(), [screenId])

  useLayoutEffect(() => {
    setPos(help && popRef.current ? place(help.anchorEl, popRef.current) : null)
  }, [help])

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
      if (gone || covered) closeHelp()
    }
    const observer = new MutationObserver(check)
    observer.observe(document.getElementById('app') ?? document.body, {
      subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'],
    })
    check()
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      observer.disconnect()
    }
  }, [help])

  if (!help) return null
  const [title, ...rest] = (helpText(help.key) ?? '').split('\n')
  const body = rest.join('\n')
  return (
    <div
      ref={popRef}
      // マウスで出たものは下のボタンをふさがない（× も出さない。外せば消える）
      className={`help-pop${help.via === 'mouse' ? ' hover' : ''}`}
      style={pos ?? { visibility: 'hidden' }}
      role="tooltip"
      data-testid={`help-${help.key}`}
    >
      <span className="help-title">{title}</span>
      {body && <span className="help-body">{body}</span>}
      {help.via === 'touch' && (
        <button type="button" className="help-close" aria-label="ヘルプを閉じる" onClick={closeHelp}>×</button>
      )}
    </div>
  )
}
