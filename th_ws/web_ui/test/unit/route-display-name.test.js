import { test } from 'node:test'
import assert from 'node:assert/strict'
import { routeDisplayName } from '../../src/parts/routeDisplayName.js'

function expected(date) {
  const mm = String(date.getMinutes()).padStart(2, '0')
  return `名前なし ${date.getMonth() + 1}/${date.getDate()} ${date.getHours()}:${mm}`
}

test('ミリ秒の id（名前=id）→ 名前なし＋現地時刻', () => {
  const d = new Date(2026, 11, 16, 17, 19, 5)
  const id = `route_${d.getTime()}`
  assert.equal(routeDisplayName({ id, name: id }), expected(d))
})

test('YYYYMMDD_HHMMSS の id（名前=id）→ 名前なし＋現地時刻', () => {
  const d = new Date(2026, 0, 3, 9, 5, 7)
  assert.equal(routeDisplayName({ id: 'route_20260103_090507', name: 'route_20260103_090507' }), expected(d))
})

test('名前が空でも id から名前なし＋現地時刻', () => {
  const d = new Date(2026, 11, 16, 17, 19, 5)
  const id = `route_${d.getTime()}`
  assert.equal(routeDisplayName({ id, name: '' }), expected(d))
  assert.equal(routeDisplayName({ id, name: null }), expected(d))
})

test('名前があればそのまま（id が生成形でも）', () => {
  assert.equal(routeDisplayName({ id: 'route_1234567890123', name: '経路A' }), '経路A')
})

test('名前が空で生成形でない id なら id のまま', () => {
  assert.equal(routeDisplayName({ id: 'demo-route', name: '' }), 'demo-route')
})

test('名前が id と同じでも生成形でなければそのまま', () => {
  assert.equal(routeDisplayName({ id: 'my-route', name: 'my-route' }), 'my-route')
})
