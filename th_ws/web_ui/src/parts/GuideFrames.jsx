// parts/GuideFrames.jsx — 手順の案内で、次に押すボタンを囲む緑の枠（Spec-webui §3.3.6・§3.3.4。D140）。
// 相手は data-help-key か data-guide-target の名前で探す。押下は通し、画面は暗くしない。
// 相手が無い・窓などで隠れているときは出さない。ボタンの説明の黒い枠より外側に描く。
import { useEffect, useRef, useState } from 'react'
import { boxOf, measureWith, visibleRect } from './anchorRect.js'

const PAD = 11
const REFRESH_MS = 150

function find(app, key) {
  const wrap = [...app.querySelectorAll(`[data-guide-target="${key}"], [data-help-key="${key}"]`)]
    .find((el) => (el.dataset.guideTarget ? el : boxOf(el))?.getClientRects().length > 0)
  return wrap && (wrap.dataset.guideTarget ? wrap : boxOf(wrap))
}

// 真ん中を押したときに相手へ届くか（窓・吹き出しの下に隠れていないか）
function reachable(el) {
  const r = el.getBoundingClientRect()
  const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
  return !!top && (el.contains(top) || top.contains(el) || !!top.closest('[data-help-layer]'))
}

function measure(app, targets) {
  const rect = measureWith(app)
  // ヘッダの下に隠れないよう、枠の上端は本文の中に収める（左上の操作バーのボタンは本文の上端から 6 px）
  const top = rect(app.querySelector('#body') ?? app).y
  return targets.flatMap((key) => {
    const el = find(app, key)
    if (!el || !reachable(el)) return []
    const r = visibleRect(el, app, rect)
    if (r.w < 8 || r.h < 8) return []
    const y = Math.round(Math.max(top, r.y - PAD))
    return [{ key, left: Math.round(r.x - PAD), top: y, width: Math.round(r.w + 2 * PAD), height: Math.round(r.y + r.h + PAD - y) }]
  })
}

export default function GuideFrames({ targets }) {
  const ref = useRef(null)
  const [frames, setFrames] = useState([])
  const signature = targets.join(',')

  useEffect(() => {
    const app = ref.current?.closest('#app')
    if (!app || !signature) { setFrames([]); return undefined }
    let last = ''
    let timer = null
    const update = () => {
      timer = null
      const next = measure(app, signature.split(','))
      const key = JSON.stringify(next)
      if (key !== last) { last = key; setFrames(next) }
    }
    const later = () => { if (timer == null) timer = setTimeout(update, REFRESH_MS) }
    const observer = new MutationObserver(later)
    observer.observe(app, {
      subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'data-help-key'],
    })
    window.addEventListener('resize', later)
    document.addEventListener('scroll', later, true)
    update()
    return () => {
      clearTimeout(timer)
      observer.disconnect()
      window.removeEventListener('resize', later)
      document.removeEventListener('scroll', later, true)
    }
  }, [signature])

  return (
    <div ref={ref} aria-hidden="true">
      {frames.map(({ key, ...style }) => (
        <div key={key} className="guide-frame" data-testid="guide-frame" data-target={key} style={style} />
      ))}
    </div>
  )
}
