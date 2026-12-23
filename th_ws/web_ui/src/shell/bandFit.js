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
  const items = [...band.querySelectorAll('.bi:not([hidden])')]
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

// ── 知らせのほかに出すもの（試験準備の手順の案内・「？」の一言）との譲り合い ──
// 機体からの知らせが先。出したことで知らせが縮むなら、出すものの方を縮める・よそへ出す。

// 塞がれの知らせがあるときは、ほかの知らせの箱だけを収める（塞がれの列は幅が固定）
export function fitStateBand(root) {
  const blocked = root.querySelector('.bk')
  if (!blocked) { fitBand(root); return }
  // 向きや幅で収まり方が替わるので、毎回すべて出した形から測る
  delete root.dataset.rows
  delete root.dataset.wrap
  root.style.removeProperty('--band-fs')
  root.style.removeProperty('--bi-h')
  fitBlocked(blocked)
  const rest = root.querySelector('.band-rest')
  if (rest) fitBand(rest, { stacked: false })
}

// 知らせの収まり方。大きいほど縮めている: 折り返し → 名前の字の大きさ → 省いた・短くした文の数
function squeeze(root) {
  const box = root.querySelector('.band-rest') ?? root
  const count = (sel) => root.querySelectorAll(`.bi:not([data-key="help_hint"])${sel}`).length
  return {
    wrap: box.dataset.wrap !== undefined ? 1 : 0,
    fs: parseFloat(box.style.getPropertyValue('--band-fs')) || NAME_SIZES[0],
    cut: count('[data-nonext]') * 2 + count('[data-short]:not([data-nonext])'),
  }
}
const sameName = (a, b) => a.wrap <= b.wrap && a.fs >= b.fs
const noWorse = (a, b) => sameName(a, b) && a.cut <= b.cut

// 「？」の一言。知らせを縮めずに入るなら帯に、入らなければ隠して false（呼ぶ側が「？」のそばに出す）
export function fitHint(root) {
  const hint = root.querySelector('.bi[data-key="help_hint"]')
  if (!hint) { fitStateBand(root); return true }
  hint.hidden = true
  fitStateBand(root)
  const alone = !root.querySelector('.bi:not([hidden])')
  const before = squeeze(root)
  hint.hidden = false
  fitStateBand(root)
  if (alone || noWorse(squeeze(root), before)) return true
  hint.hidden = true
  fitStateBand(root)
  return false
}

// 手順の案内。box = #faultBox。形は data-guide（theme.css）:
//   full = 知らせなし／compact = 絵と文を省く／mini = 「手順 2 / 4」だけ
export function fitWithGuide(box, root) {
  const items = root.querySelectorAll('.bi')
  if (!items.length) { box.dataset.guide = 'full'; return }
  box.dataset.guide = 'off'
  fitStateBand(root)
  const before = squeeze(root)
  const blocked = root.querySelector('.bk')
  const attempt = (form) => {
    box.dataset.guide = form
    if (blocked) placeBesideBlocked(box, root, blocked)
    fitStateBand(root)
    return squeeze(root)
  }
  // 塞がれの知らせのほかにも知らせがあれば、残りの場所はそちらに使う
  if (!(blocked && items.length > 1)) {
    const after = attempt('compact')
    if (items.length === 1 ? sameName(after, before) : noWorse(after, before)) return
  }
  attempt('mini')
}

// 塞がれの知らせとボタンの場所は動かさない（D136）。案内は残りの所（横長は右、縦長は知らせの下）に重ねる
function placeBesideBlocked(box, root, blocked) {
  const guide = box.querySelector('.pg')
  const k = root.getBoundingClientRect().width / root.offsetWidth || 1
  const b = box.getBoundingClientRect()
  const band = root.getBoundingClientRect()
  const own = blocked.getBoundingClientRect()
  const act = root.querySelector('.bk-act')?.getBoundingClientRect()
  const portrait = box.closest('#stage')?.dataset.orientation === 'portrait'
  const left = portrait ? own.left : (act ?? own).right
  guide.style.setProperty('--pg-left', `${(left - b.left) / k}px`)
  guide.style.setProperty('--pg-top', `${portrait ? (own.bottom - b.top) / k : 0}px`)
  guide.style.setProperty('--pg-right', `${(b.right - band.right) / k}px`)
}
