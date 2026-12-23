// WP-UI-07: S-21 試験の操作が本当に th_state / onsite service へ届くこと
// （__thTriggerCalls ／ __thOnsiteServiceCalls で検証）。th_state は無いので
// IDLE / PANEL_NAV / SUMMON / AT_PANEL / HOME_NAV を addInitScript で直接注入し、
// 遷移は __thSetTestState で再現する（Server 側 FSM を起動しない）。
// S-21 は「モードに関係なく直接開く」画面なので、テストは ?__thTestScreen=S21
// で開く（brief-UI-S21 §2.1・main.jsx の TEST_SCREEN 上書き）。IDLE のままでも
// 表示されることを最初のテストで確かめる。
//
// 作り直し（Spec-webui §3.11。型「走らせる」）: タブ・手順バー・待機場所の宣言は
// 無く、右列の固定 9 個と地図の吹き出しに置き換えた。このファイルの試験は
// 新しい置き場所を縛る（testid は新しい置き場所のもの）。
import { test, expect } from '@playwright/test'
import {
  gotoScreenWithOnsite, onsiteServiceCalls, setTestState,
  setTestPersonTargets, setTestWaitClear, unlockOnsiteVenueMap,
  panelProgress, setTestPanelProgress,
} from './helpers.js'

// Pin.msg の最小形（pose.position が地図座標、kind が HOME/PANEL）。
function pin(id, name, kind, x, y, yawDeg = 90) {
  const rad = (yawDeg * Math.PI) / 180
  return {
    id, name, kind, registered_at: '',
    pose: {
      position: { x, y, z: 0 },
      orientation: { x: 0, y: 0, z: Math.sin(rad / 2), w: Math.cos(rad / 2) },
    },
  }
}

const PINS = [
  pin('p1', '盤 A-1', 'PANEL', 86, 88, 92),
  pin('p2', '盤 A-2', 'PANEL', 176, 88, 91),
  pin('p3', '待機場所', 'HOME', 70, 190, 274),
]

const TARGETS = {
  candidates: [{ x: 1.2, y: 0.4 }, { x: -0.8, y: 0.6 }],
  selected_index: 0,
  confidence: 0.87,
  is_lost: false,
  lost_reason: '',
}

const IDLE = { mode: 'IDLE', state: 'NONE' }

// 最小 OccupancyGrid（S-20 と同じ。地図シードを渡すと地図にラスタが描かれる）。
const ROUTE_MAP = {
  info: {
    resolution: 0.5,
    width: 4,
    height: 4,
    origin: { position: { x: -1, y: -1 }, orientation: { x: 0, y: 0, w: 1, z: 0 } },
  },
  data: [0, 100, -1, 0, 100, 0, 0, -1, -1, 0, 100, 0, 0, -1, 100, 0],
}

const COSTMAP = {
  info: {
    resolution: 0.5,
    width: 4,
    height: 4,
    origin: { position: { x: -1, y: -1 }, orientation: { x: 0, y: 0, w: 1, z: 0 } },
  },
  data: [0, 50, -1, 0, 100, 0, 0, -1, 0, 0, 80, 0, 0, -1, 100, 40],
}

async function triggers(page) {
  return page.evaluate(() => window.__thTriggerCalls ?? [])
}

// 機体が会場地図を開いている状態で始める（開くまでは行き先を選べない。Spec-webui §3.11）。
async function venueOpened(page) {
  await page.addInitScript(() => { window.__thTestMapSession = { slot: 'VENUE', mode: 'LOCALIZING' } })
}

async function goto21(page, state = IDLE, extra = {}) {
  // brief-tracker-default-off §3.4: 人検出が走っている前提で seed する
  // （既定 OFF の挙動は tracker-toggle スペックで検証する）。
  const seed = {
    ...IDLE, ...state,
    tracker_enabled: state?.tracker_enabled ?? true,
  }
  await gotoScreenWithOnsite(page, 'S21', seed, { pins: PINS, targets: TARGETS, pose: { x: 0, y: 0, yaw: 0 }, ...extra })
  await page.locator('#s21').waitFor()
}

// ReasonButton は押せない間も disabled 属性を付けず aria-disabled で示す
// （押すと理由の吹き出しが出る。§3.3.3）。押せる・押せないの判定はこれで見る。
async function expectUnpressable(locator) {
  await expect(locator).toHaveAttribute('aria-disabled', 'true')
}

test('S-21 表示（IDLE のまま直接開く）: 終了・右列の固定ボタン・地図の門', async ({ page }) => {
  await goto21(page, IDLE, { openVenueMap: { success: true, message: '' } })
  await expect(page.locator('[data-testid="s21-finish"]')).toBeVisible()
  // 右列 ①「どこへ」
  await expect(page.locator('[data-testid="s21-where"]')).toContainText('行き先を選んでください')
  // 「会場地図を開く」を押すまで地図は出ない（主表示の中央にボタンだけ）。
  await expect(page.locator('[data-testid="s21-map"]')).toHaveCount(0)
  await expect(page.locator('[data-testid="s21-map-gate-msg"]')).toContainText('待機場所')
  await unlockOnsiteVenueMap(page)
  await expect(page.locator('[data-testid="s21-map-pin-p1"]')).toBeVisible()
  await expect(page.locator('[data-testid="s21-map-pin-p3"]')).toBeVisible()
  await expect(page.locator('[data-testid="s21-map-robot"]')).toBeVisible()
  // 保存は出ない（地図更新は使えない間は出さない。§3.3 (c)）。
  await expect(page.getByRole('button', { name: '保存', exact: true })).toHaveCount(0)
})

// WS-9Y: 「会場地図を開く」の前提（機体を待機場所に置いてから押す）を画面に出す。
test('WS-9Y: 会場地図を開く前に「機体を待機場所に置いてから」の案内が出る', async ({ page }) => {
  await goto21(page, IDLE, { openVenueMap: { success: true, message: '' } })
  await expect(page.locator('[data-testid="s21-map-gate-msg"]')).toContainText('待機場所')
  await unlockOnsiteVenueMap(page)
  await expect(page.locator('[data-testid="s21-map-gate-msg"]')).toHaveCount(0)
})

// MAP-1: 追従対象者は is_lost:false のときだけ地図に出る。
test('MAP-1: 追従対象者は is_lost:false のときだけ地図に出る', async ({ page }) => {
  await goto21(page, IDLE, {
    openVenueMap: { success: true, message: '' },
    personStatus: { position: { x: 1, y: 0, z: 0 }, confidence: 0.9, is_lost: false, lost_reason: '' },
  })
  await unlockOnsiteVenueMap(page)
  await expect(page.locator('[data-testid="s21-map-person"]')).toBeVisible()

  await page.evaluate(() => {
    window.__thSetTestPersonStatus({
      position: { x: 1, y: 0, z: 0 }, confidence: 0, is_lost: true, lost_reason: 'DETECTION_LOST',
    })
  })
  await expect(page.locator('[data-testid="s21-map-person"]')).toBeHidden()
})

const MINIMAL_SCAN = {
  angle_min: -Math.PI,
  angle_max: Math.PI,
  angle_increment: Math.PI / 2,
  range_min: 0,
  range_max: 10,
  ranges: [1, 1.5, 2, 0.5],
}

test('MAP-SCAN: 点群は pose があると s21-map-scan に円として出る', async ({ page }) => {
  await goto21(page, IDLE, {
    openVenueMap: { success: true, message: '' },
    scan: MINIMAL_SCAN,
  })
  await unlockOnsiteVenueMap(page)
  const group = page.locator('[data-testid="s21-map-scan"]')
  await expect(group).toBeVisible()
  await expect(group.locator('circle')).toHaveCount(MINIMAL_SCAN.ranges.length)
})

test('MAP-SCAN: pose を渡さないとき点群は出ない', async ({ page }) => {
  await goto21(page, IDLE, {
    openVenueMap: { success: true, message: '' },
    scan: MINIMAL_SCAN,
    pose: undefined,
  })
  await unlockOnsiteVenueMap(page)
  await expect(page.locator('[data-testid="s21-map-scan"]')).toHaveCount(0)
})

test('終了は ui.finish が 1 回だけ送られる', async ({ page }) => {
  await goto21(page)
  await page.locator('[data-testid="s21-finish"]').click()
  const finish = (await triggers(page)).filter((c) => c.trigger === 'ui.finish')
  expect(finish, '終了が ui.finish を送っていない').toHaveLength(1)
})

// 停止│走行（StopRunToggle）。押せる側だけ塗る（止める黒・走る緑）。
test('停止│走行: PANEL_NAV/PAUSE は再開するが押せて ui.run、AT_PANEL では押せない', async ({ page }) => {
  await goto21(page, { mode: 'PANEL_NAV', state: 'PAUSE' })
  const run = page.locator('[data-testid="stop-run-toggle-run"]')
  await expect(run).toBeEnabled()
  await expect(run).toHaveText('再開する')
  await run.click()
  expect(
    (await triggers(page)).some((c) => c.trigger === 'ui.run'),
    '再開が ui.run を送っていない',
  ).toBe(true)

  await goto21(page, { mode: 'AT_PANEL', state: 'IDLE_P' })
  await expect(page.locator('[data-testid="stop-run-toggle-run"]')).toBeDisabled()
  await expect(page.locator('[data-testid="stop-run-toggle-stop"]')).toBeDisabled()
})

test('停止│走行: 走行中は停止するが押せて ui.stop', async ({ page }) => {
  await goto21(page, { mode: 'PANEL_NAV', state: 'NAV' })
  const stop = page.locator('[data-testid="stop-run-toggle-stop"]')
  await expect(stop).toBeEnabled()
  await stop.click()
  expect((await triggers(page)).some((c) => c.trigger === 'ui.stop'), '停止が ui.stop を送っていない').toBe(true)
})

// W-5: BLOCKED は窓（再検索／中断）で出す。帯ではない。
test('W-5: PANEL_NAV/BLOCKED で窓が出て「再検索」→ui.reroute、「中断」→ui.abort', async ({ page }) => {
  await goto21(page, { mode: 'PANEL_NAV', state: 'BLOCKED' })
  await expect(page.locator('[data-testid="s21-blocked"]')).toBeVisible()
  await expect(page.locator('[data-testid="s21-blocked"]')).toContainText('経路が塞がれています')
  await page.locator('[data-testid="s21-blocked-reroute"]').click()
  expect((await triggers(page)).some((c) => c.trigger === 'ui.reroute'),
    '再検索が ui.reroute を送っていない').toBe(true)
  await page.locator('[data-testid="s21-blocked-abort"]').click()
  expect((await triggers(page)).some((c) => c.trigger === 'ui.abort'),
    '中断が ui.abort を送っていない').toBe(true)

  await goto21(page, { mode: 'PANEL_NAV', state: 'NAV' })
  await expect(page.locator('[data-testid="s21-blocked"]')).toBeHidden()
})

// D12: 中断は走行中（NAV・ALIGN）も出す。
for (const [mode, state] of [['PANEL_NAV', 'PAUSE'], ['HOME_NAV', 'PAUSE'], ['SUMMON', 'PAUSE'], ['PANEL_NAV', 'NAV'], ['PANEL_NAV', 'ALIGN']]) {
  test(`中断は ${mode}/${state} で見えて押すと ui.abort`, async ({ page }) => {
    await goto21(page, { mode, state })
    const ab = page.locator('[data-testid="s21-abort"]')
    await expect(ab).toBeVisible()
    await ab.click()
    expect((await triggers(page)).some((c) => c.trigger === 'ui.abort'),
      '中断が ui.abort を送っていない').toBe(true)
  })
}

test('中断は行き先を選べない状態（AT_PANEL）では押せない理由が出る', async ({ page }) => {
  await goto21(page, { mode: 'AT_PANEL', state: 'IDLE_P' })
  const ab = page.locator('[data-testid="s21-abort"]')
  await expectUnpressable(ab)
  await ab.click({ force: true })
  await expect(page.locator('[data-testid="s21-abort-reason"]')).toContainText('押せません')
  expect((await triggers(page)).filter((c) => c.trigger === 'ui.abort'), '押せないのに ui.abort が送られている').toHaveLength(0)
})

// 地図の吹き出し: ピンを押すと「行き先にする」、押すとそのまま出発する。
// 地図のピンの吹き出し（クリックできる座標のピンを使う。既定 PINS は far なので差し替える。）
const NEAR_PINS = [
  pin('p1', '盤 A-1', 'PANEL', 1, 1),
  pin('p2', '盤 A-2', 'PANEL', 2, 2),
  pin('p3', '待機場所', 'HOME', -1, -1),
]

test('地図の吹き出し: ピン→「行き先にする」→ select_pin + ui.goto{PANEL}', async ({ page }) => {
  await goto21(page, IDLE, { openVenueMap: { success: true, message: '' }, selectPin: { success: true, message: '' }, pins: NEAR_PINS })
  await unlockOnsiteVenueMap(page)
  await page.locator('[data-testid="s21-map-pin-p1"]').click()
  await expect(page.locator('[data-testid="s21-pin-bubble"]')).toBeVisible()
  await page.locator('[data-testid="s21-pin-go"]').click()
  const calls = (await onsiteServiceCalls(page)).filter((c) => c.service === '/onsite/select_pin')
  expect(calls).toHaveLength(1)
  expect(calls[0].request).toMatchObject({ panel_id: 'p1' })
  const gotos = (await triggers(page)).filter((c) => c.trigger === 'ui.goto')
  expect(gotos).toHaveLength(1)
  expect(gotos[0].argJson).toMatchObject({ kind: 'PANEL' })
  // 出発したら吹き出しは消える。
  await expect(page.locator('[data-testid="s21-pin-bubble"]')).toHaveCount(0)
})

test('地図の吹き出し: 待機場所ピンはそのまま ui.goto{HOME}', async ({ page }) => {
  await goto21(page, IDLE, { openVenueMap: { success: true, message: '' }, pins: NEAR_PINS })
  await unlockOnsiteVenueMap(page)
  await page.locator('[data-testid="s21-map-pin-p3"]').click()
  await page.locator('[data-testid="s21-pin-go"]').click()
  const gotos = (await triggers(page)).filter((c) => c.trigger === 'ui.goto')
  expect(gotos).toHaveLength(1)
  expect(gotos[0].argJson).toMatchObject({ kind: 'HOME' })
  expect((await onsiteServiceCalls(page)).filter((c) => c.service === '/onsite/select_pin'),
    '待機場所へは select_pin を送っていない').toHaveLength(0)
})

test('地図の吹き出し: ピン以外を押すと消える', async ({ page }) => {
  await goto21(page, IDLE, { openVenueMap: { success: true, message: '' }, pins: NEAR_PINS })
  await unlockOnsiteVenueMap(page)
  await page.locator('[data-testid="s21-map-pin-p1"]').click()
  await expect(page.locator('[data-testid="s21-pin-bubble"]')).toBeVisible()
  await page.locator('[data-testid="s21-map"]').click({ position: { x: 5, y: 5 } })
  await expect(page.locator('[data-testid="s21-pin-bubble"]')).toHaveCount(0)
})

test('地図の吹き出し: select_pin が拒否されたらメッセージを出し、ui.goto を送らない', async ({ page }) => {
  await goto21(page, IDLE, { openVenueMap: { success: true, message: '' }, selectPin: { success: false, message: 'そのピンには行けません' }, pins: NEAR_PINS })
  await unlockOnsiteVenueMap(page)
  await page.locator('[data-testid="s21-map-pin-p1"]').click()
  await page.locator('[data-testid="s21-pin-go"]').click()
  await expect(page.locator('[data-testid="s21-go-err"]')).toContainText('そのピンには行けません')
  expect((await triggers(page)).filter((c) => c.trigger === 'ui.goto'), 'reject なのに ui.goto を送っている').toHaveLength(0)
})

// SM-3.1.2-118: 移動中・一時停止中は行き先を押せない（押すと理由が出る）。
for (const [mode, state, text] of [
  ['PANEL_NAV', 'PAUSE', '一時停止中は選べません'],
  ['HOME_NAV', 'PAUSE', '一時停止中は選べません'],
  ['PANEL_NAV', 'NAV', '移動中は行き先を選べません'],
]) {
  test(`行き先は押せない: ${mode}/${state}（次の配電盤・待機場所・呼び寄せ）`, async ({ page }) => {
    await goto21(page, { mode, state }, { openVenueMap: { success: true, message: '' }, selectPin: { success: true, message: '' } })
    for (const tid of ['s21-dest-next-panel', 's21-dest-home', 's21-dest-summon-here']) {
      const btn = page.locator(`[data-testid="${tid}"]`)
      await expectUnpressable(btn)
      await btn.click({ force: true })
      await expect(page.locator(`[data-testid="reason-${tid}"]`)).toContainText(text)
    }
    expect((await onsiteServiceCalls(page)).filter((c) => c.service === '/onsite/select_pin'),
      '押せないはずなのに select_pin が呼ばれている').toHaveLength(0)
    expect((await triggers(page)).filter((c) => c.trigger === 'ui.goto'),
      '押せないはずなのに ui.goto が送られている').toHaveLength(0)
  })
}

// #71: 押せない理由の吹き出しは同時に 1 つだけ（続けて別のボタンを押したら前の吹き出しは消える）。
test('吹き出しは同時に 1 つ: 待機場所のあと呼び寄せを押すと前の吹き出しが消える', async ({ page }) => {
  await goto21(page, { mode: 'PANEL_NAV', state: 'PAUSE' }, { openVenueMap: { success: true, message: '' }, selectPin: { success: true, message: '' } })
  await page.locator('[data-testid="s21-dest-home"]').click({ force: true })
  await expect(page.locator('[data-testid="reason-s21-dest-home"]')).toContainText('一時停止中は選べません')
  await expect(page.locator('[data-testid="reason-s21-dest-home"]')).toContainText('「再開する」')
  await page.locator('[data-testid="s21-dest-summon-here"]').click({ force: true })
  await expect(page.locator('[data-testid="reason-s21-dest-summon-here"]')).toBeVisible()
  await expect(page.locator('[data-testid="reason-s21-dest-home"]')).toHaveCount(0)
  await expect(page.locator('#s21 .reason-bubble')).toHaveCount(1)
})

// #71 逆向き: 行き先ボタンの理由（ReasonButton）→ 停止│走行トグルの理由（StopRunToggle.showWhy）。
// StopRunToggle 側から知らせる dispatchEvent が無いと、行き先の吹き出しが残って 2 つになる。
test('吹き出しは同時に 1 つ: 行き先のあとトグルの理由を出すと行き先の吹き出しが消える', async ({ page }) => {
  await goto21(page, { mode: 'PANEL_NAV', state: 'PAUSE' }, { openVenueMap: { success: true, message: '' }, selectPin: { success: true, message: '' } })
  await page.locator('[data-testid="s21-dest-home"]').click({ force: true })
  await expect(page.locator('[data-testid="reason-s21-dest-home"]')).toContainText('一時停止中は選べません')
  await expect(page.locator('[data-testid="reason-s21-dest-home"]')).toContainText('「再開する」')
  // 会場地図なしにすると「再開する」が押せなくなり、受け口（why）を押して理由が出せる。
  await unloaded(page)
  await page.locator('[data-testid="stop-run-toggle-run-why"]').click()
  await expect(page.locator('[data-testid="stop-run-toggle-run-reason"]')).toContainText('会場地図がありません')
  await expect(page.locator('[data-testid="reason-s21-dest-home"]')).toHaveCount(0)
  await expect(page.locator('#s21 .reason-bubble')).toHaveCount(1)
})

// SM-3.1.2-119: 会場地図を持たない間は行き先と「走行」を押せない。
const unloaded = (page) => page.evaluate(() => window.__thSetTestMapSession(
  { slot: 'VENUE', session_id: 'venue', mode: 'UNLOADED', dirty: false, instance_id: 'x' }))
const loaded = (page) => page.evaluate(() => window.__thSetTestMapSession(
  { slot: 'VENUE', session_id: 'venue', mode: 'LOCALIZING', dirty: false, instance_id: 'x' }))
for (const [mode, state] of [['IDLE', 'NONE'], ['AT_HOME', 'IDLE_H'], ['AT_PANEL', 'IDLE_P']]) {
  test(`会場地図なし: ${mode}/${state} は行き先を押せず、押すと理由が出る`, async ({ page }) => {
    await goto21(page, { mode, state }, { selectPin: { success: true, message: '' } })
    await unloaded(page)
    for (const tid of ['s21-dest-next-panel', 's21-dest-home', 's21-dest-summon-here']) {
      const btn = page.locator(`[data-testid="${tid}"]`)
      await expectUnpressable(btn)
      await btn.click({ force: true })
      await expect(page.locator(`[data-testid="reason-${tid}"]`)).toContainText('会場地図がありません')
    }
    expect((await onsiteServiceCalls(page)).filter((c) => c.service === '/onsite/select_pin')).toHaveLength(0)
    await loaded(page)
    await expect(page.locator('[data-testid="s21-dest-home"]')).not.toHaveAttribute('aria-disabled', 'true')
  })
}

test('会場地図なし: PANEL_NAV/PAUSE の再開するは押せない（読み込み済みなら押せて ui.run）', async ({ page }) => {
  await goto21(page, { mode: 'PANEL_NAV', state: 'PAUSE' })
  const run = page.locator('[data-testid="stop-run-toggle-run"]')
  await expect(run).toBeEnabled()
  await unloaded(page)
  await expect(run).toBeDisabled()
  await page.locator('[data-testid="stop-run-toggle-run-why"]').click()
  await expect(page.locator('[data-testid="stop-run-toggle-run-reason"]')).toContainText('会場地図がありません')
  await loaded(page)
  await expect(run).toBeEnabled()
  await run.click()
  expect((await triggers(page)).filter((c) => c.trigger === 'ui.run')).toHaveLength(1)
})

// 次の行き先は機体（/onsite/panel_progress）が決める。画面は届いた値を表示して送る
// だけ（D127。決め方そのものは th_testing/test/test_panel_progress_core.py）。
const ATP = { mode: 'AT_PANEL', state: 'IDLE_P' }
const nameOf = (page) => page.locator('[data-testid="s21-next-panel-name"]')
const nextBtn = (page) => page.locator('[data-testid="s21-dest-next-panel"]')
const SELECT_OK = { success: true, message: '' }
const selects = async (page) => (await onsiteServiceCalls(page)).filter((c) => c.service === '/onsite/select_pin')

test('次の配電盤: 機体が決めた盤の名前を出し、押すとその id へ出発する', async ({ page }) => {
  await venueOpened(page)
  // 機体の位置は p1 の上だが、機体が「次は p1」と言えば p1（画面は自分で計算しない）。
  await goto21(page, IDLE, { pose: { x: 86, y: 88, yaw: 0 }, selectPin: SELECT_OK, panelProgress: panelProgress('PANEL', 'p1') })
  await expect(nameOf(page)).toHaveText('盤 A-1 へ')
  await nextBtn(page).click()
  const calls = await selects(page)
  expect(calls).toHaveLength(1)
  expect(calls[0].request).toMatchObject({ panel_id: 'p1' })
  const gotos = (await triggers(page)).filter((c) => c.trigger === 'ui.goto')
  expect(gotos).toHaveLength(1)
  expect(gotos[0].argJson).toMatchObject({ kind: 'PANEL' })
})

test('次の配電盤: 押す直前に機体の値が変わっても、表示していた名前と送る id が一致する', async ({ page }) => {
  await venueOpened(page)
  await goto21(page, IDLE, { selectPin: SELECT_OK, panelProgress: panelProgress('PANEL', 'p1') })
  await expect(nameOf(page)).toHaveText('盤 A-1 へ')
  await setTestPanelProgress(page, panelProgress('PANEL', 'p2'))
  await expect(nameOf(page)).toHaveText('盤 A-2 へ')
  await nextBtn(page).click()
  expect((await selects(page)).map((c) => c.request.panel_id)).toEqual(['p2'])
  // 押したあと（select_pin の応答の前後）に値が変わっても送る先は変わらない
  await setTestPanelProgress(page, panelProgress('PANEL', 'p1'))
  expect((await selects(page)).map((c) => c.request.panel_id)).toEqual(['p2'])
})

test('次の配電盤: 機体の値が届くまでは押せず、理由を出す（当て推量しない）', async ({ page }) => {
  await venueOpened(page)
  await goto21(page, IDLE, { pose: { x: 86, y: 88, yaw: 0 }, selectPin: SELECT_OK })
  await expectUnpressable(nextBtn(page))
  await expect(nameOf(page)).toHaveText('\u00a0')
  await nextBtn(page).click({ force: true })
  await expect(page.locator('[data-testid="reason-s21-dest-next-panel"]')).toContainText('次の行き先がまだ届いていません')
  expect(await selects(page)).toHaveLength(0)
  await setTestPanelProgress(page, panelProgress('PANEL', 'p2'))
  await expect(nameOf(page)).toHaveText('盤 A-2 へ')
  await nextBtn(page).click()
  expect((await selects(page)).map((c) => c.request.panel_id)).toEqual(['p2'])
})

test('次の配電盤: HOME は「次の行き先」「待機場所 へ」になり、押すと待機場所へ（select_pin なし）', async ({ page }) => {
  await goto21(page, ATP, { panelProgress: panelProgress('HOME', 'p3', { last: 'p2' }) })
  await expect(nextBtn(page)).toContainText('次の行き先')
  await expect(nameOf(page)).toHaveText('最後の盤なので 待機場所 へ')
  await nextBtn(page).click()
  const gotos = (await triggers(page)).filter((c) => c.trigger === 'ui.goto')
  expect(gotos).toHaveLength(1)
  expect(gotos[0].argJson).toMatchObject({ kind: 'HOME' })
  expect(await selects(page)).toHaveLength(0)
})

test('次の配電盤: 待機場所ピンが無ければ押せず、理由が出る', async ({ page }) => {
  await goto21(page, ATP, { pins: PINS.filter((p) => p.kind !== 'HOME'), panelProgress: panelProgress('HOME', '') })
  await expect(nextBtn(page)).toContainText('次の行き先')
  await expectUnpressable(nextBtn(page))
  await nextBtn(page).click({ force: true })
  await expect(page.locator('[data-testid="reason-s21-dest-next-panel"]')).toContainText('待機場所ピンが登録されていません')
  expect((await triggers(page)).filter((c) => c.trigger === 'ui.goto')).toHaveLength(0)
})

test('次の配電盤: 測定中（WORKING）は押せず、測定中の理由と「次の配電盤」', async ({ page }) => {
  await goto21(page, { mode: 'AT_PANEL', state: 'WORKING' }, { panelProgress: panelProgress('HOME', 'p3') })
  await expect(nextBtn(page)).toContainText('次の配電盤')
  await expect(nextBtn(page)).not.toContainText('次の行き先')
  await expectUnpressable(nextBtn(page))
  await nextBtn(page).click({ force: true })
  await expect(page.locator('[data-testid="reason-s21-dest-next-panel"]')).toContainText('作業中は行き先を選べません')
  await expect(nameOf(page)).toHaveText('\u00a0')
  expect((await triggers(page)).filter((c) => c.trigger === 'ui.goto')).toHaveLength(0)
})

test('盤の前の見出しは最後に着いた盤（位置ではなく機体の記録）', async ({ page }) => {
  await goto21(page, ATP, { pose: { x: 86, y: 88, yaw: 0 }, panelProgress: panelProgress('HOME', 'p3', { last: 'p2' }) })
  await expect(page.locator('[data-testid="s21-where"]')).toContainText('盤 A-2')
})

// ── D126: 着いた配電盤は塗りを灰色にする（S-21 だけ） ──
// ROUTE_MAP（2 m 角）の中に収まる位置のピン。
const GRAY_PINS = [
  pin('p1', '盤 A-1', 'PANEL', -0.5, 0.4),
  pin('p2', '盤 A-2', 'PANEL', 0.5, 0.4),
  pin('p3', '待機場所', 'HOME', 0, -0.5),
]
const shape = (page, id, prefix = 's21') => page.locator(`[data-testid="${prefix}-map-pin-shape-${id}"]`)

test('着いた配電盤は灰色。番号は白。選ぶと反転が勝つ。まだの盤は黒', async ({ page }) => {
  await venueOpened(page)
  await goto21(page, IDLE, { pins: GRAY_PINS, routeMap: ROUTE_MAP, panelProgress: panelProgress('PANEL', 'p2', { visited: ['p1'], last: 'p1' }) })
  await expect(shape(page, 'p1')).toHaveAttribute('fill', '#6b7380')
  await expect(shape(page, 'p2')).toHaveAttribute('fill', '#1a1a1a')
  await expect(page.locator('[data-testid="s21-map-pin-order-p1"]')).toHaveAttribute('fill', '#ffffff')
  await page.locator('[data-testid="s21-map-pin-p1"]').click()
  await expect(shape(page, 'p1')).toHaveAttribute('fill', '#ffffff')
  await expect(shape(page, 'p1')).toHaveAttribute('stroke', '#1a1a1a')
  await expect(page.locator('[data-testid="s21-map-pin-order-p1"]')).toHaveAttribute('fill', '#1a1a1a')
})

test('読み込み直しても灰色と次の行き先は機体の値のまま', async ({ page }) => {
  await venueOpened(page)
  await goto21(page, IDLE, { pins: GRAY_PINS, routeMap: ROUTE_MAP, panelProgress: panelProgress('PANEL', 'p2', { visited: ['p1'], last: 'p1' }) })
  await expect(shape(page, 'p1')).toHaveAttribute('fill', '#6b7380')
  await page.reload()
  await page.locator('#s21').waitFor()
  await expect(shape(page, 'p1')).toHaveAttribute('fill', '#6b7380')
  await expect(nameOf(page)).toHaveText('盤 A-2 へ')
})

test('試験準備（S-20）には灰色を出さない', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', { mode: 'PREP', state: 'MAPPING' }, {
    pins: GRAY_PINS, routeMap: ROUTE_MAP, mappingActive: true,
    panelProgress: panelProgress('PANEL', 'p2', { visited: ['p1'], last: 'p1' }),
  })
  await expect(shape(page, 'p1', 's20')).toHaveAttribute('fill', '#1a1a1a')
})

test('次の行き先: 待機場所→ui.goto{HOME}、呼び寄せ→ui.goto{SUMMON}', async ({ page }) => {
  await venueOpened(page)
  await goto21(page)
  await page.locator('[data-testid="s21-dest-home"]').click()
  let gotos = (await triggers(page)).filter((c) => c.trigger === 'ui.goto')
  expect(gotos).toHaveLength(1)
  expect(gotos[0].argJson).toMatchObject({ kind: 'HOME' })

  await page.locator('[data-testid="s21-dest-summon-here"]').click()
  gotos = (await triggers(page)).filter((c) => c.trigger === 'ui.goto')
  expect(gotos).toHaveLength(2)
  expect(gotos[1].argJson).toMatchObject({ kind: 'SUMMON' })
})

test('呼び寄せ: SUMMON/POINT は主表示に帯とレーダーが出て 2 点指示が purpose=SUMMON で index 1→2', async ({ page }) => {
  await goto21(page, IDLE, { twoPoint: { accepted: true, reject_reason_key: null, yaw: 0 }, openVenueMap: { success: true, message: '' } })
  await unlockOnsiteVenueMap(page)
  await page.locator('[data-testid="s21-dest-summon-here"]').click()
  await setTestState(page, { mode: 'SUMMON', state: 'POINT' })
  await expect(page.locator('[data-testid="s21-summon-band"]')).toBeVisible()
  await expect(page.locator('[data-testid="radar"]')).toBeVisible()
  await expect(page.locator('[data-testid="s21-wizard"]')).toBeVisible()

  await page.locator('[data-testid="s21-wiz-press"]').click()
  let calls = await onsiteServiceCalls(page)
  const summon = calls.filter((c) => c.service === '/onsite/two_point')
  expect(summon).toHaveLength(1)
  expect(summon[0].request).toMatchObject({ purpose: 'SUMMON', index: 1 })

  await page.evaluate(() => { window.__thTestTwoPoint = { accepted: true, reject_reason_key: null, yaw: Math.PI / 2 } })
  await page.locator('[data-testid="s21-wiz-press"]').click()
  calls = await onsiteServiceCalls(page)
  expect(calls.filter((c) => c.service === '/onsite/two_point')).toHaveLength(2)
  expect(calls.filter((c) => c.service === '/onsite/two_point')[1].request).toMatchObject({ purpose: 'SUMMON', index: 2 })
  await expect(page.locator('[data-testid="s21-wiz-done"]')).toHaveText('向き 90°')
})

// H4-2: 呼び寄せのレーダーは地図に重ねる（Spec-webui.md §3.11「押すと主表示に
// レーダーを重ねて 2 点指示へ」）。レーダーの有無で地図の幅（左右の位置）を
// 変えず、レーダーは地図の bounding box の内側・右上にある。地図の高さは
// 呼び寄せの帯の分だけモックアップ（withflow）と合わせる下の空きに寄る
// （帯が常設の S-20 と違う点。レーダーの分ではない）。
for (const [name, viewport] of [["横長", { width: 1280, height: 720 }], ["縦長", { width: 768, height: 1024 }]]) {
  test(`H4-2-${name}: 呼び寄せでも地図の幅は変わらずレーダーは右上に重なる`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await goto21(page, IDLE, { twoPoint: { accepted: true, reject_reason_key: null, yaw: 0 }, openVenueMap: { success: true, message: '' } })
    await unlockOnsiteVenueMap(page)
    const map = page.locator('[data-testid="s21-map"]')
    await expect(map).toBeVisible()
    await expect(page.locator('[data-testid="radar"]')).toHaveCount(0)
    const before = await map.boundingBox()
    await page.locator('[data-testid="s21-dest-summon-here"]').click()
    await setTestState(page, { mode: 'SUMMON', state: 'POINT' })
    const radar = page.locator('[data-testid="radar"]')
    await expect(radar).toBeVisible()
    const after = await map.boundingBox()
    // 地図の横方向（左・幅・右端）は±1pxで変わらない（帯は縦方向だけ）。
    expect(Math.abs(after.x - before.x)).toBeLessThanOrEqual(1)
    expect(Math.abs(after.width - before.width)).toBeLessThanOrEqual(1)
    expect(Math.abs((after.x + after.width) - (before.x + before.width))).toBeLessThanOrEqual(1)
    // レーダーは地図の bounding box の内側（右上）にある。
    const rb = await radar.boundingBox()
    expect(rb.x).toBeGreaterThanOrEqual(after.x - 1)
    expect(rb.y).toBeGreaterThanOrEqual(after.y - 1)
    expect(rb.x + rb.width).toBeLessThanOrEqual(after.x + after.width + 1)
    expect(rb.y + rb.height).toBeLessThanOrEqual(after.y + after.height + 1)
    expect(rb.x + rb.width).toBeGreaterThan(after.x + after.width - 40) // 右端に寄っている
    expect(rb.y).toBeLessThan(after.y + 40) // 上端に寄っている
    // 地図の道具（右下）と重ならない。
    const overlaps = async (a, b) => {
      const inter = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x))
        * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
      return inter > 0
    }
    const tools = page.locator('[data-testid="s21-map-tools"]')
    if (await tools.count()) {
      expect(await overlaps(rb, await tools.boundingBox())).toBe(false)
    }
  })
}

test('呼び寄せ: 対象を選ばなければ記録は押せない（対象が見えないまま実行させない）', async ({ page }) => {
  await goto21(page, { mode: 'SUMMON', state: 'POINT' }, { targets: { ...TARGETS, selected_index: -1 }, twoPoint: { accepted: true, reject_reason_key: null, yaw: 0 } })
  const btn = page.locator('[data-testid="s21-wiz-press"]')
  await expectUnpressable(btn)
  await btn.click({ force: true })
  await expect(page.locator('[data-testid="s21-wiz-reason"]')).toContainText('対象を選んでから')
  expect((await onsiteServiceCalls(page)).filter((c) => c.service === '/onsite/two_point'),
    '対象無しで two_point が呼ばれている').toHaveLength(0)
  await setTestPersonTargets(page, TARGETS)
  await expect(btn).toBeEnabled()
})

test('退避待ち: WAIT_CLEAR で進捗ボックスが出て、中止は ui.abort', async ({ page }) => {
  await goto21(page, { mode: 'SUMMON', state: 'WAIT_CLEAR' }, { waitClear: { distance_m: 0.4, remaining_sec: 7, satisfied: false, verdict: 'WAITING' } })
  await expect(page.locator('[data-testid="s21-clear-box"]')).toBeVisible()
  await expect(page.locator('[data-testid="s21-clear-dist"]')).toHaveText('0.4 m')

  await setTestWaitClear(page, { distance_m: 0.2, remaining_sec: 3, satisfied: false, verdict: 'WAITING' })
  await expect(page.locator('[data-testid="s21-clear-dist"]')).toHaveText('0.2 m')

  await setTestWaitClear(page, { distance_m: 0.1, remaining_sec: 0, satisfied: true, verdict: 'OK' })
  await expect(page.locator('[data-testid="s21-clear-bar"].ok')).toBeAttached()

  await page.locator('[data-testid="s21-wait-cancel"]').click()
  const abort = (await triggers(page)).filter((c) => c.trigger === 'ui.abort')
  expect(abort, '中止が ui.abort を送っていない').toHaveLength(1)
})

const CAMERA_STUBS = {
  get: { effective: { camera_ui_url: 'http://192.168.5.129/' }, pending: {} },
  set: { success: true, message: 'OK' },
}

async function stubWindowOpen(page) {
  await page.addInitScript(() => {
    window.__thOpened = []
    window.open = (url, target, features) => {
      window.__thOpened.push({ url, target, features })
      return null
    }
  })
}

async function opened(page) {
  return page.evaluate(() => window.__thOpened ?? [])
}

test('「カメラ」は /params/get の開く先を別タブで開き、機体へ何も送らない', async ({ page }) => {
  await stubWindowOpen(page)
  await goto21(page, { mode: 'AT_PANEL', state: 'IDLE_P' }, { paramsStubs: CAMERA_STUBS })
  const btn = page.locator('[data-testid="s21-camera-open"]')
  await expect(btn).toBeEnabled()
  await btn.click()
  const urls = await opened(page)
  expect(urls).toHaveLength(1)
  expect(urls[0]).toEqual({ url: 'http://192.168.5.129/', target: '_blank', features: 'noopener' })
  const w = (await triggers(page)).filter((c) => c.trigger === 'ui.working')
  expect(w, '「カメラ」が ui.working を送っている').toHaveLength(0)
})

test('「カメラ」は AT_PANEL 以外（IDLE）でも押せる（2026-12-07 F-66）', async ({ page }) => {
  await stubWindowOpen(page)
  await goto21(page, IDLE, { paramsStubs: CAMERA_STUBS })
  const btn = page.locator('[data-testid="s21-camera-open"]')
  await expect(btn).toBeEnabled()
  await btn.click()
  const urls = await opened(page)
  expect(urls).toHaveLength(1)
  expect(urls[0]).toEqual({ url: 'http://192.168.5.129/', target: '_blank', features: 'noopener' })
})

test('「カメラ」の開く先が http(s) 以外なら押せなく理由を出す', async ({ page }) => {
  await stubWindowOpen(page)
  await goto21(page, { mode: 'AT_PANEL', state: 'IDLE_P' }, {
    paramsStubs: { get: { effective: { camera_ui_url: 'ftp://192.168.5.129/' }, pending: {} } },
  })
  await page.locator('[data-testid="s21-camera-open"]').click({ force: true })
  await expect(page.locator('[data-testid="s21-camera-reason"]')).toContainText('http://')
  expect((await triggers(page)).filter((c) => c.trigger === 'ui.working')).toHaveLength(0)
})

test('「測定機能へ」は盤の前で停止命令（ui.working）を送る', async ({ page }) => {
  await goto21(page, { mode: 'AT_PANEL', state: 'IDLE_P' })
  await page.locator('[data-testid="s21-measure"]').click()
  const w = (await triggers(page)).filter((c) => c.trigger === 'ui.working')
  expect(w, '測定機能へが ui.working を送っていない').toHaveLength(1)
})

test('「停止を解く」は停止命令の間だけ出て、W-4 の確認のあと ui.working で解く', async ({ page }) => {
  await goto21(page, { mode: 'AT_PANEL', state: 'WORKING' })
  await expect(page.locator('[data-testid="s21-measure"]')).toHaveCount(0)
  await page.locator('[data-testid="s21-unstop"]').click()
  await expect(page.locator('[data-testid="s21-unstop-confirm"]')).toBeVisible()
  await page.locator('[data-testid="s21-unstop-confirm"]').click()
  const w = (await triggers(page)).filter((c) => c.trigger === 'ui.working')
  expect(w, '停止を解くが ui.working を送っていない').toHaveLength(1)
})

test('対象選択レーダー: SUMMON/POINT は主表示に出て ui.select_target を送る', async ({ page }) => {
  await goto21(page, IDLE, { openVenueMap: { success: true, message: '' } })
  await unlockOnsiteVenueMap(page)
  await setTestState(page, { mode: 'SUMMON', state: 'POINT' })
  await expect(page.locator('[data-testid="radar-cand-0"]')).toBeVisible()
  await page.locator('[data-testid="radar-cand-1"]').click()
  const sel = (await triggers(page)).find((c) => c.trigger === 'ui.select_target')
  expect(sel, 'SUMMON のレーダーが ui.select_target を送っていない').toBeTruthy()
  expect(sel.argJson).toMatchObject({ index: 1 })
})

test('レーダーの空表示と見失い表示', async ({ page }) => {
  await goto21(page, IDLE, { openVenueMap: { success: true, message: '' } })
  await unlockOnsiteVenueMap(page)
  await setTestState(page, { mode: 'SUMMON', state: 'POINT' })
  await setTestPersonTargets(page, { candidates: [], selected_index: -1, confidence: 0, is_lost: false, lost_reason: '' })
  await expect(page.locator('[data-testid="radar-empty"]')).toBeVisible()

  await setTestPersonTargets(page, { ...TARGETS, is_lost: true, lost_reason: 'tracker_lost' })
  // D135: 見失いの文はレーダーに出さず、状態の帯の 1 か所だけ
  await expect(page.locator('[data-testid="band-item"][data-key="target_lost"]')).toBeVisible()
  await expect(page.locator('[data-testid="radar"]')).not.toContainText('見失')
  await expect(page.locator('[data-testid="radar-cand-0"]')).toBeVisible()

  await setTestPersonTargets(page, { candidates: [], selected_index: -1, confidence: 0, is_lost: true, lost_reason: 'tracker_lost' })
  await expect(page.locator('[data-testid="radar-empty"]')).toBeVisible()
  await expect(page.locator('[data-testid="radar"]')).not.toContainText('見失')
  await expect(page.locator('[data-testid="band-item"][data-key="target_lost"]')).toHaveCount(1)
})

test('見失った状態でも候補をタップして選び直せる（SUMMON/POINT）', async ({ page }) => {
  await goto21(page, IDLE, { openVenueMap: { success: true, message: '' }, targets: { ...TARGETS, is_lost: true } })
  await unlockOnsiteVenueMap(page)
  await setTestState(page, { mode: 'SUMMON', state: 'POINT' })
  await expect(page.locator('[data-testid="radar-cand-1"]')).toBeVisible()
  await page.locator('[data-testid="radar-cand-1"]').click()
  const sel = (await triggers(page)).find((c) => c.trigger === 'ui.select_target')
  expect(sel, '見失い中のタップが ui.select_target を送っていない').toBeTruthy()
  expect(sel.argJson).toMatchObject({ index: 1 })
})

test('地図シードありで s21-map-raster が描かれピンが地図座標に載る', async ({ page }) => {
  await goto21(page, IDLE, { routeMap: ROUTE_MAP, openVenueMap: { success: true, message: '' } })
  await unlockOnsiteVenueMap(page)
  await expect(page.locator('[data-testid="s21-map-raster"]')).toBeVisible()
  await expect(page.locator('[data-testid="s21-map-pin-p1"]')).toBeVisible()
  await expect(page.locator('[data-testid="s21-map-robot"]')).toBeVisible()
})

test('「保存した会場地図を開く」を押すまで s21-map は存在せず、押すと現れる', async ({ page }) => {
  await goto21(page, IDLE, { openVenueMap: { success: true, message: '' } })
  await expect(page.locator('[data-testid="s21-map"]')).toHaveCount(0)
  await expect(page.locator('[data-testid="s21-map-gate-msg"]')).toBeVisible()
  await unlockOnsiteVenueMap(page)
  await expect(page.locator('[data-testid="s21-map"]')).toBeVisible()
})

test('保存した会場地図を開くが /map_session/open を呼ぶ', async ({ page }) => {
  await goto21(page)
  const btn = page.locator('[data-testid="s21-map-gate-open"]')
  await expect(btn).toBeVisible()
  await btn.click()
  const open = (await onsiteServiceCalls(page)).find(
    (c) => c.service === '/map_session/open')
  expect(open, '「保存した会場地図を開く」が /map_session/open を呼んでいない').toBeTruthy()
  expect(open.request).toMatchObject({ slot: 'VENUE', mode: 'reload', session_id: 'venue' })
})

test('MAP-COSTMAP: costmap と Nav2 経路が地図に重なる', async ({ page }) => {
  // 地図の門は移動中は開けないので IDLE で開いてから移動中に入り、経路を受ける。
  await goto21(page, IDLE, {
    routeMap: ROUTE_MAP,
    openVenueMap: { success: true, message: '' },
    costmap: COSTMAP,
  })
  await unlockOnsiteVenueMap(page)
  await setTestState(page, { mode: 'PANEL_NAV', state: 'NAV' })
  await page.evaluate((x) => window.__thSetTestPlannedPath(x), [{ x: -0.5, y: -0.5 }, { x: 0.5, y: 0.5 }, { x: 1, y: 1 }])
  await expect(page.locator('[data-testid="s21-map-raster"]')).toBeVisible()
  await expect(page.locator('[data-testid="s21-map-costmap"]')).toBeVisible()
  await expect(page.locator('[data-testid="s21-map-path"]')).toBeVisible()
})

test('MAP-COSTMAP: costmap/経路を seed していなければ何も描かない', async ({ page }) => {
  await goto21(page, IDLE, { routeMap: ROUTE_MAP, openVenueMap: { success: true, message: '' } })
  await unlockOnsiteVenueMap(page)
  await expect(page.locator('[data-testid="s21-map-raster"]')).toBeVisible()
  await expect(page.locator('[data-testid="s21-map-costmap"]')).toHaveCount(0)
  await expect(page.locator('[data-testid="s21-map-path"]')).toHaveCount(0)
})

// 自律移動が終わったら経路線を消す（Spec-webui §6.1「経路・行き先の輪」。/plan は計算のたびに
// 1 回出るだけで、画面が最後の値を持ち続けていた）。
const NAV_ST = { mode: 'PANEL_NAV', state: 'NAV' }
const PATH_A = [{ x: -0.5, y: -0.5 }, { x: 0.5, y: 0.5 }, { x: 1, y: 1 }]
const PATH_B = [{ x: 0.5, y: -0.5 }, { x: -0.5, y: 0.5 }]
const pathEl = (page) => page.locator('[data-testid="s21-map-path"]')
const destEl = (page) => page.locator('[data-testid="s21-map-dest"]')
// 地図の門は移動中は開けないので、IDLE で開いてから移動中に入り、/plan を受ける。
async function gotoMoving(page, state = NAV_ST, plannedPath = PATH_A) {
  await goto21(page, IDLE, {
    routeMap: ROUTE_MAP, openVenueMap: { success: true, message: '' }, costmap: COSTMAP,
  })
  await unlockOnsiteVenueMap(page)
  await expect(page.locator('[data-testid="s21-map-raster"]')).toBeVisible()
  await setTestState(page, state)
  await expect(pathEl(page)).toHaveCount(0) // 受信前は何も出ない
  await setPlan(page, plannedPath)
}
async function setPlan(page, v) {
  await page.evaluate((x) => window.__thSetTestPlannedPath(x), v)
}
const pointsOf = (page) => pathEl(page).getAttribute('points')

test('経路線: 移動中は経路と行き先の輪が出て、向き合わせ・一時停止・経路待ちでも残る', async ({ page }) => {
  await gotoMoving(page)
  await expect(pathEl(page)).toBeVisible()
  await expect(destEl(page)).toBeVisible()
  for (const st of ['ALIGN', 'PAUSE', 'BLOCKED']) {
    await setTestState(page, { mode: 'PANEL_NAV', state: st })
    await expect(pathEl(page), st).toHaveCount(1)
    await expect(destEl(page), st).toHaveCount(1)
  }
})

test('経路線: 到着（AT_PANEL）で消え、次の移動に入った直後も前の経路は出ない', async ({ page }) => {
  await gotoMoving(page)
  const before = await pointsOf(page)
  await setTestState(page, { mode: 'AT_PANEL', state: 'IDLE_P' })
  await expect(pathEl(page)).toHaveCount(0)
  await expect(destEl(page)).toHaveCount(0)
  await setTestState(page, { mode: 'PANEL_NAV', state: 'NAV' })
  await expect(pathEl(page)).toHaveCount(0)
  await expect(destEl(page)).toHaveCount(0)
  // 新しい /plan が届くと出て、points は新しい経路のもの
  await setPlan(page, PATH_B)
  await expect(pathEl(page)).toBeVisible()
  await expect(destEl(page)).toBeVisible()
  expect(await pointsOf(page)).not.toBe(before)
  expect((await pointsOf(page)).trim().split(' ')).toHaveLength(PATH_B.length)
})

test('経路線: 待機場所へ（HOME_NAV）の到着（AT_HOME）でも消える', async ({ page }) => {
  await gotoMoving(page, { mode: 'HOME_NAV', state: 'NAV' })
  await expect(pathEl(page)).toBeVisible()
  await setTestState(page, { mode: 'AT_HOME', state: 'IDLE_H' })
  await expect(pathEl(page)).toHaveCount(0)
  await expect(destEl(page)).toHaveCount(0)
})

test('経路線: 中断（NAV から AT_HOME）でも消える', async ({ page }) => {
  await gotoMoving(page)
  await expect(pathEl(page)).toBeVisible()
  await setTestState(page, { mode: 'AT_HOME', state: 'IDLE_H' })
  await expect(pathEl(page)).toHaveCount(0)
  await expect(destEl(page)).toHaveCount(0)
})

test('経路線: IDLE_P の間に届いた経路は捨てられ、次の移動でも出ない', async ({ page }) => {
  await gotoMoving(page)
  await setTestState(page, { mode: 'AT_PANEL', state: 'IDLE_P' })
  await expect(pathEl(page)).toHaveCount(0)
  await setPlan(page, PATH_B) // 中断の直後に遅れて届いた計算結果の代役
  await expect(pathEl(page)).toHaveCount(0)
  await setTestState(page, { mode: 'PANEL_NAV', state: 'NAV' })
  await expect(pathEl(page)).toHaveCount(0)
  await expect(destEl(page)).toHaveCount(0)
})

test('経路線: 非常停止を挟んで PANEL_NAV/PAUSE に戻っても経路は残る', async ({ page }) => {
  await gotoMoving(page)
  const before = await pointsOf(page)
  await setTestState(page, { mode: 'ESTOP', state: 'NONE' })
  await setTestState(page, { mode: 'PANEL_NAV', state: 'PAUSE' })
  await expect(pathEl(page)).toBeVisible()
  await expect(destEl(page)).toBeVisible()
  expect(await pointsOf(page)).toBe(before)
})

test('経路線: 呼び寄せ（SUMMON）は NAV で出て、位置指定（POINT）・退避待ち（WAIT_CLEAR）で消える', async ({ page }) => {
  await gotoMoving(page, { mode: 'SUMMON', state: 'NAV' })
  await expect(pathEl(page)).toBeVisible()
  await setTestState(page, { mode: 'SUMMON', state: 'WAIT_CLEAR' })
  await expect(pathEl(page)).toHaveCount(0)
})

test('経路線: 右列の「残り」「行き先名」は移動中は出続ける', async ({ page }) => {
  await goto21(page, NAV_ST, { plannedPath: [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 4 }] })
  await expect(page.locator('[data-testid="s21-where-remain"]')).toHaveText('残り 7.0 m')
})

test('右列 ①: 経路があれば「残り」の距離が出る', async ({ page }) => {
  await goto21(page, { mode: 'PANEL_NAV', state: 'NAV' }, {
    plannedPath: [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 4 }],
  })
  await expect(page.locator('[data-testid="s21-where-remain"]')).toHaveText('残り 7.0 m')
})

// SG-C8: 退避待ちのバーは、ノードが出す remaining_sec の最初の値を全体とする。
for (const total of [30, 60]) {
  test(`退避待ち: バーの全体はノードの残り時間の初回値（${total}s）から取る`, async ({ page }) => {
    await goto21(page, { mode: 'SUMMON', state: 'WAIT_CLEAR' }, { waitClear: { distance_m: 0.4, remaining_sec: total, satisfied: false, verdict: 'WAITING' } })
    await expect(page.locator('[data-testid="s21-clear-box"]')).toBeVisible()
    await setTestWaitClear(page, { distance_m: 0.4, remaining_sec: total / 2, satisfied: false, verdict: 'WAITING' })
    const w = async () => page.locator('[data-testid="s21-clear-bar"] i').evaluate((el) => el.style.width)
    await expect.poll(w).toBe('50%')
  })
}

test('退避待ち: 見失い中は距離を「—」にする', async ({ page }) => {
  await goto21(page, { mode: 'SUMMON', state: 'WAIT_CLEAR' }, { waitClear: { distance_m: 0.4, remaining_sec: 20, satisfied: false, verdict: 'NOT_CLEAR' } })
  await expect(page.locator('[data-testid="s21-clear-dist"]')).toHaveText('0.4 m')
  await setTestWaitClear(page, { distance_m: -1, remaining_sec: 19, satisfied: false, verdict: 'NOT_CLEAR' })
  await expect(page.locator('[data-testid="s21-clear-dist"]')).toHaveText('—')
})

test('MAP-COSTMAP: 非表示設定では seed しても costmap を描かない', async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem('th.costmapVisible', '0')
  })
  await goto21(page, IDLE, {
    routeMap: ROUTE_MAP,
    openVenueMap: { success: true, message: '' },
    costmap: COSTMAP,
  })
  await unlockOnsiteVenueMap(page)
  await setTestState(page, { mode: 'PANEL_NAV', state: 'NAV' })
  await page.evaluate((x) => window.__thSetTestPlannedPath(x), [{ x: -0.5, y: -0.5 }, { x: 0.5, y: 0.5 }, { x: 1, y: 1 }])
  await expect(page.locator('[data-testid="s21-map-raster"]')).toBeVisible()
  await expect(page.locator('[data-testid="s21-map-costmap"]')).toHaveCount(0)
  await expect(page.locator('[data-testid="s21-map-path"]')).toBeVisible()
})

// data-pos: 状態を変えても右列のボタンの位置は動かない（§3.3）。
test('data-pos: 状態を変えても右列のボタンの位置が動かない', async ({ page }) => {
  await goto21(page, IDLE, { openVenueMap: { success: true, message: '' } })
  await unlockOnsiteVenueMap(page)
  const ids = ['s21-finish', 'stop-run-toggle-stop', 'stop-run-toggle-run', 's21-manual', 's21-abort', 's21-dest-home', 's21-dest-next-panel', 's21-dest-summon-here', 's21-measure', 's21-camera-open']
  // ヘッダの札の高さは状態で変わる（本文ごと下がりうる）ので、位置は
  // 終了ボタン基準の相対位置で比べる（右列内部での並びが動かないこと）。
  const rel = async () => {
    const out = {}
    const base = await page.locator('[data-testid="s21-finish"]').boundingBox()
    for (const id of ids) {
      const b = await page.locator(`[data-testid="${id}"]`).boundingBox()
      out[id] = { x: b.x - base.x, y: b.y - base.y, width: b.width, height: b.height }
    }
    return out
  }
  const before = await rel()
  const samePlace = (a, b) => Math.abs(a.x - b.x) <= 2 && Math.abs(a.y - b.y) <= 2 && Math.abs(a.width - b.width) <= 2 && Math.abs(a.height - b.height) <= 2
  await setTestState(page, { mode: 'PANEL_NAV', state: 'NAV' })
  const afterNav = await rel()
  for (const id of ids) {
    expect(samePlace(afterNav[id], before[id]), `${id} の位置が動いている`).toBe(true)
  }
  await setTestState(page, { mode: 'PANEL_NAV', state: 'PAUSE' })
  const afterPause = await rel()
  for (const id of ids) {
    expect(samePlace(afterPause[id], before[id]), `${id} の位置が動いている`).toBe(true)
  }
})

test('ヘッダの札: IDLE_H は記号でなく「待機中」を出し、表に無い状態は札を出さない（Spec-webui §8）', async ({ page }) => {
  await goto21(page, { mode: 'AT_HOME', state: 'IDLE_H' })
  const pill = page.locator('#modePill')
  await expect(pill).toHaveText('待機中')
  await expect(pill).toHaveAttribute('data-tone', 'neutral')

  await setTestState(page, { mode: 'AT_HOME', state: 'NO_SUCH_STATE' })
  await expect(page.locator('#modePill')).toHaveCount(0)
})

test('右列 ①: 行き先を特定できないまま NAV でも「呼び寄せの位置」でなく向かっている盤の名を出す', async ({ page }) => {
  // ui.goto を送っていない（行き先の特定が無い）。経路の終端（86,88）に最も近い盤は p1（盤 A-1）。
  await goto21(page, { mode: 'PANEL_NAV', state: 'NAV' }, {
    plannedPath: [{ x: 0, y: 0 }, { x: 86, y: 88 }],
  })
  await expect(page.locator('[data-testid="s21-where"]')).toContainText('盤 A-1 へ')
  await expect(page.locator('[data-testid="s21-where"]')).not.toContainText('呼び寄せの位置')
})

test('#77 一時停止中（PANEL_NAV/PAUSE）も行き先の盤を出す', async ({ page }) => {
  await goto21(page, { mode: 'PANEL_NAV', state: 'PAUSE' }, {
    plannedPath: [{ x: 0, y: 0 }, { x: 86, y: 88 }],
  })
  await expect(page.locator('[data-testid="s21-where"]')).toContainText('盤 A-1 へ')
  await expect(page.locator('[data-testid="s21-where"]')).not.toContainText('行き先を選んでください')
})

test('#77 一時停止中（HOME_NAV/PAUSE）で行き先のピンを引けないときは待機場所を出す', async ({ page }) => {
  await goto21(page, { mode: 'HOME_NAV', state: 'PAUSE' })
  await expect(page.locator('[data-testid="s21-where"]')).toHaveText('待機場所')
})

test('#77 一時停止中（PANEL_NAV/PAUSE）で行き先のピンを引けないときは空にする', async ({ page }) => {
  await goto21(page, { mode: 'PANEL_NAV', state: 'PAUSE' })
  await expect(page.locator('[data-testid="s21-where"]')).toHaveText('')
})

test('ボタンに矢印・四角の印は付かない（アイコンは例外だけ。§3.3.7）', async ({ page }) => {
  await goto21(page, IDLE)
  const ops = page.locator('[data-testid="s21-dest-home"], [data-testid="s21-dest-next-panel"], [data-testid="s21-dest-summon-here"], [data-testid="s21-measure"], [data-testid="s21-camera-open"], [data-testid="s21-abort"]')
  await expect(ops.locator('svg')).toHaveCount(0)
  await expect(page.locator('[data-testid="s21-dest-summon-here"]')).toContainText('呼び寄せ')
})

test('会場地図を開くまで行き先は押せず、理由と置き直し方が出る。失敗したら次にすることを言う', async ({ page }) => {
  await goto21(page, { mode: 'AT_HOME', state: 'IDLE_H' }, {
    openVenueMap: { success: false, message: 'localization モード切替失敗' },
  })
  await page.evaluate(() => window.__thSetTestMapSession({ slot: 'VENUE', mode: 'MAPPING' }))
  await expect(page.locator('[data-testid="s21-map-gate-how"]')).toContainText('「手動」')
  for (const id of ['s21-dest-next-panel', 's21-dest-home']) await expectUnpressable(page.locator(`[data-testid="${id}"]`))
  await expect(page.locator('[data-testid="s21-dest-next-panel"]')).not.toHaveClass(/go-paint/)
  await page.locator('[data-testid="s21-dest-home"]').click({ force: true })
  await expect(page.locator('[data-testid="reason-s21-dest-home"]')).toContainText('会場地図を開いてから')
  expect((await triggers(page)).filter((c) => c.trigger === 'ui.goto')).toHaveLength(0)
  await unlockOnsiteVenueMap(page)
  await expect(page.locator('[data-testid="s21-open-venue-msg"]')).toContainText('「もう一度」を押してください')
  await expect(page.locator('[data-testid="s21-open-venue-detail"]')).toHaveText('localization モード切替失敗')
})

// #68: 行き先が無い待機（AT_HOME）の右列 ① の見出しは機体の位置で選ぶ。
test('#68: AT_HOME/IDLE_H の見出しは待機場所の上で「待機場所」、離れると「途中で止まっています」', async ({ page }) => {
  await goto21(page, { mode: 'AT_HOME', state: 'IDLE_H' }, { pose: { x: 70, y: 190, yaw: 0, frame: 'map' } })
  const where = page.locator('[data-testid="s21-where"]')
  await expect(where).toHaveText('待機場所')
  await page.evaluate(() => window.__thSetTestRoutePose({ x: 0, y: 0, yaw: 0, frame: 'map' }))
  await expect(where).toHaveText('途中で止まっています')
})

test('#68: AT_HOME/WORKING でも同じ判定（待機場所の上→離れる）', async ({ page }) => {
  await goto21(page, { mode: 'AT_HOME', state: 'WORKING' }, { pose: { x: 70, y: 190, yaw: 0, frame: 'map' } })
  const where = page.locator('[data-testid="s21-where"]')
  await expect(where).toHaveText('待機場所')
  await page.evaluate(() => window.__thSetTestRoutePose({ x: 0, y: 0, yaw: 0, frame: 'map' }))
  await expect(where).toHaveText('途中で止まっています')
})
