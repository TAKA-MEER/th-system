// 状態の帯（Spec-webui.md §1.0.1・D123）の純関数 shell/stateBand.js。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  stateBandItems, linkDownNotice, unionFaultTypes, hasNotices, nextBandExpiryMs, stepBandGuide,
  isBandGuide, BAND_DONE_MS,
} from '../../src/shell/stateBand.js'
import { FAULT_SHORT_LABELS, FAULT_NEXT_LABELS, faultShortLabel } from '../../src/i18n/faults.js'
import { GUIDES } from '../../src/i18n/guides.js'

const keys = (items) => items.map((i) => i.key)
const byKey = (items, key) => items.find((i) => i.key === key)
const fault = (fault_type, active = true) => ({ active, fault_type, severity: 'RECOVERABLE' })

test('平常は何も出さない', () => {
  assert.deepEqual(stateBandItems({ mode: 'IDLE', fault: fault('NONE', false) }), [])
})

test('故障の全種別に短い「次にすること」がある', () => {
  for (const t of Object.keys(FAULT_SHORT_LABELS)) {
    assert.ok(FAULT_NEXT_LABELS[t], `${t} の次にすることが無い`)
  }
  for (const t of Object.keys(FAULT_NEXT_LABELS)) assert.ok(FAULT_SHORT_LABELS[t], `${t} は出ない種別`)
})

test('赤: 名前は faultShortLabel、× 印と次にすること', () => {
  const [it] = stateBandItems({ activeFaultTypes: ['DRIVE_RUNAWAY'] })
  assert.equal(it.tone, 'red')
  assert.equal(it.icon, 'ng')
  assert.equal(it.name, faultShortLabel('DRIVE_RUNAWAY'))
  assert.equal(it.next, FAULT_NEXT_LABELS.DRIVE_RUNAWAY)
})

test('active_faults と /safety/fault の和集合。重複は 1 件', () => {
  const both = stateBandItems({
    activeFaultTypes: ['LIMITER_DEAD', 'MUX_DEAD'], fault: fault('UI_DISCONNECTED'),
  })
  assert.deepEqual(keys(both), ['LIMITER_DEAD', 'MUX_DEAD', 'UI_DISCONNECTED'])
  assert.deepEqual(unionFaultTypes(['MUX_DEAD'], fault('MUX_DEAD')), ['MUX_DEAD'])
  // active でない /safety/fault は数えない
  assert.deepEqual(unionFaultTypes([], fault('MUX_DEAD', false)), [])
})

test('両方切れた: 片方 → 両方（先頭に太枠、▸ の後ろに 2 つ） → 片方', () => {
  const one = stateBandItems({ activeFaultTypes: ['ESP32_DISCONNECTED'] })
  assert.deepEqual(keys(one), ['ESP32_DISCONNECTED'])
  assert.equal(one[0].lead, false)
  assert.equal(one[0].name, faultShortLabel('ESP32_DISCONNECTED'))
  assert.equal(linkDownNotice(['ESP32_DISCONNECTED']), null)

  const two = stateBandItems({ activeFaultTypes: ['ESP32_DISCONNECTED', 'MUX_DEAD', 'LIDAR_LOST'] })
  assert.deepEqual(keys(two), ['link_down', 'LIDAR_LOST', 'ESP32_DISCONNECTED', 'MUX_DEAD'])
  assert.equal(two[0].lead, true)
  assert.equal(two[0].name, '機体の通信装置から先が切断')
  assert.equal(two[0].next, 'まず電源を確かめる')
  assert.ok(!two[0].name.includes('落ち'), '装置が落ちたと言い切らない')
  assert.deepEqual([two[1].name, two[1].group, two[2].name, two[2].group], ['LiDAR', 'link', '走行制御MCU', 'link'])
  assert.equal(two[3].group, null)

  const back = stateBandItems({ activeFaultTypes: ['LIDAR_LOST'] })
  assert.deepEqual(keys(back), ['LIDAR_LOST'])
  // 片方が active_faults、片方が /safety/fault でも両方とみなす
  assert.equal(stateBandItems({ activeFaultTypes: ['LIDAR_LOST'], fault: fault('ESP32_DISCONNECTED') })[0].key, 'link_down')
})

test('非常停止は押された所だけ、赤の最後で × 印なし', () => {
  const base = { mode: 'ESTOP', activeFaultTypes: ['LIDAR_LOST'], stopReasonKey: null }
  assert.deepEqual(keys(stateBandItems({ ...base, estopUi: true, estopFromUi: true })), ['LIDAR_LOST', 'estop_ui'])
  const both = stateBandItems({ ...base, estopUi: true, estopHw: true })
  assert.deepEqual(keys(both), ['LIDAR_LOST', 'estop_ui', 'estop_hw'])
  assert.deepEqual(both.slice(1).map((i) => [i.name, i.icon, i.next, i.tone]), [
    ['画面の非常停止', '', '', 'red'], ['機体の非常停止ボタン', '', '', 'red'],
  ])
  // 手押し（CARRY）
  assert.deepEqual(keys(stateBandItems({ mode: 'CARRY', estopHw: true })), ['estop_hw'])
  // 解除して確認を待つ間は入った所を出す
  assert.deepEqual(keys(stateBandItems({ mode: 'ESTOP', estopFromUi: true })), ['estop_ui'])
  // 重大フォルトで入ったときは、押されていないボタンの文を出さない
  assert.deepEqual(keys(stateBandItems({ mode: 'ESTOP', activeFaultTypes: ['MUX_DEAD'] })), ['MUX_DEAD'])
  // 解消して確認を待つ間は、止めたフォルトの名前を出し続ける
  assert.deepEqual(keys(stateBandItems({ mode: 'ESTOP', fault: fault('DRIVE_RUNAWAY', false) })), ['DRIVE_RUNAWAY'])
  assert.deepEqual(keys(stateBandItems({ mode: 'ESTOP', fault: fault('NONE', false) })), ['estop'])
})

test('通信断は赤 1 件だけ（古い知らせも自動ブレーキなしも出さない）', () => {
  const items = stateBandItems({
    stale: true, activeFaultTypes: ['LIDAR_LOST', 'ESP32_DISCONNECTED'], mode: 'ESTOP', estopHw: true,
    stopReasonKey: 'obstacle', guides: [{ key: 'target_lost' }], targetLost: true, autoBrakeOff: true,
    save: { phase: 'saving' },
  })
  assert.deepEqual(keys(items), ['stale'])
  assert.equal(items[0].name, '機体との通信が切れました')
  assert.equal(items[0].next, '機体の通信装置の電源を確かめる')
  assert.equal(items[0].tone, 'red')
})

test('黄: 止まっている理由は名前＋次にすること。fault は赤が言うので出さない', () => {
  for (const key of ['obstacle', 'presence', 'uncalibrated', 'blocked']) {
    const [it] = stateBandItems({ stopReasonKey: key })
    assert.equal(it.tone, 'yellow', key)
    assert.ok(it.name && it.next, key)
  }
  assert.equal(stateBandItems({ stopReasonKey: 'obstacle' })[0].name, '前に障害物があります')
  assert.equal(stateBandItems({ stopReasonKey: 'obstacle' })[0].next, 'どけるか、向きを変える')
  assert.deepEqual(stateBandItems({ stopReasonKey: 'fault' }), [])
  // W-1 が出ている間は出さない
  assert.deepEqual(stateBandItems({ stopReasonKey: 'obstacle', w1Active: true }), [])
})

// D136: 経路が塞がれた知らせ
const BLOCKED = { button: true, enabled: true, searching: false, noPath: false, error: null }

test('塞がれ: 黄の 1 件。時間は items に入れない', () => {
  const [it, ...rest] = stateBandItems({ blocked: BLOCKED })
  assert.deepEqual(rest, [])
  assert.equal(it.key, 'path_blocked')
  assert.equal(it.tone, 'yellow')
  assert.equal(it.name, '経路が塞がれています')
  assert.equal(it.next, '物をどける　空けば自動で続きを走ります')
  assert.deepEqual(it.blocked, { button: true, enabled: true, searching: false })
  assert.doesNotMatch(JSON.stringify(it), /秒/)
})

test('塞がれ: 同じことを言う停止理由は重ねない。ほかの理由は残す', () => {
  for (const stopReasonKey of ['obstacle', 'blocked']) {
    assert.deepEqual(keys(stateBandItems({ blocked: BLOCKED, stopReasonKey })), ['path_blocked'])
  }
  assert.deepEqual(keys(stateBandItems({ blocked: BLOCKED, stopReasonKey: 'presence' })), ['path_blocked', 'presence'])
})

test('塞がれ: 2 行目は 探している／別の道なし／拒否の理由 で替わる', () => {
  const next = (b) => stateBandItems({ blocked: { ...BLOCKED, ...b } })[0].next
  assert.equal(next({ searching: true }), '別の道を探しています')
  assert.equal(next({ noPath: true }), '別の道は見つかりませんでした　空けば自動で続きを走ります')
  assert.equal(next({ error: '理由X', noPath: true }), '理由X')
})

test('塞がれ: 通信が切れている間は通信断だけ', () => {
  assert.deepEqual(keys(stateBandItems({ stale: true, blocked: BLOCKED })), ['stale'])
})

test('黄の案内は帯に出る。帯に移さないものは出さない', () => {
  for (const key of ['target_lost', 'line_lost', 'summon_target_lost', 'summon_clear_timeout',
    'leash_not_connected', 'venue_save_failed', 'teach_save_failed', 'estop_held_at_boot']) {
    assert.ok(isBandGuide(key), key)
    const [it] = stateBandItems({ guides: [{ key }] })
    assert.equal(it?.tone, 'yellow', key)
  }
  for (const key of ['register_rejected', 'register_target_lost', 'route_no_map', 'route_unreadable']) {
    assert.equal(isBandGuide(key), false, key)
    assert.deepEqual(stateBandItems({ guides: [{ key }] }), [], key)
  }
  assert.ok(byKey(stateBandItems({ guides: [{ key: 'venue_save_failed', detail: '理由X' }] }), 'venue_save_failed')
    .next.includes('理由X'))
})

test('見失いの文は 1 か所だけ', () => {
  const lost = (extra) => keys(stateBandItems({ targetLost: true, ...extra }))
  assert.deepEqual(lost({}), ['target_lost'])
  assert.deepEqual(lost({ guides: [{ key: 'target_lost' }] }), ['target_lost'])
  assert.deepEqual(lost({ guides: [{ key: 'summon_target_lost' }, { key: 'target_lost' }] }), ['summon_target_lost'])
  // 登録中の見失いは W-3 が言う
  assert.deepEqual(lost({ registerLostShown: true }), [])
})

test('白: 到着は案内の文と同じ。約 5 秒で消える（境界）', () => {
  const guides = [{ key: 'route_end', shownAtMs: 1000 }, { key: 'home_arrived', shownAtMs: 1000 }]
  const at = (nowMs) => stateBandItems({ nowMs, guides })
  assert.equal(at(1000)[0].name, GUIDES.route_end)
  assert.equal(at(1000)[1].name, GUIDES.home_arrived)
  assert.deepEqual(at(1000).map((i) => [i.tone, i.icon]), [['white', 'done'], ['white', 'done']])
  assert.equal(at(1000 + BAND_DONE_MS - 1).length, 2)
  assert.equal(at(1000 + BAND_DONE_MS).length, 0)
  assert.equal(BAND_DONE_MS, 5000)
  assert.equal(nextBandExpiryMs({ nowMs: 1000, guides }), 6000)
  assert.equal(nextBandExpiryMs({ nowMs: 6000, guides }), null)
})

test('教示の保存: 保存中 → 保存しました（長さ）。名前が無ければ省く。5 秒で消える', () => {
  const [saving] = stateBandItems({ save: { phase: 'saving', name: '北側通路' } })
  assert.deepEqual([saving.name, saving.tone, saving.icon], ['「北側通路」を保存しています', 'white', ''])
  const save = { phase: 'saved', name: '北側通路', meters: 3.42, savedAtMs: 100 }
  const [saved] = stateBandItems({ nowMs: 100, save })
  assert.deepEqual([saved.name, saved.next, saved.icon], ['「北側通路」を保存しました', '3.4 m', 'done'])
  assert.equal(stateBandItems({ nowMs: 100 + BAND_DONE_MS - 1, save }).length, 1)
  assert.equal(stateBandItems({ nowMs: 100 + BAND_DONE_MS, save }).length, 0)
  const [noName] = stateBandItems({ nowMs: 100, save: { phase: 'saved', name: '', meters: 0, savedAtMs: 100 } })
  assert.deepEqual([noName.name, noName.next], ['保存しました', ''])
  assert.equal(nextBandExpiryMs({ nowMs: 100, save }), 5100)
})

test('並び順は赤・黄・白。自動ブレーキなしは何件あっても残る', () => {
  const items = stateBandItems({
    nowMs: 0, mode: 'ESTOP', estopHw: true, activeFaultTypes: ['MUX_DEAD', 'LIDAR_LOST', 'ESP32_DISCONNECTED'],
    stopReasonKey: 'obstacle', guides: [{ key: 'teach_save_failed' }, { key: 'route_end', shownAtMs: 0 }],
    targetLost: true, autoBrakeOff: true,
  })
  assert.deepEqual(keys(items), ['link_down', 'LIDAR_LOST', 'ESP32_DISCONNECTED', 'MUX_DEAD', 'estop_hw',
    'obstacle', 'teach_save_failed', 'target_lost', 'auto_brake_off', 'route_end'])
  assert.deepEqual(items.map((i) => i.tone),
    ['red', 'red', 'red', 'red', 'red', 'yellow', 'yellow', 'yellow', 'yellow', 'white'])
})

test('直近の異常を出すかの判定で、自動ブレーキなしは数えない', () => {
  assert.equal(hasNotices(stateBandItems({ autoBrakeOff: true })), false)
  assert.equal(hasNotices(stateBandItems({ autoBrakeOff: true, stopReasonKey: 'obstacle' })), true)
})

// ── 帯の案内の寿命 ──
const run = (guide, ...steps) => steps.reduce((g, ctx) => (g ? stepBandGuide(g, ctx) : null), guide)
const G = (key, modeAtOpen, extra = {}) => ({ key, modeAtOpen, shownAtMs: 0, ...extra })
const LOST = { selected_index: -1, is_lost: true }
const HELD = { selected_index: 0, is_lost: false }

test('黄の案内はモードが変わると消える（stamp が無くても残り続けない）', () => {
  for (const key of ['target_lost', 'summon_target_lost', 'line_lost', 'summon_clear_timeout',
    'leash_not_connected', 'venue_save_failed', 'teach_save_failed', 'estop_held_at_boot']) {
    assert.equal(run(G(key, 'A'), { mode: 'B' }), null, key)
    assert.ok(run(G(key, 'A'), { mode: 'A' }), key)
  }
})

test('target_lost は選び直すと消える。見失う前の受信では消えない', () => {
  const g = G('target_lost', 'FOLLOW')
  assert.ok(run(g, { mode: 'FOLLOW', stateName: 'RUN', targets: HELD }), '届いた直後の古い受信では消えない')
  assert.ok(run(g, { mode: 'FOLLOW', stateName: 'SELECT', targets: LOST }))
  assert.equal(run(g, { mode: 'FOLLOW', stateName: 'SELECT', targets: LOST },
    { mode: 'FOLLOW', stateName: 'SELECT', targets: HELD }), null)
  // 対象の受信が無くても、止まったあと走り出せば消える
  assert.equal(run(g, { mode: 'FOLLOW', stateName: 'SELECT' }, { mode: 'FOLLOW', stateName: 'RUN' }), null)
  assert.ok(run(g, { mode: 'FOLLOW', stateName: 'RUN' }), '案内が状態より先に届いても消えない')
})

test('summon の案内は POINT を出ると消える', () => {
  for (const key of ['summon_target_lost', 'summon_clear_timeout']) {
    const g = G(key, 'SUMMON')
    assert.ok(run(g, { mode: 'SUMMON', stateName: 'WAIT_CLEAR' }, { mode: 'SUMMON', stateName: 'POINT' }), key)
    assert.equal(run(g, { mode: 'SUMMON', stateName: 'POINT' }, { mode: 'SUMMON', stateName: 'NAV' }), null, key)
  }
})

test('teach_save_failed は保存し直し・保存・選び直しで消える（届いた直後の SAVING では消えない）', () => {
  const g = G('teach_save_failed', 'TEACH_MANUAL')
  const ctx = (stateName) => ({ mode: 'TEACH_MANUAL', stateName })
  assert.ok(run(g, ctx('SAVING'), ctx('PAUSE')))
  for (const st of ['SAVING', 'SAVING_EXIT', 'SAVED', 'ROUTE_SEL']) {
    assert.equal(run(g, ctx('PAUSE'), ctx(st)), null, st)
  }
})

test('venue_save_failed は保存できたら・未保存が無くなったら消える', () => {
  const g = G('venue_save_failed', 'PREP')
  const ctx = (stateName, unsaved) => ({ mode: 'PREP', stateName, unsaved })
  assert.ok(run(g, ctx('MAPPING', ['venue_map'])))
  assert.equal(run(g, ctx('MAPPING', ['venue_map']), ctx('SAVED', ['venue_map'])), null)
  assert.equal(run(g, ctx('MAPPING', ['venue_map']), ctx('MAPPING', [])), null)
})

test('estop_held_at_boot は押下を見てから離れると消える', () => {
  const g = G('estop_held_at_boot', 'INIT')
  assert.ok(run(g, { mode: 'INIT', estopHw: false }))
  assert.equal(run(g, { mode: 'INIT', estopHw: true }, { mode: 'INIT', estopHw: false }), null)
})

test('白の案内は時刻で消える', () => {
  const g = G('home_arrived', 'HOME_NAV')
  assert.ok(run(g, { nowMs: 4999, mode: 'AT_HOME' }))
  assert.equal(run(g, { nowMs: 5000, mode: 'AT_HOME' }), null)
  assert.equal(run(g, { nowMs: 0, mode: 'AT_HOME', commonClose: () => true }), null)
})

test('到着の白は着いた端の名前で出す（D130）', () => {
  const guides = [{ key: 'route_end', shownAtMs: 0 }]
  assert.equal(stateBandItems({ guides, arrivedEnd: 'start' })[0].name, '経路の始点に到着しました')
  assert.equal(stateBandItems({ guides, arrivedEnd: 'end' })[0].name, '経路の終点に到着しました')
  assert.equal(stateBandItems({ guides })[0].name, '経路の終点に到着しました')
})

test('見失いの 2 種は、次にすることの短い形を持つ', () => {
  for (const key of ['target_lost', 'summon_target_lost']) {
    assert.equal(stateBandItems({ guides: [{ key }] })[0].nextShort, '立ってほしい位置に立つ')
  }
  assert.equal(stateBandItems({ targetLost: true })[0].nextShort, '立ってほしい位置に立つ')
  assert.equal(stateBandItems({ activeFaultTypes: ['LIDAR_LOST'] })[0].nextShort, '')
})

test('「？」の一言は 5 秒だけ、機体からの知らせの後ろに出す（§3.3.6）', () => {
  const hint = { shownAtMs: 1000, enabled: true }
  const keys = (input) => stateBandItems(input).map((i) => i.key)
  assert.deepEqual(keys({ nowMs: 1000, helpHint: hint }), ['help_hint'])
  assert.deepEqual(keys({ nowMs: 5999, helpHint: hint }), ['help_hint'])
  assert.deepEqual(keys({ nowMs: 6000, helpHint: hint }), [])
  assert.deepEqual(keys({ nowMs: 1000, helpHint: hint, stopReasonKey: 'obstacle' }), ['obstacle', 'help_hint'])
  assert.deepEqual(keys({ nowMs: 1000, helpHint: hint, activeFaultTypes: ['LIDAR_LOST'] }), ['LIDAR_LOST', 'help_hint'])
  assert.deepEqual(keys({ nowMs: 1000, helpHint: hint, stale: true }), ['stale', 'help_hint'])
  assert.deepEqual(keys({ nowMs: 1000, helpHint: hint, autoBrakeOff: true }), ['auto_brake_off', 'help_hint'])
  assert.notEqual(stateBandItems({ nowMs: 1000, helpHint: { shownAtMs: 1000, enabled: false } })[0].name,
    stateBandItems({ nowMs: 1000, helpHint: hint })[0].name)
  // 直近の異常の表示を消さない・鳴らさない（白で ✓ なし）・時計で消える
  const [only] = stateBandItems({ nowMs: 1000, helpHint: hint })
  assert.equal(hasNotices([only]), false)
  assert.deepEqual([only.tone, only.icon], ['white', ''])
  assert.equal(nextBandExpiryMs({ nowMs: 1000, helpHint: hint }), 6000)
})
