// 会場地図の入口（S-20・S-21）に、保存した地図の絵・日時・ピンの件数を出す（D159）。
import { test, expect } from '@playwright/test'
import { NO_PICTURE, VENUE_PINS, openWithRobot, venueMap } from './routeWorld.js'

const SCREENS = [
  ['S20', { mode: 'PREP', state: 'MAPPING', zone: 'IN' }, 's20-map-gate-start'],
  ['S21', { mode: 'AT_HOME', state: 'IDLE_H', zone: 'IN' }, 's21-map-gate-open'],
]
const BASE = { pins: VENUE_PINS, pinsMapId: 'map-1', venue: venueMap(), mappingActive: false }
const pinAt = async (page, id) => {
  const m = (await page.getByTestId(`venue-map-pin-${id}`).getAttribute('transform')).match(/translate\((\S+) (\S+)\)/)
  return [Number(m[1]), Number(m[2])]
}

for (const [screen, state, button] of SCREENS) {
  test(`${screen}: 絵・ピン・日時・件数が出る`, async ({ page }) => {
    await openWithRobot(page, screen, state, BASE)
    await expect(page.getByTestId('venue-card')).toContainText('前回の会場地図')
    await expect(page.getByTestId('venue-saved')).toHaveText('1/21 11:30 に保存　ピン 6 件')
    await expect(page.getByTestId('venue-map-image')).toHaveCount(1)
    await expect(page.locator('[data-testid^="venue-map-pin-"]')).toHaveCount(6)
    await expect(page.getByTestId('venue-map-pin-p2')).toHaveText('2')
    const [x1, y1] = await pinAt(page, 'p1')
    const [xh, yh] = await pinAt(page, 'h')
    expect(yh).toBeGreaterThan(y1) // 待機場所は地図の下の方（+y が上）
    expect(Math.abs(xh - x1)).toBeLessThan(10)
    await expect(page.getByTestId(button)).toBeEnabled()
  })

  test(`${screen}: 保存した表示の向きで描く`, async ({ page }) => {
    await openWithRobot(page, screen, state, { ...BASE, venue: venueMap({ view_rotation_deg: 90 }) })
    await expect(page.getByTestId('venue-map-image')).toHaveAttribute('transform', /rotate\(90\)/)
    const [x1, y1] = await pinAt(page, 'p1')
    const [xh, yh] = await pinAt(page, 'h')
    expect(xh).toBeLessThan(x1) // 時計回りに 90°: 下にあった待機場所が左へ
    expect(Math.abs(yh - y1)).toBeLessThan(10)
  })

  test(`${screen}: 別の地図のピンは描かない`, async ({ page }) => {
    await openWithRobot(page, screen, state, { ...BASE, pinsMapId: 'map-2', venue: venueMap({ pin_count: 0 }) })
    await expect(page.getByTestId('venue-map-image')).toHaveCount(1)
    await expect(page.locator('[data-testid^="venue-map-pin-"]')).toHaveCount(0)
    await expect(page.getByTestId('venue-saved')).toContainText('ピン 0 件')
  })

  test(`${screen}: 絵も日時も無い古い地図は、その所を出さない`, async ({ page }) => {
    await openWithRobot(page, screen, state, { ...BASE, venue: venueMap({ picture: NO_PICTURE, saved_at: { sec: 0, nanosec: 0 } }) })
    await expect(page.getByTestId('venue-saved')).toHaveText('ピン 6 件')
    await expect(page.getByTestId('venue-map')).toHaveCount(0)
    await expect(page.getByTestId(button)).toBeEnabled()
  })

  test(`${screen}: 届いていない・会場地図が無いときは、これまでの入口のまま`, async ({ page }) => {
    await openWithRobot(page, screen, state, { ...BASE, venue: null })
    await expect(page.getByTestId(button)).toBeEnabled()
    await expect(page.getByTestId('venue-saved')).toHaveCount(0)
    await page.evaluate((v) => window.__thSetTestVenueMap(v), venueMap({ exists: false }))
    await expect(page.getByTestId('venue-saved')).toHaveCount(0)
    await page.evaluate((v) => window.__thSetTestVenueMap(v), venueMap())
    await expect(page.getByTestId('venue-saved')).toBeVisible()
  })

  for (const [name, viewport] of [['横長', { width: 1280, height: 720 }], ['縦長', { width: 960, height: 1280 }]]) {
    test(`${screen} ${name}・特大: カードもボタンの文字もはみ出さない`, async ({ page }) => {
      await page.setViewportSize(viewport)
      await page.addInitScript(() => localStorage.setItem('th.fontScale', 'xlarge'))
      await openWithRobot(page, screen, state, BASE)
      await expect(page.getByTestId('venue-map-image')).toHaveCount(1)
      const over = await page.getByTestId('venue-card').evaluate((el) => {
        const card = el.parentElement.getBoundingClientRect()
        const area = el.closest('[data-pos="main"], .s20-mapwrap').getBoundingClientRect()
        const wide = [...el.querySelectorAll('button')].filter((b) => b.scrollWidth > b.clientWidth + 1)
        return { wide: wide.length, out: card.top < area.top || card.bottom > area.bottom || card.left < area.left || card.right > area.right }
      })
      expect(over).toEqual({ wide: 0, out: false })
    })
  }
}
