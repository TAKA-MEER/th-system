// e2e/follow-hold.spec.js — 追従が物で止まった理由（/follow/hold）を帯と札に出す
// （Spec-webui.md §1.0・§1.0.1。D147）。本物の AppShell に、5 Hz の受信を真似て流す。
import { test, expect } from '@playwright/test'
import { gotoScreenWithLimiter, setTestState } from './helpers.js'

const PASS = { alive: true, action: 'PASS', nearest_obstacle_m: 5.0, source_class: 'AUTO', applied_limit_mps: 1.0, approach_warning: false }
const STOP = { ...PASS, action: 'STOP', nearest_obstacle_m: 0.4, applied_limit_mps: 0 }
const MOVING = { zone: 'OUT', speed_limit: 'v_max', auto_brake: true }
const FOLLOW = { mode: 'FOLLOW', state: 'RUN', ...MOVING }
const TEACH = { mode: 'TEACH_FOLLOW', state: 'REC', ...MOVING }

const pill = (page) => page.locator('#modePill')
const band = (page) => page.locator('[data-testid="band-item"][data-key="obstacle"]')

// 5 Hz で同じ知らせを流し続ける（reason=null で流すのをやめる）
async function publish(page, reason) {
  await page.evaluate((r) => {
    clearInterval(window.__holdTimer)
    if (r === null) return
    const send = () => window.__thSetTestFollowHold?.({
      header: { stamp: { sec: 1, nanosec: 0 }, frame_id: 'base_link' },
      reason: r, points: r === 'obstacle' ? [{ x: 1, y: 0, z: 0 }] : [],
    })
    send()
    window.__holdTimer = setInterval(send, 200)
  }, reason)
}

// 本文の枠の位置（帯が出ても動かないこと）
const bodyBoxes = (page) => page.evaluate(() => ['#hdr', '#body'].map((s) => {
  const r = document.querySelector(s).getBoundingClientRect()
  return [r.x, r.y, r.width, r.height]
}))

for (const size of [{ name: '横長', width: 1280, height: 720 }, { name: '縦長', width: 960, height: 1280 }]) {
  test(`追従の停止理由を帯と札に出す（${size.name}）`, async ({ page }) => {
    await page.setViewportSize({ width: size.width, height: size.height })
    await gotoScreenWithLimiter(page, 'S10', FOLLOW, PASS)
    await expect(pill(page)).toHaveText('走行中')
    await expect(band(page)).toHaveCount(0)
    const before = await bodyBoxes(page)

    // obstacle: 帯と札が出る。流れている間は途絶にならない
    await publish(page, 'obstacle')
    await expect(band(page)).toContainText('前に障害物があります')
    await expect(pill(page)).toHaveText('障害物待ち')
    await page.waitForTimeout(1500)
    await expect(band(page)).toBeVisible()
    await expect(pill(page)).toHaveText('障害物待ち')
    expect(await bodyBoxes(page)).toEqual(before)

    // 空にする → 消える
    await publish(page, '')
    await expect(band(page)).toHaveCount(0, { timeout: 1000 })
    await expect(pill(page)).toHaveText('走行中', { timeout: 1500 })

    // 届かなくなる → 約 1 秒で消える（すぐには消えない）
    await publish(page, 'obstacle')
    await expect(band(page)).toBeVisible()
    await publish(page, null)
    await page.waitForTimeout(500)
    await expect(band(page)).toBeVisible()
    await expect(band(page)).toHaveCount(0, { timeout: 1500 })
    await expect(pill(page)).toHaveText('走行中', { timeout: 1500 })

    // person_close: 安全装置が STOP でも障害物と書かない。残っていた文も消える
    await page.evaluate((v) => window.__thSetTestLimiterStatus(v), STOP)
    await expect(band(page)).toBeVisible()
    await publish(page, 'person_close')
    await expect(band(page)).toHaveCount(0, { timeout: 1000 })
    await expect(pill(page)).toHaveText('走行中')
    await page.evaluate((v) => window.__thSetTestLimiterStatus(v), PASS)
    await page.waitForTimeout(400)
    await expect(band(page)).toHaveCount(0)
    // 理由が空に戻っても、前の障害物の文（5 秒の保ち）は戻らない
    await publish(page, '')
    await page.waitForTimeout(200)
    expect(await band(page).count()).toBe(0)

    // モードが変わったら、途絶を待たずに捨てる
    await publish(page, 'obstacle')
    await expect(band(page)).toBeVisible()
    await publish(page, null)
    await setTestState(page, TEACH)
    await expect(band(page)).toHaveCount(0, { timeout: 400 })

    // 教示（追従）: 帯だけ。札は「経路を作成中」のまま
    await expect(pill(page)).toHaveText('経路を作成中')
    await publish(page, 'obstacle')
    await expect(band(page)).toContainText('前に障害物があります')
    await expect(pill(page)).toHaveText('経路を作成中')
    expect(await bodyBoxes(page)).toEqual(before)

    // モードが変われば残さない（追従以外では出さない）
    await publish(page, null)
    await setTestState(page, { mode: 'MANUAL', state: 'RUN' })
    await expect(band(page)).toHaveCount(0, { timeout: 500 })
    await expect(pill(page)).toHaveText('走行中')
  })
}

// TEST_MODE の種を使わない本番の経路: rosbridge の購読（トピック名・型）から帯まで。
test('rosbridge の /follow/hold を購読して帯と札に出す', async ({ page }) => {
  const subscribed = []
  await page.routeWebSocket(/:9090/, (ws) => {
    const send = (topic, msg) => ws.send(JSON.stringify({ op: 'publish', topic, msg }))
    let timer = null
    ws.onMessage((raw) => {
      const m = JSON.parse(raw)
      if (m.op !== 'subscribe') return
      subscribed.push([m.topic, m.type])
      if (m.topic !== '/follow/hold' || timer) return
      timer = setInterval(() => {
        send('/system/state', { ...FOLLOW, since: { sec: 0, nanosec: 0 } })
        send('/follow/hold', { header: { stamp: { sec: 1, nanosec: 0 }, frame_id: 'base_link' }, reason: 'obstacle', points: [] })
      }, 200)
    })
    ws.onClose(() => clearInterval(timer))
  })
  await page.goto('/')
  await expect(band(page)).toContainText('前に障害物があります')
  await expect(pill(page)).toHaveText('障害物待ち')
  expect(subscribed).toContainEqual(['/follow/hold', 'th_system_msgs/FollowHold'])
})
