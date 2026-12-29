// D131: 回転は °/s・速度の段に手動走行の実際の速さ・「信頼度」は画面ごとに 1 か所。
import { test, expect } from '@playwright/test'
import {
  gotoScreen, gotoScreenWithOnsite, gotoScreenWithParams, paramsSetCalls,
} from './helpers.js'
import { openWorld } from './personWorld.js'

const PORTRAIT = { width: 800, height: 1280 }

async function openS11(page, wz) {
  await page.addInitScript((w) => {
    window.__thTestOdomTwist = { vx: 0, wz: w }
  }, wz)
  await gotoScreen(page, 'S11', { mode: 'MANUAL', state: 'RUN' })
  await page.locator('#s11').waitFor()
}

test('S-11: 回転は °/s の整数。rad/s を出さない', async ({ page }) => {
  await openS11(page, 0.5)
  await expect(page.getByTestId('gauge-rot')).toHaveText('29°/s')
  await expect(page.locator('#app')).not.toContainText('rad/s')
  await page.evaluate(() => window.__thSetTestOdomTwist({ vx: 0, wz: -1.0 }))
  await expect(page.getByTestId('gauge-rot')).toHaveText('−57°/s')
  // 静止付近の雑音（0.004 rad/s ≒ 0.2 °/s）は 0 のまま
  await page.evaluate(() => window.__thSetTestOdomTwist({ vx: 0, wz: -0.004 }))
  await expect(page.getByTestId('gauge-rot')).toHaveText('0°/s')
  await page.evaluate(() => window.__thSetTestOdomTwist(null))
  await expect(page.getByTestId('gauge-rot')).toHaveText('—°/s')
})

const PRESETS = { speed_preset_low: 0.27, speed_preset_mid: 0.55, speed_preset_high: 1.0 }

// limits を差し替えられる /params/get の代役（名前を見て返す）
async function openS50Run(page, limits) {
  await page.addInitScript(({ presets, lim }) => {
    window.__thParamsLimits = lim
    window.__thStubGet = (names) => {
      if (names.includes('v_jog_max')) {
        if (window.__thParamsLimits === 'fail') return Promise.reject(new Error('x'))
        return { effective: window.__thParamsLimits }
      }
      return { effective: names.includes('speed_preset_low') ? presets : {} }
    }
  }, { presets: PRESETS, lim: limits })
  await page.addInitScript(() => {
    window.__thTestState = { mode: 'IDLE', tracker_enabled: true }
    window.__thTestScreen = 'S01'
    window.__thParamsStubs = { get: (n) => window.__thStubGet(n) }
  })
  await page.goto('/')
  await page.getByTestId('s01-open-settings').click()
  await expect(page.locator('#s50')).toBeVisible()
}

const note = (page, name) => page.getByTestId(`s50-preset-note-speed_preset_${name}`)

test('S-50: 割合の下に手動走行の実際の速さ（効き値から）。保存する値は割合のまま', async ({ page }) => {
  await openS50Run(page, { v_jog_max: 0.55, v_max: 0.568 })
  await expect(note(page, 'low')).toHaveText('27 %（手動走行で約 0.15 m/s）')
  await expect(note(page, 'mid')).toHaveText('55 %（手動走行で約 0.30 m/s）')
  await expect(note(page, 'high')).toHaveText('100 %（手動走行で約 0.55 m/s）')
  // 入力中の割合で計算し直す（欄を離れる前）
  const low = page.locator('.s50-field', { hasText: '低速' }).locator('input')
  await low.fill('0.4')
  await expect(note(page, 'low')).toHaveText('40 %（手動走行で約 0.22 m/s）')
  await low.fill('')
  await expect(note(page, 'low')).toHaveText('')
  await low.fill('0.4')
  await low.blur()
  await page.getByTestId('s50-run-reason-testing').click()
  await page.getByTestId('s50-save-run').click()
  await expect.poll(async () => (await paramsSetCalls(page))[0]?.values).toEqual({ speed_preset_low: 0.4 })
})

test('S-50: 効き値が変わると速さも変わる（v_max が小さければそちらで切れる）', async ({ page }) => {
  await openS50Run(page, { v_jog_max: 0.8, v_max: 0.5 })
  await expect(note(page, 'low')).toHaveText('27 %（手動走行で約 0.22 m/s）')
  await expect(note(page, 'high')).toHaveText('100 %（手動走行で約 0.50 m/s）')
})

for (const [label, limits] of [
  ['値が無い', {}],
  ['null', { v_jog_max: null, v_max: 0.5 }],
  ['数でない', { v_jog_max: 0.55, v_max: 'x' }],
  ['読めない', 'fail'],
]) {
  test(`S-50: 上限が${label}間は % だけ`, async ({ page }) => {
    await openS50Run(page, limits)
    await expect(note(page, 'low')).toHaveText('27 %')
    await expect(note(page, 'high')).toHaveText('100 %')
  })
}

const TARGETS = {
  candidates: [{ x: 1.2, y: 0.4 }, { x: -0.8, y: 0.6 }],
  selected_index: 0, confidence: 0.87, is_lost: false, lost_reason: '',
}

async function confidenceTexts(page) {
  return (await page.locator('#app').innerText()).match(/信頼度|確信度/g) ?? []
}

// svg の text は innerText に入らないことがあるので、レーダーの中も数える
async function expectOnePlace(page, where) {
  const n = await page.evaluate(() => (document.getElementById('app').textContent.match(/信頼度|確信度/g) ?? []).length)
  expect(n, `${where}: 信頼度の出る数`).toBe(1)
}

for (const [screen, state, id] of [
  ['S10', { mode: 'FOLLOW', state: 'SELECT', tracker_enabled: true }, '#s10'],
  ['S12', { mode: 'TEACH_FOLLOW', state: 'SELECT', tracker_enabled: true }, '#s12'],
]) {
  test(`${screen}: 信頼度は左上の見出しだけ。人の印のそばは「対象」`, async ({ page }) => {
    await gotoScreenWithOnsite(page, screen, state, { targets: TARGETS })
    await page.locator(id).waitFor()
    await expect(page.locator(`${id} .radar-full > .cap`)).toHaveText('対象: 1 番（信頼度 87%）')
    await expect(page.getByTestId('radar-selected-label')).toHaveText('対象')
    await expect(page.getByTestId('radar-confidence')).toHaveCount(0)
    await expectOnePlace(page, screen)
    expect((await confidenceTexts(page)).includes('確信度')).toBe(false)
  })
}

for (const [screen, state] of [['S20', { mode: 'PREP', state: 'MAPPING' }], ['S21', { mode: 'SUMMON', state: 'POINT' }]]) {
  test(`${screen}: 信頼度は地図の下の帯の 1 か所だけ。人の印のそばは「対象」`, async ({ page }) => {
    await openWorld(page, screen, { state, world: { people: [{ id: 'a', x: 3, y: 2.4 }, { id: 'b', x: 1.2, y: 3 }], selected: 'a' } })
    if (screen === 'S20') await page.getByTestId('s20-method-person').click()
    const s = screen.toLowerCase()
    await expect(page.getByTestId(`${s}-person-line`)).toHaveText('対象: 1 番（信頼度 87%）')
    await expect(page.getByTestId(`${s}-map-person-label`)).toHaveText('対象')
    await expectOnePlace(page, screen)
  })
}

// 縦長・文字サイズ「特大」で横にはみ出さない・文字が切れない
async function clipped(page, selector) {
  return page.evaluate((sel) => [...document.querySelectorAll(sel)].flatMap((el) => {
    const over = el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0
    const r = el.getBoundingClientRect()
    const app = document.getElementById('app').getBoundingClientRect()
    return over || r.right > app.right + 1 || r.bottom > app.bottom + 1
      ? [`${el.className} ${el.scrollWidth}/${el.clientWidth} bottom=${r.bottom}/${app.bottom}`] : []
  }), selector)
}

for (const [name, size] of [['横長', { width: 1280, height: 800 }], ['縦長', PORTRAIT]]) {
  test(`${name}・特大: S-50 の速さの文と S-11 の回転が切れない`, async ({ page }) => {
    await page.setViewportSize(size)
    await page.addInitScript(() => window.localStorage.setItem('th.fontScale', 'xlarge'))
    await openS50Run(page, { v_jog_max: 0.55, v_max: 0.568 })
    await expect(note(page, 'high')).toContainText('m/s')
    expect(await clipped(page, '.s50-field, .s50-field-note, .s50-grid')).toEqual([])
    // 速さの文を足しても区画は縦にスクロールしない
    const extra = await page.locator('#s50 .pbody').evaluate((el) => el.scrollHeight - el.clientHeight)
    expect(extra).toBeLessThanOrEqual(0)
  })

  test(`${name}・特大: S-11 の回転が切れない`, async ({ page }) => {
    await page.setViewportSize(size)
    await page.addInitScript(() => window.localStorage.setItem('th.fontScale', 'xlarge'))
    await openS11(page, -1.2)
    await expect(page.getByTestId('gauge-rot')).toHaveText('−69°/s')
    expect(await clipped(page, '[data-testid="gauge-rot"], .gauge .top')).toEqual([])
  })
}
