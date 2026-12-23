// 行き先に着いたら右列 ① の「残り」を消す（Spec-webui.md §3.11・D134）。
// 着いてから向きを合わせている間も、着いた後も出さない。移動中・一時停止中・
// 経路が塞がれて待つ間は今までどおり出す。
import { test, expect } from '@playwright/test'
import { gotoScreenWithOnsite, setTestState, panelProgress } from './helpers.js'

function pin(id, name, kind, x, y) {
  return {
    id, name, kind, registered_at: '',
    pose: { position: { x, y, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
  }
}

const PINS = [
  pin('p1', '盤 A-1', 'PANEL', 86, 88),
  pin('p2', '盤 A-2', 'PANEL', 176, 88),
  pin('h', '待機場所', 'HOME', 70, 190),
]
const TARGETS = { candidates: [], selected_index: -1, confidence: 0, is_lost: false, lost_reason: '' }
const toPin = (x, y) => [{ x: x - 3, y }, { x, y }]

async function open(page, state, extra = {}) {
  await gotoScreenWithOnsite(page, 'S21', { ...state, tracker_enabled: true }, {
    pins: PINS, targets: TARGETS, pose: { x: 0, y: 0, yaw: 0 },
    openVenueMap: { success: true, message: '' }, ...extra,
  })
  await page.locator('#s21').waitFor()
}

const where = (page) => page.getByTestId('s21-where')
const remain = (page) => page.getByTestId('s21-where-remain')
const setPose = (page, x, y) => page.evaluate((p) => window.__thSetTestRoutePose(p), { x, y, yaw: 0 })
const to = (page, mode, state) => setTestState(page, { mode, state, tracker_enabled: true })

test('配電盤: 移動中・塞がれた・一時停止は残りを出し、向き合わせと着いた後は「に到着」だけ', async ({ page }) => {
  await open(page, { mode: 'PANEL_NAV', state: 'NAV' }, { pose: { x: 83, y: 88, yaw: 0 }, plannedPath: toPin(86, 88) })
  for (const state of ['NAV', 'BLOCKED', 'PAUSE']) {
    await to(page, 'PANEL_NAV', state)
    await expect(where(page), state).toHaveText('盤 A-1 へ')
    await expect(remain(page), state).toHaveText('残り 3.0 m')
  }
  await to(page, 'PANEL_NAV', 'NAV')
  await setPose(page, 85.8, 88)
  await to(page, 'PANEL_NAV', 'ALIGN')
  await expect(where(page)).toHaveText('盤 A-1 に到着')
  await expect(remain(page)).toHaveCount(0)
})

test('配電盤: 行き先を選んでから着くまで通して、AT_PANEL はどの状態でも残りを出さない', async ({ page }) => {
  await page.addInitScript(() => { window.__thTestMapSession = { slot: 'VENUE', mode: 'LOCALIZING' } })
  await open(page, { mode: 'AT_HOME', state: 'IDLE_H' }, {
    pose: { x: 83, y: 88, yaw: 0 }, selectPin: { success: true, message: '' },
    panelProgress: panelProgress('PANEL', 'p1'),
  })
  await page.getByTestId('s21-dest-next-panel').click()
  await to(page, 'PANEL_NAV', 'NAV')
  await expect(remain(page)).toHaveText('残り 3.0 m')
  await setPose(page, 85.8, 88)
  for (const state of ['IDLE_P', 'PAUSE', 'WORKING', 'ADJUST']) {
    await to(page, 'AT_PANEL', state)
    await expect(where(page), state).toHaveText('盤 A-1 に到着')
    await expect(remain(page), state).toHaveCount(0)
  }
})

test('呼び寄せ: 向き合わせ・位置指定・退避待ちは残りを出さず、移動中と一時停止は出す', async ({ page }) => {
  await open(page, { mode: 'SUMMON', state: 'NAV' }, { pose: { x: 37, y: 40, yaw: 0 }, plannedPath: toPin(40, 40) })
  for (const state of ['NAV', 'BLOCKED', 'PAUSE']) {
    await to(page, 'SUMMON', state)
    await expect(remain(page), state).toHaveText('残り 3.0 m')
  }
  await to(page, 'SUMMON', 'NAV')
  await setPose(page, 39.9, 40)
  await to(page, 'SUMMON', 'ALIGN')
  await expect(remain(page)).toHaveCount(0)
  await expect(where(page)).toHaveText('呼び寄せの位置')
  for (const state of ['POINT', 'WAIT_CLEAR']) {
    await to(page, 'SUMMON', state)
    await expect(remain(page), state).toHaveCount(0)
  }
})

// HOME_NAV に ALIGN は無い（向き合わせは NAV のまま）。到着の許容差に入ったら着いた扱い。
test('待機場所: 移動中は残りを出し、到着の許容差に入ったら（向き合わせ中も）「待機場所」だけ', async ({ page }) => {
  await open(page, { mode: 'HOME_NAV', state: 'NAV' }, { pose: { x: 67, y: 190, yaw: 0 }, plannedPath: toPin(70, 190) })
  await expect(where(page)).toHaveText('待機場所 へ')
  await expect(remain(page)).toHaveText('残り 3.0 m')
  await setPose(page, 69.8, 190)   // まだ 0.2 m 手前
  await expect(remain(page)).toHaveCount(1)
  await setPose(page, 69.9, 190)
  await expect(remain(page)).toHaveCount(0)
  await expect(where(page)).toHaveText('待機場所')
  // 一時停止中と経路待ちは今までどおり
  for (const state of ['PAUSE', 'BLOCKED']) {
    await to(page, 'HOME_NAV', state)
    await expect(remain(page), state).toHaveCount(1)
    await expect(where(page), state).toHaveText('待機場所 へ')
  }
  await to(page, 'AT_HOME', 'IDLE_H')
  await expect(where(page)).toHaveText('待機場所')
  await expect(remain(page)).toHaveCount(0)
})

for (const [name, size] of [['landscape', { width: 1600, height: 900 }], ['portrait', { width: 800, height: 1280 }]]) {
  for (const font of ['normal', 'xlarge']) {
    test(`着いたあとの見出し ${name} 文字=${font}`, async ({ page }) => {
      await page.setViewportSize(size)
      await page.addInitScript((f) => window.localStorage.setItem('th.fontScale', f), font)
      await open(page, { mode: 'PANEL_NAV', state: 'ALIGN' }, { pose: { x: 85.8, y: 88, yaw: 0 }, plannedPath: toPin(86, 88) })
      await expect(where(page)).toHaveText('盤 A-1 に到着')
      await expect(remain(page)).toHaveCount(0)
      const clipped = await where(page).evaluate((el) => el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0)
      expect(clipped).toBe(false)
      await page.screenshot({ path: `../../.briefs/tmp/arrived-${name}-${font}.png` })
    })
  }
}
