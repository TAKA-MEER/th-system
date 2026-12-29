// 教示（手動）の地図の用意中と、断られた理由の文（D162・SM-3.1.2-012・-015・-016・-153）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { REJECT_REASONS, UNKNOWN_REASON_LABEL, reasonLabel } from '../../src/i18n/reasons.js'
import { teachNotStarted } from '../../src/screens/teachStart.js'

const TABLE = new URL('../../../src/th_state/config/transitions.yaml', import.meta.url)

// 遷移表の行ごとに、拒否理由のキーと出来事を取り出す（yaml の読み込み器は持ち込まない）。
function rejectRows() {
  return readFileSync(TABLE, 'utf8').replace(/\r\n/g, '\n').split(/^- id: /m).slice(1).flatMap((row) => {
    const key = row.match(/^  reject_reason_key: *['"]?([a-z0-9_]+)/m)?.[1]
    if (!key) return []
    const m = row.match(/^  event: *(.*)\n((?:  - .*\n)*)/m)
    const events = m[1] ? [m[1].trim()] : m[2].trim().split('\n').map((l) => l.replace(/^\s*- /, '').trim())
    return [{ key, events }]
  })
}

test('遷移表の拒否理由には、画面の文がすべてある', () => {
  const rows = rejectRows()
  const keys = [...new Set(rows.map((r) => r.key))]
  assert.ok(keys.length >= 20, `読み取れたキーが少なすぎる: ${keys.length}`)
  assert.ok(keys.includes('teach_preparing') && keys.includes('teach_not_started'))
  // meas.* の行だけが返すキーは、測定機能へ返るだけで画面の操作の拒否にならない
  const screenKeys = keys.filter((k) => rows.some((r) => r.key === k && r.events.some((e) => !e.startsWith('meas.'))))
  assert.deepEqual(screenKeys.filter((k) => !REJECT_REASONS[k]), [])
  // 文の無いものは、この 3 つだけ（増えたら文を足すか、ここで理由を確かめる）
  assert.deepEqual(keys.filter((k) => !REJECT_REASONS[k]).sort(), ['corner_obstacle', 'localization_lost', 'map_mismatch'])
})

test('地図の用意中と、まだ作っていないときの理由の文', () => {
  assert.equal(reasonLabel('teach_preparing'), '地図を用意しています。少し待ってください')
  assert.equal(reasonLabel('teach_not_started'), 'まだ経路を作っていません。スティックを倒して走らせてください')
  assert.notEqual(reasonLabel('teach_preparing'), UNKNOWN_REASON_LABEL)
})

test('teachNotStarted: 用意中と、量が 0 のときだけ「まだ作っていない」', () => {
  const m = { mode: 'TEACH_MANUAL' }
  const zero = { recorded_m: 0, elapsed_sec: 0 }
  // 用意中は、量が届いていなくても・前の経路の値が残っていても作っていない
  assert.equal(teachNotStarted({ ...m, record_preparing: true }, null), true)
  assert.equal(teachNotStarted({ ...m, record_preparing: true }, { recorded_m: 8.6, elapsed_sec: 115 }), true)
  // 古い機体（項目が無い）
  assert.equal(teachNotStarted(m, zero), true)
  assert.equal(teachNotStarted(m, null), false)
  assert.equal(teachNotStarted(m, { recorded_m: 0, elapsed_sec: 1.2 }), false)
  assert.equal(teachNotStarted(m, { recorded_m: 0.3, elapsed_sec: 0 }), false)
  // 教示（追従）の保存は機体が量で断らない
  assert.equal(teachNotStarted({ mode: 'TEACH_FOLLOW' }, zero), false)
  assert.equal(teachNotStarted(null, zero), false)
})
