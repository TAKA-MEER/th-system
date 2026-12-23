// parts/anchorRect.js — 画面の中のボタンの位置を、#app の中の論理座標で測る。
// ボタンの説明の枠と線（HelpLayer.jsx）と、手順の案内の緑の枠（GuideFrames.jsx）が使う。

// 囲む相手。.help-wrap は display:contents の所や、中のボタンより広い所があるので、中身の方を見る
export function boxOf(el) {
  const only = el.childElementCount === 1 ? el.firstElementChild : null
  if (only?.classList.contains('reason-wrap')) return only.querySelector(':scope > button') ?? only
  return only ?? (el.getClientRects().length > 0 ? el : el.firstElementChild)
}

export function intersection(a, b) {
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  return { x, y, w: Math.min(a.x + a.w, b.x + b.w) - x, h: Math.min(a.y + a.h, b.y + b.h) - y }
}

// 画面の実寸 → #app の中の論理座標（拡大を戻す）
export function measureWith(app) {
  const a = app.getBoundingClientRect()
  const k = a.width / app.offsetWidth || 1
  return (el) => {
    const r = el.getBoundingClientRect()
    return { x: (r.left - a.left) / k, y: (r.top - a.top) / k, w: r.width / k, h: r.height / k }
  }
}

// スクロールで隠れた分を除いた、相手の見えている所
export function visibleRect(el, app, rect) {
  let r = rect(el)
  for (let p = el.parentElement; p && p !== app; p = p.parentElement) {
    if (getComputedStyle(p).overflow !== 'visible') r = intersection(r, rect(p))
  }
  return r
}
