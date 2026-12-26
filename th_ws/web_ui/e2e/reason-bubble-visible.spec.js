// e2e/reason-bubble-visible.spec.js — 押せない理由の全部が読める（Spec-webui §3.3.3。#44・#65）。
//
// 画面に見えている「押せないボタン」を全部押し、吹き出しが (1) 画面の内側 (2) ヘッダより下
// (3) ほかの部品に覆われていない ことを、横長と縦長で確かめる。
import { test, expect } from '@playwright/test'
import { gotoScreen, gotoScreenWithOnsite, gotoScreenWithLimiter, gotoScreenWithRouteCatalog } from './helpers.js'

const SIZES = [['横長', { width: 1280, height: 800 }], ['縦長', { width: 800, height: 1280 }]]
const pin = (id, name, kind, x, y) => ({
  id, name, kind, registered_at: '', pose: { position: { x, y, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
})
const PINS = [pin('p1', '盤 A-1', 'PANEL', 2, 1), pin('p6', '待機場所', 'HOME', 0, 0)]
const NO_TARGET = { candidates: [], selected_index: -1, confidence: 0, is_lost: true, lost_reason: '' }
const ONSITE = { pins: PINS, targets: NO_TARGET, pose: { x: 0, y: 0, yaw: 0 }, mappingActive: true, openVenueMap: { success: true, message: '' } }
const session = (page, mode) => page.addInitScript((m) => {
  window.__thTestMapSession = { slot: 'VENUE', session_id: 'venue', mode: m, dirty: false, instance_id: 'x' }
}, mode)

const SCREENS = {
  'S-01（走行 ▸・経路なし）': async (page) => {
    await gotoScreenWithRouteCatalog(page, 'S01', { mode: 'IDLE', state: 'NONE' }, [])
    await page.getByTestId('s01-group-drive').click()
  },
  'S-10': async (page) => gotoScreen(page, 'S10', { mode: 'FOLLOW', state: 'SELECT', tracker_enabled: true }),
  'S-11': async (page) => gotoScreen(page, 'S11', { mode: 'MANUAL', state: 'PAUSE' }),
  'S-13': async (page) => gotoScreen(page, 'S13', { mode: 'TEACH_MANUAL', state: 'SAVED' }),
  'S-14': async (page) => gotoScreen(page, 'S14', { mode: 'REPLAY', state: 'ROUTE_SEL' }),
  'S-20（人の検出が切）': async (page) => gotoScreenWithOnsite(page, 'S20', { mode: 'PREP', state: 'MAPPING', tracker_enabled: false }, ONSITE),
  'S-20（登録の 2 点目）': async (page) => gotoScreenWithOnsite(page, 'S20', { mode: 'PREP', state: 'REG_P2', tracker_enabled: true }, ONSITE),
  'S-21（地図なし）': async (page) => { await session(page, 'UNLOADED'); await gotoScreenWithOnsite(page, 'S21', { mode: 'IDLE', state: 'NONE', tracker_enabled: true }, ONSITE) },
  'S-21（人の検出が切）': async (page) => { await session(page, 'LOCALIZING'); await gotoScreenWithOnsite(page, 'S21', { mode: 'AT_HOME', state: 'IDLE_H', tracker_enabled: false }, ONSITE) },
  'S-21（一時停止）': async (page) => { await session(page, 'LOCALIZING'); await gotoScreenWithOnsite(page, 'S21', { mode: 'PANEL_NAV', state: 'PAUSE', tracker_enabled: true }, ONSITE) },
}

// 吹き出しの見え方。覆われていないかは、試験の間だけ押せるようにして上から調べる
const probe = (page) => page.evaluate(() => {
  const all = [...document.querySelectorAll('.reason-bubble')].filter((e) => e.getClientRects().length)
  if (all.length !== 1) return [`吹き出しが ${all.length} 個`]
  const b = all[0]
  const r = b.getBoundingClientRect()
  const app = document.getElementById('app').getBoundingClientRect()
  const hdr = document.getElementById('hdr').getBoundingClientRect()
  const bad = []
  if (r.left < app.left + 1 || r.right > app.right - 1) bad.push(`横にはみ出す ${Math.round(r.left)}..${Math.round(r.right)}`)
  if (r.bottom > app.bottom - 1) bad.push(`下にはみ出す ${Math.round(r.bottom)}`)
  if (r.top < hdr.bottom - 1) bad.push(`ヘッダに重なる ${Math.round(r.top)}`)
  const text = document.createRange()
  text.selectNodeContents(b)
  const t = text.getBoundingClientRect()
  if (t.left < r.left || t.right > r.right || t.top < r.top || t.bottom > r.bottom) bad.push('文が枠から出る')
  if (getComputedStyle(b).pointerEvents !== 'none') bad.push('下のボタンを押せなくする')
  b.style.pointerEvents = 'auto'
  for (const fx of [0.02, 0.25, 0.5, 0.75, 0.98]) for (const fy of [0.15, 0.5, 0.85]) {
    const hit = document.elementFromPoint(r.left + r.width * fx, r.top + r.height * fy)
    if (!b.contains(hit)) bad.push(`覆われている ${fx},${fy}: ${hit?.dataset?.testid || hit?.id || hit?.className}`)
  }
  b.style.pointerEvents = ''
  return bad
})

const OFF = '.reason-wrap > button[aria-disabled="true"], .sr-why'

for (const [orientation, size] of SIZES) {
  for (const [name, open] of Object.entries(SCREENS)) {
    test(`${name}: 押せないボタンの理由は、切れず・隠れず・全部読める（${orientation}）`, async ({ page }) => {
      await page.setViewportSize(size)
      await open(page)
      await page.locator('#body').waitFor()
      await page.waitForTimeout(300)
      const n = await page.locator(OFF).count()
      const bad = []
      let shown = 0
      for (let i = 0; i < n; i++) {
        const btn = page.locator(OFF).nth(i)
        if (!(await btn.isVisible())) continue
        const id = await btn.getAttribute('data-testid')
        await btn.dispatchEvent('click')
        await expect(page.locator('.reason-bubble'), `${id} の理由`).toHaveCount(1)
        shown += 1
        for (const why of await probe(page)) bad.push(`${id}: ${why}`)
      }
      expect(shown, '押せないボタンが 1 つも無い（場面の作り方が古い）').toBeGreaterThan(0)
      expect(bad).toEqual([])
    })
  }
}

test('窓が開いたら、下の画面の理由は窓に被さらない。非常停止の板にも被さらない', async ({ page }) => {
  await gotoScreenWithLimiter(page, 'S11', { mode: 'MANUAL', state: 'PAUSE', zone: 'OUT', speed_limit: 'v_max' }, null)
  await page.getByTestId('s11-stop-run-stop').dispatchEvent('click')
  await expect(page.locator('.reason-bubble')).toHaveCount(1)
  await page.evaluate(() => {
    window.__thSetTestState({ mode: 'ESTOP', state: 'NONE', estop_ui: true })
  })
  const win = page.locator('.win.show').first()
  await expect(win).toBeVisible()
  const covered = await page.evaluate(() => {
    const b = document.querySelector('.reason-bubble')
    if (!b || !b.getClientRects().length) return []
    b.style.pointerEvents = 'auto'
    const out = []
    for (const el of [document.querySelector('.win.show'), document.querySelector('.estop-plate')]) {
      const r = el.getBoundingClientRect()
      for (let x = 0.05; x < 1; x += 0.1) for (let y = 0.05; y < 1; y += 0.1) {
        if (b.contains(document.elementFromPoint(r.left + r.width * x, r.top + r.height * y))) out.push(el.className)
      }
    }
    return [...new Set(out)]
  })
  expect(covered).toEqual([])
})

test('画面の大きさが変わっても、吹き出しは押したボタンについていく', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await SCREENS['S-21（地図なし）'](page)
  const btn = page.getByTestId('s21-dest-home')
  await btn.dispatchEvent('click')
  const bubble = page.getByTestId('reason-s21-dest-home')
  await expect(bubble).toBeVisible()
  await page.setViewportSize({ width: 800, height: 1280 })
  await expect.poll(async () => {
    const [a, b] = [await btn.boundingBox(), await bubble.boundingBox()]
    if (!a || !b) return 'なし'
    const gap = Math.min(Math.abs(a.y - (b.y + b.height)), Math.abs(b.y - (a.y + a.height)))
    const near = b.x < a.x + a.width && b.x + b.width > a.x
    return gap < 24 && near ? 'そば' : `離れた ${Math.round(gap)}`
  }).toBe('そば')
})
