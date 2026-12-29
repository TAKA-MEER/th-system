// e2e/tablet-sound.spec.js — タブレットの音と振動（Spec-webui.md §1.0.1。D132）。
// 本番の経路（rosbridge の購読 hook → AppShell → stateBandItems → bandSound.js → audioPlayer.js）を
// TEST_MODE の種で通す。Web Audio と navigator.vibrate は記録するだけの偽物に置き換え、時間は時計を進める。
// 変異: AppShell が渡さない／赤が止まらない／5 秒を外す／押した結果でも鳴る／押したあと全部黙る／
// 設定を見ない／振動だけ残る／触れる前の赤を捨てる。
import { test, expect } from '@playwright/test'
import {
  gotoScreen, gotoScreenWithLimiter, setTestState, setTestActiveFaults, setTestEffect, stubTrigger,
} from './helpers.js'

const MANUAL = { mode: 'MANUAL', state: 'RUN', zone: 'OUT', speed_limit: 'v_max', auto_brake: true }
const PASS = { alive: true, action: 'PASS', nearest_obstacle_m: 5.0, source_class: 'MANUAL', applied_limit_mps: 1.0, approach_warning: false }

// 端末の代わり。AudioContext は触れて resume されるまで止まっている（自動再生の決まりと同じ）。
async function fakeDevice(page, { audio = true, vibrate = 'ok' } = {}) {
  await page.addInitScript(({ audio, vibrate }) => {
    window.__tones = []
    window.__cancels = 0
    window.__vib = []
    const param = () => ({ value: 0, setValueAtTime() {}, linearRampToValueAtTime() {} })
    class FakeAudioContext {
      constructor() { this.state = 'suspended'; this.destination = {} }
      get currentTime() { return 0 }
      resume() { this.state = 'running'; return Promise.resolve() }
      createGain() { return { gain: param(), connect() {} } }
      createOscillator() {
        const osc = {
          frequency: { value: 0 },
          connect() {},
          start() { window.__tones.push(osc.frequency.value) },
          // 引数なしの stop は、途中で打ち切ったとき
          stop(at) { if (at === undefined) window.__cancels += 1 },
        }
        return osc
      }
    }
    window.AudioContext = audio ? FakeAudioContext : undefined
    window.webkitAudioContext = undefined
    const fn = vibrate === 'throw' ? () => { throw new Error('no vibration') }
      : (p) => { window.__vib.push(p); return true }
    Object.defineProperty(navigator, 'vibrate', { configurable: true, value: vibrate === 'none' ? undefined : fn })
  }, { audio, vibrate })
  await page.clock.install()
}

// 鳴った音を順に並べる。R=赤の低い音の 1 発、Y=黄、W=上がる音の 1 発目、w=2 発目
const tones = (page) => page.evaluate(() => window.__tones
  .map((f) => ({ 330: 'R', 988: 'Y', 660: 'W', 990: 'w' })[f] ?? `?${f}`).join(''))
const vib = (page) => page.evaluate(() => window.__vib)
const touch = (page) => page.locator('#screenName').click()
const run = (page, ms) => page.clock.runFor(ms)
const guide = (key) => ({ name: 'guide', dest: 'WebUI', args_json: JSON.stringify({ key }) })

async function openManual(page, { state = MANUAL, device } = {}) {
  await fakeDevice(page, device)
  await gotoScreenWithLimiter(page, 'S11', state, PASS)
  await page.locator('#stateBand').waitFor({ state: 'attached' })
}

test('赤は低い音 2 回と振動。残る間は 10 秒ごと、消えたら止まる', async ({ page }) => {
  await openManual(page)
  await touch(page)
  await setTestActiveFaults(page, ['LIDAR_LOST'])
  await expect.poll(() => tones(page)).toBe('RR')
  expect(await vib(page)).toEqual([[250, 120, 250]])
  await run(page, 9000)
  expect(await tones(page)).toBe('RR')
  await run(page, 1000)
  expect(await tones(page)).toBe('RRRR')
  await run(page, 10000)
  expect(await tones(page)).toBe('RRRRRR')
  expect((await vib(page)).filter((v) => v !== 0)).toHaveLength(3)
  await setTestActiveFaults(page, [])
  await run(page, 40000)
  expect(await tones(page)).toBe('RRRRRR')
})

test('黄は 1 回。5 秒以内に出直しても鳴らさず、それより後なら鳴らす', async ({ page }) => {
  await openManual(page)
  await touch(page)
  const off = () => setTestState(page, { zone: 'NA', speed_limit: 'stop' })
  const on = () => setTestState(page, { zone: 'OUT', speed_limit: 'v_max' })
  await off()
  await expect.poll(() => tones(page)).toBe('Y')
  await run(page, 30000)
  await on()
  await run(page, 3000)
  await off()
  await expect(page.locator('[data-key="presence"]')).toBeVisible()
  await run(page, 100)
  expect(await tones(page)).toBe('Y')
  await on()
  await run(page, 6000)
  await off()
  await expect.poll(() => tones(page)).toBe('YY')
})

test('重なったら赤だけ。赤が鳴っている最中の黄は、あとからも鳴らさない', async ({ page }) => {
  await openManual(page)
  await touch(page)
  await setTestActiveFaults(page, ['LIDAR_LOST'])
  await expect.poll(() => tones(page)).toBe('RR')
  await setTestEffect(page, guide('line_lost'))
  await expect(page.locator('[data-key="line_lost"]')).toBeVisible()
  await run(page, 5000)
  expect(await tones(page)).toBe('RR')
})

test('帯の幅・向きが変わっても鳴らさない。白の「保存しています」は鳴らさず、到着は上がる音', async ({ page }) => {
  await openManual(page)
  await touch(page)
  await setTestActiveFaults(page, ['LIDAR_LOST'])
  await expect.poll(() => tones(page)).toBe('RR')
  await page.setViewportSize({ width: 960, height: 1280 })
  await run(page, 2000)
  await page.setViewportSize({ width: 1280, height: 720 })
  await run(page, 2000)
  expect(await tones(page)).toBe('RR')
  await setTestActiveFaults(page, [])
  await setTestEffect(page, guide('home_arrived'))
  await expect.poll(() => tones(page)).toBe('RRWw')
})

test('画面が切り替わっても鳴らし直さない', async ({ page }) => {
  await fakeDevice(page)
  await gotoScreen(page, 'S01', { mode: 'IDLE', tracker_enabled: true })
  await touch(page)
  await setTestActiveFaults(page, ['LIDAR_LOST'])
  await expect.poll(() => tones(page)).toBe('RR')
  await page.getByTestId('s01-open-settings').click()
  await expect(page.locator('#s50')).toBeVisible()
  await page.getByTestId('s50-back').click()
  await run(page, 3000)
  expect(await tones(page)).toBe('RR')
})

test('この端末で押した非常停止は鳴らさない（繰り返しも）。その後の故障は鳴る', async ({ page }) => {
  await openManual(page)
  // 非常停止が最初に触れる操作でもよい
  await page.locator('#estopBtn').click()
  await setTestState(page, { mode: 'ESTOP', state: 'NONE', estop_ui: true, estop_from_ui: true })
  await expect(page.locator('[data-key="estop_ui"]')).toBeVisible()
  await run(page, 25000)
  expect(await tones(page)).toBe('')
  expect(await vib(page)).toEqual([])
  await setTestActiveFaults(page, ['LIDAR_LOST'])
  await expect.poll(() => tones(page)).toBe('RR')
})

test('押した非常停止を解除して「確認」を待つ間も鳴らさない', async ({ page }) => {
  await openManual(page)
  await page.locator('#estopBtn').click()
  await setTestState(page, { mode: 'ESTOP', state: 'NONE', estop_ui: true, estop_from_ui: true })
  await page.locator('#releaseBtn').click()
  await setTestState(page, { estop_ui: false })
  await expect(page.locator('[data-key="estop_ui"]')).toBeVisible()
  await run(page, 25000)
  expect(await tones(page)).toBe('')
})

test('別の端末の画面の非常停止は鳴る', async ({ page }) => {
  await openManual(page)
  await touch(page)
  await setTestState(page, { mode: 'ESTOP', state: 'NONE', estop_ui: true, estop_from_ui: true })
  await expect.poll(() => tones(page)).toBe('RR')
  await run(page, 10000)
  expect(await tones(page)).toBe('RRRR')
})

test('機体の非常停止ボタンは 1 回鳴り、25 秒進めても増えない（D138）', async ({ page }) => {
  await openManual(page)
  await touch(page)
  await setTestState(page, { mode: 'ESTOP', state: 'NONE', estop_hw: true })
  await expect.poll(() => tones(page)).toBe('RR')
  await run(page, 25000)
  expect(await tones(page)).toBe('RR')
})

test('機体のボタンに故障が重なっていれば、故障の分は 10 秒ごとに繰り返す', async ({ page }) => {
  await openManual(page)
  await touch(page)
  await setTestState(page, { mode: 'ESTOP', state: 'NONE', estop_hw: true })
  await expect.poll(() => tones(page)).toBe('RR')
  await setTestActiveFaults(page, ['LIDAR_LOST'])
  await expect.poll(() => tones(page)).toBe('RRRR')
  await run(page, 10000)
  expect(await tones(page)).toBe('RRRRRR')
  await setTestActiveFaults(page, [])
  await run(page, 30000)
  expect(await tones(page)).toBe('RRRRRR')
})

test('この端末の「停止する」では鳴らない', async ({ page }) => {
  await stubTrigger(page, { 'ui.stop': { accepted: true } })
  await fakeDevice(page)
  await gotoScreenWithLimiter(page, 'S10', { ...MANUAL, mode: 'FOLLOW', state: 'RUN' }, PASS)
  await page.locator('#s10').getByRole('button', { name: '停止する' }).click()
  expect(await page.evaluate(() => window.__thTriggerCalls.map((c) => c.trigger))).toContain('ui.stop')
  await setTestState(page, { state: 'PAUSE' })
  await run(page, 15000)
  expect(await tones(page)).toBe('')
  expect(await vib(page)).toEqual([])
})

test('触れる前の赤は、触れた時点で残っていれば鳴る。黄と白は鳴らさない', async ({ page }) => {
  await openManual(page)
  await setTestActiveFaults(page, ['LIDAR_LOST'])
  await setTestEffect(page, guide('line_lost'))
  await setTestEffect(page, guide('home_arrived'))
  await expect(page.locator('[data-key="home_arrived"]')).toBeVisible()
  await run(page, 2000)
  expect(await tones(page)).toBe('')
  await touch(page)
  await expect.poll(() => tones(page)).toBe('RR')
  await run(page, 1000)
  expect(await tones(page)).toBe('RR')
})

test('触れる前に消えた赤は鳴らさない', async ({ page }) => {
  await openManual(page)
  await setTestActiveFaults(page, ['LIDAR_LOST'])
  await expect(page.locator('[data-key="LIDAR_LOST"]')).toBeVisible()
  await setTestActiveFaults(page, [])
  await touch(page)
  await run(page, 15000)
  expect(await tones(page)).toBe('')
})

async function openNotify(page) {
  await page.getByTestId('s01-open-settings').click()
  await page.getByTestId('s50-sec-notify').click()
}

test('「出さない」で鳴っている音・振動・繰り返しがすぐ止まる。「出す」に戻すと残る赤が鳴る', async ({ page }) => {
  await fakeDevice(page)
  await gotoScreen(page, 'S01', { mode: 'IDLE', tracker_enabled: true })
  await openNotify(page)
  await setTestActiveFaults(page, ['LIDAR_LOST'])
  await expect.poll(() => tones(page)).toBe('RR')
  await page.getByTestId('s50-voice-off').click()
  expect(await page.evaluate(() => window.__cancels)).toBe(2)
  expect((await vib(page)).at(-1)).toBe(0)
  const count = (await vib(page)).length
  await run(page, 30000)
  expect(await tones(page)).toBe('RR')
  expect(await vib(page)).toHaveLength(count)
  await page.getByTestId('s50-voice-on').click()
  await expect.poll(() => tones(page)).toBe('RRRR')
})

test('「出さない」は端末に残り、開き直しても鳴らず振動もしない', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('th.voiceMaster', '0'))
  await openManual(page)
  await touch(page)
  await setTestActiveFaults(page, ['LIDAR_LOST'])
  await expect(page.locator('[data-key="LIDAR_LOST"]')).toBeVisible()
  await run(page, 25000)
  expect(await tones(page)).toBe('')
  expect(await vib(page)).toEqual([])
})

test('「試しに鳴らす」は 赤 → 黄 → 白 の順。「出さない」では押せず理由を出す', async ({ page }) => {
  await fakeDevice(page)
  await gotoScreen(page, 'S01', { mode: 'IDLE', tracker_enabled: true })
  await openNotify(page)
  await page.getByTestId('s50-voice-test').click()
  await expect.poll(async () => { await run(page, 200); return tones(page) }).toBe('RRYWw')
  expect((await vib(page)).filter((v) => v !== 0)).toEqual([[250, 120, 250], [250], [140, 40, 140]])

  await page.getByTestId('s50-voice-off').click()
  const btn = page.getByTestId('s50-voice-test')
  await expect(btn).toHaveAttribute('aria-disabled', 'true')
  await btn.click({ force: true })
  await expect(page.getByTestId('s50-voice-test-reason')).toContainText('「出す」にすると鳴らせます')
  await run(page, 5000)
  expect(await tones(page)).toBe('RRYWw')
})

test('試しの途中で「出さない」にしたら、残りは鳴らさない', async ({ page }) => {
  await fakeDevice(page)
  await gotoScreen(page, 'S01', { mode: 'IDLE', tracker_enabled: true })
  await openNotify(page)
  await page.getByTestId('s50-voice-test').click()
  await expect.poll(async () => { await run(page, 50); return tones(page) }).toBe('RR')
  await page.getByTestId('s50-voice-off').click()
  await run(page, 5000)
  expect(await tones(page)).toBe('RR')
})

test('音を出せない端末では、その旨を出す', async ({ page }) => {
  await fakeDevice(page, { audio: false })
  await gotoScreen(page, 'S01', { mode: 'IDLE', tracker_enabled: true })
  await openNotify(page)
  await expect(page.getByTestId('s50-voice-unavailable')).toContainText('この端末では音を出せません')
  await expect(page.getByTestId('s50-voice-test')).toHaveAttribute('aria-disabled', 'true')
})

for (const vibrate of ['none', 'throw']) {
  test(`振動できない端末（${vibrate}）でも音は鳴り、画面は壊れない`, async ({ page }) => {
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await openManual(page, { device: { vibrate } })
    await touch(page)
    await setTestActiveFaults(page, ['LIDAR_LOST'])
    await expect.poll(() => tones(page)).toBe('RR')
    await run(page, 10000)
    expect(await tones(page)).toBe('RRRR')
    await expect(page.locator('[data-key="LIDAR_LOST"]')).toBeVisible()
    expect(errors).toEqual([])
  })
}

test('観客向けの画面では鳴らさない', async ({ page }) => {
  await fakeDevice(page)
  await page.addInitScript(() => {
    window.__thTestState = { mode: 'ESTOP', state: 'NONE', estop_hw: true }
    window.__thTestActiveFaults = { types: ['LIDAR_LOST'] }
  })
  await page.goto('/?view=audience')
  await page.mouse.click(5, 5)
  await run(page, 15000)
  expect(await tones(page)).toBe('')
  expect(await vib(page)).toEqual([])
})
