// S-00 の有線表示（F-69。Spec-webui §3.1・Spec.md §6.1.1）。
// pc_link.medium === 'wired' のとき PC→ラズパイ側の線が AP を通らない
// 「有線」の線になり、AP→カメラの線は残る。無線・不明のときは今までどおり。
import { test, expect } from '@playwright/test'

async function gotoS00(page, link) {
  await page.addInitScript(({ l }) => {
    window.__thTestState = { mode: 'INIT' }
    window.__thTestScreen = 'S00'
    if (l) window.__thTestLinkStatus = l
  }, { l: link })
  await page.goto('/')
}

const ITEMS = {
  esp32_feedback: { ok: true, age_ms: 80, ignored: false, excluded: false },
  esp32_loopback: { ok: true, age_ms: 90, ignored: false, excluded: false },
  lidar: { ok: true, age_ms: 100, points: 720, expected_points: 720, ignored: false, excluded: false },
  nodes: { ok: true, missing: [], ignored: false, excluded: false },
}
const base = { items: ITEMS, timeout_ms: 3000, estop_hw: { seen: true, pressed: false } }

test('有線のときは AP を通らない線と「有線」ラベルが出て、AP→カメラは残る', async ({ page }) => {
  await gotoS00(page, { ...base, pc_link: { medium: 'wired', iface: 'br0' } })
  await expect(page.getByTestId('s00-wired-label')).toContainText('有線')
  // PC→AP の線は無い（AP を通らない）
  await expect(page.getByTestId('s00-edge-ap')).toHaveCount(0)
  // AP→カメラの線は残る
  await expect(page.getByTestId('s00-edge-cam')).toHaveCount(1)
  await expect(page.getByTestId('s00-edge-cam')).toHaveAttribute('data-dead', 'false')
  // LiDAR・ESP32 への線は有線側に出る（つながっていれば緑＝dead でない）
  await expect(page.getByTestId('s00-edge-lidar')).toHaveAttribute('data-dead', 'false')
  await expect(page.getByTestId('s00-edge-esp')).toHaveAttribute('data-dead', 'false')
})

test('無線のときは有線の線・ラベルが出ず、今までどおり PC→AP の線が出る', async ({ page }) => {
  await gotoS00(page, { ...base, pc_link: { medium: 'wireless', iface: 'wlan0' } })
  await expect(page.getByTestId('s00-wired-label')).toHaveCount(0)
  await expect(page.getByTestId('s00-edge-ap')).toHaveCount(1)
  await expect(page.getByTestId('s00-edge-cam')).toHaveCount(1)
})

test('pc_link が無い（古い機体側）ときも無線と同じ図になる', async ({ page }) => {
  await gotoS00(page, base)
  await expect(page.getByTestId('s00-wired-label')).toHaveCount(0)
  await expect(page.getByTestId('s00-edge-ap')).toHaveCount(1)
})
