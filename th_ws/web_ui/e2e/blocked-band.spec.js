// e2e/blocked-band.spec.js — 経路が塞がれたとき（Spec-webui.md §1.0.1・§3.11。D136）。
// 窓を出さず帯に「待ち時間」と「別の道を探す」を出す。機体は偽物（/system/state と
// /system/effect の種）で、時間は機体の時計（header.stamp − since）を進めて確かめる。
// 画面の写真は test-results/blocked-band/ に残す。
// 変異: ボタンを隠す条件を足す／並びの最後へ動かす／時間で幅が変わる／S-21 以外で出ない／
// 案内を無視する／select_pin の失敗でも ui.goto を送る／一時停止中も押せる／時間が 0 に戻る。
import { test, expect } from '@playwright/test'
import {
  gotoScreenWithLimiter, gotoScreenWithOnsite, setTestState, setTestEffect, setTestActiveFaults,
  setTestStale, onsiteServiceCalls, panelProgress, setTestPanelProgress,
} from './helpers.js'
import { FONT_SCALES } from '../src/parts/fontScale.js'

const LANDSCAPE = { name: '横長', width: 1280, height: 720 }
const PORTRAIT = { name: '縦長', width: 960, height: 1280 }
const SINCE = 1000
const stamp = (elapsedSec, since = SINCE) => ({ header: { stamp: { sec: since + elapsedSec, nanosec: 0 } } })
const blocked = (elapsedSec = 80, extra = {}) => ({
  mode: 'PANEL_NAV', state: 'BLOCKED', zone: 'OUT', speed_limit: 'v_slow', auto_brake: true,
  since: { sec: SINCE, nanosec: 0 }, ...stamp(elapsedSec), ...extra,
})
const PASS = { alive: true, action: 'PASS', nearest_obstacle_m: 5.0, source_class: 'AUTO', applied_limit_mps: 0.3, approach_warning: false }
const STOP = { ...PASS, action: 'STOP', nearest_obstacle_m: 0.3, applied_limit_mps: 0 }
const guide = (key) => ({ name: 'guide', dest: 'WebUI', args_json: JSON.stringify({ key }) })

const band = (page) => page.locator('[data-testid="band-item"][data-key="path_blocked"]')
const time = (page) => page.getByTestId('band-blocked-time')
const reroute = (page) => page.getByTestId('band-reroute')
const items = (page) => page.getByTestId('band-item')
const triggers = (page) => page.evaluate(() => window.__thTriggerCalls ?? [])
const sent = async (page, name) => (await triggers(page)).filter((c) => c.trigger === name)
const accept = (page, names) => page.evaluate((n) => {
  window.__thTestTrigger = { ...window.__thTestTrigger, ...Object.fromEntries(n.map((k) => [k, { accepted: true }])) }
}, names)

async function open(page, { size = LANDSCAPE, state = blocked(), limiter = PASS, screen = 'S21', font = 'normal' } = {}) {
  await page.setViewportSize({ width: size.width, height: size.height })
  await page.addInitScript((f) => localStorage.setItem('th.fontScale', f), font)
  await gotoScreenWithLimiter(page, screen, state, limiter)
  await page.locator('#stateBand').waitFor({ state: 'attached' })
}

// ボタンの位置・大きさ。非常停止との隙間・帯からのはみ出し・押せる大きさも同時に見る
async function buttonBox(page, where) {
  const r = await page.evaluate(() => {
    const btn = document.querySelector('[data-testid="band-reroute"]')
    const b = btn.getBoundingClientRect()
    const bandBox = document.getElementById('stateBand').getBoundingClientRect()
    const estop = document.querySelector('.estop-plate').getBoundingClientRect()
    const top = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)
    const cut = [...document.querySelectorAll('#stateBand .bi')].filter((el) => {
      const name = el.querySelector('.bi-name')
      return name.scrollWidth > name.clientWidth + 1 || el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight
    }).map((el) => el.dataset.key)
    return {
      box: [b.left, b.top, b.width, b.height].map(Math.round),
      gap: estop.left - b.right,
      inside: b.left >= bandBox.left && b.right <= bandBox.right + 0.5 && b.top >= bandBox.top && b.bottom <= bandBox.bottom + 0.5,
      onTop: top === btn,
      clipped: btn.scrollWidth > btn.clientWidth,
      cut,
      // 縦に潰れた名前が無い（段の中に収まる）
      outside: [...document.querySelectorAll('#stateBand .bi .bi-name')].filter((n) => {
        const k = n.getBoundingClientRect()
        return k.bottom > bandBox.bottom + 1 || k.right > estop.left + 1
      }).length,
    }
  })
  expect(r.onTop, `${where}: ボタンが隠れている`).toBe(true)
  expect(r.inside, `${where}: ボタンが帯からはみ出す`).toBe(true)
  expect(r.clipped, `${where}: ボタンの文が切れる`).toBe(false)
  expect(r.gap, `${where}: 非常停止の隣`).toBeGreaterThanOrEqual(40)
  expect(r.box[3], `${where}: ボタンが小さい`).toBeGreaterThanOrEqual(56)
  expect(r.cut, `${where}: 名前が切れた`).toEqual([])
  expect(r.outside, `${where}: 名前がはみ出す`).toBe(0)
  return r.box
}

for (const size of [LANDSCAPE, PORTRAIT]) {
  for (const font of Object.keys(FONT_SCALES)) {
    test(`ボタンは時間の桁・重なり・2 行目が替わっても同じ座標（${size.name}・${font}）`, async ({ page }) => {
      await open(page, { size, font, state: blocked(9) })
      await accept(page, ['ui.reroute'])
      const base = await buttonBox(page, '9 秒')
      const same = async (where) => expect(await buttonBox(page, where), where).toEqual(base)
      for (const sec of [10, 59, 60, 540, 600, 5999]) {
        await setTestState(page, stamp(sec))
        await same(`${sec} 秒`)
      }
      await setTestState(page, stamp(80))
      const shot = (name) => page.screenshot({ path: `test-results/blocked-band/${name}-${size.name}-${font}.png` })
      await shot('alone')
      // 黄・白
      await setTestState(page, { auto_brake: false })
      await setTestEffect(page, guide('home_arrived'))
      await expect(items(page)).toHaveCount(3)
      await same('黄と白')
      await shot('overlap')
      // 赤が加わる
      await setTestActiveFaults(page, ['LIDAR_LOST', 'ESP32_DISCONNECTED'])
      await expect(items(page)).toHaveCount(6)
      await same('赤・黄・白')
      await shot('red')
      await setTestActiveFaults(page, [])
      // 短い文: 探している → 長い文: 別の道なし → 消えて 1 件に戻る
      await reroute(page).click()
      await expect(band(page)).toContainText('別の道を探しています')
      await same('探している')
      await shot('searching')
      await setTestEffect(page, guide('reroute_no_path'))
      await expect(band(page)).toContainText('別の道は見つかりません')
      await same('別の道なし（重なり）')
      await setTestState(page, { auto_brake: true })
      await page.locator('[data-key="home_arrived"]').waitFor({ state: 'detached', timeout: 8000 })
      await expect(items(page)).toHaveCount(1)
      await same('別の道なし（1 件）')
      await shot('nopath')
    })
  }

  test(`並び順によらず先頭。横長は文のすぐ右、縦長は帯の左端（${size.name}）`, async ({ page }) => {
    await open(page, { size })
    await setTestActiveFaults(page, ['LIDAR_LOST'])
    const r = await page.evaluate(() => {
      const box = (s) => document.querySelector(s).getBoundingClientRect()
      return {
        band: box('#stateBand'), btn: box('[data-testid="band-reroute"]'),
        text: box('#stateBand .bk'), red: box('[data-key="LIDAR_LOST"]'),
      }
    })
    if (size === LANDSCAPE) {
      expect(r.btn.left - r.text.right).toBeGreaterThanOrEqual(0)
      expect(r.btn.left - r.text.right).toBeLessThanOrEqual(20)
      expect(r.red.left).toBeGreaterThan(r.btn.right)
    } else {
      expect(r.btn.left - r.band.left).toBeLessThanOrEqual(12)
      expect(r.red.left).toBeGreaterThan(r.btn.right)
      expect(r.red.top).toBeGreaterThanOrEqual(r.text.bottom - 0.5)
    }
  })

  test(`「再表示」で帯が狭くなってもボタンは同じ座標（${size.name}）`, async ({ page }) => {
    await open(page, { size })
    const base = await buttonBox(page, '再表示なし')
    await page.evaluate(() => {
      const b = document.createElement('button')
      b.id = 'faultBadge'
      b.className = 'show'
      b.textContent = '再表示'
      document.getElementById('faultBox').appendChild(b)
    })
    expect(await buttonBox(page, '再表示あり')).toEqual(base)
  })
}

test('文: 名前と時間、次にすること。時間は読み上げず、進んでも帯を測り直さない', async ({ page }) => {
  await open(page, { state: blocked(5, { auto_brake: false }) })
  await expect(band(page)).toContainText('経路が塞がれています')
  await expect(band(page)).toContainText('物をどける　空けば自動で続きを走ります')
  await expect(band(page)).toHaveAttribute('data-tone', 'yellow')
  await expect(time(page)).toHaveText('5 秒')
  await expect(time(page)).toHaveAttribute('aria-hidden', 'true')
  await page.evaluate(() => {
    window.__muts = 0
    new MutationObserver((list) => { window.__muts += list.length })
      .observe(document.getElementById('stateBand'), { attributes: true, subtree: true, childList: true })
  })
  for (const [sec, text] of [[59, '59 秒'], [60, '1 分 0 秒'], [80, '1 分 20 秒'], [600, '10 分 0 秒']]) {
    await setTestState(page, stamp(sec))
    await expect(time(page)).toHaveText(text)
  }
  expect(await page.evaluate(() => window.__muts)).toBe(0)
})

test('時間は機体の時計で数える（開き直しても 0 に戻らない・負にならない）', async ({ page }) => {
  await open(page, { state: blocked(200) })
  await expect(time(page)).toHaveText('3 分 20 秒')
  await setTestState(page, stamp(-30))
  await expect(time(page)).toHaveText('0 秒')
})

// 画面はモードから決まる（screenRouting.js）。PANEL_NAV のまま別の画面が出るのは
// 疎通確認（S-00）を開いたときと、試験専用の S-11（DRIVE_S11）。
for (const screen of ['S00', 'DRIVE_S11', 'S21']) {
  test(`どの画面でも帯とボタンが出て ui.reroute を 1 回送る（${screen}）`, async ({ page }) => {
    await open(page, { screen })
    await accept(page, ['ui.reroute'])
    // 押してすぐの二度押しは送らない
    await reroute(page).evaluate((b) => { b.click(); b.click() })
    await expect(reroute(page)).toBeDisabled()
    await expect(reroute(page)).toHaveText('探しています')
    expect(await sent(page, 'ui.reroute')).toHaveLength(1)
    await expect(page.locator('#overlay.show')).toHaveCount(0)
  })
}

test('窓は出さず、古い機体の open_window W-5 が届いても無視する', async ({ page }) => {
  await open(page, { screen: 'S21' })
  await setTestEffect(page, { name: 'open_window', dest: 'WebUI', args_json: JSON.stringify({ id: 'W-5' }) })
  await expect(page.locator('#overlay.show')).toHaveCount(0)
  await expect(page.locator('.mapWrap, [data-testid="s21-map-gate"]').first()).toBeVisible()
})

for (const mode of ['SUMMON', 'HOME_NAV']) {
  test(`${mode}/BLOCKED でもボタンを出す`, async ({ page }) => {
    await open(page, { state: blocked(3, { mode }) })
    await expect(reroute(page)).toBeEnabled()
  })
}

test('AUTO_MEASURE の BLOCKED は知らせと時間だけでボタンを出さない', async ({ page }) => {
  await open(page, { state: blocked(61, { mode: 'AUTO_MEASURE' }) })
  await expect(time(page)).toHaveText('1 分 1 秒')
  await expect(reroute(page)).toHaveCount(0)
  await expect(items(page)).toHaveCount(1)
})

test('「前に障害物があります」を重ねない', async ({ page }) => {
  await open(page, { limiter: STOP })
  await expect(items(page)).toHaveCount(1)
  await expect(page.getByTestId('state-band')).not.toContainText('前に障害物')
})

test('別の道が無ければ 2 行目を替え、時間は続きから。もう一度押すと消える', async ({ page }) => {
  await open(page, { state: blocked(80) })
  await accept(page, ['ui.reroute'])
  await reroute(page).click()
  // 機体: NAV にして探し、案内を出してから BLOCKED へ戻る（since は入り直しで替わる）
  await setTestState(page, { state: 'NAV', since: { sec: 1081, nanosec: 0 }, ...stamp(81) })
  await expect(band(page)).toBeVisible()
  await expect(reroute(page)).toBeDisabled()
  await setTestEffect(page, guide('reroute_no_path'))
  await page.waitForTimeout(2300)
  await setTestState(page, { state: 'BLOCKED', since: { sec: 1084, nanosec: 0 }, ...stamp(85) })
  await expect(band(page)).toContainText('別の道は見つかりませんでした　空けば自動で続きを走ります')
  await expect(time(page)).toHaveText('1 分 25 秒')
  await expect(reroute(page)).toBeEnabled()
  await reroute(page).click()
  await expect(band(page)).not.toContainText('見つかりませんでした')
})

test('別の道を探して走り出したら帯は消え、次の塞がれは 0 から', async ({ page }) => {
  await open(page, { state: blocked(80) })
  await accept(page, ['ui.reroute'])
  await reroute(page).click()
  await setTestState(page, { state: 'NAV', since: { sec: 1081, nanosec: 0 }, ...stamp(81) })
  await expect(band(page)).toHaveCount(0, { timeout: 4000 })
  await setTestState(page, { state: 'BLOCKED', since: { sec: 1200, nanosec: 0 }, ...stamp(203) })
  await expect(time(page)).toHaveText('3 秒')
  await expect(band(page)).toContainText('物をどける')
  await expect(reroute(page)).toBeEnabled()
})

test('BLOCKED→NAV→BLOCKED の短い往復では帯を消さない', async ({ page }) => {
  await open(page)
  await page.evaluate(() => {
    window.__gone = 0
    new MutationObserver(() => {
      if (!document.querySelector('[data-key="path_blocked"]')) window.__gone += 1
    }).observe(document.getElementById('stateBand'), { childList: true, subtree: true })
  })
  await setTestState(page, { state: 'NAV', since: { sec: 1081, nanosec: 0 }, ...stamp(81) })
  await expect(reroute(page)).toBeDisabled()
  await setTestState(page, { state: 'BLOCKED', since: { sec: 1082, nanosec: 0 }, ...stamp(82) })
  await expect(time(page)).toHaveText('1 分 22 秒')
  expect(await page.evaluate(() => window.__gone)).toBe(0)
})

test('一時停止・非常停止・通信断では消えるか押せない', async ({ page }) => {
  await open(page)
  await setTestState(page, { state: 'PAUSE' })
  await expect(band(page)).toHaveCount(0)
  await expect(reroute(page)).toHaveCount(0)
  await setTestState(page, { state: 'BLOCKED' })
  await expect(reroute(page)).toBeEnabled()
  await setTestStale(page, true)
  await expect(items(page)).toHaveText(['機体との通信が切れました機体の通信装置の電源を確かめる'])
  await expect(reroute(page)).toHaveCount(0)
})

test('拒否されたら理由を 2 行目に出し、また押せる', async ({ page }) => {
  await open(page)
  await page.evaluate(() => {
    window.__thTestTrigger = { 'ui.reroute': { accepted: false, reject_reason_key: 'venue_not_loaded' } }
  })
  await reroute(page).click()
  await expect(band(page).locator('.bi-next')).not.toContainText('物をどける')
  await expect(reroute(page)).toBeEnabled()
})

// ── S-21 の行き先（SM-3.1.2-164）─────────────────────────────────
function pin(id, name, kind, x, y) {
  return { id, name, kind, registered_at: '', pose: { position: { x, y, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } } }
}
const PINS = [pin('p1', '盤 A-1', 'PANEL', 1, 1), pin('p2', '盤 A-2', 'PANEL', 3, 1), pin('h', '待機場所', 'HOME', 0, 3)]
const TARGETS = { candidates: [{ x: 1, y: 0 }], selected_index: 0, confidence: 0.9, is_lost: false, lost_reason: '' }

async function open21(page, state, { selectPin = { success: true, message: '' } } = {}) {
  await page.addInitScript(() => { window.__thTestMapSession = { slot: 'VENUE', mode: 'LOCALIZING' } })
  await gotoScreenWithOnsite(page, 'S21', state, {
    pins: PINS, targets: TARGETS, selectPin, panelProgress: panelProgress('PANEL', 'p2'),
  })
}
const BUTTONS = ['s21-dest-next-panel', 's21-dest-home', 's21-dest-summon-here']

test('塞がれている間は行き先を押せる。走行中・一時停止中は押せない', async ({ page }) => {
  await open21(page, blocked(5, { tracker_enabled: true }))
  for (const id of BUTTONS) await expect(page.getByTestId(id)).toBeEnabled()
  await expect(page.getByTestId('s21-abort')).toBeEnabled()
  await expect(page.getByTestId('s21-manual')).toBeEnabled()
  for (const state of ['NAV', 'PAUSE']) {
    await setTestState(page, { state })
    for (const id of BUTTONS) await expect(page.getByTestId(id), `${state} ${id}`).toBeDisabled()
  }
})

test('次の配電盤: select_pin → ui.goto の順で送り、ui.abort は送らない。行き先が替わる', async ({ page }) => {
  await open21(page, blocked(5))
  await accept(page, ['ui.goto'])
  await page.getByTestId('s21-dest-next-panel').click()
  await expect.poll(async () => (await sent(page, 'ui.goto')).length).toBe(1)
  expect((await sent(page, 'ui.goto'))[0].argJson).toEqual({ kind: 'PANEL', panel_id: 'p2' })
  expect((await onsiteServiceCalls(page)).map((c) => c.request)).toEqual([{ panel_id: 'p2' }])
  expect(await sent(page, 'ui.abort')).toHaveLength(0)
  await expect(page.getByTestId('s21-where')).toContainText('盤 A-2')
  // 別の行き先へ出発したので、塞がれの知らせは引きずらない
  await setTestState(page, { state: 'NAV' })
  await expect(band(page)).toHaveCount(0, { timeout: 500 })
})

test('地図の吹き出しから盤を選んでも ui.goto に panel_id を載せる', async ({ page }) => {
  await open21(page, blocked(5))
  await accept(page, ['ui.goto'])
  await page.getByTestId('s21-map-pin-p1').click()
  await page.getByTestId('s21-pin-go').click()
  await expect.poll(async () => (await sent(page, 'ui.goto')).length).toBe(1)
  expect((await sent(page, 'ui.goto'))[0].argJson).toEqual({ kind: 'PANEL', panel_id: 'p1' })
})

test('select_pin が失敗したら ui.goto を送らず、理由を出す', async ({ page }) => {
  await open21(page, blocked(5), { selectPin: { success: false, message: 'ピンがありません' } })
  await accept(page, ['ui.goto'])
  await page.getByTestId('s21-dest-next-panel').click()
  await expect(page.getByTestId('s21-go-err')).toHaveText('ピンがありません')
  expect(await sent(page, 'ui.goto')).toHaveLength(0)
})

for (const id of BUTTONS) {
  test(`機体に拒否されたら理由を出し、行き先の表示を替えない（${id}）`, async ({ page }) => {
    await open21(page, blocked(5, { tracker_enabled: true }))
    const before = await page.getByTestId('s21-where').textContent()
    await page.evaluate(() => {
      window.__thTestTrigger = { 'ui.goto': { accepted: false, reject_reason_key: 'recoverable_fault_active' } }
    })
    await page.getByTestId(id).click()
    await expect(page.getByTestId('s21-go-err')).toBeVisible()
    await expect(page.getByTestId('s21-where')).toHaveText(before)
    await expect(band(page)).toBeVisible()
  })
}

// ── 選び直した行き先が同じか違うかで、時間の数え方が替わる ──────────
// 機体: 行き先を受けると NAV にして経路を引き、すぐ BLOCKED へ戻る（since は替わる）
async function bounce(page, sinceSec, nowSec) {
  await setTestState(page, { state: 'NAV', since: { sec: sinceSec - 1, nanosec: 0 }, ...stamp(sinceSec - 1 - SINCE) })
  await setTestState(page, { state: 'BLOCKED', since: { sec: sinceSec, nanosec: 0 }, ...stamp(nowSec - SINCE) })
}

test('同じ盤を選び直して塞がれに戻ったら続きから、別の盤なら 0 から', async ({ page }) => {
  await open21(page, blocked(5))
  await accept(page, ['ui.goto'])
  const next = page.getByTestId('s21-dest-next-panel')
  // この端末の行き先を盤 A-2 にする
  await next.click()
  await expect(page.getByTestId('s21-where')).toContainText('盤 A-2')
  await bounce(page, 1010, 1011)
  await setTestState(page, stamp(80))
  await expect(time(page)).toHaveText('1 分 10 秒')

  await next.click()
  await expect.poll(async () => (await sent(page, 'ui.goto')).length).toBe(2)
  await bounce(page, 1082, 1083)
  await expect(time(page)).toHaveText('1 分 13 秒')

  await setTestPanelProgress(page, panelProgress('PANEL', 'p1'))
  await next.click()
  await expect(page.getByTestId('s21-where')).toContainText('盤 A-1')
  await bounce(page, 1085, 1088)
  await expect(time(page)).toHaveText('3 秒')
})

test('HOME_NAV で待機場所を選び直して塞がれに戻ったら続きから', async ({ page }) => {
  await open21(page, blocked(80, { mode: 'HOME_NAV' }))
  await accept(page, ['ui.goto'])
  await page.getByTestId('s21-dest-home').click()
  await expect.poll(async () => (await sent(page, 'ui.goto')).length).toBe(1)
  await bounce(page, 1082, 1083)
  await expect(time(page)).toHaveText('1 分 23 秒')
})
