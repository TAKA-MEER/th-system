// W0b: 地図の端の道具（「入れない所」「凡例」）と BLOCKED の黄の円の e2e。
// 画面の中身の作り直しは次の段なので、地図の部品だけを S-21 のいまの画面で確かめる
// （S-20 の回すボタンは試験準備だけ。回転の座標変換は unit で縛る）。
import { test, expect } from '@playwright/test'
import {
  gotoScreenWithOnsite, unlockOnsiteVenueMap, setTestState, unlockOnsiteMap,
} from './helpers.js'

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
  candidates: [{ x: 1.2, y: 0.4 }],
  selected_index: 0,
  confidence: 0.87,
  is_lost: false,
  lost_reason: '',
}

const ROUTE_MAP = {
  info: {
    resolution: 0.5,
    width: 4,
    height: 4,
    origin: { position: { x: -1, y: -1 }, orientation: { x: 0, y: 0, w: 1, z: 0 } },
  },
  data: [0, 100, -1, 0, 100, 0, 0, -1, -1, 0, 100, 0, 0, -1, 100, 0],
}

// コストマップ（Nav2 グローバル）。99（内接）・100（致死）のセルがある。
const COSTMAP = {
  info: {
    resolution: 0.5,
    width: 4,
    height: 4,
    origin: { position: { x: -1, y: -1 }, orientation: { x: 0, y: 0, w: 1, z: 0 } },
  },
  data: [99, 0, 0, 0, 0, 100, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
}

const PATH = [{ x: -0.5, y: -0.5 }, { x: 0.5, y: 0.5 }, { x: 1, y: 1 }]

async function goto21(page, state = { mode: 'IDLE', state: 'NONE' }, extra = {}) {
  await gotoScreenWithOnsite(page, 'S21', state, {
    pins: PINS,
    targets: TARGETS,
    pose: { x: 0, y: 0, yaw: 0 },
    routeMap: ROUTE_MAP,
    openVenueMap: { success: true, message: '' },
    costmap: COSTMAP,
    plannedPath: PATH,
    ...extra,
  })
  await unlockOnsiteVenueMap(page)
}

test('地図の道具: 「入れない所」でコストマップの描画が消える', async ({ page }) => {
  await goto21(page)
  const cm = page.locator('[data-testid="s21-map-costmap"]')
  await expect(cm).toBeVisible()
  const btn = page.locator('[data-testid="s21-map-costmap-toggle"]')
  await expect(btn).toHaveAttribute('aria-label', '入れない所を表示')
  await expect(btn).toHaveAttribute('title', '入れない所を表示')
  await expect(btn.locator('svg')).toBeVisible()
  await expect(btn).toHaveAttribute('aria-pressed', 'true')
  await btn.click()
  await expect(cm).toHaveCount(0)
  await expect(btn).toHaveAttribute('aria-pressed', 'false')
  // localStorage に残る（全地図で共通）
  expect(await page.evaluate(() => window.localStorage.getItem('th.costmapVisible'))).toBe('0')
  await btn.click()
  await expect(cm).toBeVisible()
})

test('地図の道具: 「凡例」が開閉する', async ({ page }) => {
  await goto21(page)
  const toggle = page.locator('[data-testid="s21-map-legend-toggle"]')
  const legend = page.locator('[data-testid="s21-map-legend"]')
  await expect(legend).toHaveCount(0)
  await toggle.click()
  await expect(legend).toBeVisible()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  // 12 項目（2 列）。地図の見方が legend で示される（S-21 は「着いた配電盤」も）。
  await expect(legend.locator('li')).toHaveCount(12)
  for (const word of ['通れる床', '入れない所', '壁', 'まだ見ていない所', '経路', '機体', '待機場所', '配電盤']) {
    await expect(legend).toContainText(word)
  }
  await page.locator('[data-testid="s21-map-legend-close"]').click()
  await expect(legend).toHaveCount(0)
  await toggle.click()
  await expect(legend).toBeVisible()
  await toggle.click()
  await expect(legend).toHaveCount(0)
})

// §6.1「凡例」: 試験（当日）だけ「着いた配電盤」＝灰色のピンも示す。
test('凡例の「着いた配電盤」は S-21 に灰色のピンで出る', async ({ page }) => {
  await goto21(page)
  await page.locator('[data-testid="s21-map-legend-toggle"]').click()
  const item = page.locator('[data-testid="s21-map-legend"] li', { hasText: '着いた配電盤' })
  await expect(item).toBeVisible()
  const shapes = item.locator('svg > rect, svg > path')
  await expect(shapes).toHaveCount(2)
  for (const s of await shapes.all()) await expect(s).toHaveAttribute('fill', '#6b7380')
  // 「配電盤」の見本は今までどおり黒いピン
  const panel = page.locator('[data-testid="s21-map-legend"] li').filter({ hasText: /^配電盤$/ })
  await expect(panel.locator('rect')).not.toHaveAttribute('fill', '#6b7380')
})

test('凡例の「着いた配電盤」は試験準備（S-20）には出ない', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', { mode: 'PREP', state: 'MAPPING', tracker_enabled: true }, {
    pins: PINS, targets: TARGETS, pose: { x: 0, y: 0, yaw: 0 }, routeMap: ROUTE_MAP, mappingActive: true,
  })
  await page.locator('[data-testid="s20-map-legend-toggle"]').click()
  const legend = page.locator('[data-testid="s20-map-legend"]')
  await expect(legend.locator('li')).toHaveCount(11)
  await expect(legend).not.toContainText('着いた配電盤')
})

// D117 (H1-8): 地図の未探索（地図の外側も）は床の白と見分けられる薄い灰。
// 地図の地の矩形と凡例の「まだ見ていない所」の色が #dde2e8。
test('D117: 未探索は床の白と見分けられる薄い灰（地図の地と凡例）', async ({ page }) => {
  await goto21(page)
  const bg = page.locator('[data-testid="s21-map"] > rect').first()
  await expect(bg).toHaveAttribute('fill', '#dde2e8')
  await page.locator('[data-testid="s21-map-legend-toggle"]').click()
  const item = page.locator('[data-testid="s21-map-legend"] li', { hasText: 'まだ見ていない所' })
  await expect(item).toBeVisible()
  await expect(item.locator('span').first()).toHaveCSS('background-color', 'rgb(221, 226, 232)')
})

test('BLOCKED の間だけ、塞いでいる所に注意の黄の円が出る', async ({ page }) => {
  // 経路の先の最初の通れない点＝コストマップの 99 セル（world -1+0*0.5 付近）に
  // 経路が乗るよう、PATH の先端が 99 セルの近傍を通る。
  const blockedPath = [{ x: -0.75, y: -0.75 }, { x: 0.5, y: 0.5 }]
  // 先に地図を開いてから BLOCKED に遷移する（BLOCKED 中は地図の門が閉じるため）。
  await goto21(page, { mode: 'IDLE', state: 'NONE' }, { plannedPath: blockedPath })
  await expect(page.locator('[data-testid="s21-map-blocked"]')).toHaveCount(0)
  // 経路は移動中にだけ受ける（IDLE の間に届いた /plan は捨てる）ので、NAV に入ってから届ける。
  await setTestState(page, { mode: 'PANEL_NAV', state: 'NAV' })
  await page.evaluate((x) => window.__thSetTestPlannedPath(x), blockedPath)
  await expect(page.locator('[data-testid="s21-map-path"]')).toBeVisible()
  await setTestState(page, { mode: 'PANEL_NAV', state: 'BLOCKED' })
  const circle = page.locator('[data-testid="s21-map-blocked"]')
  await expect(circle).toBeVisible()
  // 注意の黄の円（点線の縁）であること
  await expect(circle).toHaveAttribute('stroke-dasharray', /./)
  await expect(circle).toHaveAttribute('fill', '#ffd100')
  await setTestState(page, { mode: 'PANEL_NAV', state: 'NAV' })
  await expect(circle).toHaveCount(0)
})

test('試験準備（S-20）: 「左へ回す」「右へ回す」で地図の向きが 15° ずつ変わる', async ({ page }) => {
  await gotoScreenWithOnsite(
    page, 'S20', { mode: 'PREP', state: 'MAPPING', tracker_enabled: true },
    {
      pins: PINS, targets: TARGETS, pose: { x: 0, y: 0, yaw: 0 },
      routeMap: ROUTE_MAP, mappingActive: true,
    },
  )
  await page.locator('#s20').waitFor()
  await unlockOnsiteMap(page)
  const left = page.locator('[data-testid="s20-map-rotate-left"]')
  const right = page.locator('[data-testid="s20-map-rotate-right"]')
  await expect(left).toHaveAttribute('aria-label', '左へ回す')
  await expect(right).toHaveAttribute('aria-label', '右へ回す')
  // アイコンはモックアップ（.b.ico svg）と同じ 26 px（地図の svg を広げる規則で 54 px に広がり線が太く見えていた）
  const ib = await left.locator('svg').boundingBox()
  expect([Math.round(ib.width), Math.round(ib.height)]).toEqual([26, 26])
  const content = page.locator('[data-testid="s20-map"] > g')
  const tf = () => content.evaluate((el) => el.getAttribute('transform') ?? '')
  await expect.poll(tf).toBe('')
  await right.click()
  await expect.poll(tf).toContain('rotate(15 ')
  await left.click()
  await expect.poll(tf).toBe('')
  await left.click()
  await expect.poll(tf).toContain('rotate(345 ')
  // 試験（S-21）には回すボタンが出ない（地図の向きを変えられるのは試験準備だけ）。
  await goto21(page)
  await expect(page.locator('[data-testid="s21-map-rotate-left"]')).toHaveCount(0)
  await expect(page.locator('[data-testid="s21-map-rotate-right"]')).toHaveCount(0)
})

// H2-1: 機体の三角の先端は機体の向きを指す。yaw 0（map の +x）なら画面の右、
// yaw 90°（map の +y）なら画面の上。先端のローカル点 (9, 0) を、path の CTM で
// 画面へ落として角度を測る（H2-1 で先端が上向きのまま yawToSvgDeg(0)=0 と組み合わさり 90° ずれた）。
const robotHeadScreenDeg = (loc) => loc.evaluate((el) => {
  const m = el.getCTM()
  const p0 = el.getPointAtLength(0) // path の先頭点＝三角の先端（ローカル座標）
  const tip = { x: p0.x * m.a + p0.y * m.c + m.e, y: p0.x * m.b + p0.y * m.d + m.f }
  const ctr = { x: m.e, y: m.f }
  const d = Math.round((Math.atan2(tip.y - ctr.y, tip.x - ctr.x) * 180) / Math.PI)
  return ((d % 360) + 360) % 360
})
test('H2-1: 地図上の機体の三角は機体の向きを指す（yaw 0 は右・90° は上）', async ({ page }) => {
  for (const [yaw, expected] of [[0, 0], [Math.PI / 2, 270], [Math.PI, 180], [-Math.PI / 2, 90]]) {
    await gotoScreenWithOnsite(
      page, 'S20', { mode: 'PREP', state: 'MAPPING', tracker_enabled: true },
      { pins: PINS, targets: TARGETS, pose: { x: 0, y: 0, yaw }, routeMap: ROUTE_MAP, mappingActive: true },
    )
    await page.locator('#s20').waitFor()
    await unlockOnsiteMap(page)
    const head = page.locator('[data-testid="s20-map-robot-head"]')
    await expect(head).toBeVisible()
    expect(await robotHeadScreenDeg(head), `yaw=${yaw}`).toBe(expected)
  }
})

// H2-3: 機体から届いた向き（/map_session/status の view_rotation_deg）で
// S-21 の地図が回っている（D118。画面で使わないと 0° のままになる）。
test('H2-3: 機体から届いた向きで S-21 の地図が回っている', async ({ page }) => {
  await goto21(page)
  const content = page.locator('[data-testid="s21-map"] > g')
  const tf = () => content.evaluate((el) => el.getAttribute('transform') ?? '')
  await expect.poll(tf).toBe('')
  await page.evaluate(() => window.__thSetTestMapSession(
    { slot: 'VENUE', session_id: 'venue', mode: 'LOCALIZING', dirty: false, instance_id: 'x', view_rotation_deg: 90 }))
  await expect.poll(tf).toContain('rotate(90 ')
  await page.evaluate(() => window.__thSetTestMapSession(
    { slot: 'VENUE', session_id: 'venue', mode: 'LOCALIZING', dirty: false, instance_id: 'x', view_rotation_deg: 0 }))
  await expect.poll(tf).toBe('')
})

// H2-3: S-20 で回したらその向きを機体へ送る（/venue/map_view_rotation）。
test('H2-3: S-20 で回したら機体へその向きを送る', async ({ page }) => {
  await gotoScreenWithOnsite(
    page, 'S20', { mode: 'PREP', state: 'MAPPING', tracker_enabled: true },
    { pins: PINS, targets: TARGETS, pose: { x: 0, y: 0, yaw: 0 }, routeMap: ROUTE_MAP, mappingActive: true },
  )
  await page.locator('#s20').waitFor()
  await unlockOnsiteMap(page)
  await expect.poll(() => page.evaluate(() => window.__thVenueMapRotationPublishes ?? [])).toEqual([])
  await page.locator('[data-testid="s20-map-rotate-right"]').click()
  await expect.poll(() => page.evaluate(() => window.__thVenueMapRotationPublishes ?? [])).toEqual([15])
  await page.locator('[data-testid="s20-map-rotate-right"]').click()
  await expect.poll(() => page.evaluate(() => window.__thVenueMapRotationPublishes ?? [])).toEqual([15, 30])
})

// UIR-F4: ピンの中の番号と名前は、ピンの向き・地図の回転に関わらず正立（モックアップ）。
// 画面上の向きは getScreenCTM の回転成分（atan2(b, a)）で測る。0° でなければ横倒し・斜め
const screenDeg = (loc) => loc.evaluate((el) => {
  const m = el.getScreenCTM()
  const d = Math.round((Math.atan2(m.b, m.a) * 180) / Math.PI)
  return ((d % 360) + 360) % 360
})
// H2-2: 回した地図でもドラッグは指に付く。回していない・45°・90° の各状態で
// 画面の右へ 60px 動かしたら・地図ラスタ（<image>）の原点の画面位置が
// 右へ 60px・下へ 0 動く（getScreenCTM の e/f。回転を戻し忘れると 90° で下へ動く）。
test('H2-2: 回した地図でも右へドラッグすると地図の中身が右へ動く（0°・45°・90°）', async ({ page }) => {
  // 機体の印（グループ）の原点＝機体の中心の画面位置。地図の中身が動くとこれが動く。
  const rasterOrigin = () => page.locator('[data-testid="s20-map-robot"]').evaluate((el) => {
    const m = el.getScreenCTM()
    return { x: m.e, y: m.f }
  })
  for (const clicks of [0, 3, 6]) {
    await gotoScreenWithOnsite(
      page, 'S20', { mode: 'PREP', state: 'MAPPING', tracker_enabled: true },
      // ピンの上で押し始めるとドラッグにならないので、この試験はピンを置かない
      { pins: [], targets: TARGETS, pose: { x: 0, y: 0, yaw: 0 }, routeMap: ROUTE_MAP, mappingActive: true },
    )
    await page.locator('#s20').waitFor()
    await unlockOnsiteMap(page)
    const right = page.locator('[data-testid="s20-map-rotate-right"]')
    for (let i = 0; i < clicks; i += 1) await right.click()
    const before = await rasterOrigin()
    const box = await page.locator('[data-testid="s20-map"]').boundingBox()
    const cx = box.x + box.width / 2, cy = box.y + box.height / 2
    await page.mouse.move(cx, cy)
    await page.mouse.down()
    await page.mouse.move(cx + 60, cy, { steps: 6 })
    await page.mouse.up()
    const after = await rasterOrigin()
    expect(after.x - before.x, `回転 ${clicks * 15}° の x`).toBeCloseTo(60, 0)
    expect(after.y - before.y, `回転 ${clicks * 15}° の y`).toBeCloseTo(0, 0)
  }
})

// H2-2: 回した地図（90°）でも 2 本指ピンチの拡大は見たとおりに効く
// （距離の比だけを見るので回転に依存しないが、回した状態で縮尺が変わることを縛る）。
test('H2-2: 地図を 90° 回してもピンチでズームできる', async ({ page }) => {
  await gotoScreenWithOnsite(
    page, 'S20', { mode: 'PREP', state: 'MAPPING', tracker_enabled: true },
    { pins: PINS, targets: TARGETS, pose: { x: 0, y: 0, yaw: 0 }, routeMap: ROUTE_MAP, mappingActive: true },
  )
  await page.locator('#s20').waitFor()
  await unlockOnsiteMap(page)
  const right = page.locator('[data-testid="s20-map-rotate-right"]')
  for (let i = 0; i < 6; i += 1) await right.click()
  const parseM = (s) => (s.includes('cm') ? parseFloat(s) / 100 : parseFloat(s))
  const beforeM = parseM(await page.locator('[data-testid="s20-map-scale"]').innerText())
  await page.evaluate(() => {
    const svg = document.querySelector('[data-testid="s20-map"]')
    const rect = svg.getBoundingClientRect()
    const cy = rect.top + rect.height / 2
    const cx = rect.left + rect.width / 2
    const mk = (id, x, y, type) => new PointerEvent(type, {
      pointerId: id, pointerType: 'touch', clientX: x, clientY: y, bubbles: true, cancelable: true,
    })
    svg.dispatchEvent(mk(1, cx - 10, cy, 'pointerdown'))
    svg.dispatchEvent(mk(2, cx + 10, cy, 'pointerdown'))
    svg.dispatchEvent(mk(1, cx - 60, cy, 'pointermove'))
    svg.dispatchEvent(mk(2, cx + 60, cy, 'pointermove'))
    svg.dispatchEvent(mk(1, cx - 60, cy, 'pointerup'))
    svg.dispatchEvent(mk(2, cx + 60, cy, 'pointerup'))
  })
  // 描き直しは次のコマなので、待って読む
  await expect.poll(async () => parseM(await page.locator('[data-testid="s20-map-scale"]').innerText())).toBeLessThan(beforeM)
})

test('地図のピンの番号と名前は、ピンが横を向いていても地図を回しても正立（0°）', async ({ page }) => {
  await gotoScreenWithOnsite(
    page, 'S20', { mode: 'PREP', state: 'MAPPING', tracker_enabled: true },
    { pins: PINS, targets: TARGETS, pose: { x: 0, y: 0, yaw: 0 }, routeMap: ROUTE_MAP, mappingActive: true },
  )
  await page.locator('#s20').waitFor()
  await unlockOnsiteMap(page)
  const order = page.locator('[data-testid="s20-map-pin-order-p1"]')
  const label = page.locator('[data-testid="s20-map-pin-label-p1"]')
  const shape = page.locator('[data-testid="s20-map-pin-shape-p1"]')
  await expect(order).toHaveText('1')
  // ピンの形はピンの向き（92°）に回っている＝試験が回転を測れている
  expect(await screenDeg(shape)).not.toBe(0)
  expect(await screenDeg(order)).toBe(0)
  expect(await screenDeg(label)).toBe(0)
  const right = page.locator('[data-testid="s20-map-rotate-right"]')
  for (let i = 0; i < 3; i += 1) {
    await right.click()
    await expect.poll(() => screenDeg(order)).toBe(0)
    expect(await screenDeg(label)).toBe(0)
  }
  // 試験（当日）も同じ部品（回すボタンは無い）
  await goto21(page)
  await expect(page.locator('[data-testid="s21-map-pin-order-p1"]')).toHaveText('1')
  expect(await screenDeg(page.locator('[data-testid="s21-map-pin-order-p1"]'))).toBe(0)
  expect(await screenDeg(page.locator('[data-testid="s21-map-pin-label-p3"]'))).toBe(0)
})
