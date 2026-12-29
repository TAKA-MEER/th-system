// 教示（手動）の地図の用意中（D162・SM-3.1.2-012・-015・-016・-153。Spec-webui §3.6）。
// 札は「用意しています」→「倒すと作り始めます」→（倒すと消える）。大きさと場所は変えない。
import { test, expect } from '@playwright/test'
import { ONSITE } from './helpPlaceCases.js'

const PREPARING = '地図を用意しています。少し待ってください'
const READY = 'スティックを倒すと、経路を作り始めます'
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
    window.__thTestTrigger = { 'ui.save': { accepted: true }, 'ui.finish': { accepted: true }, 'ui.finish_cancel': { accepted: true } }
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

// SM-3.1.1-10: 一度も倒していない「終了」は、機体が確認の窓（FINISH）を出さずに IDLE へ抜ける。
// 画面はそれに従うだけで、前の経路の量が残っていても自分で窓を出さない。
for (const [label, state, status] of [
  ['量が 0', {}, amount(0, 0)],
  ['用意中で前の経路の量が残っている', { record_preparing: true }, amount(8.6, 115)],
  ['前の経路の量が残っている', {}, amount(8.6, 115)],
]) {
  test(`倒さずに「終了」（${label}）: 窓を出さずにメインメニューへ戻る`, async ({ page }) => {
    await open(page, state, { status })
    await page.getByTestId('s13-finish').click()
    await expect.poll(() => calls(page)).toContain('ui.finish')
    await setState(page, { mode: 'IDLE', state: 'NONE', record_preparing: false, since: { sec: 1001, nanosec: 0 } })
    await expect(page.locator('#app')).toHaveAttribute('data-screen', 'S-01')
    await expect(page.locator('#overlay .win.show')).toHaveCount(0)
    await expect(page.getByTestId('w4-save-ask')).toHaveCount(0)
  })
}

for (const [name, size] of SIZES) {
  for (const font of ['normal', 'xlarge']) {
    test(`${name}・${font}: 倒したあとの「終了」の窓は 3 つのボタンで、保存して終了を押せる`, async ({ page }) => {
      await open(page, { state: 'REC' }, { size, font, status: amount(0, 3.5) })
      await page.getByTestId('s13-finish').click()
      await expect.poll(() => calls(page)).toContain('ui.finish')
      await setState(page, { state: 'FINISH', since: { sec: 1001, nanosec: 0 } })
      await expect(page.getByTestId('w4-save-cancel')).toHaveText('やめる')
      await expect(page.getByRole('button', { name: '破棄して終了' })).toBeVisible()
      const yes = page.getByTestId('w4-save-yes')
      await expect(yes).toHaveText('保存して終了')
      await expect(yes).toBeEnabled()
      await expect(yes).not.toHaveAttribute('aria-disabled', 'true')
      await yes.click()
      await expect.poll(() => calls(page)).toContain('ui.save')
    })
  }
}

test('教示（追従）の「終了」の窓は変えない', async ({ page }) => {
  await open(page, { mode: 'TEACH_FOLLOW', state: 'FINISH' })
  await expect(page.getByTestId('w4-save-yes')).not.toHaveAttribute('aria-disabled', 'true')
})
