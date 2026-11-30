// h7-map-open-loading.spec.js — D121: 地図を開く間の読み込み中の表示。
//
// 押したら「地図を読み込んでいます」/「会場地図を読み込んでいます」が出て、
// ボタンは押せない見た目になり、二重に送らない。開いたら地図へ。
// 失敗したら理由と「もう一度」が出て、もう一度押せる。
import { test, expect } from '@playwright/test'
import { gotoScreenWithOnsite, stubServices } from './helpers.js'
const setStatus = (page, msg) => page.evaluate((m) => window.__thSetTestMapSession(m), msg)

const IDLE = { mode: 'IDLE', state: 'NONE' }
const PREP = { mode: 'PREP', state: 'MAPPING', tracker_enabled: true }
const TARGETS = { candidates: [], selected_index: -1, confidence: 0, is_lost: true, lost_reason: 'no_data' }

const status = (mode, slot = 'VENUE') => ({ slot, session_id: 'venue', mode, dirty: false, instance_id: 'abc' })

// 遅延スタブ: 解決を制御できる promise を返す
async function deferred(page, key, expr) {
  await page.evaluate(([k, e]) => {
    window.__h7_deferred = window.__h7_deferred ?? {}
    let resolve
    const p = new Promise((r) => { resolve = r })
    window.__h7_deferred[k] = { p, resolve }
    window[e] = () => p
  }, [key, expr])
}

async function openS21(page) {
  await page.addInitScript((s) => { if (s) window.__thTestMapSession = s }, status('UNLOADED'))
  await gotoScreenWithOnsite(page, 'S21', IDLE, { pins: [], targets: TARGETS })
  await page.locator('#s21').waitFor()
}

test('S-21: 押した直後に読み込み中が出、二重に送らず、開いたら地図が出る', async ({ page }) => {
  await openS21(page)
  await deferred(page, 'open', '__thTestOpenVenueMap')
  await page.getByTestId('s21-map-gate-open').click()
  await expect(page.getByTestId('s21-map-gate-busy')).toBeVisible()
  await expect(page.getByTestId('s21-map-gate-busy')).toContainText('会場地図を読み込んでいます')
  await expect(page.getByTestId('s21-map-gate-open')).toHaveCount(0)
  const calls1 = await page.evaluate(() => window.__thOnsiteServiceCalls ?? [])
  expect(calls1.filter((c) => c.service === '/map_session/open')).toHaveLength(1)
  // 開く（機体側が /map_session/status で LOCALIZING を伝える）
  await page.evaluate(() => window.__h7_deferred.open.resolve({ success: true, message: '' }))
  await setStatus(page, status('LOCALIZING'))
  await expect(page.getByTestId('s21-map')).toBeVisible()
  await expect(page.getByTestId('s21-map-gate-busy')).toHaveCount(0)
})

test('S-21: 失敗で理由と「もう一度」が出て、もう一度押せる', async ({ page }) => {
  await openS21(page)
  await gotoScreenS21(page)
  await page.getByTestId('s21-map-gate-open').click()
  await expect(page.getByTestId('s21-open-venue-msg')).toBeVisible()
  await expect(page.getByTestId('s21-open-venue-msg')).toContainText('タイムアウト')
  await expect(page.getByTestId('s21-map-gate-retry')).toBeVisible()
  await expect(page.getByTestId('s21-map-gate-retry')).toContainText('もう一度')
  // もう一度押すと再送される
  const before = (await page.evaluate(() => window.__thOnsiteServiceCalls ?? [])).filter((c) => c.service === '/map_session/open').length
  await page.getByTestId('s21-map-gate-retry').click()
  await page.waitForTimeout(200)
  const after = (await page.evaluate(() => window.__thOnsiteServiceCalls ?? [])).filter((c) => c.service === '/map_session/open').length
  expect(after).toBe(before + 1)
})

async function gotoScreenS21(page) {
  await page.evaluate(() => { window.__thTestOpenVenueMap = { success: false, message: 'タイムアウト' } })
}

test('S-20: 押した直後に読み込み中が出、二重に送らず、開いたら地図が出る', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', PREP, { pins: [], targets: TARGETS, mappingActive: false })
  await page.locator('#s20').waitFor()
  await page.evaluate(() => {
    let resolve
    const p = new Promise((r) => { resolve = r })
    window.__h7_deferred = { set: { p, resolve } }
    window.__thTestServices = { '/slam_control/set_mapping': () => p }
  })
  await page.getByTestId('s20-map-gate-start').click()
  await expect(page.getByTestId('s20-map-gate-busy')).toBeVisible()
  await expect(page.getByTestId('s20-map-gate-busy')).toContainText('地図を読み込んでいます')
  await expect(page.getByTestId('s20-map-gate-start')).toHaveCount(0)
  const calls = await page.evaluate(() => window.__thStdSetBoolCalls ?? [])
  expect(calls).toEqual([{ service: '/slam_control/set_mapping', data: true }])
  await page.evaluate(() => window.__h7_deferred.set.resolve({ success: true, message: '' }))
  await expect(page.getByTestId('s20-map')).toBeVisible()
})

test('S-20: 失敗で理由と「もう一度」が出て、もう一度押せる', async ({ page }) => {
  await gotoScreenWithOnsite(page, 'S20', PREP, { pins: [], targets: TARGETS, mappingActive: false })
  await page.locator('#s20').waitFor()
  await page.evaluate(() => {
    window.__thTestServices = { '/slam_control/set_mapping': { success: false, message: '機体側が忙しい' } }
  })
  await page.getByTestId('s20-map-gate-start').click()
  await expect(page.getByTestId('s20-map-gate-err')).toBeVisible()
  await expect(page.getByTestId('s20-map-gate-err')).toContainText('機体側が忙しい')
  await expect(page.getByTestId('s20-map-gate-retry')).toBeVisible()
  await expect(page.getByTestId('s20-map-gate-retry')).toContainText('もう一度')
})
