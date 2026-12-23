// e2e/d125-names.spec.js — D125（Spec-webui.md §8.2 の呼び名）を画面で縛る。
// 製品名（ESP32・ラズパイ・Wi-Fi AP）と「車輪」を画面文から外し、
// 「走行制御MCU」「機体の通信装置」「クローラ」「直進校正（進む距離）」
// 「旋回校正（回る角度）」に統一する。製品名を残すのは異常の履歴の一覧だけ。
// 長くなった語が、横長・縦長・文字サイズ特大で枠からはみ出さないことも見る。
import { test, expect } from '@playwright/test'
import { gotoWithState, setTestFault } from './helpers.js'

test.use({ timezoneId: 'Asia/Tokyo' })

const T0 = Date.UTC(2026, 9, 12, 3, 34, 56) / 1000 // 12:34:56 JST
const R = (o = {}) => ({
  fault_type: 'LIDAR_LOST', started_at: T0, duration_s: 0.1, ongoing: false,
  mode: 'IDLE', state: 'IDLE', severity: 'RECOVERABLE', outcome: 'NONE', ...o,
})
const history = (...records) => ({ records })
const setHistory = (page, msg) => page.evaluate((m) => window.__thSetTestFaultHistory(m), msg)

const OK_ITEMS = {
  esp32_feedback: { ok: true, age_ms: 80, ignored: false, excluded: false },
  esp32_loopback: { ok: true, age_ms: 90, ignored: false, excluded: false },
  lidar: { ok: true, age_ms: 100, points: 720, expected_points: 720, ignored: false, excluded: false },
  nodes: { ok: true, missing: [], ignored: false, excluded: false },
}
const NG_ITEMS = {
  esp32_feedback: { ok: false, age_ms: 9000, ignored: false, excluded: false },
  esp32_loopback: { ok: false, age_ms: 9000, ignored: false, excluded: false },
  lidar: { ok: false, age_ms: 9000, points: 720, expected_points: 720, ignored: false, excluded: false },
  nodes: { ok: true, missing: [], ignored: false, excluded: false },
}
const mkLink = (items, pcLink) => ({
  items, timeout_ms: 3000, estop_hw: { seen: true, pressed: false }, ...(pcLink ? { pc_link: pcLink } : {}),
})

const DETAIL = {
  commanded: 1.0, current: { wheel_radius_scale: 1.0 }, progress: 0, warnings: [],
  last_calibrated: { LINEAR: '2026-10-01T10:00:00', ROTATION: '', IMU: '' },
  history: { LINEAR: [], ROTATION: [], IMU: [] },
}
const calib = (over = {}) => ({
  item: 'LINEAR', step: 'S3', result: 'WAIT_MEASURED',
  preview_before: '', preview_after: '', detail: DETAIL, ...over,
})

async function gotoSeeded(page, { screen = 'S00', state = {}, seed = {}, size = null, font = null } = {}) {
  if (size) await page.setViewportSize(size)
  await page.addInitScript(({ s, scr, sd, f }) => {
    window.__thTestState = s
    if (scr) window.__thTestScreen = scr
    for (const k of Object.keys(sd)) window[k] = sd[k]
    if (f) {
      try { window.localStorage.setItem('th.fontScale', f) } catch { /* ignore */ }
    }
  }, { s: state, scr: screen, sd: seed, f: font })
  await page.goto('/')
}

const NO_PRODUCT = ['ESP32', 'ラズパイ', 'Raspberry', 'Wi-Fi']
async function expectNoProduct(locator, where) {
  for (const word of NO_PRODUCT) {
    await expect(locator, `${where} に ${word} を出さない`).not.toContainText(word)
  }
}

// ---------- 画面文 ----------

test('S-00 無線: 箱は「機体の通信装置」「走行制御MCU」で、製品名を出さない', async ({ page }) => {
  await gotoSeeded(page, {
    screen: 'S00', state: { mode: 'INIT' },
    seed: { __thTestLinkStatus: mkLink(OK_ITEMS, { medium: 'wireless', iface: 'wlan0' }) },
  })
  await expect(page.getByTestId('s00-node-ap')).toContainText('機体の通信装置')
  await expect(page.getByTestId('s00-node-esp')).toContainText('走行制御MCU')
  await expectNoProduct(page.getByTestId('s00-node-ap'), 'AP の箱')
  await expectNoProduct(page.getByTestId('s00-node-esp'), 'ESP の箱')
  await expectNoProduct(page.getByTestId('s00-diagram'), 'S-00 の図')
})

test('S-00 有線: 箱は無線と同じ「機体の通信装置」で、有線のラベルは残す', async ({ page }) => {
  await gotoSeeded(page, {
    screen: 'S00', state: { mode: 'INIT' },
    seed: { __thTestLinkStatus: mkLink(OK_ITEMS, { medium: 'wired', iface: 'br0', up: true }) },
  })
  await expect(page.getByTestId('s00-edge-ap')).toHaveAttribute('data-wired', 'true')
  await expect(page.getByTestId('s00-wired-label')).toContainText('有線（LAN ケーブル）')
  await expect(page.getByTestId('s00-node-ap')).toContainText('機体の通信装置')
  await expect(page.getByTestId('s00-node-esp')).toContainText('走行制御MCU')
  await expectNoProduct(page.getByTestId('s00-node-ap'), '有線 AP の箱')
  await expectNoProduct(page.getByTestId('s00-node-esp'), '有線 ESP の箱')
  await expectNoProduct(page.getByTestId('s00-diagram'), '有線 S-00 の図')
})

test('S-00 対処の 1 行: AP 断は機体の通信装置、ESP 断は走行制御MCU', async ({ page }) => {
  await gotoSeeded(page, {
    screen: 'S00', state: { mode: 'INIT' },
    seed: { __thTestLinkStatus: mkLink(NG_ITEMS, { medium: null, iface: null, up: false }) },
  })
  await expect(page.getByTestId('s00-fix')).toHaveText(
    'PC が機体の通信装置につながっていません。機体の通信装置の電源・ケーブル・PC のつなぎ先を確かめる')
  await expectNoProduct(page.getByTestId('s00-fix'), 'AP 断の対処')
  await expect(page.locator('#s00')).not.toContainText('車輪')

  const espNg = {
    ...OK_ITEMS,
    esp32_feedback: { ok: false, age_ms: null, ignored: false, excluded: false },
    esp32_loopback: { ok: false, age_ms: null, ignored: false, excluded: false },
  }
  await gotoSeeded(page, {
    screen: 'S00', state: { mode: 'INIT' },
    seed: { __thTestLinkStatus: mkLink(espNg, { medium: 'wireless', iface: 'wlan0', up: true }) },
  })
  await expect(page.getByTestId('s00-fix')).toHaveText('走行制御MCU の電源とケーブルを確かめる')
  await expectNoProduct(page.getByTestId('s00-fix'), 'ESP 断の対処')
  await expectNoProduct(page.locator('#s00'), 'ESP 断の S-00')
  await expect(page.locator('#s00')).not.toContainText('車輪')
})

test('S-01 要約: 繋がっていない機器の名前は「走行制御MCU」「機体の通信装置」', async ({ page }) => {
  const items = {
    ...OK_ITEMS,
    esp32_loopback: { ok: false, age_ms: null, ignored: false, excluded: false },
    lidar: { ok: false, age_ms: null, ignored: false, excluded: false },
    nodes: { ok: false, missing: ['obstacle_limiter'], ignored: false, excluded: false },
  }
  await gotoSeeded(page, {
    screen: 'S01', state: { mode: 'IDLE' },
    seed: { __thTestLinkStatus: mkLink(items, { medium: 'wireless', iface: 'wlan0' }) },
  })
  const down = page.getByTestId('s01-net-link-down')
  await expect(down).toContainText('走行制御MCU（速度指令の折り返し）')
  await expect(down).toContainText('機体の通信装置（LiDAR）')
  await expect(down).toContainText('PC（ノード起動）')
  await expectNoProduct(down, 'S-01 の未接続要約')
})

test('S-40 一覧: 項目名は「直進校正（進む距離）」「旋回校正（回る角度）」', async ({ page }) => {
  await gotoSeeded(page, {
    screen: 'S40', state: { mode: 'CALIB', state: 'LIST' },
    seed: { __thTestCalibStatus: calib({ item: '', result: 'IDLE' }) },
  })
  await expect(page.getByTestId('s40-item-LINEAR')).toContainText('直進校正（進む距離）')
  await expect(page.getByTestId('s40-item-ROTATION')).toContainText('旋回校正（回る角度）')
  await expect(page.locator('#s40')).not.toContainText('車輪')
})

test('S-40 旋回の案内: 警告は「直進校正」と「旋回校正」で、車輪と書かない', async ({ page }) => {
  await gotoSeeded(page, {
    screen: 'S40', state: { mode: 'CALIB', state: 'S1' },
    seed: {
      __thTestCalibStatus: calib({
        item: 'ROTATION', result: 'GUIDE', step: 'S1',
        detail: { ...DETAIL, warnings: ['linear_not_calibrated'] },
      }),
    },
  })
  const warning = page.getByTestId('s40-warning')
  await expect(warning).toContainText('直進校正がまだ実施されていません')
  await expect(warning).toContainText('直進校正と旋回校正は互いに影響するため、直進 → 旋回の順です')
  await expect(page.locator('#s40')).not.toContainText('車輪')
})

test('W-2: 走行制御MCU との通信が切れたときの文に ESP32 を出さない', async ({ page }) => {
  await gotoWithState(page, { mode: 'CARRY', estop_hw: true })
  await setTestFault(page, { active: true, fault_type: 'ESP32_DISCONNECTED', severity: 'RECOVERABLE' })
  const win = page.locator('.win.carry.show')
  const note = win.getByTestId('w2-esp32-lost')
  await expect(note).toHaveText(
    '走行制御MCU との通信が切れているため、非常停止ボタンの状態が分かりません。ボタンを戻しても解除できません')
  await expect(note).not.toContainText('ESP32')
  await expect(win).not.toContainText('ESP32')
})

test('履歴の一覧だけ「走行制御MCU（ESP32）切断」、ヘッダは「走行制御MCU 切断」', async ({ page }) => {
  await gotoSeeded(page, { screen: 'S01', state: { mode: 'IDLE', state: 'IDLE' } })
  await setHistory(page, history(R({
    fault_type: 'ESP32_DISCONNECTED', started_at: Math.floor(Date.now() / 1000), duration_s: 12,
    mode: 'IDLE', state: 'IDLE',
  })))
  const chip = page.getByTestId('recent-fault')
  await expect(chip).toContainText(/直近の異常　走行制御MCU 切断　\d{2}:\d{2}:\d{2}/)
  await expect(chip).not.toContainText('ESP32')
  await chip.click()
  const win = page.getByTestId('fh-window')
  await expect(win.getByTestId('fh-row').first().getByTestId('fh-type')).toHaveText('走行制御MCU（ESP32）切断')
  // 窓の外のヘッダには製品名を出さない（一覧の行だけ）
  await expect(page.locator('#hdr')).not.toContainText('ESP32')
})

// ---------- 長くなった語のはみ出し ----------

const LAYOUTS = [
  { name: '横長 1280x720', width: 1280, height: 720, font: null },
  { name: '縦長 960x1280', width: 960, height: 1280, font: null },
  { name: '特大 1280x720', width: 1280, height: 720, font: 'xlarge' },
  { name: '特大 960x1280', width: 960, height: 1280, font: 'xlarge' },
]

async function boxInside(page, childSel, parentSel, where) {
  const child = await page.locator(childSel).first().boundingBox()
  const parent = await page.locator(parentSel).first().boundingBox()
  expect(child, `${where}: ${childSel} が無い`).toBeTruthy()
  expect(parent, `${where}: ${parentSel} が無い`).toBeTruthy()
  expect(child.x, `${where}: ${childSel} が左へはみ出す`).toBeGreaterThanOrEqual(parent.x - 1.5)
  expect(child.y, `${where}: ${childSel} が上へはみ出す`).toBeGreaterThanOrEqual(parent.y - 1.5)
  expect(child.x + child.width, `${where}: ${childSel} が右へはみ出す`)
    .toBeLessThanOrEqual(parent.x + parent.width + 1.5)
  expect(child.y + child.height, `${where}: ${childSel} が下へはみ出す`)
    .toBeLessThanOrEqual(parent.y + parent.height + 1.5)
}

async function checkS00(page, where) {
  await boxInside(page, '#s00', 'body', where)
  const vp = page.viewportSize()
  const s = await page.locator('#s00').boundingBox()
  expect(s.x).toBeGreaterThanOrEqual(-1.5)
  expect(s.y).toBeGreaterThanOrEqual(-1.5)
  expect(s.x + s.width).toBeLessThanOrEqual(vp.width + 1.5)
  expect(s.y + s.height).toBeLessThanOrEqual(vp.height + 1.5)

  // 図の箱の中の文字（✓・名前・受信の間隔）が箱の枠からはみ出さない
  const outside = await page.evaluate(() => {
    const bad = []
    for (const k of ['ap', 'esp', 'lidar', 'pc']) {
      const g = document.querySelector(`[data-testid="s00-node-${k}"]`)
      if (!g) continue
      const r = g.querySelector('rect').getBoundingClientRect()
      for (const t of g.querySelectorAll('text')) {
        const b = t.getBoundingClientRect()
        if (b.left < r.left - 1.5 || b.right > r.right + 1.5 || b.top < r.top - 1.5 || b.bottom > r.bottom + 1.5) {
          bad.push(`${k}: ${t.textContent}`)
        }
      }
    }
    return bad
  })
  expect(outside, `${where}: 箱の文字が枠からはみ出す`).toEqual([])

  // 対処の 1 行が図の枠の中に収まり、確かめた時刻と重ならない
  await boxInside(page, '[data-testid="s00-fix"]', '[data-testid="s00-diagram"]', where)
  const fix = await page.locator('[data-testid="s00-fix"]').boundingBox()
  const at = await page.locator('[data-testid="s00-fixed-at"]').boundingBox()
  expect(fix.x + fix.width, `${where}: 対処の文が時刻に重なる`).toBeLessThanOrEqual(at.x + 1.5)

  const clip = await page.getByTestId('s00-diagram').evaluate((el) => ({
    sw: el.scrollWidth, cw: el.clientWidth, sh: el.scrollHeight, ch: el.clientHeight,
  }))
  expect(clip.sw, `${where}: 図が横にはみ出す`).toBeLessThanOrEqual(clip.cw + 1.5)
  expect(clip.sh, `${where}: 図が縦にはみ出す`).toBeLessThanOrEqual(clip.ch + 1.5)
}

async function checkHeader(page, where) {
  const vp = page.viewportSize()
  const hdr = await page.locator('#hdr').boundingBox()
  expect(hdr.x).toBeGreaterThanOrEqual(-1.5)
  expect(hdr.y).toBeGreaterThanOrEqual(-1.5)
  expect(hdr.x + hdr.width).toBeLessThanOrEqual(vp.width + 1.5)
  expect(hdr.height, `${where}: ヘッダが 2 段を超える`).toBeLessThanOrEqual(230)
  const estop = await page.locator('#estopBtn').boundingBox()
  expect(estop.x).toBeGreaterThanOrEqual(-1.5)
  expect(estop.x + estop.width).toBeLessThanOrEqual(vp.width + 1.5)
  expect(estop.y + estop.height).toBeLessThanOrEqual(vp.height + 1.5)

  for (const sel of ['#stateBand', '#recentFault']) {
    const loc = page.locator(sel)
    if (await loc.count() === 0) continue
    const box = await loc.boundingBox()
    if (!box) continue
    expect(box.x, `${where}: ${sel} が左へはみ出す`).toBeGreaterThanOrEqual(hdr.x - 1.5)
    expect(box.x + box.width, `${where}: ${sel} が非常停止ボタンに重なる`)
      .toBeLessThanOrEqual(estop.x + 1.5)
    const m = await loc.evaluate((el) => ({ sh: el.scrollHeight, ch: el.clientHeight }))
    expect(m.sh, `${where}: ${sel} が縦に切れる`).toBeLessThanOrEqual(m.ch + 1.5)
  }
  const hdrM = await page.locator('#hdr').evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }))
  expect(hdrM.sw, `${where}: ヘッダが横にはみ出す`).toBeLessThanOrEqual(hdrM.cw + 1.5)
}

async function checkS40(page, where) {
  const vp = page.viewportSize()
  const s40 = await page.locator('#s40').boundingBox()
  expect(s40.x).toBeGreaterThanOrEqual(-1.5)
  expect(s40.y).toBeGreaterThanOrEqual(-1.5)
  expect(s40.x + s40.width).toBeLessThanOrEqual(vp.width + 1.5)
  expect(s40.y + s40.height).toBeLessThanOrEqual(vp.height + 1.5)

  // 一覧の項目名が行からはみ出さない（4 行とも）
  for (const it of ['LINEAR', 'ROTATION', 'IMU', 'BLIND']) {
    const rowSel = `[data-testid="s40-item-${it}"]`
    const row = page.locator(rowSel)
    await row.scrollIntoViewIfNeeded()
    const rb = await row.boundingBox()
    const nm = await row.locator('.nm').boundingBox()
    expect(nm.x, `${where}: ${it} の名前が左へはみ出す`).toBeGreaterThanOrEqual(rb.x - 1.5)
    expect(nm.x + nm.width, `${where}: ${it} の名前が右へはみ出す`)
      .toBeLessThanOrEqual(rb.x + rb.width + 1.5)
    expect(nm.y + nm.height, `${where}: ${it} の名前が下へはみ出す`)
      .toBeLessThanOrEqual(rb.y + rb.height + 1.5)
  }

  // 案内と警告が右の枠の中に収まり、横にはみ出さない
  await boxInside(page, '[data-testid="s40-guide"]', '#s40 .pane', where)
  await boxInside(page, '[data-testid="s40-warning"]', '#s40 .pane', where)
  for (const sel of ['[data-testid="s40-guide"]', '[data-testid="s40-warning"]']) {
    const m = await page.locator(sel).evaluate((el) => ({
      sw: el.scrollWidth, cw: el.clientWidth, sh: el.scrollHeight, ch: el.clientHeight,
    }))
    expect(m.sw, `${where}: ${sel} が横にはみ出す`).toBeLessThanOrEqual(m.cw + 1.5)
    expect(m.sh, `${where}: ${sel} が縦に切れる`).toBeLessThanOrEqual(m.ch + 1.5)
  }
  const body = await page.locator('#s40 .pbody').evaluate((el) => ({
    sw: el.scrollWidth, cw: el.clientWidth,
  }))
  expect(body.sw, `${where}: S-40 の本文が横にはみ出す`).toBeLessThanOrEqual(body.cw + 1.5)
  const s40m = await page.locator('#s40').evaluate((el) => ({
    sw: el.scrollWidth, cw: el.clientWidth, sh: el.scrollHeight, ch: el.clientHeight,
  }))
  expect(s40m.sw, `${where}: S-40 が横にはみ出す`).toBeLessThanOrEqual(s40m.cw + 1.5)
  expect(s40m.sh, `${where}: S-40 が縦にはみ出す`).toBeLessThanOrEqual(s40m.ch + 1.5)
}

for (const l of LAYOUTS) {
  test(`S-00 はみ出しなし（${l.name}）`, async ({ page }) => {
    await gotoSeeded(page, {
      screen: 'S00', state: { mode: 'INIT' },
      seed: { __thTestLinkStatus: mkLink(NG_ITEMS, { medium: null, iface: null, up: false }) },
      size: { width: l.width, height: l.height }, font: l.font,
    })
    await expect(page.getByTestId('s00-fix')).toContainText('機体の通信装置')
    await checkS00(page, `S-00 ${l.name}`)
  })

  test(`ヘッダはみ出しなし（${l.name}）`, async ({ page }) => {
    await gotoSeeded(page, {
      screen: 'S01', state: { mode: 'IDLE', state: 'IDLE' },
      size: { width: l.width, height: l.height }, font: l.font,
    })
    await setTestFault(page, { active: true, fault_type: 'ESP32_DISCONNECTED', severity: 'RECOVERABLE' })
    const band = page.getByTestId('state-band')
    await expect(band).toContainText('走行制御MCU 切断')
    await expect(band).not.toContainText('ESP32')
    await checkHeader(page, `ヘッダ（現在の異常） ${l.name}`)

    await setTestFault(page, { active: false, fault_type: 'NONE', severity: 'RECOVERABLE' })
    await setHistory(page, history(R({
      fault_type: 'ESP32_DISCONNECTED', started_at: Math.floor(Date.now() / 1000), duration_s: 12,
    })))
    await expect(page.getByTestId('recent-fault')).toContainText('走行制御MCU 切断')
    await expect(page.getByTestId('recent-fault')).not.toContainText('ESP32')
    await checkHeader(page, `ヘッダ（直近の異常） ${l.name}`)
  })

  test(`S-40 はみ出しなし（${l.name}）`, async ({ page }) => {
    await gotoSeeded(page, {
      screen: 'S40', state: { mode: 'CALIB', state: 'S1' },
      seed: {
        __thTestCalibStatus: calib({
          item: 'ROTATION', result: 'GUIDE', step: 'S1',
          detail: { ...DETAIL, warnings: ['linear_not_calibrated'] },
        }),
      },
      size: { width: l.width, height: l.height }, font: l.font,
    })
    await expect(page.getByTestId('s40-warning')).toContainText('直進校正と旋回校正は互いに影響する')
    await checkS40(page, `S-40 ${l.name}`)
  })
}
