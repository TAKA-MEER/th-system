// D155・D156: 人を地図の上に出して押して選び、2 点指示の仮のピンで場所と向きを見せる
// （Spec-webui §6・§6.1）。計算は test/unit/person-place.test.js ほか。ここは画面とつなぎ込みを見る。
// いちばん守ること: 押した人と、機体が選ぶ人が同じ。
import { test, expect } from '@playwright/test'
import { onsiteServiceCalls, setTestState } from './helpers.js'
import { MAP } from './helpPlaceCases.js'
import { openWorld, setWorld, world } from './personWorld.js'
import { angleDiff, center, drag, finger, geometry, mouse, tap } from './mapTouch.js'

const A = { id: 'a', x: 3.2, y: 2.6 }
const B = { id: 'b', x: 3.0, y: 1.2 }
const C = { id: 'c', x: 1.2, y: 3.0 }
const THREE = [A, B, C]
const at = (page, name) => page.getByTestId(name)
const persons = (page, s) => page.locator(`[data-testid^="${s}-map-person-"].rv-cand`)
const picks = (page) => page.evaluate(() => (window.__thTriggerCalls ?? []).filter((c) => c.trigger === 'ui.select_target').map((c) => c.argJson))
const presses = async (page) => (await onsiteServiceCalls(page)).filter((c) => c.service === '/onsite/two_point').map((c) => c.request)
const near = (a, b, tol = 2) => expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(tol)
const errOf = (page, s) => at(page, `${s}-wiz-err`)

async function open(page, s, opts = {}) {
  await openWorld(page, s.toUpperCase(), { world: { people: THREE, ...opts.world }, ...opts, ...(opts.world ? { world: { people: THREE, ...opts.world } } : {}) })
  if (s === 's20') await at(page, 's20-method-person').click()
  if ((opts.world?.people ?? THREE).length && !opts.noWait) await expect(persons(page, s).first()).toBeVisible()
  await page.waitForTimeout(150)
}
// 選んで①の前まで
async function ready(page, s, opts = {}) {
  await open(page, s, { ...opts, world: { selected: 'a', ...opts.world } })
  if (s === 's20') await at(page, `s20-reg-${opts.kind ?? 'panel'}`).click()
  await expect(at(page, `${s}-wiz-press`)).toBeEnabled()
}
const walk = async (page, x, y) => {
  await setWorld(page, { people: [{ id: 'a', x, y }, B, C] })
  await page.waitForTimeout(250)
}

for (const s of ['s20', 's21']) {
  for (const [device, make] of [['マウス', mouse], ['指', finger]]) {
    test.describe(`${s} ${device}`, () => {
      test.use({ hasTouch: device === '指' })

      test('並びが知らせのたびに変わっても、押した人が選ばれる。番号と位置を送る', async ({ page }) => {
        await open(page, s)
        await page.evaluate(() => { // 並びは知らせと一緒に変わる（3 回に 1 回）
          let n = 0
          window.__world.beforeSend = () => { const p = window.__world.people; if (++n % 3 === 0) p.push(p.shift()) }
        })
        const g = await geometry(page, s)
        const d = await make(page)
        for (const p of THREE) {
          await setWorld(page, { picked: [] })
          await tap(d, g.toScreen(p.x, p.y))
          await expect.poll(() => world(page, 'picked')).toEqual([p.id])
        }
        const sent = await picks(page) // 位置は機体基準（機体は (2,2)、向き 0）
        expect(sent).toHaveLength(THREE.length)
        sent.forEach((a, i) => {
          expect(Object.keys(a)).toEqual(['index', 'x', 'y'])
          expect(a.x).toBeCloseTo(THREE[i].x - 2)
          expect(a.y).toBeCloseTo(THREE[i].y - 2)
        })
      })

      test('押してから離すまでに並びが変わっても、押した人の今の番号を送る', async ({ page }) => {
        await open(page, s)
        const g = await geometry(page, s)
        const d = await make(page)
        await d.down(g.toScreen(A.x, A.y))
        await setWorld(page, { people: [C, B, A] })
        await page.waitForTimeout(300)
        await d.up()
        await expect.poll(async () => (await picks(page)).map((a) => [a.index, a.x.toFixed(2), a.y.toFixed(2)]))
          .toEqual([[2, '1.20', '0.60']])
        expect(await world(page, 'picked')).toEqual(['a'])
      })

      test('人の上から始めたドラッグは地図の移動で、選ばない', async ({ page }) => {
        await open(page, s)
        const g = await geometry(page, s)
        const p = g.toScreen(A.x, A.y)
        await drag(await make(page), p, { x: p.x - 60, y: p.y + 30 })
        await page.waitForTimeout(100)
        near((await geometry(page, s)).toScreen(A.x, A.y), { x: p.x - 60, y: p.y + 30 }, 3)
        expect(await picks(page)).toEqual([])
      })
    })
  }

  test(`${s}: ピン・機体と重なっていても人が押される。ピンの吹き出しは開かない`, async ({ page }) => {
    await open(page, s, { world: { people: [{ id: 'pin', x: 4.6, y: 1.4 }, { id: 'robot', x: 2.05, y: 2 }, C] } })
    const pin = await center(page.locator(`[data-testid="${s}-map-pin-p1"] circle`).first())
    const g = await geometry(page, s)
    // 人の丸の中で、ピンの真上
    await setWorld(page, { people: [{ id: 'pin', ...g.toWorld(pin) }, { id: 'robot', x: 2.05, y: 2 }, C] })
    await page.waitForTimeout(300)
    await page.mouse.click(pin.x, pin.y)
    await expect.poll(() => world(page, 'picked')).toEqual(['pin'])
    const r = g.toScreen(2, 2)
    await page.mouse.click(r.x, r.y)
    await expect.poll(() => world(page, 'picked')).toEqual(['pin', 'robot'])
    await expect(page.locator('[data-testid="s20-pin-balloon"], [data-testid="s21-pin-bubble"]')).toHaveCount(0)
  })

  test(`${s}: 見えている範囲の外の人は端の三角。押すとその人が選ばれる`, async ({ page }) => {
    await open(page, s, { world: { people: [A, { id: 'far', x: 12, y: 2.2 }, { id: 'far2', x: 12, y: 1.7 }] } })
    const main = await at(page, `${s}-map-raster`).locator('xpath=ancestor::*[local-name()="svg"][1]').boundingBox()
    for (const [i, id] of [[1, 'far'], [2, 'far2']]) {
      const m = at(page, `${s}-map-person-${i}`)
      await expect(m).toHaveAttribute('data-outside', 'true')
      const c = await center(m.locator('.rv-hit'))
      expect(c.x).toBeLessThan(main.x + main.width)
      expect(c.x).toBeGreaterThan(main.x + main.width * 0.7)
      await setWorld(page, { picked: [] })
      await page.mouse.click(c.x, c.y)
      await expect.poll(() => world(page, 'picked')).toEqual([id])
    }
  })

  test(`${s}: 誰か決められないほど近ければ送らず、押し直しを頼む`, async ({ page }) => {
    await open(page, s, { world: { people: [A, { id: 'x', x: 3.32, y: 2.6 }, C] } })
    const g = await geometry(page, s)
    await tap(await mouse(page), g.toScreen(3.26, 2.6))
    const line = s === 's20' ? at(page, 's20-person-line') : errOf(page, s)
    await expect(line).toHaveText('人が動いたため選べませんでした。もう一度、人を押してください')
    expect(await picks(page)).toEqual([])
  })

  test(`${s}: 送ってから機体が選ぶまでに並びが変わっても、位置で押した人が選ばれ、何も出ない`, async ({ page }) => {
    await open(page, s, { world: { selected: 'c' } })
    await page.evaluate(() => { window.__world.beforeSelect = () => { window.__world.people.reverse() } })
    await at(page, `${s}-map-person-0`).click()
    await expect.poll(() => world(page, 'selected')).toBe('a')
    await page.waitForTimeout(1400)
    await expect(page.getByText(/選べません|別の人が選ばれました/)).toHaveCount(0)
  })

  // 前の人（b）と押した人（a）は 1.4 m。歩く速さぶん広げた範囲で見ると同じ人に見える距離
  for (const [label, selected] of [['前の人のまま', 'b'], ['誰も選ばれていない', null]]) {
    test(`${s}: 機体が選ばない（${label}）と、約 1 秒で「選べませんでした」。次に押すと消える`, async ({ page }) => {
      await open(page, s, { world: { selected, ignoreSelect: true } })
      const line = s === 's20' ? at(page, 's20-person-line') : errOf(page, s)
      await at(page, `${s}-map-person-0`).click()
      await page.waitForTimeout(600)
      await expect(page.getByText(/選べません|別の人が選ばれました/)).toHaveCount(0)
      await expect(line).toHaveText('選べませんでした。もう一度押してください')
      await setWorld(page, { ignoreSelect: false })
      await at(page, `${s}-map-person-0`).click()
      await expect(page.getByText(/選べません|別の人が選ばれました/)).toHaveCount(0)
      await page.waitForTimeout(1400)
      await expect(page.getByText(/選べません|別の人が選ばれました/)).toHaveCount(0)
    })
  }

  test(`${s}: 「選べませんでした」は、遅れて選ばれたら消える`, async ({ page }) => {
    await open(page, s, { world: { selected: 'b', ignoreSelect: true } })
    await at(page, `${s}-map-person-0`).click()
    await expect(page.getByText('選べませんでした', { exact: false })).toBeVisible()
    await setWorld(page, { selected: 'a' })
    await expect(page.getByText(/選べません|別の人が選ばれました/)).toHaveCount(0)
  })

  test(`${s}: 選ぶ状態を抜けたら「選べませんでした」を残さない`, async ({ page }) => {
    await open(page, s, { world: { selected: 'b', ignoreSelect: true } })
    await at(page, `${s}-map-person-0`).click()
    await expect(page.getByText('選べませんでした', { exact: false })).toBeVisible()
    if (s === 's20') await at(page, 's20-method-tap').click()
    else await setTestState(page, { mode: 'SUMMON', state: 'WAIT_CLEAR' })
    await page.waitForTimeout(300)
    if (s === 's20') await at(page, 's20-method-person').click()
    else await setTestState(page, { mode: 'SUMMON', state: 'POINT' })
    await expect(persons(page, s).first()).toBeVisible()
    await page.waitForTimeout(300)
    await expect(page.getByText('選べませんでした', { exact: false })).toHaveCount(0)
  })

  test(`${s}: 前の人でも押した人でもない人が選ばれたら、知らせる`, async ({ page }) => {
    await open(page, s, { world: { selected: 'c', forcePick: 'b' } })
    await at(page, `${s}-map-person-0`).click()
    const line = s === 's20' ? at(page, 's20-person-line') : errOf(page, s)
    await expect(line).toHaveText('別の人が選ばれました。もう一度、人を押してください')
    // 押し直して合えば消える
    await setWorld(page, { forcePick: null })
    const g = await geometry(page, s)
    const p = g.toScreen(A.x, A.y)
    await page.mouse.click(p.x, p.y)
    await expect(page.getByText('別の人が選ばれました', { exact: false })).toHaveCount(0)
    await expect.poll(() => world(page, 'selected')).toBe('a')
    await page.waitForTimeout(1200)
    await expect(page.getByText('別の人が選ばれました', { exact: false })).toHaveCount(0)
  })

  test(`${s}: 機体が旋回しても人は地図の同じ所。選んだ人は反転と「対象」、同じ人は 1 つだけ`, async ({ page }) => {
    await open(page, s, { world: { selected: 'a' } })
    const g = await geometry(page, s)
    for (const yaw of [0.6, 1.8, 3.1]) {
      await page.evaluate((y) => { window.__world.robot.yaw = y }, yaw)
      await page.waitForTimeout(350)
      near(await center(at(page, `${s}-map-person-0`).locator('.rv-hit')), g.toScreen(A.x, A.y), 3)
    }
    await expect(persons(page, s)).toHaveCount(3)
    await expect(at(page, `${s}-map-person-0`)).toHaveClass(/sel/)
    await expect(at(page, `${s}-map-person-label`)).toHaveText('対象')
    await expect(at(page, `${s}-map-person`)).toHaveCount(0)
    await expect(at(page, `${s}-person-line`)).toHaveText('対象: 1 番（信頼度 87%）')
    await expect(page.getByText('信頼度', { exact: false })).toHaveCount(1)
    await expect(at(page, 'radar')).toHaveCount(0)
  })

  test(`${s}: ①の仮のピンは記録した位置、②の前に見えていた向きのまま登録される`, async ({ page }) => {
    await ready(page, s, { world: { stay: true } })
    const g = await geometry(page, s)
    const btn = at(page, `${s}-wiz-press`)
    await expect(btn).toHaveText('ここを記録')
    await expect(btn).toHaveClass(/fwd/)
    await expect(at(page, `${s}-map-aim`)).toHaveCount(0)
    await btn.click()
    await expect(btn).toHaveText('この向きで記録')
    const robot = () => center(at(page, `${s}-map-aim-robot`))
    near(await robot(), g.toScreen(A.x, A.y))
    await expect(at(page, `${s}-map-aim-line`)).toHaveCount(0) // 動くまで向きは出さない
    // 足りないうちは押しても送らず、理由を出す
    await walk(page, 3.38, 2.68)
    await btn.click({ force: true })
    await expect(at(page, `${s}-wiz-reason`)).toContainText('まだ近すぎます')
    expect(await presses(page)).toHaveLength(1)
    await walk(page, 3.0, 3.2)
    near(await robot(), g.toScreen(A.x, A.y))
    const deg = Number(/rotate\((-?[\d.]+)/.exec(await at(page, `${s}-map-aim-line`).getAttribute('transform'))[1])
    await btn.click()
    await expect(at(page, `${s}-wiz-done`)).toBeVisible()
    const done = await world(page, 'registered')
    expect(angleDiff(done.yaw, (-deg * Math.PI) / 180)).toBeLessThan(0.02)
    expect(await presses(page)).toEqual([1, 2].map((index) => ({ purpose: s === 's20' ? 'PANEL' : 'SUMMON', index })))
    await expect(at(page, `${s}-map-aim-number`)).toHaveCount(s === 's20' ? 1 : 0)
    // 抜けたら残らない
    await setTestState(page, { mode: s === 's20' ? 'PREP' : 'SUMMON', state: s === 's20' ? 'MAPPING' : 'WAIT_CLEAR' })
    await expect(at(page, `${s}-map-aim`)).toHaveCount(0)
  })

  test(`${s}: 位置の無い返事・断り・返事なしは、①からやり直しと理由`, async ({ page }) => {
    await ready(page, s, { world: { hasPoint: false } })
    const btn = at(page, `${s}-wiz-press`)
    await btn.click()
    await expect(errOf(page, s)).toHaveText('記録した位置が届きませんでした。もう一度「ここを記録」を押してください')
    await expect(btn).toHaveText('ここを記録')
    await page.evaluate(() => { window.__world.answer = () => ({ accepted: false, reject_reason_key: 'low_confidence' }) })
    await btn.click()
    await expect(errOf(page, s)).not.toHaveText(/届きません/)
    await expect(errOf(page, s)).toBeVisible()
    await page.evaluate(() => { window.__world.answer = () => new Promise(() => {}) })
    await btn.click()
    await expect(errOf(page, s)).toHaveCount(0)
    await expect(errOf(page, s)).toHaveText('機体から返事がありません。もう一度「ここを記録」を押してください', { timeout: 8000 })
    await page.evaluate(() => { window.__world.answer = null; window.__world.hasPoint = true })
    await btn.click()
    await expect(btn).toHaveText('この向きで記録')
  })

  test(`${s}: ①のあとの見失いは、点線の丸と①からやり直し`, async ({ page }) => {
    await ready(page, s)
    await at(page, `${s}-wiz-press`).click()
    await expect(at(page, `${s}-map-aim`)).toBeVisible()
    const g = await geometry(page, s)
    await setWorld(page, { people: [B, C], selected: null })
    await expect(at(page, `${s}-map-aim`)).toHaveCount(0)
    near(await center(at(page, `${s}-map-ghost`)), g.toScreen(A.x, A.y), 3)
    await expect(errOf(page, s)).toHaveText('人が見えなくなったため、1 回目からやり直してください')
    const n = (await presses(page)).length
    await at(page, `${s}-wiz-press`).click({ force: true })
    await expect(at(page, `${s}-wiz-reason`)).toBeVisible()
    expect(await presses(page)).toHaveLength(n)
  })

  test(`${s}: 0 人・知らせなし・機体の位置なし・人検出が切の文`, async ({ page }) => {
    await open(page, s, { world: { people: [] }, noWait: true })
    const line = at(page, s === 's20' ? 's20-person-line' : 's21-wiz-msg')
    await expect(line).toHaveText(/起動中|試験員が検出されていません/)
    await expect(line).toHaveText('試験員が検出されていません', { timeout: 15000 })
    await setWorld(page, { people: THREE })
    await expect(line).toHaveText('人を地図で押して選ぶ')
    await setWorld(page, { silent: true })
    await expect(line).toHaveText('人の位置が届いていません')
    await expect(persons(page, s)).toHaveCount(0)
    await setWorld(page, { silent: false, noPose: true })
    await page.evaluate(() => window.__thSetTestRoutePose(null))
    await expect(line).toHaveText('機体の位置が分かりません')
    await setTestState(page, { tracker_enabled: false })
    await expect(page.getByText('人検出が止まっています', { exact: false }).first()).toBeAttached()
    await expect(persons(page, s)).toHaveCount(0)
    await expect(at(page, s === 's20' ? 's20-person-detect-on' : 's21-tracker-on')).toBeEnabled()
  })

  for (const [name, vp] of [['横', { width: 1280, height: 720 }], ['縦', { width: 800, height: 1280 }]]) {
    test.describe(name, () => {
      test.use({ viewport: vp })
      for (const font of ['normal', 'xlarge']) {
        test(`${s} ${font}: 帯の高さ・地図の枠は、選ぶ前から記録まで変わらず、文も切れない`, async ({ page }) => {
          await open(page, s, { font, world: { selected: null, stay: true } })
          const band = at(page, s === 's20' ? 's20-register-band' : 's21-summon-band')
          const map = at(page, `${s}-map-raster`).locator('xpath=ancestor::*[local-name()="svg"][1]')
          const rects = async () => [await band.boundingBox(), await map.boundingBox()]
          const base = await rects()
          const check = async () => {
            expect(await rects()).toEqual(base)
            const cut = await band.evaluate((el) => [...el.querySelectorAll('.msg,.person-line,.stp,.btn,.note')]
              .filter((x) => !x.closest('.sr') && !x.closest('.reason-pop') && x.offsetParent && (x.scrollWidth > x.clientWidth + 1 || x.scrollHeight > x.clientHeight + 1
                || x.getBoundingClientRect().right > el.getBoundingClientRect().right + 0.5
                || x.getBoundingClientRect().bottom > el.getBoundingClientRect().bottom + 0.5))
              .map((x) => `${x.className}: ${x.textContent}`))
            expect(cut).toEqual([])
          }
          await check()
          // 選べなかったときの文も切れない
          await setWorld(page, { ignoreSelect: true })
          await at(page, `${s}-map-person-0`).click()
          await expect(page.getByText('選べませんでした。もう一度押してください')).toBeVisible()
          await check()
          await setWorld(page, { ignoreSelect: false })
          await at(page, `${s}-map-person-0`).click()
          await expect(at(page, `${s}-person-line`)).toContainText('対象')
          await check()
          if (s === 's20') await at(page, 's20-reg-panel').click()
          await expect(at(page, `${s}-wiz-press`)).toBeEnabled()
          await check()
          await at(page, `${s}-wiz-press`).click()
          await walk(page, 3.0, 3.2)
          await check()
          await setWorld(page, { selected: null })
          await expect(errOf(page, s)).toBeVisible()
          await check()
        })
      }
    })
  }
}

// 向きの線の先（画面の px）
const aimTip = (page) => at(page, 's20-map-aim-line').locator('path').first().evaluate((el) => {
  const m = el.getScreenCTM(); const q = el.getPointAtLength(el.getTotalLength())
  return { x: m.a * q.x + m.c * q.y + m.e, y: m.b * q.x + m.d * q.y + m.f }
})

test('地図の原点が回っていても、人の位置と向きの線が合う', async ({ page }) => {
  const origin = { ...MAP.info.origin, orientation: { x: 0, y: 0, z: Math.sin(0.2), w: Math.cos(0.2) } }
  await ready(page, 's20', { map: { ...MAP, info: { ...MAP.info, origin } } })
  await at(page, 's20-wiz-press').click()
  await walk(page, 3.8, 2.6)
  const g = await geometry(page)
  near(await center(at(page, 's20-map-person-0').locator('.rv-hit')), g.toScreen(3.8, 2.6), 3)
  near(await aimTip(page), g.toScreen(3.8, 2.6), 3)
})

test('地図を 45°・90° 回しても、人は人の所に出て押せる。向きも合う', async ({ page }) => {
  await open(page, 's20')
  for (const n of [3, 3]) {
    for (let i = 0; i < n; i += 1) await at(page, 's20-map-rotate-right').click()
    await page.waitForTimeout(200)
    const g = await geometry(page)
    near(await center(at(page, 's20-map-person-1').locator('.rv-hit')), g.toScreen(B.x, B.y), 3)
    await setWorld(page, { picked: [] })
    const p = g.toScreen(B.x, B.y)
    await page.mouse.click(p.x, p.y)
    await expect.poll(() => world(page, 'picked')).toEqual(['b'])
  }
  await setWorld(page, { selected: 'a' })
  await at(page, 's20-reg-home').click()
  await at(page, 's20-wiz-press').click()
  await walk(page, 3.8, 2.6)
  const g = await geometry(page)
  near(await center(at(page, 's20-map-aim-robot')), g.toScreen(A.x, A.y))
  near(await aimTip(page), g.toScreen(3.8, 2.6), 3) // 線の先は人のいる所
})

test('2 本の指で人の上から広げても選ばない', async ({ browser }) => {
  const page = await (await browser.newContext({ hasTouch: true })).newPage()
  await open(page, 's20')
  const g = await geometry(page)
  const d = await finger(page)
  const p = g.toScreen(A.x, A.y), q = { x: p.x + 70, y: p.y + 20 }
  await d.many('touchStart', [{ ...p, id: 1 }])
  await d.many('touchStart', [{ ...p, id: 1 }, { ...q, id: 2 }])
  for (let i = 1; i <= 5; i += 1) {
    await d.many('touchMove', [{ x: p.x - 6 * i, y: p.y, id: 1 }, { x: q.x + 6 * i, y: q.y, id: 2 }])
    await page.waitForTimeout(25)
  }
  await d.many('touchEnd', [])
  await page.waitForTimeout(200)
  expect((await geometry(page)).scale / g.scale).toBeGreaterThan(1.2)
  expect(await picks(page)).toEqual([])
  await page.context().close()
})

test('キーボードでも選べる', async ({ page }) => {
  await open(page, 's20')
  await at(page, 's20-map-person-1').focus()
  await page.keyboard.press('Enter')
  await expect.poll(() => world(page, 'picked')).toEqual(['b'])
})

const view = async (page) => { const g = await geometry(page); return { ...g.toScreen(0, 0), s: g.scale } }
// 見え方の違い: 原点と、そこから 6 m 先の動きの大きい方（px）
const moved = (a, b) => Math.max(Math.hypot(a.x - b.x, a.y - b.y), Math.abs(a.s - b.s) * 6)
const sameView = (a, b) => { near(a, b, 1.5); expect(a.s).toBeCloseTo(b.s, 0) }
const LEAVE = {
  登録: async (page) => { await at(page, 's20-wiz-press').click(); await walk(page, 3.8, 2.6); await at(page, 's20-wiz-press').click() },
  やめる: (page) => at(page, 's20-wiz-cancel').click(),
  見失いの差し戻し: (page) => setTestState(page, { state: 'MAPPING' }),
  非常停止: (page) => setTestState(page, { mode: 'ESTOP', state: '' }),
}
for (const [how, leave] of Object.entries(LEAVE)) {
  test(`寄せるのは始めの一度だけで、終わったら元の見え方に戻る（${how}）`, async ({ page }) => {
    await openWorld(page, 'S20', { world: { people: THREE, selected: 'a' } })
    await page.waitForTimeout(150)
    // 全体表示は寄せた見え方と同じになりうるので、拡大してから始める
    const m = await center(at(page, 's20-map'))
    await page.mouse.move(m.x, m.y)
    for (let i = 0; i < 4; i += 1) await page.mouse.wheel(0, -100)
    await page.waitForTimeout(150)
    const before = await view(page)
    await at(page, 's20-method-person').click()
    await page.waitForTimeout(150)
    const close = await view(page)
    expect(moved(close, before)).toBeGreaterThan(10)
    await page.evaluate(() => { window.__world.robot.x += 0.3 })
    await page.waitForTimeout(250)
    sameView(await view(page), close) // 機体が動いてもついて行かない
    await at(page, 's20-reg-panel').click()
    await page.waitForTimeout(200)
    sameView(await view(page), close)
    await leave(page)
    await expect.poll(async () => { return moved(await view(page), before) }).toBeLessThan(3)
    if (how === '非常停止') return
    // 次の登録でもう一度寄せる
    await setWorld(page, { selected: 'a', people: THREE })
    await expect(at(page, 's20-reg-panel')).toBeEnabled()
    await at(page, 's20-reg-panel').click()
    await expect.poll(async () => { return moved(await view(page), before) }).toBeGreaterThan(10)
  })
}

test('登録の途中に別の人を押しても送らず、替え方を出す', async ({ page }) => {
  await ready(page, 's20')
  await at(page, 's20-map-person-1').click()
  await expect(errOf(page, 's20')).toHaveText('人を替えるときは「やめる」を押してから選んでください')
  expect(await picks(page)).toEqual([])
})

test('断られたあと「やめる」で抜けたら、次の登録に前の理由を残さない', async ({ page }) => {
  await ready(page, 's20')
  await page.evaluate(() => { window.__world.answer = () => ({ accepted: false, reject_reason_key: 'low_confidence' }) })
  await at(page, 's20-wiz-press').click()
  await expect(errOf(page, 's20')).toBeVisible()
  await at(page, 's20-wiz-cancel').click()
  await at(page, 's20-reg-panel').click()
  await expect(at(page, 's20-wiz-msg')).toBeVisible()
  await expect(errOf(page, 's20')).toHaveCount(0)
})

test('2 人以上いて選んでいなければ、登録を始めない', async ({ page }) => {
  await open(page, 's20')
  await at(page, 's20-reg-panel').click({ force: true })
  await expect(at(page, 's20-reg-panel-reason')).toContainText('対象を選んでから登録できます')
  await expect(at(page, 's20-wizard')).toHaveCount(0)
})

test('呼び寄せで①のあとに別の人を選んだら、①からやり直す', async ({ page }) => {
  await ready(page, 's21')
  await at(page, 's21-wiz-press').click()
  await expect(at(page, 's21-map-aim')).toBeVisible()
  await at(page, 's21-map-person-1').click()
  await expect(at(page, 's21-map-aim')).toHaveCount(0)
  await expect(at(page, 's21-wiz-press')).toHaveText('ここを記録')
  await expect.poll(() => world(page, 'selected')).toBe('b')
})

test('壁の警告の間は仮のピンを残す。離してもまだ近ければ離した所へ動かし、片付いたら消す', async ({ page }) => {
  await ready(page, 's20')
  const g = await geometry(page)
  await at(page, 's20-wiz-press').click()
  await walk(page, 3.8, 2.6)
  await page.evaluate(() => { window.__world.answer = () => ({ accepted: true, reject_reason_key: 'pin_close_to_wall', yaw: 0 }) })
  await at(page, 's20-wiz-press').click()
  const warn = { active: true, nearest_m: 0.55, min_m: 0.81, retreat_ok: true, retreat_x: 2.8, retreat_y: 2.4, retreat_yaw: 0.5 }
  await page.evaluate((w) => window.__thSetTestPinWarning(w), warn)
  await expect(at(page, 's20-wizard')).toHaveCount(0)
  near(await center(at(page, 's20-map-aim-robot')), g.toScreen(A.x, A.y))
  await setWorld(page, { selected: null }) // 警告の間の見失いでも消さない
  await page.waitForTimeout(300)
  await expect(at(page, 's20-map-aim')).toBeVisible()
  await page.evaluate((w) => window.__thSetTestPinWarning(w), { ...warn, nearest_m: 0.7, retreat_x: 2.6, retreat_y: 2.2 })
  await expect.poll(async () => {
    const c = await center(at(page, 's20-map-aim-robot')), q = g.toScreen(2.8, 2.4)
    return Math.hypot(c.x - q.x, c.y - q.y)
  }).toBeLessThan(2)
  await page.evaluate(() => window.__thSetTestPinWarning({ active: false }))
  await expect(at(page, 's20-map-aim')).toHaveCount(0, { timeout: 500 }) // 機体が登録の状態を抜けるのを待たない
})

test('順番決め・ほかの方式・地図をタップしての間は、候補を出さない（対象だけ見せる）', async ({ page }) => {
  await open(page, 's20', { world: { selected: 'a' } })
  await at(page, 's20-order-start').click()
  await expect(persons(page, 's20')).toHaveCount(0)
  await expect(at(page, 's20-map-person')).toHaveCount(1)
  // 対象の印はピンを押すのを邪魔しない
  const pin = await center(page.locator('[data-testid="s20-map-pin-p1"] circle').first())
  const g = await geometry(page)
  await setWorld(page, { people: [{ id: 'a', ...g.toWorld(pin) }, B, C] })
  await page.waitForTimeout(250)
  await page.mouse.click(pin.x, pin.y)
  await expect(at(page, 's20-order-count')).toContainText('1')
  await at(page, 's20-order-cancel').click()
  const box = await at(page, 's20-reg-panel').boundingBox()
  await at(page, 's20-method-tap').click()
  await expect(persons(page, 's20')).toHaveCount(0)
  expect(await at(page, 's20-reg-panel').boundingBox()).toEqual(box) // 方式を替えてもボタンは動かない
})

test('手動パネルを開いている間、端の三角はパネルの下に入らず、見えている人にも重ならない', async ({ page }) => {
  await open(page, 's21', { world: { selected: 'a', people: [{ id: 'a', x: 3.6, y: 3.0 }, B, { id: 'c', x: 6.6, y: 4.4 }] } })
  await page.getByRole('button', { name: '手動' }).first().click()
  await page.waitForTimeout(400)
  const win = await page.locator('#jogWin').boundingBox()
  const marks = []
  for (const i of [0, 1, 2]) marks.push(await center(at(page, `s21-map-person-${i}`).locator('.rv-hit')))
  for (const m of marks) expect(m.x < win.x || m.y < win.y).toBe(true)
  for (const [i, j] of [[0, 1], [0, 2], [1, 2]]) expect(Math.hypot(marks[i].x - marks[j].x, marks[i].y - marks[j].y)).toBeGreaterThan(40)
})
