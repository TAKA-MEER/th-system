// e2e/state-band.spec.js — ヘッダ下段の「状態の帯」（Spec-webui.md §1.0.1。D123・D133）。
// 本番の経路（rosbridge の購読 hook → AppShell → stateBand.js → Header）を TEST_MODE の
// 種で通す。画面の写真は test-results/state-band/ に残す（見本と見比べる用）。
// 変異: 和集合を最新 1 件に戻す／両方切れたを片方で判定／stale で古いものを残す／
// 自動ブレーキなしを件数で隠す／白が消えない／名前を先に省く／AppShell が案内を渡さない／
// W-3 にも二重に出す。
import { test, expect } from '@playwright/test'
import {
  gotoScreenWithLimiter, setTestActiveFaults, setTestFault, setTestLimiter, setTestState, setTestStale,
  setTestEffect,
} from './helpers.js'
import { FONT_SCALES } from '../src/parts/fontScale.js'

const MANUAL = { mode: 'MANUAL', state: 'RUN', zone: 'OUT', speed_limit: 'v_max', auto_brake: true }
const PASS = { alive: true, action: 'PASS', nearest_obstacle_m: 5.0, source_class: 'MANUAL', applied_limit_mps: 1.0, approach_warning: false }
const STOP = { alive: true, action: 'STOP', nearest_obstacle_m: 0.4, source_class: 'MANUAL', applied_limit_mps: 0, approach_warning: false }

const LANDSCAPE = { name: '横長', width: 1280, height: 720 }
const PORTRAIT = { name: '縦長', width: 960, height: 1280 }

const items = (page) => page.getByTestId('band-item')
const item = (page, key) => page.locator(`[data-testid="band-item"][data-key="${key}"]`)
const keys = (page) => items(page).evaluateAll((els) => els.map((e) => e.dataset.key))
const guide = (key) => ({ name: 'guide', dest: 'WebUI', args_json: JSON.stringify({ key }) })

async function open(page, { size = LANDSCAPE, state = MANUAL, limiter = PASS, screen = 'S11', font = 'normal' } = {}) {
  await page.setViewportSize({ width: size.width, height: size.height })
  await page.addInitScript((f) => localStorage.setItem('th.fontScale', f), font)
  await gotoScreenWithLimiter(page, screen, state, limiter)
  await page.locator('#stateBand').waitFor({ state: 'attached' })
}

// 名前が全部見える・帯の中に収まる・非常停止の板に重ならない
async function checkFit(page, where) {
  const r = await page.evaluate(() => {
    const band = document.getElementById('stateBand')
    const b = band.getBoundingClientRect()
    const plate = document.querySelector('.estop-plate').getBoundingClientRect()
    const cut = []
    for (const el of band.querySelectorAll('.bi')) {
      const name = el.querySelector('.bi-name')
      const n = name.getBoundingClientRect()
      const e = el.getBoundingClientRect()
      if (name.scrollWidth > name.clientWidth + 1 || el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight) cut.push(el.dataset.key)
      if (n.left < e.left - 1 || n.right > e.right + 1 || n.top < b.top - 1 || n.bottom > b.bottom + 1) cut.push(`${el.dataset.key}（外）`)
      if (getComputedStyle(name).textOverflow === 'ellipsis') cut.push(`${el.dataset.key}（省略記号）`)
    }
    return {
      cut,
      sw: band.scrollWidth, cw: band.clientWidth, sh: band.scrollHeight, ch: band.clientHeight,
      overlap: b.right - plate.left > 1,
      sizes: [...band.querySelectorAll('.bi-name')].map((e) => parseFloat(getComputedStyle(e).fontSize)),
    }
  })
  expect(r.cut, `${where}: 名前が切れた`).toEqual([])
  expect(r.sw, `${where}: 帯の横はみ出し`).toBeLessThanOrEqual(r.cw)
  expect(r.sh, `${where}: 帯の縦はみ出し`).toBeLessThanOrEqual(r.ch)
  expect(r.overlap, `${where}: 非常停止の板に重なる`).toBe(false)
  expect(Math.min(...r.sizes), `${where}: 字が小さすぎる`).toBeGreaterThanOrEqual(15)
}

const shot = (page, name, size) => page.screenshot({ path: `test-results/state-band/${name}-${size.name}.png` })

for (const size of [LANDSCAPE, PORTRAIT]) {
  test(`両方切れたとき、共通の元の 1 件を先頭に 2 件を並べる（${size.name}）`, async ({ page }) => {
    await open(page, { size, state: { ...MANUAL, state: 'PAUSE' } })
    await setTestActiveFaults(page, ['LIDAR_LOST'])
    expect(await keys(page)).toEqual(['LIDAR_LOST'])
    await setTestActiveFaults(page, ['LIDAR_LOST', 'ESP32_DISCONNECTED'])
    expect(await keys(page)).toEqual(['link_down', 'LIDAR_LOST', 'ESP32_DISCONNECTED'])
    await expect(item(page, 'link_down')).toContainText('機体の通信装置から先が切断')
    await expect(item(page, 'link_down')).toContainText('まず電源を確かめる')
    for (const k of ['link_down', 'LIDAR_LOST', 'ESP32_DISCONNECTED']) {
      await expect(item(page, k)).toHaveAttribute('data-tone', 'red')
      await expect(item(page, k).locator('[data-icon="ng"]')).toHaveCount(1)
    }
    await checkFit(page, `両方切れた ${size.name}`)
    // 異常の窓（/safety/fault で開く）が出ている状態で撮る
    await setTestFault(page, { active: true, fault_type: 'ESP32_DISCONNECTED', severity: 'RECOVERABLE' })
    await page.locator('.win.fault.show').waitFor()
    await shot(page, 'link-down', size)
    // 片方が戻ったら共通の元は消える
    await setTestFault(page, { active: false, fault_type: 'NONE', severity: 'RECOVERABLE' })
    await setTestActiveFaults(page, ['ESP32_DISCONNECTED'])
    expect(await keys(page)).toEqual(['ESP32_DISCONNECTED'])
  })

  test(`片方の切断と対象の見失いを同時に出す（${size.name}）`, async ({ page }) => {
    await open(page, { size, screen: 'S10', state: { mode: 'FOLLOW', state: 'PAUSE', tracker_enabled: true, auto_brake: true } })
    await setTestActiveFaults(page, ['LIDAR_LOST'])
    await setTestEffect(page, guide('target_lost'))
    await expect(item(page, 'target_lost')).toHaveAttribute('data-tone', 'yellow')
    expect(await keys(page)).toEqual(['LIDAR_LOST', 'target_lost'])
    await checkFit(page, `見失い ${size.name}`)
    await shot(page, 'lost', size)
  })

  test(`障害物（${size.name}）`, async ({ page }) => {
    await open(page, { size, limiter: STOP })
    await expect(item(page, 'obstacle')).toContainText('前に障害物があります')
    await expect(item(page, 'obstacle')).toContainText('どけるか、向きを変える')
    await checkFit(page, `障害物 ${size.name}`)
    await shot(page, 'obstacle', size)
  })

  test(`平常は何も出さない（${size.name}）`, async ({ page }) => {
    await open(page, { size })
    await expect(items(page)).toHaveCount(0)
    await shot(page, 'normal', size)
  })

  for (const font of ['normal', 'large', 'xlarge']) {
    test(`赤 2＋黄 1＋白 1＋自動ブレーキなしで名前が全部見える（${size.name}・文字 ${font}）`, async ({ page }) => {
      await open(page, { size, font, screen: 'S14', state: { mode: 'REPLAY', state: 'PAUSE', auto_brake: false, zone: 'OUT', speed_limit: 'v_max' } })
      // 文字の大きさが本当に切り替わっていること
      await expect.poll(() => page.evaluate(() => document.getElementById('app').style.getPropertyValue('--fs-user')))
        .toBe(String(FONT_SCALES[font]))
      await setTestActiveFaults(page, ['UI_DISCONNECTED', 'DRIVE_RUNAWAY'])
      await setTestEffect(page, guide('summon_clear_timeout'))
      await expect(item(page, 'summon_clear_timeout')).toBeVisible()
      await setTestEffect(page, guide('route_end'))
      await expect(item(page, 'route_end')).toBeVisible()
      expect((await items(page).evaluateAll((els) => els.map((e) => e.dataset.tone))))
        .toEqual(['red', 'red', 'yellow', 'yellow', 'white'])
      await expect(page.locator('#autoBrakeOff')).toContainText('自動ブレーキなし')
      await checkFit(page, `5 件 ${size.name} ${font}`)
      // 省くのは「次にすること」で、名前は残る
      for (const el of await items(page).all()) await expect(el.locator('.bi-name')).toBeVisible()
      await shot(page, `five-${font}`, size)
    })
  }

  test(`両方切れた＋障害物以外の黄・自動ブレーキなし（${size.name}・文字 xlarge）`, async ({ page }) => {
    await open(page, { size, font: 'xlarge', screen: 'S10', state: { mode: 'FOLLOW', state: 'PAUSE', tracker_enabled: true, auto_brake: false } })
    await setTestActiveFaults(page, ['LIDAR_LOST', 'ESP32_DISCONNECTED'])
    await setTestEffect(page, guide('target_lost'))
    await expect(items(page)).toHaveCount(5)
    await checkFit(page, `両方切れた＋2 ${size.name}`)
    await shot(page, 'link-plus', size)
  })

  test(`知らせが出入りしても本文と非常停止ボタンは動かない（${size.name}）`, async ({ page }) => {
    await open(page, { size })
    const measure = () => page.evaluate(() => ['body', 'hdr', 'estopBtn'].map((id) => {
      const r = document.getElementById(id).getBoundingClientRect()
      return [r.left, r.top, r.width, r.height]
    }))
    const base = await measure()
    await setTestLimiter(page, STOP)
    await expect(item(page, 'obstacle')).toBeVisible()
    expect(await measure()).toEqual(base)
    await setTestState(page, { auto_brake: false })
    await setTestEffect(page, guide('leash_not_connected'))
    await expect(items(page)).toHaveCount(3)
    expect(await measure()).toEqual(base)
    await setTestState(page, { auto_brake: true, mode: 'IDLE', state: 'NONE' })
    await expect(items(page)).toHaveCount(0)
    expect(await measure()).toEqual(base)
  })
}

test('入りきらないときは「次にすること」を省き、名前を残す（白 → 黄 → 赤の順）', async ({ page }) => {
  await open(page, { screen: 'S14', state: { mode: 'REPLAY', state: 'PAUSE', auto_brake: false, zone: 'OUT', speed_limit: 'v_max' } })
  await setTestActiveFaults(page, ['UI_DISCONNECTED', 'DRIVE_RUNAWAY'])
  await setTestEffect(page, guide('estop_held_at_boot'))
  await expect(item(page, 'estop_held_at_boot')).toBeVisible()
  await checkFit(page, '長い名前')
  const r = await page.evaluate(() => [...document.querySelectorAll('#stateBand .bi')]
    .filter((e) => e.querySelector('.bi-next'))
    .map((e) => ({ tone: e.dataset.tone, omitted: e.hasAttribute('data-nonext') })))
  expect(r.some((x) => x.omitted), '省いた次の手が無い').toBe(true)
  // 赤の次の手を省くのは、黄を全部省いたあと
  if (r.some((x) => x.tone === 'red' && x.omitted)) {
    expect(r.filter((x) => x.tone === 'yellow').every((x) => x.omitted)).toBe(true)
  }
})

test('通信が切れたら、古い知らせと自動ブレーキなしを消してそれだけを出す', async ({ page }) => {
  await open(page, { state: { ...MANUAL, state: 'PAUSE', auto_brake: false } })
  await setTestActiveFaults(page, ['LIDAR_LOST', 'ESP32_DISCONNECTED'])
  await setTestEffect(page, guide('leash_not_connected'))
  await expect(items(page)).toHaveCount(5)
  await setTestStale(page, true)
  await expect(items(page)).toHaveCount(1)
  await expect(item(page, 'stale')).toContainText('機体との通信が切れました')
  await expect(item(page, 'stale')).toContainText('機体の通信装置の電源を確かめる')
  await expect(page.locator('#autoBrakeOff')).toHaveCount(0)
})

test('/safety/active_faults の 2 件は、/safety/fault が 1 件でも両方出る（AppShell の経路）', async ({ page }) => {
  await open(page, { state: { ...MANUAL, state: 'PAUSE' } })
  await setTestFault(page, { active: true, fault_type: 'DRIVE_RUNAWAY', severity: 'CRITICAL' })
  await setTestActiveFaults(page, ['UI_DISCONNECTED', 'DRIVE_RUNAWAY'])
  expect((await keys(page)).sort()).toEqual(['DRIVE_RUNAWAY', 'UI_DISCONNECTED'])
})

test('帯に出した案内は W-3 に出さない', async ({ page }) => {
  await open(page, { screen: 'S10', state: { mode: 'FOLLOW', state: 'PAUSE', tracker_enabled: true, auto_brake: true } })
  for (const key of ['target_lost', 'leash_not_connected']) {
    await setTestEffect(page, guide(key))
    await expect(item(page, key)).toBeVisible()
    await expect(page.getByTestId('w3-guide')).toHaveCount(0)
  }
  // W-3 に残る案内は帯に出ない
  await setTestEffect(page, guide('route_unreadable'))
  await expect(page.getByTestId('w3-guide')).toContainText('経路ファイルが読み込めません')
  await expect(page.getByTestId('state-band')).not.toContainText('経路ファイル')
})

test('非常停止は押された所だけを × 無しの赤で、赤の最後に出す', async ({ page }) => {
  await open(page, { state: { mode: 'ESTOP', state: 'NONE', prev_mode: 'MANUAL', estop_ui: true, estop_from_ui: true, estop_hw: false } })
  await expect(items(page)).toHaveText(['画面の非常停止'])
  await expect(item(page, 'estop_ui').locator('[data-icon]')).toHaveCount(0)
  await setTestState(page, { estop_hw: true })
  await setTestActiveFaults(page, ['DRIVE_RUNAWAY'])
  expect(await keys(page)).toEqual(['DRIVE_RUNAWAY', 'estop_ui', 'estop_hw'])
  await checkFit(page, '非常停止 2 つ＋異常')
})

test('教示の保存は「保存しています」から「保存しました」になり、約 5 秒で消える', async ({ page }) => {
  await page.clock.install()
  await page.addInitScript(() => {
    window.__thTestRouteStatus = { recorded_m: 3.4, points: 30, saved: false, current: { id: 'r1', name: '北側の経路' } }
  })
  await open(page, { screen: 'S13', state: { mode: 'TEACH_MANUAL', state: 'REC', auto_brake: true } })
  await expect(items(page)).toHaveCount(0)
  await setTestState(page, { state: 'SAVING' })
  await expect(item(page, 'saving')).toContainText('「北側の経路」を保存しています')
  await expect(item(page, 'saving')).toHaveAttribute('data-tone', 'white')
  await shot(page, 'saving', LANDSCAPE)
  // 保存すると記録を閉じて長さは 0 に戻る。覚えておいた値を出す
  await page.evaluate(() => window.__thSetTestRouteStatus({ recorded_m: 0, points: 0, saved: true }))
  await setTestState(page, { state: 'SAVED' })
  await expect(item(page, 'saved')).toContainText('「北側の経路」を保存しました')
  await expect(item(page, 'saved')).toContainText('3.4 m')
  await expect(item(page, 'saved').locator('[data-icon="done"]')).toHaveCount(1)
  await checkFit(page, '保存')
  await shot(page, 'saved', LANDSCAPE)
  await page.clock.fastForward(5500)
  await expect(items(page)).toHaveCount(0)
})

test('名前が届かないとき（機体は経路を作成中の名前を出さない）は、作らずに省く', async ({ page }) => {
  await page.addInitScript(() => { window.__thTestRouteStatus = { recorded_m: 2.0, points: 20, saved: false } })
  await open(page, { screen: 'S13', state: { mode: 'TEACH_MANUAL', state: 'SAVING', auto_brake: true } })
  await expect(items(page)).toHaveText(['保存しています'])
})

// 見本（state-band-portrait.png の案 2）: 縦長は見失いの次の手を短い形にして出す
test('縦長で LiDAR 切断と見失いのとき、見本と同じ文が出る', async ({ page }) => {
  await open(page, { size: PORTRAIT, screen: 'S10', state: { mode: 'FOLLOW', state: 'PAUSE', tracker_enabled: true, auto_brake: true } })
  await setTestActiveFaults(page, ['LIDAR_LOST'])
  await setTestEffect(page, guide('target_lost'))
  await expect(item(page, 'target_lost')).toBeVisible()
  const shown = () => items(page).evaluateAll((els) => els.map((e) => e.querySelector('.bi-text').innerText.replace(/\s+/g, ' ').trim()))
  await expect.poll(shown).toEqual(['LiDAR 切断 電源とケーブルを確かめる', '対象を見失いました 立ってほしい位置に立つ'])
  await checkFit(page, '縦長の見失い')
})

test('幅が足りる横長では、見失いの次の手は長い形のまま出る', async ({ page }) => {
  await open(page, { screen: 'S10', state: { mode: 'FOLLOW', state: 'PAUSE', tracker_enabled: true, auto_brake: true } })
  await setTestActiveFaults(page, ['LIDAR_LOST'])
  await setTestEffect(page, guide('target_lost'))
  await expect(item(page, 'target_lost').locator('.bi-next')).toBeVisible()
  await expect(item(page, 'target_lost').locator('.bi-alt')).toBeHidden()
})

// 中身が同じまま帯の幅が変わったとき（端末を回す・「再表示」の出入り）も測り直す（bandFit の ResizeObserver）
const rows = (page) => page.locator('#stateBand').getAttribute('data-rows')
const fitsAfterResize = (page, where) => expect(() => checkFit(page, where)).toPass({ timeout: 3000 })

test('知らせを出したまま画面の向きを変えても、名前が全部見えて段数が向きに合う', async ({ page }) => {
  await open(page, { screen: 'S10', state: { mode: 'FOLLOW', state: 'PAUSE', tracker_enabled: true, auto_brake: false } })
  await setTestActiveFaults(page, ['LIDAR_LOST'])
  await setTestEffect(page, guide('target_lost'))
  await expect(items(page)).toHaveCount(3)
  const same = await keys(page)
  await fitsAfterResize(page, '横長')
  await expect.poll(() => rows(page)).toBe('1')
  for (const [size, expected] of [[PORTRAIT, '2'], [LANDSCAPE, '1'], [PORTRAIT, '2']]) {
    await page.setViewportSize({ width: size.width, height: size.height })
    await expect(page.locator('#stage')).toHaveAttribute('data-orientation', size === PORTRAIT ? 'portrait' : 'landscape')
    await expect.poll(() => rows(page), `${size.name}の段数`).toBe(expected)
    await fitsAfterResize(page, `${size.name}へ回した後`)
    expect(await keys(page)).toEqual(same)
  }
})

for (const size of [LANDSCAPE, PORTRAIT]) {
  test(`「再表示」が出入りして帯の幅が変わっても名前が切れない（${size.name}）`, async ({ page }) => {
    await open(page, { size, state: { ...MANUAL, state: 'PAUSE', pause_reason: 'fault', auto_brake: false } })
    // 帯の中身は /safety/active_faults が持ち続ける。/safety/fault の解消と「確認」は窓と「再表示」だけを動かす
    await setTestActiveFaults(page, ['UI_DISCONNECTED', 'DRIVE_RUNAWAY'])
    await setTestEffect(page, guide('leash_not_connected'))
    await setTestFault(page, { active: true, fault_type: 'DRIVE_RUNAWAY', severity: 'RECOVERABLE' })
    await page.locator('.win.fault.show').waitFor()
    await setTestFault(page, { active: false, fault_type: 'DRIVE_RUNAWAY', severity: 'RECOVERABLE' })
    await expect(items(page)).toHaveCount(4)
    const same = await keys(page)
    const width = () => page.locator('#stateBand').evaluate((e) => e.clientWidth)
    const wide = await width()
    await fitsAfterResize(page, '再表示なし')
    for (let i = 0; i < 2; i += 1) {
      await page.getByTestId('w1-confirm').click()
      await expect(page.locator('#faultBadge')).toBeVisible()
      expect(await width()).toBeLessThan(wide)
      expect(await keys(page)).toEqual(same)
      await fitsAfterResize(page, '再表示あり')
      await page.locator('#faultBadge').click()
      await expect(page.locator('#faultBadge')).toHaveCount(0)
      await expect.poll(width).toBe(wide)
      expect(await keys(page)).toEqual(same)
      await fitsAfterResize(page, '再表示が消えた後')
    }
  })
}
