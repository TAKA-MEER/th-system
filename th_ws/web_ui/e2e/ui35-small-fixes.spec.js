// UI-35: D168（バッテリーの区画を出さない）・D170（確かめていない機器への線は灰の実線）・
// D171（名前が出ていない間は「次の地点」の字をボタンの中央に）・S-00 の文の折り返し。
import { test, expect } from '@playwright/test'
import {
  gotoScreen, gotoScreenWithOnsite, gotoWithState, setTestActiveFaults, setTestFault,
  panelProgress,
} from './helpers.js'

const OK = { ok: true, age_ms: 80, ignored: false, excluded: false }
const PARTIAL = {
  items: {
    esp32_feedback: OK,
    esp32_loopback: { ...OK, age_ms: 90 },
    lidar: { ok: false, age_ms: null, points: 0, expected_points: 720, ignored: false, excluded: false },
    nodes: { ...OK, missing: [] },
  },
  timeout_ms: 3000,
  estop_hw: { seen: true, pressed: false },
}
const EXCLUDED_LIDAR = {
  ...PARTIAL,
  items: {
    ...PARTIAL.items,
    lidar: { ok: false, age_ms: null, points: 0, expected_points: 720, ignored: false, excluded: true },
  },
}

// 線の見た目（実際の描画の色・太さ・点線）
async function lineStyle(page, tid) {
  return page.getByTestId(tid).evaluate((el) => {
    const svg = el.ownerSVGElement
    const probe = document.createElementNS('http://www.w3.org/2000/svg', 'line')
    probe.style.stroke = 'var(--ok)'
    svg.appendChild(probe)
    const okColor = getComputedStyle(probe).stroke
    probe.remove()
    const cs = getComputedStyle(el)
    return { stroke: cs.stroke, okColor, width: parseFloat(cs.strokeWidth), dash: cs.strokeDasharray }
  })
}

// ---- D168: バッテリーの区画を出さない ----

for (const [label, width, height] of [['横長', 1280, 720], ['縦長', 800, 1280]]) {
  test(`D168 ${label}: S-01 にバッテリーの区画を出さない`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await gotoScreen(page, 'S01', { mode: 'IDLE' })
    await expect(page.getByTestId('s01-battery')).toHaveCount(0)
    await expect(page.locator('#s01')).not.toContainText('バッテリー')
    await expect(page.getByTestId('s01-shutdown-card')).toBeVisible()
  })
}

test('D168 縦長: 接続の異常で「ネットワーク接続確認」が出ても運用の終了のカードと重ならない', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 1280 })
  await gotoScreen(page, 'S01', { mode: 'IDLE' })
  await page.evaluate((l) => window.__thSetTestLinkStatus(l), PARTIAL)
  const net = page.getByTestId('s01-net-summary')
  await expect(net).toBeVisible()
  const card = await page.getByTestId('s01-shutdown-card').boundingBox()
  const netBox = await net.boundingBox()
  expect(netBox.y, '接続確認の区画が運用の終了のカードに重なっている').toBeGreaterThanOrEqual(card.y + card.height - 0.5)
  const side = await page.locator('#s01 .side').boundingBox()
  for (const b of [card, netBox]) {
    expect(b.x).toBeGreaterThanOrEqual(side.x - 0.5)
    expect(b.x + b.width).toBeLessThanOrEqual(side.x + side.width + 0.5)
    expect(b.y + b.height).toBeLessThanOrEqual(side.y + side.height + 0.5)
  }
})

// ---- D170: 確かめた線だけ緑。未確認の任意機器への線は灰の実線 ----

async function gotoS00(page, link) {
  await page.addInitScript((l) => {
    window.__thTestState = { mode: 'INIT' }
    window.__thTestScreen = 'S00'
    window.__thTestLinkStatus = l
  }, link)
  await page.goto('/')
  await expect(page.getByTestId('s00-node-cam')).toHaveAttribute('data-m', 'none')
}

test('D170 S-00: 確かめた線は緑の実線、未確認のカメラは灰の実線、切れた線と必須の未確認は灰の点線', async ({ page }) => {
  await gotoS00(page, PARTIAL)
  const lidar = page.getByTestId('s00-edge-lidar')
  const cam = page.getByTestId('s00-edge-cam')
  const esp = page.getByTestId('s00-edge-esp')
  const [l, c, e] = await Promise.all([lineStyle(page, 's00-edge-lidar'), lineStyle(page, 's00-edge-cam'), lineStyle(page, 's00-edge-esp')])

  // 確かめた線（ok）だけが緑の実線
  await expect(esp).toHaveAttribute('data-dead', 'false')
  await expect(esp).toHaveAttribute('data-unchecked', 'false')
  expect(e.stroke).toBe(e.okColor)
  expect(e.dash).toBe('none')
  expect(e.width).toBe(5)

  // 未確認の任意機器（カメラ）は灰の実線。data-dead は false のまま、data-unchecked で区別する
  await expect(cam).toHaveAttribute('data-dead', 'false')
  await expect(cam).toHaveAttribute('data-unchecked', 'true')
  const camGrey = c.stroke
  expect(camGrey).not.toBe(c.okColor)
  expect(c.dash).toBe('none')
  expect(c.width).toBe(3)

  // 切れた機器（LiDAR）は灰の点線
  await expect(lidar).toHaveAttribute('data-dead', 'true')
  await expect(lidar).toHaveAttribute('data-unchecked', 'false')
  expect(l.stroke).toBe(camGrey)
  expect(l.dash).not.toBe('none')
  expect(l.width).toBe(3)

  // 必須の機器で値の無いもの（ここでは届いていない間）も灰の点線
  const p2 = await page.context().newPage()
  await p2.addInitScript(() => {
    window.__thTestState = { mode: 'IDLE' }
    window.__thTestScreen = 'S00'
    window.__thTestLinkStatus = null
  })
  await p2.goto('/')
  await expect(p2.getByTestId('s00-node-lidar')).toHaveAttribute('data-m', 'none')
  await expect(p2.getByTestId('s00-edge-lidar')).toHaveAttribute('data-dead', 'true')
  await expect(p2.getByTestId('s00-edge-lidar')).toHaveAttribute('data-unchecked', 'false')
  await expect(p2.getByTestId('s00-edge-cam')).toHaveAttribute('data-dead', 'false')
  await expect(p2.getByTestId('s00-edge-cam')).toHaveAttribute('data-unchecked', 'true')
  await p2.close()
})

test('D170 W-1: 同じ規則（未確認なし・切れた線は灰の点線・確かめた線は緑の実線）', async ({ page }) => {
  await gotoWithState(page, { mode: 'MANUAL', state: 'PAUSE', pause_reason: 'fault' })
  await setTestActiveFaults(page, ['LIDAR_LOST'])
  await setTestFault(page, { active: true, fault_type: 'LIDAR_LOST', severity: 'RECOVERABLE' })
  await expect(page.getByTestId('w1-diagram')).toBeVisible()
  const lidar = await lineStyle(page, 'w1-edge-lidar')
  const ap = await lineStyle(page, 'w1-edge-ap')
  await expect(page.getByTestId('w1-edge-lidar')).toHaveAttribute('data-dead', 'true')
  await expect(page.getByTestId('w1-edge-ap')).toHaveAttribute('data-dead', 'false')
  expect(lidar.stroke).not.toBe(lidar.okColor)
  expect(lidar.dash).not.toBe('none')
  expect(ap.stroke).toBe(ap.okColor)
  expect(ap.dash).toBe('none')
  await expect(page.getByTestId('w1-edge-lidar')).toHaveAttribute('data-unchecked', 'false')
  await expect(page.getByTestId('w1-edge-ap')).toHaveAttribute('data-unchecked', 'false')
})

// ---- 文の折り返し（枠からはみ出さない・枠の位置と大きさは変えない） ----

for (const [label, width, height] of [['横長', 1280, 720], ['縦長', 800, 1280]]) {
  for (const font of ['normal', 'xlarge']) {
    test(`S-00 シミュレーション用の文が枠の中に収まる（${label}・文字 ${font}）`, async ({ page }) => {
      await page.setViewportSize({ width, height })
      await page.addInitScript(({ l, f }) => {
        window.__thTestState = { mode: 'INIT' }
        window.__thTestScreen = 'S00'
        window.__thTestLinkStatus = l
        localStorage.setItem('th.fontScale', f)
      }, { l: EXCLUDED_LIDAR, f: font })
      await page.goto('/')
      const node = page.getByTestId('s00-node-lidar')
      await expect(node).toContainText('シミュレーションでは判定しない')
      // 枠の位置と大きさは変えない（必須の箱は 230×76、位置は図の中の定めのまま）
      const rect = node.locator('rect').first()
      await expect(rect).toHaveAttribute('x', '645')
      await expect(rect).toHaveAttribute('y', '72')
      await expect(rect).toHaveAttribute('width', '230')
      await expect(rect).toHaveAttribute('height', '76')
      const m = await node.evaluate((g) => {
        const r = g.querySelector('rect').getBoundingClientRect()
        return {
          r: { left: r.left, right: r.right, top: r.top, bottom: r.bottom },
          texts: [...g.querySelectorAll('text')].map((t) => {
            const b = t.getBoundingClientRect()
            return { text: t.textContent, left: b.left, right: b.right, top: b.top, bottom: b.bottom }
          }),
          tspans: [...g.querySelectorAll('tspan')].map((t) => t.textContent),
        }
      })
      expect(m.tspans.length, '折り返していない').toBeGreaterThanOrEqual(2)
      for (const t of m.texts) {
        expect(t.left, `${t.text} の左`).toBeGreaterThanOrEqual(m.r.left - 0.5)
        expect(t.right, `${t.text} の右`).toBeLessThanOrEqual(m.r.right + 0.5)
        expect(t.top, `${t.text} の上`).toBeGreaterThanOrEqual(m.r.top - 0.5)
        expect(t.bottom, `${t.text} の下`).toBeLessThanOrEqual(m.r.bottom + 0.5)
      }
    })
  }
}

test('W-1 の文も箱の中に収まる（折り返す）', async ({ page }) => {
  await gotoWithState(page, { mode: 'MANUAL', state: 'PAUSE', pause_reason: 'fault' })
  await setTestActiveFaults(page, ['LIDAR_LOST'])
  await setTestFault(page, { active: true, fault_type: 'LIDAR_LOST', severity: 'RECOVERABLE' })
  const node = page.getByTestId('w1-node-lidar')
  await expect(node).toContainText('まずここを確かめる')
  const m = await node.evaluate((g) => {
    const r = g.querySelector('rect').getBoundingClientRect()
    return {
      r: { left: r.left, right: r.right, top: r.top, bottom: r.bottom },
      texts: [...g.querySelectorAll('text')].map((t) => {
        const b = t.getBoundingClientRect()
        return { text: t.textContent, left: b.left, right: b.right, top: b.top, bottom: b.bottom }
      }),
      tspans: [...g.querySelectorAll('tspan')].length,
    }
  })
  expect(m.tspans).toBeGreaterThanOrEqual(2)
  for (const t of m.texts) {
    expect(t.left, `${t.text} の左`).toBeGreaterThanOrEqual(m.r.left - 0.5)
    expect(t.right, `${t.text} の右`).toBeLessThanOrEqual(m.r.right + 0.5)
    expect(t.top, `${t.text} の上`).toBeGreaterThanOrEqual(m.r.top - 0.5)
    expect(t.bottom, `${t.text} の下`).toBeLessThanOrEqual(m.r.bottom + 0.5)
  }
})

// ---- D171: 「次の地点」の字をボタンの中央に（名前の有無でボタンの位置と高さを変えない） ----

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
const PINS = [pin('p1', '盤 A-1', 'PANEL', 86, 88, 92), pin('p2', '盤 A-2', 'PANEL', 176, 88, 91)]
const TARGETS = { candidates: [{ x: 1.2, y: 0.4 }], selected_index: 0, confidence: 0.87, is_lost: false, lost_reason: '' }

async function goto21(page, extra = {}, font = 'normal') {
  await page.addInitScript((f) => { localStorage.setItem('th.fontScale', f) }, font)
  // 会場地図を開いている状態（行き先の名前が出る前提）
  await page.addInitScript(() => { window.__thTestMapSession = { slot: 'VENUE', mode: 'LOCALIZING' } })
  await gotoScreenWithOnsite(page, 'S21', { mode: 'IDLE', state: 'NONE', tracker_enabled: true }, {
    pins: PINS, targets: TARGETS, pose: { x: 86, y: 88, yaw: 0 },
    selectPin: { success: true, message: '' }, ...extra,
  })
  await page.locator('#s21').waitFor()
}

async function nextButtonMetrics(page) {
  const btn = page.getByTestId('s21-dest-next-panel')
  const box = await btn.boundingBox()
  const word = await btn.locator('.next-word').boundingBox()
  const nameEl = page.getByTestId('s21-next-panel-name')
  const name = await nameEl.boundingBox()
  const nameText = await nameEl.textContent()
  return { box, word, name, nameText }
}

for (const [label, width, height, font] of [['横長・標準', 1280, 720, 'normal'], ['縦長・特大', 800, 1280, 'xlarge']]) {
  test(`D171 ${label}: 名前が無い間は「次の地点」の字をボタンの中央に置き、名前の有無でボタンの位置と高さを変えない`, async ({ context }) => {
    const p1 = await context.newPage()
    await p1.setViewportSize({ width, height })
    await goto21(p1, {}, font)
    expect((await nextButtonMetrics(p1)).nameText).toBe('\u00a0')
    const none = await nextButtonMetrics(p1)
    expect(none.word.height).toBeGreaterThan(0)
    // 字の縦の中心 = ボタンの縦の中心（1px 以内）
    const wordMid = none.word.y + none.word.height / 2
    const btnMid = none.box.y + none.box.height / 2
    expect(Math.abs(wordMid - btnMid), `字の中心 ${wordMid} とボタンの中心 ${btnMid}`).toBeLessThanOrEqual(1)
    await p1.close()

    const p2 = await context.newPage()
    await p2.setViewportSize({ width, height })
    await goto21(p2, { panelProgress: panelProgress('PANEL', 'p1') }, font)
    const named = await nextButtonMetrics(p2)
    expect(named.nameText).toBe('盤 A-1 へ')
    // ボタンの位置と高さは名前の有無で変えない
    for (const k of ['x', 'y', 'width', 'height']) {
      expect(Math.abs(named.box[k] - none.box[k]), `ボタンの ${k} が変わった`).toBeLessThanOrEqual(0.5)
    }
    // 名前が出ているときは名前の行が語より下にある
    expect(named.name.y).toBeGreaterThan(named.word.y)
    await p2.close()
  })
}
