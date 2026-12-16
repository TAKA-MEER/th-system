// S-00 の AP 断（#36。Spec-ops §2.1）。機体側の pc_link.up が false のとき、
// 画面が rosbridge につながっていても AP を × にし、PC→AP の線を灰の点線にし、
// 対処の 1 行は AP のものを先に出す。null・欄なしは今までどおり。
// AP は必須 3 者に数えないので「メインメニューへ」の可否は変わらない。
import { test, expect } from '@playwright/test'

async function gotoS00(page, link, mode = 'INIT') {
  await page.addInitScript(({ l, m }) => {
    window.__thTestState = { mode: m }
    window.__thTestScreen = 'S00'
    if (l) window.__thTestLinkStatus = l
  }, { l: link, m: mode })
  await page.goto('/')
}

const OK_ITEMS = {
  esp32_feedback: { ok: true, age_ms: 80, ignored: false, excluded: false },
  esp32_loopback: { ok: true, age_ms: 90, ignored: false, excluded: false },
  lidar: { ok: true, age_ms: 100, points: 720, expected_points: 720, ignored: false, excluded: false },
  nodes: { ok: true, missing: [], ignored: false, excluded: false },
}
// AP が切れると LiDAR・ESP32 の受信も途絶える
const NG_ITEMS = {
  esp32_feedback: { ok: false, age_ms: 9000, ignored: false, excluded: false },
  esp32_loopback: { ok: false, age_ms: 9000, ignored: false, excluded: false },
  lidar: { ok: false, age_ms: 9000, points: 720, expected_points: 720, ignored: false, excluded: false },
  nodes: { ok: true, missing: [], ignored: false, excluded: false },
}
const mk = (items, pc_link) => ({ items, timeout_ms: 3000, estop_hw: { seen: true, pressed: false }, ...(pc_link ? { pc_link } : {}) })

test('up=false: AP が ×・PC→AP の線が灰の点線・対処の 1 行は AP のものが先', async ({ page }) => {
  await gotoS00(page, mk(NG_ITEMS, { medium: null, iface: null, up: false }))
  await expect(page.getByTestId('s00-node-ap')).toHaveAttribute('data-m', 'ng')
  await expect(page.getByTestId('s00-node-lidar')).toHaveAttribute('data-m', 'ng')
  await expect(page.getByTestId('s00-node-esp')).toHaveAttribute('data-m', 'ng')
  await expect(page.getByTestId('s00-edge-ap')).toHaveAttribute('data-dead', 'true')
  // LiDAR・ESP32 も × だが、対処は AP のものを出す
  await expect(page.getByTestId('s00-fix')).toContainText('Wi-Fi AP につながっていません')
  await expect(page.getByTestId('s00-fix')).not.toContainText('LiDAR')
})

test('up=false でも機器がそろっていれば AP だけ ×・対処は AP', async ({ page }) => {
  await gotoS00(page, mk(OK_ITEMS, { medium: null, iface: null, up: false }))
  await expect(page.getByTestId('s00-node-ap')).toHaveAttribute('data-m', 'ng')
  await expect(page.getByTestId('s00-node-pc')).toHaveAttribute('data-m', 'ok')
  await expect(page.getByTestId('s00-fix')).toContainText('Wi-Fi AP につながっていません')
})

test('up=true・null・欄なしは今までどおり AP ✓', async ({ page }) => {
  for (const pc_link of [{ medium: 'wired', iface: 'br0', up: true }, { medium: null, iface: null, up: null }, { medium: 'wireless', iface: 'wlan0' }, null]) {
    await gotoS00(page, mk(OK_ITEMS, pc_link))
    await expect(page.getByTestId('s00-node-ap')).toHaveAttribute('data-m', 'ok')
    await expect(page.getByTestId('s00-edge-ap')).toHaveAttribute('data-dead', 'false')
    await expect(page.getByTestId('s00-fix')).toHaveCount(0)
  }
})

test('null のときは LiDAR だけ × なら従来どおり LiDAR の対処', async ({ page }) => {
  const items = { ...OK_ITEMS, lidar: { ...OK_ITEMS.lidar, ok: false } }
  await gotoS00(page, mk(items, { medium: null, iface: null, up: null }))
  await expect(page.getByTestId('s00-node-ap')).toHaveAttribute('data-m', 'ok')
  await expect(page.getByTestId('s00-fix')).not.toContainText('Wi-Fi AP につながっていません')
  await expect(page.getByTestId('s00-fix')).toBeVisible()
})

test('「メインメニューへ」の可否は AP の状態で変わらない', async ({ page }) => {
  await gotoS00(page, mk(OK_ITEMS, { medium: null, iface: null, up: false }), 'IDLE')
  await expect(page.getByTestId('s00-advance')).toBeEnabled()
  await gotoS00(page, mk(OK_ITEMS, { medium: 'wired', iface: 'br0', up: true }), 'IDLE')
  await expect(page.getByTestId('s00-advance')).toBeEnabled()
  await gotoS00(page, mk(OK_ITEMS, { medium: null, iface: null, up: false }), 'INIT')
  await expect(page.getByTestId('s00-advance')).toBeDisabled()
})
