// e2e/w0a-help-cover.spec.js — ヘルプの吹き出しで次のボタンを押し損ねない（§3.3.6。Issue #78 の一部）。
// locator.click() は重なりを避けて待つので、覆われたまま押す場面は座標の mouse で再現する。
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

async function openS13(page, state) {
  await gotoScreen(page, 'S13', { mode: 'TEACH_MANUAL', state })
  await page.locator('#s13').waitFor()
}

test('S-13: 停止する→保存が 1 回ずつで届く（吹き出しに覆われない）', async ({ page }) => {
  await openS13(page, 'REC')
  await moveTo(page, page.getByTestId('s13-stop-run-stop'))
  await page.waitForTimeout(1000)
  await press(page)
  await setTestState(page, { state: 'PAUSE' })
  await page.waitForTimeout(1000)
  await moveTo(page, page.getByTestId('s13-save'))
  await press(page)
  await expect.poll(() => count(page, 'ui.save')).toBe(1)
  expect(await count(page, 'ui.stop')).toBe(1)
})

test('ホバーの吹き出しが覆う別のボタンは、その 1 回で効き、吹き出しは消える', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await gotoScreen(page, 'S12', { mode: 'TEACH_FOLLOW', state: 'PAUSE' })
  const save = page.getByTestId('s12-save')
  const high = page.locator('#s12 .spd button', { hasText: '高速' })
  await expect(high).not.toHaveClass(/\bon\b/)
  await moveTo(page, save)
  await expect(page.getByTestId('help-save')).toBeVisible()
  const pop = await page.getByTestId('help-save').boundingBox()
  const c = await center(high)
  // 重なりが実際にあること
  expect(c.x).toBeGreaterThan(pop.x)
  expect(c.x).toBeLessThan(pop.x + pop.width)
  expect(c.y).toBeGreaterThan(pop.y)
  expect(c.y).toBeLessThan(pop.y + pop.height)
  // マウスで出た吹き出しには × を出さない
  await expect(page.locator('.help-close')).toHaveCount(0)
  await page.mouse.move(c.x, c.y)
  await press(page)
  await expect(high).toHaveClass(/\bon\b/)
  await expect(pops(page)).toHaveCount(0)
})

test('出る前に押すと出ない。出たあとに押すと消え、重ねたままでは出ない。重ね直すと出る', async ({ page }) => {
  await openS13(page, 'PAUSE')
  const save = page.getByTestId('s13-save')
  // 出る前（0.2 秒）に押す
  await moveTo(page, save)
  await page.waitForTimeout(200)
  await press(page)
  await page.waitForTimeout(1000)
  await expect(pops(page)).toHaveCount(0)
  expect(await count(page, 'ui.save')).toBe(1)
  // 重ね直すと出る
  await page.mouse.move(0, 0)
  await moveTo(page, save)
  await expect(page.getByTestId('help-save')).toBeVisible()
  // 出たあとに押すと消え、重ねたままでは出ない
  await press(page)
  await expect(pops(page)).toHaveCount(0)
  await page.waitForTimeout(1000)
  await expect(pops(page)).toHaveCount(0)
  expect(await count(page, 'ui.save')).toBe(2)
  await page.mouse.move(0, 0)
  await moveTo(page, save)
  await expect(page.getByTestId('help-save')).toBeVisible()
})

test('押しっぱなしの間も出ない（出る前に押した場合）', async ({ page }) => {
  await openS13(page, 'PAUSE')
  await moveTo(page, page.getByTestId('s13-save'))
  await page.waitForTimeout(200)
  await page.mouse.down()
  await page.waitForTimeout(1000)
  await expect(pops(page)).toHaveCount(0)
  await page.mouse.up()
})

// ペンは離れてもボタンの上に残る（pointerleave が来ない）ので、up と cancel だけで取り消す。
for (const end of ['pointerup', 'pointercancel']) {
  test(`ペンの長押しの途中の ${end} では出ない`, async ({ page }) => {
    await openS13(page, 'PAUSE')
    const save = page.getByTestId('s13-save')
    await save.dispatchEvent('pointerdown', { pointerType: 'pen', bubbles: true })
    await page.waitForTimeout(100)
    await save.dispatchEvent(end, { pointerType: 'pen', bubbles: true })
    await page.waitForTimeout(900)
    await expect(pops(page)).toHaveCount(0)
  })
}

test('右ボタンで押しても消える', async ({ page }) => {
  await openS13(page, 'PAUSE')
  await moveTo(page, page.getByTestId('s13-save'))
  await expect(page.getByTestId('help-save')).toBeVisible()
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
  await expect(page.getByTestId('help-finish')).toBeVisible()
  await disable()
  await page.mouse.move(600, 600)
  await expect(pops(page)).toHaveCount(0)
  // disabled になってからボタンの上で動いて、外へ出る
  await finish.evaluate((el) => { el.disabled = false })
  await page.mouse.move(0, 0)
  await moveTo(page, finish)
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
  await page.waitForTimeout(1000)
  await expect(pops(page)).toHaveCount(0)
})

for (const [screen, mode, state, id] of [
  ['S11', 'MANUAL', 'RUN', 's11-stop-run-stop'],
  ['S13', 'TEACH_MANUAL', 'REC', 's13-stop-run-stop'],
]) {
  test(`${screen} の「停止する」には、重ねても出ない`, async ({ page }) => {
    await gotoScreen(page, screen, { mode, state })
    await moveTo(page, page.getByTestId(id))
    await page.waitForTimeout(1200)
    await expect(pops(page)).toHaveCount(0)
  })
}

test('ペンをかざしただけ（触れていない）では出ない', async ({ page }) => {
  await openS13(page, 'PAUSE')
  await page.getByTestId('s13-save').dispatchEvent('pointerover', { pointerType: 'pen', bubbles: true })
  await page.waitForTimeout(1000)
  await expect(pops(page)).toHaveCount(0)
})

test('吹き出しが出ている間も非常停止は 1 回で効く', async ({ page }) => {
  await openS13(page, 'PAUSE')
  await moveTo(page, page.getByTestId('s13-save'))
  await expect(page.getByTestId('help-save')).toBeVisible()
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
    await page.waitForTimeout(1200)
    await expect(pops(page)).toHaveCount(0)
    expect(await count(page, 'ui.save')).toBe(1)
  })

  test('長押しでは出て残り、× で閉じる', async ({ page }) => {
    await openS13(page, 'PAUSE')
    const send = await touch(page)
    await send('touchStart', await center(page.getByTestId('s13-save')))
    await page.waitForTimeout(900)
    await send('touchEnd')
    await page.waitForTimeout(800)
    await expect(page.getByTestId('help-save')).toBeVisible()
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
    await page.waitForTimeout(900)
    await send('touchEnd')
    await page.mouse.move(0, 0)
    await moveTo(page, save)
    await page.waitForTimeout(1000)
    await page.mouse.move(0, 0)
    await expect(page.locator('.help-close')).toBeVisible()
  })

  test('長押しの途中で取り消された指（pointercancel）では出ない', async ({ page }) => {
    await openS13(page, 'PAUSE')
    const send = await touch(page)
    await send('touchStart', await center(page.getByTestId('s13-save')))
    await page.waitForTimeout(200)
    await send('touchCancel')
    await page.waitForTimeout(900)
    await expect(pops(page)).toHaveCount(0)
  })

  for (const [screen, mode, state, id] of [
    ['S11', 'MANUAL', 'RUN', 's11-stop-run-stop'],
    ['S13', 'TEACH_MANUAL', 'REC', 's13-stop-run-stop'],
  ]) {
    test(`${screen} の「停止する」は長押ししても出ない`, async ({ page }) => {
      await gotoScreen(page, screen, { mode, state })
      const send = await touch(page)
      await send('touchStart', await center(page.getByTestId(id)))
      await page.waitForTimeout(900)
      await expect(pops(page)).toHaveCount(0)
      await send('touchEnd')
    })
  }
})
