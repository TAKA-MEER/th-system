// #53・#71: 案内文が引用するボタン名は、実際のボタンの語（TOGGLE_* 定数）と
// 一致しなければならない。定数を埋め込んで作る形にし、旧表記が残っていないことも縛る。
import test from 'node:test'
import assert from 'node:assert/strict'
import { TOGGLE_REPLAY, TOGGLE_RESUME, TOGGLE_RUN, TOGGLE_STOP } from '../../src/i18n/states.js'
import { BADGE_GOTO_PAUSED, S14_POSE_PAUSE_RESUMABLE, S14_POSE_READY } from '../../src/i18n/screens.js'
import { REJECT_REASONS } from '../../src/i18n/reasons.js'
import { S40_QUIT, s40GuideText } from '../../src/i18n/calib.js'

test('トグルの語は spec の固定語（停止する／走行する／再開する／再生する）', () => {
  assert.equal(TOGGLE_STOP, '停止する')
  assert.equal(TOGGLE_RUN, '走行する')
  assert.equal(TOGGLE_RESUME, '再開する')
  assert.equal(TOGGLE_REPLAY, '再生する')
})

test('#53: S14 の案内は実際のボタン名（再生する／再開する）を引用する', () => {
  assert.ok(S14_POSE_READY.includes(`『${TOGGLE_REPLAY}』`), S14_POSE_READY)
  assert.ok(!S14_POSE_READY.includes('『再生』'))
  assert.ok(S14_POSE_PAUSE_RESUMABLE.includes(`「${TOGGLE_RESUME}」`), S14_POSE_PAUSE_RESUMABLE)
  assert.ok(!S14_POSE_PAUSE_RESUMABLE.includes('「再生」'))
})

test('#71: 行き先の理由は実際のボタン名（再開する）を引用する', () => {
  assert.ok(BADGE_GOTO_PAUSED.includes(`「${TOGGLE_RESUME}」`), BADGE_GOTO_PAUSED)
  assert.ok(!BADGE_GOTO_PAUSED.includes('「走行」'))
  assert.ok(REJECT_REASONS.goto_while_nav.includes(`「${TOGGLE_RESUME}」`), REJECT_REASONS.goto_while_nav)
  assert.ok(!REJECT_REASONS.goto_while_nav.includes('「走行」'))
})

test('#55: 校正の案内は実際のボタン名（やめる）を引用し「中断」と書かない', () => {
  assert.equal(S40_QUIT, 'やめる')
  for (const item of ['LINEAR', 'ROTATION', 'BLIND']) {
    const text = s40GuideText(item, { commanded: 1 })
    assert.ok(text.includes(`「${S40_QUIT}」`), `${item}: ${text}`)
    assert.ok(!text.includes('「中断」'), `${item}: ${text}`)
  }
})
