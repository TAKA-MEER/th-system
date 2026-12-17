// WP-UI-08: checkReasonLabel() maps th_maintenance/check_core.py's per-item
// reason keys to Japanese (i18n/checks.js). Same key means different things
// depending on the item (e.g. "no_data"/"no_samples"), so the lookup must
// be item-scoped.
import test from 'node:test'
import assert from 'node:assert/strict'
import { checkReasonLabel } from '../../src/i18n/checks.js'

test('空/未指定は空文字を返す', () => {
  assert.equal(checkReasonLabel('ESTOP', ''), '')
  assert.equal(checkReasonLabel('ESTOP', undefined), '')
})

test('ESTOP の既知キーは日本語になる', () => {
  assert.equal(checkReasonLabel('ESTOP', 'no_press'), '押下を検出できませんでした')
})

test('MOTOR の既知キーは日本語になる（左右で文言が違う）', () => {
  assert.notEqual(checkReasonLabel('MOTOR', 'sign_mismatch_L'), checkReasonLabel('MOTOR', 'sign_mismatch_R'))
})

test('同じキーでも項目が違えば違う訳になる（no_data: ESTOP vs IMU vs LIDAR）', () => {
  const estop = checkReasonLabel('ESTOP', 'no_data')
  const imu = checkReasonLabel('IMU', 'no_data')
  const lidar = checkReasonLabel('LIDAR', 'no_data')
  assert.notEqual(estop, imu)
  assert.notEqual(imu, lidar)
})

test('blind_mismatch は離れてやり直す・校正の案内になる（Spec-checks §2.4）', () => {
  const label = checkReasonLabel('LIDAR', 'blind_mismatch')
  assert.equal(label, '人や物が近いと NG になります。1 m 以上離れて、もう一度確かめてください。離れても NG なら校正してください')
})

test('answer_mismatch は opcheck_runner.py 由来（check_core.py には無い）が ESTOP に定義されている', () => {
  assert.equal(checkReasonLabel('ESTOP', 'answer_mismatch'), '実物と画面表示が一致しないと回答されました')
})

test('未知のキーはそのまま返す（訳が無くても情報を消さない）', () => {
  assert.equal(checkReasonLabel('ESTOP', 'totally_unknown_key'), 'totally_unknown_key')
  assert.equal(checkReasonLabel('UNKNOWN_ITEM', 'no_data'), 'no_data')
})

test('MOTOR の DIR:付き理由は方向を含めて日本語になる（brief-a13・SG-A13）', () => {
  const left = checkReasonLabel('MOTOR', 'LEFT:sign_mismatch_L')
  assert.ok(left.includes('左旋回'), left)
  assert.ok(left.includes(checkReasonLabel('MOTOR', 'sign_mismatch_L')), left)
  const back = checkReasonLabel('MOTOR', 'BACK:no_follow_R')
  assert.ok(back.includes('後退'), back)
})
