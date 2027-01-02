// D128（Spec-webui §4.0 W-6）: 手動操作パネルを開いている間は、パネルに隠れていない
// 所の中央に機体が来るよう地図を寄せて拡大し、追う。閉じたら開く前の見え方に戻す。
import { test, expect } from '@playwright/test'
import {
  gotoScreenWithOnsite, gotoScreenWithRouteRobot, unlockOnsiteVenueMap,
  setTestState, setTestFault,
} from './helpers.js'

const W = 200, H = 160
const MAP = {
  info: {
    resolution: 0.05, width: W, height: H,
    origin: { position: { x: -5, y: -4 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
  },
  // 外周の壁
  data: Array.from({ length: W * H }, (_, i) =>
    (i % W === 0 || i % W === W - 1 || i < W || i >= W * (H - 1) ? 100 : 0)),
}
const POSE = { x: 1, y: -0.5, yaw: 0, frame: 'map' }
const PINS = [
  { id: 'p1', name: 'A-1', kind: 'PANEL', pose: { position: { x: 1.8, y: -0.5 }, orientation: { x: 0, y: 0, z: 0, w: 1 } } },
  { id: 'p2', name: 'A-2', kind: 'PANEL', pose: { position: { x: 1, y: 0.4 }, orientation: { x: 0, y: 0, z: 0, w: 1 } } },
]
const NO_TARGETS = { candidates: [], selected_index: -1, confidence: 0, is_lost: false, lost_reason: '' }

const SCREENS = {
  S14: {
    button: 's14-manual',
    open: (page, pose) => gotoScreenWithRouteRobot(page, 'S14', { mode: 'REPLAY', state: 'RUN' }, {
      routes: [{ id: 'r1', name: '経路1', length_m: 5, point_count: 10 }],
      preview: [{ x: 0, y: 0 }, { x: 0.5, y: 0 }],
      status: { localize_quality: 'high' }, map: MAP, routePose: pose,
    }),
  },
  S21: {
    button: 's21-manual',
    open: async (page, pose) => {
      await gotoScreenWithOnsite(page, 'S21', { mode: 'AT_HOME', state: 'IDLE_H' }, {
        pins: PINS, targets: NO_TARGETS, routeMap: MAP, openVenueMap: { success: true, message: '' },
        ...(pose ? { pose } : {}),
      })
      await unlockOnsiteVenueMap(page)
    },
  },
}
const SIZES = { 横長: { width: 1280, height: 720 }, 縦長: { width: 960, height: 1280 } }

const prefix = (s) => s.toLowerCase()
const mapOf = (page, s) => page.getByTestId(`${prefix(s)}-map`)
const scaleText = (page, s) => page.getByTestId(`${prefix(s)}-map-scale`).innerText()
const rectOf = async (loc) => loc.evaluate((el) => {
  const r = el.getBoundingClientRect()
  return { x: r.x, y: r.y, w: r.width, h: r.height }
})
const robotCenter = async (page, s) => {
  const r = await rectOf(page.getByTestId(`${prefix(s)}-map-robot-footprint`))
  return [r.x + r.w / 2, r.y + r.h / 2]
}
// 地図の見え方（画面の座標）: 地図ラスタの矩形
const viewOf = (page, s) => rectOf(page.getByTestId(`${prefix(s)}-map-raster`))
const round = (r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Math.round(v)]))
// パネルに隠れていない所（地図の左の帯）の中央
const clearCenter = async (page, s) => {
  const f = await rectOf(mapOf(page, s))
  const p = await rectOf(page.locator('#jogWin'))
  return [(f.x + p.x) / 2, f.y + f.h / 2]
}
const expectCentered = async (page, s) => {
  await expect.poll(async () => {
    const [a, b] = [await robotCenter(page, s), await clearCenter(page, s)]
    return Math.hypot(a[0] - b[0], a[1] - b[1])
  }, { message: '機体が隠れていない所の中央' }).toBeLessThan(4)
}
const movePose = (page, pose) => page.evaluate((v) => window.__thSetTestRoutePose(v), pose)
const openJog = async (page, s) => {
  await page.getByTestId(SCREENS[s].button).click()
  await expect(page.locator('#jogWin')).toBeVisible()
}
const closeByButton = (page) => page.locator('#jogWin .jw-hd .btn').click()
const expectRestored = async (page, s, before, scale) => {
  await expect(page.locator('#jogWin')).toBeHidden()
  await expect.poll(async () => round(await viewOf(page, s))).toEqual(before)
  expect(await scaleText(page, s)).toBe(scale)
}
const fixedRects = async (page, s) => {
  const out = {}
  for (const sel of ['#hdr', '#body .rcol', '#body [data-pos="main"]']) out[sel] = round(await rectOf(page.locator(sel)))
  out.map = round(await rectOf(mapOf(page, s)))
  return out
}
const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

async function setup(page, s, size, font = 'normal', pose = POSE) {
  await page.setViewportSize(SIZES[size])
  await page.addInitScript((f) => window.localStorage.setItem('th.fontScale', f), font)
  await SCREENS[s].open(page, pose)
  await expect(page.getByTestId(`${prefix(s)}-map-raster`)).toBeVisible()
}

for (const s of Object.keys(SCREENS)) {
  for (const size of Object.keys(SIZES)) {
    for (const font of ['normal', 'xlarge']) {
      test(`${s} ${size} 文字=${font}: 寄せる・追う・戻る・重ならない`, async ({ page }) => {
        await setup(page, s, size, font)
        const rects = await fixedRects(page, s)
        const before = round(await viewOf(page, s))
        const scale = await scaleText(page, s)
        const rasterW = (await viewOf(page, s)).w

        await openJog(page, s)
        await expectCentered(page, s)
        // 拡大: 隠れていない所の短い辺が約 4 m（地図は 10 m 幅）
        const f = await rectOf(mapOf(page, s))
        const p = await rectOf(page.locator('#jogWin'))
        const short = Math.min(p.x - f.x, f.h)
        const pxPerM = (await viewOf(page, s)).w / 10
        expect(short / pxPerM).toBeGreaterThan(3.9)
        expect(short / pxPerM).toBeLessThan(4.1)
        // ふだんの全体表示は機体を使う所に寄っている（D129）ので、寄せ幅は画面の形で変わる。
        // 拡大していることと、上の「短い辺が 4 m」で縛る
        expect((await viewOf(page, s)).w).toBeGreaterThan(rasterW)

        // 枠・右列・ヘッダは動かない。パネルは右列・ヘッダに重ならず主表示の中の右下
        expect(await fixedRects(page, s)).toEqual(rects)
        const panel = await rectOf(page.locator('#jogWin'))
        const main = rects['#body [data-pos="main"]']
        for (const sel of ['#hdr', '#body .rcol']) expect(overlaps(panel, rects[sel]), sel).toBe(false)
        const k = await page.locator('#app').evaluate((el) => el.getBoundingClientRect().width / el.offsetWidth)
        expect(Math.round(panel.w / k)).toBe(420)
        expect(Math.round(panel.h / k)).toBe(470)
        expect(panel.y).toBeGreaterThanOrEqual(main.y)
        for (const gap of [main.x + main.w - panel.x - panel.w, main.y + main.h - panel.y - panel.h]) {
          expect(gap / k).toBeGreaterThan(10)
          expect(gap / k).toBeLessThan(18)
        }
        // 中身が切れない
        const cut = await page.locator('#jogWin').evaluate((el) => {
          const box = el.getBoundingClientRect()
          const out = [...el.querySelectorAll('button, .stick, .slider')].filter((n) => {
            const r = n.getBoundingClientRect()
            return r.width > 0 && (r.right > box.right + 1 || r.bottom > box.bottom + 1 || r.left < box.left - 1)
          }).length
          return out + (el.scrollHeight > el.clientHeight + 1 ? 1 : 0)
        })
        expect(cut, 'パネルの中身が切れている').toBe(0)

        await movePose(page, { ...POSE, x: -1.5, y: 1.2 })
        await expectCentered(page, s)

        await closeByButton(page)
        await movePose(page, POSE)
        await expectRestored(page, s, before, scale)
      })
    }

    test(`${s} ${size}: 指で動かしたら追わない・閉じれば戻り・開き直せばまた追う`, async ({ page }) => {
      await setup(page, s, size)
      const before = round(await viewOf(page, s))
      const scale = await scaleText(page, s)
      await openJog(page, s)
      await expectCentered(page, s)
      const followed = round(await viewOf(page, s))

      const f = await rectOf(mapOf(page, s))
      // 押しただけ・わずかな揺れでは追うのをやめない
      await page.mouse.move(f.x + 40, f.y + 40)
      await page.mouse.down()
      await page.mouse.move(f.x + 42, f.y + 41)
      await page.mouse.up()
      await movePose(page, { ...POSE, x: -1 })
      await expectCentered(page, s)
      await movePose(page, POSE)
      await expectCentered(page, s)

      await page.mouse.move(f.x + 60, f.y + 60)
      await page.mouse.down()
      await page.mouse.move(f.x + 120, f.y + 90, { steps: 4 })
      await page.mouse.up()
      const dragged = round(await viewOf(page, s))
      expect(Math.abs(dragged.x - followed.x - 60)).toBeLessThan(3)
      expect(Math.abs(dragged.y - followed.y - 30)).toBeLessThan(3)
      expect(Math.abs(dragged.w - followed.w)).toBeLessThan(2)
      await movePose(page, { ...POSE, x: -1.5, y: 1 })
      await expect(page.getByTestId(`${prefix(s)}-map-robot`)).toBeVisible()
      await page.waitForTimeout(200)
      expect(round(await viewOf(page, s))).toEqual(dragged)

      await closeByButton(page)
      await movePose(page, POSE)
      await expectRestored(page, s, before, scale)
      await openJog(page, s)
      await expectCentered(page, s)
    })

    test(`${s} ${size}: ホイールでは大きさを変えて追い続け、全体表示では追うのをやめる`, async ({ page }) => {
      await setup(page, s, size)
      const before = round(await viewOf(page, s))
      const scale = await scaleText(page, s)
      for (const act of ['wheel', 'reset']) {
        await openJog(page, s)
        await expectCentered(page, s)
        const followed = round(await viewOf(page, s))
        if (act === 'wheel') {
          const f = await rectOf(mapOf(page, s))
          await page.mouse.move(f.x + 40, f.y + 40)
          await page.mouse.wheel(0, -100)
          await expect.poll(async () => (await viewOf(page, s)).w).toBeGreaterThan(followed.w * 1.1)
          const w = (await viewOf(page, s)).w
          await movePose(page, { ...POSE, x: -1.5 })
          await expectCentered(page, s)
          expect(Math.abs((await viewOf(page, s)).w - w)).toBeLessThan(1)
          // 寄せたときより小さくもできる
          for (let i = 0; i < 3; i += 1) await page.mouse.wheel(0, 100)
          await expect.poll(async () => (await viewOf(page, s)).w).toBeLessThan(followed.w * 0.9)
          await expectCentered(page, s)
          await closeByButton(page)
          await movePose(page, POSE)
          await expectRestored(page, s, before, scale)
          continue
        } else {
          await page.getByTestId(`${prefix(s)}-map-reset-view`).click()
          await expect.poll(async () => round(await viewOf(page, s))).toEqual(before)
        }
        const kept = round(await viewOf(page, s))
        await movePose(page, { ...POSE, x: -1.5 })
        await page.waitForTimeout(200)
        expect(round(await viewOf(page, s))).toEqual(kept)
        await closeByButton(page)
        await movePose(page, POSE)
        await expectRestored(page, s, before, scale)
      }
    })

    // 画面の移動: S-21 は待機場所→盤の前で画面が変わらずに閉じる。S-14 はモードが
    // 変わると画面ごと地図が消えるので、戻す先が無い。
    for (const how of s === 'S21' ? ['estop', 'fault', 'mode'] : ['estop', 'fault']) {
      test(`${s} ${size}: 自動で閉じても元の見え方（${how}）`, async ({ page }) => {
        await setup(page, s, size)
        const before = round(await viewOf(page, s))
        const scale = await scaleText(page, s)
        await openJog(page, s)
        await expectCentered(page, s)
        if (how === 'estop') await setTestState(page, { mode: 'ESTOP' })
        else if (how === 'fault') await setTestFault(page, { active: true, fault_type: 'LIDAR_LOST', severity: 'RECOVERABLE' })
        else await setTestState(page, { mode: 'AT_PANEL' })
        await expectRestored(page, s, before, scale)
      })
    }

    test(`${s} ${size}: すでに大きく拡大していれば縮めない`, async ({ page }) => {
      await setup(page, s, size)
      const f = await rectOf(mapOf(page, s))
      await page.mouse.move(f.x + f.w / 2, f.y + f.h / 2)
      for (let i = 0; i < 20; i++) await page.mouse.wheel(0, -100)
      await expect.poll(async () => (await viewOf(page, s)).w / f.w).toBeGreaterThan(4)
      const before = round(await viewOf(page, s))
      await openJog(page, s)
      await expectCentered(page, s)
      expect(round(await viewOf(page, s)).w).toBe(before.w)
      await closeByButton(page)
      await expect.poll(async () => round(await viewOf(page, s))).toEqual(before)
    })

    test(`${s} ${size}: 位置が地図の座標で分かるまで寄せない`, async ({ page }) => {
      await setup(page, s, size, 'normal', null)
      const before = round(await viewOf(page, s))
      await openJog(page, s)
      await page.waitForTimeout(200)
      expect(round(await viewOf(page, s))).toEqual(before)
      await movePose(page, { ...POSE, frame: 'odom' })
      await expect(page.getByTestId(`${prefix(s)}-map-robot`)).toBeVisible()
      await page.waitForTimeout(200)
      expect(round(await viewOf(page, s))).toEqual(before)
      await movePose(page, POSE)
      await expectCentered(page, s)
    })
  }
}

for (const size of Object.keys(SIZES)) {
  test(`S21 ${size}: 「ほかの操作」で閉じても元の見え方`, async ({ page }) => {
    await setup(page, 'S21', size)
    // 移動中の「停止する」＝ほかの操作
    await setTestState(page, { mode: 'PANEL_NAV', state: 'NAV' })
    const before = round(await viewOf(page, 'S21'))
    const scale = await scaleText(page, 'S21')
    await openJog(page, 'S21')
    await expectCentered(page, 'S21')
    await page.getByTestId('stop-run-toggle-stop').click()
    await expectRestored(page, 'S21', before, scale)
  })

  test(`S21 ${size}: 寄せたあとも押したピンが選ばれる`, async ({ page }) => {
    await setup(page, 'S21', size)
    await openJog(page, 'S21')
    await expectCentered(page, 'S21')
    for (const pin of PINS) {
      await page.getByTestId(`s21-map-pin-shape-${pin.id}`).click()
      await expect(page.getByTestId('s21-pin-bubble-name')).toHaveText(pin.name)
    }
    await expectCentered(page, 'S21')
  })
}

// 地図の表示を回していても、寄せた機体は中央のまま（会場地図の保存済みの向き）
for (const size of Object.keys(SIZES)) {
  test(`S21 ${size}: 地図を回していても中央`, async ({ page }) => {
    await setup(page, 'S21', size)
    await page.evaluate(() => window.__thSetTestMapSession(
      { slot: 'VENUE', session_id: 'venue', mode: 'LOCALIZING', dirty: false, instance_id: 'x', view_rotation_deg: 90 }))
    await openJog(page, 'S21')
    await expectCentered(page, 'S21')
    await movePose(page, { ...POSE, x: -1.5, y: 1.2 })
    await expectCentered(page, 'S21')
  })
}

// 2 本指の拡大（タブレット）でも追い続ける（#96）。閉じれば戻る
for (const s of Object.keys(SCREENS)) {
  test(`${s}: 2 本指で拡大しても追い続ける`, async ({ page }) => {
    await setup(page, s, '縦長')
    const before = round(await viewOf(page, s))
    const scale = await scaleText(page, s)
    await openJog(page, s)
    await expectCentered(page, s)
    const followed = (await viewOf(page, s)).w
    await mapOf(page, s).evaluate((svg) => {
      const r = svg.getBoundingClientRect()
      const send = (type, id, x) => svg.dispatchEvent(new PointerEvent(type,
        { pointerId: id, clientX: r.x + x, clientY: r.y + 100, bubbles: true }))
      send('pointerdown', 11, 60)
      send('pointerdown', 12, 120)
      send('pointermove', 12, 180)
      send('pointerup', 11, 60)
      send('pointerup', 12, 180)
    })
    await expect.poll(async () => (await viewOf(page, s)).w / followed).toBeGreaterThan(1.5)
    const w = (await viewOf(page, s)).w
    await movePose(page, { ...POSE, x: -1.5 })
    await expectCentered(page, s)
    expect(Math.abs((await viewOf(page, s)).w - w)).toBeLessThan(1)
    await closeByButton(page)
    await movePose(page, POSE)
    await expectRestored(page, s, before, scale)
  })
}
