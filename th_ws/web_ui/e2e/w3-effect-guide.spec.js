// 1b-6 (SG-B2): /system/effect の guide が画面に出る。D123 から出し先は 2 つ:
// W-3 の帯（作業する場所の近くに出すもの）と、ヘッダ下段の状態の帯。
// 帯の表示は本番の購読 hook (useSystemEffect -> useGuideBanner -> GuideBanner)
// を通す (部品に直接 props を渡さない)。ソケットは張らず TEST_MODE の種で
// 駆動する (e2e/helpers.js gotoScreenWithEffect)。
// 変異: 購読のトピック名を変える／振り分けで guide を捨てる／自動クローズを
// 外すと赤くなること。
import { test, expect } from '@playwright/test'
import { gotoScreenWithEffect, setTestEffect, setTestState } from './helpers.js'

function guide(key, dest = 'WebUI', stampSec = null) {
  const msg = { name: 'guide', dest, args_json: JSON.stringify({ key }) }
  if (stampSec != null) msg.header = { stamp: { sec: stampSec, nanosec: 0 }, frame_id: '' }
  return msg
}

function since(sec, nanosec = 0) {
  return { sec, nanosec }
}

const band = (page, key) => page.locator(`[data-testid="band-item"][data-key="${key}"]`)
const w3 = (page) => page.getByTestId('w3-guide')

test('guide(register_rejected) が W-3 の帯に文言で出て、状態の帯には出ない', async ({ page }) => {
  await gotoScreenWithEffect(page, 'S20', { mode: 'PREP', state: 'MAPPING' }, guide('register_rejected'))
  await expect(w3(page)).toContainText('登録できませんでした')
  await expect(page.getByTestId('state-band')).not.toContainText('登録できませんでした')
})

test('閉じるボタンで消える', async ({ page }) => {
  await gotoScreenWithEffect(page, 'S20', { mode: 'PREP', state: 'MAPPING' }, guide('register_rejected'))
  await expect(w3(page)).toBeVisible()
  await page.getByTestId('w3-guide-close').click()
  await expect(w3(page)).toHaveCount(0)
})

test('モードが変わると消える (guide より後に入ったモード)', async ({ page }) => {
  await gotoScreenWithEffect(
    page, 'S20',
    { mode: 'PREP', state: 'MAPPING', since: since(50) },
    guide('register_rejected', 'WebUI', 100),
  )
  await expect(w3(page)).toBeVisible()
  await setTestState(page, { mode: 'IDLE', state: 'NONE', since: since(200) })
  await expect(w3(page)).toHaveCount(0)
})

test('後から届いた guide で W-3 の帯が掛け替わる', async ({ page }) => {
  await gotoScreenWithEffect(page, 'S20', { mode: 'PREP', state: 'MAPPING' }, guide('register_rejected'))
  await expect(w3(page)).toContainText('登録できませんでした')
  await setTestEffect(page, guide('route_no_map'))
  await expect(w3(page)).toContainText('この経路には使える地図がありません')
})

test('dest が WebUI でない effect では帯が出ない', async ({ page }) => {
  await gotoScreenWithEffect(
    page, 'S01', { mode: 'IDLE', state: 'NONE' },
    { name: 'restart_control_stack', dest: 'connectivity_checker', args_json: '{}' },
  )
  await expect(page.locator('#stateBand')).toBeAttached()
  await expect(w3(page)).toHaveCount(0)
  await expect(page.getByTestId('band-item')).toHaveCount(0)
})

test('guide(summon_clear_timeout) は状態の帯に黄で出て、W-3 には出ない', async ({ page }) => {
  await gotoScreenWithEffect(page, 'S01', { mode: 'SUMMON', state: 'WAIT_CLEAR' }, guide('summon_clear_timeout'))
  await expect(band(page, 'summon_clear_timeout')).toContainText('退避待ちが時間切れ')
  await expect(band(page, 'summon_clear_timeout')).toHaveAttribute('data-tone', 'yellow')
  await expect(w3(page)).toHaveCount(0)
})

test('状態の帯の案内は、モードが変わると消える', async ({ page }) => {
  await gotoScreenWithEffect(
    page, 'S01',
    { mode: 'SUMMON', state: 'WAIT_CLEAR', since: since(50) },
    guide('summon_clear_timeout', 'WebUI', 100),
  )
  await expect(band(page, 'summon_clear_timeout')).toBeVisible()
  await setTestState(page, { mode: 'IDLE', state: 'NONE', since: since(200) })
  await expect(band(page, 'summon_clear_timeout')).toHaveCount(0)
})

test('estop_held_at_boot は物理非常停止が離されると消える', async ({ page }) => {
  await gotoScreenWithEffect(
    page, 'S01', { mode: 'INIT', state: 'CHECK', estop_hw: true }, guide('estop_held_at_boot'))
  await expect(band(page, 'estop_held_at_boot')).toContainText('非常停止ボタンが押されたまま')
  await setTestState(page, { estop_hw: false })
  await expect(band(page, 'estop_held_at_boot')).toHaveCount(0)
})

test('保存失敗の guide は理由（detail）を続けて出す (A-11)', async ({ page }) => {
  const msg = {
    name: 'guide', dest: 'WebUI',
    args_json: JSON.stringify({ key: 'venue_save_failed', detail: 'ポーズグラフが更新されませんでした' }),
  }
  await gotoScreenWithEffect(page, 'S20', { mode: 'PREP', state: 'MAPPING' }, msg)
  await expect(band(page, 'venue_save_failed')).toContainText('保存できませんでした')
  await expect(band(page, 'venue_save_failed')).toContainText('ポーズグラフが更新されませんでした')
})

// 状態の帯は掛け替えずに、同時に起きているものを両方出す
test('後から届いた案内は、前の案内と並んで出る', async ({ page }) => {
  await gotoScreenWithEffect(page, 'S01', { mode: 'SUMMON', state: 'WAIT_CLEAR' }, guide('summon_clear_timeout'))
  await expect(band(page, 'summon_clear_timeout')).toContainText('退避待ちが時間切れ')
  await setTestEffect(page, guide('summon_target_lost'))
  await expect(band(page, 'summon_target_lost')).toContainText('呼び寄せ中に対象を見失い')
  await expect(band(page, 'summon_clear_timeout')).toBeVisible()
})

// 本番の届く順 (effect → 新しい状態) の再現。home_arrived は同じ遷移で
// モードが変わる (T-HNAV-01) が、同じ遷移の状態 (同時刻 since) では閉じず、
// その後のモード変化で閉じる。
test('home_arrived は同じ遷移の到着では閉じず次のモード変化で閉じる', async ({ page }) => {
  await gotoScreenWithEffect(
    page, 'S01',
    { mode: 'HOME_NAV', state: 'NAV', since: since(50) },
    guide('home_arrived', 'WebUI', 100),
  )
  await expect(band(page, 'home_arrived')).toContainText('待機場所に到着')
  await setTestState(page, { mode: 'AT_HOME', state: 'IDLE_H', since: since(100, 5000000) })
  await expect(band(page, 'home_arrived')).toBeVisible()
  await setTestState(page, { mode: 'IDLE', state: 'NONE', since: since(200) })
  await expect(band(page, 'home_arrived')).toHaveCount(0)
})

// D123: 終わったことの知らせ（白）は約 5 秒で消える。次の受信を待たない。
test('到着の知らせは約 5 秒で消える', async ({ page }) => {
  await page.clock.install()
  await gotoScreenWithEffect(page, 'S14', { mode: 'REPLAY', state: 'PAUSE' }, guide('route_end'))
  await expect(band(page, 'route_end')).toHaveAttribute('data-tone', 'white')
  await page.clock.fastForward(4000)
  await expect(band(page, 'route_end')).toBeVisible()
  await page.clock.fastForward(1500)
  await expect(band(page, 'route_end')).toHaveCount(0)
})

// 本番の届く順の再現。T-INIT-03 の guide が届いた時点で estop_hw=true の
// 状態はまだ届いていない (false のまま) が閉じず、押下を見てから離すと閉じる。
test('estop_held_at_boot は押下を見るまでは閉じない', async ({ page }) => {
  await gotoScreenWithEffect(
    page, 'S01',
    { mode: 'INIT', state: 'CHECK', estop_hw: false, since: since(50) },
    guide('estop_held_at_boot', 'WebUI', 100),
  )
  await expect(band(page, 'estop_held_at_boot')).toContainText('非常停止ボタンが押されたまま')
  await setTestState(page, { estop_hw: true })
  await expect(band(page, 'estop_held_at_boot')).toBeVisible()
  await setTestState(page, { estop_hw: false })
  await expect(band(page, 'estop_held_at_boot')).toHaveCount(0)
})


// Spec-webui.md §4.2: W-3 の帯は重ねて出す。S-20/S-21 は主表示の下端（登録・呼び寄せの帯の場所）、
// 他の画面（S-01 など）は操作バーの空いた所。どちらも本文の高さは変えない（置き場の細かい検査は
// layout-stability.spec.js）。
for (const [scr, id, st] of [
  ['S20', 'S-20', { mode: 'PREP', state: 'MAPPING' }], ['S21', 'S-21', { mode: 'IDLE', state: 'NONE' }]]) {
  test(`${id}: W-3 の帯は主表示の下端に重なる`, async ({ page }) => {
    await gotoScreenWithEffect(page, scr, st, guide('register_rejected'))
    await expect(page.locator('#app')).toHaveAttribute('data-screen', id)
    await expect(page.getByTestId('w3-guide')).toBeVisible()
    const g = await page.locator('#winGuide').boundingBox()
    const m = await page.locator('#body [data-pos="main"]').boundingBox()
    expect(g.y, '帯が主表示の中').toBeGreaterThanOrEqual(m.y)
    expect(g.y + g.height, '帯が主表示の中').toBeLessThanOrEqual(m.y + m.height + 0.5)
    expect(g.y, '帯が主表示の下半分').toBeGreaterThan(m.y + m.height / 2)
  })
}

test('S-01: W-3 の帯は操作バーに重なる', async ({ page }) => {
  await gotoScreenWithEffect(page, 'S01', { mode: 'IDLE', state: 'NONE' }, guide('register_rejected'))
  await expect(page.locator('#app')).toHaveAttribute('data-screen', 'S-01')
  const g = await page.locator('#winGuide').boundingBox()
  const o = await page.locator('#body [data-pos="opbar"]').boundingBox()
  expect(g.y).toBeGreaterThanOrEqual(o.y - 0.5)
  expect(g.y + g.height).toBeLessThanOrEqual(o.y + o.height + 0.5)
})
