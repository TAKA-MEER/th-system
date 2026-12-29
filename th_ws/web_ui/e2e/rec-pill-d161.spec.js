// D161（Spec-webui §3.6）: 札「経路を作成中」は丸の印を付けず、長くなってもヘッダに収まる。
// 速度制限（場内）と開発モードの札が同時に出る、いちばん混む状態で測る。
import { test, expect } from '@playwright/test'

const LAYOUTS = [
  { name: '横長', width: 1280, height: 720 },
  { name: '縦長', width: 960, height: 1280 },
]

for (const v of LAYOUTS) {
  for (const font of [null, 'xlarge']) {
    for (const mode of ['TEACH_FOLLOW', 'TEACH_MANUAL']) {
      test(`${mode} ${v.name}${font ? '・特大' : ''}: 札「経路を作成中」が丸の印なしでヘッダに収まる`, async ({ page }) => {
        await page.setViewportSize({ width: v.width, height: v.height })
        await page.addInitScript(({ f, m }) => {
          if (f) window.localStorage.setItem('th.fontScale', f)
          window.__thTestState = { mode: m, state: 'REC', zone: 'IN' }
        }, { f: font, m: mode })
        await page.goto('/?dev=1')
        const pill = page.locator('#modePill')
        await expect(pill).toHaveText('経路を作成中')
        await expect(page.locator('#zonePill')).toBeVisible()
        const g = await page.evaluate(() => {
          const r = (s) => document.querySelector(s).getBoundingClientRect()
          const p = document.querySelector('#modePill')
          const n = document.querySelector('#screenName')
          return {
            mark: getComputedStyle(p, '::before').content,
            pill: r('#modePill'), row: r('#hdr .row1'), zone: r('#zonePill'),
            oneLine: p.getClientRects().length === 1 && p.scrollWidth <= p.clientWidth + 1,
            nameCut: n.scrollWidth - n.clientWidth,
          }
        })
        expect(g.mark, '丸の印が残っている').toBe('none')
        expect(g.oneLine).toBe(true)
        expect(g.pill.right).toBeLessThanOrEqual(g.row.right + 0.5)
        expect(g.pill.top).toBeGreaterThanOrEqual(g.row.top - 0.5)
        expect(g.pill.bottom).toBeLessThanOrEqual(g.row.bottom + 0.5)
        expect(g.zone.right).toBeLessThanOrEqual(g.pill.left + 0.5)
        expect(g.nameCut, '画面の名前が切れる').toBeLessThanOrEqual(1)
      })
    }
  }
}
