// D163・D164: 設定（S-50）の開き方と「変えた理由」（Spec-webui.md §3.15）。
// D163: メインメニューからはいつも「速さとブレーキ」から始め、「開発モード」から
// 始めるのは S-00 の「開発モードの設定」から開いたときだけ。
// D164: 理由は選択肢のボタン（aria-pressed）。「ほか」のときだけ文字の欄。
// 偽の rosbridge（実機の /params/set 経路）に届いた reason を比べる。
import { test, expect } from '@playwright/test'
import { gotoScreen, gotoReopen } from './helpers.js'

const IDLE = { mode: 'IDLE', state: 'NONE', tracker_enabled: true }

const EFFECTIVE = {
  speed_preset_low: 0.27,
  speed_preset_mid: 0.55,
  speed_preset_high: 1.0,
  auto_brake_default_outdoor: 'on',
  auto_brake_default_indoor: 'on',
  camera_ui_url: 'http://192.168.5.129/',
  v_jog_max: 1.0,
  v_max: 0.8,
}

// 偽の rosbridge。実機と同じ経路（TEST_MODE を使わない）で S-50 を開く。
// /params/set に届いた中身（values・set_by・reason）を setCalls にためる。
async function openWithFakeRosbridge(page, { setOk = () => true } = {}) {
  const setCalls = []
  const state = { ...IDLE, since: { sec: 0, nanosec: 0 } }
  await page.routeWebSocket(/:9090/, (ws) => {
    const send = (msg) => ws.send(JSON.stringify(msg))
    let timer = null
    ws.onMessage((raw) => {
      const m = JSON.parse(raw)
      if (m.op === 'subscribe') {
        if (!timer) {
          timer = setInterval(() => {
            send({ op: 'publish', topic: '/system/state', msg: state })
          }, 100)
        }
        return
      }
      if (m.op !== 'call_service') return
      const reply = (values) => send({
        op: 'service_response', id: m.id, service: m.service, values, result: true,
      })
      if (m.service === '/params/get') {
        reply({
          json: JSON.stringify({
            effective: EFFECTIVE, pending: {}, origins: {}, restart_required: false,
          }),
        })
      } else if (m.service === '/params/set') {
        const body = JSON.parse(m.args.json)
        setCalls.push(body)
        const ok = setOk(body, setCalls.length)
        reply({ success: ok, message: ok ? 'OK' : '拒否された' })
      } else if (m.service === '/lidar_filter/get_parameters') {
        reply({ values: [{ type: 8, double_array_value: [] }] })
      } else if (m.service === '/slam_toolbox/get_parameters') {
        const names = m.args.names ?? []
        reply({ values: names.map(() => ({ type: 3, double_value: 0.1 })) })
      } else {
        reply({ success: true, message: 'OK' })
      }
    })
    ws.onClose(() => clearInterval(timer))
  })
  await page.goto('/')
  await expect(page.locator('#s01')).toBeVisible()
  await page.getByTestId('s01-open-settings').click()
  await expect(page.locator('#s50')).toBeVisible()
  await expect(page.getByLabel(/中速/)).toHaveValue('0.55')
  return setCalls
}

test('D163: 読み直してからメニューの設定を開くと速さとブレーキ', async ({ page }) => {
  await gotoReopen(page, IDLE)
  await expect(page.locator('#s01')).toBeVisible()
  await page.getByTestId('s01-open-settings').click()
  await expect(page.locator('#s50')).toBeVisible()
  await expect(page.getByTestId('s50-save-run')).toBeVisible()
  await expect(page.getByTestId('s50-dev-toggle')).toHaveCount(0)
})

test('D163: S-00 から開くと開発モード、戻ると S-00、そのあとメニューからは速さとブレーキ', async ({ page }) => {
  await gotoScreen(page, 'S00', IDLE)
  await page.getByTestId('s00-open-dev').click()
  await expect(page.locator('#s50')).toBeVisible()
  await expect(page.getByTestId('s50-dev-toggle')).toBeVisible()
  await expect(page.getByTestId('s50-save-run')).toHaveCount(0)

  await page.getByTestId('s50-back').click()
  await expect(page.locator('#s50')).toHaveCount(0)
  await expect(page.locator('#s00')).toBeVisible()

  await page.getByTestId('s00-advance').click()
  await expect(page.locator('#s01')).toBeVisible()
  await page.getByTestId('s01-open-settings').click()
  await expect(page.locator('#s50')).toBeVisible()
  await expect(page.getByTestId('s50-save-run')).toBeVisible()
  await expect(page.getByTestId('s50-dev-toggle')).toHaveCount(0)
})

test('D164: 選択肢は aria-pressed のボタン、同じものを再度押すと外れ、ほかのときだけ文字欄', async ({ page }) => {
  await openWithFakeRosbridge(page)
  const slow = page.getByTestId('s50-run-reason-slow')
  const other = page.getByTestId('s50-run-reason-other')
  const otherInput = page.getByTestId('s50-run-reason-other-input')

  await expect(slow).toHaveJSProperty('tagName', 'BUTTON')
  await expect(slow).toHaveAttribute('aria-pressed', 'false')
  await expect(page.locator('.s50-reasons button')).toHaveCount(6)
  await expect(otherInput).toHaveCount(0)

  await slow.click()
  await expect(slow).toHaveAttribute('aria-pressed', 'true')
  await expect(other).toHaveAttribute('aria-pressed', 'false')
  await expect(slow).toHaveClass(/on/)

  // 別の選択肢を押すと選び直し
  await other.click()
  await expect(slow).toHaveAttribute('aria-pressed', 'false')
  await expect(other).toHaveAttribute('aria-pressed', 'true')
  await expect(otherInput).toBeVisible()

  // 同じものをもう一度押すと外れ、文字欄も消える
  await other.click()
  await expect(other).toHaveAttribute('aria-pressed', 'false')
  await expect(otherInput).toHaveCount(0)
})

test('D164: 理由の 4 通りが偽 rosbridge に届き、保存が済んだら選択を外す', async ({ page }) => {
  const setCalls = await openWithFakeRosbridge(page)

  // 選ばない →「選択なし」
  await page.getByLabel(/中速/).fill('0.6')
  await page.getByLabel(/中速/).press('Tab')
  await page.getByTestId('s50-save-run').click()
  await expect.poll(() => setCalls.length).toBe(1)
  expect(setCalls[0]).toEqual({
    values: { speed_preset_mid: 0.6 }, set_by: 'web_ui', reason: '選択なし',
  })

  // 選択肢の語そのまま
  await page.getByLabel(/中速/).fill('0.62')
  await page.getByLabel(/中速/).press('Tab')
  await page.getByTestId('s50-run-reason-fast').click()
  await page.getByTestId('s50-save-run').click()
  await expect.poll(() => setCalls.length).toBe(2)
  expect(setCalls[1]).toEqual({
    values: { speed_preset_mid: 0.62 }, set_by: 'web_ui', reason: '速すぎた',
  })
  await expect(page.getByTestId('s50-run-reason-fast')).toHaveAttribute('aria-pressed', 'false')

  // ほか＋文字 →「ほか: <文字>」。保存後は選択も文字も消える
  await page.getByLabel(/中速/).fill('0.64')
  await page.getByLabel(/中速/).press('Tab')
  await page.getByTestId('s50-run-reason-other').click()
  await page.getByTestId('s50-run-reason-other-input').fill('現場の都合')
  await page.getByTestId('s50-save-run').click()
  await expect.poll(() => setCalls.length).toBe(3)
  expect(setCalls[2]).toEqual({
    values: { speed_preset_mid: 0.64 }, set_by: 'web_ui', reason: 'ほか: 現場の都合',
  })
  await expect(page.getByTestId('s50-run-reason-other')).toHaveAttribute('aria-pressed', 'false')
  await expect(page.getByTestId('s50-run-reason-other-input')).toHaveCount(0)

  // ほか＋空 →「ほか」（空の文字を送らない）
  await page.getByLabel(/中速/).fill('0.66')
  await page.getByLabel(/中速/).press('Tab')
  await page.getByTestId('s50-run-reason-other').click()
  await page.getByTestId('s50-save-run').click()
  await expect.poll(() => setCalls.length).toBe(4)
  expect(setCalls[3]).toEqual({
    values: { speed_preset_mid: 0.66 }, set_by: 'web_ui', reason: 'ほか',
  })
})

test('D164: 速さとブレーキを同時に変えると両方に同じ理由が付く', async ({ page }) => {
  const setCalls = await openWithFakeRosbridge(page)
  await page.getByLabel(/中速/).fill('0.6')
  await page.getByLabel(/中速/).press('Tab')
  await page.getByTestId('s50-brake-outdoor').selectOption('off')
  await page.getByTestId('s50-run-reason-fit').click()
  await page.getByTestId('s50-save-run').click()

  await expect.poll(() => setCalls.length).toBe(2)
  expect(setCalls).toEqual([
    { values: { speed_preset_mid: 0.6 }, set_by: 'web_ui', reason: '現場に合わせた' },
    { values: { auto_brake_default_outdoor: 'off' }, set_by: 'web_ui', reason: '現場に合わせた' },
  ])
})

test('D164: 保存に失敗したら選択を残す', async ({ page }) => {
  const setCalls = await openWithFakeRosbridge(page, { setOk: () => false })
  await page.getByLabel(/中速/).fill('0.6')
  await page.getByLabel(/中速/).press('Tab')
  await page.getByTestId('s50-run-reason-other').click()
  await page.getByTestId('s50-run-reason-other-input').fill('現場の都合')
  await page.getByTestId('s50-save-run').click()

  await expect.poll(() => setCalls.length).toBe(1)
  expect(setCalls[0]).toEqual({
    values: { speed_preset_mid: 0.6 }, set_by: 'web_ui', reason: 'ほか: 現場の都合',
  })
  await expect(page.getByTestId('s50-status-preset')).toContainText('保存に失敗しました')
  await expect(page.getByTestId('s50-run-reason-other')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('s50-run-reason-other-input')).toHaveValue('現場の都合')
})

test('D164: つなぎ先の理由は link の選択肢で、ほかの文字が届く', async ({ page }) => {
  const setCalls = await openWithFakeRosbridge(page)
  await page.getByTestId('s50-sec-link').click()
  await expect(page.getByTestId('s50-link-reason-addr')).toHaveText('アドレスが変わった')
  await expect(page.getByTestId('s50-link-reason-device')).toHaveText('機器を替えた')
  await expect(page.getByTestId('s50-link-reason-testing')).toHaveText('試している')
  await expect(page.getByTestId('s50-link-reason-other')).toHaveText('ほか')
  await expect(page.getByTestId('s50-run-reason-slow')).toHaveCount(0)

  await page.getByTestId('s50-camera-url').fill('http://192.168.5.200/')
  await page.getByTestId('s50-link-reason-other').click()
  await page.getByTestId('s50-link-reason-other-input').fill('カメラ交換')
  await page.getByTestId('s50-save-camera').click()

  await expect.poll(() => setCalls.length).toBe(1)
  expect(setCalls[0]).toEqual({
    values: { camera_ui_url: 'http://192.168.5.200/' }, set_by: 'web_ui', reason: 'ほか: カメラ交換',
  })
  await expect(page.getByTestId('s50-link-reason-other')).toHaveAttribute('aria-pressed', 'false')
  await expect(page.getByTestId('s50-link-reason-other-input')).toHaveCount(0)
})
