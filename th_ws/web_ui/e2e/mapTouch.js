// 地図を押す・動かす e2e の共通部品（place-pin.spec.js・person-map.spec.js）。
import { PINS } from './helpPlaceCases.js'

export async function center(locator) {
  const r = await locator.boundingBox()
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
}

// map 座標 ⇔ 画面。登録済みのピン 3 つの画面の位置から一次式を作る（回していても使える）
export async function geometry(page, screen = 's20') {
  const world = ['h1', 'p1', 'p3'].map((k) => PINS.find((p) => p.id === k).pose.position)
  const scr = []
  for (const k of ['h1', 'p1', 'p3']) scr.push(await center(page.locator(`[data-testid="${screen}-map-pin-${k}"] circle`).first()))
  const [a, b, c] = world, [A, B, C] = scr
  const D = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y)
  const toScreen = (x, y) => {
    const s = ((x - a.x) * (c.y - a.y) - (y - a.y) * (c.x - a.x)) / D
    const t = ((y - a.y) * (b.x - a.x) - (x - a.x) * (b.y - a.y)) / D
    return { x: A.x + s * (B.x - A.x) + t * (C.x - A.x), y: A.y + s * (B.y - A.y) + t * (C.y - A.y) }
  }
  const o = toScreen(0, 0), ex = toScreen(1, 0), ey = toScreen(0, 1)
  const u = [ex.x - o.x, ex.y - o.y], v = [ey.x - o.x, ey.y - o.y], E = u[0] * v[1] - v[0] * u[1]
  const vec = (dx, dy) => [(dx * v[1] - dy * v[0]) / E, (dy * u[0] - dx * u[1]) / E]
  return {
    toScreen, scale: Math.hypot(...u),
    toWorld: (p) => { const [x, y] = vec(p.x - o.x, p.y - o.y); return { x, y } },
    // 画面の a から b への向き（map の yaw）
    yaw: (p, q) => { const [x, y] = vec(q.x - p.x, q.y - p.y); return Math.atan2(y, x) },
  }
}

// マウスと指で同じ操作をする
export async function mouse(page) {
  return {
    down: async (p) => { await page.mouse.move(p.x, p.y); await page.mouse.down() },
    move: (p) => page.mouse.move(p.x, p.y, { steps: 6 }),
    up: () => page.mouse.up(),
  }
}
export async function finger(page) {
  const cdp = await page.context().newCDPSession(page)
  let at = null
  const send = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts })
  return {
    down: async (p) => { at = p; await send('touchStart', [p]) },
    move: async (p) => {
      // 人の速さで動かす（一瞬で動かして離すと、ブラウザがはじいた扱いにして次のタップを捨てる）
      for (let i = 1; i <= 6; i += 1) {
        await send('touchMove', [{ x: at.x + ((p.x - at.x) * i) / 6, y: at.y + ((p.y - at.y) * i) / 6 }])
        await page.waitForTimeout(25)
      }
      at = p
    },
    up: () => send('touchEnd', []),
    many: send,
  }
}
export const tap = async (d, p) => { await d.down(p); await d.up() }
export const drag = async (d, a, b) => { await d.down(a); await d.move(b); await d.up() }
export const angleDiff = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)))
