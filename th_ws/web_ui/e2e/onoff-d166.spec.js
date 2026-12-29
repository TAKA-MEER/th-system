// e2e/onoff-d166.spec.js — 「切│入」の切り替え（D166）・メニューの見出し（D169）・設定の行（D171）。Spec-webui §3.3.7・§3.3・§3.15。
import { test, expect } from '@playwright/test'
import { gotoScreen, gotoScreenWithOnsite, gotoScreenWithSpeaker, gotoScreenWithDevMode, gotoScreenWithParams, setTestState, setTestDevMode, stubSetFlag, setFlagCalls, speakerParamCalls, devParamCalls, paramsSetCalls } from './helpers.js'

const PREP = { mode: 'PREP', state: 'MAPPING', tracker_enabled: false, auto_brake: false }
const SPEAKER = { cue: { cue: 'none', enabled: false, volume: 60, manual_chime: true, test: false, rpi_ok: true }, status: null }
const pressed = (page, id) => page.getByTestId(id).evaluateAll((els) => els.map((e) => e.getAttribute('aria-pressed')))
const sides = async (page, id) => [...await pressed(page, `${id}-off`), ...await pressed(page, `${id}-on`)]
const rect = (page, id) => page.getByTestId(id).evaluate((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height] })
const rects = async (page, id) => [await rect(page, id), await rect(page, `${id}-off`), await rect(page, `${id}-on`)]
// 中の面の見た目。沈んだ量・影・色（切り替わりの動きが終わるのを待ってから読む）
const face = async (page, id) => {
  await page.waitForTimeout(180)
  return page.getByTestId(id).locator('.onoff-face').evaluate((e) => {
    const c = getComputedStyle(e)
    return { sunk: new DOMMatrix(c.transform).m42, raised: /(^|, )rgb[^,]*(, [\d.]+){2,3}\) 0px 5px/.test(c.boxShadow), bg: c.backgroundColor }
  })
}
const openPrep = (page, state = {}) => gotoScreenWithOnsite(page, 'S20', { ...PREP, ...state }, { mappingActive: true })
async function openSettings(page, sec) {
  await page.getByTestId('s01-open-settings').click()
  await page.getByTestId(`s50-sec-${sec}`).click()
}

test('選んでいる側は沈んで濃く、反対側は浮く。左が切・右が入', async ({ page }) => {
  await openPrep(page)
  const id = 's20-person-detect'
  expect(await sides(page, id)).toEqual(['true', 'false'])
  const [, off, on] = await rects(page, id)
  expect(off[0] + off[2]).toBeLessThanOrEqual(on[0])
  const [sel, other] = [await face(page, `${id}-off`), await face(page, `${id}-on`)]
  expect(sel).toMatchObject({ sunk: 5, raised: false })
  expect(other).toMatchObject({ sunk: 0, raised: true })
  expect(sel.bg).not.toBe(other.bg)
})

test('断られたら元の側のまま。受け付けられても、機体の状態が変わるまで選んだ見た目にしない', async ({ page }) => {
  for (const accepted of [false, true]) {
    await stubSetFlag(page, { tracker_enabled: { accepted, reject_reason_key: accepted ? null : 'unsupported' } })
    await openPrep(page)
    const id = 's20-person-detect'
    const before = await rects(page, id)
    await page.getByTestId(`${id}-on`).click()
    await page.mouse.move(0, 0)
    expect((await setFlagCalls(page)).map((c) => [c.flag, c.value])).toEqual([['tracker_enabled', true]])
    expect(await sides(page, id), `accepted=${accepted}`).toEqual(['true', 'false'])
    expect(await face(page, `${id}-on`)).toMatchObject({ sunk: 0, raised: true })
    await setTestState(page, { tracker_enabled: true })
    expect(await sides(page, id)).toEqual(['false', 'true'])
    expect(await rects(page, id), '切り替えで枠が動いた').toEqual(before)
  }
})

test('押している間は面だけが沈み、枠と押す所は動かず、選んだ色にもならない', async ({ page }) => {
  await openPrep(page)
  const id = 's20-person-detect'
  const before = await rects(page, id)
  const up = await face(page, `${id}-on`)
  const [, , r] = before
  await page.mouse.move(r[0] + r[2] / 2, r[1] + r[3] / 2)
  await page.mouse.down()
  const down = await face(page, `${id}-on`)
  expect(down).toMatchObject({ sunk: 5, raised: false, bg: up.bg })
  expect(await rects(page, id)).toEqual(before)
  await page.mouse.up()
})

test('選んでいる側を押しても何も送らない', async ({ page }) => {
  await openPrep(page)
  await page.getByTestId('s20-person-detect-off').click()
  await page.getByTestId('s20-auto-brake-off').click()
  expect(await setFlagCalls(page)).toEqual([])
})

test('押せない間は両側とも浮かず灰色で、選んでいる側は分かる。枠は動かない', async ({ page }) => {
  await gotoScreen(page, 'S11', { mode: 'MANUAL', state: 'RUN', auto_brake: false })
  const id = 's11-auto-brake'
  const box = [await rect(page, `${id}-sides`), await rect(page, `${id}-on`)]
  const live = await face(page, `${id}-off`)
  await page.getByTestId(`${id}-sides`).locator('button').evaluateAll((els) => els.forEach((e) => { e.disabled = true }))
  const [sel, other] = [await face(page, `${id}-off`), await face(page, `${id}-on`)]
  expect(sel).toMatchObject({ sunk: 5, raised: false })
  expect(other).toMatchObject({ sunk: 5, raised: false })
  expect(sel.bg).not.toBe(other.bg)
  expect(sel.bg).not.toBe(live.bg)
  expect([await rect(page, `${id}-sides`), await rect(page, `${id}-on`)]).toEqual(box)
})

test('キーボードで押せる（Tab で両側に移り、Enter・Space で送る）', async ({ page }) => {
  await stubSetFlag(page, { tracker_enabled: { accepted: true } })
  await openPrep(page)
  await page.getByTestId('s20-person-detect-off').focus()
  await page.keyboard.press('Tab')
  await expect(page.getByTestId('s20-person-detect-on')).toBeFocused()
  expect(await page.getByTestId('s20-person-detect-on').locator('.onoff-face').evaluate((e) => getComputedStyle(e).outlineStyle)).toBe('solid')
  await page.keyboard.press('Enter')
  await setTestState(page, { tracker_enabled: true })
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Space')
  expect((await setFlagCalls(page)).map((c) => c.value)).toEqual([true, false])
})

test('読み上げで、何の切り替えかと選んでいる側が分かる', async ({ page }) => {
  await openPrep(page)
  for (const name of ['人検出', '自動ブレーキ']) {
    const g = page.getByRole('group', { name, exact: true })
    await expect(g.getByRole('button', { name: '切', pressed: true })).toBeVisible()
    await expect(g.getByRole('button', { name: '入', pressed: false })).toBeVisible()
  }
})

test('切り替えられない間は、人検出の切│入が両側とも押せず、送信も 0 件（S-20・S-21）', async ({ page }) => {
  for (const [scr, state, id] of [
    ['S20', { mode: 'PREP', state: 'REGISTER', tracker_enabled: true, auto_brake: false }, 's20-person-detect'],
    ['S21', { mode: 'SUMMON', state: 'POINT', tracker_enabled: true, auto_brake: true }, 's21-tracker'],
  ]) {
    await gotoScreenWithOnsite(page, scr, state, scr === 'S20' ? { mappingActive: true } : {})
    await expect(page.getByTestId(`${id}-off`), scr).toBeDisabled()
    await expect(page.getByTestId(`${id}-on`), scr).toBeDisabled()
    await page.getByTestId(`${id}-off`).evaluate((e) => e.click())
    await page.getByTestId(`${id}-on`).evaluate((e) => e.click())
    expect(await setFlagCalls(page), scr).toEqual([])
  }
})

test('設定の値を読めていない間は、自動ブレーキの既定はどちらも選ばず、両側とも押せず、送信も 0 件', async ({ page }) => {
  await gotoScreenWithParams(page, 'S01', { mode: 'IDLE', tracker_enabled: true }, {
    get: { effective: {}, pending: {} },
    set: { success: true, message: 'OK' },
  })
  await openSettings(page, 'run')
  await expect(page.getByTestId('s50-save-run')).toBeEnabled()
  for (const id of ['s50-brake-outdoor', 's50-brake-indoor']) {
    expect(await sides(page, id), id).toEqual(['false', 'false'])
    await expect(page.getByTestId(`${id}-off`), id).toBeDisabled()
    await expect(page.getByTestId(`${id}-on`), id).toBeDisabled()
    await page.getByTestId(`${id}-off`).evaluate((e) => e.click())
    await page.getByTestId(`${id}-on`).evaluate((e) => e.click())
  }
  await page.getByTestId('s50-save-run').click()
  await expect(page.getByTestId('s50-status-preset')).toBeVisible()
  expect(await paramsSetCalls(page)).toEqual([])
})

test('自動ブレーキの状態が届いていない間は、切│入のどちらも選ばず押せず送らない', async ({ page }) => {
  await openPrep(page, { auto_brake: null })
  const id = 's20-auto-brake'
  expect(await sides(page, id)).toEqual(['false', 'false'])
  await expect(page.getByTestId(`${id}-off`)).toBeDisabled()
  await expect(page.getByTestId(`${id}-on`)).toBeDisabled()
  await page.getByTestId(`${id}-off`).evaluate((e) => e.click())
  await page.getByTestId(`${id}-on`).evaluate((e) => e.click())
  expect(await setFlagCalls(page)).toEqual([])
  await setTestState(page, { auto_brake: false })
  await expect(page.getByTestId(`${id}-off`)).toBeEnabled()
  await expect(page.getByTestId(`${id}-on`)).toBeEnabled()
})

for (const [o, size] of [['横長', { width: 1280, height: 720 }], ['縦長', { width: 960, height: 1280 }]]) {
  test(`自動ブレーキを切ると出る注記は 1 行で読め、操作バーのほかの物を動かさない・隠さない（${o}）`, async ({ page }) => {
    await page.setViewportSize(size)
    for (const [scr, st] of [['S11', { mode: 'MANUAL', state: 'RUN' }], ['S13', { mode: 'TEACH_MANUAL', state: 'REC' }], ['S20', { mode: 'PREP', state: 'MAPPING', tracker_enabled: true, unsaved: ['venue_map'] }]]) {
      const s = scr.toLowerCase()
      await page.addInitScript(() => { window.__thTestMappingActive = true })
      await gotoScreen(page, scr, { ...st, auto_brake: true })
      const xs = () => page.locator('.opbar').locator('.btn.save, .help-q, [data-testid$="-finish"], [data-testid="s20-person-detect"]').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().x)))
      const before = await xs()
      await setTestState(page, { auto_brake: false })
      const hint = page.getByTestId(`${s}-auto-brake-off-hint`)
      await expect(hint).toBeVisible()
      expect(await xs(), scr).toEqual(before)
      const bad = await hint.evaluate((h) => {
        const r = h.getBoundingClientRect(); const out = []
        if (r.left < 0 || r.right > innerWidth) out.push(`画面から出る ${r.left}..${r.right}`)
        if (r.height > 30) out.push('折れる')
        for (const e of document.querySelectorAll('#body button, #hdr button, .nearlab')) {
          const b = e.getBoundingClientRect()
          if (b.width && b.left < r.right - 1 && r.left < b.right - 1 && b.top < r.bottom - 1 && r.top < b.bottom - 1) out.push(`${e.dataset.testid || e.textContent} に掛かる`)
        }
        return out
      })
      expect(bad, scr).toEqual([])
    }
  })
}

test('W-6: 自動ブレーキを切っても入れても、スティックと枠が動かず、注記は切れない', async ({ page }) => {
  await gotoScreen(page, 'S21', { mode: 'PANEL_NAV', state: 'NAV', zone: 'IN', jog_active: true, auto_brake: true })
  await page.getByTestId('s21-manual').click()
  const w6 = page.locator('#jogWin.show')
  const at = () => w6.locator('.stick, button:not([data-testid*="auto-brake"])').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round) }))
  const before = await at()
  await w6.getByTestId('w6-auto-brake-toggle').click()
  await w6.getByTestId('w6-auto-brake-toggle').click()
  expect(await at()).toEqual(before)
  await setTestState(page, { auto_brake: false })
  const hint = w6.getByTestId('w6-auto-brake-off-hint')
  await expect(hint).toBeVisible()
  expect(await at()).toEqual(before)
  expect(await hint.evaluate((e) => e.scrollHeight - e.clientHeight)).toBeLessThanOrEqual(0)
})

test('自動ブレーキ: ロックを外しただけでは送らず、「入」を押すと送らずにロックがかかり直す', async ({ page }) => {
  await gotoScreen(page, 'S11', { mode: 'MANUAL', state: 'RUN', auto_brake: true })
  const lock = page.getByTestId('s11-auto-brake-toggle')
  await expect(page.getByTestId('s11-auto-brake-sides')).toHaveCount(0)
  await lock.click()
  await expect(page.getByTestId('s11-auto-brake-sides')).toHaveCount(0)
  await lock.click()
  await expect(page.getByTestId('s11-auto-brake-sides')).toBeVisible()
  await expect(lock).toHaveCount(0)
  await page.getByTestId('s11-auto-brake-on').click()
  await expect(lock).toHaveAttribute('data-lock', 'locked')
  expect(await setFlagCalls(page)).toEqual([])
})

test('設定: 機体のスピーカーと開発モードは、機体の状態に従う', async ({ page }) => {
  await gotoScreenWithSpeaker(page, 'S01', { mode: 'IDLE' }, SPEAKER)
  await openSettings(page, 'notify')
  expect(await sides(page, 's50-speaker-toggle')).toEqual(['true', 'false'])
  await page.getByTestId('s50-speaker-toggle-off').click()
  await page.getByTestId('s50-speaker-manual-chime-on').click()
  expect(await speakerParamCalls(page)).toEqual([])
  await page.getByTestId('s50-speaker-toggle-on').click()
  expect((await speakerParamCalls(page)).map((c) => [c.name, c.value])).toEqual([['speaker_enabled', true]])
  await page.evaluate(() => window.__thSetTestSpeaker(null))
  expect(await sides(page, 's50-speaker-toggle'), '届いていない間はどちらも選ばない').toEqual(['false', 'false'])
})

test('設定: 開発モードは、機体の状態が変わるまで元の側のまま', async ({ page }) => {
  const NONE = Object.fromEntries(['link', 'lidar_fault', 'scan_stop', 'battery', 'opcheck', 'auto_brake'].map((k) => [k, false]))
  const OFF = { dev_mode: false, ignore: NONE, effective: NONE, estop_hw_known: false, estop_hw_pressed: false }
  await gotoScreenWithDevMode(page, 'S01', { mode: 'IDLE' }, OFF)
  await openSettings(page, 'dev')
  await page.getByTestId('s50-dev-toggle-on').click()
  await page.getByTestId('s50-dev-ignore-link-on').click()
  expect((await devParamCalls(page)).map((c) => [c.name, c.value])).toEqual([['dev_mode', true], ['dev_ignore_link', true]])
  expect(await sides(page, 's50-dev-toggle')).toEqual(['true', 'false'])
  expect(await sides(page, 's50-dev-ignore-link')).toEqual(['true', 'false'])
  await setTestDevMode(page, { ...OFF, dev_mode: true })
  expect(await sides(page, 's50-dev-toggle')).toEqual(['false', 'true'])
})

// 送信に失敗したとき（本番の経路。rosbridge につながっていない）も、押した側を選んだ見た目にしない
test('設定: 開発モードの送信に失敗したら元の側のまま、理由を出す', async ({ page }) => {
  await page.goto('/')
  const link = page.getByTestId('s00-open-dev')
  await link.click()
  await page.getByTestId('s50-dev-toggle-on').click()
  await page.getByTestId('s50-dev-ignore-link-on').click()
  await expect(page.locator('#s50')).toContainText('機体への送信に失敗しました')
  expect(await sides(page, 's50-dev-toggle')).toEqual(['true', 'false'])
  expect(await sides(page, 's50-dev-ignore-link')).toEqual(['true', 'false'])
})

test('メニューの下の階層は、画面名がその名前になり、同名の帯を出さない（D169）', async ({ page }) => {
  await gotoScreen(page, 'S01', { mode: 'IDLE' })
  const title = page.locator('#screenName')
  const top = await title.textContent()
  for (const [key, name] of [['field', '試験場'], ['drive', '走行'], ['maint', '点検と校正']]) {
    await page.getByTestId(`s01-group-${key}`).click()
    await expect(title).toHaveText(name)
    await expect(page.locator('#s01').getByText(name, { exact: true })).toHaveCount(0)
    await page.getByTestId('s01-back').click()
    await expect(title).toHaveText(top)
  }
})

for (const [o, size] of [['横長', { width: 1280, height: 720 }], ['縦長', { width: 800, height: 1280 }]]) {
  for (const font of ['normal', 'large', 'xlarge']) {
    test(`設定の行は送らずに全部見え、左に名前・右に切り替え。折れない・切れない（${o}・${font}）`, async ({ page }) => {
      await page.setViewportSize(size)
      await page.addInitScript((f) => localStorage.setItem('th.fontScale', f), font)
      await gotoScreenWithSpeaker(page, 'S01', { mode: 'IDLE' }, SPEAKER)
      await page.getByTestId('s01-open-settings').click()
      for (const [sec, n] of [['notify', 4], ['screen', 3], ['dev', 7], ['run', 2]]) {
        await page.getByTestId(`s50-sec-${sec}`).click()
        const bad = await page.evaluate(([s, count]) => {
          const out = []
          const R = (e) => e.getBoundingClientRect()
          const body = document.querySelector('#s50')
          const rows = [...body.querySelectorAll('.s50-row')]
          if (rows.length !== count) out.push(`行が ${rows.length}`)
          if (s === 'notify' || s === 'screen') {
            for (const e of [body, ...body.querySelectorAll('*')]) {
              if (/auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 1) out.push(`送りが要る ${e.className} ${e.scrollHeight - e.clientHeight}`)
            }
          }
          let prev = null
          for (const row of rows) {
            const name = row.querySelector('.s50-name'); const r = R(row)
            const label = name.textContent
            if (name.scrollWidth > name.clientWidth + 1) out.push(`${label}: 名前が切れる`)
            if ((s === 'notify' || s === 'screen') && R(name).height > parseFloat(getComputedStyle(name).lineHeight) * 1.5) out.push(`${label}: 名前が折れる`)
            const items = [...row.querySelectorAll('button, input')]
            for (const b of items) {
              const q = R(b)
              if (q.left < R(name).right - 1) out.push(`${label}: 名前と重なる`)
              if (q.right > r.right + 1 || q.right > R(body).right + 1) out.push(`${label}: 右へはみ出す ${b.dataset.testid}`)
              if (b.scrollWidth > b.clientWidth + 1 && b.tagName === 'BUTTON') out.push(`${label}: 文字が切れる ${b.dataset.testid}`)
              if (Math.abs((q.top + q.bottom) / 2 - (r.top + r.bottom) / 2) > 2) out.push(`${label}: 1 行でない ${b.dataset.testid}`)
              const range = document.createRange(); range.selectNodeContents(b)
              const lines = new Set([...range.getClientRects()].filter((c) => c.width > 1 && c.height < 60).map((c) => Math.round(c.top / 8)))
              if (b.tagName === 'BUTTON' && !b.classList.contains('onoff-side') && lines.size > 1) out.push(`${label}: 折れる ${b.dataset.testid}`)
            }
            if (s !== 'dev' && s !== 'run' && prev && r.top < prev.bottom - 1) out.push(`${label}: 前の行と重なる`)
            prev = r
          }
          return out
        }, [sec, n])
        expect(bad, sec).toEqual([])
      }
    })

    test(`登録の方式は 1 行に収まる（${o}・${font}）`, async ({ page }) => {
      await page.setViewportSize(size)
      await page.addInitScript((f) => localStorage.setItem('th.fontScale', f), font)
      await openPrep(page)
      const m = page.locator('[data-testid^="s20-method-"]')
      expect((await m.allTextContents()).map((t) => t.trim()).sort()).toEqual(['いまの姿勢', '人の位置', '地図で指定'].sort())
      const bad = await m.evaluateAll((els) => els.filter((e) => {
        const r = document.createRange(); r.selectNodeContents(e)
        return e.scrollWidth > e.clientWidth + 1 || r.getBoundingClientRect().height > parseFloat(getComputedStyle(e).fontSize) * 2
      }).map((e) => e.textContent))
      expect(bad).toEqual([])
    })
  }
}
