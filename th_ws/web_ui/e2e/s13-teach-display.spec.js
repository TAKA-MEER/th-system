// 1b-7 S-13（SG-C5・SG-B11）: 教示タブの表示が機体の状態から決まること。
//
// - 再読み込みしても経路を作成中の表示が戻る（状態から出す。画面ローカルではない）
// - 「経路を作成中」はヘッダの中立の札（Spec-webui.md §3.6 D70。UIR-F2 で操作バーの札をやめ、ヘッダの札だけにした）
// - 開始時の向きは出ない（RouteStatus.start_yaw が届いても画面に出さない。#32）
// - PAUSE では経路を作成中が出ず一時停止が出る
// - SAVED で拒否された理由 teach_saved_finalized が出る
import { test, expect } from '@playwright/test'
import { gotoScreen, gotoScreenWithRoutePreview } from './helpers.js'

test('S-13 再読み込みしても経路を作成中の表示が戻る', async ({ page }) => {
  await gotoScreen(page, 'S13', { mode: 'TEACH_MANUAL', state: 'REC' })
  await page.locator('#s13').waitFor()
  await expect(page.locator('#modePill')).toHaveText(/経路を作成中/)

  await page.reload()
  await page.locator('#s13').waitFor()
  await expect(page.locator('#modePill'),
    '再読み込みで経路を作成中の表示に戻っていない').toHaveText(/経路を作成中/)
})

test('S-13 「経路を作成中」は中立の札（赤は使わない。Spec-webui.md §3.6 D70）', async ({ page }) => {
  await gotoScreen(page, 'S13', { mode: 'TEACH_MANUAL', state: 'REC' })
  await page.locator('#s13').waitFor()
  const rec = page.locator('#modePill')
  await expect(rec).toHaveText(/経路を作成中/)
  await expect(rec, '経路を作成中が中立の札でない').toHaveAttribute('data-tone', 'neutral')
})

test('#32 S-13 開始時の向きは出ない（start_yaw が届いても）', async ({ page }) => {
  await gotoScreenWithRoutePreview(
    page, 'S13',
    { mode: 'TEACH_MANUAL', state: 'REC' },
    {
      routes: [], preview: [],
      status: {
        state: 'REC', saved: false, recorded_m: 1.5, points: 10,
        elapsed_sec: 5, start_yaw: Math.PI / 2,
      },
    },
  )
  await page.locator('#s13').waitFor()
  // REC なら教示タブが初期表示なのでクリック不要。
  await expect(page.getByTestId('s13-start-yaw')).toHaveCount(0)
  await expect(page.locator('#s13')).not.toContainText('開始時の向き')
})

test('#32 S-13 points=0 でも開始時の向きは出ない', async ({ page }) => {
  await gotoScreenWithRoutePreview(
    page, 'S13',
    { mode: 'TEACH_MANUAL', state: 'REC' },
    {
      routes: [], preview: [],
      status: { state: 'REC', saved: false, recorded_m: 0, points: 0, elapsed_sec: 0, start_yaw: 0 },
    },
  )
  await page.locator('#s13').waitFor()
  await expect(page.getByTestId('s13-start-yaw')).toHaveCount(0)
})

test('S-13 PAUSE では経路を作成中が出ず一時停止が出る', async ({ page }) => {
  await gotoScreenWithRoutePreview(
    page, 'S13',
    { mode: 'TEACH_MANUAL', state: 'PAUSE' },
    {
      routes: [], preview: [],
      status: {
        state: 'PAUSE', saved: false, recorded_m: 1.5, points: 10,
        elapsed_sec: 5, start_yaw: 0.5,
      },
    },
  )
  await page.locator('#s13').waitFor()
  await expect(page.locator('#modePill')).not.toHaveText(/経路を作成中/)
  await expect(page.locator('#modePill')).toHaveText(/一時停止中/)
})

test('S-13 SAVED で拒否された理由 teach_saved_finalized が出る', async ({ page }) => {
  await gotoScreenWithRoutePreview(
    page, 'S13',
    {
      mode: 'TEACH_MANUAL', state: 'SAVED',
      last_reject_reason: 'teach_saved_finalized',
    },
    { routes: [], preview: [], status: { state: 'SAVED', saved: true } },
  )
  await page.locator('#s13').waitFor()
  await expect(page.getByTestId('s13-reject-reason')).toContainText('保存済みのため経路の続きは作れません')
})

test('S-13 拒否が無ければ理由を出さない', async ({ page }) => {
  await gotoScreenWithRoutePreview(
    page, 'S13',
    { mode: 'TEACH_MANUAL', state: 'SAVED' },
    { routes: [], preview: [], status: { state: 'SAVED', saved: true } },
  )
  await page.locator('#s13').waitFor()
  await expect(page.getByTestId('s13-reject-reason')).toHaveCount(0)
})
