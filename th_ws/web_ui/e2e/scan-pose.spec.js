// 地図の点は、測ったときの機体の位置と向きで描く（Spec-webui §6.1・D144）。
import { test, expect } from '@playwright/test'
import {
  gotoScreenWithRouteRobot, gotoScreenWithOnsite, unlockOnsiteVenueMap, setTestState,
  stubStopDistance,
} from './helpers.js'

const YELLOW = '#ffd100'
const GREY = '#4a4a4a'
// 機体側の時刻（試験を回す PC の時計とは無関係な値）
const T = 5000
const MAP = {
  info: { width: 80, height: 80, resolution: 0.1, origin: { position: { x: -4, y: -4 }, orientation: { x: 0, y: 0, z: 0, w: 1 } } },
  data: new Array(6400).fill(0),
}
const pose = (t, yaw = 0, x = 0) => ({ x, y: 0, yaw, frame: 'map', t: T + t })
const stamp = (t) => ({ sec: T + Math.floor(t), nanosec: Math.round((t % 1) * 1e9) })
// 前方 0.9 m の 1 点。外形から 62.5 cm（灰）。45° 向いた機体から測ると 51 cm（黄）
const scan = (t) => ({
  header: { stamp: stamp(t) },
  angle_min: 0, angle_increment: 0, range_min: 0.05, range_max: 12, ranges: [0.9],
})

const SCREENS = {
  S14: async (page, p, s) => {
    await gotoScreenWithRouteRobot(page, 'S14', { mode: 'REPLAY', state: 'RUN' }, {
      routes: [{ id: 'a', name: 'A', length_m: 3 }],
      preview: [{ x: -1, y: -1 }, { x: 2, y: 2 }],
      status: { target_index: 0 }, routePose: p, scan: s, map: MAP,
    })
  },
  S20: async (page, p, s) => {
    await gotoScreenWithOnsite(page, 'S20', { mode: 'PREP', state: 'MAPPING' }, {
      pins: [], routeMap: MAP, pose: p, scan: s, mappingActive: true,
    })
  },
  S21: async (page, p, s) => {
    await gotoScreenWithOnsite(page, 'S21', { mode: 'AT_HOME', state: 'IDLE_H' }, {
      pins: [], routeMap: MAP, pose: p, scan: s, openVenueMap: { success: true, message: '' },
    })
    await unlockOnsiteVenueMap(page)
    await setTestState(page, { mode: 'SUMMON', state: 'NAV' })
  },
}
const PREFIX = { S14: 's14', S20: 's20', S21: 's21' }
const dots = (page, screen) => page.getByTestId(`${PREFIX[screen]}-map-scan`).locator('circle')
const at = async (loc) => loc.evaluate((c) => [+c.getAttribute('cx'), +c.getAttribute('cy')])
const headAt = async (page, screen) => page.getByTestId(`${PREFIX[screen]}-map-robot-head`)
  .evaluate((e) => e.parentElement.getAttribute('transform'))
const setPose = (page, p) => page.evaluate((v) => window.__thSetTestRoutePose(v), p)
const setScan = (page, s) => page.evaluate((v) => window.__thSetTestScan(v), s)

test.beforeEach(async ({ page }) => { await stubStopDistance(page, 0.575) })

for (const screen of Object.keys(SCREENS)) {
  test(`${screen}: 点を受けた後に向きが変わっても、点は動かず色も変わらない`, async ({ page }) => {
    await SCREENS[screen](page, pose(0), scan(0))
    await expect(dots(page, screen)).toHaveCount(1)
    await expect(dots(page, screen)).toHaveAttribute('fill', GREY)
    const before = await at(dots(page, screen))
    const robot = await headAt(page, screen)
    await setPose(page, pose(0.1, Math.PI / 4))
    await expect.poll(() => headAt(page, screen)).not.toBe(robot) // 機体の印は回った
    expect(await at(dots(page, screen))).toEqual(before)
    await expect(dots(page, screen)).toHaveAttribute('fill', GREY)
  })

  test(`${screen}: 位置が点より遅れて届いたら描く。合う位置が無ければ描かない`, async ({ page }) => {
    await SCREENS[screen](page, pose(0), scan(20))
    await expect(page.getByTestId(`${PREFIX[screen]}-map-robot-head`)).toHaveCount(1)
    await expect(dots(page, screen)).toHaveCount(0)
    await setPose(page, pose(19.9, 0))
    await expect(dots(page, screen)).toHaveCount(0) // まだ点より古い位置だけ
    await setPose(page, pose(20.1, Math.PI / 2))
    await expect(dots(page, screen)).toHaveCount(1) // 次の点を待たずに描く
  })
}

test('旋回中の点は、測ったときの向き（前後の位置の中間）で置き、黄の判定も同じ', async ({ page }) => {
  await SCREENS.S14(page, pose(0), scan(0))
  await expect(dots(page, 'S14')).toHaveCount(1)
  const east = await at(dots(page, 'S14'))
  // 90° 回った位置を先に入れ、途中（45°）で測った点を届ける
  await setPose(page, pose(0.2, Math.PI / 2))
  await setScan(page, scan(0.1))
  await expect.poll(() => at(dots(page, 'S14'))).not.toEqual(east)
  const mid = await at(dots(page, 'S14'))
  // 黄の判定は測ったときの機体から（点は常に機体の前 0.9 m なので灰）
  await expect(dots(page, 'S14')).toHaveAttribute('fill', GREY)
  await setScan(page, scan(0.2))
  await expect.poll(() => at(dots(page, 'S14'))).not.toEqual(mid)
  const north = await at(dots(page, 'S14'))
  // 機体（原点）から見て 東 → 45° → 北。45° の点は両方の √½ 倍の位置
  const origin = [north[0], east[1]]
  const r = east[0] - origin[0]
  expect(mid[0]).toBeCloseTo(origin[0] + r * Math.SQRT1_2, 0)
  expect(mid[1]).toBeCloseTo(origin[1] - r * Math.SQRT1_2, 0)
})

// ── 本番の受信の経路（header.stamp を useRoutePose / useOdomPose が取り込むこと） ──
const FAKE_ROSLIB = `(() => {
  const subs = {}
  window.__fakePublish = (name, msg) => (subs[name] ?? []).forEach((f) => f(msg))
  window.__fakeSubscribed = (name) => (subs[name] ?? []).length > 0
  class Ros {
    on(ev, f) { if (ev === 'connection') setTimeout(f, 0) }
    close() {}
  }
  class Topic {
    constructor(o) { this.name = o.name; this.fns = [] }
    subscribe(f) { this.fns.push(f); (subs[this.name] ??= []).push(f) }
    unsubscribe() { subs[this.name] = (subs[this.name] ?? []).filter((f) => !this.fns.includes(f)) }
    publish() {}
    advertise() {}
    unadvertise() {}
  }
  class Service { callService() {} }
  class Plain { constructor(o) { Object.assign(this, o) } }
  class Param { get() {} set() {} }
  window.ROSLIB = { Ros, Topic, Service, ServiceRequest: Plain, Message: Plain, Param }
})()`

for (const source of ['/route/robot_pose', '/odom']) {
  test(`本番の受信: ${source} の header.stamp に合わせて点を置く`, async ({ page }) => {
    await page.route('**/roslib.min.js', (r) => r.fulfill({ contentType: 'text/javascript', body: FAKE_ROSLIB }))
    await page.addInitScript(() => { window.__thTestScreen = 'S14' })
    await page.goto('/')
    await page.evaluate(() => {
      setInterval(() => window.__fakePublish('/system/state', {
        mode: 'REPLAY', state: 'RUN', zone: 'NA', unsaved: [], since: { sec: 0, nanosec: 0 },
      }), 100)
    })
    await page.waitForFunction((s) => window.__fakeSubscribed(s)
      && window.__fakeSubscribed('/scan_filtered') && window.__fakeSubscribed('/route/map_view'), source)
    const send = (name, msg) => page.evaluate(([n, m]) => window.__fakePublish(n, m), [name, msg])
    const poseMsg = (t, yaw) => {
      const p = {
        position: { x: 0, y: 0, z: 0 },
        orientation: { x: 0, y: 0, z: Math.sin(yaw / 2), w: Math.cos(yaw / 2) },
      }
      const header = { stamp: stamp(t), frame_id: source === '/odom' ? 'odom' : 'map' }
      return source === '/odom' ? { header, pose: { pose: p } } : { header, pose: p }
    }
    await send('/route/map_view', MAP)
    await send(source, poseMsg(0, 0))
    await send('/scan_filtered', scan(20))
    await expect(page.getByTestId('s14-map-robot-head')).toHaveCount(1)
    await expect(dots(page, 'S14')).toHaveCount(0)
    await send(source, poseMsg(20, 0))
    await expect(dots(page, 'S14')).toHaveCount(1)
    const before = await at(dots(page, 'S14'))
    await send(source, poseMsg(20.1, Math.PI / 4))
    await expect.poll(() => headAt(page, 'S14')).toContain('rotate(-45')
    expect(await at(dots(page, 'S14'))).toEqual(before)
  })
}
