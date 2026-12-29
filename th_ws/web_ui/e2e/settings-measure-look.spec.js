// D164・D165 の見た目（Spec-webui.md §3.2 の自律測定の行・§3.15）。
// 変えた理由の選択肢が横長・縦長・文字「特大」で切れないこと、自律測定のタイルが
// 測定機能のつながりに合わせて自動で灰色になり、位置と大きさが変わらないこと。
import { test, expect } from '@playwright/test'
import {
  gotoScreenWithMeasure, setTestMeasureStatus, setTestStale, setTestState, stubTrigger,
} from './helpers.js'

const IDLE = { mode: 'IDLE', state: 'NONE', tracker_enabled: true }
const LINK_OK = { link_ok: true, mode: 'IDLE', state: 'NONE' }
const LINK_NG = { link_ok: false, mode: 'IDLE', state: 'NONE' }
const NO_LINK_TEXT = '測定機能とつながっていません'

const SIZES = [['横長', 1280, 720], ['縦長', 800, 1280]]
const FONTS = ['normal', 'xlarge']

const tile = (page) => page.getByTestId('s01-mode-AUTO_MEASURE')

async function boxes(page) {
  return page.locator('#s01 .tile').evaluateAll((els) => els.map((el) => {
    const r = el.getBoundingClientRect()
    return [el.dataset.testid, r.x, r.y, r.width, r.height].map((v) => (typeof v === 'number' ? Math.round(v) : v))
  }))
}

async function expectGray(page) {
  await expect(tile(page)).toHaveClass(/nolink/)
  await expect(tile(page)).toContainText(NO_LINK_TEXT)
}

async function expectNormal(page) {
  await expect(tile(page)).not.toHaveClass(/nolink/)
  await expect(tile(page)).toHaveText('自律測定')
}

test('D165: 未受信・切れた・戻ったで自律測定のタイルが自動で変わり、どのタイルも動かない', async ({ page }) => {
  await gotoScreenWithMeasure(page, 'S01', IDLE, null)
  await expectGray(page)
  const gray = await boxes(page)
  const grayBg = await tile(page).evaluate((el) => getComputedStyle(el).backgroundColor)

  await setTestMeasureStatus(page, LINK_OK)
  await expectNormal(page)
  expect(await boxes(page)).toEqual(gray)
  // 灰色は設定のタイル（白）とも、つながっているときの地とも違う
  expect(await tile(page).evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(grayBg)

  await setTestMeasureStatus(page, LINK_NG)
  await expectGray(page)
  expect(await boxes(page)).toEqual(gray)

  await setTestMeasureStatus(page, LINK_OK)
  await expectNormal(page)
})

test('D165: 画面と機体の通信が切れたら、最後の link_ok が true でも灰色。戻れば元に戻る', async ({ page }) => {
  await gotoScreenWithMeasure(page, 'S01', IDLE, LINK_OK)
  await expectNormal(page)
  await setTestStale(page, true)
  await expectGray(page)
  // 文が読めるように半透明にしない
  await expect(tile(page)).toHaveCSS('opacity', '1')
  await setTestStale(page, false)
  await expectNormal(page)
})

test('D165: 起動中（INIT）でも測定機能とつながっていれば「つながっていません」と出さない', async ({ page }) => {
  await gotoScreenWithMeasure(page, 'S01', IDLE, LINK_OK)
  await setTestState(page, { mode: 'INIT' })
  await expect(tile(page)).toBeDisabled()
  await expect(tile(page)).toHaveText('自律測定')
})

test('D165: 灰色のとき押すと理由だけ出て許可の窓は開かず、タイルも動かない。つながると理由は消え、切れても勝手に出ない', async ({ page }) => {
  await stubTrigger(page, { 'ui.goto': { accepted: true } })
  await gotoScreenWithMeasure(page, 'S01', IDLE, LINK_NG)
  const before = await boxes(page)
  const reason = page.getByTestId('s01-measure-reason')

  await tile(page).click()
  await expect(reason).toBeVisible()
  await expect(reason).toContainText('測定機能と通信できません')
  await expect(page.getByTestId('s01-auto-window')).toHaveCount(0)
  expect(await boxes(page)).toEqual(before)

  await setTestMeasureStatus(page, LINK_OK)
  await expect(reason).toHaveCount(0)
  await setTestMeasureStatus(page, LINK_NG)
  await expectGray(page)
  await expect(reason).toHaveCount(0)

  await setTestMeasureStatus(page, LINK_OK)
  await tile(page).click()
  await expect(page.getByTestId('s01-auto-window')).toBeVisible()
})

for (const [name, width, height] of SIZES) {
  for (const font of FONTS) {
    test(`D165: ${name}・${font} で灰色のタイルの字がはみ出さない`, async ({ page }) => {
      await page.setViewportSize({ width, height })
      await page.addInitScript((f) => localStorage.setItem('th.fontScale', f), font)
      await gotoScreenWithMeasure(page, 'S01', IDLE, LINK_NG)
      await expectGray(page)
      const out = await tile(page).evaluate((el) => {
        const t = el.getBoundingClientRect()
        const range = document.createRange()
        return [...el.querySelectorAll('.tile-ic svg, .nm, .sub')].filter((c) => {
          range.selectNodeContents(c)
          const r = c.tagName === 'svg' ? c.getBoundingClientRect() : range.getBoundingClientRect()
          return r.left < t.left + 2 || r.right > t.right - 2 || r.top < t.top + 2 || r.bottom > t.bottom - 2
        }).map((c) => c.textContent)
      })
      expect(out).toEqual([])
      // 名前の下に 1 行で出る
      const lines = await tile(page).evaluate((el) => {
        const nm = el.querySelector('.nm').getBoundingClientRect()
        const sub = el.querySelector('.sub').getBoundingClientRect()
        return { below: sub.top >= nm.bottom - 1, oneLine: sub.height < nm.height * 1.5 }
      })
      expect(lines).toEqual({ below: true, oneLine: true })
    })

    test(`D164: ${name}・${font} で変えた理由の選択肢と文字の欄が切れない（保存に失敗したあとも）`, async ({ page }) => {
      await page.setViewportSize({ width, height })
      await page.addInitScript((f) => localStorage.setItem('th.fontScale', f), font)
      await openSettings(page)
      for (const [sec, prefix, count] of [['link', 's50-link-reason', 4], ['run', 's50-run-reason', 6]]) {
        await page.getByTestId(`s50-sec-${sec}`).click()
        // 指で押せる大きさ: ほかのボタンと同じ 56 以上（offset は画面全体の縮みの影響を受けない）。
        // 文字の欄が出ると段の高さに引き伸ばされるので、出す前に測る
        const small = await page.locator('.s50-reasons button')
          .evaluateAll((els) => els.filter((e) => e.offsetHeight < 56 || e.offsetWidth < 56).map((e) => e.textContent))
        expect(small, `${sec} の選択肢が小さい`).toEqual([])
        await page.getByTestId(`${prefix}-other`).click()
        await expect(page.getByTestId(`${prefix}-other-input`)).toBeVisible()
        await expect(page.locator('.s50-reasons button')).toHaveCount(count)
        expect(await cut(page), sec).toEqual([])
      }
      // 次の起動から効く値の行が出ていて、保存にも失敗したとき（理由は残る）
      await page.getByLabel(/中速/).fill('0.64')
      await page.getByLabel(/中速/).press('Tab')
      await page.getByTestId('s50-save-run').click()
      await expect(page.getByTestId('s50-status-preset')).toContainText('速さ: 保存に失敗しました')
      await expect(page.getByTestId('s50-status-brake')).toHaveText('ブレーキ: 保存しました')
      await expect(page.getByTestId('s50-preset-pending')).toBeVisible()
      expect(await cut(page), '保存に失敗したあと').toEqual([])
    })
  }
}

// 選択肢・文字の欄・保存のうち、中身の枠（.pbody・.pane）からはみ出しているもの
async function cut(page) {
  return page.evaluate(() => {
    const body = document.querySelector('#s50 .pbody')
    body.scrollTop = 0
    const b = body.getBoundingClientRect()
    const p = document.querySelector('#s50 .pane').getBoundingClientRect()
    // はみ出した量（px）。1px までは丸めの揺れ
    const over = (f) => (e) => {
      const r = e.getBoundingClientRect()
      const px = Math.max(f.left - r.left, r.right - f.right, f.top - r.top, r.bottom - f.bottom, e.scrollWidth - e.clientWidth)
      return px > 1 ? [`${e.textContent || e.tagName} ${Math.round(px)}px`] : []
    }
    return [
      ...[...document.querySelectorAll('.s50-reasons button, .s50-reasons input')].flatMap(over(b)),
      ...[...document.querySelectorAll('#s50 .pfoot > *, #s50 .pfoot button')].flatMap(over(p)),
    ]
  })
}

// 偽の rosbridge で値の入った設定を開く（TEST_MODE では /params/get が返らず「読めません」になる）。
async function openSettings(page) {
  const effective = {
    speed_preset_low: 0.27, speed_preset_mid: 0.55, speed_preset_high: 1.0,
    auto_brake_default_outdoor: 'on', auto_brake_default_indoor: 'on',
    camera_ui_url: 'http://192.168.5.129/', v_jog_max: 1.0, v_max: 0.8,
  }
  await page.routeWebSocket(/:9090/, (ws) => {
    const send = (msg) => ws.send(JSON.stringify(msg))
    const timer = setInterval(() => send({
      op: 'publish', topic: '/system/state', msg: { ...IDLE, since: { sec: 0, nanosec: 0 } },
    }), 100)
    ws.onMessage((raw) => {
      const m = JSON.parse(raw)
      if (m.op !== 'call_service') return
      const values = m.service === '/params/get'
        ? { json: JSON.stringify({ effective, pending: { speed_preset_mid: 0.6 }, origins: {}, restart_required: true }) }
        : m.service === '/params/set' ? { success: false, message: '拒否された' }
          : m.service.endsWith('/get_parameters') ? { values: [] }
            : { success: true, message: 'OK' }
      send({ op: 'service_response', id: m.id, service: m.service, values, result: true })
    })
    ws.onClose(() => clearInterval(timer))
  })
  await page.goto('/')
  await page.getByTestId('s01-open-settings').click()
  await expect(page.getByLabel(/中速/)).toHaveValue('0.6')
}
