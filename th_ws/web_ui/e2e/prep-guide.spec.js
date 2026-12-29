// e2e/prep-guide.spec.js — 試験準備の手順の案内（Spec-webui §3.3.6。D140）。
// 判定は test/unit/prep-guide.test.js。ここは帯の見た目・知らせとの重なり・機体の応答とのつなぎ込み。
import { test, expect } from '@playwright/test'
import { ONSITE, PINS } from './helpPlaceCases.js'

const HOME = PINS[0]
const PANELS = PINS.slice(1)
const PREP = { mode: 'PREP', state: 'MAPPING', tracker_enabled: true, auto_brake: true, unsaved: ['venue_map'] }
const VENUE = (over) => ({ slot: 'VENUE', mode: 'MAPPING', dirty: true, instance_id: 'v1', view_rotation_deg: 0, ...over })
const SIZES = { 横長: { width: 1280, height: 720 }, 縦長: { width: 800, height: 1280 } }
const guide = (page) => page.getByTestId('prep-guide')
const form = (page) => page.evaluate(() => document.getElementById('faultBox').dataset.guide)

// step: 1〜4・'done'（全部済み）・null（案内なしで開く）
async function open(page, { state = {}, pins = PINS, step = null, seed = {}, font = 'normal', mapping = true } = {}) {
  await page.addInitScript(({ state: s, seed: sd, step: n, font: f, mapping: m, hasPins }) => {
    window.__thTestScreen = 'S20'
    window.__thTestState = s
    window.__thTestMappingActive = m
    window.__thTestServices = { '/slam_control/set_mapping': { success: true } }
    window.__thTestTrigger = { 'ui.save': { accepted: true, reject_reason_key: '' } }
    Object.assign(window, sd)
    if (window.localStorage.getItem('seeded')) return // 読み込み直しでは覚えたものを使う
    window.localStorage.setItem('seeded', '1')
    window.localStorage.setItem('th.fontScale', f)
    if (n) {
      const done = n === 'done'
      window.localStorage.setItem('th.prepGuide', JSON.stringify({
        shown: true, step: done ? null : n, step2Done: done || n > 2, step3Done: done || n > 3, savedOk: done, hadPins: hasPins,
      }))
    }
  }, { state: { ...PREP, ...state }, seed: { ...ONSITE, __thTestOnsitePins: pins, ...seed }, step, font, mapping, hasPins: pins.length > 0 })
  await page.goto('/')
  await page.locator('#s20').waitFor()
}
const set = (page, name, value) => page.evaluate(([n, v]) => window[n](v), [name, value])
const setPins = (page, pins) => set(page, '__thSetTestOnsitePins', pins)
const setFaults = (page, types) => set(page, '__thSetTestActiveFaults', { types })
const setState = (page, over) => set(page, '__thSetTestState', { ...PREP, ...over })
const saveFailed = (page) => set(page, '__thSetTestSystemEffect', { name: 'guide', dest: 'WebUI', args_json: JSON.stringify({ key: 'venue_save_failed' }) })
const expectStep = (page, n) => expect(guide(page)).toHaveAttribute('data-step', String(n))
const doneSteps = (page) => page.locator('.pg-n.done').evaluateAll((els) => els.map((e) => Number(e.dataset.testid.at(-1))))
const frames = (page) => page.getByTestId('guide-frame').evaluateAll((els) => els.map((e) => e.dataset.target).sort())

// 番号・ボタン・名前が切れず、互いに重ならない
async function problems(page) {
  return page.evaluate(() => {
    const out = []
    const seen = (sel) => [...document.querySelectorAll(sel)].filter((e) => e.getClientRects().length)
    const box = document.getElementById('faultBox').getBoundingClientRect()
    const pg = seen('.pg')[0].getBoundingClientRect()
    const estop = document.querySelector('.estop-plate').getBoundingClientRect()
    const parts = seen('.pg-art, .pg-n, .pg-name > *, .pg-text, .pg-act, .pg-mini')
    const R = (e) => e.getBoundingClientRect()
    const hit = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1
    parts.forEach((e, i) => {
      const r = R(e)
      const ok = e.querySelector?.('.pg-ok') // ✓ は番号の字に重ねない
      if (ok && R(ok).left < r.left + r.width * 0.6) out.push('✓ が番号の字に重なる')
      if (r.left < pg.left - 1 || r.right > pg.right + 1 || r.top < pg.top - 1 || r.bottom > pg.bottom + 1) out.push(`${e.className || e.tagName} が枠の外`)
      if (!e.matches('.pg-art, .pg-n') && e.scrollWidth > e.clientWidth + 1 && e.clientWidth) out.push(`${e.className || e.tagName} の字が切れる`)
      parts.slice(i + 1).forEach((o) => { if (hit(r, R(o))) out.push(`${e.className} と ${o.className} が重なる`) })
    })
    if (pg.bottom > box.bottom + 1 || pg.top < box.top - 1) out.push('帯の高さを超える')
    if (hit(pg, estop)) out.push('非常停止に重なる')
    // 知らせの名前は全部見える
    seen('#stateBand .bi-name, #stateBand .bk-act').forEach((e) => {
      const r = R(e)
      if (hit(r, pg)) out.push(`知らせ「${e.textContent}」に案内が重なる`)
      if (r.right > box.right + 1 || r.bottom > box.bottom + 1 || r.left < box.left - 1 || r.top < box.top - 2 || e.scrollWidth > e.clientWidth + 1) out.push(`知らせ「${e.textContent}」が切れる`)
    })
    return out
  })
}
const numberRects = (page) => page.locator('.pg-n').evaluateAll((els) => els.map((e) => {
  const r = e.getBoundingClientRect()
  return [r.x, r.y, r.width]
}))

for (const [dir, viewport] of Object.entries(SIZES)) {
  for (const font of ['normal', 'large', 'xlarge']) {
    test.describe(`${dir}・${font}`, () => {
      test.use({ viewport })

      test('番号の位置は、手順・✓・件数で動かない', async ({ page }) => {
        await open(page, { step: 1, pins: [], font })
        await expectStep(page, 1)
        const first = await numberRects(page)
        const check = async (what) => {
          expect(await problems(page), what).toEqual([])
          const now = await numberRects(page)
          now.forEach((r, i) => r.forEach((v, k) => expect(Math.abs(v - first[i][k]), `${what}: 番号 ${i + 1}`).toBeLessThanOrEqual(1)))
        }
        for (const count of [0, 2, 12]) {
          await setPins(page, count ? [HOME, ...Array.from({ length: count }, (_, i) => ({ ...PANELS[0], id: `q${i}`, name: `盤${i}` }))] : [])
          for (const n of [1, 2, 3, 4]) {
            await page.getByTestId(`prep-guide-${n}`).click()
            await expectStep(page, n)
            await check(`手順 ${n}・${count} 件`)
          }
        }
        await expect(page.locator('.pg-n.done')).not.toHaveCount(0)
      })

      test('知らせが先。重なっても知らせは縮まず、消えたら元へ戻る', async ({ page }) => {
        await open(page, { step: 2, font })
        expect(await form(page)).toBe('full')
        await expect(page.locator('.pg-art')).toBeVisible()

        await setFaults(page, ['LIDAR_LOST'])
        await expect.poll(() => form(page)).toBe('compact')
        await expect(page.locator('.pg-art')).toBeHidden()
        await expect(page.locator('.pg-text')).toBeHidden()
        await expect(page.locator('.pg-n:visible')).toHaveCount(4)
        await expect(page.getByTestId('prep-guide-name')).toContainText('地点を登録')
        await expect(page.getByTestId('prep-guide-act')).toBeVisible()
        expect(await problems(page)).toEqual([])
        // 知らせは横長は左、縦長は上
        const bi = await page.locator('#stateBand .bi').boundingBox()
        const pg = await guide(page).boundingBox()
        if (dir === '横長') expect(bi.x + bi.width).toBeLessThanOrEqual(pg.x + 1)
        else expect(bi.y + bi.height).toBeLessThanOrEqual(pg.y + 1)

        await setFaults(page, ['LIDAR_LOST', 'ESP32_DISCONNECTED'])
        await expect.poll(() => form(page)).toBe('mini')
        await expect(page.getByTestId('prep-guide-mini')).toHaveText('手順2 / 4')
        await expect(page.locator('.pg-n:visible')).toHaveCount(0)
        expect(await problems(page)).toEqual([])

        await setState(page, { auto_brake: false })
        await expect(page.locator('[data-key="auto_brake_off"]')).toBeVisible()
        expect(await problems(page)).toEqual([])

        await setState(page, {})
        await setFaults(page, [])
        await expect.poll(() => form(page)).toBe('full')
        expect(await problems(page)).toEqual([])
      })
    })
  }

  test.describe(`${dir}`, () => {
    test.use({ viewport })

    test('案内を出しても、帯の高さと非常停止は変わらない', async ({ page }) => {
      await open(page)
      const rect = () => page.evaluate(() => ['#hdr', '.estop-plate', '#faultBox'].map((s) => {
        const r = document.querySelector(s).getBoundingClientRect()
        return [r.x, r.y, r.width, r.height].map(Math.round)
      }))
      const before = await rect()
      await page.getByTestId('help-q').click()
      await expect(guide(page)).toBeVisible()
      expect(await rect()).toEqual(before)
    })

    // 塞がれの知らせは試験の画面で出るので、案内は種で重ねる
    for (const [name, faults, brake, want] of [
      ['塞がれだけ', [], true, 'compact'], ['塞がれ＋1', [], false, 'mini'], ['塞がれ＋3', ['LIDAR_LOST', 'ESP32_DISCONNECTED'], false, 'mini'],
    ]) {
      test(`${name}: 知らせと「別の道を探す」は動かず、全部見える`, async ({ page }) => {
        const run = async (withGuide) => {
          await page.addInitScript(([sd, st, g]) => {
            window.__thTestState = st
            Object.assign(window, sd)
            window.__thTestGuideBand = g
          }, [ONSITE, {
            mode: 'PANEL_NAV', state: 'BLOCKED', tracker_enabled: true, auto_brake: brake,
            since: { sec: 1000, nanosec: 0 }, header: { stamp: { sec: 1080, nanosec: 0 } },
          }, withGuide ? {
            phase: 'steps', step: 2, done: [true, false, false, false], name: '地点を登録', count: '12 件', text: '作業する所まで動かす', scene: 'panel', action: '全て登録した', canAct: true, targets: [],
          } : null])
          await page.goto('/')
          await page.locator('.bk-act').waitFor()
          await setFaults(page, faults)
          await expect(page.locator('#stateBand .bi')).toHaveCount(1 + (faults.length ? 3 : 0) + (brake ? 0 : 1))
          return page.evaluate(() => ['.bk-act', '.bk .bi-name'].map((s) => {
            const r = document.querySelector(`#stateBand ${s}`).getBoundingClientRect()
            return [Math.round(r.x), s === '.bk-act' ? Math.round(r.y) : 0]
          }))
        }
        const before = await run(false)
        expect(await run(true)).toEqual(before)
        await expect.poll(() => form(page)).toBe(want)
        expect(await problems(page)).toEqual([])
        await page.locator('.bk-act').click()
      })
    }
  })
}

test('入口から閉じるまで。押しただけ・失敗の応答では進まない', async ({ page }) => {
  await open(page, { pins: [], mapping: false, state: { unsaved: [] }, seed: { __thTestMapSession: VENUE({ dirty: false }), __thTestHomeDeclared: false } })
  const q = page.getByTestId('help-q')
  await expect(guide(page)).toHaveCount(0)
  await q.click()
  await expect(guide(page)).toHaveAttribute('data-phase', 'entry')
  await expect.poll(() => frames(page)).toEqual(['s20-start-map'])
  await expect(page.getByTestId('prep-guide-1')).toBeDisabled()
  await page.getByTestId('s20-map-gate-start').click()
  await expectStep(page, 1)
  await expect.poll(() => frames(page)).toEqual(['s20-reg-home'])

  // 押しても、機体がピンを出すまで進まない
  await page.evaluate(() => { window.__thTestRegisterPinHere = { success: false, message: '登録できません' } })
  await page.locator('[data-help-key="s20-reg-home"] button').click()
  await expectStep(page, 1)
  await setPins(page, [HOME])
  await expectStep(page, 2)
  await expect(page.getByTestId('prep-guide-act')).toBeDisabled()
  await expect.poll(() => frames(page)).toEqual(['s20-reg-panel', 'stick'])

  // 2 件登録しても「全て登録した」まで進まない
  await setPins(page, [HOME, PANELS[0]])
  await setPins(page, [HOME, ...PANELS.slice(0, 2)])
  await setState(page, {})
  await expect(page.getByTestId('prep-guide-name')).toHaveText('地点を登録2 件')
  await expectStep(page, 2)
  await page.getByTestId('prep-guide-act').click()
  await expectStep(page, 3)
  await expect.poll(() => frames(page)).toEqual(['s20-order-start'])

  // 順番: 失敗の応答では進まない
  await page.getByTestId('s20-order-start').click()
  await expect.poll(() => frames(page)).toEqual([])
  await page.getByTestId('s20-map-pin-p2').click()
  await expect.poll(() => frames(page)).toEqual(['s20-order-commit'])
  await page.getByTestId('s20-map-pin-p1').click()
  const failed = page.getByTestId('s20-reg-here-msg')
  for (const [stub, text] of [
    [{ success: false, message: 'ピン p2 が見つかりません' }, 'ピン p2 が見つかりません'],
    [{ success: false, message: '' }, '順番を変えられませんでした。もう一度「決める」を押してください'],
    ['reject', '順番を変えられませんでした。もう一度「決める」を押してください'],
  ]) {
    await page.evaluate((s) => { window.__thTestEditPin = s === 'reject' ? () => Promise.reject(new Error('x')) : s }, stub)
    await page.getByTestId('s20-order-commit').click()
    await expect(failed).toHaveText(text)
    // 押した順は残り、そのまま押し直せる
    await expect(page.getByTestId('s20-order-count')).toContainText('順番 2 / 2')
    await expectStep(page, 3)
  }
  await page.evaluate(() => { window.__thTestEditPin = { success: true, message: '' } })
  await page.getByTestId('s20-order-commit').click()
  await expect(page.getByTestId('s20-order-band')).toHaveCount(0)
  await expect(failed).toHaveCount(0)
  expect(await page.evaluate(() => window.__thOnsiteServiceCalls.filter((c) => c.request.order_ids).map((c) => c.request.order_ids.join())))
    .toEqual(Array(4).fill('p2,p1'))
  await expectStep(page, 4)
  await expect.poll(() => frames(page)).toEqual(['save'])

  // 保存: 受け付け・失敗では済みにしない
  const save = page.locator('[data-help-key="save"] button')
  await set(page, '__thSetTestMapSession', VENUE())
  await save.click()
  await saveFailed(page)
  await expectStep(page, 4)
  expect(await doneSteps(page)).toEqual([1, 2, 3])
  // 失敗のあとの、保存と関係ない知らせでは済みにならない
  await setState(page, { unsaved: [] })
  await set(page, '__thSetTestMapSession', VENUE({ dirty: false }))
  await page.waitForTimeout(200)
  expect(await doneSteps(page)).toEqual([1, 2, 3])
  await setState(page, {})

  await save.click()
  await page.waitForTimeout(200)
  expect(await doneSteps(page)).toEqual([1, 2, 3])
  await set(page, '__thSetTestMapSession', VENUE({ dirty: false }))
  await setState(page, { state: 'SAVED', unsaved: [] })
  await expect(guide(page)).toHaveAttribute('data-phase', 'finished')
  await expect(page.getByTestId('prep-guide-name')).toHaveText('準備ができました')
  await expect(page.getByTestId('prep-guide-text')).toContainText('当日は「試験」から始める')
  await expect.poll(() => frames(page)).toEqual([])
  await page.getByTestId('prep-guide-act').click()
  await expect(guide(page)).toHaveCount(0)
})

test('保存済みから保存し直しても、機体の応答で済みになる', async ({ page }) => {
  await open(page, { step: 'done', state: { state: 'SAVED', unsaved: [] }, seed: { __thTestMapSession: VENUE({ dirty: false }) } })
  await expect(guide(page)).toHaveAttribute('data-phase', 'finished')
  // 順番を変えると ✓ が外れる（状態は保存済みのまま）
  await setPins(page, [HOME, PANELS[1], PANELS[0], PANELS[2]])
  await expectStep(page, 4)
  await page.locator('[data-help-key="save"] button').click()
  await expectStep(page, 4)
  await set(page, '__thSetTestMapSession', VENUE({ dirty: false }))
  await expect(guide(page)).toHaveAttribute('data-phase', 'finished')
})

test('保存のあとに地図が未保存になったら、4 の ✓ が外れて戻る', async ({ page }) => {
  await open(page, { step: 'done', state: { state: 'SAVED', unsaved: [] } })
  await expect(guide(page)).toHaveAttribute('data-phase', 'finished')
  await setState(page, { state: 'MAPPING', unsaved: ['venue_map'] }) // ピンは変えない
  await expectStep(page, 4)
  expect(await doneSteps(page)).toEqual([1, 2, 3])
  await expect.poll(() => frames(page)).toEqual(['save'])
})

test('番号で先へも前へも移れ、読み込み直しても続きから出る', async ({ page }) => {
  await open(page, { step: 2 })
  await page.getByTestId('prep-guide-4').click()
  await expectStep(page, 4)
  await page.getByTestId('prep-guide-1').click()
  await expectStep(page, 1)
  await page.getByTestId('prep-guide-2').click()
  await page.getByTestId('prep-guide-act').click()
  await expectStep(page, 3)
  await page.reload()
  await expectStep(page, 3)
  expect(await doneSteps(page)).toEqual([1, 2])
  expect(await page.evaluate(() => (window.__thOnsiteServiceCalls ?? []).length)).toBe(0)
})

test('ピンが届く前の空では戻さず、受け取った一覧が空になったら 1 に戻す', async ({ page }) => {
  await open(page, { step: 3, seed: { __thTestOnsitePins: undefined } })
  await page.waitForTimeout(200)
  await expectStep(page, 3)
  await setPins(page, PINS)
  expect(await doneSteps(page)).toEqual([1, 2])
  await setPins(page, [])
  await expectStep(page, 1)
  await expect(page.getByTestId('prep-guide-2')).not.toHaveClass(/done/)
})

test('「×」でやめる。続きから再開の入口では、そのボタンを示す', async ({ page }) => {
  await open(page, { mapping: false })
  await page.getByTestId('help-q').click()
  await expect.poll(() => frames(page)).toEqual(['s20-resume'])
  await expect(page.locator('#stateBand [data-key="help_hint"]')).toHaveCount(0)
  await page.getByTestId('help-q').click()
  await expect(guide(page)).toHaveCount(0)
  await expect(page.getByTestId('guide-frame')).toHaveCount(0)
})

test('緑の枠は相手を囲み、押下を通す。隠れた相手・戻る途中には出さない', async ({ page }) => {
  await open(page, { step: 4 })
  const frame = page.getByTestId('guide-frame')
  await expect(frame).toHaveCount(1)
  const f = await frame.boundingBox()
  const save = page.locator('[data-help-key="save"] button')
  const b = await save.boundingBox()
  expect(f.x).toBeLessThan(b.x - 4)
  expect(f.y).toBeLessThan(b.y - 4)
  // 保存は左上の操作バー（D160）。枠の上の辺がヘッダの下に隠れない
  expect(f.y).toBeGreaterThanOrEqual((await page.locator('#body').boundingBox()).y - 0.5)
  expect(f.x + f.width).toBeGreaterThan(b.x + b.width + 4)
  expect(f.y + f.height).toBeGreaterThan(b.y + b.height + 4)
  expect(await frame.evaluate((e) => [getComputedStyle(e).pointerEvents, getComputedStyle(e).animationDuration])).toEqual(['none', '2.4s'])

  // 説明の黒い枠と重なっても、緑の枠が外側に残る
  await page.clock.install()
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
  await page.clock.runFor(2300)
  const mark = await page.locator('.help-mark').boundingBox()
  expect(f.x).toBeLessThan(mark.x)
  expect(f.y).toBeLessThan(mark.y)
  expect(f.x + f.width).toBeGreaterThan(mark.x + mark.width)

  await setState(page, { state: 'RETURN' })
  await expect(page.getByTestId('prep-guide-text')).toHaveText('機体が待機場所に戻るまで待つ')
  await page.clock.runFor(500)
  await expect(frame).toHaveCount(0)
})

test('窓が開いて相手が隠れている間は、緑の枠を出さない', async ({ page }) => {
  await open(page, { step: 4 })
  await expect(page.getByTestId('guide-frame')).toHaveCount(1)
  await setState(page, { estop_hw: true, estop_active: true })
  await page.evaluate(() => {
    const cover = document.createElement('div')
    cover.id = 'cover'
    cover.style.cssText = 'position:absolute;inset:0;z-index:300'
    document.getElementById('app').append(cover)
  })
  await expect(page.getByTestId('guide-frame')).toHaveCount(0)
  await page.evaluate(() => document.getElementById('cover').remove())
})

test.describe('動きを減らす設定', () => {
  test.use({ contextOptions: { reducedMotion: 'reduce' } })
  test('明滅させず、出したままにする', async ({ page }) => {
    await open(page, { step: 4 })
    const frame = page.getByTestId('guide-frame')
    await expect(frame).toHaveCount(1)
    expect(await frame.evaluate((e) => [getComputedStyle(e).animationName, getComputedStyle(e).opacity])).toEqual(['none', '1'])
  })
})

test('案内は読み上げの知らせに入らない', async ({ page }) => {
  await open(page, { step: 2 })
  await expect(guide(page)).toHaveAttribute('role', 'group')
  expect(await guide(page).evaluate((e) => !!e.closest('[role="status"], [aria-live]'))).toBe(false)
})
