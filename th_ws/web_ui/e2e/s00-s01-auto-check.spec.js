// 起動時の自動点検の警告（Spec-ops.md §2.6・Spec-webui.md §3.1/S-00・§3.2/S-01）。
// S-00 の右列の自動判定の段に 4 つの印を出し、S-01 の「ネットワーク接続確認」の
// 要約にも NG / WARN のときに同じ警告を出す。警告だけで、運用に入る・
// 進むボタンの活性は変えない（C-r4）。開発モードで opcheck を外すと警告を
// 出さず、消していることが分かる表示にする。
import { test, expect } from '@playwright/test'
import { gotoScreenWithAutoCheck, setTestAutoCheck, gotoScreenWithRouteCatalog } from './helpers.js'

const NG_AUTO = {
  overall: 'NG',
  suppressed: false,
  items: {
    ESTOP: { result: 'OK', reason: '' },
    IMU: { result: 'OK', reason: '' },
    LIDAR: { result: 'NG', reason: 'no_data' },
  },
}

const OK_AUTO = {
  overall: 'OK',
  suppressed: false,
  items: {
    ESTOP: { result: 'OK', reason: '' },
    IMU: { result: 'OK', reason: '' },
    LIDAR: { result: 'OK', reason: '' },
  },
}

const SUPPRESSED_AUTO = { ...NG_AUTO, suppressed: true }

test('S-00: NG のとき自動判定の警告が出て、項目別の理由も見える', async ({ page }) => {
  await gotoScreenWithAutoCheck(page, 'S00', { mode: 'IDLE' }, NG_AUTO)
  await expect(page.locator('[data-testid="s00-auto-check"]')).toBeVisible()
  await expect(page.locator('[data-testid="s00-auto-overall"]')).toContainText('要確認')
  // 1b-6 SG-C4: 項目別の結果は日本語で出す（OK/NG/WARN の英字を出さない）。
  await expect(page.locator('[data-testid="s00-auto-LIDAR"]')).toContainText('異常')
  await expect(page.locator('[data-testid="s00-auto-LIDAR"]')).not.toContainText('NG')
  await expect(page.locator('[data-testid="s00-auto-LIDAR"]')).toContainText('no_data')
  await expect(page.locator('[data-testid="s00-auto-ESTOP"]')).toContainText('正常')
})

test('S-00: LiDAR の blind_mismatch は理由の欄に離れる・校正の案内を出す', async ({ page }) => {
  const blindAuto = {
    ...NG_AUTO,
    items: { ...NG_AUTO.items, LIDAR: { result: 'NG', reason: 'blind_mismatch' } },
  }
  await gotoScreenWithAutoCheck(page, 'S00', { mode: 'IDLE' }, blindAuto)
  await expect(page.locator('[data-testid="s00-auto-LIDAR"]')).toContainText(
    '人や物が近いと NG になります。1 m 以上離れて、もう一度確かめてください。離れても NG なら校正してください')
  await expect(page.locator('[data-testid="s00-auto-LIDAR"]')).not.toContainText('blind_mismatch')
})

test('S-00: NG でもメインメニューへ進める（警告のみでゲートしない）', async ({ page }) => {
  await gotoScreenWithAutoCheck(page, 'S00', { mode: 'IDLE' }, NG_AUTO)
  const advance = page.locator('[data-testid="s00-advance"]')
  await expect(advance).toBeVisible()
  await advance.click()
  await expect(page.locator('#screenName')).toHaveText('メインメニュー')
})

test('S-00: suppressed のときは「消している」表示で、項目表は出さない', async ({ page }) => {
  await gotoScreenWithAutoCheck(page, 'S00', { mode: 'IDLE' }, SUPPRESSED_AUTO)
  await expect(page.locator('[data-testid="s00-auto-overall"]')).toContainText('消しています')
  await expect(page.locator('[data-testid="s00-auto-LIDAR"]')).toHaveCount(0)
})

test('S-00: 未受信のときは「判定中」で OK と取り違えない', async ({ page }) => {
  await gotoScreenWithAutoCheck(page, 'S00', { mode: 'IDLE' }, null)
  await expect(page.locator('[data-testid="s00-auto-overall"]')).toContainText('まだ届いていません')
})

test('S-01: NG のとき要約に警告が出るが、走行ボタンは活性のまま', async ({ page }) => {
  await gotoScreenWithAutoCheck(page, 'S01', { mode: 'IDLE', tracker_enabled: true }, NG_AUTO)
  await expect(page.locator('[data-testid="s01-net-summary"]')).toBeVisible()
  await expect(page.locator('[data-testid="s01-net-warn"]')).toBeVisible()
  // 警告だけ。走行タイルは非活性にしない（変異チェック⑤の標的。教示再生は経路が
  // ある場合だけ対象＝別理由で dis になる）。
  await page.getByTestId('s01-group-drive').click()
  const follow = page.getByTestId('s01-mode-FOLLOW')
  await expect(follow).not.toHaveClass(/dis/)
  await expect(follow).toBeEnabled()
})

test('S-01: suppressed のときは警告なしで「消している」表示', async ({ page }) => {
  await gotoScreenWithAutoCheck(page, 'S01', { mode: 'IDLE', tracker_enabled: true }, SUPPRESSED_AUTO)
  await expect(page.locator('[data-testid="s01-net-warn"]')).toHaveCount(0)
  await expect(page.locator('[data-testid="s01-net-summary"]')).toContainText('消しています')
})

// UIR-F1（Spec-webui §0 原則 10・D45・モックアップ menuView）: 平常のときは要約を出さない（「正常」も出さない）
test('S-01: OK のときは警告も要約も出ない', async ({ page }) => {
  await gotoScreenWithAutoCheck(page, 'S01', { mode: 'IDLE', tracker_enabled: true }, OK_AUTO)
  await expect(page.locator('[data-testid="s01-net-warn"]')).toHaveCount(0)
  await expect(page.locator('[data-testid="s01-net-summary"]')).toHaveCount(0)
})

test('S-01: 操作バーの「接続確認」で S-00 相当へ行ける', async ({ page }) => {
  await gotoScreenWithAutoCheck(page, 'S01', { mode: 'IDLE', tracker_enabled: true }, NG_AUTO)
  await page.locator('[data-testid="s01-net-open"]').click()
  await expect(page.locator('#screenName')).toHaveText('接続確認')
  await expect(page.locator('[data-testid="s00-auto-check"]')).toBeVisible()
})

test('S-01: 後から NG になっても警告が出る（live 更新）', async ({ page }) => {
  await gotoScreenWithAutoCheck(page, 'S01', { mode: 'IDLE', tracker_enabled: true }, OK_AUTO)
  await expect(page.locator('[data-testid="s01-net-warn"]')).toHaveCount(0)
  await setTestAutoCheck(page, NG_AUTO)
  await expect(page.locator('[data-testid="s01-net-warn"]')).toBeVisible()
})
