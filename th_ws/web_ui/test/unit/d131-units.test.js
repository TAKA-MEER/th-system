// D131: 回転の速さは °/s・速度の段の割合に手動走行の実際の速さ・「信頼度」に統一。
import test from 'node:test'
import assert from 'node:assert/strict'
import { radToDeg } from '../../src/parts/angleUnit.js'
import { manualSpeedMps, PRESET_SPEED_PARAMS } from '../../src/parts/presetSpeed.js'
import * as S from '../../src/i18n/screens.js'

test('radToDeg: rad/s → °/s。値が無いときは null（0 にしない）', () => {
  assert.ok(Math.abs(radToDeg(Math.PI) - 180) < 1e-9)
  assert.ok(Math.abs(radToDeg(-0.5) - -28.64788975654116) < 1e-9)
  assert.equal(radToDeg(0), 0)
  for (const v of [null, undefined, NaN, Infinity, '1']) assert.equal(radToDeg(v), null)
})

test('手動走行の実際の速さ = min(割合 × v_jog_max, v_max)', () => {
  assert.deepEqual(PRESET_SPEED_PARAMS, ['v_jog_max', 'v_max'])
  const lim = { v_jog_max: 0.55, v_max: 0.568 }
  assert.equal(manualSpeedMps(0.27, lim).toFixed(2), '0.15')
  assert.equal(manualSpeedMps(1, lim), 0.55)
  // v_max のほうが小さければそちらで切れる（obstacle_limiter）
  assert.equal(manualSpeedMps(1, { v_jog_max: 0.8, v_max: 0.5 }), 0.5)
  assert.equal(manualSpeedMps(0.5, { v_jog_max: 0.8, v_max: 0.5 }), 0.4)
  // 比率は jog_gate が 1 で切る
  assert.equal(manualSpeedMps(2, { v_jog_max: 0.4, v_max: 1 }), 0.4)
})

test('値が読めない・数でないときは null（0 や NaN を出さない）', () => {
  const ok = { v_jog_max: 0.55, v_max: 0.568 }
  for (const bad of [null, undefined, NaN, 0, -1, '0.5']) {
    assert.equal(manualSpeedMps(bad, ok), null, `ratio=${bad}`)
    assert.equal(manualSpeedMps(0.5, { ...ok, v_jog_max: bad }), null, `v_jog_max=${bad}`)
    assert.equal(manualSpeedMps(0.5, { ...ok, v_max: bad }), null, `v_max=${bad}`)
  }
  assert.equal(manualSpeedMps(0.5, {}), null)
  assert.equal(manualSpeedMps(0.5, undefined), null)
})

test('画面の文', () => {
  assert.equal(S.S11_GAUGE_ROT_UNIT, '°/s')
  assert.equal(S.S50_PRESET_PERCENT(30, '0.17'), '30 %（手動走行で約 0.17 m/s）')
  assert.equal(S.S50_PRESET_PERCENT(30, null), '30 %')
  assert.equal(S.S10_RADAR_CAP(1, 87), '対象: 1 番（信頼度 87%）')
})
