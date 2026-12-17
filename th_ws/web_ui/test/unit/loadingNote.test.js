// LoadingNote の純ロジック（#81、parts/loadingNote.js）の unit。
// 段の文と経過秒・段切り替えで数え直さないことを縛る。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  loadingElapsedSec,
  loadingStartMs,
  loadingStageText,
} from '../../src/parts/loadingNote.js'

test('restarting は「準備しています」', () => {
  assert.equal(loadingStageText('restarting', 'ok'), '準備しています')
  assert.equal(loadingStageText('restarting', 'searching'), '準備しています')
})

test('loading は「地図を読み込んでいます」', () => {
  assert.equal(loadingStageText('loading', 'ok'), '地図を読み込んでいます')
})

test('段が空・不明で searching のときは「いまの位置を探しています」', () => {
  assert.equal(loadingStageText('', 'searching'), 'いまの位置を探しています')
  assert.equal(loadingStageText(null, 'searching'), 'いまの位置を探しています')
})

test('段が空・不明で searching でなければ「地図を読み込んでいます」', () => {
  assert.equal(loadingStageText('', 'ok'), '地図を読み込んでいます')
  assert.equal(loadingStageText(undefined, undefined), '地図を読み込んでいます')
  assert.equal(loadingStageText('unknown-stage', 'localizing'), '地図を読み込んでいます')
})

test('経過秒は開始時刻との差（床）', () => {
  assert.equal(loadingElapsedSec(1000, 1000), 0)
  assert.equal(loadingElapsedSec(1000, 12999), 11)
  assert.equal(loadingElapsedSec(1000, 13000), 12)
  assert.equal(loadingElapsedSec(1000, 500), 0)
  assert.equal(loadingElapsedSec(null, 5000), 0)
})

test('段が変わっても開始時刻を数え直さない（active の間は保つ）', () => {
  const start = loadingStartMs(null, true, 1000)
  assert.equal(start, 1000)
  // restarting → loading に切り替わる時刻でも開始はそのまま
  assert.equal(loadingStartMs(start, true, 8000), 1000)
  assert.equal(loadingElapsedSec(loadingStartMs(start, true, 8000), 8000), 7)
})

test('active=false で空へ戻し、次は新しい開始時刻から数える', () => {
  assert.equal(loadingStartMs(1000, false, 9000), null)
  assert.equal(loadingStartMs(null, true, 20000), 20000)
})
