// shell/bandFit.js — 状態の帯を実際の幅を測って収める（Spec-webui.md §1.0.1）。
// 文字数では決めない。React が持たない属性だけを書き換えるので、描く前に済み、点滅しない。
//
// 入りきらないときは「次にすること」を白→黄→赤の後ろの順に、まず短い形へ替え、次に省く。それでも足りなければ
// 名前の字を 15 px まで縮める・段を増やす。名前は省略記号にも切り落としにもしない。
const NAME_SIZES = [20, 18, 16, 15]
const MAX_ROWS = 4

function fits(band, items) {
  if (band.scrollWidth > band.clientWidth || band.scrollHeight > band.clientHeight) return false
  return items.every((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)
}

function apply(band, items, rows, size, omitted, shortened = new Set()) {
  band.dataset.rows = String(rows)
  band.style.setProperty('--band-fs', `${size}px`)
  if (rows > 1) band.style.setProperty('--bi-h', `${Math.floor(band.clientHeight / rows)}px`)
  else band.style.removeProperty('--bi-h')
  for (const el of items) {
    el.toggleAttribute('data-nonext', omitted.has(el))
    el.toggleAttribute('data-short', shortened.has(el))
  }
}

// 塞がれの知らせ（幅は固定）: 高さに入らなければ 2 行目を短い形にし、それでも入らなければ省く
export function fitBlocked(el) {
  if (!el) return
  el.removeAttribute('data-short')
  el.removeAttribute('data-nonext')
  if (el.scrollHeight <= el.clientHeight) return
  if (el.querySelector('.bi-alt')) {
    el.setAttribute('data-short', '')
    if (el.scrollHeight <= el.clientHeight) return
  }
  el.setAttribute('data-nonext', '')
}

// stacked: false は、塞がれの知らせの下・右に残った箱（縦長でも 1 段から始める）
export function fitBand(band, { stacked = true } = {}) {
  if (!band) return
  const items = [...band.querySelectorAll('.bi')]
  delete band.dataset.wrap
  const portrait = band.closest('#stage')?.dataset.orientation === 'portrait'
    || (!band.closest('#stage') && window.innerHeight > window.innerWidth)
  // 縦長は 2 段に積む（1 件だけなら 1 段）
  const baseRows = stacked && portrait && items.length > 1 ? 2 : 1
  const order = ['white', 'yellow', 'red'].flatMap((tone) =>
    items.filter((el) => el.dataset.tone === tone && el.querySelector('.bi-next')).reverse())
  const shortable = order.filter((el) => el.querySelector('.bi-alt'))
  // 長い形 → 短い形 → 省く
  const steps = [
    ...shortable.map((el) => ({ el, omit: false })),
    ...order.map((el) => ({ el, omit: true })),
  ]
  for (let rows = baseRows; rows <= MAX_ROWS; rows += 1) {
    for (const size of NAME_SIZES) {
      for (let n = 0; n <= steps.length; n += 1) {
        const done = steps.slice(0, n)
        apply(band, items, rows, size,
          new Set(done.filter((s) => s.omit).map((s) => s.el)),
          new Set(done.filter((s) => !s.omit).map((s) => s.el)))
        if (fits(band, items)) return
      }
    }
  }
  // 1 つの名前が幅より長い（長い経路名など）: 切らずに折り返す
  band.dataset.wrap = ''
  for (const rows of [baseRows, 2, 3, MAX_ROWS]) {
    apply(band, items, Math.max(rows, baseRows), NAME_SIZES[NAME_SIZES.length - 1], new Set(order))
    if (fits(band, items)) return
  }
}
