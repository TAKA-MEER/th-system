// S-14 の「再生」を押せるかの判定（A-23 ②）と、地図の読み込み中の判定（A-22）の unit。
// screens/s14Localize.js の純関数を試す（Spec-webui.md §3.7）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { replayRunGate, mapLoadingVisible, replayAtEndView, replayDirectionNote } from '../../src/screens/s14Localize.js'
import { routeArrowPlacements } from '../../src/parts/routeArrowPlacements.js'
import {
  S14_QUALITY_FAILED,
  S14_QUALITY_OFF_ROUTE,
  S14_QUALITY_SEARCHING,
  S14_AT_END_FWD,
  S14_AT_END_REV,
  S14_NOTE_AMBIGUOUS,
  S14_NOTE_OPPOSITE_FAILED,
} from '../../src/i18n/screens.js'

test('LOCALIZE は確度にかかわらず「再生」を押せず、理由を返す', () => {
  const cases = [
    ['searching', S14_QUALITY_SEARCHING],
    ['failed', S14_QUALITY_FAILED],
    ['off_route', S14_QUALITY_OFF_ROUTE],
    // 位置は決まったが reload/TF 待ちの間、未受信、画像の無い経路の読み直し中。
    ['high', S14_QUALITY_SEARCHING],
    ['low_margin', S14_QUALITY_SEARCHING],
    ['unknown', S14_QUALITY_SEARCHING],
    ['', S14_QUALITY_SEARCHING],
    [undefined, S14_QUALITY_SEARCHING],
  ]
  for (const [quality, reason] of cases) {
    const gate = replayRunGate('LOCALIZE', quality)
    assert.equal(gate.enabled, false, `quality=${String(quality)}`)
    assert.equal(gate.reason, reason, `quality=${String(quality)}`)
  }
})

test('READY は押せる（画像の無い経路＝unknown も始点決め打ちで READY に進む）', () => {
  for (const quality of ['high', 'low_margin', 'unknown', '', undefined]) {
    const gate = replayRunGate('READY', quality)
    assert.equal(gate.enabled, true, `quality=${String(quality)}`)
    assert.equal(gate.reason, null)
  }
})

test('PAUSE の「再生」（一時停止の再開）は押せる', () => {
  assert.deepEqual(replayRunGate('PAUSE', 'high'), { enabled: true, reason: null })
})

test('RUN の「再生」も止めない', () => {
  assert.deepEqual(replayRunGate('RUN', undefined), { enabled: true, reason: null })
})

test('地図の読み込み中は LOCALIZE の間だけ出す', () => {
  // 探索＋読み直し中は、地図が届いていても出す。
  assert.equal(mapLoadingVisible('LOCALIZE', 'searching', true), true)
  // 地図のトピックがまだ届いていない間も出す。
  assert.equal(mapLoadingVisible('LOCALIZE', '', false), true)
  assert.equal(mapLoadingVisible('LOCALIZE', undefined, false), true)
  // 地図が届いていて探索もしていなければ出さない。
  assert.equal(mapLoadingVisible('LOCALIZE', '', true), false)
  // 失敗・経路から離れている（読み込みは終わった／失敗した）は出さない。
  assert.equal(mapLoadingVisible('LOCALIZE', 'failed', false), false)
  assert.equal(mapLoadingVisible('LOCALIZE', 'off_route', false), false)
  // LOCALIZE を抜けたら出さない。
  assert.equal(mapLoadingVisible('READY', 'searching', false), false)
  assert.equal(mapLoadingVisible('RUN', 'searching', false), false)
})

test('#52 at_end の READY/PAUSE は押せず、向きで始点・終点の文が入れ替わる', () => {
  const fwd = { at_end: true, reverse: false }
  const rev = { at_end: true, reverse: true }
  assert.deepEqual(replayRunGate('READY', 'high', fwd), { enabled: false, reason: S14_AT_END_FWD })
  assert.deepEqual(replayRunGate('PAUSE', 'high', fwd), { enabled: false, reason: S14_AT_END_FWD })
  assert.deepEqual(replayRunGate('READY', 'high', rev), { enabled: false, reason: S14_AT_END_REV })
  assert.deepEqual(replayAtEndView('READY', rev), { atEnd: true, text: S14_AT_END_REV })
  // at_end が無い（古い機体）・false は従来どおり押せる。
  assert.equal(replayRunGate('READY', 'high', {}).enabled, true)
  assert.equal(replayRunGate('READY', 'high', { at_end: false }).enabled, true)
  assert.equal(replayAtEndView('RUN', fwd).atEnd, false)
})

test('D130 画面に出す文に「順再生」「逆再生」を使わない', async () => {
  for (const name of ['screens', 'help', 'reasons', 'states']) {
    const mod = await import(`../../src/i18n/${name}.js`)
    const texts = []
    const walk = (v) => {
      if (typeof v === 'string') texts.push(v)
      else if (typeof v === 'function') {
        try { walk(v('x', 1)) } catch { /* 引数の形が違う関数は対象外 */ }
      } else if (v && typeof v === 'object') Object.values(v).forEach(walk)
    }
    Object.values(mod).forEach(walk)
    assert.ok(texts.length > 0, name)
    assert.deepEqual(texts.filter((t) => /順再生|逆再生/.test(t)), [], name)
  }
})

test('D130 向きの注意は止まっている間だけ', () => {
  const st = { direction_note: 'ambiguous' }
  assert.equal(replayDirectionNote('READY', st), S14_NOTE_AMBIGUOUS)
  assert.equal(replayDirectionNote('PAUSE', { direction_note: 'opposite_failed' }), S14_NOTE_OPPOSITE_FAILED)
  assert.equal(replayDirectionNote('RUN', st), null)
  assert.equal(replayDirectionNote('LOCALIZE', st), null)
  assert.equal(replayDirectionNote('READY', {}), null)
})

test('D130 矢印の位置は経路に沿い、短い経路でも 1 つ出る', () => {
  const marks = routeArrowPlacements([[0, 0], [100, 0], [100, 100]], 50, 5)
  assert.deepEqual(marks.map((m) => [Math.round(m.x), Math.round(m.y), Math.round(m.deg)]),
    [[25, 0, 0], [75, 0, 0], [100, 25, 90], [100, 75, 90]])
  assert.equal(routeArrowPlacements([[0, 0], [10, 0]], 50, 5).length, 1)
  assert.deepEqual(routeArrowPlacements([[0, 0]], 50, 5), [])
  assert.deepEqual(routeArrowPlacements([[1, 1], [1, 1]], 50, 5), [])
})
