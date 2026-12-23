// 人は「押した位置」で選ぶ（Spec-modes §9.1）: レーダー（S-10・S-12）。番号と一緒に押した人の
// 座標を送り、約 1 秒で選ばれなければ見出し（左上）で知らせる。地図の側は person-map.spec.js。
import { test, expect } from '@playwright/test'
import { setTestState } from './helpers.js'

const A = { x: 1.6, y: 0.6 }
const B = { x: 1.4, y: -0.8 }
const C = { x: -0.8, y: 0.9 }
const targets = (candidates, selected_index = -1, extra = {}) => ({
  candidates, selected_index, confidence: 0.87, is_lost: false, lost_reason: '', ...extra,
})
const FAILED = '選べませんでした。もう一度押してください'
const OTHER = '別の人が選ばれました。もう一度、人を押してください'
const SCREENS = {
  s10: { mode: 'FOLLOW', state: 'SELECT', leave: { mode: 'FOLLOW', state: 'RUN' } },
  s12: { mode: 'TEACH_FOLLOW', state: 'ROUTE_SEL', leave: { mode: 'TEACH_FOLLOW', state: 'REC' } },
}

async function open(page, s, tg, { accepted = true, font = 'normal' } = {}) {
  await page.addInitScript(({ screen, mode, state, t, ok, f }) => {
    localStorage.setItem('th.fontScale', f)
    window.__thTestState = { mode, state, tracker_enabled: true }
    window.__thTestScreen = screen
    window.__thTestPersonTargets = t
    window.__thTestTrigger = { 'ui.select_target': () => ({ accepted: ok, reject_reason_key: null }) }
  }, { screen: s.toUpperCase(), ...SCREENS[s], t: tg, ok: accepted, f: font })
  await page.goto('/')
  await page.locator(`#${s}`).waitFor()
}
const feed = (page, t) => page.evaluate((v) => window.__thSetTestPersonTargets(v), t)
const sent = (page) => page.evaluate(() => (window.__thTriggerCalls ?? []).filter((c) => c.trigger === 'ui.select_target').map((c) => c.argJson))
const cand = (page, i) => page.getByTestId(`radar-cand-${i}`)
// 右側の候補は S-12 の入口のカードに隠れないので、キーでも押せる形で押す
const press = async (page, i) => { await cand(page, i).focus(); await page.keyboard.press('Enter') }

for (const s of ['s10', 's12']) {
  const failed = (page) => page.getByTestId(`${s}-select-failed`)

  test(`${s}: 押した候補の番号と座標を送る`, async ({ page }) => {
    await open(page, s, targets([A, B]))
    await press(page, 1)
    expect(await sent(page)).toEqual([{ index: 1, x: B.x, y: B.y }])
    await feed(page, targets([B, A]))
    await press(page, 1)
    expect((await sent(page))[1]).toEqual({ index: 1, x: A.x, y: A.y })
  })

  for (const [label, sel] of [['誰も選ばれない', -1], ['前の人のまま', 0]]) {
    test(`${s}: ${label}と、約 1 秒で「選べませんでした」。次に押すと消える`, async ({ page }) => {
      await open(page, s, targets([A, B], sel))
      await press(page, 1)
      await page.waitForTimeout(600)
      await expect(failed(page)).toHaveCount(0)
      await expect(failed(page)).toHaveText(FAILED)
      await press(page, 1)
      await expect(failed(page)).toHaveCount(0)
    })
  }

  test(`${s}: 並びが変わって押した人が選ばれれば、何も出ない`, async ({ page }) => {
    await open(page, s, targets([A, B], 0))
    await press(page, 1)
    await feed(page, targets([B, A], 0))
    await page.waitForTimeout(1400)
    await expect(failed(page)).toHaveCount(0)
  })

  test(`${s}: 前の人でも押した人でもない人が選ばれたら「別の人」`, async ({ page }) => {
    await open(page, s, targets([A, B, C], 0))
    await press(page, 1)
    await feed(page, targets([A, B, C], 2))
    await expect(failed(page)).toHaveText(OTHER)
  })

  test(`${s}: 遅れて選ばれたら消える`, async ({ page }) => {
    await open(page, s, targets([A, B], 0))
    await press(page, 1)
    await expect(failed(page)).toHaveText(FAILED)
    await feed(page, targets([A, B], 1))
    await expect(failed(page)).toHaveCount(0)
  })

  test(`${s}: 選ぶ状態を抜けたら消える。抜けたあとに遅れて出ることもない`, async ({ page }) => {
    await open(page, s, targets([A, B], 0))
    await press(page, 1)
    await expect(failed(page)).toHaveText(FAILED)
    await setTestState(page, SCREENS[s].leave)
    await expect(failed(page)).toHaveCount(0)
    await setTestState(page, { mode: SCREENS[s].mode, state: SCREENS[s].state })
    await page.waitForTimeout(300)
    await expect(failed(page)).toHaveCount(0)
    await press(page, 1)
    await setTestState(page, SCREENS[s].leave)
    await page.waitForTimeout(1400)
    await expect(failed(page)).toHaveCount(0)
  })

  test(`${s}: 機体が指示を断ったときは出さない`, async ({ page }) => {
    await open(page, s, targets([A, B], 0), { accepted: false })
    await press(page, 1)
    await page.waitForTimeout(1400)
    await expect(failed(page)).toHaveCount(0)
  })

  for (const [name, vp] of [['横', { width: 1280, height: 720 }], ['縦', { width: 800, height: 1280 }]]) {
    test.describe(name, () => {
      test.use({ viewport: vp })
      test(`${s} 特大: 文が区画からはみ出さず、隠れない`, async ({ page }) => {
        await open(page, s, targets([A, B], 0), { font: 'xlarge' })
        await press(page, 1)
        const el = failed(page)
        await expect(el).toHaveText(FAILED)
        const fits = await el.evaluate((e) => {
          const r = e.getBoundingClientRect()
          const box = e.closest('.radar-full').getBoundingClientRect()
          const hit = [[r.left + 2, r.top + r.height / 2], [r.right - 2, r.top + r.height / 2]].map(([x, y]) => {
            e.parentElement.style.pointerEvents = 'auto'
            const top = document.elementFromPoint(x, y)
            e.parentElement.style.pointerEvents = ''
            return top === e
          })
          return { inside: r.left >= box.left && r.right <= box.right && r.bottom <= box.bottom, hit }
        })
        expect(fits).toEqual({ inside: true, hit: [true, true] })
      })
    })
  }
}
