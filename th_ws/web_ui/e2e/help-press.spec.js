// e2e/help-press.spec.js — ボタンの説明の出し方と「？」（Spec-webui §3.3.6。D141・D142）。
// 時間は page.clock で進める（待ち時間に頼らない）。指は CDP の本物のタッチ。
import { test, expect } from '@playwright/test'
import { gotoScreen, gotoWithState, setTestState, setTestStale, setTestFault } from './helpers.js'

const count = (page, name) => page.evaluate(
  (n) => (window.__thTriggerCalls ?? []).filter((c) => c.trigger === n).length, name)
const pops = (page) => page.locator('.help-pop')

async function center(locator) {
  const b = await locator.boundingBox()
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
}
const moveTo = async (page, locator) => { const c = await center(locator); await page.mouse.move(c.x, c.y) }

// 画面を開いてから時計を止め、runFor で進める
async function open(page, screen, mode, state) {
  await page.clock.install({ time: new Date('2026-01-01T00:00:00') })
  await gotoScreen(page, screen, { mode, state })
  await page.locator(`#${screen.toLowerCase()}`).waitFor()
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00'))
}
const openS13 = (page) => open(page, 'S13', 'TEACH_MANUAL', 'PAUSE')

async function finger(page) {
  const cdp = await page.context().newCDPSession(page)
  const send = (type, p) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [p] : [] })
  return {
    down: async (locator) => send('touchStart', await center(locator)),
    move: (p) => send('touchMove', p),
    up: () => send('touchEnd'),
    async hold(locator, ms) { await this.down(locator); await page.clock.runFor(ms); await this.up() },
    async tap(locator) { await this.down(locator); await this.up() },
  }
}

test.describe('指', () => {
  test.use({ hasTouch: true })

  test('1.9 秒で離すと押したことになる（説明は出ない）', async ({ page }) => {
    await openS13(page)
    const f = await finger(page)
    await f.hold(page.getByTestId('s13-save'), 1900)
    await expect.poll(() => count(page, 'ui.save')).toBe(1)
    await page.clock.runFor(1000)
    await expect(pops(page)).toHaveCount(0)
  })

  test('レーダーの表示範囲のスライダを動かしている間は、説明を出さない', async ({ page }) => {
    await open(page, 'S10', 'FOLLOW', 'SELECT')
    const f = await finger(page)
    const slider = page.getByTestId('radar-range-slider')
    const c = await center(slider)
    await f.down(slider)
    await f.move({ x: c.x + 40, y: c.y })
    await page.clock.runFor(2500)
    await expect(pops(page)).toHaveCount(0)
    await f.up()
    await f.down(slider)
    await page.clock.runFor(2100)
    await expect(page.getByTestId('help-s10-range')).toBeVisible()
    await f.up()
  })

  test('2.1 秒で説明が出て、指を離してもボタンは押されない。次のタップは効く', async ({ page }) => {
    await openS13(page)
    const f = await finger(page)
    const save = page.getByTestId('s13-save')
    await f.down(save)
    await page.clock.runFor(1900)
    await expect(pops(page)).toHaveCount(0)
    await page.clock.runFor(200)
    await expect(page.getByTestId('help-teach-save')).toBeVisible()
    await f.up()
    await expect(page.getByTestId('help-teach-save')).toBeVisible()
    expect(await count(page, 'ui.save')).toBe(0)
    await f.tap(save)
    await expect.poll(() => count(page, 'ui.save')).toBe(1)
    await expect(pops(page)).toHaveCount(0)
  })

  test('出したまま、ほかのボタンは 1 回で効き（送信 1 回）、説明は消える', async ({ page }) => {
    await openS13(page)
    const f = await finger(page)
    await f.hold(page.getByTestId('s13-save'), 2100)
    await expect(page.getByTestId('help-teach-save')).toBeVisible()
    await f.tap(page.getByTestId('s13-finish'))
    await expect.poll(() => count(page, 'ui.finish')).toBe(1)
    await expect(pops(page)).toHaveCount(0)
    expect(await count(page, 'ui.save')).toBe(0)
  })

  test('× で閉じる。ほかの所（主表示）を押しても閉じる', async ({ page }) => {
    await openS13(page)
    const f = await finger(page)
    await f.hold(page.getByTestId('s13-save'), 2100)
    await f.tap(page.locator('.help-close'))
    await expect(pops(page)).toHaveCount(0)
    await f.hold(page.getByTestId('s13-save'), 2100)
    await expect(pops(page)).toHaveCount(1)
    await f.tap(page.locator('#screenName'))
    await expect(pops(page)).toHaveCount(0)
  })

  test('説明は 1 度に 1 つ', async ({ page }) => {
    await openS13(page)
    const f = await finger(page)
    await f.hold(page.getByTestId('s13-save'), 2100)
    await f.hold(page.getByTestId('s13-finish'), 2100)
    await expect(pops(page)).toHaveCount(1)
    await expect(page.getByTestId('help-finish')).toBeVisible()
  })

  test('指が動いたら待つのをやめる。少しのぶれでは出る', async ({ page }) => {
    await openS13(page)
    const f = await finger(page)
    const save = page.getByTestId('s13-save')
    const c = await center(save)
    await f.down(save)
    await f.move({ x: c.x, y: c.y + 30 })
    await page.clock.runFor(2500)
    await expect(pops(page)).toHaveCount(0)
    await f.up()
    await f.down(save)
    await f.move({ x: c.x + 3, y: c.y + 3 })
    await page.clock.runFor(2100)
    await expect(pops(page)).toHaveCount(1)
    await f.up()
  })

  // Android のように長押しのあと click が来ない場合も、ほかのボタンと次の 1 回は効く
  test('指を離しても click が来なかったあと、ほかのボタンも同じボタンも 1 回で効く', async ({ page }) => {
    await openS13(page)
    const f = await finger(page)
    const save = page.getByTestId('s13-save')
    const c = await center(save)
    await f.down(save)
    await page.clock.runFor(2100)
    await f.move({ x: c.x - 300, y: c.y - 100 })
    await f.up()
    expect(await count(page, 'ui.save')).toBe(0)
    await f.tap(page.getByTestId('s13-finish'))
    await expect.poll(() => count(page, 'ui.finish')).toBe(1)
    await f.tap(save)
    await expect.poll(() => count(page, 'ui.save')).toBe(1)
  })

  test('押したまま別の指でほかの所を押しても、離したボタンは押されない', async ({ page }) => {
    await openS13(page)
    const f = await finger(page)
    await f.down(page.getByTestId('s13-save'))
    await page.clock.runFor(2100)
    const other = { pointerType: 'touch', pointerId: 99, isPrimary: false, bubbles: true }
    await page.locator('#screenName').dispatchEvent('pointerdown', other)
    await page.locator('#screenName').dispatchEvent('pointerup', other)
    await page.clock.runFor(1500)
    await f.up()
    await page.clock.runFor(100)
    expect(await count(page, 'ui.save')).toBe(0)
  })

  // 指の実機では少し動くとブラウザが pointercancel を出すことがある。ここは動きの判定だけを見る
  test('押した所から 10 px を超えて動いたら出ない。以内なら出る', async ({ page }) => {
    await openS13(page)
    const save = page.getByTestId('s13-save')
    const pen = { pointerType: 'pen', isPrimary: true, bubbles: true }
    for (const [dx, shown] of [[11, 0], [9, 1]]) {
      await save.dispatchEvent('pointerdown', { ...pen, clientX: 100, clientY: 100 })
      await save.dispatchEvent('pointermove', { ...pen, clientX: 100 + dx, clientY: 100 })
      await page.clock.runFor(2500)
      await expect(pops(page)).toHaveCount(shown)
      await save.dispatchEvent('pointerup', pen)
    }
  })

  test('長押しで OS のメニューを出さない', async ({ page }) => {
    await openS13(page)
    const f = await finger(page)
    await f.down(page.getByTestId('s13-save'))
    const prevented = await page.getByTestId('s13-save').evaluate((el) => {
      const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
      el.dispatchEvent(e)
      return e.defaultPrevented
    })
    expect(prevented).toBe(true)
    await f.up()
  })

  for (const [screen, mode, state, id] of [
    ['S11', 'MANUAL', 'RUN', 's11-stop-run-stop'],
    ['S13', 'TEACH_MANUAL', 'REC', 's13-stop-run-stop'],
    ['S10', 'FOLLOW', 'RUN', 's10-stop-run-stop'],
  ]) {
    test(`${screen} の「停止する」は長押ししても出ず、必ず 1 回送る`, async ({ page }) => {
      await open(page, screen, mode, state)
      const f = await finger(page)
      await f.hold(page.getByTestId(id), 3000)
      await expect.poll(() => count(page, 'ui.stop')).toBe(1)
      await expect(pops(page)).toHaveCount(0)
    })
  }

  test('S-21 の「中断」（止める操作）は対象外。長押ししても 1 回送る', async ({ page }) => {
    await open(page, 'S21', 'PANEL_NAV', 'NAV')
    const abort = page.getByTestId('s21-abort')
    await expect(abort).not.toHaveAttribute('aria-disabled', 'true')
    const f = await finger(page)
    await f.hold(abort, 3000)
    await expect.poll(() => count(page, 'ui.abort')).toBe(1)
    await expect(pops(page)).toHaveCount(0)
  })

  test('説明が出ている間も非常停止は 1 回で効く', async ({ page }) => {
    await openS13(page)
    const f = await finger(page)
    await f.hold(page.getByTestId('s13-save'), 2100)
    await f.tap(page.locator('#estopBtn'))
    await expect(page.locator('#estopBtn')).toHaveClass(/engaged/)
    await expect(pops(page)).toHaveCount(0)
  })

  // 時計を止めない。本物の Chrome は長押しのあと指を離すと click を出すので、それを捨てていること
  test('時計を止めない本物の長押しでも、指を離してボタンは押されない', async ({ page }) => {
    await gotoScreen(page, 'S13', { mode: 'TEACH_MANUAL', state: 'PAUSE' })
    await page.evaluate(() => window.addEventListener('click', () => { window.__clicked = true }, true))
    const f = await finger(page)
    await f.down(page.getByTestId('s13-save'))
    await expect(page.getByTestId('help-teach-save')).toBeVisible({ timeout: 4000 })
    await f.up()
    await page.waitForTimeout(300)
    expect(await count(page, 'ui.save')).toBe(0)
  })

  test('S-40 の「やめる」「戻る」（校正を止める）は対象外', async ({ page }) => {
    await gotoScreen(page, 'S40', { mode: 'CALIB', state: 'IDLE' })
    await expect(page.getByTestId('s40-abort')).toBeVisible()
    for (const id of ['s40-abort', 's40-back']) {
      expect(await page.getByTestId(id).evaluate((el) => !!el.closest('[data-help-key]'))).toBe(false)
    }
  })

  test('押せない（disabled の）ボタンでも説明は出る', async ({ page }) => {
    await openS13(page)
    await setTestStale(page, true)
    const finish = page.getByTestId('s13-finish')
    await expect(finish).toBeDisabled()
    const f = await finger(page)
    await f.hold(finish, 2100)
    await expect(page.getByTestId('help-finish')).toBeVisible()
  })

  test('理由つきで押せないボタンは、長押しでは理由を出さず説明を出す', async ({ page }) => {
    await open(page, 'S30', 'OPCHECK', 'IDLE')
    const abort = page.getByTestId('s30-abort')
    await expect(abort).toHaveAttribute('aria-disabled', 'true')
    const f = await finger(page)
    await f.hold(abort, 2100)
    await expect(page.getByTestId('help-s30-abort')).toBeVisible()
    await expect(page.locator('.reason-bubble')).toHaveCount(0)
  })

  test('画面が変わる・ボタンが消える・窓が出ると消える', async ({ page }) => {
    await openS13(page)
    const f = await finger(page)
    const save = page.getByTestId('s13-save')
    await f.hold(save, 2100)
    await page.getByTestId('s13-save').evaluate((el) => el.closest('.help-wrap').remove())
    await expect(pops(page)).toHaveCount(0)
    await f.hold(page.getByTestId('s13-finish'), 2100)
    await expect(pops(page)).toHaveCount(1)
    await setTestFault(page, { active: true, fault_type: 'LIDAR_LOST', severity: 'RECOVERABLE' })
    await page.clock.runFor(100)
    await expect(page.locator('.win.show')).toHaveCount(1)
    await expect(pops(page)).toHaveCount(0)
  })
})

test.describe('マウス', () => {
  test('1.9 秒では出ず、2 秒で出る。外すと消える。× は無い', async ({ page }) => {
    await openS13(page)
    await moveTo(page, page.getByTestId('s13-save'))
    await page.clock.runFor(1900)
    await expect(pops(page)).toHaveCount(0)
    await page.clock.runFor(200)
    await expect(page.getByTestId('help-teach-save')).toBeVisible()
    await expect(page.locator('.help-close')).toHaveCount(0)
    await page.mouse.move(5, 300)
    await expect(pops(page)).toHaveCount(0)
  })

  test('出たまま押すと 1 回で効き、消える', async ({ page }) => {
    await openS13(page)
    await moveTo(page, page.getByTestId('s13-save'))
    await page.clock.runFor(2100)
    await expect(pops(page)).toHaveCount(1)
    await page.mouse.down()
    await page.mouse.up()
    await expect.poll(() => count(page, 'ui.save')).toBe(1)
    await expect(pops(page)).toHaveCount(0)
  })

  test('説明の箱はヘッダ・右列に重ならない', async ({ page }) => {
    await openS13(page)
    await moveTo(page, page.getByTestId('s13-save'))
    await page.clock.runFor(2100)
    const pop = await pops(page).boundingBox()
    const hdr = await page.locator('#hdr').boundingBox()
    const main = await page.locator('#s13 [data-pos="main"]').boundingBox()
    expect(pop.y).toBeGreaterThanOrEqual(hdr.y + hdr.height)
    expect(pop.x).toBeGreaterThanOrEqual(main.x)
    expect(pop.x + pop.width).toBeLessThanOrEqual(main.x + main.width)
    expect(pop.y).toBeGreaterThanOrEqual(main.y)
  })
})

test('S-50 で切ると出ない。data-help-key は残り、「？」は切ってあると言う', async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem('th.helpShown', '0'))
  await openS13(page)
  await expect(page.locator('[data-help-key="teach-save"]')).toHaveCount(1)
  await moveTo(page, page.getByTestId('s13-save'))
  await page.clock.runFor(3000)
  await expect(pops(page)).toHaveCount(0)
  await page.getByTestId('help-q').click()
  await expect(page.locator('#stateBand [data-key="help_hint"]'))
    .toHaveText('ボタンの説明は「設定」で切っています')
})

test.describe('「？」', () => {
  for (const [screen, mode, state] of [
    ['S00', 'IDLE', 'NONE'], ['S01', 'IDLE', 'NONE'], ['S10', 'FOLLOW', 'PAUSE'], ['S11', 'MANUAL', 'PAUSE'],
    ['S12', 'TEACH_FOLLOW', 'PAUSE'], ['S13', 'TEACH_MANUAL', 'PAUSE'], ['S14', 'REPLAY', 'PAUSE'],
    ['S20', 'PREP', 'MAPPING'], ['S21', 'AT_HOME', 'IDLE'], ['S30', 'OPCHECK', 'IDLE'],
    ['S31', 'OPCHECK', 'REPAIR'], ['S40', 'CALIB', 'IDLE'], ['S50', 'IDLE', 'NONE'],
  ]) {
    test(`${screen}: 操作バーの右端にある`, async ({ page }) => {
      await gotoScreen(page, screen, { mode, state })
      const q = page.getByRole('button', { name: '使い方' })
      await expect(q).toBeVisible()
      const b = await q.boundingBox()
      const bar = await page.locator('.opbar').boundingBox()
      expect(b.x + b.width).toBeLessThanOrEqual(bar.x + bar.width + 1)
      expect(b.x + b.width).toBeGreaterThan(bar.x + bar.width - 30)
      expect(b.y).toBeGreaterThanOrEqual(bar.y)
      expect(b.y + b.height).toBeLessThanOrEqual(bar.y + bar.height + 1)
    })
  }

  test('押すと帯に一言が出て、数秒で消える', async ({ page }) => {
    await openS13(page)
    await page.getByTestId('help-q').click()
    const hint = page.locator('#stateBand [data-key="help_hint"]')
    await expect(hint).toHaveText('調べたいボタンを 2 秒長押しすると説明が出ます')
    await page.clock.runFor(4800)
    await expect(hint).toHaveCount(1)
    await page.clock.runFor(400)
    await expect(hint).toHaveCount(0)
  })
})

// 知らせが出ていても、「？」を押したら必ず何か返す。知らせは隠さず、縮めない
for (const [dir, viewport] of [['横長', { width: 1280, height: 720 }], ['縦長', { width: 800, height: 1280 }]]) {
  test.describe(`知らせと「？」の一言（${dir}）`, () => {
    test.use({ viewport })
    for (const [name, types, inBand] of [
      ['1 件なら帯に並ぶ', ['LIDAR_LOST'], true], ['入らなければ「？」のそばに出す', ['LIDAR_LOST', 'ESP32_DISCONNECTED'], false],
    ]) {
      for (const [screen, mode, state] of [['S01', 'IDLE', 'NONE'], ['S13', 'TEACH_MANUAL', 'PAUSE']]) {
        test(`${screen}: ${name}`, async ({ page }) => {
          await open(page, screen, mode, state)
          await page.evaluate((t) => window.__thSetTestActiveFaults({ types: t }), types)
          await page.clock.runFor(300)
          const names = () => page.locator('#stateBand .bi:not([data-key="help_hint"]) .bi-name').evaluateAll((els) => els.map((e) => [e.textContent, getComputedStyle(e).fontSize]))
          const before = await names()
          expect(before).toHaveLength(types.length === 1 ? 1 : 3)
          await page.getByTestId('help-q').click()
          const hint = page.locator('#stateBand [data-key="help_hint"]')
          const aside = page.getByTestId('help-aside')
          await expect(inBand ? hint : aside).toBeVisible()
          await expect(inBand ? hint : aside).toHaveText('調べたいボタンを 2 秒長押しすると説明が出ます')
          if (inBand) await expect(aside).toHaveCount(0)
          else await expect(hint).toBeHidden()
          expect((await names()).map((n) => n[0])).toEqual(before.map((n) => n[0]))
          if (!inBand) {
            expect(await names()).toEqual(before)
            const a = await aside.boundingBox()
            expect(a.y).toBeGreaterThanOrEqual((await page.locator('#hdr').boundingBox()).height - 1)
            expect(a.x + a.width).toBeLessThanOrEqual(viewport.width)
          }
          await page.clock.runFor(5500)
          await expect(hint).toHaveCount(0)
          await expect(aside).toHaveCount(0)
        })
      }
    }
  })
}

test('「？」の一言は、画面を移ったらすぐ消える', async ({ page }) => {
  await open(page, 'S01', 'IDLE', 'NONE')
  await page.getByTestId('help-q').click()
  const hint = page.locator('#stateBand [data-key="help_hint"]')
  await expect(hint).toBeVisible()
  await setTestState(page, { mode: 'MANUAL', state: 'PAUSE' })
  await page.clock.runFor(100)
  await expect(page.locator('#s11')).toBeVisible()
  await expect(hint).toHaveCount(0)
})
