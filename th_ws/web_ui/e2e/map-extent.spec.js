// D129（Spec-webui §6.1「地図の大きさ」）: 全体表示は機体を使う所に合わせる。「機体を追う」。
// 画面の位置の期待値は、地図ラスタ（<image>）の矩形と地図の大きさから出す
// （実装の変換は使わない）。
import { test, expect } from '@playwright/test'
import {
  gotoScreenWithOnsite, gotoScreenWithRouteRobot, unlockOnsiteMap,
  onsiteServiceCalls,
} from './helpers.js'

// 30 m × 20 m（0.1 m）。部屋は x=3..27・y=3..17。右の開口部から幅 0.3 m の筋が x=30 まで。
const RES = 0.1
function makeMap({ x0 = 0, y0 = 0, w = 30, h = 20 } = {}) {
  const W = Math.round(w / RES), H = Math.round(h / RES)
  const data = new Array(W * H)
  for (let r = 0; r < H; r += 1) {
    for (let c = 0; c < W; c += 1) {
      const x = x0 + (c + 0.5) * RES, y = y0 + (r + 0.5) * RES
      const room = x > 3 && x < 27 && y > 3 && y < 17
      const beam = x >= 27 && x < 30 && y > 9.85 && y < 10.15
      const wall = room && (x < 3.2 || x > 26.8 || y < 3.2 || y > 16.8)
      data[r * W + c] = wall ? 100 : room || beam ? 0 : -1
    }
  }
  return {
    info: { resolution: RES, width: W, height: H,
      origin: { position: { x: x0, y: y0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } } },
    data,
  }
}
const MAP = makeMap()
const POSE = { x: 15, y: 10, yaw: 0, frame: 'map' }
const pin = (id, x, y, kind = 'PANEL') => ({
  id, name: id, kind, registered_at: '',
  pose: { position: { x, y, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
})
const PINS = [pin('home', 5, 5, 'HOME'), pin('a', 5, 15), pin('b', 25, 15), pin('c', 25, 5)]
const PATH = [{ x: 5, y: 5 }, { x: 5, y: 15 }, { x: 25, y: 15 }, { x: 25, y: 5 }]
// 使う所は x=5..25・y=5..15。余白 4 m を壁の内側の 3..27・3..17 で切る → 24 m × 14 m
const EXTENT = { w: 24, h: 14 }
const NO_TARGETS = { candidates: [], selected_index: -1, confidence: 0, is_lost: false, lost_reason: '' }
const SESSION = (id) => ({ slot: 'VENUE', session_id: 'venue', mode: 'LOCALIZING', dirty: false, instance_id: id, view_rotation_deg: 0 })
const SIZES = { 横長: { width: 1280, height: 720 }, 縦長: { width: 960, height: 1280 } }

async function openScreen(page, s, { pose = POSE, pins = PINS, map = MAP, session = 'm1' } = {}) {
  await page.addInitScript((m) => { window.__thTestMapSession = m }, SESSION(session))
  if (s === 'S20') {
    await gotoScreenWithOnsite(page, 'S20', { mode: 'PREP', state: 'MAPPING', tracker_enabled: true },
      { pins, targets: NO_TARGETS, routeMap: map, mappingActive: true, ...(pose ? { pose } : {}) })
    await unlockOnsiteMap(page)
  } else if (s === 'S21') {
    await gotoScreenWithOnsite(page, 'S21', { mode: 'AT_HOME', state: 'IDLE_H' },
      { pins, targets: NO_TARGETS, routeMap: map, openVenueMap: { success: true, message: '' }, ...(pose ? { pose } : {}) })
  } else {
    const replay = s === 'S14'
    await gotoScreenWithRouteRobot(page, s, replay ? { mode: 'REPLAY', state: 'RUN' } : { mode: 'TEACH_MANUAL', state: 'REC' }, {
      routes: [{ id: 'r1', name: '経路1', length_m: 50, point_count: 4 }],
      preview: PATH, status: { localize_quality: 'high' }, map,
      ...(replay ? { routePose: pose } : { pose }),
    })
  }
  await expect(t(page, s, 'map-raster')).toBeVisible()
}
const moveRobot = (page, s, pose) => page.evaluate(([name, v]) => {
  if (name === 'S13') window.__thSetTestOdomPose(v)
  else window.__thSetTestRoutePose(v)
}, [s, pose])

const rectOf = (loc) => loc.evaluate((el) => {
  const r = el.getBoundingClientRect()
  return { x: r.x, y: r.y, w: r.width, h: r.height }
})
// S-13 の testId は "s13-map"
const prefix = (s) => (s === 'S13' ? 's13-map' : s.toLowerCase())
const t = (page, s, id) => page.getByTestId(`${prefix(s)}-${id}`)
const frameOf = (page, s) => rectOf(t(page, s, 'map'))
const rasterOf = async (page, s) => {
  const r = await rectOf(t(page, s, 'map-raster'))
  return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Math.round(v)]))
}
// 見え方が落ち着くまで待って返す（枠の大きさは ResizeObserver で後から反映される）
async function settled(page, s) {
  let prev = null
  await expect.poll(async () => {
    const now = JSON.stringify(await rasterOf(page, s))
    const same = now === prev
    prev = now
    return same
  }, { intervals: [150] }).toBe(true)
  return JSON.parse(prev)
}
// map 座標 → 画面（回していない地図）
const screenOf = (raster, p, map = MAP) => {
  const { origin, width, height, resolution } = map.info
  return {
    x: raster.x + ((p.x - origin.position.x) / (width * resolution)) * raster.w,
    y: raster.y + (1 - (p.y - origin.position.y) / (height * resolution)) * raster.h,
  }
}
const pxPerM = (raster) => raster.w / 30
const inside = (f, p, m = 0) => p.x >= f.x + m && p.x <= f.x + f.w - m && p.y >= f.y + m && p.y <= f.y + f.h - m
const hit = (a, b) => a.x < b.x + b.w - 1 && b.x < a.x + a.w - 1 && a.y < b.y + b.h - 1 && b.y < a.y + a.h - 1

// 枠に重ねたボタン・道具と、ピンの印・名前・機体が重ならず、どちらも切れていない
async function expectNoOverlap(page, s) {
  const out = await page.evaluate((p) => {
    const rect = (el) => el.getBoundingClientRect()
    const frame = rect(document.querySelector(`[data-testid="${p}-map"]`))
    const wrap = document.querySelector(`[data-testid="${p}-map"]`).parentElement
    const controls = [...wrap.querySelectorAll('.mapctl button, .mapTools button, [data-map-bar] button, [data-testid$="-map-scale"]')]
      .filter((el) => rect(el).width > 0)
    const marks = [...wrap.querySelectorAll(
      `[data-testid^="${p}-map-pin-label-"], [data-testid^="${p}-map-pin-shape-"], [data-testid="${p}-map-robot-head"]`)]
    const hit = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1
    const bad = []
    const name = (el) => el.getAttribute('data-testid') || el.textContent
    for (const c of controls) {
      const r = rect(c)
      if (r.left < frame.left - 1 || r.right > frame.right + 1 || r.bottom > frame.bottom + 1 || r.top < frame.top - 1) bad.push(`切れ ${name(c)}`)
      for (const o of controls) if (o !== c && !c.contains(o) && !o.contains(c) && hit(r, rect(o))) bad.push(`${name(c)}×${name(o)}`)
      for (const m of marks) if (hit(r, rect(m))) bad.push(`${name(c)}×${name(m)}`)
      if (c.tagName === 'BUTTON' && (c.scrollWidth > c.clientWidth + 1 || c.scrollHeight > c.clientHeight + 1)) bad.push(`文字切れ ${name(c)}`)
    }
    for (const m of marks) {
      const r = rect(m)
      if (r.left < frame.left - 1 || r.right > frame.right + 1 || r.top < frame.top - 1 || r.bottom > frame.bottom + 1) bad.push(`切れ ${name(m)}`)
    }
    return bad
  }, prefix(s))
  expect(out).toEqual([])
}

for (const s of ['S13', 'S14', 'S20', 'S21']) {
  for (const size of Object.keys(SIZES)) {
    for (const font of ['normal', 'xlarge']) {
      test(`${s} ${size} 文字=${font}: 使う所を枠いっぱいに出し、重ならない`, async ({ page }) => {
        await page.setViewportSize(SIZES[size])
        await page.addInitScript((f) => window.localStorage.setItem('th.fontScale', f), font)
        await openScreen(page, s)
        const raster = await settled(page, s)
        const f = await frameOf(page, s)
        for (const p of [...PATH, POSE]) expect(inside(f, screenOf(raster, p), 12), JSON.stringify(p)).toBe(true)
        const use = Math.max((EXTENT.w * pxPerM(raster)) / f.w, (EXTENT.h * pxPerM(raster)) / f.h)
        expect(use).toBeLessThan(1.02)
        if (s !== 'S20') {
          // 24 m × 14 m が枠の縦か横のどちらかをいっぱいに使う
          expect(use).toBeGreaterThan(0.97)
        } else {
          // 試験準備は、出す範囲（部屋）を中央に置き、ボタンの下に入れない（#94）
          const k = await page.locator('[data-map-bar]').evaluate((el) => el.getBoundingClientRect().height / el.offsetHeight)
          const buttons = await Promise.all(['.mapctl', '.mapTools', '[data-map-bar]'].map((q) => rectOf(page.locator(q).first())))
          const mid = { x: f.x + f.w / 2, y: f.y + f.h / 2 }
          const c = screenOf(raster, { x: 15, y: 10 })
          expect(Math.hypot(c.x - mid.x, c.y - mid.y)).toBeLessThan(3)
          // z 倍に広げたときに、部屋か印（名前の分を含む）がボタンか枠に当たるか
          const blocked = (z) => {
            const at = (p) => { const q = screenOf(raster, p); return { x: mid.x + (q.x - mid.x) * z, y: mid.y + (q.y - mid.y) * z } }
            const a = at({ x: 3, y: 17 }), b = at({ x: 27, y: 3 })
            const boxes = [{ x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y }, ...PINS.map((p) => {
              const q = at(p.pose.position)
              return { x: q.x - 44 * k, y: q.y - 24 * k, w: 88 * k, h: 60 * k }
            })]
            return boxes.some((r) => buttons.some((o) => hit(r, o)) || !inside(f, r, -2) || !inside(f, { x: r.x + r.w, y: r.y + r.h }, -2))
          }
          expect(blocked(0.99)).toBe(false)
          expect(blocked(1.04), '無駄に縮めない').toBe(true)
        }
        // 枠の両脇・上下を余らせない（SVG の viewBox が枠と同じ縦横比）
        const vb = await t(page, s, 'map').getAttribute('viewBox')
        const [, , vw, vh] = vb.split(' ').map(Number)
        expect(vw / vh).toBeCloseTo(f.w / f.h, 1)
        await expectNoOverlap(page, s)
      })
    }

    test(`${s} ${size}: 走っても変わらず、出そうなときだけ広げる`, async ({ page }) => {
      await page.setViewportSize(SIZES[size])
      await openScreen(page, s)
      const before = await settled(page, s)
      const f = await frameOf(page, s)
      for (const p of [{ x: 6, y: 6 }, { x: 24, y: 14 }, { x: 15, y: 10 }]) {
        await moveRobot(page, s, { ...POSE, ...p })
        expect(await settled(page, s)).toEqual(before)
      }
      // 枠の右の端より外へ
      const edgeX = (f.x + f.w - before.x) / pxPerM(before)
      const out = { x: edgeX + 0.5, y: 10 }
      await moveRobot(page, s, { ...POSE, ...out })
      await expect.poll(async () => (await rasterOf(page, s)).w).toBeLessThan(before.w)
      const wide = await settled(page, s)
      expect(inside(f, screenOf(wide, out), 12)).toBe(true)
      // いままで見えていた所は見えたまま（枠の左上・右下にあった地図の点）
      for (const c of [{ x: f.x, y: f.y }, { x: f.x + f.w, y: f.y + f.h }]) {
        const world = { x: ((c.x - before.x) / before.w) * 30, y: (1 - (c.y - before.y) / before.h) * 20 }
        expect(inside(f, screenOf(wide, world), -2)).toBe(true)
      }
      // 余裕を持って広げるので、少し動いても広げ直さない
      await moveRobot(page, s, { ...POSE, x: out.x + 0.5, y: 10 })
      expect(await settled(page, s)).toEqual(wide)
      // 狭める方向には戻さない
      await moveRobot(page, s, POSE)
      expect(await settled(page, s)).toEqual(wide)
    })

    test(`${s} ${size}: 指で動かしたあとは広げず、「全体表示」で戻る`, async ({ page }) => {
      await page.setViewportSize(SIZES[size])
      await openScreen(page, s)
      const before = await settled(page, s)
      const f = await frameOf(page, s)
      await page.mouse.move(f.x + f.w / 2 + 40, f.y + f.h / 2 + 40)
      await page.mouse.down()
      await page.mouse.move(f.x + f.w / 2 + 90, f.y + f.h / 2 + 70, { steps: 4 })
      await page.mouse.up()
      const dragged = await settled(page, s)
      expect(Math.abs(dragged.x - before.x - 50)).toBeLessThan(3)
      expect(Math.abs(dragged.y - before.y - 30)).toBeLessThan(3)
      await moveRobot(page, s, { ...POSE, x: 40 })
      expect(await settled(page, s)).toEqual(dragged)
      await moveRobot(page, s, POSE)
      await t(page, s, 'map-reset-view').click()
      if (s !== 'S20') {
        await expect.poll(() => rasterOf(page, s)).toEqual(before)
        return
      }
      // 試験準備は走った所（x=40）も使う所なので、そこまで入る
      await expect.poll(async () => inside(f, screenOf(await rasterOf(page, s), { x: 40, y: 10 }))).toBe(true)
    })

    test(`${s} ${size}: 「機体を追う」の入・追う・指で中止・全体表示`, async ({ page }) => {
      await page.setViewportSize(SIZES[size])
      await openScreen(page, s)
      const before = await settled(page, s)
      const f = await frameOf(page, s)
      const button = t(page, s, 'map-follow')
      await expect(button).toHaveAttribute('aria-pressed', 'false')
      await button.click()
      await expect(button).toHaveAttribute('aria-pressed', 'true')
      const centred = async (p) => {
        const r = await settled(page, s)
        const c = screenOf(r, p)
        expect(Math.hypot(c.x - (f.x + f.w / 2), c.y - (f.y + f.h / 2))).toBeLessThan(4)
        // 枠の短い辺に機体の前後左右 2 m
        expect(Math.min(f.w, f.h) / pxPerM(r)).toBeCloseTo(4, 1)
      }
      await centred(POSE)
      await moveRobot(page, s, { ...POSE, x: 8, y: 12 })
      await centred({ x: 8, y: 12 })
      await page.mouse.move(f.x + f.w / 2 + 60, f.y + 60)
      await page.mouse.down()
      await page.mouse.move(f.x + f.w / 2 + 100, f.y + 90, { steps: 4 })
      await page.mouse.up()
      await expect(button).toHaveAttribute('aria-pressed', 'false')
      const dragged = await settled(page, s)
      await moveRobot(page, s, POSE)
      expect(await settled(page, s)).toEqual(dragged)
      await button.click()
      await expect(button).toHaveAttribute('aria-pressed', 'true')
      await centred(POSE)
      await t(page, s, 'map-reset-view').click()
      await expect(button).toHaveAttribute('aria-pressed', 'false')
      await expect.poll(() => rasterOf(page, s)).toEqual(before)
      // もう一度押して切ると、ふだんの見え方
      await button.click()
      await button.click()
      await expect(button).toHaveAttribute('aria-pressed', 'false')
      await expect.poll(() => rasterOf(page, s)).toEqual(before)
    })
  }
}

// #96: 拡大・縮小しても追い続け、その大きさを保つ
for (const how of ['ホイール', '2 本指']) {
  test(`S20: 「機体を追う」の間に${how}で拡大・縮小しても追い続ける`, async ({ page }) => {
    await page.setViewportSize(SIZES.横長)
    await openScreen(page, 'S20')
    const f = await frameOf(page, 'S20')
    const button = t(page, 'S20', 'map-follow')
    await button.click()
    let w = (await settled(page, 'S20')).w
    for (const [dir, x] of [[1, 8], [-1, 20], [-1, 12]]) {
      if (how === 'ホイール') {
        await page.mouse.move(f.x + f.w / 2 + 60, f.y + f.h / 2)
        for (let i = 0; i < 3; i += 1) await page.mouse.wheel(0, -100 * dir)
      } else {
        await t(page, 'S20', 'map').evaluate((svg, d) => {
          const r = svg.getBoundingClientRect()
          const send = (type, id, px) => svg.dispatchEvent(new PointerEvent(type,
            { pointerId: id, clientX: r.x + px, clientY: r.y + 200, bubbles: true }))
          send('pointerdown', 11, 200)
          send('pointermove', 11, 202) // 2 本目が触れるまでのわずかな揺れ
          send('pointerdown', 12, 300)
          send('pointermove', 12, d > 0 ? 350 : 260)
          send('pointerup', 11, 202)
          send('pointerup', 12, 260)
        }, dir)
      }
      await expect.poll(async () => dir * ((await rasterOf(page, 'S20')).w / w - 1)).toBeGreaterThan(0.2)
      w = (await settled(page, 'S20')).w
      await expect(button).toHaveAttribute('aria-pressed', 'true')
      await moveRobot(page, 'S20', { ...POSE, x })
      await expect.poll(async () => {
        const c = screenOf(await rasterOf(page, 'S20'), { x, y: 10 })
        return Math.hypot(c.x - f.x - f.w / 2, c.y - f.y - f.h / 2)
      }).toBeLessThan(4)
      expect(Math.abs((await settled(page, 'S20')).w - w)).toBeLessThan(2)
    }
  })
}

for (const size of Object.keys(SIZES)) {
  for (const s of ['S14', 'S21']) {
    test(`${s} ${size}: 追っていて W-6 を開閉すると、追うのに戻る`, async ({ page }) => {
      await page.setViewportSize(SIZES[size])
      await openScreen(page, s)
      const button = t(page, s, 'map-follow')
      await button.click()
      const followed = await settled(page, s)
      await page.getByTestId(`${s.toLowerCase()}-manual`).click()
      await expect(page.locator('#jogWin')).toBeVisible()
      // W-6 の寄せ方（隠れていない所の中央）が優先
      await expect.poll(async () => JSON.stringify(await rasterOf(page, s))).not.toBe(JSON.stringify(followed))
      await page.locator('#jogWin .jw-hd .btn').click()
      await expect(button).toHaveAttribute('aria-pressed', 'true')
      await expect.poll(() => rasterOf(page, s)).toEqual(followed)
      await moveRobot(page, s, { ...POSE, x: 8 })
      await expect.poll(async () => (await rasterOf(page, s)).x).toBeGreaterThan(followed.x + 100)
    })
  }

  test(`S21 ${size}: 縮尺の数字の桁が変わっても合わせ直さない`, async ({ page }) => {
    await page.setViewportSize(SIZES[size])
    await openScreen(page, 'S21')
    const before = await settled(page, 'S21')
    const scale = t(page, 'S21', 'map-scale')
    const text = await scale.innerText()
    // 遠くへ出て大きく広げる（縮尺の数字が 2 桁になる）→ 戻っても広いまま
    await moveRobot(page, 'S21', { ...POSE, x: 250 })
    await expect.poll(async () => parseFloat(await scale.innerText())).toBeGreaterThan(10)
    expect(parseFloat(text)).toBeLessThan(10)
    const wide = await settled(page, 'S21')
    expect(wide.w).toBeLessThan(before.w / 2)
    await moveRobot(page, 'S21', POSE)
    expect(await settled(page, 'S21')).toEqual(wide)
  })

  test(`S21 ${size}: 指を置いたままの間は広げず、離したあとの次の値で広げる`, async ({ page }) => {
    await page.setViewportSize(SIZES[size])
    await openScreen(page, 'S21')
    const before = await settled(page, 'S21')
    const f = await frameOf(page, 'S21')
    await page.mouse.move(f.x + f.w / 2 + 40, f.y + f.h / 2 + 40)
    await page.mouse.down()
    const out = { x: (f.x + f.w - before.x) / pxPerM(before) + 0.5, y: 10 }
    await moveRobot(page, 'S21', { ...POSE, ...out })
    expect(await settled(page, 'S21')).toEqual(before)
    await page.mouse.up()
    expect(await settled(page, 'S21')).toEqual(before)
    await moveRobot(page, 'S21', { ...POSE, ...out, x: out.x + 0.1 })
    await expect.poll(async () => (await rasterOf(page, 'S21')).w).toBeLessThan(before.w)
    const wide = await settled(page, 'S21')
    expect(inside(f, screenOf(wide, out), 12)).toBe(true)
  })

  test(`S21 ${size}: 別の会場地図になったら、指で動かした見え方を残さない`, async ({ page }) => {
    await page.setViewportSize(SIZES[size])
    // 最初は識別子がまだ分からない
    await openScreen(page, 'S21', { session: '' })
    const before = await settled(page, 'S21')
    const f = await frameOf(page, 'S21')
    await page.mouse.move(f.x + f.w / 2 + 40, f.y + f.h / 2 + 40)
    await page.mouse.down()
    await page.mouse.move(f.x + f.w / 2 + 90, f.y + f.h / 2 + 70, { steps: 4 })
    await page.mouse.up()
    const dragged = await settled(page, 'S21')
    expect(dragged).not.toEqual(before)
    const open = (id) => page.evaluate((m) => window.__thSetTestMapSession(m), SESSION(id))
    // 識別子が分かっただけなら、動かした見え方のまま
    await open('m1')
    expect(await settled(page, 'S21')).toEqual(dragged)
    await open('m2')
    await expect.poll(() => rasterOf(page, 'S21')).toEqual(before)
  })

  test(`S21 ${size}: 地図が更新されても見えている所が動かない`, async ({ page }) => {
    await page.setViewportSize(SIZES[size])
    await openScreen(page, 'S21')
    await settled(page, 'S21')
    const marks = async () => {
      const out = []
      for (const p of PINS) {
        const r = await rectOf(t(page, 'S21', `map-pin-${p.id}`).locator('circle').first())
        out.push([Math.round(r.x), Math.round(r.y), Math.round(r.w)])
      }
      return out
    }
    const before = await marks()
    const bigger = makeMap({ x0: -20, y0: -10, w: 60, h: 40 })
    await page.evaluate((m) => window.__thSetTestOnsiteMap(m), bigger)
    await expect.poll(async () => (await rectOf(t(page, 'S21', 'map-raster'))).w).toBeGreaterThan(0)
    await settled(page, 'S21')
    expect(await marks()).toEqual(before)
  })

  test(`S21 ${size}: 広い地図でも W-6 は機体のまわり 2 m まで寄る`, async ({ page }) => {
    await page.setViewportSize(SIZES[size])
    const huge = makeMap({ w: 90, h: 60 })
    await openScreen(page, 'S21', { map: huge })
    await settled(page, 'S21')
    await page.getByTestId('s21-manual').click()
    await expect(page.locator('#jogWin')).toBeVisible()
    await expect.poll(async () => {
      const f = await frameOf(page, 'S21')
      const p = await rectOf(page.locator('#jogWin'))
      const ppm = (await rectOf(t(page, 'S21', 'map-raster'))).w / 90
      return Math.abs(Math.min(p.x - f.x, f.h) / ppm - 4)
    }).toBeLessThan(0.1)
  })

  test(`S21 ${size}: 縮めれば地図の全部が見える`, async ({ page }) => {
    await page.setViewportSize(SIZES[size])
    await openScreen(page, 'S21')
    await settled(page, 'S21')
    const f = await frameOf(page, 'S21')
    await page.mouse.move(f.x + f.w / 2 + 40, f.y + f.h / 2 + 40)
    for (let i = 0; i < 30; i += 1) await page.mouse.wheel(0, 100)
    const r = await settled(page, 'S21')
    const use = Math.max(r.w / f.w, r.h / f.h)
    expect(use).toBeGreaterThan(0.98)
    expect(use).toBeLessThan(1.02)
  })

  test(`S20 ${size}: 読み込み直しても走った所まで出る。別の地図の分は使わない`, async ({ page }) => {
    await page.setViewportSize(SIZES[size])
    const start = { x: 6, y: 10 }
    const last = { x: 24, y: 10 }
    await openScreen(page, 'S20', { pins: [], pose: { ...POSE, ...start } })
    await settled(page, 'S20')
    await moveRobot(page, 'S20', { ...POSE, ...last })
    await expect.poll(() => page.evaluate(() => window.localStorage.getItem('th.mapTrail.m1'))).toContain('24')
    // 開き直す（機体は最後の位置）
    await openScreen(page, 'S20', { pins: [], pose: { ...POSE, ...last } })
    let r = await settled(page, 'S20')
    let f = await frameOf(page, 'S20')
    expect(inside(f, screenOf(r, start), 12)).toBe(true)
    await openScreen(page, 'S20', { pins: [], pose: { ...POSE, ...last }, session: 'm2' })
    r = await settled(page, 'S20')
    f = await frameOf(page, 'S20')
    expect(inside(f, screenOf(r, start))).toBe(false)
    expect(inside(f, screenOf(r, last), 12)).toBe(true)
  })

  for (const clicks of [0, 6, 3]) {
    test(`S20 ${size}: ${clicks * 15}° 回しても使う所が入り、押したピンとタップの座標が合う`, async ({ page }) => {
      await page.setViewportSize(SIZES[size])
      await openScreen(page, 'S20')
      await page.evaluate(() => { window.__thTestRegisterPinMapTap = { success: true, pin: {}, message: 'ok' } })
      for (let i = 0; i < clicks; i += 1) await page.getByTestId('s20-map-rotate-right').click()
      await settled(page, 'S20')
      await expectNoOverlap(page, 'S20')
      // ピンの画面上の位置から、map 座標 → 画面の一次式を作る
      const at = async (id) => {
        const r = await rectOf(t(page, 'S20', `map-pin-${id}`).locator('circle').first())
        return { x: r.x + r.w / 2, y: r.y + r.h / 2 }
      }
      const [o, a, c] = [await at('home'), await at('a'), await at('c')]
      const f = await frameOf(page, 'S20')
      for (const p of [o, a, c, await at('b')]) expect(inside(f, p, 12)).toBe(true)
      const screen = (x, y) => ({
        x: o.x + ((c.x - o.x) * (x - 5)) / 20 + ((a.x - o.x) * (y - 5)) / 10,
        y: o.y + ((c.y - o.y) * (x - 5)) / 20 + ((a.y - o.y) * (y - 5)) / 10,
      })
      await t(page, 'S20', 'map-pin-b').click()
      await expect(page.getByTestId('s20-pin-balloon')).toBeVisible()
      await page.getByTestId('s20-method-tap').click()
      await page.getByTestId('s20-reg-panel').click()
      const s1 = screen(12, 9)
      await page.mouse.click(s1.x, s1.y)
      await page.getByTestId('s20-maptap-confirm').click()
      const calls = await onsiteServiceCalls(page)
      const req = calls[calls.length - 1].request
      expect(req.tap1_x).toBeCloseTo(12, 0)
      expect(req.tap1_y).toBeCloseTo(9, 0)
    })
  }

  test(`S21 ${size}: 機体の位置が無い間は「機体を追う」が押せず理由が出る`, async ({ page }) => {
    await page.setViewportSize(SIZES[size])
    await openScreen(page, 'S21', { pose: null })
    const button = t(page, 'S21', 'map-follow')
    await expect(button).toHaveAttribute('aria-disabled', 'true')
    await button.click({ force: true })
    await expect(t(page, 'S21', 'map-follow-reason')).toContainText('機体の位置が分かりません')
    await expect(button).toHaveAttribute('aria-pressed', 'false')
  })
}

test('S20: 端末に保存できなくても地図は使える', async ({ page }) => {
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => { throw new Error('quota') }
    Storage.prototype.getItem = () => { throw new Error('denied') }
  })
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await openScreen(page, 'S20')
  await moveRobot(page, 'S20', { ...POSE, x: 20 })
  await expect(t(page, 'S20', 'map-robot')).toBeVisible()
  expect(errors).toEqual([])
})
