// e2e/save-left-d160.spec.js — 保存は左上（D160）、手動系に停止ボタンなし（D162）。Spec-webui §3.4・§3.6・§3.10。
// スティック・スライダ・速度の段の位置は jog-geometry-d162.spec.js。
import { test, expect } from '@playwright/test'
import { ONSITE } from './helpPlaceCases.js'
import { downOnStick } from './helpers.js'

const T = { tracker_enabled: true, auto_brake: true, since: { sec: 1000, nanosec: 0 } }
const S11 = ['S11', { mode: 'MANUAL', state: 'RUN', ...T }]
const S12 = ['S12', { mode: 'TEACH_FOLLOW', state: 'REC', ...T }]
const S13 = ['S13', { mode: 'TEACH_MANUAL', state: 'REC', ...T }]
const S20 = ['S20', { mode: 'PREP', state: 'MAPPING', unsaved: ['venue_map'], ...T }]
const amount = (recorded_m, elapsed_sec, more = {}) => ({ recorded_m, elapsed_sec, points: recorded_m ? 80 : 0, saved: false, ...more })
const SIZES = [['横長', { width: 1280, height: 720 }], ['縦長', { width: 960, height: 1280 }]]

async function open(page, [screen, state], { status = amount(8.6, 115), font = 'normal', size } = {}) {
  if (size) await page.setViewportSize(size)
  await page.addInitScript(({ s, scr, st, f, seeds }) => {
    localStorage.setItem('th.fontScale', f)
    Object.assign(window, seeds)
    window.__thTestState = s
    window.__thTestScreen = scr
    window.__thTestMappingActive = true
    window.__thTestRouteStatus = st
    window.__thTestTrigger = { 'ui.save': { accepted: true } }
  }, { s: state, scr: screen, st: status, f: font, seeds: ONSITE })
  await page.goto('/')
  await page.locator('.g-drv').waitFor()
}
const setState = (page, patch) => page.evaluate((p) => window.__thSetTestState(p), patch)
const setAmount = (page, m, s) => page.evaluate((v) => window.__thSetTestRouteStatus(v), amount(m, s))
const calls = (page) => page.evaluate(() => (window.__thTriggerCalls ?? []).map((c) => c.trigger))
const box = async (page, id) => page.getByTestId(id).boundingBox()

test('保存は「終了」のすぐ右で、S-12・S-13・S-20 とも同じ位置・同じ高さ', async ({ page }) => {
  const at = []
  for (const s of [S12, S13, S20]) {
    const p = s[0].toLowerCase()
    await open(page, s)
    const fin = await box(page, `${p}-finish`)
    const save = await box(page, `${p}-save`)
    expect(save.x - (fin.x + fin.width), `${p}: 終了のすぐ右でない`).toBeCloseTo(12, 0)
    expect(Math.abs(save.y - fin.y), `${p}: 終了と段が違う`).toBeLessThanOrEqual(1)
    await expect(page.locator(`.rcol [data-testid="${p}-save"]`)).toHaveCount(0)
    at.push([save.x, save.y, save.height].map(Math.round))
  }
  expect(at[1]).toEqual(at[0])
  expect(at[2]).toEqual(at[0])
})

test('教示は「ここを終点にして保存」と経路の量を 1 つの枠に、この順で置く', async ({ page }) => {
  for (const s of [S12, S13]) {
    const p = s[0].toLowerCase()
    await open(page, s)
    const group = page.locator('.opbar').getByTestId(`${p}-teach-save`)
    await expect(group.getByTestId(`${p}-save`)).toHaveText('ここを終点にして保存')
    await expect(group.getByTestId(`${p}-record-amount`)).toHaveText('経路8.6 m　1:55')
    const save = await box(page, `${p}-save`)
    const val = await box(page, `${p}-record-amount`)
    expect(val.x).toBeGreaterThanOrEqual(save.x + save.width)
    // 一時停止しても量は残り、ボタンも押せる
    await setState(page, { state: 'PAUSE' })
    await expect(group.getByTestId(`${p}-record-amount-value`)).toHaveText('8.6 m　1:55')
    await expect(group.getByTestId(`${p}-save`)).not.toHaveAttribute('aria-disabled', 'true')
  }
})

test('S-12 の右列 ① は S-10 と同じ「対象まで」', async ({ page }) => {
  await open(page, S12)
  await expect(page.locator('#s12 [data-pos="where"]')).toHaveText('対象まで1.3 m')
  await page.evaluate(() => window.__thSetTestPersonTargets({ candidates: [], selected_index: -1, confidence: 0, is_lost: true, lost_reason: '' }))
  await expect(page.locator('#s12 [data-pos="where"]')).toHaveText('対象を選んでいません')
})

test('S-20 の「待機場所に戻る」は右列の幅いっぱい', async ({ page }) => {
  await open(page, S20)
  const btn = await box(page, 's20-return-home')
  const col = await page.locator('#s20 [data-pos="ops"]').boundingBox()
  expect(Math.abs(btn.width - col.width)).toBeLessThanOrEqual(1)
})

for (const [s, states] of [[S11, ['RUN', 'PAUSE']], [S13, ['ROUTE_SEL', 'PAUSE', 'REC', 'SAVED']]]) {
  test(`${s[0]} の右列は手動だけ（停止・保存・古い操作カードを置かない）`, async ({ page }) => {
    await open(page, s)
    for (const state of states) {
      await setState(page, { state })
      await expect(page.locator('.rjog .stick')).toBeVisible()
      await expect(page.locator('.rops button')).toHaveCount(0)
      expect((await page.locator('.rops').innerText()).trim(), state).toBe('')
      await expect(page.getByRole('button', { name: '停止する' })).toHaveCount(0)
      await expect(page.locator('.card.ops, .g-drv [role=tab]')).toHaveCount(0)
    }
  })
}

test('S-13: 走っている間でも、保存は 1 回で送る（先に止めなくてよい）', async ({ page }) => {
  await open(page, S13)
  await page.getByTestId('s13-save').click()
  expect((await calls(page)).filter((c) => c !== 'ui.screen')).toEqual(['ui.save'])
})

test('S-13: 選んだ直後は量 0・保存は押せず理由を出し、倒すと始まることを案内する', async ({ page }) => {
  await open(page, [S13[0], { ...S13[1], state: 'PAUSE' }], { status: amount(0, 0) })
  await expect(page.getByTestId('s13-record-amount-value')).toHaveText('0.0 m　0:00')
  await expect(page.getByTestId('s13-start-hint')).toHaveText('スティックを倒すと、経路を作り始めます')
  await page.getByTestId('s13-save').click({ force: true })
  await expect(page.getByTestId('s13-save-reason')).toBeVisible()
  expect(await calls(page)).not.toContain('ui.save')

  // 倒した瞬間（量がまだ 0）に案内が消え、保存できる
  await setState(page, { state: 'REC' })
  await expect(page.getByTestId('s13-start-hint')).toHaveCount(0)
  await expect(page.getByTestId('s13-save')).not.toHaveAttribute('aria-disabled', 'true')

  // その場で回っただけ（距離 0・時間あり）で手を離しても、案内は出直さない
  await setAmount(page, 0, 0.4)
  await setState(page, { state: 'PAUSE' })
  await expect(page.locator('#modePill')).toHaveText(/一時停止中/)
  await expect(page.getByTestId('s13-start-hint')).toHaveCount(0)
  await expect(page.getByTestId('s13-save')).not.toHaveAttribute('aria-disabled', 'true')
})

test('S-13: 量が届いていない間は「まだ始めていない」と決めつけない', async ({ page }) => {
  await open(page, [S13[0], { ...S13[1], state: 'PAUSE' }], { status: null })
  await expect(page.getByTestId('s13-record-amount-value')).toHaveText('--')
  await expect(page.getByTestId('s13-start-hint')).toHaveCount(0)
  await expect(page.getByTestId('s13-save')).not.toHaveAttribute('aria-disabled', 'true')
})

test('経路を選ぶ前は、前の経路の量を出さない', async ({ page }) => {
  for (const s of [S12, S13]) {
    const p = s[0].toLowerCase()
    await open(page, [s[0], { ...s[1], state: 'ROUTE_SEL' }], { status: amount(42, 300, { saved: true }) })
    await expect(page.getByTestId(`${p}-record-amount-value`)).toHaveText('0.0 m　0:00')
    await expect(page.getByTestId(`${p}-save`)).toHaveAttribute('aria-disabled', 'true')
  }
})

test('S-13: 手を離す・倒すをくり返しても、帯と主表示の札は出入りしない', async ({ page }) => {
  await open(page, S13)
  await page.evaluate(() => {
    window.__seen = []
    const look = () => { for (const e of document.querySelectorAll('#stateBand [data-key], .drv-notes > *')) window.__seen.push(e.textContent) }
    new MutationObserver(look).observe(document.getElementById('app'), { subtree: true, childList: true, characterData: true })
  })
  for (let i = 0; i < 4; i += 1) {
    await setState(page, { state: 'PAUSE', since: { sec: 1001 + 2 * i, nanosec: 0 } })
    await expect(page.locator('#modePill')).toHaveText(/一時停止中/)
    await page.waitForTimeout(150)
    await setState(page, { state: 'REC', since: { sec: 1002 + 2 * i, nanosec: 0 } })
    await expect(page.locator('#modePill')).not.toHaveText(/一時停止中/)
    await page.waitForTimeout(150)
  }
  expect(await page.evaluate(() => window.__seen)).toEqual([])
})

test('S-20: スティックに触れている間は保存できず、理由を出す。離せば保存できる（A-9）', async ({ page }) => {
  await open(page, S20)
  const save = page.getByTestId('s20-save')
  await expect(save).not.toHaveAttribute('aria-disabled', 'true')
  await downOnStick(page, page.locator('.rjog .stick'))
  await expect(save).toHaveAttribute('aria-disabled', 'true')
  await save.dispatchEvent('click')
  await expect(page.getByTestId('s20-save-reason')).toContainText('スティックに触れている間は保存できません')
  await page.mouse.up()
  await expect(save).not.toHaveAttribute('aria-disabled', 'true')
})

test('S-20: 「未保存」が出入りしても、操作バーの並びは動かない', async ({ page }) => {
  await open(page, S20)
  const xs = () => page.locator('.opbar button').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().x)))
  const save = await box(page, 's20-save')
  const pill = await box(page, 's20-unsaved')
  expect(pill.x - (save.x + save.width), '印が保存に添っていない').toBeLessThanOrEqual(14)
  const before = await xs()
  await setState(page, { unsaved: [] })
  await expect(page.getByTestId('s20-unsaved')).toHaveCount(0)
  await expect(page.locator('.opbar').getByText('未保存')).toBeHidden()
  expect(await xs()).toEqual(before)
})

for (const [orientation, size] of SIZES) {
  for (const font of ['normal', 'xlarge']) {
    test(`左上の操作バーは 1 段で、重ならず切れない（${orientation}・文字 ${font}）`, async ({ page }) => {
      const cases = [
        [S11, undefined], [S12, amount(999.9, 5999)], [S13, amount(999.9, 5999)],
        [[S13[0], { ...S13[1], state: 'PAUSE' }], amount(0, 0)], [S20, undefined],
      ]
      for (const [s, status] of cases) {
        await open(page, s, { status, font, size })
        const bad = await page.locator('.opbar').evaluate((bar) => {
          const b = bar.getBoundingClientRect()
          const parts = [...bar.querySelectorAll('button, .cap, .pill:not(.gap), .teachsave .amount b')]
            .filter((e) => e.getBoundingClientRect().width > 2 && !e.closest('.pill[data-testid$="-auto-brake"]'))
            .map((e) => ({ e, r: e.getBoundingClientRect(), name: e.dataset.testid || e.textContent }))
            .sort((x, y) => x.r.left - y.r.left)
          const out = []
          parts.forEach(({ e, r, name }, i) => {
            if (r.left < b.left + 10 || r.right > b.right - 10) out.push(`${name}: 端から出る ${r.left}..${r.right}`)
            if (r.top < b.top || r.bottom > b.bottom) out.push(`${name}: 段から出る`)
            if (e.scrollWidth > e.clientWidth + 1 && e.clientWidth) out.push(`${name}: 文字が切れる`)
            if (i && r.left < parts[i - 1].r.right + 1 && !(e.previousElementSibling === parts[i - 1].e && e.className.includes('side'))) out.push(`${name}: ${parts[i - 1].name} と重なる`)
          })
          if (parts.length < 4) out.push(`部品が足りない ${parts.length}`)
          return out
        })
        expect(bad, `${s[0]} ${s[1].state}`).toEqual([])
      }
    })
  }
}
