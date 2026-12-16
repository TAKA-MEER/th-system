// #65: 「人の位置で」の登録が通らないとき、W-3 の帯に日本語の理由が出る。
// 帯は本番の購読 hook（useSystemEffect -> useGuideBanner -> GuideBanner）を通す。
// #48: S-10 の PAUSE で対象が無いとき、「再開する」を押すと理由が出る。
// 変異: guide に detail を渡さない／キーをそのまま出す／「やめる」も拒否の文にする／PAUSE の理由を出さない。
import { test, expect } from '@playwright/test'
import { gotoScreenWithEffect } from './helpers.js'

const PREP = { mode: 'PREP', state: 'MAPPING' }
const SIZES = [
  { name: '横長', width: 1280, height: 720 },
  { name: '縦長', width: 960, height: 1280 },
]

function reg(detail) {
  const a = { key: 'register_rejected' }
  if (detail !== undefined) a.detail = detail
  return { name: 'guide', dest: 'WebUI', args_json: JSON.stringify(a) }
}

const CASES = [
  ['target_lost', '対象を見失っています'],
  ['low_confidence', '追跡信頼度が不足しています'],
  ['no_target', '対象が検出されていません'],
  ['no_map_tf', '自己位置（地図座標）が取得できません'],
  ['two_point_too_close', '人がほとんど動いていません'],
]

for (const [key, text] of CASES) {
  test(`登録の拒否 ${key}: 帯に日本語の理由が出て、生のキーは出ない`, async ({ page }) => {
    await gotoScreenWithEffect(page, 'S20', PREP, reg(key))
    const g = page.getByTestId('w3-guide')
    await expect(g).toContainText('登録できませんでした')
    await expect(g).toContainText(text)
    await expect(g).not.toContainText(key)
  })
}

test('登録の拒否: 知らないキーは生のまま出さず、理由なしの文', async ({ page }) => {
  await gotoScreenWithEffect(page, 'S20', PREP, reg('weird_new_key'))
  const g = page.getByTestId('w3-guide')
  await expect(g).toHaveText('登録できませんでした')
  await expect(g).not.toContainText('weird_new_key')
})

test('登録の拒否: 理由なし（detail が無い・null）でも壊れず理由なしの文', async ({ page }) => {
  await gotoScreenWithEffect(page, 'S20', PREP, reg())
  await expect(page.getByTestId('w3-guide')).toHaveText('登録できませんでした')
  await gotoScreenWithEffect(page, 'S20', PREP, reg(null))
  await expect(page.getByTestId('w3-guide')).toHaveText('登録できませんでした')
})

test('壁の警告で「やめる」を選んだときは「登録をやめました」', async ({ page }) => {
  await gotoScreenWithEffect(page, 'S20', PREP, reg('pin_close_to_wall_cancelled'))
  const g = page.getByTestId('w3-guide')
  await expect(g).toHaveText('登録をやめました')
  await expect(g).not.toContainText('できません')
  await expect(g).not.toContainText('pin_close_to_wall_cancelled')
})

for (const size of SIZES) {
  for (const [scr, st] of [['S20', PREP], ['S21', { mode: 'IDLE', state: 'NONE' }]]) {
    test(`最も長い理由でも帯からはみ出さない（${scr}・${size.name}）`, async ({ page }) => {
      await page.setViewportSize({ width: size.width, height: size.height })
      await gotoScreenWithEffect(page, scr, st, reg('two_point_too_close'))
      const g = page.getByTestId('w3-guide')
      await expect(g).toContainText('人がほとんど動いていません')
      const box = await page.locator('#winGuide').boundingBox()
      const t = await g.boundingBox()
      expect(t.y).toBeGreaterThanOrEqual(box.y - 0.5)
      expect(t.y + t.height).toBeLessThanOrEqual(box.y + box.height + 0.5)
      expect(t.x + t.width).toBeLessThanOrEqual(box.x + box.width + 0.5)
      // 行の切り詰め（2 行まで）で文が見えなくならない: 理由の最後の語が 2 行に収まる。
      const clipped = await g.evaluate((el) => el.scrollHeight > el.clientHeight + 1)
      expect(clipped, '理由が帯の中で切れている').toBe(false)
    })
  }
}

test('S-10: 一時停止中に対象が無いとき、「再開する」を押すと理由が出る (#48)', async ({ page }) => {
  await page.addInitScript(() => {
    window.__thTestState = { mode: 'FOLLOW', state: 'PAUSE', tracker_enabled: true }
    window.__thTestScreen = 'S10'
    window.__thTestPersonTargets = { candidates: [], selected_index: -1, confidence: 0, is_lost: true, lost_reason: '' }
  })
  await page.goto('/')
  await page.locator('#s10').waitFor()
  await expect(page.getByTestId('s10-stop-run-run')).toBeDisabled()
  await page.getByTestId('s10-stop-run-run-why').click({ force: true })
  await expect(page.getByTestId('s10-stop-run-run-reason')).toContainText('対象を選んでから')
})
