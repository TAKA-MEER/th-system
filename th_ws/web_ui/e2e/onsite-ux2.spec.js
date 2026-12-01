// e2e/onsite-ux2.spec.js — brief-onsite-ux UX-2-a / UX-2-b、brief-onsite-ux-fix UX-5
// UX-2-a: 「停止」ボタンの class（btn-stop）が他のどの kind とも異なること。
// UX-2-b: S-21 の手動ボタンは IDLE のとき非活性 + 理由の出し方（jog_denied）。
//         書き直し後は三角付きの吹き出し「押せません　<理由>」（§3.3.3）。
//         （サーバがこの keys を返さないことが dichotomy 証明で分かっているため
//         画面側でだけ判定する。UX-2-b の列挙テストは unit で担保済み。）
// UX-5:   S-20 / S-21 が 1280×720（scale 1）で「本文（#body）がスクロールを
//         要求しない」こと（元 UX-3 の #stage 矩形判定は「画面外にはみ出す
//         要素が無いか」しか見ておらず、区画内スクロールと本文スクロールを
//         区別できなかった。bodyOverflowPx() に置き換えた）。
import { expect, test } from '@playwright/test'
import {
  gotoScreen, gotoScreenWithOnsite, setTestState, unlockOnsiteMap, unlockOnsiteVenueMap,
} from './helpers.js'

// ── UX-2-a: 「停止」の形は他と異なる ──────────────────────────────────────────

const IDLE_STATE = { mode: 'IDLE', state: 'IDLE', map_update: false }
const PREP_STATE = { mode: 'PREP', state: 'MAPPING' }

test('UX-2-a: S-21 の「停止する」は sr-stop クラスを持ち、他の行き先ボタンと異なる', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S21', IDLE_STATE, { pins: [], targets: [] })
  const stopBtn = page.locator('[data-testid="stop-run-toggle-stop"]')
  await expect(stopBtn).toHaveClass(/sr-stop/)
  for (const tid of ['s21-dest-home', 's21-dest-next-panel', 's21-dest-summon-here', 's21-manual', 's21-abort']) {
    const cls = await page.locator(`[data-testid="${tid}"]`).getAttribute('class') ?? ''
    expect(cls, `${tid} が sr-stop を共有している`).not.toContain('sr-stop')
  }
})

test('UX-2-b: S-21 の手動ボタンは IDLE で押せず、押すと理由の吹き出しが出る（jog_denied）', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S21', IDLE_STATE, { pins: [], targets: [] })
  // mock idling の attrs: IDLE.jog='denied'
  const manualBtn = page.locator('[data-testid="s21-manual"]')
  await expect(manualBtn).toBeVisible()
  await expect(manualBtn).toHaveAttribute('aria-disabled', 'true')
  await manualBtn.click({ force: true })
  const badge = page.locator('[data-testid="reason-manual"]')
  await expect(badge).toBeVisible()
  await expect(badge).toHaveText('押せません　このモードでは手動操作できません')
})

// ── UX-5: 「操作者がページをスクロールしなくてよい」を直接測る ──────────────
// UX-4（brief-onsite-ux-fix）で #stage 矩形判定に是正したが、その判定は
// 「画面外にはみ出す要素が無いか」であって「本文がスクロールを要求するか」
// ではなかった。#body が唯一のページスクロール領域（theme.css の
// #body{overflow-y:auto}）なので、中身が client 高さに収まっていれば本文
// スクロールは要らない、を直接測る。.lst-scroll / .tabpane のような意図的な
// 区画内スクロールは許す（区画自身が #body の中に収まっていればよい）。
async function bodyOverflowPx(page) {
  return page.evaluate(() => {
    const body = document.querySelector('#body')
    if (!body) return -1
    return body.scrollHeight - body.clientHeight
  })
}

const PINS6 = [
  { id: 'p1', name: '配電盤1', kind: 'PANEL', pose: { position: { x: 1, y: 1 } } },
  { id: 'p2', name: '配電盤2', kind: 'PANEL', pose: { position: { x: 2, y: 2 } } },
  { id: 'p3', name: '配電盤3', kind: 'PANEL', pose: { position: { x: 3, y: 3 } } },
  { id: 'p4', name: '配電盤4', kind: 'PANEL', pose: { position: { x: 4, y: 4 } } },
  { id: 'p5', name: '配電盤5', kind: 'PANEL', pose: { position: { x: 5, y: 5 } } },
  { id: 'p6', name: '配電盤6', kind: 'PANEL', pose: { position: { x: 6, y: 6 } } },
]
const TARGETS4 = [
  { position: { x: 0.3, y: 0, z: 0 }, score: 0.9, id: 'c1' },
  { position: { x: -0.3, y: 0, z: 0 }, score: 0.85, id: 'c2' },
  { position: { x: 0.9, y: 0, z: 0 }, score: 0.7, id: 'c3' },
  { position: { x: -0.9, y: 0, z: 0 }, score: 0.6, id: 'c4' },
]

// S-20: 空シード（デフォルト）で本文スクロール不要
test('UX-5: S-20（空シード）は 1280×720 で本文スクロールしない', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await gotoScreenWithOnsite(page, 'S20', PREP_STATE, { pins: [], targets: [] })
  expect(await bodyOverflowPx(page)).toBeLessThanOrEqual(1)
})

// S-20: 中身多めシード（ピン 6 件 + 候補 4 件）で本文スクロール不要
test('UX-5: S-20（ピン6・候補4）は 1280×720 で本文スクロールしない', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await gotoScreenWithOnsite(page, 'S20', PREP_STATE, { pins: PINS6, targets: TARGETS4, mappingActive: true })
  // 画面の作り直し: タブは無い。地図＋レーダーオーバーレイの状態で測る。
  expect(await bodyOverflowPx(page)).toBeLessThanOrEqual(1)
})

// S-21: 空シード・homeDeclared false で本文スクロール不要
test('UX-5: S-21（空シード・未宣言）は 1280×720 で本文スクロールしない', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await gotoScreenWithOnsite(page, 'S21', IDLE_STATE, { pins: [], targets: [], homeDeclared: false })
  expect(await bodyOverflowPx(page)).toBeLessThanOrEqual(1)
})

// S-21: 中身多めシード（ピン 6 件・候補 4 件・宣言済み）で本文スクロール不要
test('UX-5: S-21（ピン6・候補4・宣言済み）は 1280×720 で本文スクロールしない', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await gotoScreenWithOnsite(page, 'S21', IDLE_STATE, {
    pins: PINS6,
    targets: TARGETS4,
    homeDeclared: true,
  })
  expect(await bodyOverflowPx(page)).toBeLessThanOrEqual(1)
})

// S-21: 呼び寄せ・退避待ち（SUMMON/WAIT_CLEAR）+ ピン6・候補4 で本文スクロール不要
test('UX-5: S-21（SUMMON/WAIT_CLEAR・ピン6・候補4）は 1280×720 で本文スクロールしない', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await gotoScreenWithOnsite(page, 'S21', { mode: 'SUMMON', state: 'WAIT_CLEAR' }, {
    pins: PINS6,
    targets: TARGETS4,
    homeDeclared: true,
    waitClear: { distance_m: 1.2, remaining_sec: 8, satisfied: false, verdict: 'WAITING' },
  })
  expect(await bodyOverflowPx(page)).toBeLessThanOrEqual(1)
})

// ── F-7: 手動操作パネル（W-6）の置き場所（brief-onsite-ux2 → UIR-F4） ───────────
// 以前は S-20/S-21 だけ右列の幅に収めて地図に重ねない案A だった（実機指摘）。
// いまは Spec-webui §4.0「主表示の右下に浮かせる。右列を覆わない」とモックアップ .w6 に合わせ、
// どの画面でも右列の左に浮かせる（右列の停止│走行・中断はいつも押せる）。
function overlaps(a, b) {
  return !(a.x + a.width <= b.x || b.x + b.width <= a.x
    || a.y + a.height <= b.y || b.y + b.height <= a.y)
}

// 画面の作り直し（Spec-webui §3.10）: S-20 はスティックを常設する（「手動」ボタンで
// 開く W-6 は無い）。S-20 の F-7（W-6 が地図と重ならない）は廃止した振る舞いなので
// 削除する。スティック常設の潰れは WS-9AM の S-20 版を常設スティックで縛る。
test('F-7: S-20 はスティック常設（W-6 は無い）で地図と重ならない', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await gotoScreenWithOnsite(page, 'S20', PREP_STATE, { pins: [], targets: [], mappingActive: true })
  await page.locator('#s20').waitFor()
  await expect(page.locator('#jogWin.show')).toHaveCount(0)
  const mapBox = await page.getByTestId('s20-map').boundingBox()
  const jogBox = await page.locator('#s20 .stick').boundingBox()
  expect(overlaps(mapBox, jogBox), 'S-20 の常設スティックが地図と重なっている').toBe(false)
})

// UIR-F4: Spec-webui §4.0 W-6「主表示の右下に浮かせる。右列を覆わない」（モックアップ .w6）。
// 以前の案A（右列の幅に収めて地図に重ねない）は spec と食い違うのでやめた。右列（停止│走行・中断）を覆わないことを縛る
test('F-7: S-21 で W-6 を開いても右列（停止│走行・中断）を覆わず、主表示の右下に浮く', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  // 地図タブの解禁（会場地図を開く）は IDLE で行い、その後 PANEL_NAV/NAV へ
  // 切り替える（停止中以外は押せない。1b-5。重なりの検証意図はモードに依らない）。
  await gotoScreenWithOnsite(
    page, 'S21', { mode: 'IDLE', state: 'NONE' },
    { pins: [], targets: [], openVenueMap: { success: true, message: '' } },
  )
  await page.locator('#s21').waitFor()
  await unlockOnsiteVenueMap(page)
  await setTestState(page, { mode: 'PANEL_NAV', state: 'NAV' })
  await page.locator('[data-testid="s21-manual"]').click()
  await page.locator('#jogWin.show').waitFor()

  const jogBox = await page.locator('#jogWin').boundingBox()
  const rcolBox = await page.locator('#s21 .rcol').boundingBox()
  const mainBox = await page.locator('#s21 .mainv').boundingBox()
  expect(overlaps(rcolBox, jogBox), 'W-6 が S-21 の右列を覆っている').toBe(false)
  expect(overlaps(mainBox, jogBox), 'W-6 が主表示の上に無い').toBe(true)
  // 右下: W-6 の右端・下端が主表示の右半分・下半分にある
  expect(jogBox.x + jogBox.width).toBeGreaterThan(mainBox.x + mainBox.width / 2)
  expect(jogBox.y + jogBox.height).toBeGreaterThan(mainBox.y + mainBox.height / 2)
})

// F-7 の右列幅キャップ（38cqw）が効くと、.stickBox の固定幅の兄弟（.spd 84px /
// .slider 30px）が縮まないぶんを .stick（flex:1 1 auto）だけが吸収し、ジョグ
// パッドが実質消えていた（2026-09-13 実機タブレット縦向きで発覚。当時の
// STAGE_PORTRAIT は 720 幅で .screen.two-col が効かず 38cqw 自体を踏まなかったが、
// 3:4（960 幅）にしたことで縦長でも two-col が常に有効になり、同じ潰れが横長
// 1280×720 とほぼ同じ経路で再現するようになった）。根本修正は theme.css の
// .stick に min-width:160px を足したことで、この閾値はその下限を直接検証する。
// 縦長 768×1024（3:4 実機ちょうど）と横長 1280×720 の両方で固定する。
for (const [label, size] of [['縦長 768x1024', { width: 768, height: 1024 }], ['横長 1280x720', { width: 1280, height: 720 }]]) {
  test(`WS-9AM: S-20 ${label} の常設スティックパッドが潰れない`, async ({ page }) => {
    await page.setViewportSize(size)
    await gotoScreenWithOnsite(page, 'S20', PREP_STATE, { pins: [], targets: [], mappingActive: true })
    await page.locator('#s20').waitFor()
    // 画面の作り直し: S-20 はスティック常設（W-6 は無い）。
    const stickBox = await page.locator('#s20 .stick svg').boundingBox()
    expect(stickBox.width, 'S-20 の常設スティックパッドが潰れている').toBeGreaterThanOrEqual(150)
  })
}