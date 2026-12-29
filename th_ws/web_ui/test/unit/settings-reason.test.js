// D164: S-50 の「変えた理由」の選択肢と、機体へ送る理由の文。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SETTINGS_REASON_CHOICES, EMPTY_SETTINGS_REASON,
  OTHER_CHOICE, NO_CHOICE_REASON,
  toggleSettingsReason, buildSettingsReason,
} from '../../src/screens/settingsReason.js'

test('選択肢は Spec-webui §3.15 の表のとおり（語順も）', () => {
  assert.deepEqual(
    SETTINGS_REASON_CHOICES.run.map((c) => c.label),
    ['遅すぎた', '速すぎた', '現場に合わせた', '試している', '元に戻した', 'ほか'])
  assert.deepEqual(
    SETTINGS_REASON_CHOICES.link.map((c) => c.label),
    ['アドレスが変わった', '機器を替えた', '試している', 'ほか'])
  // testid のキーは重複しない。
  for (const kind of ['run', 'link']) {
    const keys = SETTINGS_REASON_CHOICES[kind].map((c) => c.key)
    assert.equal(new Set(keys).size, keys.length, `${kind}: キーが重複`)
  }
})

test('選ばないときは「選択なし」', () => {
  assert.equal(buildSettingsReason(EMPTY_SETTINGS_REASON), NO_CHOICE_REASON)
  assert.equal(buildSettingsReason({ choice: null, other: '書いた文字' }), '選択なし')
  assert.equal(buildSettingsReason(undefined), '選択なし')
})

test('選択肢の語はそのまま送る', () => {
  for (const { label } of [...SETTINGS_REASON_CHOICES.run, ...SETTINGS_REASON_CHOICES.link]) {
    if (label === OTHER_CHOICE) continue
    assert.equal(buildSettingsReason({ choice: label, other: '' }), label)
  }
})

test('「ほか」で文字ありは「ほか: <文字>」、空なら「ほか」', () => {
  assert.equal(buildSettingsReason({ choice: 'ほか', other: '現場の都合' }), 'ほか: 現場の都合')
  // 空の文字を送らない（前後の空白だけも空として扱う）
  assert.equal(buildSettingsReason({ choice: 'ほか', other: '' }), 'ほか')
  assert.equal(buildSettingsReason({ choice: 'ほか', other: '   ' }), 'ほか')
  assert.equal(buildSettingsReason({ choice: 'ほか', other: null }), 'ほか')
  // 前後の空白は落とす
  assert.equal(buildSettingsReason({ choice: 'ほか', other: '  現場  ' }), 'ほか: 現場')
  // 文字があっても「ほか」以外の選択肢では文字を混ぜない
  assert.equal(buildSettingsReason({ choice: '試している', other: '無視される文字' }), '試している')
})

test('トグル: 1 回で選ばれ、もう一度押すと外れる', () => {
  const picked = toggleSettingsReason(EMPTY_SETTINGS_REASON, '現場に合わせた')
  assert.deepEqual(picked, { choice: '現場に合わせた', other: '' })
  assert.equal(picked.choice, '現場に合わせた')

  const cleared = toggleSettingsReason(picked, '現場に合わせた')
  assert.equal(cleared.choice, null)
  assert.deepEqual(cleared, EMPTY_SETTINGS_REASON)
})

test('トグル: 別の選択肢を押すと選び直し、「ほか」の文字は消える', () => {
  const other = { choice: 'ほか', other: '現場の都合' }
  assert.deepEqual(toggleSettingsReason(other, '試している'), { choice: '試している', other: '' })
  // 「ほか」から「ほか」を押し直すと外れる
  assert.deepEqual(toggleSettingsReason(other, 'ほか'), EMPTY_SETTINGS_REASON)
})
