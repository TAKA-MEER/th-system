// D124（Spec-webui §3.3.1）: 故障・切断の印（×）と異常の窓（W-1）の枠・印は赤。
// 要確認「!」・基準外の値の黄の地・端末離脱の窓・非常停止は変えない。色は計算後の値で縛る。
import { test, expect } from '@playwright/test'
import { gotoScreenWithAutoCheck, gotoWithState, setTestFault, stubTrigger } from './helpers.js'

const RED = 'rgb(179, 38, 30)' // --fault（明るい地）
const RED_DARK = 'rgb(211, 47, 47)' // --fault（暗い地）
const WHITE = 'rgb(255, 255, 255)'
const YELLOW = 'rgb(255, 209, 0)' // --jis-y
const WARN = 'rgb(217, 168, 0)' // --warn
const NEUTRAL_BD = 'rgb(185, 194, 206)' // --bd-hi
const CTRL_HI = 'rgb(213, 219, 228)' // --ctrl-hi
const GREEN = 'rgb(31, 122, 53)' // --ok

const css = (loc, ...props) => loc.evaluate((el, ps) => {
  const s = getComputedStyle(el)
  return Object.fromEntries(ps.map((p) => [p, s.getPropertyValue(p)]))
}, props)

// 平らに塗る（押せるボタンに見せない）
async function expectFlat(loc) {
  expect(await css(loc, 'box-shadow', 'background-image', 'text-shadow', 'filter')).toEqual(
    { 'box-shadow': 'none', 'background-image': 'none', 'text-shadow': 'none', filter: 'none' })
}

async function expectRedMark(loc, red = RED) {
  expect(await css(loc, 'background-color', 'color')).toEqual({ 'background-color': red, color: WHITE })
  await expectFlat(loc)
}

function contrast(a, b) {
  const lum = (rgb) => {
    const [r, g, bl] = rgb.match(/\d+/g).slice(0, 3).map(Number).map((v) => {
      const c = v / 255
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl
  }
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

async function gotoS00Ng(page) {
  await page.addInitScript((l) => { window.__thTestLinkStatus = l }, {
    items: {
      esp32_feedback: { ok: true, age_ms: 80 },
      esp32_loopback: { ok: true, age_ms: 90 },
      lidar: { ok: false, age_ms: null, points: 0, expected_points: 720 },
      nodes: { ok: true, missing: [] },
    },
    timeout_ms: 3000,
  })
  await gotoScreenWithAutoCheck(page, 'S00', { mode: 'INIT' }, {
    overall: 'NG',
    items: { ESTOP: { result: 'NG', reason: 'x' }, IMU: { result: 'WARN', reason: 'y' } },
  })
}

test('S-00: × の印（図の下・自動判定・図の機器）は赤の地に白。! は黄の縁のまま', async ({ page }) => {
  await gotoS00Ng(page)
  await expectRedMark(page.locator('#s00 .fix .mk.ng'))
  await expectRedMark(page.getByTestId('s00-auto-ESTOP').locator('.mk'))
  expect(await css(page.getByTestId('s00-auto-IMU').locator('.mk'), 'border-top-color', 'background-color')).toEqual(
    { 'border-top-color': WARN, 'background-color': 'rgba(0, 0, 0, 0)' })

  const node = page.getByTestId('s00-node-lidar')
  await expect(node).toHaveAttribute('data-m', 'ng')
  const box = node.locator('rect').nth(0)
  const mark = node.locator('rect').nth(1)
  expect(await css(box, 'stroke')).toEqual({ stroke: RED })
  expect(await css(mark, 'fill', 'filter', 'box-shadow')).toEqual({ fill: RED, filter: 'none', 'box-shadow': 'none' })
  expect(await css(node.locator('text').first(), 'fill')).toEqual({ fill: WHITE })
  // だめでない機器の箱は赤くしない
  expect((await css(page.getByTestId('s00-node-esp').locator('rect').first(), 'stroke')).stroke).not.toBe(RED)
})

test('暗い地でも × は赤で、白の × との比が 4.5 以上。明るい地も同じ', async ({ page }) => {
  await gotoS00Ng(page)
  const mark = page.locator('#s00 .fix .mk.ng')
  for (const [theme, red] of [['light', RED], ['dark', RED_DARK]]) {
    await page.evaluate((t) => document.getElementById('app').setAttribute('data-theme', t), theme)
    await expectRedMark(mark, red)
    const c = await css(mark, 'background-color', 'color')
    expect(contrast(c['background-color'], c.color)).toBeGreaterThanOrEqual(4.5)
  }
})

test('× の文字色（.tone-ng）は赤で、地との比が 4.5 以上。! の文字色は変えない', async ({ page }) => {
  await gotoS00Ng(page)
  await page.evaluate(() => {
    const host = document.getElementById('s00')
    for (const c of ['tone-ng', 'tone-warn']) {
      const s = document.createElement('span'); s.className = c; s.id = `probe-${c}`; s.textContent = '×'
      host.appendChild(s)
    }
  })
  const ng = (await css(page.locator('#probe-tone-ng'), 'color')).color
  expect(ng).toBe(RED)
  expect(contrast(ng, WHITE)).toBeGreaterThanOrEqual(4.5)
  expect((await css(page.locator('#probe-tone-warn'), 'color')).color).toBe('rgb(92, 71, 0)')
})

async function gotoS30Held(page, result, basis) {
  await page.addInitScript(() => {
    window.__thTestState = { mode: 'OPCHECK', state: 'LIST' }
    window.__thTestScreen = 'S30'
  })
  await page.goto('/')
  await expect(page.getByTestId('s30-item-LIDAR')).toBeVisible()
  await page.evaluate(() => window.__thSetTestState({ state: 'RUNNING_CHECK' }))
  await page.evaluate((b) => window.__thSetTestOpcheckStatus(b), {
    item: 'LIDAR', result, detail: '', next_screen: '', ...(basis ? { basis_json: JSON.stringify(basis) } : {}),
  })
  await page.evaluate(() => window.__thSetTestState({ state: 'LIST' }))
  await expect(page.getByTestId('s30-held-result')).toBeVisible()
}

test('始業点検: × の印は赤。基準外の値の黄の地は変えない', async ({ page }) => {
  await gotoS30Held(page, 'NG', [
    { key: 'coverage_gap_deg', value: 25, threshold: 20, unit: 'deg', cmp: 'lt', ok: false },
  ])
  await expectRedMark(page.getByTestId('s30-verdict-mark'))
  await expectRedMark(page.getByTestId('s30-basis-mark-coverage_gap_deg'))
  await expectRedMark(page.getByTestId('s30-mark-LIDAR'))
  await expectRedMark(page.getByTestId('s30-count-ng'))
  const td = page.getByTestId('s30-basis-coverage_gap_deg').locator('td').first()
  // color-mix(黄 45%, 透明)
  expect((await css(td, 'background-color'))['background-color']).toMatch(/255, 209, 0|1 0\.819\d* 0/)
})

test('始業点検: 要確認「!」は黄の縁のまま', async ({ page }) => {
  await gotoS30Held(page, 'WARN')
  expect(await css(page.getByTestId('s30-verdict-mark'), 'border-top-color', 'background-color')).toEqual(
    { 'border-top-color': WARN, 'background-color': 'rgba(0, 0, 0, 0)' })
})

const LIDAR_LOST = { active: true, fault_type: 'LIDAR_LOST', severity: 'RECOVERABLE' }

test('W-1（異常の窓）: 枠と題の印が赤の ×', async ({ page }) => {
  await gotoWithState(page, { mode: 'FOLLOW', state: 'PAUSE' })
  await setTestFault(page, LIDAR_LOST)
  const win = page.locator('.win.fault.show')
  expect(await css(win, 'border-top-color', 'border-top-width', 'border-left-color')).toEqual(
    { 'border-top-color': RED, 'border-top-width': '3px', 'border-left-color': RED })
  const mark = win.locator('.win-mark')
  await expect(mark).toHaveText('×')
  await expectRedMark(mark)
})

test('端末離脱の窓は、フォルトが残っていても赤くしない', async ({ page }) => {
  await gotoWithState(page, { mode: 'FOLLOW', state: 'PAUSE', pause_reason: 'presence_lost' })
  await setTestFault(page, LIDAR_LOST)
  const win = page.locator('.win.fault.show')
  await expect(win).toContainText('操作端末が離れたため一時停止しました')
  expect(await css(win, 'border-top-color')).toEqual({ 'border-top-color': YELLOW })
  const mark = win.locator('.win-mark')
  await expect(mark).toHaveText('▲')
  expect(await css(mark, 'background-color')).toEqual({ 'background-color': YELLOW })
})

test('非常停止ボタンと非常停止の窓は変えない', async ({ page }) => {
  await stubTrigger(page, {})
  await gotoWithState(page, { mode: 'ESTOP', state: 'ESTOP', estop_ui: true })
  const btn = await css(page.locator('#estopBtn'), 'background-image', 'border-top-color', 'color', 'box-shadow')
  expect(btn['background-image']).toBe('linear-gradient(rgb(229, 57, 53), rgb(183, 28, 28))')
  expect(btn['border-top-color']).toBe('rgb(255, 138, 128)')
  expect(btn.color).toBe(WHITE)
  expect(btn['box-shadow']).toContain('inset')
  const win = page.locator('.win.fault.show')
  await expect(win).toBeVisible()
  expect(await css(win, 'border-top-color')).toEqual({ 'border-top-color': 'rgb(183, 28, 28)' })
  await expect(win.locator('.win-mark')).toHaveCount(0)
})

test('解消したあとの窓は赤くしない（枠は中立・印なし）', async ({ page }) => {
  await gotoWithState(page, { mode: 'FOLLOW', state: 'PAUSE' })
  await setTestFault(page, LIDAR_LOST)
  const win = page.locator('.win.fault.show')
  await expect(win.locator('.win-mark')).toHaveText('×')
  await setTestFault(page, { ...LIDAR_LOST, active: false })
  await expect(win).toContainText('異常が解消しました')
  // --bd-hi（直す前と同じ中立の枠）
  expect(await css(win, 'border-top-color', 'border-left-color')).toEqual(
    { 'border-top-color': NEUTRAL_BD, 'border-left-color': NEUTRAL_BD })
  await expect(win.locator('.win-mark')).toHaveCount(0)
})

test('S-00: 「—」の機器の印と箱の線は赤くせず、✓ の印は緑のまま', async ({ page }) => {
  await gotoS00Ng(page)
  const none = page.getByTestId('s00-node-cam')
  await expect(none).toHaveAttribute('data-m', 'none')
  expect(await css(none.locator('circle'), 'fill')).toEqual({ fill: CTRL_HI })
  expect(await css(none.locator('rect').first(), 'stroke')).toEqual({ stroke: NEUTRAL_BD })
  const ok = page.getByTestId('s00-node-esp')
  await expect(ok).toHaveAttribute('data-m', 'ok')
  expect(await css(ok.locator('circle'), 'fill')).toEqual({ fill: GREEN })
  expect(await css(ok.locator('rect').first(), 'stroke')).toEqual({ stroke: NEUTRAL_BD })
})
