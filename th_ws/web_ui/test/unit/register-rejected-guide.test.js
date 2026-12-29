// #65: 「人の位置で」の登録が通らないときの理由が W-3 の帯に日本語で出る。
// 遷移表は guide{register_rejected, detail: <理由キー>} を出し、画面がキーを日本語にする。
// 変異: guide に detail を渡さない／キーをそのまま出す／「やめる」も拒否の文にする。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { guideText, GUIDES } from '../../src/i18n/guides.js'
import { REJECT_REASONS } from '../../src/i18n/reasons.js'
import { dispatchEffect } from '../../src/shell/effectDispatch.js'

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')

// pin_registrar.py が evt.register_rejected に載せる／返す理由キーを、ソースから拾う。
function registrarReasonKeys() {
  const src = read('../../../src/th_onsite/scripts/pin_registrar.py')
  const keys = new Set()
  for (const m of src.matchAll(/'reason':\s*'([a-z_]+)'/g)) keys.add(m[1])
  for (const m of src.matchAll(/reject_reason_key\s*=\s*'([a-z_]+)'/g)) keys.add(m[1])
  const fn = src.match(/def _target_valid[\s\S]*?\n    # ── /)?.[0] ?? ''
  for (const m of fn.matchAll(/"([a-z_]+)"/g)) if (m[1] !== 'ok') keys.add(m[1])
  keys.delete('')
  return keys
}

test('pin_registrar が出す理由キーを読めている（読み取り自体の壊れを検出）', () => {
  const keys = registrarReasonKeys()
  for (const k of ['target_lost', 'low_confidence', 'no_target', 'no_map_tf',
    'two_point_too_close', 'pin_close_to_wall_cancelled', 'map_changed']) {
    assert.ok(keys.has(k), `${k} を pin_registrar.py から拾えていない`)
  }
})

test('pin_registrar が出す理由キーはすべて日本語になる', () => {
  for (const k of registrarReasonKeys()) {
    assert.ok(REJECT_REASONS[k], `${k} が reasons.js に無い`)
    const t = guideText('register_rejected', k)
    assert.ok(t && !t.includes(k), `${k} が生のまま帯に出る: ${t}`)
  }
})

test('遷移表の register_rejected は detail に理由を渡す', () => {
  const yaml = read('../../../src/th_state/config/transitions.yaml')
  assert.match(yaml, /key: register_rejected\r?\n\s+detail: \$arg\.reason/)
})

test('理由つきの帯は「登録できませんでした（理由）」', () => {
  assert.equal(guideText('register_rejected', 'target_lost'),
    `${GUIDES.register_rejected}（${REJECT_REASONS.target_lost}）`)
  assert.match(guideText('register_rejected', 'two_point_too_close'), /人がほとんど動いていません/)
})

test('地図が変わったときは、登録し直すように伝える', () => {
  assert.equal(guideText('register_rejected', 'map_changed'),
    `${GUIDES.register_rejected}（地図が変わりました。もう一度登録してください）`)
})

test('two_point_too_close は動くのが人だと分かる', () => {
  assert.match(REJECT_REASONS.two_point_too_close, /人が一歩進んで/)
})

test('壁の警告で「やめる」を選んだときは拒否の文にしない', () => {
  assert.equal(guideText('register_rejected', 'pin_close_to_wall_cancelled'), '登録をやめました')
  assert.ok(!guideText('register_rejected', 'pin_close_to_wall_cancelled').includes('できません'))
})

test('知らないキー・理由なしは生のまま出さず、見出しだけ', () => {
  for (const d of ['some_unknown_key', '', null, undefined, '__proto__', 'toString']) {
    assert.equal(guideText('register_rejected', d), GUIDES.register_rejected, String(d))
  }
})

test('保存失敗の detail（日本語）は今のまま続けて出る', () => {
  assert.equal(guideText('venue_save_failed', 'ポーズグラフが更新されませんでした'),
    `${GUIDES.venue_save_failed}（ポーズグラフが更新されませんでした）`)
  assert.equal(guideText('venue_save_failed', null), GUIDES.venue_save_failed)
})

test('effect の振り分け: 理由なし（detail が null／無し）でも guide として通る', () => {
  for (const args of [{ key: 'register_rejected', detail: null }, { key: 'register_rejected' }]) {
    const r = dispatchEffect({ name: 'guide', dest: 'WebUI', args_json: JSON.stringify(args) })
    assert.equal(r.kind, 'guide')
    assert.equal(r.key, 'register_rejected')
    assert.equal(r.detail, null)
  }
  const r = dispatchEffect({ name: 'guide', dest: 'WebUI',
    args_json: JSON.stringify({ key: 'register_rejected', detail: 'no_map_tf' }) })
  assert.equal(r.detail, 'no_map_tf')
})

test('地図を失って打ち切った登録は、キーのままでなく保存と同じ理由が出る', () => {
  assert.equal(guideText('register_rejected', 'venue_mapping_lost'),
    `${GUIDES.register_rejected}（${REJECT_REASONS.venue_mapping_lost}）`)
})
