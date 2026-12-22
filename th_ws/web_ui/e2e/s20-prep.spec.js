// WP-UI-06: S-20 試験準備の操作が本当に th_state へ届くこと（送ったものを数えられる
// __thTriggerCalls ／ __thOnsiteServiceCalls で検証）。過去に「ボタンが在るのに
// onClick 空」を出したため、全ての操作ボタンで trigger/service の記録を確認する。
// th_state は無いので PREP/MAPPING を addInitScript で直接注入し、REGISTER への
// 遷移は __thSetTestState で再現する（Server 側 FSM を起動しない）。
import { test, expect } from '@playwright/test'
import {
  gotoScreen, gotoScreenWithOnsite, onsiteServiceCalls,
  setTestState, setTestPersonTargets, setTestOnsitePins, unlockOnsiteMap, stdTriggerCalls, stdSetBoolCalls, setTestMappingActive,
  stubServices,
} from './helpers.js'
import { canvasToWorld, onsiteMapTransform, unrotateViewPoint } from '../src/mapGeometry.js'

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
// 地図の上で実際に押せるピン（ROUTE_MAP の範囲内）。実ピン（PINS）は 86m 等の
// 大きな座標で、実地図の倍率では画面外に飛ぶため、クリックする試験はこれを使う。
const CLICK_PINS = [
  pin('p1', '盤 A-1', 'PANEL', -0.5, 0.5, 92),
  pin('p2', '盤 A-2', 'PANEL', 0.5, 0.5, 91),
  pin('p3', '待機場所', 'HOME', -0.5, -0.5, 274),
]

const TARGETS = {
  candidates: [{ x: 1.2, y: 0.4 }, { x: -0.8, y: 0.6 }],
  selected_index: 0,
  confidence: 0.87,
  is_lost: false,
  lost_reason: '',
}

const PREP = { mode: 'PREP', state: 'MAPPING', tracker_enabled: true }

// 最小 OccupancyGrid: 4×4, res 0.5, origin (-1,-1) → world x/y ∈ [-1,1]。
// 0 自由 / 100 占有 / -1 未知（RoutePreview e2e と同じ形）。
const ROUTE_MAP = {
  info: {
    resolution: 0.5,
    width: 4,
    height: 4,
    // quatToYaw() は x/y も参照する（無回転の単位クォータニオン）。x/y を省くと
    // NaN になり、pin/toPx が NaN 座標になる（従来のテストは raster の可視性しか
    // 見ていなかったため気づかれなかった。MAPTAP の非等倍回帰テストで判明）。
    origin: { position: { x: -1, y: -1 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
  },
  data: [0, 100, -1, 0, 100, 0, 0, -1, -1, 0, 100, 0, 0, -1, 100, 0],
}

async function triggers(page) {
  return page.evaluate(() => window.__thTriggerCalls ?? [])
}

test('S-20 表示とタイトル', async ({ page }) => {
  await gotoScreenWithOnsite(
    page, 'S20', PREP,
    { pins: PINS, targets: TARGETS, pose: { x: 0, y: 0, yaw: 0 }, mappingActive: true },
  )
  await page.locator('#s20').waitFor()
  await expect(page.locator('#s20 [data-testid="s20-finish"]')).toBeVisible()
  // brief-onsite-ux2 F-6: 地図タブは「地図作成開始」を押すまで OnsiteMap を
  // マウントしない。押した後にピン 3 個とロボットマーカーが出る。
  await unlockOnsiteMap(page)
  await expect(page.locator('[data-testid="s20-map-pin-p1"]')).toBeVisible()
  await expect(page.locator('[data-testid="s20-map-pin-p3"]')).toBeVisible()
  await expect(page.locator('[data-testid="s20-map-robot"]')).toBeVisible()
})

// ヘッダの上段（青い帯）の画面名称は白（モックアップのヘッダ）。#app の文字が
// 濃くなった（2df1c494）あと、青の帯の上で画面名称が濃く読めなくなるのを防ぐ。
test('ヘッダの画面名称は青い帯の上で白', async ({ page }) => {
  await gotoScreenWithOnsite(
    page, 'S20', PREP,
    { pins: PINS, targets: TARGETS, pose: { x: 0, y: 0, yaw: 0 }, mappingActive: true },
  )
  await page.locator('#screenName').waitFor()
  await expect(page.locator('#screenName')).toHaveText('試験準備')
  const color = await page.locator('#screenName').evaluate((el) => getComputedStyle(el).color)
  expect(color).toBe('rgb(255, 255, 255)')
  // プロジェクト名（高見舎プロジェクト）は白。上の小さな「MIRS2602-」は帯に馴染む薄い青
  // （D106: モックアップ .theme-light .hdr .brand small{color:#cfdcf0} に合わせた。2026-11-28）
  await expect(page.locator('.proj')).toHaveCount(1)
  const projColor = await page.locator('.proj').evaluate((el) => getComputedStyle(el).color)
  expect(projColor).toBe('rgb(255, 255, 255)')
  const projSmall = await page.locator('.proj small').evaluate((el) => getComputedStyle(el).color)
  expect(projSmall).toBe('rgb(207, 220, 240)')
})

// MAP-1: 追従対象者（/person/status、base_link 相対）を地図上に表示する。
// is_lost:false のときだけ baseToWorld() で map 座標に変換して出す。
test('MAP-1: 追従対象者は is_lost:false のときだけ地図に出る', async ({ page }) => {
  await gotoScreenWithOnsite(
    page, 'S20', PREP,
    {
      pins: PINS, targets: TARGETS, pose: { x: 0, y: 0, yaw: 0 }, mappingActive: true,
      personStatus: { position: { x: 1, y: 0, z: 0 }, confidence: 0.9, is_lost: false, lost_reason: '' },
    },
  )
  await page.locator('#s20').waitFor()
  await unlockOnsiteMap(page)
  await expect(page.locator('[data-testid="s20-map-person"]')).toBeVisible()

  // is_lost:true に切り替えるとマーカーは消える。
  await page.evaluate(() => {
    window.__thSetTestPersonStatus({
      position: { x: 1, y: 0, z: 0 }, confidence: 0, is_lost: true, lost_reason: 'DETECTION_LOST',
    })
  })
  await expect(page.locator('[data-testid="s20-map-person"]')).toBeHidden()
})

test('終了は ui.finish が 1 回だけ送られる', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', PREP, { mappingActive: true, pins: PINS, targets: TARGETS })
  await page.locator('#s20').waitFor()
  await page.locator('[data-testid="s20-finish"]').click()
  const finish = (await triggers(page)).filter((c) => c.trigger === 'ui.finish')
  expect(finish, '終了が ui.finish を送っていない').toHaveLength(1)
})

test('待機場所/配電盤の登録は ui.register の kind を送る', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', PREP, { mappingActive: true, pins: PINS, targets: TARGETS })
  await page.locator('#s20').waitFor()
  await page.locator('[data-testid="s20-method-person"]').click() // D115: 入ったときは「いまの姿勢で」なので人の位置でを選ぶ

  await page.locator('[data-testid="s20-reg-home"]').click()
  let reg = (await triggers(page)).filter((c) => c.trigger === 'ui.register')
  expect(reg, '待機場所の登録が ui.register を送っていない').toHaveLength(1)
  expect(reg[0].argJson.kind).toBe('HOME')

  await page.locator('[data-testid="s20-reg-panel"]').click()
  reg = (await triggers(page)).filter((c) => c.trigger === 'ui.register')
  expect(reg, '配電盤の登録が ui.register を送っていない').toHaveLength(2)
  expect(reg[1].argJson.kind).toBe('PANEL')
})

test('2 点指示ウィザードは REGISTER のときだけ出て、index 1→2 で /onsite/two_point を呼ぶ', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', PREP, { mappingActive: true,
    pins: PINS, targets: TARGETS,
    twoPoint: { accepted: true, reject_reason_key: null, yaw: 0 }, // Step1->2 のスタブ
  })
  await page.locator('#s20').waitFor()
  await page.locator('[data-testid="s20-method-person"]').click() // D115: 入ったときは「いまの姿勢で」なので人の位置でを選ぶ
  await expect(page.locator('[data-testid="s20-wizard"]')).not.toBeVisible()

  // 配電盤を選んでから REGISTER へ（purpose が PANEL になることを見る）。
  await page.locator('[data-testid="s20-reg-panel"]').click()
  await setTestState(page, { state: 'REGISTER' })
  await expect(page.locator('[data-testid="s20-wizard"]')).toBeVisible()

  await page.locator('[data-testid="s20-wiz-press"]').click()
  let calls = await onsiteServiceCalls(page)
  expect(calls).toHaveLength(1)
  expect(calls[0].service).toBe('/onsite/two_point')
  expect(calls[0].request).toMatchObject({ purpose: 'PANEL', index: 1 })

  // Step 2 / 2 に進む（スタブが accepted なので）。purpose は保持される。
  await expect(page.locator('[data-testid="s20-wiz-press"]')).toBeVisible()
  await page.evaluate(() => { window.__thTestTwoPoint = { accepted: true, reject_reason_key: null, yaw: Math.PI / 2 } })
  await page.locator('[data-testid="s20-wiz-press"]').click()
  calls = await onsiteServiceCalls(page)
  expect(calls).toHaveLength(2)
  expect(calls[1].request).toMatchObject({ purpose: 'PANEL', index: 2 })
  // Step 2 受理で向き表示（yaw=90°）。
  await expect(page.locator('[data-testid="s20-wiz-done"]')).toHaveText('向き 90°')
})

// SM-3.1.2-147（D110）: 登録の途中の「やめる」は ui.cancel を送る（機体が MAPPING へ戻し、
// 途中の 1 点目を捨てる）。1 点目を記録したあと（Step 2）でも押せる。
test('登録の途中の「やめる」は ui.cancel を 1 回送る', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', PREP, { mappingActive: true,
    pins: PINS, targets: TARGETS,
    twoPoint: { accepted: true, reject_reason_key: null, yaw: 0 },
  })
  await page.locator('#s20').waitFor()
  await expect(page.locator('[data-testid="s20-wiz-cancel"]')).toHaveCount(0)
  await page.locator('[data-testid="s20-reg-home"]').click()
  await setTestState(page, { state: 'REGISTER' })
  await page.locator('[data-testid="s20-wiz-press"]').click()   // 1 点目を記録 → Step 2
  const cancel = page.locator('[data-testid="s20-wiz-cancel"]')
  await expect(cancel).toBeEnabled()
  await expect(cancel).toHaveText('やめる')
  await cancel.click()
  const sent = (await triggers(page)).filter((c) => c.trigger === 'ui.cancel')
  expect(sent, '「やめる」が ui.cancel を送っていない').toHaveLength(1)
  // 機体が MAPPING に戻すと帯は登録の方式に戻り、次の登録は Step 1 から始まる。
  await setTestState(page, { state: 'MAPPING' })
  await expect(page.locator('[data-testid="s20-wizard"]')).toHaveCount(0)
  await setTestState(page, { state: 'REGISTER' })
  await expect(page.locator('[data-testid="s20-wizard"] .stp')).toHaveText('待機場所 1/2')
})

test('2 点指示が拒否されたら理由を表示して Step を進めない', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', PREP, { mappingActive: true,
    pins: PINS, targets: TARGETS,
    twoPoint: { accepted: false, reject_reason_key: 'tracker_lost' },
  })
  await page.locator('#s20').waitFor()
  await page.locator('[data-testid="s20-reg-home"]').click()
  await setTestState(page, { state: 'REGISTER' })
  await page.locator('[data-testid="s20-wiz-press"]').click()
  await expect(page.locator('[data-testid="s20-wiz-err"]')).toHaveText('対象を見失っています')
  await expect(page.locator('[data-testid="s20-wiz-press"]')).toBeVisible()
})

// WS-9AB: 壁近接警告。②押下で pin_registrar が /onsite/pin_warning を立て、
// two_point の応答は accepted:true + reject_reason_key:'pin_close_to_wall'。
// ウィザードは「done」にならず、3 択ダイアログが出て /onsite/resolve_pin を呼ぶ。
test('WS-9AB: 壁に近すぎる警告で 3 択が出て /onsite/resolve_pin を呼ぶ', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', PREP, { mappingActive: true,
    pins: PINS, targets: TARGETS,
    twoPoint: { accepted: true, reject_reason_key: 'pin_close_to_wall', yaw: 0 },
    resolvePin: { success: true, message: 'ok' },
  })
  await page.locator('#s20').waitFor()
  // pinWarning は未着火（active:false）の状態で登録を開始できることを確認する
  // （WS-9AC: 未解決の警告があるときだけ入口ボタンを無効化するので、開始時点では
  // 押せて良い）。
  await page.locator('[data-testid="s20-reg-panel"]').click()
  await setTestState(page, { state: 'REGISTER' })
  // ② 押下（Step2）相当で /onsite/pin_warning が立つのを模す。
  await page.evaluate(() => {
    window.__thSetTestPinWarning({
      active: true, kind: 'PANEL', nearest_m: 0.22, min_m: 0.35,
      retreat_x: 3.0, retreat_y: -3.3, retreat_yaw: -1.8,
    })
  })
  // 警告ダイアログが出てウィザードは隠れる
  await expect(page.locator('[data-testid="s20-pinwarn"]')).toBeVisible()
  await expect(page.locator('[data-testid="s20-wizard"]')).not.toBeVisible()
  await expect(page.locator('[data-testid="s20-wiz-done"]')).not.toBeVisible()

  await page.locator('[data-testid="s20-pinwarn-retreat"]').click()
  const calls = await onsiteServiceCalls(page)
  const r = calls.find((c) => c.service === '/onsite/resolve_pin')
  expect(r, 'resolve_pin が呼ばれていない').toBeTruthy()
  expect(r.request).toMatchObject({ action: 'retreat' })
})

// brief-onsite-register-fix REG-1: two_point_too_close の実機連発の核心。
// 拒否理由が i18n に無いと生キーが丸見えになり「なぜ失敗するか」が伝わらない。
// 日本語（生キーでない）が出ることと、理由があれば Step が進まないことを固定する。
// #74: retreat_ok===false では「壁から離して登録」と点線ピンを出さず案内を出す。
// 「このまま登録」「やめる」は残り、押せば resolve_pin が送られる。
test('#74: retreat_ok:false では離して登録も点線も無く案内が出る', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', PREP, {
    mappingActive: true, pins: CLICK_PINS, targets: TARGETS,
    resolvePin: { success: true, message: 'ok' },
  })
  await page.locator('#s20').waitFor()
  await unlockOnsiteMap(page)
  await page.evaluate(() => {
    window.__thSetTestPinWarning({
      active: true, kind: 'PANEL', nearest_m: 0.22, min_m: 0.45,
      retreat_x: 0.2, retreat_y: 0.5, retreat_yaw: 1.57, retreat_ok: false,
    })
  })
  const band = page.locator('[data-testid="s20-pinwarn"]')
  await expect(band).toBeVisible()
  await expect(band).toContainText('この向きでは、下がっても壁から離れません。「やめる」を押して、向きか位置を変えて登録し直してください')
  await expect(page.locator('[data-testid="s20-pinwarn-retreat"]')).toHaveCount(0)
  await expect(page.locator('[data-testid="s20-map-preview"]')).toHaveCount(0)
  const bandBox = await page.locator('[data-testid="s20-register-band"]').boundingBox()
  const msgBox = await band.locator('.s20-pinwarn-msg').boundingBox()
  expect(msgBox.y >= bandBox.y && msgBox.y + msgBox.height <= bandBox.y + bandBox.height + 1,
    '案内の文が帯からはみ出している').toBe(true)
  // 縦長でも帯（高さは変えない）の中に収まる
  await page.setViewportSize({ width: 800, height: 1280 })
  await page.waitForTimeout(300)
  const bandBoxP = await page.locator('[data-testid="s20-register-band"]').boundingBox()
  const msgBoxP = await band.locator('.s20-pinwarn-msg').boundingBox()
  expect(msgBoxP.y >= bandBoxP.y && msgBoxP.y + msgBoxP.height <= bandBoxP.y + bandBoxP.height + 1,
    '縦長で案内の文が帯からはみ出している').toBe(true)
  await expect(page.locator('[data-testid="s20-pinwarn-place"]')).toBeEnabled()
  await expect(page.locator('[data-testid="s20-pinwarn-cancel"]')).toBeEnabled()
  await page.locator('[data-testid="s20-pinwarn-place"]').click()
  const calls = await onsiteServiceCalls(page)
  const r = calls.find((c) => c.service === '/onsite/resolve_pin')
  expect(r, 'place が resolve_pin を送っていない').toBeTruthy()
  expect(r.request).toMatchObject({ action: 'place' })
})

// #74: retreat_ok===true と項目なし（古い機体）では従来どおりボタンと点線が出る。
test('#74: retreat_ok:true と項目なしでは「離して登録」と点線ピンを出す', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', PREP, {
    mappingActive: true, pins: CLICK_PINS, targets: TARGETS,
    resolvePin: { success: true, message: 'ok' },
  })
  await page.locator('#s20').waitFor()
  await unlockOnsiteMap(page)
  await page.evaluate(() => {
    window.__thSetTestPinWarning({
      active: true, kind: 'PANEL', nearest_m: 0.22, min_m: 0.45,
      retreat_x: 0.2, retreat_y: 0.5, retreat_yaw: 1.57, retreat_ok: true,
    })
  })
  await expect(page.locator('[data-testid="s20-pinwarn-retreat"]')).toBeVisible()
  await expect(page.locator('[data-testid="s20-map-preview"]')).toBeVisible()
  await page.evaluate(() => {
    window.__thSetTestPinWarning({
      active: true, kind: 'PANEL', nearest_m: 0.22, min_m: 0.45,
      retreat_x: 0.2, retreat_y: 0.5, retreat_yaw: 1.57,
    })
  })
  await expect(page.locator('[data-testid="s20-pinwarn-retreat"]')).toBeVisible()
  await expect(page.locator('[data-testid="s20-map-preview"]')).toBeVisible()
})

test('REG-1: two_point_too_close 拒否で日本語の理由が出る（生キーでない）', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', PREP, { mappingActive: true,
    pins: PINS, targets: TARGETS,
    twoPoint: { accepted: false, reject_reason_key: 'two_point_too_close' },
  })
  await page.locator('#s20').waitFor()
  await page.locator('[data-testid="s20-reg-home"]').click()
  await setTestState(page, { state: 'REGISTER' })
  await page.locator('[data-testid="s20-wiz-press"]').click()
  const err = page.locator('[data-testid="s20-wiz-err"]')
  await expect(err).toBeVisible()
  await expect(err).not.toHaveText('two_point_too_close')
  await expect(err).toContainText('一歩進んで')
  // Step 2 へ進まず、押し直しを促すボタンが残る。
  await expect(page.locator('[data-testid="s20-wiz-press"]')).toBeVisible()
})

// brief-onsite-register-fix REG-1: 同じ文言だと「2 回目も同じ場所で押せばよい」と
// 誤解され、一歩進むことを知らされないまま拒否され続ける。Step1/Step2 で
// 表示文言が変わることを固定する。
test('REG-1: 2 点指示の Step1 と Step2 で表示文言が変わる', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', PREP, { mappingActive: true,
    pins: PINS, targets: TARGETS,
    twoPoint: { accepted: true, reject_reason_key: null, yaw: 0 },
  })
  await page.locator('#s20').waitFor()
  await page.locator('[data-testid="s20-reg-home"]').click()
  await setTestState(page, { state: 'REGISTER' })
  await expect(page.locator('[data-testid="s20-wizard"]')).toBeVisible()
  const step1 = await page.locator('[data-testid="s20-wizard"] .mut').textContent()
  await expect(page.locator('[data-testid="s20-wiz-press"]')).toBeVisible()
  await page.locator('[data-testid="s20-wiz-press"]').click()
  const step2 = await page.locator('[data-testid="s20-wizard"] .mut').textContent()
  expect(step1, 'Step1 の文言を確認できなかった').toBeTruthy()
  expect(step2, 'Step2 の文言を確認できなかった').toBeTruthy()
  expect(step1, 'Step1/Step2 の文言が同じ（誤解の元）').not.toBe(step2)
  await expect(page.locator('[data-testid="s20-wiz-press"]')).toBeVisible()
})

// #70: 登録中の表示（s20-where-doing）は種類で出し分ける（3 方式とも）。
test('#70: 配電盤の登録中は方式によらず「配電盤を登録」と出る', async ({ page }) => {
  const where = page.locator('[data-testid="s20-where-doing"]')
  // 人の位置: 配電盤を押して REGISTER になったら配電盤を登録（待機場所ではない）
  await gotoScreenWithOnsite(page, 'S20', PREP, { mappingActive: true, pins: PINS, targets: TARGETS })
  await page.locator('#s20').waitFor()
  await page.locator('[data-testid="s20-reg-panel"]').click()
  await setTestState(page, { state: 'REGISTER' })
  await expect(where).toHaveText('配電盤を登録')
  // 地図タップ: 方式を切り替えて配電盤を押すとタップ中も同じ表示
  await setTestState(page, { state: 'MAPPING' })
  await page.locator('[data-testid="s20-method-tap"]').click()
  await page.locator('[data-testid="s20-reg-panel"]').click()
  await expect(where).toHaveText('配電盤を登録')
  // いまの姿勢: 呼び出し中（保留スタブ）も同じ表示で、終わると消える
  await page.evaluate(() => {
    window.__thTestRegisterPinHere = () => new Promise((resolve) => { window.__thResolveRegisterPinHere = resolve })
  })
  await setTestState(page, { state: 'MAPPING' })
  // タップ方式を抜ける（帯の「やめる」）
  await page.locator('[data-testid="s20-tapmode-cancel"]').click().catch(() => {})
  await page.locator('[data-testid="s20-method-pose"]').click()
  await page.locator('[data-testid="s20-reg-panel"]').click()
  await expect(where).toHaveText('配電盤を登録')
  await page.evaluate(() => window.__thResolveRegisterPinHere({ success: true, pin: {}, message: '登録しました' }))
  await expect(where).not.toHaveText('配電盤を登録')
})

test('#70: 待機場所の登録中は「待機場所を登録」と出る（人の位置）', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', PREP, { mappingActive: true, pins: PINS, targets: TARGETS })
  await page.locator('#s20').waitFor()
  await page.locator('[data-testid="s20-reg-home"]').click()
  await setTestState(page, { state: 'REGISTER' })
  await expect(page.locator('[data-testid="s20-where-doing"]')).toHaveText('待機場所を登録')
})

// brief-onsite-register-fix REG-2: 機体姿勢での登録。「いまの姿勢で待機場所を
// 登録」を押すと /onsite/register_pin に {kind:'HOME', method:'ROBOT_POSE'} が
// 飛び、成功スタブで成功メッセージ、失敗スタブで生キーでない日本語が出る。
test('REG-2: 機体姿勢で登録（HOME）は registerPin{method:ROBOT_POSE} を呼ぶ', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', PREP, { mappingActive: true, pins: PINS, targets: TARGETS })
  await page.locator('#s20').waitFor()

  // 成功スタブ（call 時に読むので click 前に設定）。
  await page.evaluate(() => {
    window.__thTestRegisterPinHere = { success: true, pin: {}, message: '機体の現在姿勢で登録しました' }
  })
  // 画面の作り直し: 方式の切り替えで「いまの姿勢で」を選ぶ（別ボタンは無い）。
  await page.locator('[data-testid="s20-method-pose"]').click()
  await page.locator('[data-testid="s20-reg-home"]').click()
  const calls = await onsiteServiceCalls(page)
  const reg = calls.find((c) => c.service === '/onsite/register_pin')
  expect(reg, '「いまの姿勢で待機場所を登録」が /onsite/register_pin を呼んでいない').toBeTruthy()
  expect(reg.request).toMatchObject({ kind: 'HOME', method: 'ROBOT_POSE' })
  await expect(page.locator('[data-testid="s20-reg-here-msg"]')).toHaveText('機体の現在姿勢で登録しました')

  // 失敗スタブ: message が空でも日本語（nil ではなく OK 相当の空を避ける）。
  await page.evaluate(() => {
    window.__thTestRegisterPinHere = { success: true, pin: {}, message: '' }
  })
  await page.locator('[data-testid="s20-reg-home"]').click()
  await expect(page.locator('[data-testid="s20-reg-here-msg"]')).toContainText('待機場所')
})

// Spec-webui §3.10「登録の結果」: 成功は 3 秒で消え、失敗・警告は自動で消えない。
// page.clock は install 後も実時間で進むので、pauseAt で止めてから runFor で進める。
const MSG = '[data-testid="s20-reg-here-msg"]'
async function pauseClock(page) {
  const t0 = new Date('2030-01-01T00:00:00Z')
  await page.clock.install({ time: t0 })
  await page.clock.pauseAt(new Date(t0.getTime() + 1000))
}
async function openPose(page, stub) {
  await gotoScreenWithOnsite(page, 'S20', PREP, { mappingActive: true, pins: PINS, targets: TARGETS })
  await page.locator('#s20').waitFor()
  await page.evaluate((r) => { window.__thTestRegisterPinHere = r }, stub)
  await pauseClock(page)
  await page.locator('[data-testid="s20-method-pose"]').click()
}
const OK_STUB = { success: true, pin: {}, message: '機体の現在姿勢で登録しました' }
const NG_STUB = { success: false, pin: {}, message: '自己位置（地図座標）が取得できません' }

test('H1-6: いまの姿勢の成功表示は 3 秒で消える（2.9 秒は見えている）', async ({ page }) => {
  await openPose(page, OK_STUB)
  await page.locator('[data-testid="s20-reg-home"]').click()
  await expect(page.locator(MSG)).toBeVisible()
  await page.clock.runFor(2900)
  await expect(page.locator(MSG)).toBeVisible()
  await page.clock.runFor(200)
  await expect(page.locator(MSG)).toHaveCount(0)
})

test('H1-6: 地図タップの成功表示も 3 秒で消える', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', PREP, {
    pins: PINS, targets: TARGETS, pose: { x: 0, y: 0, yaw: 0 }, routeMap: ROUTE_MAP, mappingActive: true,
  })
  await page.locator('#s20').waitFor()
  await unlockOnsiteMap(page)
  await page.evaluate(() => {
    window.__thTestRegisterPinMapTap = { success: true, pin: {}, message: '地図タップで登録しました' }
  })
  await pauseClock(page)
  await page.locator('[data-testid="s20-method-tap"]').click()
  await page.locator('[data-testid="s20-reg-panel"]').click()
  const box = await page.locator('[data-testid="s20-map"]').boundingBox()
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.4)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.4, { steps: 5 })
  await page.mouse.up()
  await page.locator('[data-testid="s20-maptap-confirm"]').click()
  await expect(page.locator(MSG)).toHaveText('地図タップで登録しました')
  await page.clock.runFor(2900)
  await expect(page.locator(MSG)).toBeVisible()
  await page.clock.runFor(200)
  await expect(page.locator(MSG)).toHaveCount(0)
})

test('H1-6: 続けて登録した 2 回目の知らせは前のタイマーで早く消えない', async ({ page }) => {
  await openPose(page, OK_STUB)
  await page.locator('[data-testid="s20-reg-home"]').click()
  await expect(page.locator(MSG)).toBeVisible()
  await page.clock.runFor(2000)
  await page.locator('[data-testid="s20-reg-panel"]').click()
  await expect(page.locator(MSG)).toBeVisible()
  await page.clock.runFor(2000) // 1 回目からは 4 秒、2 回目からは 2 秒
  await expect(page.locator(MSG)).toBeVisible()
  await page.clock.runFor(1100)
  await expect(page.locator(MSG)).toHaveCount(0)
})

test('H1-6: 失敗の表示は 30 秒以上たっても残り、閉じるボタンで消える', async ({ page }) => {
  await openPose(page, NG_STUB)
  await page.locator('[data-testid="s20-reg-home"]').click()
  await expect(page.locator(MSG)).toHaveText('自己位置（地図座標）が取得できません')
  await page.clock.runFor(35000)
  await expect(page.locator(MSG)).toBeVisible()
  await page.locator('[data-testid="s20-reg-here-msg-close"]').click()
  await expect(page.locator(MSG)).toHaveCount(0)
})

test('H1-6: 失敗の表示は次の登録の開始（人の位置で）で消える', async ({ page }) => {
  await openPose(page, NG_STUB)
  await page.locator('[data-testid="s20-reg-home"]').click()
  await expect(page.locator(MSG)).toBeVisible()
  await page.locator('[data-testid="s20-method-person"]').click()
  await page.locator('[data-testid="s20-reg-home"]').click()
  await expect(page.locator(MSG)).toHaveCount(0)
})

test('H1-6: 失敗の表示は次の登録の開始（地図をタップして）でも消える', async ({ page }) => {
  await openPose(page, NG_STUB)
  await page.locator('[data-testid="s20-reg-home"]').click()
  await expect(page.locator(MSG)).toBeVisible()
  await page.locator('[data-testid="s20-method-tap"]').click()
  await page.locator('[data-testid="s20-reg-home"]').click()
  await expect(page.locator(MSG)).toHaveCount(0)
})

test('H1-6: 失敗で機体の message が空でも日本語の既定文言が出て、残る', async ({ page }) => {
  await openPose(page, { success: false, pin: {}, message: '' })
  await page.locator('[data-testid="s20-reg-home"]').click()
  await expect(page.locator(MSG)).toHaveText('登録できませんでした')
  await page.clock.runFor(35000)
  await expect(page.locator(MSG)).toHaveText('登録できませんでした')
})

test('H1-6: 登録の成功表示は閉じるボタンでも消せる', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', PREP, { mappingActive: true, pins: PINS, targets: TARGETS })
  await page.locator('#s20').waitFor()
  await page.evaluate(() => {
    window.__thTestRegisterPinHere = { success: true, pin: {}, message: '機体の現在姿勢で登録しました' }
  })
  await page.locator('[data-testid="s20-method-pose"]').click()
  await page.locator('[data-testid="s20-reg-home"]').click()
  await expect(page.locator('[data-testid="s20-reg-here-msg"]')).toBeVisible()
  await page.locator('[data-testid="s20-reg-here-msg-close"]').click()
  await expect(page.locator('[data-testid="s20-reg-here-msg"]')).toHaveCount(0)
})

test('REG-2: 機体姿勢で登録（PANEL）と失敗時の日本語表示', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', PREP, { mappingActive: true, pins: PINS, targets: TARGETS })
  await page.locator('#s20').waitFor()

  await page.evaluate(() => {
    window.__thTestRegisterPinHere = { success: true, pin: {}, message: '' }
  })
  await page.locator('[data-testid="s20-method-pose"]').click()
  await page.locator('[data-testid="s20-reg-panel"]').click()
  const calls = await onsiteServiceCalls(page)
  const reg = calls.find((c) => c.service === '/onsite/register_pin')
  expect(reg).toBeTruthy()
  expect(reg.request).toMatchObject({ kind: 'PANEL', method: 'ROBOT_POSE' })
  await expect(page.locator('[data-testid="s20-reg-here-msg"]')).toContainText('配電盤')

  // 失敗（TF 無し等）: message をそのまま出す。生キーでないことを確認。
  await page.evaluate(() => {
    window.__thTestRegisterPinHere = { success: false, pin: {}, message: '自己位置（地図座標）が取得できません' }
  })
  await page.locator('[data-testid="s20-reg-panel"]').click()
  const msg = page.locator('[data-testid="s20-reg-here-msg"]')
  await expect(msg).toBeVisible()
  await expect(msg).toHaveClass(/(^|\s)err(\s|$)/)
  await expect(msg).toHaveText('自己位置（地図座標）が取得できません')
})

// WS-9AC(2026-09-11): ROBOT_POSE は FSM を経由しないので state は MAPPING の
// まま（REGISTER にならない）。以前は 3 択ダイアログが isRegister（state===
// REGISTER）でも囲っていたため、この経路では絶対に表示できなかった。
test('WS-9AC: いまの姿勢で登録が壁に近いと state=MAPPING のままでも 3 択が出る', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', PREP, { mappingActive: true, pins: PINS, targets: TARGETS })
  await page.locator('#s20').waitFor()

  await page.evaluate(() => {
    window.__thTestRegisterPinHere = {
      success: false,
      message: '壁から 0.28m しかありません。このまま登録 / 離して登録 / やめる を選んでください',
    }
  })
  await page.locator('[data-testid="s20-method-pose"]').click()
  await page.locator('[data-testid="s20-reg-panel"]').click()
  // MAPPING のまま。/onsite/pin_warning の topic 更新を模す。
  await page.evaluate(() => {
    window.__thSetTestPinWarning({
      active: true, kind: 'PANEL', nearest_m: 0.28, min_m: 0.45,
      retreat_x: 3.0, retreat_y: -3.3, retreat_yaw: -1.8,
    })
  })
  await expect(page.locator('[data-testid="s20-pinwarn"]')).toBeVisible()
  // 警告の帯は登録の帯に重ねて出る（地図の大きさを変えない。D62）。登録ボタンは隠れる。
  await expect(page.locator('[data-testid="s20-reg-panel"]')).toHaveCount(0)
})

// 2026-09-09 レビューで確認: ROBOT_POSE は _place_pin_effect() を直接呼ぶため、
// 2 点指示ウィザードの受付状態（_accepting/_p1/_yaw）を横から上書きして壊してしまう。
// ウィザードが開いている（isRegister）間はボタンを無効化して、この衝突を防ぐ。
test('REG-2: 2点指示ウィザードが開いている間は登録の帯が手順に置き換わる', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', PREP, { mappingActive: true,
    pins: PINS, targets: TARGETS,
    twoPoint: { accepted: true, reject_reason_key: null, yaw: 0 },
  })
  await page.locator('#s20').waitFor()
  await page.locator('[data-testid="s20-method-pose"]').click()
  await expect(page.locator('[data-testid="s20-reg-home"]')).toBeEnabled()

  await page.locator('[data-testid="s20-method-person"]').click()
  await page.locator('[data-testid="s20-reg-home"]').click()
  await setTestState(page, { state: 'REGISTER' })
  await expect(page.locator('[data-testid="s20-wizard"]')).toBeVisible()

  // 手順の帯は登録の帯に重ねて出る。方式の切り替えと登録ボタンは隠れる。
  await expect(page.locator('[data-testid="s20-reg-home"]')).toHaveCount(0)
  await expect(page.locator('[data-testid="s20-method-pose"]')).toHaveCount(0)
})

test('停止│走行は予約で押せない見た目（走行も停止も送らない）。保存は ui.save を送る', async ({ page }) => {
  await gotoScreenWithOnsite(
    page, 'S20', PREP,
    { pins: PINS, targets: TARGETS, pose: { x: 0, y: 0, yaw: 0 }, mappingActive: true },
  )
  await page.locator('#s20').waitFor()

  // 画面の作り直し（Spec-webui §3.3.2）: 試験準備の停止│走行は予約。
  // 待機場所へ戻る途中（RETURN）だけ「停止する」が押せる。ここは MAPPING なので
  // 両方とも押せない見た目で、理由も予約であることを示す。
  const stop = page.locator('[data-testid="s20-stop-run-stop"]')
  const run = page.locator('[data-testid="s20-stop-run-run"]')
  await expect(stop).toBeDisabled()
  await expect(run).toBeDisabled()
  // 予約の説明は押したときだけ理由として出す（§3.3.3。下に文を出すと ③④ が上下した）
  await expect(page.locator('[data-testid="s20-stop-run-run-reason"]')).toHaveCount(0)
  await page.locator('[data-testid="s20-stop-run-run-why"]').click()
  await expect(page.locator('[data-testid="s20-stop-run-run-reason"]')).toContainText('予約')

  // 保存（右列 ③）は ui.save を送る。押しても方式は抜けない。
  await page.locator('[data-testid="s20-save"]').click()
  const t = await triggers(page)
  expect(t.some((c) => c.trigger === 'ui.save'), '保存が ui.save を送っていない').toBe(true)
  expect(t.some((c) => c.trigger === 'ui.stop' || c.trigger === 'ui.run'),
    '予約の停止│走行が何か送った').toBe(false)

  // 対象選択レーダーは地図の右上に重なる（対象選択タブは無い）。人の位置でを選ぶ。
  await page.locator('[data-testid="s20-method-person"]').click() // D115: 入ったときは「いまの姿勢で」なので人の位置でを選ぶ
  // 対象選択レーダーは地図の右上に重なる（対象選択タブは無い）。
  await expect(page.locator('[data-testid="radar-cand-0"]')).toBeVisible()
  await page.locator('[data-testid="radar-cand-1"]').click()
  const sel = (await triggers(page)).find((c) => c.trigger === 'ui.select_target')
  expect(sel, 'レーダーのタップが ui.select_target を送っていない').toBeTruthy()
  expect(sel.argJson).toMatchObject({ index: 1 })
})

test('レーダーの空表示と見失い表示', async ({ page }) => {
  // 画面の作り直し: レーダーは地図の上に常に出る（タブは無い）。地図作成中を seed する。
  await gotoScreenWithOnsite(page, 'S20', PREP, { pins: PINS, targets: TARGETS, mappingActive: true })
  await page.locator('#s20').waitFor()
  await page.locator('[data-testid="s20-method-person"]').click() // D115: 入ったときは「いまの姿勢で」なので人の位置でを選ぶ

  await setTestPersonTargets(page, { candidates: [], selected_index: -1, confidence: 0, is_lost: false, lost_reason: '' })
  await expect(page.locator('[data-testid="radar-empty"]')).toBeVisible()

  // 2026-09-08 実機修正: 候補が居る間は isLost でも候補を隠さずタップ可能にする
  // （人物追跡ライブラリは見失うと自動で再取得しないため、選び直す手段を必ず残す）。
  // 候補 0 件 + isLost のときだけ「見失っています」の全面表示。
  await setTestPersonTargets(page, { ...TARGETS, is_lost: true, lost_reason: 'tracker_lost' })
  await expect(page.locator('[data-testid="radar-lost-reselect"]')).toBeVisible()
  await expect(page.locator('[data-testid="radar-cand-0"]')).toBeVisible()
  await expect(page.locator('[data-testid="radar-lost"]')).toHaveCount(0)

  await setTestPersonTargets(page, { candidates: [], selected_index: -1, confidence: 0, is_lost: true, lost_reason: 'tracker_lost' })
  await expect(page.locator('[data-testid="radar-lost"]')).toBeVisible()
})

// 2026-09-08 実機で確認: 対象を見失った後に再選択できないと復帰不能になる
// （multiple_sensor_person_tracking は明示選択でしか再取得しない設計）。
test('見失った状態でも候補をタップして選び直せる', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', PREP, { pins: PINS, targets: { ...TARGETS, is_lost: true }, mappingActive: true })
  await page.locator('#s20').waitFor()
  await page.locator('[data-testid="s20-method-person"]').click() // D115: 入ったときは「いまの姿勢で」なので人の位置でを選ぶ

  await expect(page.locator('[data-testid="radar-lost-reselect"]')).toBeVisible()
  await expect(page.locator('[data-testid="radar-cand-1"]')).toBeVisible()

  await page.locator('[data-testid="radar-cand-1"]').click()
  const sel = (await triggers(page)).find((c) => c.trigger === 'ui.select_target')
  expect(sel, '見失い中のタップが ui.select_target を送っていない').toBeTruthy()
  expect(sel.argJson).toMatchObject({ index: 1 })
})

test('待機場所のピンが無ければ 1 ボタンで戻すは非活性、あれば ui.return_home', async ({ page }) => {
  // HOME ピン無し → 非活性（右列 ③ はタブ無しで常に出る）。
  await gotoScreenWithOnsite(page, 'S20', PREP, { mappingActive: true,
    pins: [pin('p1', '盤 A-1', 'PANEL', 86, 88, 92)], targets: TARGETS,
  })
  await page.locator('#s20').waitFor()
  await expect(page.locator('[data-testid="s20-return-home"]')).toBeDisabled()

  // HOME ピン有り → クリックで ui.return_home。
  await setTestOnsitePins(page, PINS)
  await page.locator('[data-testid="s20-return-home"]').click()
  const back = (await triggers(page)).find((c) => c.trigger === 'ui.return_home')
  expect(back, '待機場所に戻すが ui.return_home を送っていない').toBeTruthy()
})

test('ピンの吹き出しの編集（改名）と削除は /onsite/edit_pin を呼ぶ', async ({ page }) => {
  // 地図の実データ（routeMap）を seed するとピンが画面内に入る。
  await gotoScreenWithOnsite(page, 'S20', PREP, { pins: CLICK_PINS, targets: TARGETS, routeMap: ROUTE_MAP, mappingActive: true })
  await page.locator('#s20').waitFor()

  // ピンを押すと吹き出しが出て、ピン名と向きが出ること（ピン一覧タブは無い）。
  await page.locator('[data-testid="s20-map-pin-p1"]').click()
  await expect(page.locator('[data-testid="s20-pin-balloon"]')).toBeVisible()
  await expect(page.locator('[data-testid="s20-pin-name-p1"]')).toHaveText('盤 A-1')

  // 改名。
  await expect(page.locator('[data-testid="s20-pin-edit-name"]')).toHaveValue('盤 A-1')
  await page.locator('[data-testid="s20-pin-edit-name"]').fill('盤 A-1改')
  await page.locator('[data-testid="s20-pin-rename"]').click()
  const calls = await onsiteServiceCalls(page)
  const rename = calls.find((c) => c.service === '/onsite/edit_pin')
  expect(rename, '改名が /onsite/edit_pin を呼んでいない').toBeTruthy()
  expect(rename.request).toMatchObject({ id: 'p1', new_name: '盤 A-1改', is_delete: false })

  // 削除（SG-C12: 二段階アーム。1 回目は何も送らず、2 回目で送る）。
  await page.locator('[data-testid="s20-map-pin-p1"]').click()
  const delBtn = page.locator('[data-testid="s20-pin-delete"] button')
  await delBtn.click()
  expect((await onsiteServiceCalls(page)).some((c) => c.request?.is_delete === true),
    '1 回押しただけで削除が送られた（アームになっていない）').toBe(false)
  await expect(delBtn).toHaveText('本当に削除する')
  await delBtn.click()
  const del = (await onsiteServiceCalls(page)).find(
    (c) => c.service === '/onsite/edit_pin' && c.request.is_delete === true)
  expect(del, '削除が is_delete:true の /onsite/edit_pin を呼んでいない').toBeTruthy()
  expect(del.request.id).toBe('p1')
})

// 画面の作り直し: ピン一覧タブは無い。右列 ① の件数で 0 件が分かる。
test('ピンが 0 件なら右列に「ピン 0 件」が出る', async ({ page }) => {
  await gotoScreen(page, 'S20', PREP)
  await page.locator('#s20').waitFor()
  await expect(page.locator('[data-testid="s20-pin-count"]')).toContainText('ピン 0 件')
})

// brief-onsite-fix C.5: 実地図（/route/map_view）が届いていれば占有格子ラスタが
// 地図タブに描かれ、ピン（map フレーム）/ ロボット（map フレーム）と重なる。
test('地図シードありで s20-map-raster が描かれピンが地図座標に載る', async ({ page }) => {
  await gotoScreenWithOnsite(
    page, 'S20', PREP,
    {
      pins: PINS, targets: TARGETS, pose: { x: 0, y: 0, yaw: 0 }, routeMap: ROUTE_MAP,
      mappingActive: true,
    },
  )
  await page.locator('#s20').waitFor()
  await unlockOnsiteMap(page)
  // ラスタ描画は canvas→dataURL なので /route/map_view 受信後に非同期で出る。
  await expect(page.locator('[data-testid="s20-map-raster"]')).toBeVisible()
  await expect(page.locator('[data-testid="s20-map-pin-p1"]')).toBeVisible()
  await expect(page.locator('[data-testid="s20-map-robot"]')).toBeVisible()
})

// 自律移動が終わったら経路線を消す（Spec-webui §6.1）。PREP の「待機場所へ」（RETURN）は
// 移動中なので出し、他の状態（EDIT など）では消える。
test('経路線: PREP/RETURN で経路と行き先の輪が見え、PREP/EDIT で消え、戻っても前の経路は出ない', async ({ page }) => {
  const PATH_A = [{ x: -0.5, y: -0.5 }, { x: 0.5, y: 0.5 }, { x: 1, y: 1 }]
  const PATH_B = [{ x: 0.5, y: -0.5 }, { x: -0.5, y: 0.5 }]
  await gotoScreenWithOnsite(
    page, 'S20', { mode: 'PREP', state: 'RETURN', tracker_enabled: true },
    {
      pins: PINS, targets: TARGETS, pose: { x: 0, y: 0, yaw: 0 }, routeMap: ROUTE_MAP,
      mappingActive: true, plannedPath: PATH_A,
    },
  )
  await page.locator('#s20').waitFor()
  await unlockOnsiteMap(page)
  const path = page.locator('[data-testid="s20-map-path"]')
  const dest = page.locator('[data-testid="s20-map-dest"]')
  await expect(page.locator('[data-testid="s20-map-raster"]')).toBeVisible()
  await expect(path).toBeVisible()
  await expect(dest).toBeVisible()
  await setTestState(page, { mode: 'PREP', state: 'PAUSE' })
  await expect(path).toHaveCount(1)
  await setTestState(page, { mode: 'PREP', state: 'EDIT' })
  await expect(path).toHaveCount(0)
  await expect(dest).toHaveCount(0)
  await setTestState(page, { mode: 'PREP', state: 'RETURN' })
  await expect(path).toHaveCount(0)
  await page.evaluate((x) => window.__thSetTestPlannedPath(x), PATH_B)
  await expect(path).toBeVisible()
  expect((await path.getAttribute('points')).trim().split(' ')).toHaveLength(PATH_B.length)
})

test('地図シードなしならラスタは描かれない（モックアップ部屋も描かない。F-4）', async ({ page }) => {
  await gotoScreenWithOnsite(
    page, 'S20', PREP,
    { pins: PINS, targets: TARGETS, pose: { x: 0, y: 0, yaw: 0 }, mappingActive: true },
  )
  await page.locator('#s20').waitFor()
  await unlockOnsiteMap(page)
  await expect(page.locator('[data-testid="s20-map-raster"]')).not.toBeVisible()
  await expect(page.locator('[data-testid="s20-map-robot"]')).toBeVisible()
})

// brief-onsite-ux2 F-6: 押す前は地図タブに OnsiteMap がマウントされない
// （地図作成開始ボタンと案内文だけ）。押すと現れる。
test('F-6: 地図作成中でなければ入口カードが出て、「地図作成を開始」を押すと地図が現れる', async ({ page }) => {
  // 画面の作り直し: 入口かどうかは機体の状態（地図作成中か）から導く（A-9）。
  // mappingActive===false なら入口カード。押すと set_mapping で開始して地図が出る。
  await gotoScreenWithOnsite(
    page, 'S20', PREP,
    { pins: [], targets: TARGETS, pose: { x: 0, y: 0, yaw: 0 }, mappingActive: false },
  )
  await page.locator('#s20').waitFor()
  await expect(page.locator('[data-testid="s20-map"]')).toHaveCount(0)
  await expect(page.locator('[data-testid="s20-map-gate-msg"]')).toBeVisible()
  const startBtn = page.locator('[data-testid="s20-map-gate-start"]')
  await expect(startBtn).toBeEnabled()
  await expect(startBtn).toContainText('地図作成を開始')
  await startBtn.click()
  await expect(page.locator('[data-testid="s20-map"]')).toBeVisible()
})

// brief-onsite-ux2 F-6: mappingActive が不明（null）の間はボタンを非活性にし、
// race で稼働中の地図作成を誤って止めないようにする。
test('F-6: mappingActive 不明の間は「地図作成開始」が非活性', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', PREP, { pins: PINS, targets: TARGETS })
  await page.locator('#s20').waitFor()
  await expect(page.locator('[data-testid="s20-map-gate-start"]')).toBeDisabled()
  // fix-37: null のときは押せず set_mapping も 0 回。
  expect(await stdSetBoolCalls(page)).toEqual([])
})

// 画面の作り直し: mappingActive===true（起動時から動いている通常ケース）は
// 入口カードが出ずに地図が直接出る。押す経路が無いので set_mapping /
// toggle_mapping は呼ばれない（fix-37 で直すのは「入口が出ていて true の
// ときに押す」場合で、下の fix-37 の試験が縛る）。
test('F-6: mappingActive===true なら入口カードが出ず地図が直接出る（押す経路が無く何も呼ばない）', async ({ page }) => {
  await gotoScreenWithOnsite(
    page, 'S20', PREP,
    { pins: PINS, targets: TARGETS, mappingActive: true },
  )
  await page.locator('#s20').waitFor()
  await expect(page.locator('[data-testid="s20-map"]')).toBeVisible()
  await expect(page.locator('[data-testid="s20-map-gate-start"]')).toHaveCount(0)
  const calls = await stdTriggerCalls(page)
  expect(calls.some((c) => c.service === '/slam_control/toggle_mapping'),
    'toggle_mapping は使わない（押下が重なると反転する。A-11）').toBe(false)
  expect(await stdSetBoolCalls(page),
    'mappingActive===true なのに set_mapping を呼んだ').toEqual([])
})

// H1-2: 入口カードは押すまで出し続ける。入口を出した状態で mapping_active を
// 揺らしても（再送・順番入れ替え）カードが消えないこと。機体が本当に地図作成
// （別の状態から MAPPING へ）に入ったときだけ消える。
test('H1-2: 入口を出した状態で mapping_active を揺らしてもカードが残る。MAPPING に入ったら消える', async ({ page }) => {
  await gotoScreenWithOnsite(
    page, 'S20', PREP,
    { pins: PINS, targets: TARGETS, mappingActive: false },
  )
  await page.locator('#s20').waitFor()
  const gate = page.locator('[data-testid="s20-map-gate-start"]')
  await expect(gate).toBeVisible()
  // 再送（同じ値）・順番入れ替え（true を送って false に戻す）でも残る。
  await setTestMappingActive(page, false)
  await expect(gate).toBeVisible()
  await setTestMappingActive(page, true)
  await page.waitForTimeout(300)
  await expect(gate).toBeVisible()
  await expect(page.locator('[data-testid="s20-map"]')).toHaveCount(0)
  await setTestMappingActive(page, false)
  await expect(gate).toBeVisible()
  // 機体が本当に地図作成に入った（REGISTER から MAPPING へ）ら消える。
  await setTestState(page, { state: 'REGISTER' })
  await setTestMappingActive(page, true)
  await setTestState(page, { state: 'MAPPING' })
  await expect(page.locator('[data-testid="s20-map"]')).toBeVisible()
  await expect(gate).toHaveCount(0)
})

// mappingActive===false なら set_mapping(true) を呼んでから表示を解禁する。
test('F-6: mappingActive===false なら toggle_mapping を呼んでから表示を解禁', async ({ page }) => {
  await gotoScreenWithOnsite(
    page, 'S20', PREP,
    // pins が無い＝「地図作成を開始」。pins があるときは「続きから再開」で resume を呼ぶ。
    { pins: [], targets: TARGETS, mappingActive: false },
  )
  await page.locator('#s20').waitFor()
  await page.locator('[data-testid="s20-map-gate-start"]').click()
  await expect(page.locator('[data-testid="s20-map"]')).toBeVisible()
  const calls = await stdTriggerCalls(page)
  expect(calls.some((c) => c.service === '/slam_control/toggle_mapping'),
    'toggle_mapping は使わない（A-11）').toBe(false)
  // A-11: 冪等な set_mapping{data:true} で開始する（トグルは重なると停止へ反転する）。
  expect(await stdSetBoolCalls(page)).toEqual([{ service: '/slam_control/set_mapping', data: true }])
})

// fix-37 (#37): 入口が出たあと mappingActive が true になっても（ラッチで入口が
// 残る。地図作成が起動時から動いている通常ケース）押せば set_mapping{data:true}
// をちょうど 1 回呼んで地図を開く。false のときだけ呼んでいた旧挙動では、機体側が
// 未保存（dirty）を立てず、終了しても保存の確認が出なかった。
test('fix-37: 入口で mappingActive===true でも押すと set_mapping が 1 回呼ばれて地図が開く', async ({ page }) => {
  await gotoScreenWithOnsite(
    page, 'S20', PREP,
    { pins: [], targets: TARGETS, mappingActive: false },
  )
  await page.locator('#s20').waitFor()
  const gate = page.locator('[data-testid="s20-map-gate-start"]')
  await expect(gate).toBeVisible()
  await setTestMappingActive(page, true)
  await page.waitForTimeout(300)
  await expect(gate).toBeVisible()
  await expect(page.locator('[data-testid="s20-map"]')).toHaveCount(0)
  await gate.click()
  await expect(page.locator('[data-testid="s20-map"]')).toBeVisible()
  expect(await stdSetBoolCalls(page)).toEqual([{ service: '/slam_control/set_mapping', data: true }])
})

// fix-37 (#37): mappingActive===true で set_mapping が失敗したら、入口のまま
// 理由（と「もう一度」）が出て地図は開かない。呼ばれたのはちょうど 1 回。
test('fix-37: mappingActive===true で set_mapping が失敗したら入口のまま理由が出る', async ({ page }) => {
  await gotoScreenWithOnsite(
    page, 'S20', PREP,
    { pins: [], targets: TARGETS, mappingActive: false },
  )
  await page.locator('#s20').waitFor()
  const gate = page.locator('[data-testid="s20-map-gate-start"]')
  await expect(gate).toBeVisible()
  await setTestMappingActive(page, true)
  await expect(gate).toBeVisible()
  await page.evaluate(() => {
    window.__thTestServices = { '/slam_control/set_mapping': { success: false, message: '機体側が忙しい' } }
  })
  await gate.click()
  await expect(page.locator('[data-testid="s20-map-gate-err"]')).toBeVisible()
  await expect(page.locator('[data-testid="s20-map-gate-err"]')).toContainText('機体側が忙しい')
  await expect(page.locator('[data-testid="s20-map-gate-retry"]')).toBeVisible()
  await expect(gate).toBeVisible()
  await expect(page.locator('[data-testid="s20-map"]')).toHaveCount(0)
  expect(await stdSetBoolCalls(page)).toEqual([{ service: '/slam_control/set_mapping', data: true }])
})

// fix-37 (#38): 入口で非常停止（ESTOP）→ 解除して PREP/MAPPING に戻っても
// 入口のまま。押していないのに地図作成中の画面にならない。入口が出ている間は
// mappingActive が true になっていてもラッチで入口が残っている状態を再現する。
test('fix-37: 入口で ESTOP → PREP/MAPPING に戻っても入口のまま', async ({ page }) => {
  await gotoScreenWithOnsite(
    page, 'S20', PREP,
    { pins: [], targets: TARGETS, mappingActive: false },
  )
  await page.locator('#s20').waitFor()
  const gate = page.locator('[data-testid="s20-map-gate-start"]')
  await expect(gate).toBeVisible()
  await setTestMappingActive(page, true)
  await page.waitForTimeout(300)
  await expect(gate).toBeVisible()
  await setTestState(page, { mode: 'ESTOP', state: 'NONE' })
  await setTestState(page, { mode: 'PREP', state: 'MAPPING' })
  await expect(gate).toBeVisible()
  await expect(page.locator('[data-testid="s20-map"]')).toHaveCount(0)
})

// fix-37 (#38): CARRY（手押し）でも同じ。ESTOP とは別の条件なので別々に縛る。
test('fix-37: 入口で CARRY → PREP/MAPPING に戻っても入口のまま', async ({ page }) => {
  await gotoScreenWithOnsite(
    page, 'S20', PREP,
    { pins: [], targets: TARGETS, mappingActive: false },
  )
  await page.locator('#s20').waitFor()
  const gate = page.locator('[data-testid="s20-map-gate-start"]')
  await expect(gate).toBeVisible()
  await setTestMappingActive(page, true)
  await page.waitForTimeout(300)
  await expect(gate).toBeVisible()
  await setTestState(page, { mode: 'CARRY', state: 'NONE' })
  await setTestState(page, { mode: 'PREP', state: 'MAPPING' })
  await expect(gate).toBeVisible()
  await expect(page.locator('[data-testid="s20-map"]')).toHaveCount(0)
})

// fix-37 (#38): 地図を開いたあとの ESTOP → 復帰では地図のまま（入口に戻らない）。
test('fix-37: 地図を開いたあとの ESTOP → 復帰では地図のまま', async ({ page }) => {
  await gotoScreenWithOnsite(
    page, 'S20', PREP,
    { pins: [], targets: TARGETS, mappingActive: false },
  )
  await page.locator('#s20').waitFor()
  await page.locator('[data-testid="s20-map-gate-start"]').click()
  await expect(page.locator('[data-testid="s20-map"]')).toBeVisible()
  await setTestState(page, { mode: 'ESTOP', state: 'NONE' })
  await setTestState(page, { mode: 'PREP', state: 'MAPPING' })
  await expect(page.locator('[data-testid="s20-map"]')).toBeVisible()
  await expect(page.locator('[data-testid="s20-map-gate-start"]')).toHaveCount(0)
})

// WS-9Y: 前回セッションのピンが残っていれば入口カードに「新しい試験日として開始」を出す。
// 画面の作り直し: 入口カードは地図作成中でないときにだけ出る（mappingActive===false）。
test('WS-9Y: ピンが残っていれば入口カードにリセット案内が出る', async ({ page }) => {
  await gotoScreenWithOnsite(
    page, 'S20', PREP,
    { pins: PINS, targets: TARGETS, mappingActive: false },
  )
  await page.locator('#s20').waitFor()
  await expect(page.locator('[data-testid="s20-reset-venue"]')).toBeVisible()
  await expect(page.locator('[data-testid="s20-map-gate-start"]')).toContainText('続きから再開')
})

test('WS-9Y: ピンが 0 件ならリセット案内は出ない', async ({ page }) => {
  await gotoScreenWithOnsite(
    page, 'S20', PREP,
    { pins: [], targets: TARGETS, mappingActive: false },
  )
  await page.locator('#s20').waitFor()
  await expect(page.locator('[data-testid="s20-reset-venue"]')).toHaveCount(0)
})

// WS-9Y の核心: ArmedButton は 2 回押さないと発火しない（誤操作防止）。1 回目では
// discard_map / reset_pins のどちらも呼ばれず、2 回目で discard_map → reset_pins
// の順に呼ばれる。
test('WS-9Y: リセットは2回押しで discard_map → reset_pins の順に呼ぶ', async ({ page }) => {
  await stubServices(page, {
    '/slam_control/discard_map': { success: true, message: '' },
    '/onsite/reset_pins': { success: true, message: '' },
  })
  await gotoScreenWithOnsite(
    page, 'S20', PREP,
    { pins: PINS, targets: TARGETS, mappingActive: false },
  )
  await page.locator('#s20').waitFor()
  const btn = page.locator('[data-testid="s20-reset-venue"] button')
  await btn.click()
  expect(await stdTriggerCalls(page)).toEqual([])
  await btn.click()
  const calls = await stdTriggerCalls(page)
  expect(calls.map((c) => c.service)).toEqual([
    '/slam_control/discard_map', '/onsite/reset_pins',
  ])
})

// H2-3b: 「新しい試験日として開始」では回した向きを 0° に戻して機体へ送る
// （前の会場の向きを新しい地図に引き継がない。D118 の追補）。
test('H2-3b: 新しい試験日として開始したら回した向きを 0° に戻して機体へ送る', async ({ page }) => {
  await stubServices(page, {
    '/slam_control/discard_map': { success: true, message: '' },
    '/onsite/reset_pins': { success: true, message: '' },
  })
  await gotoScreenWithOnsite(
    page, 'S20', PREP,
    { pins: PINS, targets: TARGETS, mappingActive: false },
  )
  await page.locator('#s20').waitFor()
  const btn = page.locator('[data-testid="s20-reset-venue"] button')
  await btn.click()
  await btn.click()
  await expect.poll(() => page.evaluate(() => window.__thVenueMapRotationPublishes ?? [])).toEqual([0])
})

// H2-3b: 「続きから再開」では回した向きを送らず、保存値のまま保つ。
test('H2-3b: 続きから再開では回した向きを送らない（保存値のまま）', async ({ page }) => {
  await gotoScreenWithOnsite(
    page, 'S20', PREP,
    { pins: PINS, targets: TARGETS, mappingActive: false },
  )
  await page.locator('#s20').waitFor()
  await page.locator('[data-testid="s20-map-gate-start"]').click()
  await expect(page.locator('[data-testid="s20-map"]').first()).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.__thVenueMapRotationPublishes ?? [])).toEqual([])
})

// 失敗時はエラー文言を出し、reset_pins は呼ばない（discard_map の失敗で止まる）。
test('WS-9Y: discard_map が失敗したら reset_pins を呼ばずエラーを出す', async ({ page }) => {
  await stubServices(page, {
    '/slam_control/discard_map': { success: false, message: 'slam_toolbox に接続できません' },
  })
  await gotoScreenWithOnsite(
    page, 'S20', PREP,
    { pins: PINS, targets: TARGETS, mappingActive: false },
  )
  await page.locator('#s20').waitFor()
  const btn = page.locator('[data-testid="s20-reset-venue"] button')
  await btn.click()
  await btn.click()
  await expect(page.locator('[data-testid="s20-reset-err"]')).toBeVisible()
  const calls = await stdTriggerCalls(page)
  expect(calls.map((c) => c.service)).toEqual(['/slam_control/discard_map'])
})

// brief-onsite-fix F-2: レーダーに機体マーク（前方上向き三角＋中心丸）が出る。
// D115 (H1-7): 試験準備に入ったときの登録の方式は「いまの姿勢で」を選んだ状態。
test('D115: 入ったときは登録の方式が「いまの姿勢で」', async ({ page }) => {
  await gotoScreenWithOnsite(
    page, 'S20', PREP,
    { pins: PINS, targets: TARGETS, mappingActive: true },
  )
  await page.locator('#s20').waitFor()
  await expect(page.locator('[data-testid="s20-method-pose"]')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('[data-testid="s20-method-person"]')).toHaveAttribute('aria-pressed', 'false')
  // 入っている間は選び直した方式を保つ。
  await page.locator('[data-testid="s20-method-tap"]').click()
  await expect(page.locator('[data-testid="s20-method-tap"]')).toHaveAttribute('aria-pressed', 'true')
  await page.waitForTimeout(300)
  await expect(page.locator('[data-testid="s20-method-tap"]')).toHaveAttribute('aria-pressed', 'true')
})

// H1-5: 人検出の窓（人の候補を選ぶ窓）は「人の位置で」の登録の間だけ出す。
test('H1-5: 方式が「いまの姿勢で」「地図をタップして」のとき人検出の窓は出ない', async ({ page }) => {
  await gotoScreenWithOnsite(
    page, 'S20', PREP,
    { pins: PINS, targets: TARGETS, mappingActive: true },
  )
  await page.locator('#s20').waitFor()
  // 入ったときは「いまの姿勢で」（D115）なので窓は出ていない。
  await expect(page.getByTestId('radar')).toHaveCount(0)
  await page.locator('[data-testid="s20-method-person"]').click()
  await expect(page.getByTestId('radar')).toBeVisible()
  await page.locator('[data-testid="s20-method-pose"]').click()
  await expect(page.getByTestId('radar')).toHaveCount(0)
  await page.locator('[data-testid="s20-method-tap"]').click()
  await expect(page.getByTestId('radar')).toHaveCount(0)
  await page.locator('[data-testid="s20-method-person"]').click()
  await expect(page.getByTestId('radar')).toBeVisible()
})

// H4-1: レーダーは地図に重ねる（Spec-webui.md §3.10「レーダーを地図の右上に重ねる」）。
// 方式を切り替えても地図の大きさと位置は変わらず（レーダーが出ていてもいなくても）、
// レーダーは地図の bounding box の内側・右上にあり、地図の道具・回すボタンと重ならない。
// 横長・縦長の両方で確かめる。
for (const [name, viewport] of [["横長", { width: 1280, height: 720 }], ["縦長", { width: 768, height: 1024 }]]) {
  test(`H4-1-${name}: 方式を切り替えても地図の大きさ・位置は変わらずレーダーは右上に重なる`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await gotoScreenWithOnsite(
      page, 'S20', PREP,
      { pins: PINS, targets: TARGETS, mappingActive: true },
    )
    await page.locator('#s20').waitFor()
    const map = page.locator('[data-testid="s20-map"]')
    await expect(map).toBeVisible()
    // 入った直後（いまの姿勢で。レーダー無し）の地図の位置と大きさ。
    await expect(page.getByTestId('radar')).toHaveCount(0)
    const before = await map.boundingBox()
    // 「人の位置で」に切り替えるとレーダー（250×250）が出る。
    await page.locator('[data-testid="s20-method-person"]').click()
    const radar = page.locator('[data-testid="radar"]')
    await expect(radar).toBeVisible()
    const after = await map.boundingBox()
    // 地図の大きさと位置は±1pxで変わらない（レーダーの有無で地図を狭めない）。
    expect(Math.abs(after.x - before.x)).toBeLessThanOrEqual(1)
    expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(1)
    expect(Math.abs(after.width - before.width)).toBeLessThanOrEqual(1)
    expect(Math.abs(after.height - before.height)).toBeLessThanOrEqual(1)
    // レーダーは地図の bounding box の内側（右上）にある。
    const rb = await radar.boundingBox()
    expect(rb.x).toBeGreaterThanOrEqual(after.x - 1)
    expect(rb.y).toBeGreaterThanOrEqual(after.y - 1)
    expect(rb.x + rb.width).toBeLessThanOrEqual(after.x + after.width + 1)
    expect(rb.y + rb.height).toBeLessThanOrEqual(after.y + after.height + 1)
    expect(rb.x + rb.width).toBeGreaterThan(after.x + after.width - 40) // 右端に寄っている
    expect(rb.y).toBeLessThan(after.y + 40) // 上端に寄っている
    // 地図の道具（右下）と回すボタン（左上）と重ならない。
    const overlaps = async (a, b) => {
      const inter = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x))
        * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
      return inter > 0
    }
    const tools = page.locator('[data-testid="s20-map-tools"]')
    if (await tools.count()) {
      expect(await overlaps(rb, await tools.boundingBox())).toBe(false)
    }
    const rot = page.locator('[data-testid="s20-map-rotate-left"]')
    if (await rot.count()) {
      expect(await overlaps(rb, await rot.boundingBox())).toBe(false)
    }
  })
}

test('レーダーに機体マーク（radar-heading）が描かれる', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', PREP, { pins: PINS, targets: TARGETS, pose: { x: 0, y: 0, yaw: 0 }, mappingActive: true })
  await page.locator('#s20').waitFor()
  await page.locator('[data-testid="s20-method-person"]').click() // D115: 入ったときは「いまの姿勢で」なので人の位置でを選ぶ
  await expect(page.locator('[data-testid="radar-heading"]')).toBeVisible()
})

// brief-MAPTAP-FRONTEND §2.5: 地図タップ登録（方式C）。「地図タップで配電盤を
// 登録」→ 地図タブへ切り替わり、ドラッグで確定カードが出て、確定で
// /onsite/register_pin{method:MAP_TAP} が飛ぶ。
test('MAPTAP: 地図タップ登録はドラッグ→確定で register_pin{method:MAP_TAP} を呼ぶ', async ({ page }) => {
  await gotoScreenWithOnsite(
    page, 'S20', PREP,
    {
      pins: PINS, targets: TARGETS, pose: { x: 0, y: 0, yaw: 0 }, routeMap: ROUTE_MAP,
      mappingActive: true,
    },
  )
  await page.locator('#s20').waitFor()
  await unlockOnsiteMap(page)
  // ズーム/パン配線のツールバー（全体表示＋縮尺）が出ていること。
  await expect(page.locator('[data-testid="s20-map-reset-view"]')).toBeVisible()
  await expect(page.locator('[data-testid="s20-map-scale"]')).toBeVisible()

  await page.evaluate(() => {
    window.__thTestRegisterPinMapTap = { success: true, pin: {}, message: '地図タップで登録しました' }
  })
  // 画面の作り直し: 方式の切り替えで「地図をタップして」を選ぶ（タブは無い）。
  await page.locator('[data-testid="s20-method-tap"]').click()
  await page.locator('[data-testid="s20-reg-panel"]').click()

  // SVG 内ドラッグ（press→move→release）で確定カードが出る。
  const map = page.locator('[data-testid="s20-map"]')
  const box = await map.boundingBox()
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.4)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.4, { steps: 5 })
  await page.mouse.up()
  await expect(page.locator('[data-testid="s20-maptap-confirm-card"]')).toBeVisible()
  await expect(page.locator('[data-testid="s20-maptap-preview"]')).toContainText('向き')
  await expect(page.locator('[data-testid="s20-map-preview"]')).toBeVisible()

  await page.locator('[data-testid="s20-maptap-confirm"]').click()
  const calls = await onsiteServiceCalls(page)
  const reg = calls[calls.length - 1]
  expect(reg.service).toBe('/onsite/register_pin')
  expect(reg.request.method).toBe('MAP_TAP')
  expect(reg.request.kind).toBe('PANEL')
  for (const k of ['tap1_x', 'tap1_y', 'tap2_x', 'tap2_y']) {
    expect(typeof reg.request[k], `${k} が数値で送られていない`).toBe('number')
  }
  await expect(page.locator('[data-testid="s20-reg-here-msg"]')).toHaveText('地図タップで登録しました')
  // 確定後はカードが消える。
  await expect(page.locator('[data-testid="s20-maptap-confirm-card"]')).toHaveCount(0)
})

// #76: 短いドラッグではドラッグ中と確定前に案内が出て確定できず、地図の上で
// 長くドラッグし直すと送れる。数値の向きだけ直しても判定（ドラッグの長さ）は変わらない。
test('#76 短いドラッグでは確定できず、長くドラッグし直すと送れる', async ({ page }) => {
  await gotoScreenWithOnsite(
    page, 'S20', PREP,
    {
      pins: PINS, targets: TARGETS, pose: { x: 0, y: 0, yaw: 0 }, routeMap: ROUTE_MAP,
      mappingActive: true,
    },
  )
  await page.locator('#s20').waitFor()
  await unlockOnsiteMap(page)
  await page.evaluate(() => {
    window.__thTestRegisterPinMapTap = { success: true, pin: {}, message: '地図タップで登録しました' }
  })
  await page.locator('[data-testid="s20-method-tap"]').click()
  await page.locator('[data-testid="s20-reg-panel"]').click()
  const map = page.locator('[data-testid="s20-map"]')
  const box = await map.boundingBox()
  // 短いドラッグ（ドラッグ中から案内が出る）
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.4)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.3 + 6, box.y + box.height * 0.4, { steps: 3 })
  await expect(page.locator('[data-testid="s20-maptap-short-guide"]'))
    .toContainText('向きを決めるには、もっと長くドラッグしてください')
  // ドラッグ中は通常の案内文と並べず、短い案内だけを出す（#76 差し戻し）
  await expect(page.locator('[data-testid="s20-tapmode"] .msg'))
    .toHaveText('向きを決めるには、もっと長くドラッグしてください')
  // ドラッグの途中（離す前）で長さが下限を超えたら案内が消え、短く戻すとまた出る
  await page.mouse.move(box.x + box.width * 0.65, box.y + box.height * 0.4, { steps: 5 })
  await expect(page.locator('[data-testid="s20-maptap-short-guide"]')).toHaveCount(0)
  await expect(page.locator('[data-testid="s20-tapmode"] .msg'))
    .toContainText('地図を押して、そのまま向けたい方へドラッグしてください')
  await page.mouse.move(box.x + box.width * 0.3 + 6, box.y + box.height * 0.4, { steps: 5 })
  await expect(page.locator('[data-testid="s20-maptap-short-guide"]'))
    .toContainText('向きを決めるには、もっと長くドラッグしてください')
  await page.mouse.up()
  await expect(page.locator('[data-testid="s20-maptap-confirm-card"]')).toBeVisible()
  await expect(page.locator('[data-testid="s20-maptap-short-guide"]'))
    .toContainText('向きを決めるには、もっと長くドラッグしてください')
  // 確定前で短い間は数値の入力欄を出さず、案内の1行だけ（入力欄と重ねない）
  await expect(page.locator('[data-testid="s20-maptap-edit"]')).toHaveCount(0)
  const confirm = page.locator('[data-testid="s20-maptap-confirm"]')
  await expect(confirm).toHaveAttribute('aria-disabled', 'true')
  const before = (await onsiteServiceCalls(page)).length
  await confirm.click({ force: true })
  await expect(page.locator('[data-testid="s20-maptap-confirm-reason"]'))
    .toContainText('向きを決めるには、もっと長くドラッグしてください')
  expect((await onsiteServiceCalls(page)).length).toBe(before)
  // 短いまま離しても地図の上でドラッグし直せる（「やめる」は残っている）
  await expect(page.locator('[data-testid="s20-maptap-cancel"]')).toBeVisible()
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.4)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.65, box.y + box.height * 0.4, { steps: 5 })
  await page.mouse.up()
  await expect(page.locator('[data-testid="s20-maptap-short-guide"]')).toHaveCount(0)
  // 長くドラッグし直したら入力欄に戻る
  await expect(page.locator('[data-testid="s20-maptap-edit"]')).toBeVisible()
  await expect(confirm).not.toHaveAttribute('aria-disabled', 'true')
  // 長いドラッグを離したあと、もう一度短くドラッグしている間も案内だけが出る（入力欄は出ない）
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.4)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.3 + 6, box.y + box.height * 0.4, { steps: 3 })
  await expect(page.locator('[data-testid="s20-maptap-short-guide"]'))
    .toContainText('向きを決めるには、もっと長くドラッグしてください')
  await expect(page.locator('[data-testid="s20-maptap-edit"]')).toHaveCount(0)
  await page.mouse.move(box.x + box.width * 0.65, box.y + box.height * 0.4, { steps: 5 })
  await expect(page.locator('[data-testid="s20-maptap-short-guide"]')).toHaveCount(0)
  await expect(page.locator('[data-testid="s20-maptap-edit"]')).toBeVisible()
  await page.mouse.up()
  await expect(page.locator('[data-testid="s20-maptap-short-guide"]')).toHaveCount(0)
  await expect(page.locator('[data-testid="s20-maptap-edit"]')).toBeVisible()
  await expect(confirm).not.toHaveAttribute('aria-disabled', 'true')
  // 数値の向きだけ直しても判定は変わらない（長い状態の入力欄で確かめる）
  await page.locator('[data-testid="s20-maptap-yaw"]').fill('180')
  await expect(confirm).not.toHaveAttribute('aria-disabled', 'true')
  await confirm.click()
  const calls = await onsiteServiceCalls(page)
  expect(calls.filter((c) => c.service === '/onsite/register_pin')).toHaveLength(1)
})

// #76 差し戻し: 短いドラッグの案内（ドラッグ中・確定前とも）が帯からはみ出さず、
// 帯のボタンと重ならず、切れていないことを両サイズで boundingBox で縛る。
for (const vp of [{ width: 1280, height: 720 }, { width: 800, height: 1280 }]) {
  test(`#76 差し戻し: 短い案内が ${vp.width}x${vp.height} で帯からはみ出さず重ならない`, async ({ page }) => {
    await page.setViewportSize(vp)
    await gotoScreenWithOnsite(
      page, 'S20', PREP,
      {
        pins: PINS, targets: TARGETS, pose: { x: 0, y: 0, yaw: 0 }, routeMap: ROUTE_MAP,
        mappingActive: true,
      },
    )
    await page.locator('#s20').waitFor()
    await unlockOnsiteMap(page)
    await page.locator('[data-testid="s20-method-tap"]').click()
    await page.locator('[data-testid="s20-reg-panel"]').click()
    const map = page.locator('[data-testid="s20-map"]')
    const box = await map.boundingBox()
    const checkGuideInBand = async (rowTestId, buttonTestIds) => {
      const guide = page.locator('[data-testid="s20-maptap-short-guide"]')
      await expect(guide).toBeVisible()
      const g = await guide.boundingBox()
      // .s20-bandrow は display:contents のため自身の枠を持たない。
      // 帯の枠は子要素の矩形の合併範囲で取る。
      const row = await page.locator(`[data-testid="${rowTestId}"]`).evaluate((el) => {
        let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity
        for (const c of el.children) {
          const r = c.getBoundingClientRect()
          x1 = Math.min(x1, r.x); y1 = Math.min(y1, r.y)
          x2 = Math.max(x2, r.right); y2 = Math.max(y2, r.bottom)
        }
        return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 }
      })
      expect(g, '案内の枠').toBeTruthy()
      expect(row.width, '帯の枠の幅').toBeGreaterThan(0)
      expect(row.height, '帯の枠の高さ').toBeGreaterThan(0)
      // 帯（.s20-bandrow）の枠からはみ出さない（1px の丸め許容）
      expect(g.x).toBeGreaterThanOrEqual(row.x - 1)
      expect(g.y).toBeGreaterThanOrEqual(row.y - 1)
      expect(g.x + g.width).toBeLessThanOrEqual(row.x + row.width + 1)
      expect(g.y + g.height).toBeLessThanOrEqual(row.y + row.height + 1)
      // 帯のボタンと重ならない
      for (const tid of buttonTestIds) {
        const b = await page.locator(`[data-testid="${tid}"]`).boundingBox()
        const overlap = !(g.x + g.width <= b.x || b.x + b.width <= g.x
          || g.y + g.height <= b.y || b.y + b.height <= g.y)
        expect(overlap, `案内と ${tid} が重なる`).toBe(false)
      }
      // 切れていない: 帯の実要素（.s20-band）と案内の親で scrollHeight が clientHeight を超えない
      const clipped = await guide.evaluate((el) => {
        const band = el.closest('.s20-band')
        const msg = el.closest('.msg')
        return {
          band: band.scrollHeight - band.clientHeight,
          msg: msg.scrollHeight - msg.clientHeight,
        }
      })
      expect(clipped.band, '帯が縦に切れている').toBeLessThanOrEqual(1)
      expect(clipped.msg, '案内の文が切れている').toBeLessThanOrEqual(1)
    }
    // ドラッグ中（短い間）
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.4)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.3 + 6, box.y + box.height * 0.4, { steps: 3 })
    await checkGuideInBand('s20-tapmode', ['s20-tapmode-cancel'])
    await expect(page.locator('[data-testid="s20-maptap-edit"]')).toHaveCount(0)
    // 確定前（離したあと・短い間）
    await page.mouse.up()
    await checkGuideInBand('s20-maptap-confirm-card', ['s20-maptap-confirm', 's20-maptap-cancel'])
    await expect(page.locator('[data-testid="s20-maptap-edit"]')).toHaveCount(0)
    // 長くドラッグし直すと入力欄に戻る
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.4)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.65, box.y + box.height * 0.4, { steps: 5 })
    await page.mouse.up()
    await expect(page.locator('[data-testid="s20-maptap-short-guide"]')).toHaveCount(0)
    await expect(page.locator('[data-testid="s20-maptap-edit"]')).toBeVisible()
  })
}

// キャンセル経路: カードが消え、新規のサービス呼び出しが増えない。
test('MAPTAP: キャンセルでカードが消えサービスを呼ばない', async ({ page }) => {
  await gotoScreenWithOnsite(
    page, 'S20', PREP,
    {
      pins: PINS, targets: TARGETS, pose: { x: 0, y: 0, yaw: 0 }, routeMap: ROUTE_MAP,
      mappingActive: true,
    },
  )
  await page.locator('#s20').waitFor()
  await unlockOnsiteMap(page)
  await page.evaluate(() => {
    window.__thTestRegisterPinMapTap = { success: true, pin: {}, message: '地図タップで登録しました' }
  })
  await page.locator('[data-testid="s20-method-tap"]').click()
  await page.locator('[data-testid="s20-reg-home"]').click()

  const map = page.locator('[data-testid="s20-map"]')
  const box = await map.boundingBox()
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.6)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.3, { steps: 5 })
  await page.mouse.up()
  await expect(page.locator('[data-testid="s20-maptap-confirm-card"]')).toBeVisible()

  const before = (await onsiteServiceCalls(page)).length
  await page.locator('[data-testid="s20-maptap-cancel"]').click()
  await expect(page.locator('[data-testid="s20-maptap-confirm-card"]')).toHaveCount(0)
  expect(await onsiteServiceCalls(page)).toHaveLength(before)
})

// 実機確認（2026-09-15）: 「地図タップの位置が実際にタップした場所とずれる」の回帰
// テスト。shell/FixedStage.jsx は #app 全体を transform: scale(var(--stage-scale))
// で画面に合わせて拡大する（論理サイズは stageMetrics.js の 1280x720）。既定の
// Playwright ビューポートはちょうど 1280x720 なので --stage-scale=1 になり、
// この問題は再現しない（元のバグが e2e をすり抜けた理由）。ここでは意図的に
// 1024x768（--stage-scale = min(1024/1280, 768/720) = 0.8）にして、非等倍でも
// タップした画面座標が正しい map 座標に変換されることを確認する。
test('MAPTAP: 非等倍の --stage-scale でもタップ位置が正しい map 座標に変換される（実機のタップずれの回帰）', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 })
  await gotoScreenWithOnsite(
    page, 'S20', PREP,
    {
      pins: PINS, targets: TARGETS, pose: { x: 0, y: 0, yaw: 0 }, routeMap: ROUTE_MAP,
      mappingActive: true,
    },
  )
  await page.locator('#s20').waitFor()
  await unlockOnsiteMap(page)
  await page.evaluate(() => {
    window.__thTestRegisterPinMapTap = { success: true, pin: {}, message: 'ok' }
  })
  // 画面の作り直し: 方式の切り替えで「地図をタップして」を選ぶ（タブは無い）。
  await page.locator('[data-testid="s20-method-tap"]').click()
  await page.locator('[data-testid="s20-reg-panel"]').click()

  // OnsiteMap.jsx が実際に使う変換（zoom=1・pan=0 の初期状態）で、選んだ world 座標
  // が SVG の viewBox 上のどこに来るかを求める（本番コードと同じ mapGeometry.js）。
  const worldTap1 = { x: 0.2, y: -0.4 }
  const worldTap2 = { x: 0.7, y: -0.4 }
  const t = onsiteMapTransform(ROUTE_MAP, 340, 250, 24, 22)
  const [vx1, vy1] = t.toPx(worldTap1.x, worldTap1.y)
  const [vx2, vy2] = t.toPx(worldTap2.x, worldTap2.y)

  // viewBox 座標 → 実画面座標。SVG 自身のレターボックス（既定の xMidYMid meet）を
  // 実際の boundingBox（--stage-scale 込みの最終描画矩形）から計算する
  // （OnsiteMap.jsx の clientToViewBox の逆。実際に描画された矩形を使うことで
  // --stage-scale の実際の適用まで検証する）。
  const box = await page.locator('[data-testid="s20-map"]').boundingBox()
  const scale = Math.min(box.width / 340, box.height / 250)
  const drawW = 340 * scale, drawH = 250 * scale
  const offX = box.x + (box.width - drawW) / 2
  const offY = box.y + (box.height - drawH) / 2
  const [sx1, sy1] = [offX + vx1 * scale, offY + vy1 * scale]
  const [sx2, sy2] = [offX + vx2 * scale, offY + vy2 * scale]

  await page.mouse.move(sx1, sy1)
  await page.mouse.down()
  await page.mouse.move(sx2, sy2, { steps: 5 })
  await page.mouse.up()

  await expect(page.locator('[data-testid="s20-maptap-confirm-card"]')).toBeVisible()
  await page.locator('[data-testid="s20-maptap-confirm"]').click()
  const calls = await onsiteServiceCalls(page)
  const reg = calls[calls.length - 1]
  expect(reg.request.method).toBe('MAP_TAP')
  expect(reg.request.tap1_x).toBeCloseTo(worldTap1.x, 1)
  expect(reg.request.tap1_y).toBeCloseTo(worldTap1.y, 1)
  expect(reg.request.tap2_x).toBeCloseTo(worldTap2.x, 1)
  expect(reg.request.tap2_y).toBeCloseTo(worldTap2.y, 1)
})

// H2-2: 地図を 90° 回した状態でも、地図タップ登録の位置と向きは画面で見たとおりに届く。
// 画面の viewBox の 2 点をドラッグしたら、その 2 点を逆回転して canvasToWorld
// した値が tap1/tap2 として届く（回転を戻し忘れると違う world 座標になる）。
test('H2-2: 地図を 90° 回してもタップ登録の位置と向きは見たとおりに届く', async ({ page }) => {
  await gotoScreenWithOnsite(
    page, 'S20', PREP,
    {
      pins: PINS, targets: TARGETS, pose: { x: 0, y: 0, yaw: 0 }, routeMap: ROUTE_MAP,
      mappingActive: true,
    },
  )
  await page.locator('#s20').waitFor()
  await unlockOnsiteMap(page)
  await page.evaluate(() => {
    window.__thTestRegisterPinMapTap = { success: true, pin: {}, message: 'ok' }
  })
  const right = page.locator('[data-testid="s20-map-rotate-right"]')
  for (let i = 0; i < 6; i += 1) await right.click()
  await page.locator('[data-testid="s20-method-tap"]').click()
  await page.locator('[data-testid="s20-reg-panel"]').click()

  const t = onsiteMapTransform(ROUTE_MAP, 340, 250, 24, 22)
  const vb1 = [150, 110], vb2 = [190, 110]
  const exp1 = canvasToWorld(...unrotateViewPoint(vb1[0], vb1[1], 170, 125, 90), ROUTE_MAP.info, t.view)
  const exp2 = canvasToWorld(...unrotateViewPoint(vb2[0], vb2[1], 170, 125, 90), ROUTE_MAP.info, t.view)
  const box = await page.locator('[data-testid="s20-map"]').boundingBox()
  const scale = Math.min(box.width / 340, box.height / 250)
  const drawW = 340 * scale, drawH = 250 * scale
  const offX = box.x + (box.width - drawW) / 2
  const offY = box.y + (box.height - drawH) / 2
  await page.mouse.move(offX + vb1[0] * scale, offY + vb1[1] * scale)
  await page.mouse.down()
  await page.mouse.move(offX + vb2[0] * scale, offY + vb2[1] * scale, { steps: 5 })
  await page.mouse.up()

  await expect(page.locator('[data-testid="s20-maptap-confirm-card"]')).toBeVisible()
  await page.locator('[data-testid="s20-maptap-confirm"]').click()
  const calls = await onsiteServiceCalls(page)
  const reg = calls[calls.length - 1]
  expect(reg.request.method).toBe('MAP_TAP')
  expect(reg.request.tap1_x).toBeCloseTo(exp1[0], 1)
  expect(reg.request.tap1_y).toBeCloseTo(exp1[1], 1)
  expect(reg.request.tap2_x).toBeCloseTo(exp2[0], 1)
  expect(reg.request.tap2_y).toBeCloseTo(exp2[1], 1)
})

// 実機確認（2026-09-15）: 「タブレット操作で地図の拡大ができない」の回帰テスト。
// 従来は onWheel（マウスホイール）しか無く、タッチのピンチ操作を一切見ていなかった。
// Playwright にはピンチ操作の高水準 API が無いので、2本指タッチを合成 PointerEvent
// （pointerType: 'touch'）で dispatch して縮尺表示の変化を見る。
test('MAPTAP: 2本指ピンチでズームできる（タブレットでの拡大操作の回帰）', async ({ page }) => {
  await gotoScreenWithOnsite(
    page, 'S20', PREP,
    {
      pins: PINS, targets: TARGETS, pose: { x: 0, y: 0, yaw: 0 }, routeMap: ROUTE_MAP,
      mappingActive: true,
    },
  )
  await page.locator('#s20').waitFor()
  await unlockOnsiteMap(page)

  const scaleBefore = await page.locator('[data-testid="s20-map-scale"]').innerText()

  await page.evaluate(() => {
    const svg = document.querySelector('[data-testid="s20-map"]')
    const rect = svg.getBoundingClientRect()
    const cy = rect.top + rect.height / 2
    const mk = (id, x, y, type) => new PointerEvent(type, {
      pointerId: id, pointerType: 'touch', clientX: x, clientY: y,
      bubbles: true, cancelable: true,
    })
    // 2本指を中心から近い間隔で置き、外側へ広げる（ピンチアウト＝拡大）。
    const cx = rect.left + rect.width / 2
    svg.dispatchEvent(mk(1, cx - 10, cy, 'pointerdown'))
    svg.dispatchEvent(mk(2, cx + 10, cy, 'pointerdown'))
    svg.dispatchEvent(mk(1, cx - 60, cy, 'pointermove'))
    svg.dispatchEvent(mk(2, cx + 60, cy, 'pointermove'))
    svg.dispatchEvent(mk(1, cx - 60, cy, 'pointerup'))
    svg.dispatchEvent(mk(2, cx + 60, cy, 'pointerup'))
  })

  const scaleAfter = await page.locator('[data-testid="s20-map-scale"]').innerText()
  // ズームすると同じ 60px のスケールバーが表す実寸は小さくなる（拡大＝1pxあたりの
  // 実寸が減る）。数値化して比較する（末尾 "m"/"cm" を含む文字列）。
  const parseM = (s) => (s.includes('cm') ? parseFloat(s) / 100 : parseFloat(s))
  expect(parseM(scaleAfter)).toBeLessThan(parseM(scaleBefore))
})

// ── 1b-11 ──────────────────────────────────────────────────

// SG-B16: ピンの再登録（機体の現在姿勢）。同じ id のまま update_pose で送る。
// 画面の作り直し: ピンを押すと吹き出しが出る（ピン一覧タブは無い）。
test('ピン再登録: 機体位置で更新は同じ id の edit_pin(update_pose) を呼ぶ', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', PREP, {
    pins: CLICK_PINS, targets: TARGETS, pose: { x: 1.25, y: -0.5, yaw: 0.5 }, routeMap: ROUTE_MAP,
    editPin: { success: true, message: '更新しました' }, mappingActive: true,
  })
  await page.locator('#s20').waitFor()
  await page.locator('[data-testid="s20-method-pose"]').click()
  await page.locator('[data-testid="s20-map-pin-p1"]').click()
  await page.locator('[data-testid="s20-pin-reregister"]').click()
  const calls = (await onsiteServiceCalls(page)).filter((c) => c.service === '/onsite/edit_pin')
  expect(calls).toHaveLength(1)
  expect(calls[0].request).toMatchObject({
    id: 'p1', is_delete: false, update_pose: true, x: 1.25, y: -0.5, yaw: 0.5,
  })
  // 改名や新規登録は呼ばない（同じ id・同じ名前のまま）。
  expect(calls[0].request.new_name).toBe('')
  expect((await onsiteServiceCalls(page)).some((c) => c.service === '/onsite/register_pin')).toBe(false)
})

// Spec-webui §3.10: 失敗の知らせはピンの吹き出しからの登録し直しの開始でも消える。
async function failedRegThenSelectPin(page) {
  await gotoScreenWithOnsite(page, 'S20', PREP, {
    pins: CLICK_PINS, targets: TARGETS, pose: { x: 1.25, y: -0.5, yaw: 0.5 }, routeMap: ROUTE_MAP,
    editPin: { success: true, message: '更新しました' }, mappingActive: true,
  })
  await page.locator('#s20').waitFor()
  await page.evaluate(() => {
    window.__thTestRegisterPinHere = { success: false, pin: {}, message: '自己位置（地図座標）が取得できません' }
  })
  await page.locator('[data-testid="s20-method-pose"]').click()
  await page.locator('[data-testid="s20-reg-home"]').click()
  await expect(page.locator(MSG)).toBeVisible()
}

test('H1-6: 失敗の表示はピン吹き出しの「いまの機体位置で更新」の開始で消える', async ({ page }) => {
  await failedRegThenSelectPin(page)
  await page.locator('[data-testid="s20-map-pin-p1"]').dispatchEvent('click') // 失敗の表示が地図の上に重なっているので直接送る
  await page.locator('[data-testid="s20-pin-reregister"]').click()
  await expect(page.locator(MSG)).toHaveCount(0)
})

test('H1-6: 失敗の表示はピン吹き出しの「地図タップで登録し直す」の開始で消える', async ({ page }) => {
  await failedRegThenSelectPin(page)
  await page.locator('[data-testid="s20-method-tap"]').click()
  await page.locator('[data-testid="s20-map-pin-p1"]').dispatchEvent('click') // 失敗の表示が地図の上に重なっているので直接送る
  await page.locator('[data-testid="s20-pin-reregister-maptap"]').click()
  await expect(page.locator(MSG)).toHaveCount(0)
})

// SG-B16 + SG-C7: 地図タップ（2 点指示と同じ操作）で再登録。数値補正した値が
// 同じ id の edit_pin に載り、register_pin は呼ばれない。
test('ピン再登録: 地図タップ→数値補正→確定は register_pin でなく edit_pin(update_pose)', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', PREP, {
    pins: CLICK_PINS, targets: TARGETS, pose: { x: 0, y: 0, yaw: 0 }, routeMap: ROUTE_MAP,
    mappingActive: true, editPin: { success: true, message: '更新しました' },
  })
  await page.locator('#s20').waitFor()
  await unlockOnsiteMap(page)
  await page.locator('[data-testid="s20-method-tap"]').click()
  await page.locator('[data-testid="s20-map-pin-p2"]').click()
  await page.locator('[data-testid="s20-pin-reregister-maptap"]').click()

  const box = await page.locator('[data-testid="s20-map"]').boundingBox()
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.4)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.4, { steps: 5 })
  // SG-C7: ドラッグ中（離す前）に x, y, 向きがライブ表示される。
  await expect(page.locator('[data-testid="s20-map-tapreadout"]')).toContainText(/x=-?\d+\.\d+ y=-?\d+\.\d+ -?\d+°/)
  await page.mouse.up()

  // SG-C7: 数値で補正できる。
  await expect(page.locator('[data-testid="s20-maptap-confirm-card"]')).toBeVisible()
  await page.locator('[data-testid="s20-maptap-x"]').fill('0.40')
  await page.locator('[data-testid="s20-maptap-y"]').fill('-0.20')
  await page.locator('[data-testid="s20-maptap-yaw"]').fill('90')
  await page.locator('[data-testid="s20-maptap-confirm"]').click()

  const all = await onsiteServiceCalls(page)
  expect(all.some((c) => c.service === '/onsite/register_pin'),
    '再登録なのに register_pin（新しい id になる経路）を呼んだ').toBe(false)
  const e = all.filter((c) => c.service === '/onsite/edit_pin')
  expect(e).toHaveLength(1)
  expect(e[0].request).toMatchObject({ id: 'p2', is_delete: false, update_pose: true })
  expect(e[0].request.x).toBeCloseTo(0.4, 5)
  expect(e[0].request.y).toBeCloseTo(-0.2, 5)
  expect(e[0].request.yaw).toBeCloseTo(Math.PI / 2, 5)
})

// SG-C7: 通常の新規登録でも補正値が register_pin に載る。
test('MAPTAP: 数値補正した x,y,向きが register_pin(MAP_TAP) に載る', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', PREP, {
    pins: PINS, targets: TARGETS, pose: { x: 0, y: 0, yaw: 0 }, routeMap: ROUTE_MAP,
    mappingActive: true,
  })
  await page.locator('#s20').waitFor()
  await unlockOnsiteMap(page)
  await page.evaluate(() => {
    window.__thTestRegisterPinMapTap = { success: true, pin: {}, message: 'ok' }
  })
  await page.locator('[data-testid="s20-method-tap"]').click()
  await page.locator('[data-testid="s20-reg-panel"]').click()
  const box = await page.locator('[data-testid="s20-map"]').boundingBox()
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.4)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.4, { steps: 5 })
  await page.mouse.up()
  await page.locator('[data-testid="s20-maptap-x"]').fill('0.10')
  await page.locator('[data-testid="s20-maptap-y"]').fill('0.30')
  await page.locator('[data-testid="s20-maptap-yaw"]').fill('180')
  await page.locator('[data-testid="s20-maptap-confirm"]').click()
  const reg = (await onsiteServiceCalls(page)).filter((c) => c.service === '/onsite/register_pin').pop()
  expect(reg.request.tap1_x).toBeCloseTo(0.1, 5)
  expect(reg.request.tap1_y).toBeCloseTo(0.3, 5)
  // 向き 180°: ② は ① の真左。
  expect(reg.request.tap2_y).toBeCloseTo(0.3, 5)
  expect(reg.request.tap2_x).toBeLessThan(reg.request.tap1_x)
})

// ── 画面の作り直し（Spec-webui.md §3.10） ──────────────────────────────────

// R-5（D60・D64）: 順番を決める。配電盤を押した順に番号 →「決める」で
// /onsite/edit_pin に order_ids が載る（押さなかった盤は現在の順のまま後ろへ）。
test('順番を決める: 押した順に order_ids で edit_pin を呼ぶ', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', PREP, {
    pins: CLICK_PINS, targets: TARGETS, routeMap: ROUTE_MAP, mappingActive: true,
    editPin: { success: true, message: '順番を変えました' },
  })
  await page.locator('#s20').waitFor()
  await page.locator('[data-testid="s20-order-start"]').click()
  await expect(page.locator('[data-testid="s20-order-band"]')).toBeVisible()
  await expect(page.locator('[data-testid="s20-order-count"]')).toContainText('順番 0 / 2')
  await page.locator('[data-testid="s20-map-pin-p2"]').click()
  await expect(page.locator('[data-testid="s20-order-count"]')).toContainText('順番 1 / 2')
  await page.locator('[data-testid="s20-map-pin-p1"]').click()
  await expect(page.locator('[data-testid="s20-order-count"]')).toContainText('順番 2 / 2')
  await page.locator('[data-testid="s20-order-commit"]').click()
  const calls = (await onsiteServiceCalls(page)).filter((c) => c.service === '/onsite/edit_pin')
  expect(calls, '順番を決めるが /onsite/edit_pin を呼んでいない').toHaveLength(1)
  expect(calls[0].request.order_ids).toEqual(['p2', 'p1'])
  await expect(page.locator('[data-testid="s20-order-band"]')).toHaveCount(0)
})

// R-5: 配電盤の前へ／後へは move=-1／+1 で edit_pin を呼ぶ。端では押せない。
test('ピン吹き出し: 配電盤の「前へ」「後へ」で move を送る。端では押せない', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', PREP, {
    pins: CLICK_PINS, targets: TARGETS, routeMap: ROUTE_MAP, mappingActive: true,
    editPin: { success: true, message: '順番を変えました' },
  })
  await page.locator('#s20').waitFor()
  // p1 は配電盤の先頭（順番 1 / 2）。「前へ」は押せない。
  await page.locator('[data-testid="s20-map-pin-p1"]').click()
  await expect(page.locator('[data-testid="s20-pin-move-prev"]')).toBeDisabled()
  await page.locator('[data-testid="s20-pin-move-next"]').click()
  let calls = (await onsiteServiceCalls(page)).filter((c) => c.service === '/onsite/edit_pin')
  expect(calls.some((c) => c.request.id === 'p1' && c.request.move === 1),
    '「後へ」が move:1 で /onsite/edit_pin を呼んでいない').toBe(true)

  // p2 は配電盤の後尾。「後へ」は押せない。
  await page.locator('[data-testid="s20-map-pin-p2"]').click()
  await expect(page.locator('[data-testid="s20-pin-move-next"]')).toBeDisabled()
  await page.locator('[data-testid="s20-pin-move-prev"]').click()
  calls = (await onsiteServiceCalls(page)).filter((c) => c.service === '/onsite/edit_pin')
  expect(calls.some((c) => c.request.id === 'p2' && c.request.move === -1),
    '「前へ」が move:-1 で /onsite/edit_pin を呼んでいない').toBe(true)
})

// 人の位置での登録し直しは機体に対応していない（吹き出しの登録し直しは
// いまの姿勢で／地図をタップしてだけ効く）。押せない見た目＋理由で出す。
test('人の位置での登録し直しは機体に対応していない（押せない＋理由）', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', PREP, {
    pins: CLICK_PINS, targets: TARGETS, routeMap: ROUTE_MAP, mappingActive: true,
  })
  await page.locator('#s20').waitFor()
  // 方式は入ったとき「いまの姿勢で」（D115）。人の位置でを選ぶ。
  await page.locator('[data-testid="s20-method-person"]').click() // D115: 入ったときは「いまの姿勢で」なので人の位置でを選ぶ
  await page.locator('[data-testid="s20-map-pin-p1"]').click()
  const btn = page.locator('[data-testid="s20-pin-reregister"]')
  await expect(btn).toBeDisabled()
  // §3.3.3: 押せないボタンは押すと理由が出る。ReasonButton は aria-disabled で
  // 押下を受け付けるので、Playwright の通常 click（enabled 待ち）は使わず force で押す。
  await btn.click({ force: true })
  await expect(page.locator('[data-testid="s20-pin-reregister-reason"]')).toContainText('機体に対応していません')
})

// §3.3: 右列・下端のボタンはどの状態でも位置を変えない（data-pos の位置が動かない）。
test('状態を変えても data-pos の位置が動かない', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', PREP, {
    pins: PINS, targets: TARGETS, mappingActive: true,
  })
  await page.locator('#s20').waitFor()
  const box = async (pos) => page.locator(`[data-pos="${pos}"]`).boundingBox()
  const before = {
    opbar: await box('opbar'), toggle: await box('toggle'),
    ops: await box('ops'), jog: await box('jog'),
  }
  // REGISTER（登録中）へ変えても、右列の位置は動かない。
  await setTestState(page, { state: 'REGISTER' })
  await expect(page.locator('[data-testid="s20-wizard"]')).toBeVisible()
  const after = {
    opbar: await box('opbar'), toggle: await box('toggle'),
    ops: await box('ops'), jog: await box('jog'),
  }
  for (const pos of ['opbar', 'toggle', 'ops', 'jog']) {
    expect(after[pos].x, `data-pos=${pos} の x が動いた`).toBeCloseTo(before[pos].x, 0)
    expect(after[pos].y, `data-pos=${pos} の y が動いた`).toBeCloseTo(before[pos].y, 0)
  }
})

// #75: 登録の結果・拒否の理由が地図の部品と重ならず、長い文を折り返して全部見せる。
// いちばん長い拒否の文（pin_registrar の retreat 再警告の文）で確かめる。
test('#75: 登録の結果が道具・窓・吹き出し・帯と重ならず全部見える（横・縦、窓あり・なし）', async ({ page }) => {
  const LONG = '退避しても壁から 0.22m しか離れません（推奨 0.45m 以上）。もう一度「離して登録」でさらに退避するか、やめてください'
  await gotoScreenWithOnsite(page, 'S20', PREP, {
    mappingActive: true, pins: CLICK_PINS, targets: TARGETS, pose: { x: 0, y: 0, yaw: 0 }, routeMap: ROUTE_MAP,
  })
  await page.locator('#s20').waitFor()
  await unlockOnsiteMap(page)
  await page.evaluate((msg) => { window.__thTestRegisterPinHere = { success: false, pin: {}, message: msg } }, LONG)
  await page.locator('[data-testid="s20-method-pose"]').click()
  await page.locator('[data-testid="s20-reg-panel"]').click()
  const note = page.locator('[data-testid="s20-reg-here-msg"]')
  await expect(note).toBeVisible()
  await expect(note).toHaveText(LONG)

  // 凡例を開いてから吹き出しを出す（凡例トグルを押すと地図全体のクリックで吹き出しが閉じるため）。
  // ピンは知らせの近くに描かれるため直接送る（既存試験と同じ流儀）。
  await page.locator('[data-testid="s20-map-legend-toggle"]').click()
  await expect(page.locator('[data-testid="s20-map-legend"]')).toBeVisible()
  await page.locator('[data-testid="s20-map-pin-p1"]').dispatchEvent('click')
  await expect(page.locator('[data-testid="s20-pin-balloon"]')).toBeVisible()
  await expect(page.locator('[data-testid="s20-map-legend"]')).toBeVisible()

  const PARTS = [
    ['左上の道具', '[data-testid="s20-map-tl"]'],
    ['全体表示', '[data-testid="s20-map-reset-view"]'],
    ['凡例', '[data-testid="s20-map-legend"]'],
    ['吹き出し', '[data-testid="s20-pin-balloon"]'],
    ['下の帯', '[data-testid="s20-register-band"]'],
  ]
  const overlaps = (a, b) => a.x < b.x + b.width - 1 && b.x < a.x + a.width - 1
    && a.y < b.y + b.height - 1 && b.y < a.y + a.height - 1
  async function checkNoOverlap(label) {
    const nb = await note.boundingBox()
    expect(nb, `${label}: 知らせの箱が取れない`).toBeTruthy()
    for (const [name, sel] of PARTS) {
      const pb = await page.locator(sel).boundingBox()
      expect(pb, `${label}: ${name} の箱が取れない`).toBeTruthy()
      expect(overlaps(nb, pb), `${label}: 知らせが${name}と重なっている`).toBe(false)
    }
    // 折り返して全部見える: 横にも縦にも切れていない（省略なし）。
    const fit = await note.evaluate((el) => ({
      sw: el.scrollWidth, cw: el.clientWidth, sh: el.scrollHeight, ch: el.clientHeight,
    }))
    expect(fit.sw <= fit.cw + 1, `${label}: 文が横にはみ出している`).toBe(true)
    expect(fit.sh <= fit.ch + 1, `${label}: 文が縦に切れている`).toBe(true)
  }

  // 人検出の窓が閉じているとき（いまの姿勢で登録の間）。
  await expect(page.locator('#s20 .s20-radar')).toHaveCount(0)
  await checkNoOverlap('横・窓なし')

  // 人検出の窓が出ているとき（人の位置で に切り替える。吹き出しが帯の上に出るため直接送る）。
  await page.locator('[data-testid="s20-method-person"]').dispatchEvent('click')
  const radar = page.locator('#s20 .s20-radar')
  await expect(radar).toBeVisible()
  PARTS.push(['人検出の窓', '#s20 .s20-radar'])
  await checkNoOverlap('横・窓あり')

  // 縦長でも同じ（窓ありのまま）。
  await page.setViewportSize({ width: 800, height: 1280 })
  await page.waitForTimeout(400)
  await expect(note).toBeVisible()
  await checkNoOverlap('縦・窓あり')
})

// ── 「続きから再開」は前回の会場地図を開いてから続ける（Spec-onsite §2）──
async function resumeCalls(page) {
  return (await onsiteServiceCalls(page)).filter((c) => c.service === '/map_session/open')
}

test('続きから再開: /map_session/open の resume を 1 回呼び、set_mapping は呼ばない', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', PREP, { pins: PINS, targets: TARGETS, mappingActive: false })
  await page.locator('#s20').waitFor()
  await expect(page.locator('[data-testid="s20-map-gate-hint"]')).toContainText('待機場所に置いてから')
  await page.locator('[data-testid="s20-map-gate-start"]').click()
  await expect(page.locator('[data-testid="s20-map"]').first()).toBeVisible()
  const calls = await resumeCalls(page)
  expect(calls.map((c) => c.request)).toEqual([
    { slot: 'VENUE', mode: 'resume', session_id: 'venue', has_initial_pose: false },
  ])
  expect(await stdSetBoolCalls(page), '古い set_mapping を呼んでいる').toEqual([])
})

test('続きから再開: 開けなければ地図を出さず、理由と「もう一度」を出す。新しい試験日は使える', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', PREP, {
    pins: PINS, targets: TARGETS, mappingActive: false,
    resumeVenueMap: { success: false, message: '前回の会場地図が保存されていないため、続きから始められません' },
  })
  await page.locator('#s20').waitFor()
  await page.locator('[data-testid="s20-map-gate-start"]').click()
  await expect(page.locator('[data-testid="s20-map-gate-err"]')).toContainText('保存されていない')
  await expect(page.locator('[data-testid="s20-map"]')).toHaveCount(0)
  await expect(page.locator('[data-testid="s20-reset-venue"] button')).toBeEnabled()
  await page.locator('[data-testid="s20-map-gate-retry"]').click()
  await expect(page.locator('[data-testid="s20-map"]')).toHaveCount(0)
  expect((await resumeCalls(page)).map((c) => c.request.mode)).toEqual(['resume', 'resume'])
  expect(await stdSetBoolCalls(page)).toEqual([])
})

test('続きから再開: 開いている間は「地図を読み込んでいます」を出し、終わるまで地図を出さない', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', PREP, { pins: PINS, targets: TARGETS, mappingActive: false })
  await page.locator('#s20').waitFor()
  await page.evaluate(() => {
    let resolve
    const p = new Promise((r) => { resolve = r })
    window.__resume = resolve
    window.__thTestResumeVenueMap = () => p
  })
  await page.locator('[data-testid="s20-map-gate-start"]').click()
  await expect(page.locator('[data-testid="s20-map-gate-busy"]')).toContainText('地図を読み込んでいます')
  await expect(page.locator('[data-testid="s20-map-gate-start"]')).toHaveCount(0)
  await expect(page.locator('[data-testid="s20-map"]')).toHaveCount(0)
  await page.evaluate(() => window.__resume({ success: true, message: '' }))
  await expect(page.locator('[data-testid="s20-map"]').first()).toBeVisible()
})

test('地図作成を開始（前回が無い）は今までどおり set_mapping で、resume は呼ばない', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', PREP, { pins: [], targets: TARGETS, mappingActive: false })
  await page.locator('#s20').waitFor()
  await expect(page.locator('[data-testid="s20-map-gate-hint"]')).toHaveCount(0)
  await page.locator('[data-testid="s20-map-gate-start"]').click()
  await expect(page.locator('[data-testid="s20-map"]').first()).toBeVisible()
  expect(await stdSetBoolCalls(page)).toEqual([{ service: '/slam_control/set_mapping', data: true }])
  expect(await resumeCalls(page)).toEqual([])
})

for (const [label, vp] of [['横長', { width: 1280, height: 720 }], ['縦長', { width: 960, height: 1280 }]]) {
  test(`続きから再開の入口は${label}・特大でもカードがはみ出さず文字が欠けない`, async ({ page }) => {
    await page.addInitScript(() => window.localStorage.setItem('th.fontScale', 'xlarge'))
    await page.setViewportSize(vp)
    await gotoScreenWithOnsite(page, 'S20', PREP, {
      pins: PINS, targets: TARGETS, mappingActive: false,
      resumeVenueMap: { success: false, message: '前回の会場地図に合う待機場所ピンが無いため、続きから始められません' },
    })
    await page.locator('#s20').waitFor()
    await page.locator('[data-testid="s20-map-gate-start"]').click()
    await expect(page.locator('[data-testid="s20-map-gate-err"]')).toBeVisible()
    const clipped = await page.evaluate(() => {
      const card = document.querySelector('#s20 .s20-entry')
      const area = card.parentElement.getBoundingClientRect()
      const c = card.getBoundingClientRect()
      const bad = []
      if (c.top < area.top - 1 || c.bottom > area.bottom + 1
        || c.left < area.left - 1 || c.right > area.right + 1) bad.push('card')
      for (const el of card.querySelectorAll('.note, button')) {
        const r = el.getBoundingClientRect()
        if (el.scrollWidth > el.clientWidth + 1 || r.bottom > c.bottom + 1 || r.right > c.right + 1) {
          bad.push(el.textContent)
        }
      }
      return bad
    })
    expect(clipped).toEqual([])
    await page.screenshot({ path: `../../.briefs/tmp/resume-entry-${vp.width}x${vp.height}-xlarge.png` })
  })
}
