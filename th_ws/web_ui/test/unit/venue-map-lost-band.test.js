// SM-3.1.2-167: 「地図の作成が途切れました」の帯（stateBand.js）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stateBandItems } from '../../src/shell/stateBand.js'
import { reasonLabel } from '../../src/i18n/reasons.js'

const keys = (input) => stateBandItems(input).map((i) => i.key)

test('試験準備と、そこからの非常停止・手押しの間に出す', () => {
  for (const mode of ['PREP', 'ESTOP', 'CARRY']) {
    assert.ok(keys({ mode, venueMapLost: true }).includes('venue_map_lost'), mode)
  }
})

test('失っていない・ほかのモード・通信断では出さない', () => {
  assert.ok(!keys({ mode: 'PREP' }).includes('venue_map_lost'))
  assert.ok(!keys({ mode: 'IDLE', venueMapLost: true }).includes('venue_map_lost'))
  assert.ok(!keys({ mode: 'PREP', venueMapLost: true, stale: true }).includes('venue_map_lost'))
})

test('帯の文と、押せないボタンの理由は同じ', () => {
  const it = stateBandItems({ mode: 'PREP', venueMapLost: true }).find((i) => i.key === 'venue_map_lost')
  assert.equal(it.tone, 'yellow')
  assert.equal(reasonLabel('venue_mapping_lost'), `${it.name}。${it.next}`)
})
