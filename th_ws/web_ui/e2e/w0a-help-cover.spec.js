// e2e/w0a-help-cover.spec.js — ヘルプの吹き出しで次のボタンを押し損ねない（§3.3.6。Issue #78 の一部）。
// locator.click() は重なりを避けて待つので、覆われたまま押す場面は座標の mouse で再現する。
// 出るまでは 2 秒（D141）。時間は page.clock で進める。指の出し方と押した扱いは help-press.spec.js。
import { test, expect } from '@playwright/test'
import { gotoScreen, setTestState } from './helpers.js'

const calls = (page) => page.evaluate(() => (window.__thTriggerCalls ?? []).map((c) => c.trigger))
const count = async (page, name) => (await calls(page)).filter((t) => t === name).length

async function center(locator) {
  const b = await locator.boundingBox()
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
}
const moveTo = async (page, locator) => { const c = await center(locator); await page.mouse.move(c.x, c.y) }
const press = async (page) => { await page.mouse.down(); await page.mouse.up() }
const pops = (page) => page.locator('.help-pop')

async function open(page, screen, mode, state) {
  await page.clock.install({ time: new Date('2026-01-01T00:00:00') })
  await gotoScreen(page, screen, { mode, state })
  await page.locator(`#${screen.toLowerCase()}`).waitFor()
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00'))
}
const openS13 = (page, state) => open(page, 'S13', 'TEACH_MANUAL', state)
// 出るはずの時間を過ぎるまで進める
const wait = (page) => page.clock.runFor(2500)

test('S-12: 停止する→保存が 1 回ずつで届く（吹き出しに覆われない）', async ({ page }) => {
  await open(page, 'S12', 'TEACH_FOLLOW', 'REC')
  await moveTo(page, page.getByTestId('s12-stop-run-stop'))
  await wait(page)
  await press(page)
  await setTestState(page, { state: 'PAUSE' })
  await wait(page)
  await moveTo(page, page.getByTestId('s12-save'))
  await press(page)
  await expect.poll(() => count(page, 'ui.save')).toBe(1)
  expect(await count(page, 'ui.stop')).toBe(1)
})

test('ホバーの説明が出たまま別のボタンへ移ると消え、その 1 回で効く', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await open(page, 'S12', 'TEACH_FOLLOW', 'PAUSE')
  const high = page.locator('#s12 .spd button', { hasText: '高速' })
  await expect(high).not.toHaveClass(/\bon\b/)
  await moveTo(page, page.getByTestId('s12-save'))
  await wait(page)
  await expect(page.getByTestId('help-teach-save')).toBeVisible()
  // マウスで出た説明には × を出さない
  await expect(page.locator('.help-close')).toHaveCount(0)
  await moveTo(page, high)
  await press(page)
  await expect(high).toHaveClass(/\bon\b/)
  await expect(pops(page)).toHaveCount(0)
})

test('出る前に押すと出ない。出たあとに押すと消え、重ねたままでは出ない。重ね直すと出る', async ({ page }) => {
  await openS13(page, 'PAUSE')
  const save = page.getByTestId('s13-save')
  // 出る前（0.2 秒）に押す
  await moveTo(page, save)
  await page.clock.runFor(200)
  await press(page)
  await wait(page)
  await expect(pops(page)).toHaveCount(0)
  expect(await count(page, 'ui.save')).toBe(1)
  // 重ね直すと出る
  await page.mouse.move(0, 0)
  await moveTo(page, save)
  await wait(page)
  await expect(page.getByTestId('help-teach-save')).toBeVisible()
  // 出たあとに押すと消え、重ねたままでは出ない
  await press(page)
  await expect(pops(page)).toHaveCount(0)
  await wait(page)
  await expect(pops(page)).toHaveCount(0)
  expect(await count(page, 'ui.save')).toBe(2)
  await page.mouse.move(0, 0)
  await moveTo(page, save)
  await wait(page)
  await expect(page.getByTestId('help-teach-save')).toBeVisible()
})

test('押しっぱなしの間も出ない（出る前に押した場合）', async ({ page }) => {
  await openS13(page, 'PAUSE')
  await moveTo(page, page.getByTestId('s13-save'))
  await page.clock.runFor(200)
  await page.mouse.down()
  await wait(page)
  await expect(pops(page)).toHaveCount(0)
  await page.mouse.up()
})

test('ペンの押しっぱなしは 2 秒で出る（下の 2 件の対照）', async ({ page }) => {
  await openS13(page, 'PAUSE')
  await page.getByTestId('s13-save').dispatchEvent('pointerdown', { pointerType: 'pen', isPrimary: true, bubbles: true })
  await wait(page)
  await expect(page.getByTestId('help-teach-save')).toBeVisible()
})

// ペンは離れてもボタンの上に残る（pointerleave が来ない）ので、up と cancel だけで取り消す。
for (const end of ['pointerup', 'pointercancel']) {
  test(`ペンの長押しの途中の ${end} では出ない`, async ({ page }) => {
    await openS13(page, 'PAUSE')
    const save = page.getByTestId('s13-save')
    await save.dispatchEvent('pointerdown', { pointerType: 'pen', isPrimary: true, bubbles: true })
    await page.clock.runFor(100)
    await save.dispatchEvent(end, { pointerType: 'pen', bubbles: true })
    await wait(page)
    await expect(pops(page)).toHaveCount(0)
  })
}

test('右ボタンで押しても消える', async ({ page }) => {
  await openS13(page, 'PAUSE')
  await moveTo(page, page.getByTestId('s13-save'))
  await wait(page)
  await expect(page.getByTestId('help-teach-save')).toBeVisible()
  await page.mouse.down({ button: 'right' })
  await page.mouse.up({ button: 'right' })
  await expect(pops(page)).toHaveCount(0)
})

test('重ねている間にボタンが disabled になっても、外したら残らない', async ({ page }) => {
  await openS13(page, 'PAUSE')
  const finish = page.getByTestId('s13-finish')
  const disable = () => finish.evaluate((el) => { el.disabled = true })
  // 出たあとに disabled
  await moveTo(page, finish)
  await wait(page)
  await expect(page.getByTestId('help-finish')).toBeVisible()
  await disable()
  await page.mouse.move(600, 600)
  await expect(pops(page)).toHaveCount(0)
  // disabled になってからボタンの上で動いて、外へ出る
  await finish.evaluate((el) => { el.disabled = false })
  await page.mouse.move(0, 0)
  await moveTo(page, finish)
  await wait(page)
  await expect(page.getByTestId('help-finish')).toBeVisible()
  await disable()
  const c = await center(finish)
  await page.mouse.move(c.x + 5, c.y + 3)
  await page.mouse.move(600, 600)
  await expect(pops(page)).toHaveCount(0)
  // 出る前に disabled
  await finish.evaluate((el) => { el.disabled = false })
  await page.mouse.move(0, 0)
  await moveTo(page, finish)
  await disable()
  await page.mouse.move(600, 600)
  await wait(page)
  await expect(pops(page)).toHaveCount(0)
})

for (const [screen, mode, state, id] of [
  ['S10', 'FOLLOW', 'RUN', 's10-stop-run-stop'],
  ['S12', 'TEACH_FOLLOW', 'REC', 's12-stop-run-stop'],
]) {
  test(`${screen} の「停止する」には、重ねても出ない`, async ({ page }) => {
    await open(page, screen, mode, state)
    await moveTo(page, page.getByTestId(id))
    await wait(page)
    await expect(pops(page)).toHaveCount(0)
  })
}

test('ペンをかざしただけ（触れていない）では出ない', async ({ page }) => {
  await openS13(page, 'PAUSE')
  await page.getByTestId('s13-save').dispatchEvent('pointerover', { pointerType: 'pen', bubbles: true })
  await wait(page)
  await expect(pops(page)).toHaveCount(0)
})

test('吹き出しが出ている間も非常停止は 1 回で効く', async ({ page }) => {
  await openS13(page, 'PAUSE')
  await moveTo(page, page.getByTestId('s13-save'))
  await wait(page)
  await expect(page.getByTestId('help-teach-save')).toBeVisible()
  await moveTo(page, page.locator('#estopBtn'))
  await press(page)
  await expect(page.locator('#estopBtn')).toHaveClass(/engaged/)
})

test.describe('タッチ', () => {
  test.use({ hasTouch: true })

  const touch = async (page) => {
    const cdp = await page.context().newCDPSession(page)
    return (type, p) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [p] : [] })
  }

  test('短いタップは 1 回で効き、あとから吹き出しが出ない', async ({ page }) => {
    await openS13(page, 'PAUSE')
    const c = await center(page.getByTestId('s13-save'))
    await page.touchscreen.tap(c.x, c.y)
    await wait(page)
    await expect(pops(page)).toHaveCount(0)
    expect(await count(page, 'ui.save')).toBe(1)
  })

  test('長押しでは出て残り、× で閉じる', async ({ page }) => {
    await openS13(page, 'PAUSE')
    const send = await touch(page)
    await send('touchStart', await center(page.getByTestId('s13-save')))
    await page.clock.runFor(2100)
    await send('touchEnd')
    await wait(page)
    await expect(page.getByTestId('help-teach-save')).toBeVisible()
    // × を押した click は × に届く（pointerdown で先に消すと下の部品へ抜ける）
    await page.evaluate(() => document.addEventListener('click', (e) => { window.__lastClick = e.target.className }, true))
    const x = await center(page.locator('.help-close'))
    await page.touchscreen.tap(x.x, x.y)
    await expect(pops(page)).toHaveCount(0)
    expect(await page.evaluate(() => window.__lastClick)).toBe('help-close')
  })

  test('長押しで出た吹き出しは、マウスを重ねて外しても × 付きで残る', async ({ page }) => {
    await openS13(page, 'PAUSE')
    const send = await touch(page)
    const save = page.getByTestId('s13-save')
    await send('touchStart', await center(save))
    await page.clock.runFor(2100)
    await send('touchEnd')
    await page.mouse.move(0, 0)
    await moveTo(page, save)
    await wait(page)
    await page.mouse.move(0, 0)
    await expect(page.locator('.help-close')).toBeVisible()
  })

  test('長押しの途中で取り消された指（pointercancel）では出ない', async ({ page }) => {
    await openS13(page, 'PAUSE')
    const send = await touch(page)
    await send('touchStart', await center(page.getByTestId('s13-save')))
    await page.clock.runFor(200)
    await send('touchCancel')
    await wait(page)
    await expect(pops(page)).toHaveCount(0)
  })

  for (const [screen, mode, state, id] of [
    ['S10', 'FOLLOW', 'RUN', 's10-stop-run-stop'],
    ['S12', 'TEACH_FOLLOW', 'REC', 's12-stop-run-stop'],
  ]) {
    test(`${screen} の「停止する」は長押ししても出ない`, async ({ page }) => {
      await open(page, screen, mode, state)
      const send = await touch(page)
      await send('touchStart', await center(page.getByTestId(id)))
      await wait(page)
      await expect(pops(page)).toHaveCount(0)
      await send('touchEnd')
    })
  }
})
