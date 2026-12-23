// 呼び寄せ中に手動パネル（W-6）を開いている間、呼び寄せの帯はパネルの左に収まる
// （Spec-webui.md §4.0「覆ってはいけないもの」。「記録」がいつも見えて押せる）。
// 帯の文は折り返してよいが欠けない。閉じたら元の幅。ほかの要素は動かない。
import { test, expect } from '@playwright/test'
import {
  gotoScreenWithOnsite, unlockOnsiteVenueMap, setTestState, onsiteServiceCalls,
} from './helpers.js'
import { feedTargets, seedPinParams } from './personWorld.js'

const ROUTE_MAP = {
  info: {
    resolution: 0.5, width: 4, height: 4,
    origin: { position: { x: -1, y: -1 }, orientation: { x: 0, y: 0, w: 1, z: 0 } },
  },
  data: [0, 100, -1, 0, 100, 0, 0, -1, -1, 0, 100, 0, 0, -1, 100, 0],
}
const TARGETS = {
  candidates: [{ x: 1.2, y: 0.4 }], selected_index: 0, confidence: 0.87,
  is_lost: false, lost_reason: '',
}
const BAND = '[data-testid="s21-summon-band"]'

const SIZES = [
  ['横長', { width: 1600, height: 900 }],
  ['横長小', { width: 1280, height: 720 }],
  ['縦長', { width: 800, height: 1280 }],
  ['縦長小', { width: 768, height: 1024 }],
]

async function open(page, { state = 'POINT', tracker = true, extra = {} } = {}) {
  await seedPinParams(page)
  await gotoScreenWithOnsite(page, 'S21', { mode: 'IDLE', state: 'NONE', tracker_enabled: tracker }, {
    pins: [], targets: TARGETS, pose: { x: 0, y: 0, yaw: 0 }, routeMap: ROUTE_MAP,
    twoPoint: { accepted: true, reject_reason_key: null, yaw: 0, has_point: true, x: 1.2, y: 0.4 },
    openVenueMap: { success: true, message: '' }, ...extra,
  })
  await unlockOnsiteVenueMap(page)
  await setTestState(page, { mode: 'SUMMON', state, tracker_enabled: tracker })
  if (tracker) await feedTargets(page, TARGETS)
  await expect(page.locator(BAND)).toBeVisible()
}

const box = (page, sel) => page.locator(sel).boundingBox()

// ほかの要素（地図の枠・右列・操作）の位置と大きさ。
const others = async (page) => ({
  map: await box(page, '[data-testid="s21-map"]'),
  rcol: await box(page, '#s21 .rcol'),
  manual: await box(page, '[data-testid="s21-manual"]'),
  abort: await box(page, '[data-testid="s21-abort"]'),
})

// 帯の中身が帯からはみ出さない・切れない・重ならない。
const bandProblems = (page) => page.locator(BAND).evaluate((band) => {
  const bad = []
  const bb = band.getBoundingClientRect()
  const leaves = [...band.querySelectorAll('*')].filter((n) => {
    const r = n.getBoundingClientRect()
    return r.width > 1 && r.height > 1
  })
  for (const n of leaves) {
    const r = n.getBoundingClientRect()
    const name = n.getAttribute('data-testid') || n.className || n.tagName
    if (r.left < bb.left - 0.5 || r.right > bb.right + 0.5
      || r.top < bb.top - 0.5 || r.bottom > bb.bottom + 0.5) bad.push(`はみ出し: ${name}`)
    if (n.clientWidth > 0 && (n.scrollWidth > n.clientWidth + 1 || n.scrollHeight > n.clientHeight + 1)
      && getComputedStyle(n).overflow !== 'visible') bad.push(`切れ: ${name}`)
  }
  // 文とボタンが重ならない
  const items = [...band.querySelectorAll('.stp, .msg, .note, .btn')]
    .map((n) => [n.getAttribute('data-testid') || n.className, n.getBoundingClientRect()])
    .filter(([, r]) => r.width > 1)
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      const [an, a] = items[i]
      const [bn, b] = items[j]
      const w = Math.min(a.right, b.right) - Math.max(a.left, b.left)
      const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
      if (w > 1 && h > 1) bad.push(`重なり: ${an} / ${bn}`)
    }
  }
  return bad
})

// 開く → 帯がパネルの左に収まる → 閉じる → 元どおり。
async function checkPanel(page, buttonTestId) {
  const closed = await box(page, BAND)
  // 閉じている間は主表示の幅いっぱい（左右の余白が同じ）
  const main = await box(page, '#s21 [data-pos="main"]')
  expect(main.x + main.width - (closed.x + closed.width), '閉じているのに帯が縮んでいる')
    .toBeCloseTo(closed.x - main.x, 0)
  const before = await others(page)
  await page.getByTestId('s21-manual').click()
  const panel = page.locator('#jogWin')
  await expect(panel).toBeVisible()
  await expect.poll(async () => {
    const b = await box(page, BAND)
    const p = await panel.boundingBox()
    return b.x + b.width <= p.x
  }, { message: '帯がパネルに覆われている' }).toBe(true)
  const b = await box(page, BAND)
  expect(b.x).toBeCloseTo(closed.x, 0)
  expect(b.y).toBeCloseTo(closed.y, 0)
  expect(b.height).toBeCloseTo(closed.height, 0)
  expect(await others(page)).toEqual(before)
  expect(await bandProblems(page)).toEqual([])
  if (buttonTestId) {
    const hit = await page.getByTestId(buttonTestId).evaluate((el) => {
      const r = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
    })
    expect(hit, `${buttonTestId} の上に何かが載っている`).toBe(true)
  }
  await panel.getByRole('button', { name: '閉じる' }).click()
  await expect(panel).toBeHidden()
  expect(await box(page, BAND)).toEqual(closed)
}

for (const [name, size] of SIZES) {
  for (const font of ['normal', 'xlarge']) {
    test.describe(`${name} 文字=${font}`, () => {
      test.beforeEach(async ({ page }) => {
        await page.setViewportSize(size)
        await page.addInitScript((f) => window.localStorage.setItem('th.fontScale', f), font)
      })

      test('呼び寄せの手順 1・2・向き・拒否の文で、記録が押せる', async ({ page }) => {
        await open(page)
        await checkPanel(page, 's21-wiz-press')
        // パネルを開いたまま記録を押せる（手順 2 へ）
        await page.getByTestId('s21-manual').click()
        await page.getByTestId('s21-wiz-press').click()
        await expect(page.locator(BAND)).toContainText('呼び寄せ 2/2')
        expect((await onsiteServiceCalls(page)).filter((c) => c.service === '/onsite/two_point')).toHaveLength(1)
        await page.locator('#jogWin').getByRole('button', { name: '閉じる' }).click()
        await checkPanel(page, 's21-wiz-press')
        // 拒否の文が出ても欠けない（①からやり直しになる）
        const step2 = async () => {
          await feedTargets(page, { ...TARGETS, candidates: [{ x: 1.2, y: 1.4 }] })
          await expect(page.getByTestId('s21-wiz-press')).toBeEnabled()
        }
        await step2()
        await page.evaluate(() => { window.__thTestTwoPoint = { accepted: false, reject_reason_key: 'two_point_too_close' } })
        await page.getByTestId('s21-wiz-press').click()
        await expect(page.getByTestId('s21-wiz-err')).toBeVisible()
        await checkPanel(page, 's21-wiz-press')
        // 向きが決まった表示
        await feedTargets(page, TARGETS)
        await page.evaluate((p) => { window.__thTestTwoPoint = p }, { accepted: true, reject_reason_key: null, yaw: 0, has_point: true, x: 1.2, y: 0.4 })
        await page.getByTestId('s21-wiz-press').click()
        await expect(page.locator(BAND)).toContainText('呼び寄せ 2/2')
        await step2()
        await page.evaluate(() => { window.__thTestTwoPoint = { accepted: true, reject_reason_key: null, yaw: -Math.PI } })
        await page.getByTestId('s21-wiz-press').click()
        await expect(page.getByTestId('s21-wiz-done')).toBeVisible()
        await checkPanel(page, null)
      })

      test('退避待ちに変わっても、開いたままのパネルの左に収まる', async ({ page }) => {
        // 退避待ちの間は「手動」を押せないので、手順の間に開いたまま変わる。
        await open(page, {
          extra: { waitClear: { distance_m: 0.4, remaining_sec: 7, satisfied: false, verdict: 'WAITING' } },
        })
        await page.getByTestId('s21-manual').click()
        const panel = page.locator('#jogWin')
        await setTestState(page, { mode: 'SUMMON', state: 'WAIT_CLEAR', tracker_enabled: true })
        await expect(page.getByTestId('s21-clear-box')).toBeVisible()
        await expect(panel).toBeVisible()
        const b = await box(page, BAND)
        expect(b.x + b.width).toBeLessThanOrEqual((await panel.boundingBox()).x)
        expect(await bandProblems(page)).toEqual([])
        await page.getByTestId('s21-wait-cancel').click({ trial: true })
      })

      test('人検出が止まっている帯も欠けない', async ({ page }) => {
        await open(page, { tracker: false })
        await expect(page.getByTestId('s21-summon-tracker-off')).toBeVisible()
        await checkPanel(page, null)
      })
    })
  }
}
