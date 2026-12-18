// レーダーの表示範囲（2026-12-18 決定）と追従系の点・経路の線。
// - 範囲は人がスライダ（とピンチ）で変える。遠い候補が来ても範囲は変わらない
//   （自動補正の廃止が今回の主眼。旧 H1-4 では viewBox が候補に合わせて広がった）。
// - 範囲の外の候補は縁の向きの印で出し、その印も押して選べる。
// - 範囲は画面ごとに localStorage に覚える。
// - S-10（追従系）には LiDAR の点と /follow/path の線が出て、S-20 には出ない。
import { test, expect } from '@playwright/test'
import { gotoScreenWithOnsite } from './helpers.js'

const pose = (x, y) => ({ pose: { position: { x, y, z: 0 } } })
const PATH = {
  header: { frame_id: 'base_link' },
  poses: [pose(0, 0), pose(0.8, 0.1), pose(1.6, -0.2), pose(2.4, 0.1)],
}
// 1 m 前方に 1 点、左 45° に 1 点の最小スキャン
const SCAN = {
  angle_min: 0, angle_increment: Math.PI / 4, range_min: 0.1, range_max: 10,
  ranges: [1, 1.5, 2, 2.5, 3, 2.5, 2, 1.5],
}

async function openS10(page, { targets, path = PATH, scan = SCAN } = {}) {
  await page.addInitScript(({ p, s }) => {
    window.__thTestState = { mode: 'FOLLOW', state: 'SELECT', tracker_enabled: true }
    window.__thTestScreen = 'S10'
    window.__thTestPersonTargets = {
      candidates: [{ x: 1.2, y: 0.4 }, { x: -0.8, y: 0.6 }],
      selected_index: -1, confidence: 0.87, is_lost: false, lost_reason: '',
    }
    if (p) window.__thTestFollowPath = p
    if (s) window.__thTestScan = s
  }, { p: path, s: scan })
  if (targets) {
    // 上のシードは goto 後にしか効かないため、targets 指定時は goto 後に流し直す
  }
  await page.goto('/')
  await page.locator('#s10').waitFor()
  if (targets) await page.evaluate((t) => window.__thSetTestPersonTargets(t), targets)
}

test('スライダで範囲を変えると外の輪の数字が変わる', async ({ page }) => {
  await openS10(page)
  await expect(page.getByTestId('radar-range-label')).toHaveText('3 m')
  await expect(page.getByTestId('radar-range-value')).toHaveText('3 m')
  await page.getByTestId('radar-range-slider').fill('5')
  await expect(page.getByTestId('radar-range-label')).toHaveText('5 m')
  await expect(page.getByTestId('radar-range-value')).toHaveText('5 m')
  await page.getByTestId('radar-range-slider').fill('1.5')
  await expect(page.getByTestId('radar-range-label')).toHaveText('1.5 m')
})

test('遠い候補が来ても範囲は変わらない（自動補正なし）', async ({ page }) => {
  await openS10(page)
  const slider = page.getByTestId('radar-range-slider')
  await expect(slider).toHaveValue('3')
  const vbBefore = await page.getByTestId('radar').getAttribute('viewBox')
  // 前方 6 m の候補が来る（旧実装ではここで viewBox が広がった）
  await page.evaluate(() => window.__thSetTestPersonTargets({
    candidates: [{ x: 1.2, y: 0.4 }, { x: 6, y: 0 }],
    selected_index: -1, confidence: 0.87, is_lost: false, lost_reason: '',
  }))
  await expect(page.getByTestId('radar-cand-1')).toHaveAttribute('data-outside', 'true')
  await expect(slider, '遠い候補で範囲が変わった').toHaveValue('3')
  await expect(page.getByTestId('radar-range-label')).toHaveText('3 m')
  expect(await page.getByTestId('radar').getAttribute('viewBox'), 'viewBox が候補に合わせて変わった').toBe(vbBefore)
})

test('縁の印を押すと ui.select_target が出る／選択中は反転', async ({ page }) => {
  await openS10(page, {
    targets: {
      candidates: [{ x: 1.2, y: 0.4 }, { x: 6, y: 1 }],
      selected_index: -1, confidence: 0.87, is_lost: false, lost_reason: '',
    },
  })
  const edge = page.getByTestId('radar-cand-1')
  await expect(edge).toHaveAttribute('data-outside', 'true')
  await edge.click()
  const calls = await page.evaluate(() => window.__thTriggerCalls ?? [])
  const sel = calls.find((c) => c.trigger === 'ui.select_target')
  expect(sel, '縁の印のタップが ui.select_target を送っていない').toBeTruthy()
  expect(sel.argJson).toEqual({ index: 1 })

  // 選択中にすると三角が反転（濃い地）になる
  await page.evaluate(() => window.__thSetTestPersonTargets({
    candidates: [{ x: 1.2, y: 0.4 }, { x: 6, y: 1 }],
    selected_index: 1, confidence: 0.87, is_lost: false, lost_reason: '',
  }))
  const fill = await page.locator('[data-testid="radar-cand-1"] .rv-tri')
    .evaluate((e) => getComputedStyle(e).fill)
  expect(fill, '選択中の縁の印が反転していない').toBe('rgb(26, 26, 26)')
})

test('範囲を画面ごとに覚え、開き直しても保つ', async ({ page }) => {
  await openS10(page)
  await page.getByTestId('radar-range-slider').fill('5')
  await expect(page.getByTestId('radar-range-label')).toHaveText('5 m')
  const saved = await page.evaluate(() => localStorage.getItem('th.radarRange.s10'))
  expect(saved, 'S-10 の範囲が localStorage に保存されていない').toBe('5')
  await page.reload()
  await page.locator('#s10').waitFor()
  await expect(page.getByTestId('radar-range-label'), '開き直すと範囲が既定に戻った').toHaveText('5 m')
})

test('壊れた保存値は既定（3 m）に戻す', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('th.radarRange.s10', '壊れてる')
  })
  await openS10(page)
  await expect(page.getByTestId('radar-range-label')).toHaveText('3 m')
})

test('S-10 に LiDAR の点と経路の線が出て、空の Path で消える', async ({ page }) => {
  await openS10(page)
  await expect(page.getByTestId('radar-scan-points')).toBeVisible()
  const dots = await page.locator('[data-testid="radar-scan-points"] circle').count()
  expect(dots, 'スキャンの点が描かれていない').toBeGreaterThan(0)
  await expect(page.getByTestId('radar-path')).toBeVisible()

  // 空の Path（機体がもう経路を出していない）では線を描かない
  await page.evaluate(() => window.__thSetTestFollowPath({ header: { frame_id: 'base_link' }, poses: [] }))
  await expect(page.getByTestId('radar-path')).toHaveCount(0)
})

// 差し戻し (1): S-12 でも点と線を縛る（入口 ROUTE_SEL と記録中 REC の両方）。
// S10Follow だけを縛ると S12TeachFollow の配線が消えても緑になるため。
async function openS12(page, state) {
  await page.addInitScript(({ s, p, sc }) => {
    window.__thTestState = s
    window.__thTestScreen = 'S12'
    window.__thTestPersonTargets = {
      candidates: [{ x: 1.2, y: 0.4 }, { x: -0.8, y: 0.6 }],
      selected_index: 0, confidence: 0.87, is_lost: false, lost_reason: '',
    }
    window.__thTestRouteCatalog = [
      { id: 'route_a', name: '廊下の往復', length_m: 12.3, point_count: 40, start_yaw: 0, recorded_at: 0 },
    ]
    window.__thTestFollowPath = p
    window.__thTestScan = sc
  }, {
    s: { mode: 'TEACH_FOLLOW', state, tracker_enabled: true },
    p: PATH, sc: SCAN,
  })
  await page.goto('/')
  await page.locator('#s12').waitFor()
}

for (const state of ['ROUTE_SEL', 'REC']) {
  test(`S-12（${state}）に LiDAR の点と経路の線が出て、空の Path で消える`, async ({ page }) => {
    await openS12(page, state)
    await expect(page.getByTestId('radar')).toBeVisible()
    await expect(page.getByTestId('radar-scan-points'), 'S-12 にスキャンの点が出ていない').toBeVisible()
    const dots = await page.locator('[data-testid="radar-scan-points"] circle').count()
    expect(dots, 'S-12 のスキャンの点が描かれていない').toBeGreaterThan(0)
    await expect(page.getByTestId('radar-path'), 'S-12 に経路の線が出ていない').toBeVisible()

    await page.evaluate(() => window.__thSetTestFollowPath({ header: { frame_id: 'base_link' }, poses: [] }))
    await expect(page.getByTestId('radar-path'), '空の Path で S-12 の線が残った').toHaveCount(0)
  })
}

// 差し戻し (2): ピンチの配線を縛る。純関数（radarRangeForPinch）の単体試験だけでは、
// 部品の setRange(radarRangeForPinch(...)) が消えても緑だった。
// 2 本の pointerdown（pointerId を分ける）→ pointermove で間隔を変え、
// 広げると範囲が小さく（拡大）・狭めると大きくなることを輪の数字で確かめる。
test('ピンチで広げると範囲が小さく、狭めると大きくなる', async ({ page }) => {
  await openS10(page)
  const label = page.getByTestId('radar-range-label')
  await expect(label).toHaveText('3 m')
  const box = await page.getByTestId('radar').boundingBox()
  const cx = box.x + box.width / 2
  const cy = box.y + box.height / 2
  const send = (type, id, x, y) => page.evaluate(([ty, pid, px, py]) => {
    const svg = document.querySelector('[data-testid="radar"]')
    svg.dispatchEvent(new PointerEvent(ty, { pointerId: pid, clientX: px, clientY: py, bubbles: true, cancelable: true }))
  }, [type, id, x, y])
  // 2 本指を置く（間隔 50px）→ 2 本目を右へ動かして間隔 100px に広げる: 範囲は半分（3 m → 1.5 m）
  await send('pointerdown', 1, cx - 25, cy)
  await send('pointerdown', 2, cx + 25, cy)
  await send('pointermove', 2, cx + 75, cy)
  await expect(label, 'ピンチで広げても範囲が小さくならない').toHaveText('1.5 m')
  // さらに狭めて間隔 25px にする: 範囲は 2 倍（3 m → 6 m）
  await send('pointermove', 2, cx, cy)
  await expect(label, 'ピンチで狭めても範囲が大きくならない').toHaveText('6 m')
  await send('pointerup', 2, cx, cy)
  await send('pointerup', 1, cx - 25, cy)
})

test('S-20 のレーダーには点も線も出ない（スライダはある）', async ({ page }) => {
  await page.addInitScript(({ p, s }) => {
    window.__thTestFollowPath = p
    window.__thTestScan = s
  }, { p: PATH, s: SCAN })
  await gotoScreenWithOnsite(page, 'S20',
    { mode: 'PREP', state: 'MAPPING', tracker_enabled: true },
    {
      targets: {
        candidates: [{ x: 1.2, y: 0.4 }], selected_index: 0,
        confidence: 0.87, is_lost: false, lost_reason: '',
      },
      mappingActive: true,
    })
  await page.locator('#s20').waitFor()
  await page.locator('[data-testid="s20-method-person"]').click()
  await expect(page.getByTestId('radar')).toBeVisible()
  await expect(page.getByTestId('radar-range-slider')).toBeVisible()
  await expect(page.getByTestId('radar-scan-points'), 'S-20 にスキャンの点が出た').toHaveCount(0)
  await expect(page.getByTestId('radar-path'), 'S-20 に経路の線が出た').toHaveCount(0)
})
