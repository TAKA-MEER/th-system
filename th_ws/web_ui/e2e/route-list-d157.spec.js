// 経路の一覧・選んだ経路の地図・元に戻す（Spec-webui §3.6・§3.7。D157・D158）。
// 機体は e2e/routeWorld.js の代役。
import { test, expect } from '@playwright/test'
import { ROUTES, NO_PICTURE, PREVIEWS, byId, openWithRobot, route, stamp } from './routeWorld.js'

const SEL = { mode: 'REPLAY', state: 'ROUTE_SEL', tracker_enabled: true }
const NEWEST_FIRST = ['route_c2', 'route_r', 'route_20261216_171900', 'route_c', 'route_k']
const UNNAMED = 'route_20261216_171900'

const open = (page, robot = {}, state = SEL) => openWithRobot(page, 'S14', state, { routes: ROUTES, ...robot })
const row = (page, id) => page.getByTestId(`s14-select-${id}`)
const ids = (page) => page.locator('[data-testid="s14-route-list"] [role="radio"]')
  .evaluateAll((els) => els.map((e) => e.dataset.testid.replace('s14-select-', '')))
const calls = (page, name) => page.evaluate((n) => (window[n] ?? []).map((c) => c.id), name)
const selected = (page) => page.locator('[data-testid="s14-route-list"] [aria-checked="true"]')
const shownRoute = (page) => page.getByTestId('s14-route-map').getAttribute('data-route-id')
const box = (page, id) => page.getByTestId(id).boundingBox()

test('行に形・名前・日時・長さが、新しく記録した順に出る', async ({ page }) => {
  await open(page)
  expect(await ids(page)).toEqual(NEWEST_FIRST)
  const c2 = row(page, 'route_c2')
  await expect(c2).toContainText('試験ブロックC2')
  await expect(c2.getByTestId('route-date')).toHaveText('1/21 10:42')
  await expect(c2).toContainText('5.1 m')
  await expect(c2.locator('svg polyline')).toHaveCount(1)
  await expect(row(page, 'route_c').getByTestId('route-date')).toHaveText(/^20\d\d\/12\/16 16:30$/)
  // 名前なしは、名前に日時が入っているので重ねない
  await expect(row(page, UNNAMED)).toContainText('名前なし 12/16 17:19')
  await expect(row(page, UNNAMED).getByTestId('route-date')).toHaveCount(0)
})

test('形も日時も無い古い経路と長い名前でも、行の高さは同じで「—」を出さない', async ({ page }) => {
  const old = { id: 'route_old', name: '古い経路', generation: 1, length_m: 6.1, recorded_at: { sec: 0, nanosec: 0 } }
  const long = route('route_long', '三階の渡り廊下から実験室の前を通って戻る長い名前の経路', stamp(2025, 3, 1, 9, 5), 123.4)
  await open(page, { routes: [old, long, ...ROUTES] })
  expect(await ids(page)).toEqual([...NEWEST_FIRST, 'route_long', 'route_old'])
  await expect(row(page, 'route_old').locator('svg polyline')).toHaveCount(0)
  await expect(row(page, 'route_old')).not.toContainText('—')
  const h = await page.locator('[data-testid="s14-route-list"] [role="radio"]').evaluateAll((els) => els.map((e) => e.offsetHeight))
  expect(new Set(h).size).toBe(1)
})

test('選んだ経路の地図・プレビュー・「この経路で進む」が同じ id を使う。並びが変わっても変わらない', async ({ page }) => {
  await open(page)
  await expect(page.getByTestId('s14-route-map-empty')).toHaveText('経路を選んでください')
  expect(await calls(page, '__thRoutePreviewCalls')).toEqual([])
  await row(page, 'route_r').click()
  await expect(page.getByTestId('s14-route-map-image')).toHaveCount(1)
  expect(await shownRoute(page)).toBe('route_r')
  // ほかの端末で新しい経路が増え、並びがずれる
  await page.evaluate((r) => window.__thSetTestRouteCatalog([r, ...window.__thTestRouteCatalog]),
    route('route_new', '新しい経路', stamp(2099, 1, 1), 3, [[0, 0], [1, 1]]))
  expect((await ids(page))[0]).toBe('route_new')
  await expect(selected(page)).toHaveAttribute('data-testid', 's14-select-route_r')
  expect(await shownRoute(page)).toBe('route_r')
  await page.getByTestId('s14-proceed').click()
  const sent = await page.evaluate(() => window.__thTriggerCalls.at(-1))
  expect(sent.trigger).toBe('ui.route_select')
  expect(sent.argJson).toEqual({ id: 'route_r' })
  expect(await calls(page, '__thRoutePreviewCalls')).toEqual(['route_r'])
})

test('遅れて来た前の経路の地図を、今の経路の地図として出さない', async ({ page }) => {
  await open(page)
  await page.evaluate((previews) => {
    window.__reply = {}
    window.__thTestRoutePreviewMap = (id) => new Promise((ok) => { window.__reply[id] = () => ok(previews[id]) })
  }, PREVIEWS)
  await row(page, 'route_r').click()
  await row(page, 'route_k').click()
  await expect(page.getByTestId('s14-route-map-line')).toHaveCount(1) // 返事の前は一覧の形で線だけ
  const line = () => page.getByTestId('s14-route-map-line').getAttribute('points')
  const before = await line()
  await page.evaluate(() => window.__reply.route_r())
  await page.waitForTimeout(200)
  await expect(page.getByTestId('s14-route-map-image')).toHaveCount(0)
  expect(await line()).toBe(before)
  await page.evaluate(() => window.__reply.route_k())
  await expect(page.getByTestId('s14-route-map-image')).toHaveCount(1)
  // 前の経路の返事は、その経路のものとして覚えている（もう一度は呼ばない）
  await row(page, 'route_r').click()
  await expect(page.getByTestId('s14-route-map-image')).toHaveCount(1)
  expect(await calls(page, '__thRoutePreviewCalls')).toEqual(['route_r', 'route_k'])
})

test('録り直した経路は取り直す', async ({ page }) => {
  await open(page)
  await row(page, 'route_r').click()
  await expect(page.getByTestId('s14-route-map-image')).toHaveCount(1)
  await page.evaluate(() => window.__thSetTestRouteCatalog(
    window.__thTestRouteCatalog.map((r) => (r.id === 'route_r' ? { ...r, generation: 2 } : r))))
  await expect.poll(() => calls(page, '__thRoutePreviewCalls')).toEqual(['route_r', 'route_r'])
})

test('地図の絵は今の配色に直して描く', async ({ page }) => {
  await open(page)
  await row(page, 'route_r').click()
  const colors = await page.getByTestId('s14-route-map-image').evaluate(async (el) => {
    const img = new Image()
    img.src = el.getAttribute('href')
    await img.decode()
    const c = document.createElement('canvas')
    c.width = img.width; c.height = img.height
    const g = c.getContext('2d')
    g.drawImage(img, 0, 0)
    const d = g.getImageData(0, 0, c.width, c.height).data
    const seen = new Set()
    for (let i = 0; i < d.length; i += 4) seen.add([d[i], d[i + 1], d[i + 2]].join())
    return [...seen].sort()
  })
  expect(colors).toEqual(['128,128,128', '221,226,232', '255,255,255'])
})

test('地図の画像の無い経路は線だけを描き、印と 1 行を出してもボタンは動かない', async ({ page }) => {
  await open(page)
  const before = [await box(page, 's14-proceed'), await box(page, 's14-delete')]
  await row(page, 'route_c').click()
  await expect(row(page, 'route_c').getByTestId('route-no-map')).toBeVisible()
  await expect(page.getByTestId('s14-select-no-map')).toBeVisible()
  await expect(page.getByTestId('s14-route-map-line')).toHaveCount(1)
  await expect(page.getByTestId('s14-route-map-image')).toHaveCount(0)
  expect([await box(page, 's14-proceed'), await box(page, 's14-delete')]).toEqual(before)
})

test('地図の画像なしの印は、選ばなくても has_picture が false の行にだけ出る。値が無ければ出さない', async ({ page }) => {
  const { has_picture: _, ...unknown } = byId('route_k') // 値を送らない機体
  await open(page, { routes: [...ROUTES.filter((r) => r.id !== 'route_k'), unknown] })
  const marked = () => page.locator('[role="radio"]:has([data-testid="route-no-map"])').evaluateAll((els) => els.map((e) => e.dataset.testid))
  expect(await marked()).toEqual(['s14-select-route_c'])
  expect(await calls(page, '__thRoutePreviewCalls')).toEqual([])
  await row(page, 'route_k').click()
  await expect(page.getByTestId('s14-route-map-line')).toHaveCount(1)
  await expect(page.getByTestId('s14-select-no-map')).toHaveCount(0)
  expect(await marked()).toEqual(['s14-select-route_c'])
})

test('画像なしの 1 行は、地図の返事を待たずに出る', async ({ page }) => {
  await open(page)
  await page.evaluate(() => { window.__thTestRoutePreviewMap = () => new Promise(() => {}) })
  await row(page, 'route_c').click()
  await expect(page.getByTestId('s14-select-no-map')).toBeVisible()
  await row(page, 'route_r').click()
  await expect(page.getByTestId('s14-select-no-map')).toHaveCount(0)
})

test('地図を取れなかったときは線だけ。画像なしとは出さない', async ({ page }) => {
  await open(page, { previews: { route_c: { ...PREVIEWS.route_c, picture: NO_PICTURE } } })
  await row(page, 'route_r').click()
  await expect(page.getByTestId('s14-route-map-line')).toHaveCount(1)
  await expect(page.getByTestId('s14-select-no-map')).toHaveCount(0)
  await expect(page.getByTestId('s14-proceed')).toBeEnabled()
})

test('続けて 2 件消して 2 件戻す。読み込み直しても戻せ、戻した経路が選ばれる', async ({ page }) => {
  await open(page)
  const before = [await box(page, 's14-delete'), await box(page, 's14-proceed')]
  await expect(page.getByTestId('s14-undo')).toHaveCount(0)
  for (const id of ['route_r', UNNAMED]) {
    await row(page, id).click()
    await page.getByTestId('s14-delete').click()
    await expect(row(page, id)).toHaveCount(0)
    await expect(selected(page)).toHaveCount(0)
  }
  await expect(page.getByTestId('s14-deleted')).toHaveText('「名前なし 12/16 17:19」を削除しました')
  // 別の経路を選んでも消えない
  await row(page, 'route_k').click()
  await expect(page.getByTestId('s14-undo')).toBeVisible()
  expect([await box(page, 's14-delete'), await box(page, 's14-proceed')]).toEqual(before)

  await page.reload()
  await expect(page.getByTestId('s14-deleted')).toHaveText('「名前なし 12/16 17:19」を削除しました')
  await page.getByTestId('s14-undo').click()
  await expect(selected(page)).toHaveAttribute('data-testid', `s14-select-${UNNAMED}`)
  await expect(page.getByTestId('s14-deleted')).toHaveText('「廊下の往復」を削除しました')
  await page.getByTestId('s14-undo').click()
  await expect(selected(page)).toHaveAttribute('data-testid', 's14-select-route_r')
  await expect(page.getByTestId('s14-undo')).toHaveCount(0)
  expect(await ids(page)).toEqual(NEWEST_FIRST)
  expect(await calls(page, '__thRouteRestoreCalls')).toEqual([UNNAMED, 'route_r'])
})

test('返事のあとで一覧が届いても、戻した経路が選ばれて見える所に来る', async ({ page }) => {
  const many = Array.from({ length: 20 }, (_, i) => route(`m${i}`, `経路 ${i}`, stamp(2025, 2, 1 + i), 3, [[0, 0], [1, 1]]))
  await open(page, { routes: many, trash: [byId('route_k')] })
  await page.evaluate(() => { window.__thTestRestoreRoute = (id) => ({ success: true, id, message: '' }) })
  await page.getByTestId('s14-route-list').evaluate((el) => { el.scrollTop = el.scrollHeight })
  await page.getByTestId('s14-undo').click()
  await expect(selected(page)).toHaveCount(0)
  await page.evaluate((r) => {
    window.__thSetTestRouteTrash([])
    window.__thSetTestRouteCatalog([...window.__thTestRouteCatalog, r])
  }, byId('route_k'))
  await expect(selected(page)).toHaveAttribute('data-testid', 's14-select-route_k')
  await expect(selected(page)).toBeInViewport({ ratio: 1 })
})

test('消したあとは残りが 1 件でも選ばない。戻せる経路が無い 1 件だけの一覧は、開いたときに選ぶ', async ({ page }) => {
  await open(page, { routes: ROUTES.slice(0, 2) })
  await row(page, 'route_c').click()
  await page.getByTestId('s14-delete').click()
  await expect(page.getByTestId('s14-undo')).toBeVisible()
  await expect(selected(page)).toHaveCount(0)
  await expect(page.getByTestId('s14-delete')).toBeDisabled()
  await page.reload() // 開き直しても、戻せる経路がある間は選ばない
  await expect(page.getByTestId('s14-undo')).toBeVisible()
  await expect(selected(page)).toHaveCount(0)
})

test('経路が 1 件だけなら、開いたときに選んである', async ({ page }) => {
  await open(page, { routes: ROUTES.slice(0, 1) })
  await expect(selected(page)).toHaveAttribute('data-testid', 's14-select-route_c')
})

test('戻せる経路の一覧が届くまで、1 件でも選ばない', async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(window, '__thTestRouteTrash', { get: () => null, set() {} }) })
  await open(page, { routes: ROUTES.slice(0, 1) })
  await expect(row(page, 'route_c')).toBeVisible()
  await expect(selected(page)).toHaveCount(0)
  await page.evaluate(() => window.__thSetTestRouteTrash([]))
  await expect(selected(page)).toHaveCount(1)
})

test('削除・元に戻すを断られたら理由を出し、一覧もボタンも動かない', async ({ page }) => {
  await open(page, { trash: [route('route_x', '消した経路', stamp(2025, 1, 1), 1)] })
  await row(page, 'route_r').click()
  const before = await box(page, 's14-delete')
  await page.evaluate(() => {
    window.__thTestDeleteRoute = { success: false, message: 'この経路は使われています' }
    window.__thTestRestoreRoute = { success: false, id: '', message: '元に戻す経路が変わりました' }
  })
  await page.getByTestId('s14-delete').click()
  await expect(page.getByTestId('s14-delete-msg')).toHaveText('この経路は使われています')
  await expect(selected(page)).toHaveAttribute('data-testid', 's14-select-route_r')
  await page.getByTestId('s14-undo').click()
  await expect(page.getByTestId('s14-delete-msg')).toHaveText('元に戻す経路が変わりました')
  expect(await box(page, 's14-delete')).toEqual(before)
  await row(page, 'route_k').click()
  await expect(page.getByTestId('s14-delete-msg')).toHaveCount(0)
})

test('削除の返事を待つ間は、もう一度の削除・元に戻す・進むを押せない', async ({ page }) => {
  await open(page, { trash: [route('route_x', '消した経路', stamp(2025, 1, 1), 1)] })
  await row(page, 'route_r').click()
  await page.evaluate(() => { window.__thTestDeleteRoute = () => new Promise((ok) => { window.__done = () => ok({ success: true, message: '' }) }) })
  await page.getByTestId('s14-delete').click()
  for (const id of ['s14-delete', 's14-undo']) await expect(page.getByTestId(id)).toBeDisabled()
  await page.getByTestId('s14-proceed').click({ force: true })
  expect(await page.evaluate(() => (window.__thTriggerCalls ?? []).filter((c) => c.trigger === 'ui.route_select').length)).toBe(0)
  await page.evaluate(() => window.__done())
  await expect(page.getByTestId('s14-undo')).toBeEnabled()
  expect(await calls(page, '__thRouteDeleteCalls')).toEqual(['route_r'])
})

// 横長・縦長 × ふつう・特大: 何を出してもボタンの位置が変わらず、地図の道具や互いに重ならない
for (const [name, viewport] of [['横長', { width: 1280, height: 720 }], ['縦長', { width: 960, height: 1280 }]]) {
  for (const fs of ['normal', 'xlarge']) {
    test(`${name} ${fs}: ボタンは動かず、重ならない`, async ({ page }) => {
      await page.setViewportSize(viewport)
      await page.addInitScript((v) => localStorage.setItem('th.fontScale', v), fs)
      const many = Array.from({ length: 30 }, (_, i) => route(`m${i}`, `経路 ${i}`, stamp(2025, 2, 1 + i), 3, [[0, 0], [1, 1]]))
      await open(page, { routes: [...ROUTES, ...many] })
      const pos = async () => [await box(page, 's14-delete'), await box(page, 's14-proceed')]
      const before = await pos()
      await row(page, 'route_c').click()
      expect(await pos()).toEqual(before)
      await page.getByTestId('s14-delete').click()
      await expect(page.getByTestId('s14-undo')).toBeVisible()
      expect(await pos()).toEqual(before)
      await page.getByTestId('s14-route-list').evaluate((el) => { el.scrollTop = el.scrollHeight })
      expect(await pos()).toEqual(before)
      // どのボタンも、四隅の少し内側を押すとそのボタンに届く
      for (const id of ['s14-delete', 's14-undo', 's14-proceed']) {
        const hit = await page.getByTestId(id).evaluate((el) => {
          const r = el.getBoundingClientRect()
          return [[r.left + 6, r.top + 6], [r.right - 6, r.top + 6], [r.left + 6, r.bottom - 6], [r.right - 6, r.bottom - 6]]
            .every(([x, y]) => el.contains(document.elementFromPoint(x, y)))
        })
        expect(hit, id).toBe(true)
      }
    })
  }
}

test('S-13 の録り直しも同じ行で、押した行の経路を上書きする', async ({ page }) => {
  await openWithRobot(page, 'S13', { mode: 'TEACH_MANUAL', state: 'ROUTE_SEL' }, { routes: ROUTES })
  const rows = page.getByTestId('s13-route-row')
  await expect(rows.nth(1)).toContainText('廊下の往復')
  await expect(page.getByTestId('route-no-map')).toHaveCount(1)
  await expect(rows.nth(3).getByTestId('route-no-map')).toBeVisible()
  await expect(rows.nth(1).getByTestId('route-date')).toHaveText('1/18 15:07')
  await rows.nth(1).click()
  await expect(rows.nth(1)).toContainText('もう一度押すと上書き')
  await rows.nth(1).click()
  const sent = await page.evaluate(() => window.__thTriggerCalls.filter((c) => c.argJson?.id).map((c) => c.argJson.id))
  expect(sent).toEqual(['route_r'])
})

// どの経路を上書きするかは、確認の間こそ読めないといけない
for (const [screen, mode] of [['S12', 'TEACH_FOLLOW'], ['S13', 'TEACH_MANUAL']]) {
  for (const fs of ['normal', 'xlarge']) {
    test(`${screen} ${fs}: 「もう一度押すと上書き」の間も、画像なしの経路の名前が全部読める`, async ({ page }) => {
      await page.addInitScript((v) => localStorage.setItem('th.fontScale', v), fs)
      await openWithRobot(page, screen, { mode, state: 'ROUTE_SEL', tracker_enabled: true },
        { routes: ROUTES, targets: { candidates: [{ x: 1.2, y: 0.4 }], selected_index: 0, confidence: 0.87, is_lost: false, lost_reason: '' } })
      const r = page.getByTestId(`${screen.toLowerCase()}-route-row`).nth(3)
      const h = (await r.boundingBox()).height
      await r.click()
      await expect(r).toContainText('もう一度押すと上書き')
      expect((await r.boundingBox()).height).toBe(h)
      const name = await r.locator('b').evaluate((el) => {
        const [n, l] = [el.getBoundingClientRect(), el.closest('button').querySelector('.rr-armed').getBoundingClientRect()]
        return { cut: el.scrollWidth > el.clientWidth, over: n.right > l.left && n.left < l.right && n.bottom > l.top && n.top < l.bottom }
      })
      expect(name).toEqual({ cut: false, over: false })
    })
  }
}
