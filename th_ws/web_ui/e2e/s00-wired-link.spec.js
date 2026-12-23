// S-00 の有線表示（F-69 差し戻し。Spec-webui §3.1・Spec.md §6.1.1）。
// 線の組みは無線と同じ。PC→ラズパイ箱の線（s00-edge-ap）だけ二重線＋data-wired="true" になり、
// 線の中ほどの上に「有線（LAN ケーブル）」のラベル、箱の名前は「ラズパイ（Wi-Fi AP）」になる。
// 無線・不明（欄なし）のときは今までどおり（data-wired なし・ラベルなし・箱の名前は従来どおり）。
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

test('有線のときは PC→ラズパイの線が二重線（data-wired）になりラベルと箱の名前が出る', async ({ page }) => {
  await gotoS00(page, { ...base, pc_link: { medium: 'wired', iface: 'br0' } })
  const edgeAp = page.getByTestId('s00-edge-ap')
  await expect(edgeAp).toHaveCount(1)
  await expect(edgeAp).toHaveAttribute('data-wired', 'true')
  await expect(edgeAp).toHaveAttribute('data-dead', 'false')
  // 二重線: 太い線の上に背景色の細い線が重なっている
  await expect(edgeAp.locator('line')).toHaveCount(2)
  await expect(page.getByTestId('s00-wired-label')).toContainText('有線（LAN ケーブル）')
  await expect(page.getByTestId('s00-node-ap')).toContainText('機体の通信装置')
  await expect(page.getByTestId('s00-node-ap')).not.toContainText('ラズパイ')
  await expect(page.getByTestId('s00-node-ap')).not.toContainText('Wi-Fi')
  // 線の組みは無線と同じ: AP→カメラ・LiDAR・ESP32 の線も出る
  await expect(page.getByTestId('s00-edge-cam')).toHaveAttribute('data-dead', 'false')
  await expect(page.getByTestId('s00-edge-lidar')).toHaveAttribute('data-dead', 'false')
  await expect(page.getByTestId('s00-edge-esp')).toHaveAttribute('data-dead', 'false')
})

test('無線のときは data-wired が無く、ラベルなし、箱の名前は今までどおり', async ({ page }) => {
  await gotoS00(page, { ...base, pc_link: { medium: 'wireless', iface: 'wlan0' } })
  const edgeAp = page.getByTestId('s00-edge-ap')
  await expect(edgeAp).toHaveCount(1)
  await expect(edgeAp).not.toHaveAttribute('data-wired', 'true')
  await expect(page.getByTestId('s00-wired-label')).toHaveCount(0)
  await expect(page.getByTestId('s00-node-ap')).toContainText('機体の通信装置')
  await expect(page.getByTestId('s00-node-ap')).not.toContainText('Wi-Fi')
  await expect(page.getByTestId('s00-node-ap')).not.toContainText('ラズパイ')
})

test('pc_link が無い（古い機体側）ときも無線と同じ図になる', async ({ page }) => {
  await gotoS00(page, base)
  await expect(page.getByTestId('s00-edge-ap')).toHaveCount(1)
  await expect(page.getByTestId('s00-edge-ap')).not.toHaveAttribute('data-wired', 'true')
  await expect(page.getByTestId('s00-wired-label')).toHaveCount(0)
  await expect(page.getByTestId('s00-node-ap')).toContainText('機体の通信装置')
})
