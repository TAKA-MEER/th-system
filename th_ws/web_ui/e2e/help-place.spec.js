// e2e/help-place.spec.js — ボタンの説明の置き場所（Spec-webui §3.3.6。D141）。
// 説明のある全部のボタンで、横長・縦長 × 文字サイズ標準・特大で実際に出し、
//   ヘッダ・右列・停止する・スティック・下端のボタン・相手の上に重ならない／画面の外へ出ない／
//   字が切れない／線（または三角）が相手に届き、ほかのボタンの上を通らない
// を測る。画面と鍵の一覧は helpPlaceCases.js。
import { test, expect } from '@playwright/test'
import { CASES, ALL_KEYS, NOT_SHOWN, openCase, showHelp, hideHelp } from './helpPlaceCases.js'

// 端末の実寸。論理の大きさは 1280×720／960×1536 になる
const SIZES = [
  { name: '横長', width: 1280, height: 720 },
  { name: '縦長', width: 800, height: 1280 },
]

test('説明のある全部の鍵を、どこかの場面で見ている', () => {
  const listed = new Set(CASES.flatMap((c) => c[5]))
  expect(ALL_KEYS.filter((k) => !listed.has(k) && !NOT_SHOWN.includes(k))).toEqual([])
})

function inspect(key) {
  const rect = (el) => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom } }
  const hit = (a, b, p = 0) => a.l < b.r - p && a.r > b.l + p && a.t < b.b - p && a.b > b.t + p
  const out = []
  const pop = document.querySelector(`[data-testid="help-${key}"]`)
  const mark = document.querySelector('[data-testid="help-mark"]')
  if (!pop || !mark) return [`${key}: 出ていない`]
  const box = rect(pop)
  const app = rect(document.getElementById('app'))
  const hdr = rect(document.getElementById('hdr'))
  const m = rect(mark)
  const target = [...document.querySelectorAll(`[data-help-key="${key}"]`)]
    .map((e) => (e.childElementCount === 1 || !e.getClientRects().length ? e.firstElementChild : e))
    .find((e) => e?.getClientRects().length && hit(rect(e), m))
  if (!target) return [`${key}: 枠の中に相手が無い`]
  const inside = box.l >= m.l && box.r <= m.r && box.t >= m.t && box.b <= m.b
  if (getComputedStyle(pop).visibility !== 'visible') out.push('見えない')
  if (box.l < app.l || box.r > app.r || box.b > app.b || box.t < hdr.b) out.push('画面の外・ヘッダに重なる')
  if (hit(box, m) && !inside) out.push('相手に重なる')
  for (const sel of ['.rcol', '.stoprun', '.stick', '.pfoot .btn', '.hold-btn', '#jogWin.show', '#estopBtn']) {
    for (const el of document.querySelectorAll(sel)) {
      if (el.getClientRects().length && !target.contains(el) && hit(box, rect(el))) out.push(`${sel} に重なる`)
    }
  }
  if (pop.scrollHeight > pop.clientHeight + 1 || pop.scrollWidth > pop.clientWidth + 1) out.push('字が切れる')
  if (!pop.querySelector('.ha-art')?.getClientRects().length) out.push('絵が無い')
  // 線・三角
  const link = document.querySelector('[data-testid="help-link"]')
  if (!link && !inside) out.push('つながっていない')
  let covered = 0
  const buttons = [...document.querySelectorAll('button, input, [role="button"], .stoprun, .stick')]
    .filter((e) => e.getClientRects().length && !e.closest('[data-help-layer]') && !target.contains(e) && !e.contains(target))
  for (const b of buttons) if (b.closest('#body, .win, #jogWin') && hit(box, rect(b), 1)) covered += 1
  if (link) {
    const k = (app.r - app.l) / document.getElementById('app').offsetWidth
    const pts = link.dataset.points.split(' ').map((p) => p.split(',').map(Number)).map(([x, y]) => [app.l + x * k, app.t + y * k])
    const path = link.dataset.kind === 'line' ? pts : [[(pts[0][0] + pts[1][0]) / 2, (pts[0][1] + pts[1][1]) / 2], pts[2]]
    const near = ([x, y], r) => x >= r.l - 3 && x <= r.r + 3 && y >= r.t - 3 && y <= r.b + 3
    const ends = [path[0], path[path.length - 1]]
    if (!ends.some((p) => near(p, m)) || !ends.some((p) => near(p, box))) out.push('線の端が届いていない')
    for (let i = 1; i < path.length; i += 1) {
      const n = Math.ceil(Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]) / 2)
      for (let s = 0; s <= n; s += 1) {
        const x = path[i - 1][0] + ((path[i][0] - path[i - 1][0]) * s) / n
        const y = path[i - 1][1] + ((path[i][1] - path[i - 1][1]) * s) / n
        // 線・三角は隣のボタンの縁（字の無い所）に少しかかってよい
        const e = (link.dataset.kind === 'line' ? 4 : 12) * k
        const on = buttons.find((b) => { if (b.matches('input')) return false; const r = rect(b); return x > r.l + e && x < r.r - e && y > r.t + e && y < r.b - e })
        if (on) { out.push(`線が「${on.textContent.trim() || on.className}」の上を通る`); i = path.length; break }
      }
    }
  }
  return [...new Set(out)].map((o) => `${key}: ${o}`).concat(covered > 3 ? [`${key}: ほかのボタンを ${covered} 個ふさぐ`] : [])
}

for (const size of SIZES) {
  for (const font of ['normal', 'xlarge']) {
    for (const c of CASES) {
      test(`${c[0]}（${size.name}・${font}）`, async ({ page }) => {
        await page.setViewportSize({ width: size.width, height: size.height })
        await openCase(page, c, font)
        const bad = []
        for (const key of c[5]) {
          if (!await showHelp(page, key)) { bad.push(`${key}: ボタンが無い`); continue }
          bad.push(...await page.evaluate(inspect, key))
          if (process.env.HELP_SHOTS) await page.screenshot({ path: `${process.env.HELP_SHOTS}/${size.name}-${font}-${c[0]}-${key}.png` })
          await hideHelp(page)
        }
        expect(bad).toEqual([])
      })
    }
  }
}
