// e2e/map-3d.spec.js — 地図の「3D で見る」（DC-10。Spec-webui.md §6.1）。
import { test, expect } from '@playwright/test'
import zlib from 'node:zlib'
import { gotoScreenWithOnsite, setTestState, unlockOnsiteVenueMap } from './helpers.js'

// 8 m × 6 m の部屋（壁つき）。原点は (-1, -1)
const W = 160
const H = 120
const MAP = {
  info: { resolution: 0.05, width: W, height: H, origin: { position: { x: -1, y: -1 }, orientation: { x: 0, y: 0, z: 0, w: 1 } } },
  data: Array.from({ length: W * H }, (_, i) => {
    const [x, y] = [i % W, Math.floor(i / W)]
    return x < 2 || y < 2 || x >= W - 2 || y >= H - 2 ? 100 : 0
  }),
}
// 赤い塔（x 4〜4.5・y 3〜3.5・高さ 2 m）と、機体の手前（南）の青い盤（x 1.5〜2.5・y 1.3〜1.4・高さ 1.8 m）
function voxels(more = []) {
  const cells = [...more]
  for (let z = 0; z < 40; z += 1) for (let x = 80; x < 90; x += 1) for (let y = 60; y < 70; y += 1) cells.push([x, y, z, 220, 20, 20])
  for (let z = 0; z < 36; z += 1) for (let x = 30; x < 50; x += 1) for (let y = 26; y < 28; y += 1) cells.push([x, y, z, 20, 20, 220])
  const n = cells.length
  const b = Buffer.alloc(9 * n)
  cells.forEach((c, i) => {
    for (let k = 0; k < 3; k += 1) { b.writeInt16LE(c[k], 2 * (k * n + i)); b[(6 + k) * n + i] = c[3 + k] }
  })
  return { count: n, resolution: 0.05, data: zlib.deflateSync(b).toString('base64') }
}
const STATUS = JSON.stringify({ colored: 9000 })
const NO_PICTURE = { png: '', width: 0, height: 0, resolution: 0, origin_x: 0, origin_y: 0 }
const DEPTH = { status: STATUS, picture: NO_PICTURE, voxels: voxels() }
const pose = (x, y) => ({ position: { x, y, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } })
const PINS = [
  { id: 'p1', name: '盤 1', kind: 'PANEL', registered_at: '', pose: pose(6, 1) },
  { id: 'h1', name: '待機場所', kind: 'HOME', registered_at: '', pose: pose(0, 4) },
]
const id = (page, k) => page.getByTestId(`s21-map${k}`)
const btn = (page, s = 's21') => page.getByTestId(`${s}-map-3d-toggle`)
const view = (page, s = 's21') => page.getByTestId(`${s}-map-3d`)

async function open(page, depth = DEPTH, state = { mode: 'AT_HOME', state: 'IDLE_H' }) {
  await page.addInitScript((c) => { window.__thTestMapColor = c }, depth)
  await gotoScreenWithOnsite(page, 'S21', state, {
    pins: PINS, pose: { x: 2, y: 2, yaw: 0.4, frame: 'map' }, routeMap: MAP,
    openVenueMap: { success: true, message: '' },
  })
  await unlockOnsiteVenueMap(page)
  await expect(id(page, '-raster')).toBeVisible()
}
async function open3d(page) {
  await btn(page).click()
  await expect(view(page)).toHaveAttribute('data-ready', 'true')
}
// 地図の点が画面のどこに出ているか（試験のときだけある口）と、そこの色
const at = (page, x, y, z) => page.evaluate((p) => window.__thMap3dPoint(...p), [x, y, z])
async function colour(page, x, y, z, dx = 0) {
  const [px, py] = await at(page, x, y, z)
  const png = (await page.screenshot({ animations: 'disabled' })).toString('base64')
  return page.evaluate(async ([b64, X, Y]) => {
    const img = new Image()
    img.src = `data:image/png;base64,${b64}`
    await img.decode()
    const c = Object.assign(document.createElement('canvas'), { width: img.width, height: img.height })
    const g = c.getContext('2d')
    g.drawImage(img, 0, 0)
    return [...g.getImageData(Math.round(X), Math.round(Y), 1, 1).data].slice(0, 3)
  }, [png, px + dx, py])
}
const red = ([r, g, b]) => r > g + 40 && r > b + 40
const green = ([r, g, b]) => g > r + 12 && g > b + 12
const blue = ([r, g, b]) => b > r + 40 && b > g + 40

test('3D 地図が無いとき・描けない端末では、ボタンを置かない', async ({ page, browser }) => {
  await open(page, null)
  await expect(id(page, '-costmap-toggle')).toBeVisible()
  await expect(btn(page)).toHaveCount(0)
  await page.evaluate((d) => window.__thSetTestMapColor(d), DEPTH)
  await expect(btn(page)).toBeVisible()

  const other = await browser.newPage()
  await other.addInitScript(() => {
    const f = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function g(k, ...a) { return /webgl/.test(k) ? null : f.call(this, k, ...a) }
  })
  await open(other)
  await expect(other.getByTestId('s21-map-camcolor-toggle')).toBeVisible()
  await expect(btn(other)).toHaveCount(0)
  await other.close()
})

test('会場地図がまだ無い間は、3D 地図があってもボタンを置かない', async ({ page }) => {
  await page.addInitScript((c) => { window.__thTestMapColor = c }, DEPTH)
  await gotoScreenWithOnsite(page, 'S21', { mode: 'AT_HOME', state: 'IDLE_H' }, {
    pins: PINS, pose: { x: 2, y: 2, yaw: 0.4, frame: 'map' }, openVenueMap: { success: true, message: '' },
  })
  await unlockOnsiteVenueMap(page)
  await expect(id(page, '-costmap-toggle')).toBeVisible()
  await expect(btn(page)).toHaveCount(0)
})

for (const [width, height, name] of [[1280, 720, 'landscape'], [960, 1280, 'portrait']]) {
  test(`最初は平面。3D では物が本物の高さで出て、見せる高さを変えられる（${name}）`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    const js = []
    page.on('request', (r) => { if (/\.js(\?|$)/.test(r.url())) js.push(r.url()) })
    await open(page)
    await expect(btn(page)).toHaveAttribute('aria-label', '3D で見る')
    await expect(btn(page)).toHaveAttribute('aria-pressed', 'false')
    await expect(view(page)).toHaveCount(0)
    const before = await id(page, '-raster').boundingBox()
    const n = js.length
    await open3d(page)
    expect(js.length).toBeGreaterThan(n) // 描く部品は、開いたときに初めて読み込む
    await expect(btn(page)).toHaveAttribute('aria-pressed', 'true')
    await expect(id(page, '')).toBeHidden()

    expect(red(await colour(page, 4.25, 3, 1.5))).toBe(true) // 塔の手前の面
    // 開いたときから、全部のピンと機体が枠の中で、ボタンの下にも入らない。ピンは柱で床につながる
    const whole = await view(page).boundingBox()
    const bar = await id(page, '-reset-view').boundingBox()
    for (const p of ['p1', 'h1']) {
      const b = await page.getByTestId(`s21-map-3d-pin-${p}`).boundingBox()
      expect(b.x).toBeGreaterThan(whole.x)
      expect(b.x + b.width).toBeLessThan(whole.x + whole.width)
      expect(b.y).toBeGreaterThan(whole.y)
      expect(b.y + b.height).toBeLessThan(bar.y)
    }
    // 柱は幅 1 px。丸めで隣の画素に描かれることがあるので、左右 1 px も見る
    const post = []
    for (const dx of [-1, 0, 1]) post.push(Math.max(...await colour(page, 6, 1, 0.3, dx)))
    expect(Math.min(...post)).toBeLessThan(150)
    const low = await at(page, 4.25, 3, 0.1)
    const high = await at(page, 4.25, 3, 1.9)
    expect(high[1]).toBeLessThan(low[1] - 20)
    await page.screenshot({ path: `test-results/map-3d/${name}.png` })

    const cut = page.getByTestId('s21-map-3d-height')
    const value = page.getByTestId('s21-map-3d-height-value')
    await expect(cut).toHaveAttribute('min', '0.2')
    await expect(cut).toHaveAttribute('max', '4')
    await expect(value).toHaveText('上限なし')
    await cut.fill('1')
    await expect(value).toHaveText('1.0 m')
    // 切った面（高さ 1 m の上面）の陰にならない高さで見る
    await expect.poll(async () => red(await colour(page, 4.25, 3, 1.9))).toBe(false)
    expect(red(await colour(page, 4.25, 3, 0.7))).toBe(true)
    await cut.fill('4')
    await expect(value).toHaveText('上限なし')
    await expect.poll(async () => red(await colour(page, 4.25, 3, 1.5))).toBe(true)

    // 道具が重ならず、地図の枠の中に入る
    const frame = await view(page).boundingBox()
    const boxes = []
    for (const k of ['-reset-view', '-3d-height', '-3d-toggle', '-legend-toggle']) boxes.push(await id(page, k).boundingBox())
    for (const b of boxes) {
      expect(b.x).toBeGreaterThanOrEqual(frame.x)
      expect(b.x + b.width).toBeLessThanOrEqual(frame.x + frame.width + 1)
    }
    boxes.slice(1).forEach((b, i) => expect(b.x).toBeGreaterThanOrEqual(boxes[i].x + boxes[i].width - 1))
    for (const k of ['-costmap-toggle', '-camcolor-toggle', '-follow', '-scale']) await expect(id(page, k)).toHaveCount(0)

    // 平面に戻すと、見え方も元のまま
    await btn(page).click()
    await expect(view(page)).toHaveCount(0)
    await expect(id(page, '')).toBeVisible()
    expect(await id(page, '-raster').boundingBox()).toEqual(before)

    // 選んだことは覚えない
    await open3d(page)
    await page.reload()
    await unlockOnsiteVenueMap(page)
    await expect(btn(page)).toHaveAttribute('aria-pressed', 'false')
    await expect(view(page)).toHaveCount(0)
  })
}

test('盤の陰でも機体と経路が見え、機体が動くとついてくる', async ({ page }) => {
  await open(page)
  await setTestState(page, { mode: 'PANEL_NAV', state: 'NAV' })
  await page.evaluate(() => window.__thSetTestPlannedPath([{ x: 1.6, y: 1.6 }, { x: 2.4, y: 1.6 }, { x: 5, y: 1.6 }]))
  await open3d(page)
  // 機体の側面と経路は、手前の盤に隠れる所にある
  expect(blue(await colour(page, 2.4, 1.3, 1.6))).toBe(true)
  const shade = async (x, y, z) => { const [r, g, b] = await colour(page, x, y, z); return g - (r + b) / 2 }
  const hidden = await shade(2.3, 1.6, 0.03)
  await page.evaluate(() => window.__thSetTestPlannedPath([]))
  await expect.poll(async () => hidden - await shade(2.3, 1.6, 0.03)).toBeGreaterThan(15)
  const robot = await shade(2.1, 1.72, 0.3)
  await page.evaluate(() => window.__thSetTestRoutePose({ x: 6, y: 3.5, yaw: 0, frame: 'map' }))
  await expect.poll(async () => green(await colour(page, 5.85, 3.3, 0.6))).toBe(true)
  // 盤の陰にいた機体が見えていた（いなくなると、そこの緑みが消える）
  expect(robot - await shade(2.1, 1.72, 0.3)).toBeGreaterThan(15)
})

test('カメラが見た部屋の壁は、視点の側だけ描かない', async ({ page }) => {
  // 南（視点の側）と北の壁を、カメラも高さ 1.8 m まで見ている
  const walls = []
  for (let z = 0; z < 36; z += 1) for (let x = 20; x < 100; x += 1) for (const y of [-20, -19, 98, 99]) walls.push([x, y, z, 220, 20, 20])
  await open(page, { ...DEPTH, voxels: voxels(walls) })
  await open3d(page)
  expect(red(await colour(page, 3.5, 4.9, 1.2))).toBe(true) // 北の壁の、部屋の中を向く面
  expect(red(await colour(page, 3.5, -1, 1.2))).toBe(false) // 南の壁の、外を向く面
})

test('回す・動かす・拡大・全体表示。ピンの名前は出るが、押しても選ばれない', async ({ page }) => {
  await open(page)
  await open3d(page)
  await expect(page.getByTestId('s21-map-3d-pin-p1')).toContainText('盤 1')
  await expect(page.getByTestId('s21-map-3d-pin-h1')).toContainText('待機場所')
  const first = await at(page, 6, 1, 0)
  const b = await view(page).boundingBox()
  const c = [b.x + b.width / 2, b.y + b.height / 2]
  const drag = async (dx, dy, button = 'left') => {
    await page.mouse.move(...c)
    await page.mouse.down({ button })
    await page.mouse.move(c[0] + dx, c[1] + dy, { steps: 4 })
    await page.mouse.up({ button })
  }
  await drag(120, 0)
  const turned = await at(page, 6, 1, 0)
  expect(Math.hypot(turned[0] - first[0], turned[1] - first[1])).toBeGreaterThan(20)
  await drag(60, 30, 'right')
  const moved = await at(page, 6, 1, 0)
  expect(Math.abs(moved[0] - turned[0] - 60)).toBeLessThan(2)
  expect(Math.abs(moved[1] - turned[1] - 30)).toBeLessThan(2)
  await page.mouse.move(...c)
  await page.mouse.wheel(0, -300)
  await expect.poll(async () => {
    const [p, q] = [await at(page, 6, 1, 0), await at(page, 0, 4, 0)]
    return Math.hypot(p[0] - q[0], p[1] - q[1])
  }).toBeGreaterThan(Math.hypot(first[0], first[1]) * 0.1)
  await id(page, '-reset-view').click()
  await expect.poll(async () => {
    const p = await at(page, 6, 1, 0)
    return Math.hypot(p[0] - first[0], p[1] - first[1])
  }).toBeLessThan(2)

  const pin = await page.getByTestId('s21-map-3d-pin-p1').boundingBox()
  await page.mouse.click(pin.x + pin.width / 2, pin.y + pin.height / 2)
  await expect(page.getByTestId('s21-pin-bubble')).toHaveCount(0)
})

test('手動操作パネルを開くと平面に戻り、閉じても 3D には戻らない', async ({ page }) => {
  await open(page)
  await open3d(page)
  await page.getByTestId('s21-manual').click()
  await expect(page.locator('#jogWin')).toBeVisible()
  await expect(view(page)).toHaveCount(0)
  await expect(id(page, '')).toBeVisible()
  await btn(page).dispatchEvent('click') // 開いている間は押せない（パネルの下に隠れることがある）
  await expect(view(page)).toHaveCount(0)
  await expect(page.getByTestId('s21-map-3d-reason')).toContainText('押せません')
  await page.locator('#jogWin .jw-hd .btn').click()
  await expect(page.locator('#jogWin')).toBeHidden()
  await expect(view(page)).toHaveCount(0)
  await open3d(page)
})

test('呼び寄せの位置を決める間は平面に戻る', async ({ page }) => {
  await open(page)
  await open3d(page)
  await setTestState(page, { mode: 'SUMMON', state: 'POINT', tracker_enabled: true })
  await expect(view(page)).toHaveCount(0)
  await setTestState(page, { mode: 'AT_HOME', state: 'IDLE_H' })
  await expect(id(page, '')).toBeVisible()
  await expect(view(page)).toHaveCount(0)
})

test('試験準備: 登録・順番決めを始めると平面に戻る。3D の間は地図の向きを変えられない', async ({ page }) => {
  await page.addInitScript((c) => { window.__thTestMapColor = c }, DEPTH)
  await gotoScreenWithOnsite(page, 'S20', { mode: 'PREP', state: 'MAPPING' }, {
    pins: [...PINS, { ...PINS[0], id: 'p2', name: '盤 2', pose: pose(5, 4) }],
    pose: { x: 2, y: 2, yaw: 0.4, frame: 'map' }, routeMap: MAP, mappingActive: true,
  })
  const show = async () => {
    await btn(page, 's20').click()
    await expect(view(page, 's20')).toHaveAttribute('data-ready', 'true')
  }
  await expect(page.getByTestId('s20-map-rotate-left')).toBeVisible()
  await show()
  await expect(page.getByTestId('s20-map-rotate-left')).toHaveCount(0)
  await page.getByTestId('s20-order-start').click()
  await expect(view(page, 's20')).toHaveCount(0)
  await page.getByTestId('s20-order-cancel').click()
  await expect(view(page, 's20')).toHaveCount(0)
  await show()
  await page.getByTestId('s20-method-tap').click()
  await page.getByTestId('s20-reg-panel').click()
  await expect(view(page, 's20')).toHaveCount(0)
})

test('途中で描けなくなったら平面に戻す。壊れた点でも平面に戻さず、ほかは描く', async ({ page }) => {
  await open(page, { ...DEPTH, voxels: { count: 5, resolution: 0.05, data: 'AAAA' } })
  await open3d(page)
  await expect(page.getByTestId('s21-map-3d-pin-p1')).toBeVisible()
  await view(page).locator('canvas').evaluate((c) => c.getContext('webgl2').getExtension('WEBGL_lose_context').loseContext())
  await expect(view(page)).toHaveCount(0)
  await expect(id(page, '')).toBeVisible()
})

test('動かしている間に届いた点は、止まってから出す。入れ替わりで「読み込み中」を出さない', async ({ page }) => {
  await open(page)
  await open3d(page)
  const n = Number(await view(page).getAttribute('data-voxels'))
  await page.evaluate(() => {
    window.__note = 0
    new MutationObserver(() => {
      if (document.body.innerText.includes('カメラが見た物を読み込んで')) window.__note += 1
    }).observe(document.body, { childList: true, subtree: true })
  })
  const small = { count: 1, resolution: 0.05, data: zlib.deflateSync(Buffer.from([80, 0, 60, 0, 20, 0, 9, 9, 9])).toString('base64') }
  const b = await view(page).boundingBox()
  const at0 = [b.x + b.width / 2, b.y + 60]
  await page.mouse.move(...at0)
  await page.mouse.down()
  for (let i = 1; i < 8; i += 1) {
    await page.mouse.move(at0[0] + i * 5, at0[1])
    if (i === 3) await page.evaluate((d) => window.__thSetTestMapColor(d), { ...DEPTH, voxels: small })
    await page.waitForTimeout(80)
    expect(Number(await view(page).getAttribute('data-voxels'))).toBe(n)
  }
  await page.mouse.up()
  await expect(view(page)).toHaveAttribute('data-voxels', '1')
  // ほどいている途中で触っても、点を取りこぼさない
  await page.evaluate((d) => window.__thSetTestMapColor(d), DEPTH)
  await page.mouse.wheel(0, -100)
  await expect(view(page)).toHaveAttribute('data-voxels', String(n))
  expect(await page.evaluate(() => window.__note)).toBe(0)

  await id(page, '-legend-toggle').click()
  await expect(id(page, '-legend')).toContainText('カメラが見た物')
  await expect(id(page, '-legend')).not.toContainText('入れない所')
})

test('本番の経路: 3D を開いている間だけ、点と色の絵を購読する', async ({ page }) => {
  const subs = []
  await page.routeWebSocket(/:9090/, (ws) => {
    const send = (topic, m) => ws.send(JSON.stringify({ op: 'publish', topic, msg: m }))
    let timer = null
    let n = 0
    ws.onMessage((raw) => {
      const m = JSON.parse(raw)
      if (m.op === 'unsubscribe') subs.push(['-', m.topic])
      if (m.op !== 'subscribe') return
      subs.push(['+', m.topic, m.type])
      timer ??= setInterval(() => send('/system/state', { mode: 'PREP', state: n++ < 3 ? 'ENTRY' : 'MAPPING', zone: 'IN', speed_limit: 'v_slow', auto_brake: true, since: { sec: 0, nanosec: 0 } }), 200)
      if (m.topic === '/depth_map/status') send(m.topic, { data: STATUS })
      if (m.topic === '/depth_map/picture') send(m.topic, NO_PICTURE)
      if (m.topic === '/depth_map/voxels') send(m.topic, DEPTH.voxels)
      if (m.topic === '/onsite/map_view') send(m.topic, MAP)
      if (m.topic === '/slam_control/mapping_active') send(m.topic, { data: true })
    })
    ws.onClose(() => clearInterval(timer))
  })
  await page.goto('/')
  await expect(btn(page, 's20')).toBeVisible()
  expect(subs.some((s) => s[1] === '/depth_map/voxels' || s[1] === '/depth_map/picture')).toBe(false)
  await btn(page, 's20').click()
  await expect(view(page, 's20')).toHaveAttribute('data-ready', 'true')
  await expect(view(page, 's20')).toHaveAttribute('data-voxels', String(DEPTH.voxels.count))
  expect(subs).toContainEqual(['+', '/depth_map/voxels', 'th_system_msgs/MapVoxels'])
  expect(subs).toContainEqual(['+', '/depth_map/picture', 'th_system_msgs/MapPicture'])
  await btn(page, 's20').click()
  await expect.poll(() => subs).toContainEqual(['-', '/depth_map/voxels'])
  expect(subs).toContainEqual(['-', '/depth_map/picture'])
})
