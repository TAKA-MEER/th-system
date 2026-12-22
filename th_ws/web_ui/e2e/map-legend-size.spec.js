// 地図の「凡例」の見本と、地図の道具のアイコンが本来の大きさのまま出ること。
// 地図の SVG を広げる CSS が、同じ地図の部品の中の小さな SVG にも当たっていて、
// 機体・待機場所・配電盤の見本が大きくなり、灰の地と枠が付いていた。
// 地図の本体（.mapWrapInner の直下の SVG）の大きさ・地・枠は変えない。
import { test, expect } from '@playwright/test'
import { gotoScreenWithOnsite, gotoScreenWithRouteRobot, unlockOnsiteVenueMap } from './helpers.js'

const MAP = {
  info: {
    resolution: 0.5, width: 4, height: 4,
    origin: { position: { x: -1, y: -1 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
  },
  data: [0, 100, -1, 0, 100, 0, 0, -1, -1, 0, 100, 0, 0, -1, 100, 0],
}
const NO_TARGETS = { candidates: [], selected_index: -1, confidence: 0, is_lost: false, lost_reason: '' }
const onsite = {
  pins: [], pose: { x: 0, y: 0, yaw: 0 }, routeMap: MAP, targets: NO_TARGETS,
}

// border は地図本体の枠の太さ（直す前と同じ値）。prefix は OnsiteMap の testId。
const SCREENS = {
  S12: {
    border: '0px', prefix: 's12-map',
    open: async (page) => {
      await gotoScreenWithRouteRobot(page, 'S12',
        { mode: 'TEACH_FOLLOW', state: 'REC', tracker_enabled: true },
        { routes: [], preview: [], status: null, pose: { x: 0, y: 0, yaw: 0 }, map: MAP })
      // 小さい地図には道具を出さないので、大きくしてから
      await page.getByTestId('s12-map-swap').click()
    },
  },
  S13: {
    border: '0px', prefix: 's13-map',
    open: (page) => gotoScreenWithRouteRobot(page, 'S13',
      { mode: 'TEACH_MANUAL', state: 'REC' },
      { routes: [], preview: [], status: null, pose: { x: 0, y: 0, yaw: 0 }, map: MAP }),
  },
  S14: {
    border: '1px', prefix: 's14',
    open: (page) => gotoScreenWithRouteRobot(page, 'S14',
      { mode: 'REPLAY', state: 'READY' },
      {
        routes: [{ id: 'r1', name: '経路1', length_m: 5, point_count: 10 }],
        preview: [{ x: 0, y: 0 }, { x: 0.5, y: 0 }],
        status: { localize_quality: 'high' }, pose: { x: 0, y: 0, yaw: 0 }, map: MAP,
      }),
  },
  S20: {
    border: '1px', prefix: 's20',
    open: (page) => gotoScreenWithOnsite(page, 'S20',
      { mode: 'PREP', state: 'MAPPING', tracker_enabled: true },
      { ...onsite, mappingActive: true }),
  },
  S21: {
    border: '0px', prefix: 's21',
    open: async (page) => {
      await gotoScreenWithOnsite(page, 'S21', { mode: 'IDLE', state: 'NONE' },
        { ...onsite, openVenueMap: { success: true, message: '' } })
      await unlockOnsiteVenueMap(page)
    },
  },
}

const SIZES = [{ width: 1600, height: 900 }, { width: 800, height: 1280 }]
const CLEAR = 'rgba(0, 0, 0, 0)'

// 画面の拡大（#app の scale）を受けないよう、大きさは計算後のスタイルで見る。
const look = (loc) => loc.evaluateAll((els) => els.map((el) => {
  const c = getComputedStyle(el)
  return {
    w: c.width, h: c.height, bg: c.backgroundColor,
    border: c.borderTopWidth, radius: c.borderTopLeftRadius,
  }
}))

for (const [screen, conf] of Object.entries(SCREENS)) {
  for (const size of SIZES) {
    for (const font of ['normal', 'xlarge']) {
      test(`凡例の見本 ${screen} ${size.width}x${size.height} 文字=${font}`, async ({ page }) => {
        await page.setViewportSize(size)
        await page.addInitScript((f) => window.localStorage.setItem('th.fontScale', f), font)
        await conf.open(page)

        const map = page.getByTestId(`${conf.prefix}-map`)
        await expect(map).toBeVisible()
        const frame = map.locator('xpath=..')
        await page.getByTestId(`${conf.prefix}-map-legend-toggle`).click()
        const legend = page.getByTestId(`${conf.prefix}-map-legend`)
        await expect(legend).toBeVisible()

        // 地図本体: 枠の部品いっぱいで、地と枠はそのまま
        const [m] = await look(map)
        const [f] = await look(frame)
        expect(m.w, '地図本体の幅').toBe(f.w)
        // S-12 の枠の部品は高さの指定が無く、行の下の余白のぶん（5〜6 px）本体より高い
        const gap = parseFloat(f.h) - parseFloat(m.h)
        if (screen === 'S12') expect(gap >= 0 && gap <= 6.5, `地図本体の高さ ${m.h} / ${f.h}`).toBe(true)
        else expect(gap, '地図本体の高さ').toBe(0)
        expect(m.bg, '地図本体の地').toBe('rgb(221, 226, 232)')
        expect(m.border, '地図本体の枠').toBe(conf.border)

        // 凡例の SVG の見本（機体・待機場所・配電盤）
        const svgs = await look(legend.locator('li > svg'))
        expect(svgs).toHaveLength(3)
        for (const s of svgs) {
          expect(s, '凡例の SVG の見本').toEqual({ w: '22px', h: '14px', bg: CLEAR, border: '0px', radius: '0px' })
        }
        // ほかの見本（span）は幅 22 のまま
        for (const s of await look(legend.locator('li > span:first-child'))) expect(s.w).toBe('22px')

        // 閉じるボタンと地図の道具のアイコン
        const icons = [
          [legend.locator('button > svg'), '16px'],
          [page.getByTestId(`${conf.prefix}-map-costmap-toggle`).locator('svg'), '18px'],
        ]
        // 回すボタンは試験準備だけ
        if (screen === 'S20') {
          for (const d of ['left', 'right']) {
            icons.push([page.getByTestId(`s20-map-rotate-${d}`).locator('svg'), '26px'])
          }
        }
        for (const [loc, px] of icons) {
          const [i] = await look(loc)
          expect(i, '地図の道具のアイコン').toEqual({ w: px, h: px, bg: CLEAR, border: '0px', radius: '0px' })
        }

        // 凡例が地図からはみ出さない・語が切れない
        const lb = await legend.boundingBox()
        const fb = await frame.boundingBox()
        expect(lb.x).toBeGreaterThanOrEqual(fb.x)
        expect(lb.y).toBeGreaterThanOrEqual(fb.y)
        expect(lb.x + lb.width).toBeLessThanOrEqual(fb.x + fb.width + 0.5)
        expect(lb.y + lb.height).toBeLessThanOrEqual(fb.y + fb.height + 0.5)
        const clipped = await legend.evaluate((el) => [el, ...el.querySelectorAll('li, li > span')]
          .filter((n) => n.scrollWidth > n.clientWidth + 1 && n.clientWidth > 0).length)
        expect(clipped, '凡例の語が切れている').toBe(0)

        // LEGEND_DUMP
        if (process.env.LEGEND_DUMP) {
          const fs = await import('node:fs')
          const all = await page.locator('.mapWrap svg, .mapWrapInner svg').evaluateAll((els) => els.map((el) => {
            const c = getComputedStyle(el)
            const p = el.parentElement
            return {
              parent: `${p.tagName}.${p.className.baseVal ?? p.className}`, vb: el.getAttribute('viewBox'),
              w: c.width, h: c.height, bg: c.backgroundColor, border: c.borderTopWidth, bc: c.borderTopColor,
              radius: c.borderTopLeftRadius, maxH: c.maxHeight, display: c.display,
            }
          }))
          const tag = `${screen}-${size.width}x${size.height}-${font}`
          const boxes = { frame: await frame.boundingBox(), legend: await legend.boundingBox() }
          fs.writeFileSync(`../../.briefs/tmp/${process.env.LEGEND_DUMP}-${tag}.json`, JSON.stringify({ map: await map.boundingBox(), boxes, all }, null, 1))
          await page.screenshot({ path: `../../.briefs/tmp/${process.env.LEGEND_DUMP}-${tag}.png` })
        }
      })
    }
  }
}
