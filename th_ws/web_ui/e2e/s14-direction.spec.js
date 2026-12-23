// D130 / #52: S-14 の進む向き（始点へ│終点へ）。画面は機体の /route/status を映すだけで、
// 押しても機体の値が変わるまで選択は動かさない。向かう先の端にいる間だけ再生を断る。
import { test, expect } from '@playwright/test'
import {
  gotoScreenWithRouteRobot, gotoScreenWithEffect, gotoScreenWithDevMode, setTestState,
} from './helpers.js'

const ROUTES = [{ id: 'r1', name: '経路1', length_m: 5, point_count: 10 }]
// preview は進む順（終点へ向かうときの並び）。
const FWD = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 1 }, { x: 3, y: 2 }]
const REV = [...FWD].reverse()

const ST = (o = {}) => ({
  localize_quality: 'high', direction_decided: true, reverse: false, at_end: false,
  robot_end: '', direction_note: '', arrived_end: '', ...o,
})

async function openS14(page, stateName, status, preview = FWD) {
  await gotoScreenWithRouteRobot(page, 'S14',
    { mode: 'REPLAY', state: stateName },
    { routes: ROUTES, preview, status })
  await page.locator('#s14').waitFor()
}

const run = (page) => page.getByTestId('stop-run-toggle-run')
const toStart = (page) => page.getByTestId('s14-dir-start')
const toEnd = (page) => page.getByTestId('s14-dir-end')
const calls = (page) => page.evaluate(() => window.__thTriggerCalls ?? [])
const setStatus = (page, v) => page.evaluate((x) => window.__thSetTestRouteStatus(x), v)
const degs = (page) => page.getByTestId('s14-map-arrow')
  .evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-deg'))))

test('向きは機体の値を映し、押しても機体が変えるまで選択は動かない', async ({ page }) => {
  await openS14(page, 'READY', ST())
  await expect(toEnd(page)).toHaveAttribute('aria-pressed', 'true')
  await expect(toStart(page)).toHaveAttribute('aria-pressed', 'false')
  await expect(toStart(page)).toHaveText('始点へ')
  await expect(toEnd(page)).toHaveText('終点へ')
  await toStart(page).click()
  const sent = (await calls(page)).filter((c) => c.trigger === 'ui.replay_direction')
  expect(sent.map((c) => c.argJson)).toEqual([{ reverse: true }])
  await expect(toStart(page)).toHaveAttribute('aria-pressed', 'false')
  await setStatus(page, ST({ reverse: true }))
  await expect(toStart(page)).toHaveAttribute('aria-pressed', 'true')
  await expect(toEnd(page)).toHaveAttribute('aria-pressed', 'false')
})

test('選んでいる側をもう一度押しても何も送らない。終点へは reverse:false', async ({ page }) => {
  await openS14(page, 'PAUSE', ST({ reverse: true }), REV)
  await toStart(page).click()
  expect((await calls(page)).filter((c) => c.trigger === 'ui.replay_direction')).toHaveLength(0)
  await toEnd(page).click()
  const sent = (await calls(page)).filter((c) => c.trigger === 'ui.replay_direction')
  expect(sent.map((c) => c.argJson)).toEqual([{ reverse: false }])
})

for (const [name, state, status, reason] of [
  ['走行中', 'RUN', ST(), '停止中に変更'],
  ['探索中', 'LOCALIZE', ST({ direction_decided: false, localize_quality: 'searching' }), '位置を探しています'],
  ['向き未決定', 'READY', ST({ direction_decided: false }), '位置が決まると選べます'],
  ['古い機体（値が無い）', 'READY', { localize_quality: 'high' }, '位置が決まると選べます'],
]) {
  test(`${name}は向きを変えられず理由が出る`, async ({ page }) => {
    await openS14(page, state, status)
    await expect(toStart(page)).toBeDisabled()
    await expect(toEnd(page)).toBeDisabled()
    await expect(page.getByTestId('s14-dir-reason')).toHaveText(reason)
  })
}

test('経路選択のカードに向きの切り替えは無く、id だけを送る', async ({ page }) => {
  await openS14(page, 'ROUTE_SEL', ST())
  const card = page.getByTestId('s14-select-card')
  await expect(card).toBeVisible()
  await expect(card.getByRole('button', { name: /始点へ|終点へ/ })).toHaveCount(0)
  await expect(toStart(page)).toBeDisabled()
  await expect(toEnd(page)).toHaveAttribute('aria-pressed', 'false')
  await page.getByTestId('s14-proceed').click()
  const sel = (await calls(page)).find((c) => c.trigger === 'ui.route_select')
  expect(sel.argJson).toEqual({ id: 'r1' })
})

for (const [reverse, text] of [[false, '機体は終点にいます'], [true, '機体は始点にいます']]) {
  test(`向かう先の端にいると再生できず「${text}」が出る`, async ({ page }) => {
    await openS14(page, 'READY', ST({ at_end: true, reverse }), reverse ? REV : FWD)
    await expect(run(page)).toBeDisabled()
    await expect(page.getByTestId('s14-at-end')).toHaveText(text)
    await expect(page.getByTestId('s14-reselect')).not.toHaveClass(/blink-slow/)
    // 向きは変えられる（それが直し方）。
    await expect(reverse ? toEnd(page) : toStart(page)).toBeEnabled()
  })
}

test('着いて反対向きになったら再生するを押せて、札は着いた端の名前', async ({ page }) => {
  await openS14(page, 'PAUSE', ST({ arrived: true, reverse: true, arrived_end: 'end' }), REV)
  await expect(run(page)).toBeEnabled()
  await expect(run(page)).toHaveText('再生する')
  await expect(page.getByTestId('s14-ended')).toContainText('終点')
  await expect(page.getByTestId('s14-at-end')).toHaveCount(0)
  await setStatus(page, ST({ arrived: true, reverse: false, arrived_end: 'start' }))
  await expect(page.getByTestId('s14-ended')).toContainText('始点')
  await expect(run(page)).toBeEnabled()
  await run(page).click()
  expect((await calls(page)).some((c) => c.trigger === 'ui.run')).toBe(true)
})

test('始点・終点の名前は向きを変えても同じ場所のまま', async ({ page }) => {
  await openS14(page, 'READY', ST())
  const at = async (id) => {
    const el = page.getByTestId(id)
    return [await el.getAttribute('x'), await el.getAttribute('y')]
  }
  const start = await at('s14-map-route-start-label')
  const end = await at('s14-map-route-end-label')
  expect(start).not.toEqual(end)
  await setStatus(page, ST({ reverse: true }))
  await page.evaluate((p) => window.__thSetTestRoutePreview(p), REV)
  await expect.poll(() => at('s14-map-route-start-label')).toEqual(start)
  expect(await at('s14-map-route-end-label')).toEqual(end)
  await expect(page.getByTestId('s14-map-route-end')).toBeVisible()
})

test('経路の矢印は進む向きを指し、向きを変えると反対になる', async ({ page }) => {
  await openS14(page, 'READY', ST())
  await expect(page.getByTestId('s14-map-arrow').first()).toBeVisible()
  const fwd = await degs(page)
  expect(fwd.length).toBeGreaterThan(1)
  expect(Math.abs(fwd[0]), '最初の区間は +x').toBeLessThan(5)
  expect(Math.abs(fwd.at(-1) + 90), '最後の区間は +y（画面では上）').toBeLessThan(5)
  await setStatus(page, ST({ reverse: true }))
  await page.evaluate((p) => window.__thSetTestRoutePreview(p), REV)
  await expect.poll(async () => Math.round((await degs(page))[0])).toBe(90)
  expect(Math.abs(Math.abs((await degs(page)).at(-1)) - 180)).toBeLessThan(5)
})

test('向きが決まるまで矢印は出さない', async ({ page }) => {
  await openS14(page, 'LOCALIZE', ST({ direction_decided: false, localize_quality: 'searching' }))
  await expect(page.getByTestId('s14-map-path')).toHaveCount(1)
  await expect(page.getByTestId('s14-map-arrow')).toHaveCount(0)
})

for (const [note, text] of [
  ['ambiguous', '機体がいるのは始点側か終点側か、確かめてください'],
  ['opposite_failed', '反対の端では位置が合いません'],
]) {
  test(`注意「${text}」は止まっている間だけ出る`, async ({ page }) => {
    await openS14(page, 'READY', ST({ direction_note: note }))
    await expect(page.getByTestId('s14-dir-note')).toHaveText(text)
    await setTestState(page, { mode: 'REPLAY', state: 'PAUSE' })
    await expect(page.getByTestId('s14-dir-note')).toHaveText(text)
    await setTestState(page, { mode: 'REPLAY', state: 'RUN' })
    await expect(page.getByTestId('s14-dir-note')).toHaveCount(0)
  })
}

test('一時停止中に経路から離れていれば印で知らせる', async ({ page }) => {
  await openS14(page, 'PAUSE', ST({ localize_quality: 'off_route' }))
  await expect(page.getByTestId('s14-localize-quality')).toContainText('経路から離れています')
  // D139: 右列 ① は印のまま。ずれは地図の左上に残る
  await expect(page.getByTestId('s14-heading')).toHaveCount(0)
  await expect(page.getByTestId('s14-xtrack')).toBeVisible()
})

test('画面とヘルプに「順再生」「逆再生」を出さない', async ({ page }) => {
  await openS14(page, 'PAUSE', ST({ at_end: true, direction_note: 'ambiguous' }))
  const html = await page.content()
  expect(html).not.toMatch(/順再生|逆再生/)
})

// D123: 到着の知らせは状態の帯の 1 件
const arrival = (page) => page.locator('[data-testid="band-item"][data-key="route_end"]')

test('LOCALIZE に入ると前の再生の終点の知らせが消える', async ({ page }) => {
  const guide = { name: 'guide', dest: 'WebUI', args_json: JSON.stringify({ key: 'route_end' }) }
  await gotoScreenWithEffect(page, 'S14', { mode: 'REPLAY', state: 'PAUSE' }, guide)
  await page.locator('#s14').waitFor()
  await expect(arrival(page)).toContainText('経路の終点に到着しました')
  await setTestState(page, { mode: 'REPLAY', state: 'LOCALIZE' })
  await expect(arrival(page)).toHaveCount(0)
})

// D130・§4.0: 右列の手動以外の操作を押したら手動の窓（W-6）は閉じる。
for (const [name, state, status, press] of [
  ['停止する', 'RUN', ST(), (p) => p.getByTestId('stop-run-toggle-stop').click()],
  ['再生する', 'READY', ST(), (p) => run(p).click()],
  ['始点へ', 'PAUSE', ST(), (p) => toStart(p).click()],
  ['選んでいる側の終点へ', 'PAUSE', ST(), (p) => toEnd(p).click()],
  ['経路を選び直す', 'PAUSE', ST(), (p) => p.getByTestId('s14-reselect').click()],
  ['地図全体から探す', 'LOCALIZE', ST({ localize_quality: 'failed', direction_decided: false }),
    (p) => p.getByTestId('s14-localize-global').click()],
]) {
  test(`「${name}」を押すと手動の窓が閉じる`, async ({ page }) => {
    await openS14(page, state, status)
    await page.getByTestId('s14-manual').click()
    await expect(page.locator('#jogWin.show')).toBeVisible()
    await press(page)
    await expect(page.locator('#jogWin.show')).toHaveCount(0)
  })
}

test('再生速度の段では手動の窓を閉じない', async ({ page }) => {
  await openS14(page, 'PAUSE', ST())
  await page.getByTestId('s14-manual').click()
  await page.getByTestId('s14-replay-speed').getByRole('button', { name: '低速' }).click()
  await expect(page.locator('#jogWin.show')).toBeVisible()
})

test('D130 案内は着いた端の名前で、次の再生が始まっても語を変えない', async ({ page }) => {
  await openS14(page, 'PAUSE', ST())
  const show = (stamp) => page.evaluate((t) => window.__thSetTestSystemEffect({
    header: { stamp: { sec: t, nanosec: 0 } },
    name: 'guide', dest: 'WebUI', args_json: JSON.stringify({ key: 'route_end' }),
  }), stamp)
  const banner = arrival(page)
  await setStatus(page, ST({ arrived: true, reverse: false, arrived_end: 'start' }))
  await show(1)
  await expect(banner).toHaveText('経路の始点に到着しました')
  await setStatus(page, ST({ arrived: false, arrived_end: '' }))
  await expect(banner).toHaveText('経路の始点に到着しました')
  await setStatus(page, ST({ arrived: true, reverse: true, arrived_end: 'end' }))
  await show(2)
  await expect(banner).toHaveText('経路の終点に到着しました')
  await setStatus(page, ST({ arrived: true, reverse: false, arrived_end: 'start' }))
  await show(3)
  await expect(banner).toHaveText('経路の始点に到着しました')
  // 帯には閉じるボタンが無い。消えたあとの次の案内に、前の端の名前を持ち越さない
  await setTestState(page, { mode: 'REPLAY', state: 'LOCALIZE' })
  await expect(banner).toHaveCount(0)
  await setStatus(page, ST({ arrived: false, arrived_end: '' }))
  await setTestState(page, { mode: 'REPLAY', state: 'PAUSE' })
  await show(4)
  await expect(banner).toHaveText('経路の終点に到着しました')
})

// 右列に 1 行足したので、どの大きさでもボタンが重ならない・はみ出さない・切れないことと、
// 主表示の高さが「進む向き」の行に食われないことを縛る。
const DEV_AB = { dev_mode: true, ignore: { auto_brake: true }, effective: { auto_brake: true } }

const measure = (page) => page.evaluate(() => {
  const app = document.getElementById('app').getBoundingClientRect()
  const targets = [...document.querySelectorAll(
    '#s14 [data-pos="toggle"] button, #s14 [data-pos="ops"] button, #s14 [data-pos="jog"] button,'
    + ' #s14 [data-testid="s14-auto-brake-card"], #s14 .s14-dir-label')]
  const items = targets.map((e) => {
    const b = e.getBoundingClientRect()
    const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)
    return {
      name: e.getAttribute('data-testid') || e.textContent.trim().slice(0, 12),
      l: b.left, t: b.top, r: b.right, b: b.bottom,
      outside: b.left < app.left - 0.5 || b.top < app.top - 0.5 || b.right > app.right + 0.5 || b.bottom > app.bottom + 0.5,
      cut: e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1,
      covered: !(hit && (e === hit || e.contains(hit))),
    }
  })
  const overlaps = []
  items.forEach((a, i) => items.slice(i + 1).forEach((c) => {
    if (a.l < c.r - 0.5 && c.l < a.r - 0.5 && a.t < c.b - 0.5 && c.t < a.b - 0.5) overlaps.push(`${a.name} / ${c.name}`)
  }))
  // 右列の枠からこぼれて、たまたま重ならないだけ、も認めない。
  const rcol = document.querySelector('#s14 .rcol').getBoundingClientRect()
  const spill = [...document.querySelectorAll('#s14 .rcol button')]
    .filter((e) => e.getBoundingClientRect().bottom > rcol.bottom + 0.5)
    .map((e) => e.getAttribute('data-testid') || e.textContent.trim().slice(0, 12))
  const bad = (k) => items.filter((x) => x[k]).map((x) => x.name)
  return {
    count: items.length, spill, overlaps, outside: bad('outside'), cut: bad('cut'), covered: bad('covered'),
    main: document.querySelector('#s14 [data-pos="main"]').getBoundingClientRect().height,
  }
})

// 主表示の高さ（画面上の px。[通常, 帯あり, 帯あり・特大]）。「進む向き」の行を足す前の画面と同じ値。
// 特大は帯の中の字が大きくなる分だけ帯が高い。
const MAIN_HEIGHT = {
  '1280x720': [494, 380, 375], '1280x800': [494, 380, 375], '960x1280': [712, 598, 593], '800x1280': [593, 498, 494],
}

for (const [w, h] of [[1280, 720], [1280, 800], [960, 1280], [800, 1280]]) {
  for (const font of ['normal', 'xlarge']) {
    for (const dev of [false, true]) {
      test(`右列が収まる ${w}x${h} 文字=${font} 開発モードの自動ブレーキ=${dev}`, async ({ page }) => {
        await page.setViewportSize({ width: w, height: h })
        await page.addInitScript((f) => window.localStorage.setItem('th.fontScale', f), font)
        const state = { mode: 'REPLAY', state: 'PAUSE', zone: 'IN', auto_brake: true }
        if (dev) await gotoScreenWithDevMode(page, 'S14', state, DEV_AB)
        else await openS14(page, 'PAUSE', ST())
        await page.locator('#s14').waitFor()
        await expect(toStart(page)).toBeVisible()
        await expect(page.getByTestId('s14-auto-brake-card')).toHaveCount(dev ? 1 : 0)
        const got = await measure(page)
        expect(got.count).toBeGreaterThanOrEqual(dev ? 11 : 9)
        const { overlaps, spill, outside, cut, covered } = got
        expect({ overlaps, spill, outside, cut, covered })
          .toEqual({ overlaps: [], spill: [], outside: [], cut: [], covered: [] })
        expect(Math.round(got.main)).toBe(MAIN_HEIGHT[`${w}x${h}`][dev ? (font === 'xlarge' ? 2 : 1) : 0])
      })
    }
  }
}
