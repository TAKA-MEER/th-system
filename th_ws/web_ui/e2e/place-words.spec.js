// e2e/place-words.spec.js — D150・D151（Spec-webui.md §6.1・§8.1）。
//   ・名前を付けていないピンは「地点 N」「待機場所」と出し、id（home・panel_N）はどこにも出さない
//   ・画面の文字・aria-label・title・説明のどこにも「配電盤」「盤」が無い
// 画面の一覧は helpPlaceCases.js（説明のある全部の場面）を使い、ピンは名前の無いものにする。
import { test, expect } from '@playwright/test'
import { CASES, PINS, openCase, showHelp, hideHelp } from './helpPlaceCases.js'
import {
  gotoScreenWithOnsite, onsiteServiceCalls, setTestOnsitePins, setTestPanelProgress,
  panelProgress, unlockOnsiteVenueMap,
} from './helpers.js'

const BANNED = /盤|panel_\d|\bhome\b|HOME/
const IDS = { h1: 'home', p1: 'panel_1', p2: 'panel_2', p3: 'panel_3' }
const BARE = PINS.map((p) => ({ ...p, id: IDS[p.id], name: '' }))
const bareStep = (s) => (typeof s === 'string' ? s.replace('map-pin-p2', 'map-pin-panel_2') : s)
// 呼び出しの記録（window.__th…）は文字ではないので、DOM に出ているものだけを集める
const collect = (page) => page.evaluate(() => {
  const out = []
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  while (walk.nextNode()) {
    const n = walk.currentNode
    if (!n.parentElement.closest('script, style')) out.push(n.textContent)
  }
  for (const el of document.body.querySelectorAll('*')) {
    for (const a of ['aria-label', 'title', 'placeholder', 'alt', 'value']) {
      const v = el.getAttribute(a)
      if (v) out.push(v)
    }
  }
  return out.map((s) => s.trim()).filter(Boolean)
})
const bad = (texts) => [...new Set(texts.filter((s) => BANNED.test(s)))]

const EXTRA = [
  ['S-21 移動', 'S21', { mode: 'PANEL_NAV', state: 'NAV', tracker_enabled: true },
    { __thTestOnsitePins: BARE, __thTestPlannedPath: [{ x: 0.6, y: 0.8 }, { x: 4.2, y: 1.4 }] }, [], []],
  ['S-21 到着', 'S21', { mode: 'AT_PANEL', state: 'IDLE_P', tracker_enabled: true },
    { __thTestOnsitePins: BARE, __thTestPanelProgress: panelProgress('HOME', 'home', { visited: ['panel_3'], last: 'panel_3' }) }, [], []],
  ['S-21 ピン無し', 'S21', { mode: 'AT_HOME', tracker_enabled: true }, { __thTestOnsitePins: [] }, [], []],
]

for (const c of [...CASES, ...EXTRA]) {
  test(`「盤」と内部の番号が出ない: ${c[0]}`, async ({ page }) => {
    const [name, screen, state, seeds, steps, keys] = c
    const bare = seeds.__thTestOnsitePins?.length ? { __thTestOnsitePins: BARE } : {}
    await openCase(page, [name, screen, state, seeds, steps.map(bareStep), keys], 'normal', bare)
    const texts = await collect(page)
    for (const key of keys) {
      if (!await showHelp(page, key)) continue // 鍵の有無は help-place.spec.js が見る
      texts.push(...await collect(page))
      await hideHelp(page)
    }
    const legend = page.locator('[data-testid$="-map-tools"] button[aria-expanded="false"]')
    if (await legend.count()) {
      await legend.first().dispatchEvent('click') // 窓や説明に隠れていても開いて読む
      texts.push(...await collect(page))
    }
    expect(texts.length).toBeGreaterThan(3)
    expect(bad(texts)).toEqual([])
  })
}

// ── 番号と名前がそろう ────────────────────────────────
const NAMED = BARE.map((p) => (p.id === 'panel_3' ? { ...p, name: '北の扉' } : p))
const MAP = CASES.find((c) => c[0] === 'S-20 地図')[3].__thTestOnsiteMap
const BASE = { pins: NAMED, routeMap: MAP, mappingActive: true, editPin: { success: true, message: '' } }
const label = (page, s, id) => page.getByTestId(`${s}-map-pin-label-${id}`)
const num = (page, s, id) => page.getByTestId(`${s}-map-pin-order-${id}`)

test('順番の入れ替えと削除のあと、印の番号・名前・吹き出し・名前の欄がそろい、付けた名前は残る', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', { mode: 'PREP', state: 'MAPPING', tracker_enabled: true }, BASE)
  await expect(label(page, 's20', 'home')).toHaveText('待機場所')
  await expect(label(page, 's20', 'panel_2')).toHaveText('地点 2')
  await page.getByTestId('s20-map-pin-panel_2').click()
  await expect(page.getByTestId('s20-pin-name-panel_2')).toHaveText('地点 2')
  await expect(page.getByTestId('s20-pin-edit-name')).toHaveValue('')
  await expect(page.getByTestId('s20-pin-edit-name')).toHaveAttribute('placeholder', '地点 2')

  await setTestOnsitePins(page, [NAMED[0], NAMED[3], NAMED[2], NAMED[1]])
  await expect(label(page, 's20', 'panel_3')).toHaveText('北の扉')
  await expect(num(page, 's20', 'panel_3')).toHaveText('1')
  await expect(label(page, 's20', 'panel_1')).toHaveText('地点 3')
  await expect(num(page, 's20', 'panel_1')).toHaveText('3')

  await setTestOnsitePins(page, [NAMED[0], NAMED[2], NAMED[1]])
  await expect(label(page, 's20', 'panel_2')).toHaveText('地点 1')
  await expect(num(page, 's20', 'panel_2')).toHaveText('1')
  await expect(page.getByTestId('s20-pin-name-panel_2')).toHaveText('地点 1')
  await expect(page.getByTestId('s20-pin-edit-name')).toHaveAttribute('placeholder', '地点 1')
})

test('名前の欄を空（空白だけ）にして確定すると、機体へは空文字を送る。自動の名前は送らない', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', { mode: 'PREP', state: 'MAPPING', tracker_enabled: true }, BASE)
  await page.getByTestId('s20-map-pin-panel_3').click()
  await expect(page.getByTestId('s20-pin-edit-name')).toHaveValue('北の扉')
  await page.getByTestId('s20-pin-edit-name').fill('　 ')
  await page.getByTestId('s20-pin-rename').click()
  await page.getByTestId('s20-map-pin-panel_1').click()
  await page.getByTestId('s20-pin-rename').click()
  const sent = (await onsiteServiceCalls(page)).filter((c) => c.service === '/onsite/edit_pin')
  expect(sent.map((c) => [c.request.id, c.request.new_name])).toEqual([['panel_3', ''], ['panel_1', '']])
})

test('試験（当日）の右列・次の地点・吹き出しも番号と名前がそろう', async ({ page }) => {
  // AT_PANEL では「会場地図を開く」が押せないので、機体が読み込み済みと伝えた状態で開く
  await page.addInitScript(() => {
    window.__thTestMapSession = { slot: 'VENUE', mode: 'LOCALIZING', dirty: false, instance_id: 'v1', view_rotation_deg: 0 }
  })
  await gotoScreenWithOnsite(page, 'S21', { mode: 'AT_PANEL', state: 'IDLE_P', tracker_enabled: true }, {
    pins: NAMED, routeMap: MAP,
    panelProgress: panelProgress('PANEL', 'panel_2', { visited: ['panel_1'], last: 'panel_1' }),
  })
  await expect(page.getByTestId('s21-next-panel-name')).toHaveText('地点 2 へ')
  await expect(page.locator('#s21')).toContainText('地点 1 に到着')
  await setTestOnsitePins(page, [NAMED[0], NAMED[2], NAMED[1], NAMED[3]])
  await expect(page.getByTestId('s21-next-panel-name')).toHaveText('地点 1 へ')
  await expect(page.locator('#s21')).toContainText('地点 2 に到着')
  await expect(label(page, 's21', 'panel_2')).toHaveText('地点 1')
  await page.getByTestId('s21-map-pin-panel_1').click()
  await expect(page.getByTestId('s21-pin-bubble-name')).toHaveText('地点 2')
  await setTestPanelProgress(page, panelProgress('PANEL', 'panel_3', { last: 'panel_1' }))
  await expect(page.getByTestId('s21-next-panel-name')).toHaveText('北の扉 へ')
  await setTestPanelProgress(page, panelProgress('HOME', 'home', { last: 'panel_3' }))
  await expect(page.getByTestId('s21-next-panel-name')).toHaveText('最後の地点なので 待機場所 へ')
})

test('機体が番号を隠しても、自動の名前には番号を添えない（付けた名前には添える）', async ({ page }) => {
  // map-marks.spec.js と同じ配置: 地点の少し下に着くと、下の名前と番号に重なる
  const pin = (id, name, kind, x, y) => ({
    id, name, kind, registered_at: '', pose: { position: { x, y, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
  })
  for (const [name, expected] of [['', '地点 1'], ['北の扉', '1　北の扉']]) {
    await gotoScreenWithOnsite(page, 'S21', { mode: 'IDLE', state: 'NONE' }, {
      pins: [pin('home', '', 'HOME', 1.5, 1.5), pin('panel_1', name, 'PANEL', 4.2, 2.4)], routeMap: MAP,
      openVenueMap: { success: true, message: '' }, pose: { x: 2, y: 4, yaw: 0, frame: 'map' },
    })
    if (await page.getByTestId('s21-map-gate-open').count()) await unlockOnsiteVenueMap(page)
    const l = label(page, 's21', 'panel_1')
    await expect(l).toHaveAttribute('data-side', 'below')
    await page.evaluate(() => window.__thSetTestRoutePose({ x: 4.2, y: 2.15, yaw: 0, frame: 'map' }))
    await expect(l).not.toHaveAttribute('data-side', 'below')
    await expect(l).toHaveText(expected)
    await page.evaluate(() => sessionStorage.clear())
  }
})
