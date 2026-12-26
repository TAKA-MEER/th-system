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
import { gotoScreen, gotoScreenWithLimiter, setTestFault, setTestLimiter, setTestState } from './helpers.js'
import { BAND_STOP_REASONS } from '../src/i18n/band.js'

// 止まっている理由は状態の帯（ヘッダ下段）の黄の 1 件（D123）
const STOP_ITEM = Object.keys(BAND_STOP_REASONS)
  .map((k) => `[data-testid="band-item"][data-key="${k}"]`).join(',')

test('待機中は帯を出さない（実機「常に出ていて邪魔」）', async ({ page }) => {
  await gotoScreen(page, 'S01', {
    mode: 'IDLE', state: 'NONE', zone: 'NA', speed_limit: 'stop',
  })
  await expect(page.locator(STOP_ITEM)).toHaveCount(0)
})

test('再生の準備中（READY）も帯を出さない', async ({ page }) => {
  await gotoScreen(page, 'S14', {
    mode: 'REPLAY', state: 'READY', zone: 'NA', speed_limit: 'stop',
  })
  await expect(page.locator(STOP_ITEM)).toHaveCount(0)
})

test('走行中に在席が確認できないと理由が出る', async ({ page }) => {
  await gotoScreen(page, 'S14', {
    mode: 'REPLAY', state: 'RUN', zone: 'NA', speed_limit: 'stop',
  })
  const banner = page.locator(STOP_ITEM)
  await expect(banner).toBeVisible()
  await expect(banner).toContainText('画面との通信を確かめています')
})

test('走行中で問題が無ければ帯を出さない', async ({ page }) => {
  await gotoScreen(page, 'S14', {
    mode: 'REPLAY', state: 'RUN', zone: 'OUT', speed_limit: 'v_max',
  })
  await expect(page.locator(STOP_ITEM)).toHaveCount(0)
})

// 2026-09-09 実機フィードバック「移動を押しても機体が動かない。失敗理由も
// 出ない」。venue_navigator が Nav2 の経路計画に失敗すると state だけ BLOCKED
// になる（mode はそのまま。attributes[mode].run_state と一致しないので走行状態
// ゲートで弾かれ、帯どころか状態欄にも英語の生トークンしか出ていなかった）。
test('経路が塞がれた（BLOCKED）ときは帯の塞がれの知らせだけで、停止理由を重ねない', async ({ page }) => {
  await gotoScreen(page, 'S21', {
    mode: 'PANEL_NAV', state: 'BLOCKED', zone: 'OUT', speed_limit: 'v_slow',
  })
  await expect(page.locator('[data-testid="band-item"][data-key="path_blocked"]')).toBeVisible()
  await expect(page.getByTestId('band-item')).toHaveCount(1)
})

test('非常停止中は W-1 の窓が説明するので帯を二重に出さない', async ({ page }) => {
  await gotoScreen(page, 'S01', {
    mode: 'ESTOP', state: 'NONE', zone: 'NA', speed_limit: 'stop',
  })
  await expect(page.locator(STOP_ITEM)).toHaveCount(0)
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
  await expect(page.locator(STOP_ITEM)).toBeVisible()

  const after = await page.evaluate(
    () => document.getElementById('body').getBoundingClientRect().top)
  expect(after).toBe(before)
})

const LIMITER_STOP = { alive: true, action: 'STOP', nearest_obstacle_m: 0.4, source_class: 'MANUAL', applied_limit_mps: 0, approach_warning: false }
const LIMITER_PASS = { alive: true, action: 'PASS', nearest_obstacle_m: 5.0, source_class: 'MANUAL', applied_limit_mps: 1.0, approach_warning: false }
// 「点滅」「動けるようになった」の場面では機体が実際に動いている（#49: 速度が出ているかで見分ける）
const LIMITER_MOVING = { ...LIMITER_PASS, in_linear: 0.15, out_linear: 0.15 }
const LIMITER_RELEASED = { ...LIMITER_PASS, in_linear: 0, out_linear: 0 }
const LIMITER_ZERO_STALE = { alive: true, action: 'ZERO_STALE', nearest_obstacle_m: null, source_class: 'MANUAL', applied_limit_mps: 0, approach_warning: false }

// #79 (a): ジョグ中は run_state でない状態でも障害物停止を出す。jog_active でなければ出ない。
test('#79: S-14 の LOCALIZE/PAUSE で jog_active＋STOP のとき帯が出る（jog_active でなければ出ない）', async ({ page }) => {
  for (const st of ['LOCALIZE', 'PAUSE']) {
    await gotoScreenWithLimiter(page, 'S14',
      { mode: 'REPLAY', state: st, zone: 'OUT', speed_limit: 'v_max', jog_active: false }, LIMITER_STOP)
    await expect(page.locator(STOP_ITEM), `jog_active なし ${st}`).toHaveCount(0)
    await gotoScreenWithLimiter(page, 'S14',
      { mode: 'REPLAY', state: st, zone: 'OUT', speed_limit: 'v_max', jog_active: true }, LIMITER_STOP)
    const banner = page.locator(STOP_ITEM)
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
      const banner = page.locator(STOP_ITEM)
      await expect(banner).toBeVisible()
      // 手動パネルを開ける画面では開く（S-11 はスティック自体が常時表示）。
      const manual = page.locator('[data-testid$="-manual"], [data-testid="op-manual"]').first()
      if (await manual.count() && await manual.isVisible().catch(() => false) && await manual.isEnabled().catch(() => false)) {
        await manual.click().catch(() => {})
        await page.locator('#jogWin.show').waitFor({ state: 'visible', timeout: 3000 }).catch(() => {})
      }
      await expect(banner).toBeVisible()
      const hits = await page.evaluate((sel) => {
        const bannerEl = document.querySelector(sel)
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
      }, STOP_ITEM)
      expect(hits, `${screen} ${orient} で帯と重なる要素`).toEqual([])
    })
  }
}

test('#49: 障害物から一時停止のあと、同じモードでフォルトが立つと保持帯が消える', async ({ page }) => {
  await gotoScreenWithLimiter(page, 'S14',
    { mode: 'REPLAY', state: 'LOCALIZE', zone: 'OUT', speed_limit: 'v_max', jog_active: true }, LIMITER_STOP)
  const banner = page.locator(STOP_ITEM)
  await expect(banner).toBeVisible()
  await setTestState(page, { mode: 'REPLAY', state: 'PAUSE', zone: 'OUT', speed_limit: 'v_max', jog_active: false })
  await setTestLimiter(page, LIMITER_ZERO_STALE)
  await expect(banner).toBeVisible()
  // W-1 を出さない REPLAY/LOCALIZE に移し、fault 自体で保持が消える経路を確認する。
  await setTestState(page, { mode: 'REPLAY', state: 'LOCALIZE', zone: 'OUT', speed_limit: 'v_max', jog_active: false })
  await setTestFault(page, { active: true, fault_type: 'LIDAR_LOST', severity: 'RECOVERABLE' })
  await expect(banner).toHaveCount(0)
})

// #49 (c): スティックを離したあと 5 秒残って消える（page.clock）。
test('#49: 障害物の帯は離したあと 5 秒残って消える', async ({ page }) => {
  await page.clock.install()
  await gotoScreenWithLimiter(page, 'S14',
    { mode: 'REPLAY', state: 'LOCALIZE', zone: 'OUT', speed_limit: 'v_max', jog_active: true }, LIMITER_STOP)
  const banner = page.locator(STOP_ITEM)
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
  const banner = page.locator(STOP_ITEM)
  await expect(banner).toBeVisible()
  await setTestLimiter(page, LIMITER_MOVING)
  await page.clock.fastForward(300)
  await expect(banner).toBeVisible()
  await setTestLimiter(page, LIMITER_STOP)
  await page.clock.fastForward(300)
  await expect(banner).toBeVisible()
  await setTestLimiter(page, LIMITER_MOVING)
  await page.clock.fastForward(1200)
  await expect(banner).toHaveCount(0, { timeout: 1000 })
})

// #49（sim で見つけた残り）: 離した直後はまだ RUN で、約 3 秒後に PAUSE へ落ちる。
test('#49: S-11 で離すと、一時停止に変わるときも途切れず 5 秒残って消える', async ({ page }) => {
  await page.clock.install()
  const RUN = { mode: 'MANUAL', state: 'RUN', zone: 'OUT', speed_limit: 'v_max', jog_active: false }
  await gotoScreenWithLimiter(page, 'S11', RUN, LIMITER_STOP)
  const banner = page.locator(STOP_ITEM)
  await expect(banner).toBeVisible()
  await setTestLimiter(page, LIMITER_RELEASED)
  for (let i = 0; i < 3; i++) {
    await page.clock.runFor(950)
    // 値の同じ受信が届き続けても、期限は延びも縮みもしない
    await setTestLimiter(page, { ...LIMITER_RELEASED })
    await expect(banner, `${(i + 1) * 0.95} 秒`).toHaveCount(1)
  }
  await setTestState(page, { ...RUN, state: 'PAUSE' })
  await setTestLimiter(page, LIMITER_ZERO_STALE)
  await page.clock.runFor(1300)
  await expect(banner).toHaveCount(1)
  await page.clock.runFor(1200)
  await expect(banner).toHaveCount(0)
  await page.clock.runFor(2000)
  await expect(banner).toHaveCount(0)
})

test('#49: S-11 で離れる向きに動けて消えた理由は、離して一時停止になっても出直さない', async ({ page }) => {
  await page.clock.install()
  const RUN = { mode: 'MANUAL', state: 'RUN', zone: 'OUT', speed_limit: 'v_max', jog_active: false }
  await gotoScreenWithLimiter(page, 'S11', RUN, LIMITER_STOP)
  const banner = page.locator(STOP_ITEM)
  await expect(banner).toBeVisible()
  await setTestLimiter(page, LIMITER_MOVING)
  await page.clock.runFor(1200)
  // 待ちすぎると 5 秒の期限で消えたものも通ってしまう
  await expect(banner).toHaveCount(0, { timeout: 1000 })
  await setTestLimiter(page, LIMITER_RELEASED)
  await page.clock.runFor(300)
  await expect(banner).toHaveCount(0)
  await setTestState(page, { ...RUN, state: 'PAUSE' })
  await setTestLimiter(page, LIMITER_ZERO_STALE)
  await page.clock.runFor(300)
  await expect(banner).toHaveCount(0)
})

// #49: モードが変わったら保持せずすぐ消える。
test('#49: モードが変わったら障害物の帯はすぐ消える', async ({ page }) => {
  await gotoScreenWithLimiter(page, 'S14',
    { mode: 'REPLAY', state: 'LOCALIZE', zone: 'OUT', speed_limit: 'v_max', jog_active: true }, LIMITER_STOP)
  const banner = page.locator(STOP_ITEM)
  await expect(banner).toBeVisible()
  await page.evaluate(() => window.__thSetTestState({ mode: 'REPLAY', state: 'PAUSE', zone: 'OUT', speed_limit: 'v_max', jog_active: false }))
  await setTestLimiter(page, LIMITER_ZERO_STALE)
  await expect(banner).toBeVisible()
  await page.evaluate(() => window.__thSetTestState({ mode: 'TEACH_MANUAL', state: 'PAUSE', zone: 'OUT', speed_limit: 'v_max', jog_active: false }))
  await expect(banner).toHaveCount(0)
})

const REASON_CASES = {
  obstacle: [{}, LIMITER_STOP],
  presence: [{ zone: 'NA', speed_limit: 'stop' }, LIMITER_PASS],
  uncalibrated: [{}, { ...LIMITER_STOP, action: 'BLOCKED_UNCALIBRATED' }],
  blocked: [{ state: 'BLOCKED' }, LIMITER_PASS],
}

for (const [orientation, viewport] of [
  ['横長', { width: 1280, height: 800 }],
  ['縦長', { width: 800, height: 1280 }],
]) {
  test(`ヘッダ帯は非常停止の板・全ボタンに重ならず全文表示する（${orientation}）`, async ({ page }) => {
    await page.setViewportSize(viewport)
    // ヘッダの高さは向きごとに固定（横長 134・縦長 112）。文が変わっても動かない。
    const HDR_HEIGHT = orientation === '横長' ? 134 : 112

    for (const [key, [patch, limiter]] of Object.entries(REASON_CASES)) {
      await gotoScreenWithLimiter(page, 'S11', {
        mode: 'MANUAL', state: 'RUN', zone: 'OUT', speed_limit: 'v_max', auto_brake: false, ...patch,
      }, limiter)
      const text = BAND_STOP_REASONS[key].name
      await expect(page.locator(`[data-testid="band-item"][data-key="${key}"]`)).toContainText(text)
      const checks = await page.evaluate((k) => {
        const rect = (el) => el.getBoundingClientRect()
        const hitRect = (a, b) => Math.min(a.right, b.right) > Math.max(a.left, b.left) + .5
          && Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top) + .5
        const item = document.querySelector(`[data-testid="band-item"][data-key="${k}"]`)
        const name = item.querySelector('.bi-name')
        const band = document.getElementById('stateBand')
        const ab = document.getElementById('autoBrakeOff')
        const b = rect(item)
        const overlaps = []
        if (hitRect(b, rect(ab))) overlaps.push('#autoBrakeOff')
        if (hitRect(b, rect(document.querySelector('.estop-plate')))) overlaps.push('.estop-plate')
        for (const el of document.querySelectorAll('#body button, #body [role="button"]')) {
          const r = rect(el)
          if (r.width && r.height && hitRect(b, r)) overlaps.push(el.id || el.dataset.testid || el.textContent.trim())
        }
        const ar = rect(ab)
        const hit = document.elementFromPoint((ar.left + ar.right) / 2, (ar.top + ar.bottom) / 2)
        return {
          overlaps,
          cut: name.scrollWidth > name.clientWidth + 1 || item.scrollWidth > item.clientWidth
            || band.scrollWidth > band.clientWidth || band.scrollHeight > band.clientHeight,
          textOverflow: getComputedStyle(name).textOverflow,
          fontSize: parseFloat(getComputedStyle(name).fontSize),
          hdrHeight: Math.round(rect(document.getElementById('hdr')).height),
          autoBrakeFlexShrink: getComputedStyle(ab).flexShrink,
          autoBrakeHit: ab.contains(hit),
        }
      }, key)
      expect(checks.overlaps, `${orientation}: 矩形の交差 (${text})`).toEqual([])
      expect(checks.autoBrakeHit, `${orientation}: 自動ブレーキの hit-test`).toBe(true)
      expect(checks.autoBrakeFlexShrink, `${orientation}: 自動ブレーキの幅を縮めない`).toBe('0')
      expect(checks.cut, `${orientation}: 帯のはみ出し (${text})`).toBe(false)
      expect(checks.textOverflow).not.toBe('ellipsis')
      expect(checks.fontSize, `${orientation}: 帯の字が小さすぎる (${text})`).toBeGreaterThanOrEqual(15)
      expect(checks.hdrHeight, `${orientation}: ヘッダの高さが変わった`).toBe(HDR_HEIGHT)
    }
  })
}

// #79/#49: ヘッダ下段で実際に並ぶ 2 場面。異常の知らせ・#faultBadge・#autoBrakeOff の 3 つは
// 同時に出ない（窓の「確認」は異常が消えたあとにしか出ず、新しい異常が来ると窓が開き直して
// 再表示ボタンは消える）。
//  (a) 異常の最中: 異常の知らせと自動ブレーキなし。
//  (b) 異常が消えて「確認」を押したあと: 再表示ボタン・自動ブレーキなし・直近の異常。
// どちらも非常停止の板の下へ潜らず、互いに重ならない。
const T_NOW = () => Math.floor(Date.now() / 1000)
const overlapProbe = () => {
  const rect = (el) => {
    const r = el.getBoundingClientRect()
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
  }
  const overlap = (a, b) => Math.min(a.right, b.right) > Math.max(a.left, b.left) + .5
    && Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top) + .5
  const els = {
    faultBadge: document.getElementById('faultBadge'),
    autoBrakeOff: document.getElementById('autoBrakeOff'),
    fault: document.querySelector('[data-testid="band-item"][data-key="LIMITER_DEAD"]'),
    recentFault: document.getElementById('recentFault'),
    plate: document.querySelector('.estop-plate'),
  }
  const shown = (el) => !!el && getComputedStyle(el).display !== 'none'
  const names = Object.keys(els)
  const overlaps = []
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) {
      const a = els[names[i]]
      const b = els[names[j]]
      if (!shown(a) || !shown(b)) continue
      if (overlap(rect(a), rect(b))) overlaps.push(`${names[i]} x ${names[j]}`)
    }
  }
  const hitSelf = (el) => {
    if (!shown(el)) return null
    const r = rect(el)
    const hit = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2)
    return hit === el || el.contains(hit)
  }
  const ab = els.autoBrakeOff
  return {
    overlaps,
    visible: {
      faultBadge: shown(els.faultBadge), autoBrakeOff: shown(ab),
      fault: shown(els.fault), recentFault: shown(els.recentFault),
    },
    badgeHit: hitSelf(els.faultBadge),
    autoBrakeClipped: shown(ab) ? ab.scrollWidth > ab.clientWidth + 1 : null,
  }
}

for (const [orientation, viewport] of [
  ['横長', { width: 1280, height: 800 }],
  ['縦長', { width: 800, height: 1280 }],
]) {
  test(`(a) 異常の最中は異常の文・自動ブレーキなし・非常停止の板が重ならない（${orientation}）`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await gotoScreenWithLimiter(page, 'S11', {
      mode: 'MANUAL', state: 'RUN', zone: 'OUT', speed_limit: 'v_max', auto_brake: false,
    }, LIMITER_PASS)
    await setTestState(page, { state: 'PAUSE', pause_reason: 'fault' })
    await setTestFault(page, { active: true, fault_type: 'LIMITER_DEAD', severity: 'RECOVERABLE' })
    await expect(page.locator('.win.fault.show')).toBeVisible()
    await expect(page.locator('[data-testid="band-item"][data-key="LIMITER_DEAD"]')).toBeVisible()
    await expect(page.locator('#autoBrakeOff')).toBeVisible()

    const checks = await page.evaluate(overlapProbe)
    expect(checks.visible.fault, `${orientation}: 異常の知らせ`).toBe(true)
    expect(checks.visible.autoBrakeOff, `${orientation}: 自動ブレーキなし`).toBe(true)
    expect(checks.overlaps, `${orientation}: 重なり`).toEqual([])
    expect(checks.autoBrakeClipped, `${orientation}: 自動ブレーキなしの字が欠けた`).toBe(false)
  })

  test(`(b) 確認のあとは再表示ボタン・自動ブレーキなし・直近の異常・非常停止の板が重ならない（${orientation}）`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await gotoScreenWithLimiter(page, 'S11', {
      mode: 'MANUAL', state: 'RUN', zone: 'OUT', speed_limit: 'v_max', auto_brake: false,
    }, LIMITER_PASS)
    await setTestState(page, { state: 'PAUSE', pause_reason: 'fault' })
    await setTestFault(page, { active: true, fault_type: 'LIMITER_DEAD', severity: 'RECOVERABLE' })
    await expect(page.locator('.win.fault.show')).toBeVisible()
    await setTestFault(page, { active: false, fault_type: 'LIMITER_DEAD', severity: 'RECOVERABLE' })
    await page.evaluate((t) => window.__thSetTestFaultHistory({ records: [{
      fault_type: 'LIMITER_DEAD', started_at: t, duration_s: 0.1, ongoing: false,
      mode: 'MANUAL', state: 'RUN', severity: 'RECOVERABLE', outcome: 'PAUSE',
    }] }), T_NOW())
    await page.locator('.win.fault.show').getByTestId('w1-confirm').click()
    await expect(page.locator('#faultBadge.show')).toBeVisible()
    await expect(page.getByTestId('recent-fault')).toBeVisible()
    await expect(page.locator('#autoBrakeOff')).toBeVisible()

    const checks = await page.evaluate(overlapProbe)
    expect(checks.visible, `${orientation}: 3 つとも出ている`)
      .toMatchObject({ faultBadge: true, autoBrakeOff: true, recentFault: true })
    expect(checks.overlaps, `${orientation}: 重なり`).toEqual([])
    expect(checks.badgeHit, `${orientation}: 再表示ボタンの hit-test`).toBe(true)
    expect(checks.autoBrakeClipped, `${orientation}: 自動ブレーキなしの字が欠けた`).toBe(false)
  })
}
