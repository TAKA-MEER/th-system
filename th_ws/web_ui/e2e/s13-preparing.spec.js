// 教示（手動）の地図の用意中（D162・SM-3.1.2-012・-015・-016・-153。Spec-webui §3.6）。
// 札は「用意しています」→「倒すと作り始めます」→（倒すと消える）。大きさと場所は変えない。
import { test, expect } from '@playwright/test'
import { ONSITE } from './helpPlaceCases.js'

const PREPARING = '地図を用意しています。少し待ってください'
const READY = 'スティックを倒すと、経路を作り始めます'
const NOT_STARTED = 'まだ経路を作っていません。スティックを倒して走らせてください'
const BASE = { mode: 'TEACH_MANUAL', state: 'PAUSE', zone: 'NA', auto_brake: true, since: { sec: 1000, nanosec: 0 } }
const amount = (recorded_m, elapsed_sec) => ({ recorded_m, elapsed_sec, points: recorded_m ? 80 : 0, saved: false })
const SIZES = [['横長', { width: 1280, height: 720 }], ['縦長', { width: 960, height: 1280 }]]

async function open(page, state, { status = amount(0, 0), font = 'normal', size } = {}) {
  if (size) await page.setViewportSize(size)
  await page.addInitScript(({ s, st, f, seeds }) => {
    localStorage.setItem('th.fontScale', f)
    Object.assign(window, seeds)
    window.__thTestState = s
    window.__thTestScreen = 'S13'
    window.__thTestMappingActive = true
    window.__thTestRouteStatus = st
    window.__thTestTrigger = { 'ui.save': { accepted: true }, 'ui.finish_cancel': { accepted: true } }
  }, { s: { ...BASE, ...state }, st: status, f: font, seeds: ONSITE })
  await page.goto('/')
  await page.locator('.g-drv').waitFor()
}
const setState = (page, patch) => page.evaluate((p) => window.__thSetTestState(p), patch)
const calls = (page) => page.evaluate(() => (window.__thTriggerCalls ?? []).map((c) => c.trigger))
const rounded = (b) => [b.x, b.y, b.width, b.height].map((v) => Math.round(v * 2) / 2)

// 札のほかの、動いてはいけない物
const others = async (page) => Promise.all(['.rjog .stick', '.rjog .slider', '[data-testid="s13-finish"]',
  '[data-testid="s13-teach-save"]', '[data-testid="s13-auto-brake-ctl"]', '.s13-main']
  .map(async (s) => rounded(await page.locator(s).first().boundingBox())))

for (const [name, size] of SIZES) {
  for (const font of ['normal', 'xlarge']) {
    test(`${name}・${font}: 用意中→用意済み→倒した で札が変わり、何も動かない`, async ({ page }) => {
      await open(page, { record_preparing: true }, { size, font })
      const hint = page.getByTestId('s13-start-hint')
      await expect(hint).toHaveText(PREPARING)
      const box = rounded(await hint.boundingBox())
      const rest = await others(page)
      const fit = () => hint.evaluate((el) => {
        const r = el.getBoundingClientRect()
        const m = document.querySelector('.s13-main').getBoundingClientRect()
        return r.left >= m.left - 0.5 && r.right <= m.right + 0.5 && el.scrollWidth <= el.clientWidth + 1
      })
      expect(await fit(), '用意中の札がはみ出す').toBe(true)

      await setState(page, { record_preparing: false })
      await expect(hint).toHaveText(READY)
      expect(rounded(await hint.boundingBox()), '札の場所・大きさが変わった').toEqual(box)
      expect(await others(page)).toEqual(rest)
      expect(await fit()).toBe(true)

      await setState(page, { state: 'REC' })
      await expect(hint).toHaveCount(0)
      expect(await others(page)).toEqual(rest)
    })
  }
}

test('古い機体（項目が無い）は、倒すと始まる案内を出す', async ({ page }) => {
  await open(page, {})
  await expect(page.getByTestId('s13-start-hint')).toHaveText(READY)
})

for (const [label, status] of [['量が届いていない', null], ['前の経路の量が残っている', amount(8.6, 115)]]) {
  test(`用意中は${label}でも用意の札を出し、保存できない`, async ({ page }) => {
    await open(page, { record_preparing: true }, { status })
    await expect(page.getByTestId('s13-start-hint')).toHaveText(PREPARING)
    await page.getByTestId('s13-save').click({ force: true })
    await expect(page.getByTestId('s13-save-reason')).toBeVisible()
    expect(await calls(page)).not.toContain('ui.save')
  })
}

test('用意中に倒し続けて何度断られても、窓も知らせも増えない', async ({ page }) => {
  await open(page, { record_preparing: true })
  for (let i = 0; i < 8; i++) {
    await setState(page, { last_reject_reason: i % 2 ? '' : 'teach_preparing', since: { sec: 1000 + i, nanosec: 0 } })
    await expect(page.locator('#overlay .win.show')).toHaveCount(0)
    await expect(page.locator('#winGuide.show')).toHaveCount(0)
    await expect(page.getByText(PREPARING, { exact: true })).toHaveCount(1)
    await expect(page.getByTestId('s13-reject-reason')).toHaveCount(0)
  }
})

for (const [name, size] of SIZES) {
  for (const font of ['normal', 'xlarge']) {
    test(`${name}・${font}: 一度も倒していない「終了」の窓は、保存して終了を押せず理由を出す`, async ({ page }) => {
      await open(page, { state: 'FINISH' }, { size, font })
      const yes = page.getByTestId('w4-save-yes')
      await expect(yes).toHaveText('保存して終了')
      await expect(yes).toHaveAttribute('aria-disabled', 'true')
      await yes.click({ force: true })
      const bubble = page.getByTestId('w4-save-reason')
      await expect(bubble).toBeVisible()
      await expect(bubble).toContainText(NOT_STARTED)
      expect(await bubble.evaluate((el) => {
        const r = el.getBoundingClientRect()
        el.style.pointerEvents = 'auto'  // 吹き出しは普段押下を通すので、重なりを測る間だけ受けさせる
        const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
        return r.left >= -0.5 && r.right <= innerWidth + 0.5 && r.top >= -0.5 && r.bottom <= innerHeight + 0.5
          && el.scrollWidth <= el.clientWidth + 1 && el.contains(top)
      }), '理由がはみ出すか、窓の下に隠れる').toBe(true)
      expect(await calls(page)).not.toContain('ui.save')
      await expect(page.getByTestId('w4-save-error')).toHaveCount(0)
      // ほかの 2 つは押せる
      await page.getByTestId('w4-save-cancel').click()
      expect(await calls(page)).toContain('ui.finish_cancel')
    })
  }
}

test('用意中の「終了」も、保存して終了を押せない', async ({ page }) => {
  await open(page, { state: 'FINISH', record_preparing: true }, { status: null })
  await expect(page.getByTestId('w4-save-yes')).toHaveAttribute('aria-disabled', 'true')
})

test('経路を作ったあとの「終了」は、保存して終了を押せる', async ({ page }) => {
  await open(page, { state: 'FINISH' }, { status: amount(0, 3.5) })
  const yes = page.getByTestId('w4-save-yes')
  await expect(yes).not.toHaveAttribute('aria-disabled', 'true')
  await yes.click()
  expect(await calls(page)).toContain('ui.save')
})

test('教示（追従）の「終了」の窓は変えない', async ({ page }) => {
  await open(page, { mode: 'TEACH_FOLLOW', state: 'FINISH' })
  await expect(page.getByTestId('w4-save-yes')).not.toHaveAttribute('aria-disabled', 'true')
})
