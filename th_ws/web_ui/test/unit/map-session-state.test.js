// /map_session/status から「会場地図を開いたか」を導く純関数（Spec-webui §3.11 S-21）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseMapSession, venueMapOpenedFromStatus, resolveMapOpened, venueMapJustOpened } from '../../src/ros/mapSessionState.js'

const st = (mode, slot = 'VENUE') => parseMapSession({ slot, mode, dirty: false, instance_id: 'x' })

test('parseMapSession: 読めなければ null', () => {
  assert.equal(parseMapSession(null), null)
  assert.equal(parseMapSession({}), null)
  assert.deepEqual(st('LOCALIZING'), { slot: 'VENUE', mode: 'LOCALIZING', dirty: false, instance_id: 'x', view_rotation_deg: 0 })
})

// D118: 機体に保存済みの表示の向き（度）をそのまま受け取る。古い機体が
// 送らないときは 0（回していない）。
test('parseMapSession: view_rotation_deg を受け取る（無いときは 0）', () => {
  const withRot = parseMapSession({ slot: 'VENUE', mode: 'LOCALIZING', dirty: false, view_rotation_deg: 90 })
  assert.equal(withRot.view_rotation_deg, 90)
  assert.equal(st('LOCALIZING').view_rotation_deg, 0)
})

test('LOCALIZING の VENUE だけが「開いた」', () => {
  assert.equal(venueMapOpenedFromStatus(st('LOCALIZING')), true)
  assert.equal(venueMapOpenedFromStatus(st('UNLOADED')), false)
  assert.equal(venueMapOpenedFromStatus(st('MAPPING')), false)
  assert.equal(venueMapOpenedFromStatus(st('LOCALIZING', 'ROUTE')), false)
  assert.equal(venueMapOpenedFromStatus(null), null)
})

test('resolveMapOpened: 機体の値を優先し、届く前だけローカルの応答を使う', () => {
  assert.equal(resolveMapOpened(st('LOCALIZING'), undefined), true)    // ローカルが空でも開いた
  assert.equal(resolveMapOpened(st('UNLOADED'), true), false)          // ローカルが残っていても偽
  assert.equal(resolveMapOpened(st('MAPPING'), true), false)
  assert.equal(resolveMapOpened(null, true), true)                     // 届く前は従来どおり
  assert.equal(resolveMapOpened(null, undefined), false)
})

test('venueMapJustOpened: false から true だけを新規オープンとして数える', () => {
  assert.equal(venueMapJustOpened(null, st('LOCALIZING')), false) // 未受信→開は再読込
  assert.equal(venueMapJustOpened(st('UNLOADED'), st('LOCALIZING')), true)
  assert.equal(venueMapJustOpened(st('MAPPING'), st('LOCALIZING')), true)
  assert.equal(venueMapJustOpened(null, null, false, true), true) // この画面で開く操作が成功
  assert.equal(venueMapJustOpened(null, null, true, true), false)
  assert.equal(venueMapJustOpened(st('LOCALIZING'), null), false)
  assert.equal(venueMapJustOpened(null, st('LOCALIZING')), false) // 開→切断→開
  assert.equal(venueMapJustOpened(st('UNLOADED'), null), false)
})
