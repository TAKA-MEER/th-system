// S-11 の計器・機体のまわりの図・位置固定（Spec-webui.md §3.4・§3.5）。
import { test, expect } from '@playwright/test'
import { gotoScreen } from './helpers.js'

const SCAN = {
  angle_min: -3.14, angle_increment: 0.0175, range_min: 0.1, range_max: 12,
  ranges: Array.from({ length: 360 }, (_, i) => (i === 180 ? 0.87 : 3)),
}

async function openS11(page, extra = {}) {
  await page.addInitScript((ex) => {
    window.__thTestWheelSpeeds = ex.wheels
    window.__thTestOdomTwist = ex.twist
    window.__thTestScan = ex.scan
    window.__thTestLimiterStatus = ex.limiter
  }, extra)
  await gotoScreen(page, 'S11', { mode: 'MANUAL', state: 'RUN', auto_brake: true })
  await page.locator('#s11').waitFor()
}

test('画面名は「手動走行」', async ({ page }) => {
  await openS11(page, { wheels: { measured: [], command: [] }, twist: null, scan: null, limiter: null })
  await expect(page.locator('#hdr')).toContainText('手動走行')
})

test('計器は大きな速さと回転、出力・エンコーダは「—」', async ({ page }) => {
  await openS11(page, {
    wheels: {
      measured: [{ t: Date.now() / 1000, left: 0.4, right: 0.6 }],
      command: [{ t: Date.now() / 1000, left: 0.5, right: 0.5 }],
    },
    twist: { vx: 0.5, wz: 0.25 },
    scan: null,
    limiter: { action: 'PASS', applied_limit_mps: 0.55, in_linear: 0.5, out_linear: 0.5 },
  })
  await expect(page.getByTestId('gauge-speed')).toHaveText('0.50')
  await expect(page.getByTestId('gauge-rot')).toContainText('14') // 0.25 rad/s ≒ 14 °/s（D131）
  await expect(page.getByTestId('gauge-left-output-value')).toContainText('—')
  await expect(page.getByTestId('gauge-left-encoder-value')).toContainText('—')
  await expect(page.getByTestId('gauge-right-output-value')).toContainText('—')
  await expect(page.getByTestId('gauge-right-encoder-value')).toContainText('—')
  await expect(page.getByTestId('gauge-left-actual-value')).toHaveText('0.40')
  await expect(page.getByTestId('gauge-right-actual-value')).toHaveText('0.60')
  await expect(page.getByTestId('gauge-wheel-left-actual')).toHaveCount(1)
  await expect(page.getByTestId('gauge-wheel-right-target')).toHaveCount(1)
  await expect(page.locator('#s11 .gauge-labels')).toContainText('m/s')
  await expect(page.locator('#s11 .gauge-labels')).toContainText('目標')
})

// H1-3: 符号が付いたり消えたりしても数字の位置が動かない（符号の幅を常に確保）。
// +0.30 / -0.30 / 0 のとき、数字の部分（.spd-digits）の bounding box が ±1 px で同じ。
test('H1-3: 符号で速度の数字の位置が動かない（+0.30 / -0.30 / 0）', async ({ page }) => {
  const now = Date.now() / 1000
  await openS11(page, {
    wheels: { measured: [{ t: now, left: 0.3, right: 0.3 }], command: [] },
    twist: null, scan: null, limiter: null,
  })
  const digits = page.getByTestId('gauge-speed').locator('.spd-digits')
  await expect(page.getByTestId('gauge-speed')).toHaveText('0.30')
  const pos = await digits.boundingBox()
  const neg = await page.evaluate(() => window.__thSetTestWheelSpeeds({
    measured: [{ t: Date.now() / 1000, left: -0.3, right: -0.3 }], command: [],
  }))
  await expect(page.getByTestId('gauge-speed')).toHaveText('−0.30')
  const negBox = await digits.boundingBox()
  await page.evaluate(() => window.__thSetTestWheelSpeeds({
    measured: [{ t: Date.now() / 1000, left: 0, right: 0 }], command: [],
  }))
  await expect(page.getByTestId('gauge-speed')).toHaveText('0.00')
  const zeroBox = await digits.boundingBox()
  // 停止付近の微小値（-0.00 になるもの）は 0 として符号を付けない。
  await page.evaluate(() => window.__thSetTestWheelSpeeds({
    measured: [{ t: Date.now() / 1000, left: -0.001, right: -0.001 }], command: [],
  }))
  await expect(page.getByTestId('gauge-speed')).toHaveText('0.00')
  for (const b of [negBox, zeroBox]) {
    expect(Math.abs(b.x - pos.x), '数字の左端が符号で動いた').toBeLessThanOrEqual(1)
    expect(Math.abs((b.x + b.width) - (pos.x + pos.width)), '数字の右端が符号で動いた').toBeLessThanOrEqual(1)
  }
})

test('まわりの図: 減速の輪・機体・ガイド線・死角の扇形が出る（死角の文は出ない）', async ({ page }) => {
  await openS11(page, {
    wheels: { measured: [{ t: Date.now() / 1000, left: 0.5, right: 0.5 }], command: [] },
    twist: { vx: 0.5, wz: 0 },
    scan: SCAN,
    limiter: { action: 'PASS', applied_limit_mps: 0.55, in_linear: 0.5, out_linear: 0.5 },
  })
  await expect(page.getByTestId('surround-slow-ring')).toBeVisible()
  await expect(page.getByTestId('surround-robot')).toBeVisible()
  await expect(page.getByTestId('surround-guide')).toBeVisible()
  await expect(page.locator('#s11')).not.toContainText('死角があります')
})

// #46: 接近警告は図（viewBox の実際の描画範囲）の中に収まり、画面の端にも出ず、
// 機体と近くの障害物の点を覆わない。svg 要素の箱そのものと比べると横長では
// viewBox の左右の余白の分だけ緩くなるため、getScreenCTM で viewBox (0,0)-(600,620)
// を画面座標にした矩形と比べる。画面の大きさ・文の種類（前方/周囲）・3 桁の cm でも見る。
const WARNING_VIEWPORTS = [
  { width: 1280, height: 720 }, // 横長タブレット（既定）
  { width: 1024, height: 768 },
  { width: 768, height: 1024 }, // 縦長
  { width: 420, height: 840 }, // 狭い幅
]
const WARNING_VARIANTS = [
  { name: '前方', moving: true, first: '機体から前方 105 cm' },
  { name: '周囲', moving: false, first: '機体の周囲から 105 cm' },
]

test('接近警告の文は図の描画範囲と画面の中に収まり機体・近くの点を覆わない', async ({ page }) => {
  const scan = { ...SCAN, ranges: SCAN.ranges.map((r, i) => (i === 180 ? 0.5 : r)) }
  const hit = (a, b) => a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1
  for (const vp of WARNING_VIEWPORTS) {
    for (const v of WARNING_VARIANTS) {
      const where = `${vp.width}x${vp.height} ${v.name}`
      await page.setViewportSize(vp)
      await openS11(page, {
        wheels: { measured: [], command: [] }, twist: null, scan,
        limiter: { action: 'PASS', applied_limit_mps: 0.55, in_linear: 0.5, out_linear: 0.5, approach_warning: true, approach_warning_moving: v.moving, approach_clearance_m: 1.05 },
      })
      await page.evaluate(() => window.__thSetTestState({ mode: 'MANUAL', state: 'RUN', auto_brake: false }))
      const label = page.getByTestId('surround-near-label')
      await expect(label, where).toBeVisible()
      await expect(label, where).toContainText(v.first)
      const rects = await page.evaluate(() => {
        const bb = (el) => { const r = el.getBoundingClientRect(); return { x1: r.x, y1: r.y, x2: r.x + r.width, y2: r.y + r.height } }
        const svg = document.querySelector('[data-testid="s11-surround"]')
        // viewBox (600x620) の実際の描画範囲を画面座標で取る（preserveAspectRatio meet の余白を除く）。
        const ctm = svg.getScreenCTM()
        const corner = (x, y) => { const p = svg.createSVGPoint(); p.x = x; p.y = y; const q = p.matrixTransform(ctm); return { x: q.x, y: q.y } }
        const a = corner(0, 0)
        const b = corner(600, 620)
        return {
          drawn: { x1: Math.min(a.x, b.x), y1: Math.min(a.y, b.y), x2: Math.max(a.x, b.x), y2: Math.max(a.y, b.y) },
          svgBox: bb(svg),
          label: bb(document.querySelector('[data-testid="surround-near-label"]')),
          robot: bb(document.querySelector('[data-testid="surround-robot"]')),
          nearPoints: [...document.querySelectorAll('[data-testid="surround-point-near"]')].map(bb),
          viewport: { x1: 0, y1: 0, x2: window.innerWidth, y2: window.innerHeight },
        }
      })
      const eps = 1
      const inside = (inner, outer) => inner.x1 >= outer.x1 - eps && inner.x2 <= outer.x2 + eps && inner.y1 >= outer.y1 - eps && inner.y2 <= outer.y2 + eps
      expect(inside(rects.drawn, rects.svgBox), `${where}: 描画範囲の計算が svg の箱から外れている`).toBe(true)
      expect(inside(rects.label, rects.drawn), `${where}: 警告文が図の描画範囲の外にはみ出ている`).toBe(true)
      expect(inside(rects.label, rects.viewport), `${where}: 警告文が画面の端から出ている`).toBe(true)
      expect(hit(rects.label, rects.robot), `${where}: 警告文が機体を覆っている`).toBe(false)
      for (const p of rects.nearPoints) expect(hit(rects.label, p), `${where}: 警告文が近くの障害物の点を覆っている`).toBe(false)
    }
  }
})

test('止まっている間はガイド線が出ない', async ({ page }) => {
  await openS11(page, {
    wheels: { measured: [{ t: Date.now() / 1000, left: 0, right: 0 }], command: [] },
    twist: { vx: 0, wz: 0 },
    scan: null,
    limiter: { action: 'PASS', applied_limit_mps: 0.55, in_linear: 0, out_linear: 0 },
  })
  await expect(page.getByTestId('surround-guide')).toHaveCount(0)
  await expect(page.getByTestId('surround-guide-arc')).toHaveCount(0)
})

test('状態を変えても data-pos の位置が動かない', async ({ page }) => {
  await openS11(page, {
    wheels: { measured: [], command: [] }, twist: null, scan: null, limiter: null,
  })
  const pos = async () => {
    const out = {}
    for (const k of ['opbar', 'main', 'where', 'toggle', 'ops', 'jog']) {
      const b = await page.locator(`#s11 [data-pos="${k}"]`).boundingBox()
      out[k] = b ? { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) } : null
    }
    return out
  }
  const before = await pos()
  await page.evaluate(() => window.__thSetTestState({ mode: 'MANUAL', state: 'PAUSE' }))
  await page.waitForTimeout(300)
  const after = await pos()
  expect(after, '状態変化で位置が動いた').toEqual(before)
})

test('値の行と語の行の高さがそろっている（左の値・語・右の値が横 1 行）', async ({ page }) => {
  await openS11(page, {
    wheels: {
      measured: [{ t: Date.now() / 1000, left: 0.35, right: 0.42 }],
      command: [{ t: Date.now() / 1000, left: 0.36, right: 0.44 }],
    },
    twist: { vx: 0.38, wz: 0.15 },
    scan: null,
    limiter: { action: 'PASS', applied_limit_mps: 0.5, in_linear: 0.4, out_linear: 0.4 },
  })
  const rows = [
    ['gauge-left-actual-value', 'gauge-label-unit', 'gauge-right-actual-value'],
    ['gauge-left-target-value', 'gauge-label-target', 'gauge-right-target-value'],
    ['gauge-left-output-value', 'gauge-label-output', 'gauge-right-output-value'],
    ['gauge-left-encoder-value', 'gauge-label-encoder', 'gauge-right-encoder-value'],
  ]
  for (const [l, label, r] of rows) {
    const lb = await page.getByTestId(l).boundingBox()
    const gb = await page.getByTestId(label).boundingBox()
    const rb = await page.getByTestId(r).boundingBox()
    expect(lb, `${l} が表示されていない`).not.toBeNull()
    expect(gb, `${label} が表示されていない`).not.toBeNull()
    expect(rb, `${r} が表示されていない`).not.toBeNull()
    // 同じ行: 中心 y が近い（左の値・語・右の値が横に読める）
    const cy = (b) => b.y + b.height / 2
    expect(Math.abs(cy(lb) - cy(gb)), `${label} が ${l} と同じ行に無い`).toBeLessThan(6)
    expect(Math.abs(cy(rb) - cy(gb)), `${r} が ${label} と同じ行に無い`).toBeLessThan(6)
    // 左の値 < 語 < 右の値（横の順序）
    expect(lb.x + lb.width, '左の値が語より右').toBeLessThanOrEqual(gb.x + 2)
    expect(gb.x + gb.width, '語が右の値より右').toBeLessThanOrEqual(rb.x + 2)
  }
})

test('自動ブレーキで削った分の黄の帯が出る（in_linear > out_linear のとき）', async ({ page }) => {
  const t = Date.now() / 1000
  await openS11(page, {
    wheels: {
      measured: [{ t, left: 0.12, right: 0.13 }],
      command: [{ t, left: 0.12, right: 0.12 }],
    },
    twist: { vx: 0.13, wz: 0 },
    scan: null,
    limiter: { action: 'CLAMP', slowing: true, applied_limit_mps: 0.5, in_linear: 0.4, out_linear: 0.13 },
  })
  const cutRect = page.getByTestId('gauge-cut')
  await expect(cutRect).toHaveCount(1)
  await expect(cutRect).toHaveAttribute('fill', '#ffd100')
  // 黄の帯は out_linear から in_linear の範囲
  const x = Number(await cutRect.getAttribute('x'))
  const w = Number(await cutRect.getAttribute('width'))
  expect(w, '黄の帯の幅が無い').toBeGreaterThan(10)
  expect(x, '黄の帯が out_linear より左').toBeGreaterThanOrEqual(0)
})

test('削っていないときは黄の帯が出ない（PASS・in = out）', async ({ page }) => {
  const t = Date.now() / 1000
  await openS11(page, {
    wheels: {
      measured: [{ t, left: 0.4, right: 0.4 }],
      command: [{ t, left: 0.4, right: 0.4 }],
    },
    twist: { vx: 0.4, wz: 0 },
    scan: null,
    limiter: { action: 'PASS', applied_limit_mps: 0.5, in_linear: 0.4, out_linear: 0.4 },
  })
  await expect(page.getByTestId('gauge-cut')).toHaveCount(0)
})

test('目標と実際の差が 0.05 m/s を超えたら注意の黄枠が出る', async ({ page }) => {
  const t = Date.now() / 1000
  await openS11(page, {
    wheels: {
      measured: [{ t, left: 0.35, right: 0.42 }],
      command: [{ t, left: 0.44, right: 0.44 }],
    },
    twist: { vx: 0.38, wz: 0 },
    scan: null,
    limiter: { action: 'PASS', applied_limit_mps: 0.5, in_linear: 0.44, out_linear: 0.44 },
  })
  await expect(page.locator('.gauge.gap-warn')).toHaveCount(1)
})

test('目標と実際の差が 0.05 m/s 以下なら注意の黄枠は出ない', async ({ page }) => {
  const t = Date.now() / 1000
  await openS11(page, {
    wheels: {
      measured: [{ t, left: 0.35, right: 0.42 }],
      command: [{ t, left: 0.39, right: 0.41 }],
    },
    twist: { vx: 0.38, wz: 0 },
    scan: null,
    limiter: { action: 'PASS', applied_limit_mps: 0.5, in_linear: 0.4, out_linear: 0.4 },
  })
  await expect(page.locator('.gauge.gap-warn')).toHaveCount(0)
})

test('ガイド線は自動ブレーキが効いているとき黄、効いていないとき進む色', async ({ page }) => {
  const t = Date.now() / 1000
  await openS11(page, {
    wheels: {
      measured: [{ t, left: 0.12, right: 0.13 }],
      command: [{ t, left: 0.12, right: 0.12 }],
    },
    twist: { vx: 0.13, wz: 0 },
    scan: null,
    limiter: { action: 'CLAMP', slowing: true, applied_limit_mps: 0.5, in_linear: 0.4, out_linear: 0.13 },
  })
  await expect(page.getByTestId('surround-guide')).toHaveAttribute('stroke', '#ffd100')

  await openS11(page, {
    wheels: {
      measured: [{ t, left: 0.4, right: 0.4 }],
      command: [{ t, left: 0.4, right: 0.4 }],
    },
    twist: { vx: 0.4, wz: 0 },
    scan: null,
    limiter: { action: 'PASS', applied_limit_mps: 0.5, in_linear: 0.4, out_linear: 0.4 },
  })
  await expect(page.getByTestId('surround-guide')).toHaveAttribute('stroke', '#4caf50')
})

// ---- #50: 障害物で減速している間の「減速中」（Spec-webui §3.5）----
const NEAR_SCAN = { ...SCAN, ranges: SCAN.ranges.map((r, i) => (i === 180 ? 0.5 : r)) }
const SLOW_WHEELS = () => ({
  measured: [{ t: Date.now() / 1000, left: 0.13, right: 0.13 }],
  command: [{ t: Date.now() / 1000, left: 0.13, right: 0.13 }],
})
const slowLimiter = (over = {}) => ({
  action: 'CLAMP', slowing: true, applied_limit_mps: 0.5, in_linear: 0.4, out_linear: 0.13, approach_clearance_m: 1.05, ...over,
})

test('slowing: true で「減速中」と障害物までの距離の文が同時に見える', async ({ page }) => {
  await openS11(page, { wheels: SLOW_WHEELS(), twist: { vx: 0.13, wz: 0 }, scan: NEAR_SCAN, limiter: slowLimiter() })
  await expect(page.getByTestId('surround-slowing')).toBeVisible()
  await expect(page.getByTestId('surround-slowing')).toHaveText('減速中')
  await expect(page.getByTestId('surround-near-label')).toBeVisible()
  await expect(page.getByTestId('surround-near-label')).toContainText('105 cm')
})

test('slowing: false（加速の途中。action CLAMP・in 0.4 / out 0.13）では「減速中」も黄のガイド線も黄の帯も出ない', async ({ page }) => {
  await openS11(page, { wheels: SLOW_WHEELS(), twist: { vx: 0.13, wz: 0 }, scan: NEAR_SCAN, limiter: slowLimiter({ slowing: false }) })
  await expect(page.getByTestId('surround-guide')).toBeVisible()
  await expect(page.getByTestId('surround-slowing')).toHaveCount(0)
  await expect(page.getByTestId('surround-guide')).toHaveAttribute('stroke', '#4caf50')
  await expect(page.getByTestId('gauge-cut')).toHaveCount(0)
  // 動いていて減速でもない間は、近い点があっても距離の文を出さない
  await expect(page.getByTestId('surround-near-label')).toHaveCount(0)
})

test('slowing の欄が無い古い機体でも例外を出さず「減速中」を出さない', async ({ page }) => {
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const { slowing, ...old } = slowLimiter()
  await openS11(page, { wheels: SLOW_WHEELS(), twist: { vx: 0.13, wz: 0 }, scan: NEAR_SCAN, limiter: old })
  await expect(page.getByTestId('surround-guide')).toBeVisible()
  await expect(page.getByTestId('surround-slowing')).toHaveCount(0)
  await expect(page.getByTestId('gauge-cut')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('後退で減速中でも黄の帯が出る', async ({ page }) => {
  const t = Date.now() / 1000
  await openS11(page, {
    wheels: { measured: [{ t, left: -0.13, right: -0.13 }], command: [] },
    twist: { vx: -0.13, wz: 0 }, scan: null,
    limiter: slowLimiter({ in_linear: -0.4, out_linear: -0.13 }),
  })
  await expect(page.getByTestId('gauge-cut')).toHaveCount(1)
  expect(Number(await page.getByTestId('gauge-cut').getAttribute('width'))).toBeGreaterThan(10)
})

test('「減速中」は図の描画範囲に収まり、機体・ガイド線・距離の文・近くの点と重ならない（4 つの画面の大きさ）', async ({ page }) => {
  const hit = (a, b) => a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1
  for (const vp of WARNING_VIEWPORTS) {
    const where = `${vp.width}x${vp.height}`
    await page.setViewportSize(vp)
    await openS11(page, { wheels: SLOW_WHEELS(), twist: { vx: 0.13, wz: 0 }, scan: NEAR_SCAN, limiter: slowLimiter() })
    const slow = page.getByTestId('surround-slowing')
    await expect(slow, where).toBeVisible()
    await expect(page.getByTestId('surround-near-label'), where).toBeVisible()
    const r = await page.evaluate(() => {
      const bb = (el) => { const q = el.getBoundingClientRect(); return { x1: q.x, y1: q.y, x2: q.x + q.width, y2: q.y + q.height } }
      const id = (k) => document.querySelector(`[data-testid="${k}"]`)
      const svg = id('s11-surround')
      const ctm = svg.getScreenCTM()
      const corner = (x, y) => { const p = svg.createSVGPoint(); p.x = x; p.y = y; const q = p.matrixTransform(ctm); return { x: q.x, y: q.y } }
      const a = corner(0, 0)
      const b = corner(600, 620)
      return {
        drawn: { x1: Math.min(a.x, b.x), y1: Math.min(a.y, b.y), x2: Math.max(a.x, b.x), y2: Math.max(a.y, b.y) },
        slow: bb(id('surround-slowing')),
        label: bb(id('surround-near-label')),
        robot: bb(id('surround-robot')),
        guide: bb(id('surround-guide')),
        nearPoints: [...document.querySelectorAll('[data-testid="surround-point-near"]')].map(bb),
        viewport: { x1: 0, y1: 0, x2: window.innerWidth, y2: window.innerHeight },
      }
    })
    const eps = 1
    const inside = (i, o) => i.x1 >= o.x1 - eps && i.x2 <= o.x2 + eps && i.y1 >= o.y1 - eps && i.y2 <= o.y2 + eps
    expect(inside(r.slow, r.drawn), `${where}: 減速中が図の描画範囲の外`).toBe(true)
    expect(inside(r.slow, r.viewport), `${where}: 減速中が画面の端から出ている`).toBe(true)
    expect(hit(r.slow, r.robot), `${where}: 減速中が機体を覆っている`).toBe(false)
    expect(hit(r.slow, r.label), `${where}: 減速中が距離の文と重なっている`).toBe(false)
    expect(hit(r.slow, r.guide), `${where}: 減速中がガイド線を覆っている`).toBe(false)
    for (const p of r.nearPoints) expect(hit(r.slow, p), `${where}: 減速中が近くの点を覆っている`).toBe(false)
    // 文字の大きさは距離の文と同じ 26 以上
    await expect(slow, where).toHaveAttribute('font-size', '26')
  }
})

test('slowing: true から out_linear 0・slowing: false に変わるとすぐ消え、距離の文は残る（止まった）', async ({ page }) => {
  await openS11(page, { wheels: SLOW_WHEELS(), twist: { vx: 0.13, wz: 0 }, scan: NEAR_SCAN, limiter: slowLimiter() })
  await expect(page.getByTestId('surround-slowing')).toBeVisible()
  await page.evaluate((l) => window.__thSetTestLimiterStatus(l), slowLimiter({ slowing: false, in_linear: 0.4, out_linear: 0 }))
  // 保ちの 0.5 秒を待たずに消える
  await expect(page.getByTestId('surround-slowing')).toHaveCount(0, { timeout: 200 })
  await expect(page.getByTestId('surround-near-label')).toBeVisible()
  await expect(page.getByTestId('surround-near-label')).toContainText('105 cm')
})

test('slowing を true から false にすると、次の受信が無くても 1 秒以内に消える', async ({ page }) => {
  await openS11(page, { wheels: SLOW_WHEELS(), twist: { vx: 0.13, wz: 0 }, scan: NEAR_SCAN, limiter: slowLimiter() })
  await expect(page.getByTestId('surround-slowing')).toBeVisible()
  await page.evaluate((l) => window.__thSetTestLimiterStatus(l), slowLimiter({ slowing: false, in_linear: 0.4, out_linear: 0.4 }))
  // 0.5 秒の保ち: 直後はまだ出ていて（細かい点滅を防ぐ）、時間が来たら消える
  await page.waitForTimeout(100)
  await expect(page.getByTestId('surround-slowing')).toHaveCount(1, { timeout: 100 })
  await expect(page.getByTestId('surround-slowing')).toHaveCount(0, { timeout: 1000 })
})
