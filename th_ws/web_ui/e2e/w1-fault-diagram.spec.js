// D123（後半）: 異常の窓（W-1）に同時の異常を全部出し、装置の切断ならつながりの図を入れる。
import { test, expect } from '@playwright/test'
import { gotoWithState, setTestState, setTestFault, setTestActiveFaults } from './helpers.js'

const PAUSE = { mode: 'MANUAL', state: 'PAUSE', pause_reason: 'fault' }
const win = (page) => page.locator('.win.fault.show')
const node = (page, k) => page.getByTestId(`w1-node-${k}`)
const edge = (page, k) => page.getByTestId(`w1-edge-${k}`)

async function open(page, types, state = PAUSE) {
  await gotoWithState(page, state)
  await setTestActiveFaults(page, types)
  await setTestFault(page, { active: true, fault_type: types[types.length - 1], severity: 'RECOVERABLE' })
}

// 図の状態をまとめて読む: { 節点: [m, strong] }, { 線: dead }
async function expectDiagram(page, { ng = [], strong }) {
  for (const k of ['pc', 'ap', 'lidar', 'esp']) {
    await expect(node(page, k)).toHaveAttribute('data-m', ng.includes(k) ? 'ng' : 'ok')
    if (k === strong) await expect(node(page, k)).toHaveAttribute('data-strong', 'true')
    else await expect(node(page, k)).not.toHaveAttribute('data-strong', 'true')
    if (k !== 'pc') await expect(edge(page, k)).toHaveAttribute('data-dead', ng.includes(k) ? 'true' : 'false')
  }
}

test('LiDAR だけ: 題は LiDAR 切断、LiDAR だけを強め、生きている線は実線', async ({ page }) => {
  await open(page, ['LIDAR_LOST'])
  await expect(page.getByTestId('w1-title')).toHaveText('×LiDAR 切断')
  await expect(page.getByTestId('w1-action')).toHaveText('LiDARの電源とケーブル接続を確認してください')
  await expectDiagram(page, { ng: ['lidar'], strong: 'lidar' })
  await expect(node(page, 'lidar')).toContainText('まずここを確かめる')
  await expect(node(page, 'ap')).not.toContainText('まずここを確かめる')
  await expect(page.getByTestId('w1-sub')).toHaveCount(0)
  await expect(page.getByTestId('w1-other')).toHaveCount(0)
})

test('走行制御MCU だけ: MCU だけを強める', async ({ page }) => {
  await open(page, ['ESP32_DISCONNECTED'])
  await expectDiagram(page, { ng: ['esp'], strong: 'esp' })
})

test('両方: 通信装置を強め、「切れています」と両方の名前。全部の線が点線', async ({ page }) => {
  await open(page, ['ESP32_DISCONNECTED', 'LIDAR_LOST'])
  await expect(page.getByTestId('w1-title')).toHaveText('×機体の通信装置から先が切れています')
  await expect(page.getByTestId('w1-sub')).toHaveText('LiDAR と走行制御MCU が、両方切れました')
  await expectDiagram(page, { ng: ['ap', 'lidar', 'esp'], strong: 'ap' })
  await expect(node(page, 'ap')).toContainText('まずここを確かめる')
  await expect(page.getByTestId('w1-confirm')).toHaveCount(0)
})

test('片方ずつ切れて、片方だけ直る間、窓は閉じず中身だけ変わる', async ({ page }) => {
  await open(page, ['LIDAR_LOST'])
  await expectDiagram(page, { ng: ['lidar'], strong: 'lidar' })
  await setTestActiveFaults(page, ['ESP32_DISCONNECTED', 'LIDAR_LOST'])
  await setTestFault(page, { active: true, fault_type: 'ESP32_DISCONNECTED' })
  await expectDiagram(page, { ng: ['ap', 'lidar', 'esp'], strong: 'ap' })
  // LiDAR だけ直る: 機体は残りがある間 active=true のまま、残った方を出し直す（SG-A8）
  await setTestActiveFaults(page, ['ESP32_DISCONNECTED'])
  await setTestFault(page, { active: true, fault_type: 'ESP32_DISCONNECTED' })
  await expect(win(page)).toBeVisible()
  await expect(page.getByTestId('w1-title')).toHaveText('×走行制御MCU 切断')
  await expectDiagram(page, { ng: ['esp'], strong: 'esp' })
  await expect(page.getByTestId('w1-confirm')).toHaveCount(0)
})

test('全部解消したら「解消した」に変わり、図は消えて「確認」で閉じる', async ({ page }) => {
  await open(page, ['ESP32_DISCONNECTED', 'LIDAR_LOST'])
  await setTestActiveFaults(page, [])
  await setTestFault(page, { active: false })
  await expect(page.getByTestId('w1-title')).toHaveText('異常が解消しました')
  await expect(page.getByTestId('w1-diagram')).toHaveCount(0)
  await page.getByTestId('w1-confirm').click()
  await expect(win(page)).toHaveCount(0)
})

test('切断＋ほかの異常: 図の下に名前と対処を 1 行ずつ（両方切れたときも）', async ({ page }) => {
  await open(page, ['LIDAR_LOST', 'MUX_DEAD'])
  await expectDiagram(page, { ng: ['lidar'], strong: 'lidar' })
  await expect(page.getByTestId('w1-other')).toHaveCount(1)
  await expect(page.getByTestId('w1-other')).toContainText('：')
  await setTestActiveFaults(page, ['ESP32_DISCONNECTED', 'LIDAR_LOST', 'MUX_DEAD'])
  await expect(page.getByTestId('w1-title')).toHaveText('×機体の通信装置から先が切れています')
  await expect(page.getByTestId('w1-other')).toHaveCount(1)
})

test('装置の切断でない異常が 2 件: 図は出さず、1 件目の対処と 2 件目の行', async ({ page }) => {
  await open(page, ['DRIVE_RUNAWAY', 'LOCALIZATION_LOST'])
  await expect(page.getByTestId('w1-diagram')).toHaveCount(0)
  await expect(page.getByTestId('w1-other')).toHaveCount(1)
  await expect(page.getByTestId('w1-action')).toHaveCount(1)
})

test('重大フォルトの非常停止: 故障の名前と対処。切断があれば図とほかの行を足す', async ({ page }) => {
  const state = { mode: 'ESTOP', state: 'NONE', prev_mode: 'MANUAL' }
  await gotoWithState(page, state)
  await setTestFault(page, { active: true, fault_type: 'DRIVE_RUNAWAY', severity: 'CRITICAL' })
  await expect(page.getByTestId('w1-title')).toHaveText('非常停止')
  await expect(page.getByTestId('w1-cause')).toContainText('駆動の暴走')
  await expect(page.getByTestId('w1-action')).toHaveCount(1)
  await expect(page.getByTestId('w1-diagram')).toHaveCount(0)
  await setTestActiveFaults(page, ['DRIVE_RUNAWAY', 'ESP32_DISCONNECTED', 'LIDAR_LOST'])
  await expectDiagram(page, { ng: ['ap', 'lidar', 'esp'], strong: 'ap' })
  await expect(page.getByTestId('w1-other')).toContainText('駆動の暴走')
})

test('端末離脱の一時停止の窓には図も行も出さない', async ({ page }) => {
  await open(page, ['LIDAR_LOST'], { mode: 'MANUAL', state: 'PAUSE', pause_reason: 'presence_lost' })
  await expect(win(page)).toBeVisible()
  await expect(page.getByTestId('w1-diagram')).toHaveCount(0)
})

const SIZES = [['横長', 1280, 720], ['縦長', 800, 1280]]
for (const [label, w, h] of SIZES) {
  for (const font of ['normal', 'xlarge']) {
    test(`${label}・文字 ${font}: 図とほかの行が入っても非常停止が押せ、図の字は 15px 以上`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h })
      await page.addInitScript((f) => localStorage.setItem('th.fontScale', f), font)
      await open(page, ['ESP32_DISCONNECTED', 'LIDAR_LOST', 'MUX_DEAD'])
      await expect(win(page)).toBeVisible()
      const box = await win(page).boundingBox()
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(w)
      expect(box.y + box.height).toBeLessThanOrEqual(h)
      // 本文が横にはみ出さない
      expect(await win(page).locator('.bodyw').evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0)
      // 図の字（画面上の px）
      const sizes = await page.getByTestId('w1-diag').evaluate((svg) => {
        const k = svg.getScreenCTM().a
        return [...svg.querySelectorAll('text')].filter((t) => t.textContent.length > 1)
          .map((t) => Number(t.getAttribute('font-size')) * k)
      })
      // 画面全体の縮尺（縦長 800px 幅は 0.83 倍）を掛ける前の論理 px で 15 以上
      const stage = await page.locator('#app').evaluate((e) => e.getBoundingClientRect().width / e.offsetWidth)
      expect(Math.min(...sizes) / stage).toBeGreaterThanOrEqual(15)
      // 非常停止ボタンは窓に覆われない
      await page.locator('#estopBtn').click({ trial: true })
    })
  }
}

test('解消後の「確認」は図が出たあとも押せる（解除の帯や非常停止に隠れない）', async ({ page }) => {
  await open(page, ['LIDAR_LOST'])
  await setTestActiveFaults(page, [])
  await setTestFault(page, { active: false })
  await page.getByTestId('w1-confirm').click()
  await expect(win(page)).toHaveCount(0)
})
