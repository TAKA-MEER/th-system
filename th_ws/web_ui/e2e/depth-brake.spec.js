// e2e/depth-brake.spec.js — カメラだけが見つけた障害物（/depth_camera/brake）を帯に出す（DC-5）。
// 本番の経路: rosbridge の購読 → useDepthBrake → AppShell → 帯。
import { test, expect } from '@playwright/test'

const MANUAL = { mode: 'MANUAL', state: 'RUN', zone: 'OUT', speed_limit: 'v_max', auto_brake: true, since: { sec: 0, nanosec: 0 } }

test('届いている間だけ帯に出し、途絶えたら消す', async ({ page }) => {
  const subscribed = []
  let brake = null
  await page.routeWebSocket(/:9090/, (ws) => {
    const send = (topic, msg) => ws.send(JSON.stringify({ op: 'publish', topic, msg }))
    let timer = null
    ws.onMessage((raw) => {
      const m = JSON.parse(raw)
      if (m.op !== 'subscribe') return
      subscribed.push([m.topic, m.type])
      if (m.topic !== '/depth_camera/brake' || timer) return
      timer = setInterval(() => {
        send('/system/state', MANUAL)
        if (brake) send('/depth_camera/brake', { data: JSON.stringify(brake) })
      }, 200)
    })
    ws.onClose(() => clearInterval(timer))
  })
  await page.goto('/')
  const it = page.locator('[data-testid="band-item"][data-key="camera_obstacle"]')
  await expect.poll(() => subscribed).toContainEqual(['/depth_camera/brake', 'std_msgs/String'])
  await expect(it).toHaveCount(0)
  brake = { state: 'SLOW', direction: 'forward', camera_ok: true }
  await expect(it).toContainText('カメラが前に障害物を見つけました')
  await expect(it).toContainText('自動では止まりません')
  for (const [width, height, name] of [[1280, 720, 'landscape'], [960, 1280, 'portrait']]) {
    await page.setViewportSize({ width, height })
    await expect(it).toBeVisible()
    const fit = await it.locator('.bi-name').evaluate((e) => e.scrollWidth <= e.clientWidth + 1)
    expect(fit, `${name}: 名前が切れた`).toBe(true)
    await page.screenshot({ path: `test-results/depth-brake/${name}.png` })
  }
  brake = null
  await expect(it).toHaveCount(0, { timeout: 4000 })
})
