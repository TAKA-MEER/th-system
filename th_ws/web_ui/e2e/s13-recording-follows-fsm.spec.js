// 1b-7 SG-B1/SG-C5: S-13 の「経路を作成中」は FSM の状態から出る。
// 画面ローカルのフラグだった頃は、一度記録を始めると PAUSE・SAVED・ESTOP でも
// 「経路を作成中」が出たままになった。いまは教示系の REC のときだけ出る。
import { test, expect } from '@playwright/test'
import { gotoScreen, setTestState, gotoScreenWithRoutePreview } from './helpers.js'

async function openTeachTab(page) {
  await page.locator('#s13').waitFor()
}

test('S-13 REC のときだけ「経路を作成中」が出る', async ({ page }) => {
  await gotoScreen(page, 'S13', { mode: 'TEACH_MANUAL', state: 'REC' })
  await openTeachTab(page)
  await expect(page.locator('#modePill')).toHaveText(/経路を作成中/)
})

test('S-13 PAUSE では「経路を作成中」が出ない', async ({ page }) => {
  await gotoScreen(page, 'S13', { mode: 'TEACH_MANUAL', state: 'PAUSE' })
  await openTeachTab(page)
  await expect(page.locator('#modePill')).not.toHaveText(/経路を作成中/)
})

test('S-13 SAVED では「経路を作成中」が出ず「保存しました」が出る', async ({ page }) => {
  await gotoScreenWithRoutePreview(
    page, 'S13',
    { mode: 'TEACH_MANUAL', state: 'SAVED' },
    { routes: [], preview: [], status: { state: 'SAVED', saved: true } },
  )
  await openTeachTab(page)
  await expect(page.locator('#modePill')).not.toHaveText(/経路を作成中/)
  await expect(page.locator('[data-testid="s13-saved"]')).toBeVisible()
})

// #46: 接近警告は主表示と画面の中に収まる（折り返す。右端で切れない）。
// S-11 と同じ画面の大きさ・文の種類（前方/周囲）・3 桁の cm でも見る。
const WARNING_VIEWPORTS = [
  { width: 1280, height: 720 },
  { width: 1024, height: 768 },
  { width: 768, height: 1024 },
  { width: 420, height: 840 },
]
const WARNING_VARIANTS = [
  { name: '前方', moving: true, text: '機体から前方 105 cm に障害物' },
  { name: '周囲', moving: false, text: '機体の周囲から 105 cm に障害物' },
]

test('S-13 の接近警告が主表示と画面の中に収まる', async ({ page }) => {
  for (const vp of WARNING_VIEWPORTS) {
    for (const v of WARNING_VARIANTS) {
      const where = `${vp.width}x${vp.height} ${v.name}`
      await page.setViewportSize(vp)
      await page.addInitScript((moving) => {
        window.__thTestLimiterStatus = { action: 'PASS', applied_limit_mps: 0.55, in_linear: 0.5, out_linear: 0.5, approach_warning: true, approach_warning_moving: moving, approach_clearance_m: 1.05 }
      }, v.moving)
      await gotoScreen(page, 'S13', { mode: 'TEACH_MANUAL', state: 'REC', auto_brake: false })
      await openTeachTab(page)
      const warn = page.getByTestId('s13-approach-warning')
      await expect(warn, where).toBeVisible()
      await expect(warn, where).toContainText(v.text)
      const { warnBox, mainBox, viewport } = await page.evaluate(() => {
        const r = (el) => { const b = el.getBoundingClientRect(); return { x1: b.x, y1: b.y, x2: b.x + b.width, y2: b.y + b.height } }
        return {
          warnBox: r(document.querySelector('[data-testid="s13-approach-warning"]')),
          mainBox: r(document.querySelector('.s13-main')),
          viewport: { x1: 0, y1: 0, x2: window.innerWidth, y2: window.innerHeight },
        }
      })
      const eps = 1
      const inside = (inner, outer) => inner.x1 >= outer.x1 - eps && inner.x2 <= outer.x2 + eps && inner.y1 >= outer.y1 - eps && inner.y2 <= outer.y2 + eps
      expect(inside(warnBox, mainBox), `${where}: 警告が主表示の外にはみ出ている`).toBe(true)
      expect(inside(warnBox, viewport), `${where}: 警告が画面の端から出ている`).toBe(true)
    }
  }
})

test('S-13 PAUSE を挟んで REC に戻ると再び「経路を作成中」が出る', async ({ page }) => {
  await gotoScreen(page, 'S13', { mode: 'TEACH_MANUAL', state: 'REC' })
  await openTeachTab(page)
  await expect(page.locator('#modePill')).toHaveText(/経路を作成中/)
  // 一時停止では消える。非常停止・手押しから戻った PAUSE も同じ表示。
  await setTestState(page, { mode: 'TEACH_MANUAL', state: 'PAUSE' })
  await expect(page.locator('#modePill')).not.toHaveText(/経路を作成中/)
  // REC に入ったら再び出る（続きから記録していることと一致）。
  await setTestState(page, { mode: 'TEACH_MANUAL', state: 'REC' })
  await expect(page.locator('#modePill')).toHaveText(/経路を作成中/)
})
