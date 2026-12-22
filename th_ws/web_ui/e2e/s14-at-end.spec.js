// #52: 終わりの端での再生拒否（S-14）。at_end の間「再生する」は押せず文が出て
// 「経路を選び直す」だけ明滅する。逆再生の文と、選び直して逆再生の要求、
// at_end が無い（古い機体）ときの従来動作、LOCALIZE で終点案内が消えることを見る。
import { test, expect } from '@playwright/test'
import {
  gotoScreenWithRouteRobot, gotoScreenWithEffect, setTestState,
} from './helpers.js'

const ROUTES = [{ id: 'r1', name: '経路1', length_m: 5, point_count: 10 }]
const PREVIEW = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }]

async function openS14(page, stateName, status) {
  await gotoScreenWithRouteRobot(page, 'S14',
    { mode: 'REPLAY', state: stateName },
    { routes: ROUTES, preview: PREVIEW, status })
  await page.locator('#s14').waitFor()
}

const run = (page) => page.getByTestId('stop-run-toggle-run')

test('at_end（順）の READY は再生できず文が出て、選び直すだけ明滅する', async ({ page }) => {
  await openS14(page, 'READY', { localize_quality: 'high', at_end: true, reverse: false })
  await expect(run(page)).toBeDisabled()
  await expect(run(page)).not.toHaveClass(/blink-slow/)
  await expect(page.getByTestId('s14-at-end')).toContainText(
    '機体は経路の終点にいます。始点へ戻すか、逆再生を選んでください（「経路を選び直す」から）')
  const reselect = page.getByTestId('s14-reselect')
  await expect(reselect).toBeEnabled()
  await expect(reselect).toHaveClass(/blink-slow/)
})

test('at_end（逆）は始点の文が出る', async ({ page }) => {
  await openS14(page, 'READY', { localize_quality: 'high', at_end: true, reverse: true })
  await expect(run(page)).toBeDisabled()
  await expect(page.getByTestId('s14-at-end')).toContainText(
    '機体は経路の始点にいます。終点へ戻すか、順再生を選んでください（「経路を選び直す」から）')
})

test('READY から選び直して逆再生を選ぶと reverse:true で送られる', async ({ page }) => {
  await openS14(page, 'READY', { localize_quality: 'high', at_end: true, reverse: false })
  await page.getByTestId('s14-reselect').click()
  await expect(page.getByTestId('s14-select-card')).toBeVisible()
  await page.getByTestId('s14-dir-rev').click()
  await page.getByTestId('s14-proceed').click()
  const calls = await page.evaluate(() => window.__thTriggerCalls ?? [])
  const sel = calls.find((c) => c.trigger === 'ui.route_select')
  expect(sel, '選び直しが ui.route_select を送っていない').toBeTruthy()
  expect(sel.argJson.id).toBe('r1')
  expect(sel.argJson.reverse).toBe(true)
})

test('at_end が無い（古い機体）は従来どおり再生できる', async ({ page }) => {
  await openS14(page, 'READY', { localize_quality: 'high' })
  await expect(run(page)).toBeEnabled()
  await expect(page.getByTestId('s14-at-end')).toHaveCount(0)
  const reselect = page.getByTestId('s14-reselect')
  await expect(reselect).toBeEnabled()
  await expect(reselect).not.toHaveClass(/blink-slow/)
})

test('LOCALIZE に入ると前の再生の終点の知らせが消える', async ({ page }) => {
  const guide = { name: 'guide', dest: 'WebUI', args_json: JSON.stringify({ key: 'route_end' }) }
  await gotoScreenWithEffect(page, 'S14', { mode: 'REPLAY', state: 'PAUSE' }, guide)
  await page.locator('#s14').waitFor()
  const item = page.locator('[data-testid="band-item"][data-key="route_end"]')
  await expect(item).toContainText('経路の終点に到着しました')
  await setTestState(page, { mode: 'REPLAY', state: 'LOCALIZE' })
  await expect(item).toHaveCount(0)
})
