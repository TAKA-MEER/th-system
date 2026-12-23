// fix-63: 教示（追従）（S-12）の入口（ROUTE_SEL・CONFIRM）では、経路カードが
// レーダーの上に乗り対象の丸を覆っていた。入口だけレーダーとカードを並べ、
// どの候補も普通の click で選べることを縛る（S-13 の入口は変えない）。
import { test, expect } from '@playwright/test'

// 正面（遠）・左右の端・近い正面の 4 人。対象は未選択なのでカードの開始は押せないが、
// 丸そのものは押せる（そこで ui.select_target を送る）。
const CANDIDATES = [
  { x: 1.8, y: 0 },
  { x: 0, y: 1.7 },
  { x: 0, y: -1.7 },
  { x: 0.55, y: 0.3 },
]

const SIZES = [
  { name: '横長1280', width: 1280, height: 800 },
  { name: '横長1024', width: 1024, height: 768 },
  { name: '縦長800', width: 800, height: 1280 },
]

function makeRoutes(n) {
  return Array.from({ length: n }, (_, i) => ({
    id: `route_r${i}`,
    name: `経路 ${i}`,
    length_m: 3 + i * 0.1,
    point_count: 10 + i,
    start_yaw: 0,
    recorded_at: 0,
  }))
}

async function openS12Entry(page, { size, state = 'ROUTE_SEL', routes = 1 } = {}) {
  await page.setViewportSize({ width: size.width, height: size.height })
  await page.addInitScript(({ s, r, tg }) => {
    window.__thTestState = s
    window.__thTestScreen = 'S12'
    window.__thTestRouteCatalog = r
    window.__thTestPersonTargets = tg
  }, {
    s: { mode: 'TEACH_FOLLOW', state, tracker_enabled: true },
    r: makeRoutes(routes),
    tg: { candidates: CANDIDATES, selected_index: -1, confidence: 0, is_lost: false, lost_reason: '' },
  })
  await page.goto('/')
  await page.locator('#s12').waitFor()
  await expect(page.getByTestId('s12-route-list')).toBeVisible()
}

function rectsOverlap(a, b) {
  return a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1
}

async function entryGeometry(page) {
  return page.evaluate(() => {
    const box = (el) => {
      const r = el.getBoundingClientRect()
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
    }
    const mainEl = document.querySelector('#s12 [data-pos="main"]')
    return {
      main: box(mainEl),
      radar: box(document.querySelector('.s12-radar')),
      entry: box(document.querySelector('.s12-entry')),
      card: box(document.querySelector('[data-mc="entry-card"]')),
      radarOpacity: getComputedStyle(document.querySelector('.s12-radar')).opacity,
      scroll: {
        docH: document.documentElement.scrollHeight,
        docW: document.documentElement.scrollWidth,
        innerH: window.innerHeight,
        innerW: window.innerWidth,
      },
    }
  })
}

async function expectEntryLayout(page, size) {
  const g = await entryGeometry(page)
  const portrait = size.height > size.width
  // カードとレーダーは重ならず、どちらも主表示の中に収まる（並びは横＝左右・縦＝上下）
  expect(rectsOverlap(g.radar, g.card), `レーダーとカードが重なっている: ${JSON.stringify(g)}`).toBe(false)
  expect(rectsOverlap(g.radar, g.entry), 'レーダーと入口の区画が重なっている').toBe(false)
  if (portrait) {
    expect(g.radar.bottom, '縦長でレーダーがカードより下にある').toBeLessThanOrEqual(g.card.top + 1)
  } else {
    expect(g.radar.right, '横長でレーダーがカードより右にある').toBeLessThanOrEqual(g.card.left + 1)
  }
  for (const [label, r] of [['レーダー', g.radar], ['カード', g.card], ['入口', g.entry]]) {
    expect(r.left, `${label}が主表示の左にはみ出している`).toBeGreaterThanOrEqual(g.main.left - 1)
    expect(r.top, `${label}が主表示の上にはみ出している`).toBeGreaterThanOrEqual(g.main.top - 1)
    expect(r.right, `${label}が主表示の右にはみ出している`).toBeLessThanOrEqual(g.main.right + 1)
    expect(r.bottom, `${label}が主表示の下にはみ出している`).toBeLessThanOrEqual(g.main.bottom + 1)
  }
  // 画面全体はスクロールしない
  expect(g.scroll.docH, '画面全体が縦にスクロールする').toBeLessThanOrEqual(g.scroll.innerH + 1)
  expect(g.scroll.docW, '画面全体が横にスクロールする').toBeLessThanOrEqual(g.scroll.innerW + 1)
  // レーダーは薄くしない
  expect(g.radarOpacity, 'レーダーが薄くなっている').toBe('1')
  return g
}

async function expectCandidatesClickable(page) {
  for (let i = 0; i < CANDIDATES.length; i++) {
    const cand = page.getByTestId(`radar-cand-${i}`)
    const box = await cand.boundingBox()
    expect(box, `候補 ${i} の矩形が取れない`).not.toBeNull()
    const cx = box.x + box.width / 2
    const cy = box.y + box.height / 2
    const hit = await page.evaluate(({ x, y }) => {
      const el = document.elementFromPoint(x, y)
      return {
        testId: el?.closest?.('[data-testid]')?.getAttribute('data-testid') ?? null,
        inEntry: !!el?.closest?.('.s12-entry'),
        tag: el?.tagName ?? null,
      }
    }, { x: cx, y: cy })
    expect(hit.inEntry, `候補 ${i} の中心が入口カードに覆われている (${cx},${cy})`).toBe(false)
    expect(hit.testId, `候補 ${i} の中心の要素が候補でない: ${JSON.stringify(hit)}`).toBe(`radar-cand-${i}`)

    // force 無しの普通の click で選べる
    await cand.click()
    const calls = (await page.evaluate(() => window.__thTriggerCalls ?? []))
      .filter((c) => c.trigger === 'ui.select_target')
    expect(calls.length, `候補 ${i} を押しても ui.select_target が送られていない`).toBeGreaterThan(0)
    expect(calls[calls.length - 1].argJson, `候補 ${i} を押したのに index が違う`).toEqual({ index: i, x: CANDIDATES[i].x, y: CANDIDATES[i].y })
  }
}

for (const size of SIZES) {
  for (const routeCount of [0, 1, 20]) {
    test(`S-12 入口: レーダーとカードが並び丸を全員押せる（${size.name}・経路${routeCount}件）`, async ({ page }) => {
      await openS12Entry(page, { size, routes: routeCount })
      await expectEntryLayout(page, size)
      if (routeCount === 20) {
        // 経路が多いときは一覧だけがカードの中でスクロールする（D120 は維持する）
        const list = await page.getByTestId('s12-route-list').evaluate((el) => ({
          clientH: el.clientHeight, scrollH: el.scrollHeight, overflowY: getComputedStyle(el).overflowY,
        }))
        expect(list.scrollH, '経路20件で一覧が枠内スクロールになっていない').toBeGreaterThan(list.clientH)
        expect(list.overflowY).toBe('auto')
      }
      await expectCandidatesClickable(page)
      // 押したあとも並びと収まりは崩れない
      await expectEntryLayout(page, size)
    })
  }
}

for (const size of [SIZES[0], SIZES[2]]) {
  test(`S-12 CONFIRM: 入口でもレーダーとカードが並ぶ（${size.name}）`, async ({ page }) => {
    await openS12Entry(page, { size, state: 'CONFIRM', routes: 1 })
    await expectEntryLayout(page, size)
    await expectCandidatesClickable(page)
  })
}

// 差し戻し: 「新しい経路を記録する」の語尾が右の名前欄に切られていた。
// ボタン・一覧行の文字が要素からはみ出さず名前欄とも重ならないこと、および
// 名前欄に8文字分の幅が残ることを、対象の有無・同名の二段階（arm後）でも縛る。
async function openS12ForName(page, { size, selectedIndex, routes }) {
  await page.setViewportSize({ width: size.width, height: size.height })
  await page.addInitScript(({ s, r, tg }) => {
    window.__thTestState = s
    window.__thTestScreen = 'S12'
    window.__thTestRouteCatalog = r
    window.__thTestPersonTargets = tg
  }, {
    s: { mode: 'TEACH_FOLLOW', state: 'ROUTE_SEL', tracker_enabled: true },
    r: routes,
    tg: { candidates: CANDIDATES, selected_index: selectedIndex, confidence: 0.8, is_lost: false, lost_reason: '' },
  })
  await page.goto('/')
  await page.locator('#s12').waitFor()
  await expect(page.getByTestId('s12-route-list')).toBeVisible()
}

async function textFit(page, locator, label) {
  const m = await locator.evaluate((el) => {
    const er = el.getBoundingClientRect()
    let u = null
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let node
    while ((node = walker.nextNode())) {
      if (!node.nodeValue.trim()) continue
      const range = document.createRange()
      range.selectNodeContents(node)
      const r = range.getBoundingClientRect()
      if (r.width === 0 && r.height === 0) continue
      u = u === null
        ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
        : {
            left: Math.min(u.left, r.left), top: Math.min(u.top, r.top),
            right: Math.max(u.right, r.right), bottom: Math.max(u.bottom, r.bottom),
          }
    }
    return {
      scrollW: el.scrollWidth, clientW: el.clientWidth,
      el: { left: er.left, top: er.top, right: er.right, bottom: er.bottom },
      text: u,
    }
  })
  expect(m.text, `${label}: 文字の矩形が取れない`).not.toBeNull()
  expect(m.scrollW, `${label}: scrollWidth(${m.scrollW}) > clientWidth(${m.clientW})`).toBeLessThanOrEqual(m.clientW + 1)
  expect(m.text.left, `${label}: 文字が左にはみ出している`).toBeGreaterThanOrEqual(m.el.left - 1)
  expect(m.text.right, `${label}: 文字が右にはみ出している ${JSON.stringify(m)}`).toBeLessThanOrEqual(m.el.right + 1)
  expect(m.text.top, `${label}: 文字が上にはみ出している`).toBeGreaterThanOrEqual(m.el.top - 1)
  expect(m.text.bottom, `${label}: 文字が下にはみ出している`).toBeLessThanOrEqual(m.el.bottom + 1)
  return m
}

async function inputRect(page) {
  return page.getByTestId('s12-route-name').evaluate((el) => {
    const r = el.getBoundingClientRect()
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, clientW: el.clientWidth, fontPx: parseFloat(getComputedStyle(el).fontSize) }
  })
}

function expectDisjoint(a, b, label) {
  expect(rectsOverlap(a, b), `${label}: 名前欄と重なっている a=${JSON.stringify(a)} b=${JSON.stringify(b)}`).toBe(false)
}

const NAME_ROUTES = [
  { id: '廊下の往復', name: '廊下の往復', length_m: 12.3, point_count: 40, start_yaw: 0, recorded_at: 0 },
  { id: 'route_b', name: '試験ブロックC2', length_m: 5.1, point_count: 20, start_yaw: 0, recorded_at: 0 },
  { id: 'route_c', name: '経路 2', length_m: 3.2, point_count: 10, start_yaw: 0, recorded_at: 0 },
]

for (const size of SIZES) {
  for (const [label, selectedIndex] of [['対象なし', -1], ['対象あり', 0]]) {
    test(`S-12 入口: 新規ボタンの文字が切れない（${size.name}・${label}）`, async ({ page }) => {
      await openS12ForName(page, { size, selectedIndex, routes: NAME_ROUTES })
      const btn = page.locator('[data-testid="s12-new-start"] button')
      await expect(btn).toHaveText('新しい経路を記録する')
      const fit = await textFit(page, btn, '新しい経路ボタン')
      expectDisjoint(fit.text, await inputRect(page), '新しい経路ボタン')
      const rows = page.getByTestId('s12-route-row')
      for (let i = 0; i < await rows.count(); i++) {
        await textFit(page, rows.nth(i), `一覧行${i}`)
      }
      const inp = await inputRect(page)
      expect(inp.clientW, `名前欄が8文字分ない (${inp.clientW}px, font ${inp.fontPx}px)`).toBeGreaterThanOrEqual(inp.fontPx * 8 - 1)
    })
  }

  test(`S-12 入口: 同名の二段階でも文字が切れない（${size.name}）`, async ({ page }) => {
    await openS12ForName(page, { size, selectedIndex: 0, routes: NAME_ROUTES })
    await page.getByTestId('s12-route-name').fill('廊下の往復')
    const btn = page.locator('[data-testid="s12-new-start"] button')
    await expect(btn).toContainText('録り直す')
    let fit = await textFit(page, btn, '同名ボタン(1段目)')
    expectDisjoint(fit.text, await inputRect(page), '同名ボタン(1段目)')
    await btn.click()
    await expect(btn).toContainText('もう一度押すと上書き')
    fit = await textFit(page, btn, '同名ボタン(arm後)')
    expectDisjoint(fit.text, await inputRect(page), '同名ボタン(arm後)')
    // 一覧の行も、arm後の長い文字で確かめる
    const firstRow = page.getByTestId('s12-route-row').first()
    await firstRow.click()
    await expect(firstRow).toContainText('もう一度押すと上書き')
    await textFit(page, firstRow, '一覧行(arm後)')
  })
}

test('S-12 入口のスクリーンショット（横長・縦長）', async ({ page }) => {
  await openS12Entry(page, { size: SIZES[0], routes: 20 })
  await page.screenshot({ path: 'test-results/s12-entry-landscape.png' })
  await openS12Entry(page, { size: SIZES[1], routes: 20 })
  await page.screenshot({ path: 'test-results/s12-entry-landscape-1024.png' })
  await openS12Entry(page, { size: SIZES[2], routes: 20 })
  await page.screenshot({ path: 'test-results/s12-entry-portrait.png' })
})
