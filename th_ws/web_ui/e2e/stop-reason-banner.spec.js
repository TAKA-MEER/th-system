// WS-9R (2026-09-04): 止まっている理由を画面に出す。ただし出しすぎない。
//
// 実機フィードバック（1回目）「謎の一時停止。画面をスクロールすると復帰する」。
// 在席確認が speed_limit=stop に倒していたが、フォルトでも一時停止でもないので
// 画面に何も出ず、操作者に理由が分からなかった。
//
// 実機フィードバック（2回目）「赤い帯が基本的に常に出ていて邪魔。一部表示を
// 隠してしまっている」。走らせていない間は速度指令が無いのが normal で、
// リミッタは常に ZERO_STALE を返す。それを理由として出すと待機中ずっと帯が
// 出たままになる。→ 機体が走るはずのときだけ出す。
//
// 帯は本文を押し下げてはいけない（操作者の指の下でボタンが動く）。
// e2e/header-geometry-stable.spec.js が本文の開始位置を見張っている。
import { test, expect } from '@playwright/test'
import { gotoScreen, gotoScreenWithLimiter, setTestLimiter } from './helpers.js'

test('待機中は帯を出さない（実機「常に出ていて邪魔」）', async ({ page }) => {
  await gotoScreen(page, 'S01', {
    mode: 'IDLE', state: 'NONE', zone: 'NA', speed_limit: 'stop',
  })
  await expect(page.getByTestId('stop-banner')).toHaveCount(0)
})

test('再生の準備中（READY）も帯を出さない', async ({ page }) => {
  await gotoScreen(page, 'S14', {
    mode: 'REPLAY', state: 'READY', zone: 'NA', speed_limit: 'stop',
  })
  await expect(page.getByTestId('stop-banner')).toHaveCount(0)
})

test('走行中に在席が確認できないと理由が出る', async ({ page }) => {
  await gotoScreen(page, 'S14', {
    mode: 'REPLAY', state: 'RUN', zone: 'NA', speed_limit: 'stop',
  })
  const banner = page.getByTestId('stop-banner')
  await expect(banner).toBeVisible()
  await expect(banner).toContainText('在席が確認できない')
})

test('走行中で問題が無ければ帯を出さない', async ({ page }) => {
  await gotoScreen(page, 'S14', {
    mode: 'REPLAY', state: 'RUN', zone: 'OUT', speed_limit: 'v_max',
  })
  await expect(page.getByTestId('stop-banner')).toHaveCount(0)
})

// 2026-09-09 実機フィードバック「移動を押しても機体が動かない。失敗理由も
// 出ない」。venue_navigator が Nav2 の経路計画に失敗すると state だけ BLOCKED
// になる（mode はそのまま。attributes[mode].run_state と一致しないので走行状態
// ゲートで弾かれ、帯どころか状態欄にも英語の生トークンしか出ていなかった）。
test('経路が塞がれた（BLOCKED）ときは W-5 の窓が説明するので帯を二重に出さない', async ({ page }) => {
  await gotoScreen(page, 'S21', {
    mode: 'PANEL_NAV', state: 'BLOCKED', zone: 'OUT', speed_limit: 'v_slow',
  })
  await expect(page.getByTestId('s21-blocked')).toBeVisible()
  await expect(page.getByTestId('stop-banner')).toHaveCount(0)
})

test('非常停止中は W-1 の窓が説明するので帯を二重に出さない', async ({ page }) => {
  await gotoScreen(page, 'S01', {
    mode: 'ESTOP', state: 'NONE', zone: 'NA', speed_limit: 'stop',
  })
  await expect(page.getByTestId('stop-banner')).toHaveCount(0)
})

test('帯は本文を押し下げない（指の下でボタンが動かない）', async ({ page }) => {
  await gotoScreen(page, 'S14', {
    mode: 'REPLAY', state: 'RUN', zone: 'OUT', speed_limit: 'v_max',
  })
  const before = await page.evaluate(
    () => document.getElementById('body').getBoundingClientRect().top)

  await page.evaluate(() => {
    window.__thSetTestState?.({
      mode: 'REPLAY', state: 'RUN', zone: 'NA', speed_limit: 'stop',
    })
  })
  await expect(page.getByTestId('stop-banner')).toBeVisible()

  const after = await page.evaluate(
    () => document.getElementById('body').getBoundingClientRect().top)
  expect(after).toBe(before)
})

const LIMITER_STOP = { alive: true, action: 'STOP', nearest_obstacle_m: 0.4, source_class: 'MANUAL', applied_limit_mps: 0, approach_warning: false }
const LIMITER_PASS = { alive: true, action: 'PASS', nearest_obstacle_m: 5.0, source_class: 'MANUAL', applied_limit_mps: 1.0, approach_warning: false }
const LIMITER_ZERO_STALE = { alive: true, action: 'ZERO_STALE', nearest_obstacle_m: null, source_class: 'MANUAL', applied_limit_mps: 0, approach_warning: false }

// #79 (a): ジョグ中は run_state でない状態でも障害物停止を出す。jog_active でなければ出ない。
test('#79: S-14 の LOCALIZE/PAUSE で jog_active＋STOP のとき帯が出る（jog_active でなければ出ない）', async ({ page }) => {
  for (const st of ['LOCALIZE', 'PAUSE']) {
    await gotoScreenWithLimiter(page, 'S14',
      { mode: 'REPLAY', state: st, zone: 'OUT', speed_limit: 'v_max', jog_active: false }, LIMITER_STOP)
    await expect(page.getByTestId('stop-banner'), `jog_active なし ${st}`).toHaveCount(0)
    await gotoScreenWithLimiter(page, 'S14',
      { mode: 'REPLAY', state: st, zone: 'OUT', speed_limit: 'v_max', jog_active: true }, LIMITER_STOP)
    const banner = page.getByTestId('stop-banner')
    await expect(banner, `jog_active あり ${st}`).toBeVisible()
    await expect(banner).toContainText('障害物')
  }
})

// #49 (b): 帯が表示中のすべてのボタン・スティックと交差しない（横長・縦長・手動パネルを開いた状態を含む）。
const OVERLAP_SCREENS = [
  ['S10', { mode: 'FOLLOW', state: 'RUN' }],
  ['S11', { mode: 'MANUAL', state: 'RUN' }],
  ['S12', { mode: 'TEACH_FOLLOW', state: 'REC' }],
  ['S13', { mode: 'TEACH_MANUAL', state: 'REC' }],
  ['S14', { mode: 'REPLAY', state: 'RUN' }],
  ['S20', { mode: 'PREP', state: 'MAPPING' }],
  ['S21', { mode: 'PANEL_NAV', state: 'NAV' }],
]
for (const [screen, modeState] of OVERLAP_SCREENS) {
  for (const [orient, size] of [['landscape', { width: 1280, height: 720 }], ['portrait', { width: 960, height: 1280 }]]) {
    test(`#49: 帯がボタン・スティックに重ならない (${screen} / ${orient} / 手動パネル)`, async ({ page }) => {
      await page.setViewportSize(size)
      await gotoScreenWithLimiter(page, screen,
        { ...modeState, zone: 'NA', speed_limit: 'stop' }, LIMITER_PASS)
      const banner = page.getByTestId('stop-banner')
      await expect(banner).toBeVisible()
      // 手動パネルを開ける画面では開く（S-11 はスティック自体が常時表示）。
      const manual = page.locator('[data-testid$="-manual"], [data-testid="op-manual"]').first()
      if (await manual.count() && await manual.isVisible().catch(() => false) && await manual.isEnabled().catch(() => false)) {
        await manual.click().catch(() => {})
        await page.locator('#jogWin.show').waitFor({ state: 'visible', timeout: 3000 }).catch(() => {})
      }
      await expect(banner).toBeVisible()
      const hits = await page.evaluate(() => {
        const bannerEl = document.querySelector('[data-testid="stop-banner"]')
        if (!bannerEl) return ['帯が無い']
        const br = bannerEl.getBoundingClientRect()
        const out = []
        for (const el of document.querySelectorAll('button, .stick')) {
          const r = el.getBoundingClientRect()
          if (r.width === 0 || r.height === 0) continue
          const cs = getComputedStyle(el)
          if (cs.display === 'none' || cs.visibility === 'hidden') continue
          const ox = Math.min(br.right, r.right) - Math.max(br.left, r.left)
          const oy = Math.min(br.bottom, r.bottom) - Math.max(br.top, r.top)
          if (ox > 0.5 && oy > 0.5) {
            out.push(`${el.tagName} ${el.getAttribute('data-testid') || el.id || el.className} (${Math.round(ox)}x${Math.round(oy)})`)
          }
        }
        return out
      })
      expect(hits, `${screen} ${orient} で帯と重なる要素`).toEqual([])
    })
  }
}

// #49 (c): スティックを離したあと 5 秒残って消える（page.clock）。
test('#49: 障害物の帯は離したあと 5 秒残って消える', async ({ page }) => {
  await page.clock.install()
  await gotoScreenWithLimiter(page, 'S14',
    { mode: 'REPLAY', state: 'LOCALIZE', zone: 'OUT', speed_limit: 'v_max', jog_active: true }, LIMITER_STOP)
  const banner = page.getByTestId('stop-banner')
  await expect(banner).toBeVisible()
  await expect(banner).toContainText('障害物')
  // スティックを離した：ジョグ終了＋指令が無くなる（ZERO_STALE）。
  await page.evaluate(() => window.__thSetTestState({ mode: 'REPLAY', state: 'PAUSE', zone: 'OUT', speed_limit: 'v_max', jog_active: false }))
  await setTestLimiter(page, LIMITER_ZERO_STALE)
  await expect(banner).toBeVisible()
  await page.clock.fastForward(4000)
  await expect(banner).toBeVisible()
  await page.clock.fastForward(1100)
  await expect(banner).toHaveCount(0)
})

// #49: 点滅（STOP/PASS の短い往復）ではちらつかず、動ける状態が続いたら消える。
test('#49: STOP/PASS の短い点滅で帯はちらつかない', async ({ page }) => {
  await page.clock.install()
  await gotoScreenWithLimiter(page, 'S14',
    { mode: 'REPLAY', state: 'RUN', zone: 'OUT', speed_limit: 'v_max', jog_active: false }, LIMITER_STOP)
  const banner = page.getByTestId('stop-banner')
  await expect(banner).toBeVisible()
  await setTestLimiter(page, LIMITER_PASS)
  await page.clock.fastForward(300)
  await expect(banner).toBeVisible()
  await setTestLimiter(page, LIMITER_STOP)
  await page.clock.fastForward(300)
  await expect(banner).toBeVisible()
  await setTestLimiter(page, LIMITER_PASS)
  await page.clock.fastForward(1200)
  await expect(banner).toHaveCount(0)
})

// #49: モードが変わったら保持せずすぐ消える。
test('#49: モードが変わったら障害物の帯はすぐ消える', async ({ page }) => {
  await gotoScreenWithLimiter(page, 'S14',
    { mode: 'REPLAY', state: 'LOCALIZE', zone: 'OUT', speed_limit: 'v_max', jog_active: true }, LIMITER_STOP)
  const banner = page.getByTestId('stop-banner')
  await expect(banner).toBeVisible()
  await page.evaluate(() => window.__thSetTestState({ mode: 'REPLAY', state: 'PAUSE', zone: 'OUT', speed_limit: 'v_max', jog_active: false }))
  await setTestLimiter(page, LIMITER_ZERO_STALE)
  await expect(banner).toBeVisible()
  await page.evaluate(() => window.__thSetTestState({ mode: 'TEACH_MANUAL', state: 'PAUSE', zone: 'OUT', speed_limit: 'v_max', jog_active: false }))
  await expect(banner).toHaveCount(0)
})

test('帯は 1 行に収まり、隠す面積を最小にする', async ({ page }) => {
  await gotoScreen(page, 'S14', {
    mode: 'REPLAY', state: 'RUN', zone: 'NA', speed_limit: 'stop',
  })
  const banner = page.getByTestId('stop-banner')
  await expect(banner).toBeVisible()
  const box = await banner.boundingBox()
  const app = await page.evaluate(
    () => document.getElementById('app').getBoundingClientRect().height)
  // 本文の高さに対して十分小さいこと（実機「一部表示を隠してしまう」）。
  expect(box.height).toBeLessThan(app * 0.12)

  // 文言が長くなっても折り返さず、1 行に切り詰めること。幅の広い画面では
  // 短い文なら折り返さないので、寸法だけ見ても指定の有無を区別できない。
  const style = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="stop-banner"]')
    const cs = getComputedStyle(el)
    return { ws: cs.whiteSpace, ov: cs.overflow, te: cs.textOverflow }
  })
  expect(style.ws, '折り返しを止めていない').toBe('nowrap')
  expect(style.te, '切り詰めの指定が無い').toBe('ellipsis')
  expect(style.ov, 'はみ出しを隠していない').not.toBe('visible')
})
