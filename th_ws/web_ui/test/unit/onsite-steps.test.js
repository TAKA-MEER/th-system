// brief-onsite-ux UX-1: prepSteps() / testSteps() のユニットテスト。
// 各段の完了条件と currentIndex（「未完了の最初の段」。全部完了なら最後の段）を
// 検証する。ROS / React 不要の純関数なので node --test で直接走る。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  GOTO_BLOCKED_MODES, NAV_MODES, VENUE_GATED_MODES, abortAvailable, atHomeHeading, jogAllowedForMode, nextDest, nextPanelPin, onsiteReasons,
  prepSteps, remainingToDest, runBlockedByVenue, testSteps,
} from '../../src/screens/onsiteSteps.js'
import { OP_BUTTON_KINDS } from '../../src/parts/opKinds.js'

test('NAV_MODES は S-21 の移動系モードを持ち、IDLE を含まない', () => {
  assert.deepEqual(
    [...NAV_MODES].sort(),
    ['AT_PANEL', 'HOME_NAV', 'PANEL_NAV', 'SUMMON'].sort(),
  )
  assert.equal(NAV_MODES.includes('IDLE'), false)
})

// ── UX-2-a: ボタンの形の種別 ────────────────────────────────
// 識別は色だけにしないためのクラス。特に「停止」は他と絶対に同じ形にしない
// （theme.css の .btn-stop は丸太枠）。OP_BUTTON_KINDS は node --test から
// 直接 import できる純モジュール（JSX なし）であることも同時に固定する。

test('UX-2-a: OP_BUTTON_KINDS は青塗り・停止・登録・手動・保存・終了を区別する', () => {
  const values = Object.values(OP_BUTTON_KINDS)
  assert.deepEqual(
    new Set(values).size,
    values.length,
    'どの kind も同じクラス名を共有しない',
  )
  assert.equal(new Set(values).has(undefined), false)
})

test('UX-2-a: 「停止」は他のどの kind とも異なるクラスを持つ', () => {
  const stop = OP_BUTTON_KINDS.stop
  assert.ok(stop && stop.startsWith('btn-'))
  for (const [key, value] of Object.entries(OP_BUTTON_KINDS)) {
    if (key !== 'stop') assert.notEqual(value, stop, `${key} が停止と同じクラス`)
  }
})

test('UX-2-a: 進む/停止/登録/手動/保存/終了の 6 kind が揃っている', () => {
  assert.deepEqual(
    Object.keys(OP_BUTTON_KINDS).sort(),
    ['advance', 'finish', 'manual', 'register', 'save', 'stop'].sort(),
  )
})

// ── UX-2-d: 手動操作の可否 ───────────────────────────────────
// attributes.yaml の jog 値からだけ判定する純関数。安全側の設定
// （jog_gate/guards.py）は触らないので、「該当モードでは押せない」を表示する。

const attributesLike = {
  IDLE: { jog: 'denied' },
  INIT: { jog: 'denied' },
  CARRY: { jog: 'denied' },
  ESTOP: { jog: 'denied' },
  CALIB: { jog: 'denied' },
  OPCHECK: { jog: 'denied' },
  PREP: { jog: 'allowed' },
  AT_PANEL: { jog: 'allowed' },
  PANEL_NAV: { jog: 'allowed' },
  SUMMON: { jog: 'allowed' },
  HOME_NAV: { jog: 'allowed' },
  MANUAL: { jog: 'is_drive' },
}

test('UX-2-d: jogAllowedForMode は attributes の jog 値のまま判定する', () => {
  for (const denied of ['IDLE', 'INIT', 'CARRY', 'ESTOP', 'CALIB', 'OPCHECK']) {
    assert.equal(jogAllowedForMode(denied, attributesLike), false, `${denied} は手動不可`)
  }
  for (const allowed of ['PREP', 'AT_PANEL', 'PANEL_NAV', 'SUMMON', 'HOME_NAV', 'MANUAL']) {
    assert.equal(jogAllowedForMode(allowed, attributesLike), true, `${allowed} は手動可`)
  }
})

test('UX-2-d: 未知モードや attributes 無しは「押せる側」に倒す（サーバが拒否を返す）', () => {
  assert.equal(jogAllowedForMode('BOGUS', attributesLike), true)
  assert.equal(jogAllowedForMode('IDLE', null), true)
  assert.equal(jogAllowedForMode(null, attributesLike), true)
  assert.equal(jogAllowedForMode(undefined, {}), true)
})

// pins に PANEL/HOME を両方持たせて destHome/destNextPanel を消し、manual の
// 判定だけを見る（両方のピンが無い場合の挙動は UX-6-b のテーブルで別に見る）。
const PINS_BOTH = [{ kind: 'PANEL' }, { kind: 'HOME' }]
// SM-3.1.2-118: SUMMON は全状態で行き先を選べない（PAUSE 以外は goto_moving）。
const GOTO_MOVING = {
  destHome: 'goto_moving', destNextPanel: 'goto_moving', destSummonHere: 'goto_moving', destMove: 'goto_moving',
}

test('UX-2-d: onsiteReasons は手動不可モードにだけ jog_denied を返す', () => {
  assert.deepEqual(onsiteReasons({ mode: 'IDLE', attributes: attributesLike, pins: PINS_BOTH }), { manual: 'jog_denied' })
  assert.deepEqual(onsiteReasons({ mode: 'PREP', attributes: attributesLike, pins: PINS_BOTH }), {})
  assert.deepEqual(onsiteReasons({ mode: 'AT_PANEL', attributes: attributesLike, pins: PINS_BOTH }), {})
  assert.deepEqual(onsiteReasons({ mode: null, attributes: attributesLike, pins: PINS_BOTH }), {})
  // pins/working 無しの既定呼び出し（S20Prep.jsx の実際の呼び方）。pins 既定は
  // [] なので destHome/destNextPanel も一緒に返るが、mode が無いので manual は無い。
  assert.deepEqual(onsiteReasons({}), { destHome: 'no_home_pin', destNextPanel: 'no_panel_pin' })
})

// ── UX-6-b: S-21「次の行き先」3 ボタンのバッジ真偽表 ────────────────────────
// working 中はピンの有無に関係なく working_in_progress（guards.py の
// _goto_allowed は ctx.flags.working を pin_kinds より先に見る）。working で
// なければ、PANEL ピンが無いと destNextPanel、HOME ピンが無いと destHome に
// no_panel_pin/no_home_pin（venue_nav_core.find_home_goal が HOME ピンを探す）。

test('UX-6-b: working 中は 3 ボタンとも working_in_progress（ピンの有無に関係なく）', () => {
  // 8-g P2-ui: working 中は手動（manual）も working_in_progress。
  assert.deepEqual(
    onsiteReasons({ mode: 'AT_PANEL', attributes: attributesLike, pins: PINS_BOTH, working: true }),
    { manual: 'working_in_progress', destHome: 'working_in_progress', destNextPanel: 'working_in_progress', destSummonHere: 'working_in_progress' },
  )
  assert.deepEqual(
    onsiteReasons({ mode: 'AT_PANEL', attributes: attributesLike, pins: [], working: true }),
    { manual: 'working_in_progress', destHome: 'working_in_progress', destNextPanel: 'working_in_progress', destSummonHere: 'working_in_progress' },
  )
})

test('UX-6-b: working でなければ PANEL ピン無しで destNextPanel だけに no_panel_pin', () => {
  assert.deepEqual(
    onsiteReasons({ mode: 'AT_PANEL', attributes: attributesLike, pins: [{ kind: 'HOME' }], working: false }),
    { destNextPanel: 'no_panel_pin' },
  )
})

test('UX-6-b: working でなければ HOME ピン無しで destHome だけに no_home_pin', () => {
  assert.deepEqual(
    onsiteReasons({ mode: 'AT_PANEL', attributes: attributesLike, pins: [{ kind: 'PANEL' }], working: false }),
    { destHome: 'no_home_pin' },
  )
})

test('UX-6-b: PANEL/HOME どちらも無ければ両方のバッジが出る', () => {
  assert.deepEqual(
    onsiteReasons({ mode: 'AT_PANEL', attributes: attributesLike, pins: [], working: false }),
    { destHome: 'no_home_pin', destNextPanel: 'no_panel_pin' },
  )
})

test('UX-6-b: PANEL/HOME どちらも在れば working でなくてもバッジは無い', () => {
  assert.deepEqual(
    onsiteReasons({ mode: 'AT_PANEL', attributes: attributesLike, pins: PINS_BOTH, working: false }),
    {},
  )
})

test('UX-6-b: 手動は jog_denied を優先し、SUMMON/WAIT_CLEAR で wait_clear_active', () => {
  // jog_denied なモード（IDLE）では wait_clear_active の条件を満たしていても jog_denied 優先。
  assert.deepEqual(
    onsiteReasons({
      mode: 'IDLE', stateName: 'WAIT_CLEAR', attributes: attributesLike, pins: PINS_BOTH,
    }),
    { manual: 'jog_denied' },
  )
  // SUMMON は jog 許可モードなので、WAIT_CLEAR のときだけ wait_clear_active が出る。
  assert.deepEqual(
    onsiteReasons({
      mode: 'SUMMON', stateName: 'WAIT_CLEAR', attributes: attributesLike, pins: PINS_BOTH,
    }),
    { manual: 'wait_clear_active', ...GOTO_MOVING },
  )
  assert.deepEqual(
    onsiteReasons({
      mode: 'SUMMON', stateName: 'POINT', attributes: attributesLike, pins: PINS_BOTH,
    }),
    GOTO_MOVING,
  )
})

// ── prepSteps（S-20） ───────────────────────────────────────

test('prepSteps: 何も無し → 段1のみ完了、current は段2（対象を選ぶ）', () => {
  const { steps, currentIndex } = prepSteps({ pins: [], personTargets: { selected_index: -1 } })
  assert.deepEqual(steps.map((s) => s.done), [true, false, false, false, false])
  assert.equal(currentIndex, 1)
  assert.equal(steps[1].id, 'target')
  assert.equal(steps[1].labelKey, 'S20_STEP_TARGET')
})

test('prepSteps: 対象を選ぶと段2が完了、current は段3（待機場所）', () => {
  const { steps, currentIndex } = prepSteps({
    pins: [], personTargets: { selected_index: 0 },
  })
  assert.deepEqual(steps.map((s) => s.done), [true, true, false, false, false])
  assert.equal(currentIndex, 2)
})

test('prepSteps: 何も無し → 段1のみ完了、current は段2（対象を選ぶ）', () => {
  const { steps, currentIndex } = prepSteps({ pins: [], personTargets: { selected_index: -1 } })
  assert.deepEqual(steps.map((s) => s.done), [true, false, false, false, false])
  assert.equal(currentIndex, 1)
  assert.equal(steps[1].id, 'target')
  assert.equal(steps[1].labelKey, 'S20_STEP_TARGET')
})

test('prepSteps: 対象を選ぶと段2が完了、current は段3（待機場所）', () => {
  const { steps, currentIndex } = prepSteps({
    pins: [], personTargets: { selected_index: 0 },
  })
  assert.deepEqual(steps.map((s) => s.done), [true, true, false, false, false])
  assert.equal(currentIndex, 2)
})

test('prepSteps: HOME が在っても対象未選択なら current は段2のまま（順序を守る）', () => {
  const { steps, currentIndex } = prepSteps({
    pins: [{ id: 'h', kind: 'HOME' }],
    personTargets: { selected_index: -1 },
  })
  assert.deepEqual(steps.map((s) => s.done), [true, false, true, false, false])
  assert.equal(currentIndex, 1)
})

test('prepSteps: HOME 登録で段3完了、current は段4（配電盤）', () => {
  const { steps, currentIndex } = prepSteps({
    pins: [{ id: 'h', kind: 'HOME' }],
    personTargets: { selected_index: 0 },
  })
  assert.deepEqual(steps.map((s) => s.done), [true, true, true, false, false])
  assert.equal(currentIndex, 3)
})

test('prepSteps: PANEL も登録され unsaved が空なら全部完了、current は最後の段', () => {
  const { steps, currentIndex } = prepSteps({
    pins: [{ id: 'h', kind: 'HOME' }, { id: 'p', kind: 'PANEL' }],
    personTargets: { selected_index: 0 },
  })
  assert.deepEqual(steps.map((s) => s.done), [true, true, true, true, true])
  assert.equal(currentIndex, 4)
})

test('prepSteps: 全部そろっていても unsaved が残っていれば保存は未完了', () => {
  const { steps, currentIndex } = prepSteps({
    pins: [{ id: 'h', kind: 'HOME' }, { id: 'p', kind: 'PANEL' }],
    personTargets: { selected_index: 0 },
    unsaved: [{ type: 'x' }],
  })
  assert.deepEqual(steps.map((s) => s.done), [true, true, true, true, false])
  assert.equal(currentIndex, 4)
  assert.equal(steps[4].done, false)
})

test('prepSteps: unsaved undefined / 非配列は空扱い', () => {
  for (const unsaved of [undefined, null, [], '']) {
    const { steps } = prepSteps({
      pins: [{ id: 'h', kind: 'HOME' }, { id: 'p', kind: 'PANEL' }],
      personTargets: { selected_index: 0 },
      unsaved,
    })
    assert.equal(steps[4].done, true, `unsaved=${String(unsaved)} は空扱い`)
  }
})

// brief-onsite-ux2 F-6: 段 1「地図を作る」は「地図作成開始」を押して表示を
// 解禁するまで未完了にする。mapRevealed 省略時は後方互換で従来どおり完了扱い
// （既存呼び出し・上のテストはそのまま緑）。
test('prepSteps: mapRevealed=false なら段1は未完了、current は段1のまま', () => {
  const { steps, currentIndex } = prepSteps({
    pins: [{ id: 'h', kind: 'HOME' }, { id: 'p', kind: 'PANEL' }],
    personTargets: { selected_index: 0 },
    mapRevealed: false,
  })
  assert.equal(steps[0].done, false)
  assert.equal(currentIndex, 0)
  assert.equal(steps[0].id, 'map')
})

test('prepSteps: mapRevealed=true なら段1は完了（明示的に渡した場合も従来どおり）', () => {
  const { steps, currentIndex } = prepSteps({
    pins: [], personTargets: { selected_index: -1 }, mapRevealed: true,
  })
  assert.equal(steps[0].done, true)
  assert.equal(currentIndex, 1)
})

// ── testSteps（S-21） ───────────────────────────────────────

test('testSteps: 何も無し → 段1のみ不明、current は段1（会場地図を開く）', () => {
  const { steps, currentIndex } = testSteps({
    homeDeclared: false, mapOpened: false, selectedPinId: null, mode: 'IDLE', stateName: 'NONE',
  })
  assert.deepEqual(steps.map((s) => s.done), [false, false, false, false, false])
  assert.equal(currentIndex, 0)
  assert.equal(steps[0].id, 'open')
  assert.equal(steps[0].labelKey, 'S21_STEP_OPEN')
})

test('testSteps: /map_session/open の成功（mapOpened）で段1完了', () => {
  const { steps, currentIndex } = testSteps({
    homeDeclared: false, mapOpened: true, selectedPinId: null, mode: 'IDLE', stateName: 'NONE',
  })
  assert.deepEqual(steps.map((s) => s.done), [true, false, false, false, false])
  assert.equal(currentIndex, 1)
})

test('testSteps: 待機場所の宣言で段2完了', () => {
  const { steps, currentIndex } = testSteps({
    homeDeclared: true, mapOpened: true, selectedPinId: null, mode: 'IDLE', stateName: 'NONE',
  })
  assert.deepEqual(steps.map((s) => s.done), [true, true, false, false, false])
  assert.equal(currentIndex, 2)
})

test('testSteps: ピン選択（selectedPinId）でも段3完了', () => {
  const { steps, currentIndex } = testSteps({
    homeDeclared: true, mapOpened: true, selectedPinId: 'p1', mode: 'IDLE', stateName: 'NONE',
  })
  assert.deepEqual(steps.map((s) => s.done), [true, true, true, false, false])
  assert.equal(currentIndex, 3)
})

test('testSteps: 移動系モードならピン未選択でも段3完了', () => {
  for (const mode of NAV_MODES) {
    const { steps } = testSteps({
      homeDeclared: true, mapOpened: true, selectedPinId: null, mode, stateName: 'NAV',
    })
    assert.equal(steps[2].done, true, `mode=${mode} で段3完了`)
  }
})

test('testSteps: AT_PANEL で段4完了、current は段5（カメラ/呼び寄せ）', () => {
  const { steps, currentIndex } = testSteps({
    homeDeclared: true, mapOpened: true, selectedPinId: null, mode: 'AT_PANEL', stateName: 'IDLE_P',
  })
  assert.deepEqual(steps.map((s) => s.done), [true, true, true, true, false])
  assert.equal(currentIndex, 4)
})

test('testSteps: WORKING（画面以外の経路）でも段5は完了扱いにしない（カメラ/呼び寄せが current のまま）', () => {
  // 2026-11-20: S-21 から ui.working を送らなくなったため、WORKING は手順の完了を
  // 意味しない。段5（カメラ/呼び寄せ）は SUMMON に届くまで current のまま残る。
  const { steps, currentIndex } = testSteps({
    homeDeclared: true, mapOpened: true, selectedPinId: null, mode: 'AT_PANEL', stateName: 'WORKING',
  })
  assert.deepEqual(steps.map((s) => s.done), [true, true, true, true, false])
  assert.equal(currentIndex, 4)
})

test('testSteps: SUMMON 中は段5（カメラ/呼び寄せ）だけ完了、段4（移動）は未完了のまま', () => {
  // 呼び寄せは配電盤前への移動（段4）を経ないため、段4は AT_PANEL に届いて初めて
  // 完了扱い。現在段＝段4（移動＝「停止」操作）として描かれる。
  const { steps, currentIndex } = testSteps({
    homeDeclared: true, mapOpened: true, selectedPinId: null, mode: 'SUMMON', stateName: 'POINT',
  })
  assert.deepEqual(steps.map((s) => s.done), [true, true, true, false, true])
  assert.equal(currentIndex, 3)
})
// ── SM-3.1.2-118: 移動中・一時停止中は行き先を選べない ─────────────────────
// transitions.yaml T-NAV-goto-reject（PANEL_NAV / SUMMON / HOME_NAV の全状態）と同じ集合。
test('SM-3.1.2-118: GOTO_BLOCKED_MODES は PANEL_NAV / SUMMON / HOME_NAV', () => {
  assert.deepEqual([...GOTO_BLOCKED_MODES].sort(), ['HOME_NAV', 'PANEL_NAV', 'SUMMON'])
})

test('SM-3.1.2-118: 移動系モードの PAUSE は 4 つ全部 goto_paused（ピンの有無・working より優先）', () => {
  for (const mode of ['PANEL_NAV', 'SUMMON', 'HOME_NAV']) {
    for (const pins of [PINS_BOTH, []]) {
      assert.deepEqual(
        onsiteReasons({ mode, stateName: 'PAUSE', attributes: attributesLike, pins }),
        { destHome: 'goto_paused', destNextPanel: 'goto_paused', destSummonHere: 'goto_paused', destMove: 'goto_paused' },
        `${mode}`,
      )
    }
  }
})

test('SM-3.1.2-118: 移動系モードの PAUSE 以外（NAV / BLOCKED / ALIGN / POINT / WAIT_CLEAR）は goto_moving', () => {
  for (const [mode, st] of [['PANEL_NAV', 'NAV'], ['PANEL_NAV', 'BLOCKED'], ['PANEL_NAV', 'ALIGN'],
    ['HOME_NAV', 'NAV'], ['SUMMON', 'POINT'], ['SUMMON', 'WAIT_CLEAR']]) {
    const r = onsiteReasons({ mode, stateName: st, attributes: attributesLike, pins: PINS_BOTH })
    assert.equal(r.destMove, 'goto_moving', `${mode}/${st}`)
    assert.equal(r.destHome, 'goto_moving', `${mode}/${st}`)
    assert.equal(r.destNextPanel, 'goto_moving', `${mode}/${st}`)
    assert.equal(r.destSummonHere, 'goto_moving', `${mode}/${st}`)
  }
})

test('SM-3.1.2-118: 行き先を選べる状態（AT_HOME の IDLE_H/PAUSE・AT_PANEL の IDLE_P・IDLE）には destMove が付かない', () => {
  for (const [mode, st] of [['AT_HOME', 'IDLE_H'], ['AT_HOME', 'PAUSE'], ['AT_PANEL', 'IDLE_P'], ['IDLE', 'NONE']]) {
    const r = onsiteReasons({ mode, stateName: st, attributes: attributesLike, pins: PINS_BOTH })
    assert.equal(r.destMove, undefined, `${mode}/${st}`)
    assert.equal(r.destHome, undefined, `${mode}/${st}`)
  }
})

test('abortAvailable: 「中断」は PANEL_NAV/HOME_NAV/SUMMON の NAV・ALIGN・BLOCKED・PAUSE と SUMMON の POINT', () => {
  // D12: 走行中（NAV・ALIGN）も出す。WAIT_CLEAR は退避待ちのやり直しなので出さない。
  const states = ['NAV', 'BLOCKED', 'PAUSE', 'ALIGN', 'POINT', 'WAIT_CLEAR', 'IDLE_H', 'IDLE_P', null]
  for (const mode of ['PANEL_NAV', 'HOME_NAV', 'SUMMON']) {
    for (const st of states) {
      const expected = ['NAV', 'ALIGN', 'BLOCKED', 'PAUSE'].includes(st) || (mode === 'SUMMON' && st === 'POINT')
      assert.equal(abortAvailable(mode, st), expected, `${mode}/${st}`)
    }
  }
  for (const mode of ['AT_HOME', 'AT_PANEL', 'IDLE', 'MANUAL', null]) {
    for (const st of ['BLOCKED', 'PAUSE', 'NAV', 'ALIGN', 'POINT']) {
      assert.equal(abortAvailable(mode, st), false, `${mode}/${st}`)
    }
  }
})

test('remainingToDest: 経路があれば近い点から先の長さ、無ければ直線、どちらも無ければ null', () => {
  const path = [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 4 }]
  assert.equal(remainingToDest({ plannedPath: path, robotPose: { x: 0, y: 0 } }), 7)
  assert.equal(remainingToDest({ plannedPath: path, robotPose: { x: 3, y: 0 } }), 4)
  assert.equal(remainingToDest({ plannedPath: [], robotPose: { x: 0, y: 0 }, destPin: { pose: { position: { x: 3, y: 4 } } } }), 5)
  assert.equal(remainingToDest({}), null)
  assert.equal(remainingToDest({ robotPose: { x: 0, y: 0 } }), null)
})

test('nextPanelPin: 近い盤の前ならその盤、盤の上に居れば次、位置不明は先頭、最後の盤は null', () => {
  const pins = [
    { id: 'p1', kind: 'PANEL', pose: { position: { x: 0, y: 0 } } },
    { id: 'p2', kind: 'PANEL', pose: { position: { x: 10, y: 0 } } },
    { id: 'p3', kind: 'PANEL', pose: { position: { x: 20, y: 0 } } },
    { id: 'h1', kind: 'HOME', pose: { position: { x: 0, y: 5 } } },
  ]
  assert.equal(nextPanelPin(pins, null).id, 'p1')
  // 待機場所から先頭の盤へ向かう途上（まだ盤に到着していない）: 次は先頭の盤
  assert.equal(nextPanelPin(pins, { x: 1, y: 0 }).id, 'p1')
  // p1 の上に居る: 次は p2
  assert.equal(nextPanelPin(pins, { x: 0.1, y: 0 }).id, 'p2')
  // p3 の上に居る: 次は無い
  assert.equal(nextPanelPin(pins, { x: 19.9, y: 0 }), null)
  assert.equal(nextPanelPin([], { x: 0, y: 0 }), null)
})

test('nextDest: 最後の盤の次は待機場所、待機場所からは先頭の盤（最寄りではない）', () => {
  const P = (id, x) => ({ id, kind: 'PANEL', pose: { position: { x, y: 0 } } })
  const H = (x) => ({ id: 'h1', kind: 'HOME', pose: { position: { x, y: 0 } } })
  const pins = [P('p1', 0), P('p2', 10), P('p3', 20), H(30)]
  // 位置不明 → 先頭の盤
  assert.deepEqual(nextDest(pins, null), { kind: 'PANEL', pin: pins[0] })
  // 盤の上 → 次の盤
  assert.equal(nextDest(pins, { x: 0.1, y: 0 }).pin.id, 'p2')
  // 最後の盤の上 → 待機場所
  const last = nextDest(pins, { x: 19.9, y: 0 })
  assert.equal(last.kind, 'HOME')
  assert.equal(last.pin.id, 'h1')
  // 待機場所が無い → pin null
  assert.deepEqual(nextDest([P('p1', 0), P('p2', 10)], { x: 10, y: 0 }), { kind: 'HOME', pin: null })
  // 待機場所の上で最寄りが 2 番以降の盤でも先頭
  const pins2 = [P('p1', 100), P('p2', 1), H(0)]
  assert.equal(nextDest(pins2, { x: 0, y: 0 }).kind, 'PANEL')
  assert.equal(nextDest(pins2, { x: 0, y: 0 }).pin.id, 'p1')
  // 待機場所と最後の盤が近接していて盤のほうが近い → 盤の上扱いで HOME
  const pins3 = [P('p1', 100), P('p2', 0.2), H(0)]
  const near = nextDest(pins3, { x: 0.2, y: 0 })
  assert.equal(near.kind, 'HOME')
  // 同距離なら盤を優先（待機場所の規則を適用しない）
  const pins4 = [P('p1', 100), { id: 'h1', kind: 'HOME', pose: { position: { x: 0.2, y: 0 } } }, P('p2', -0.2)]
  assert.equal(nextDest(pins4, { x: 0, y: 0 }).kind, 'HOME')
  // 盤 1 つだけ: 手前では盤、その上では待機場所
  const one = [P('p1', 0), H(30)]
  assert.equal(nextDest(one, { x: 5, y: 0 }).pin.id, 'p1')
  assert.equal(nextDest(one, { x: 0, y: 0 }).kind, 'HOME')
  // 盤なし → null
  assert.equal(nextDest([H(0)], { x: 0, y: 0 }), null)
  assert.equal(nextDest([], null), null)
})

// ── #68: 行き先が無い待機（AT_HOME）の右列 ① の見出し ───────────────────
test('#68: atHomeHeading は待機場所の上で HOME、離れていれば MIDWAY（盤が無ければ距離だけ）', () => {
  const H = { id: 'h1', kind: 'HOME', pose: { position: { x: 0, y: 0 } } }
  assert.equal(atHomeHeading([H], { x: 0, y: 0 }), 'HOME')
  assert.equal(atHomeHeading([H], { x: 1, y: 0 }), 'MIDWAY')
  const P = { id: 'p1', kind: 'PANEL', pose: { position: { x: 10, y: 0 } } }
  assert.equal(atHomeHeading([P, H], { x: 0.1, y: 0 }), 'HOME')
  assert.equal(atHomeHeading([P, H], { x: 1, y: 0 }), 'MIDWAY')
})

test('#68: atHomeHeading の境界は 0.49 m が HOME、0.5 m が MIDWAY', () => {
  const H = { id: 'h1', kind: 'HOME', pose: { position: { x: 0, y: 0 } } }
  assert.equal(atHomeHeading([H], { x: 0.49, y: 0 }), 'HOME')
  assert.equal(atHomeHeading([H], { x: 0.5, y: 0 }), 'MIDWAY')
})

test('#68: atHomeHeading は待機場所より盤が近ければ MIDWAY（同距離も盤を優先）', () => {
  const H = { id: 'h1', kind: 'HOME', pose: { position: { x: 0, y: 0 } } }
  const nearerPanel = { id: 'p1', kind: 'PANEL', pose: { position: { x: 0.05, y: 0 } } }
  assert.equal(atHomeHeading([H, nearerPanel], { x: 0.1, y: 0 }), 'MIDWAY')
  const sameDistance = { id: 'p1', kind: 'PANEL', pose: { position: { x: 0.2, y: 0 } } }
  assert.equal(atHomeHeading([H, sameDistance], { x: 0.1, y: 0 }), 'MIDWAY')
})

test('#68: atHomeHeading は待機場所ピンが無い・位置が無い・frame が map でないとき UNKNOWN', () => {
  const H = { id: 'h1', kind: 'HOME', pose: { position: { x: 0, y: 0 } } }
  const P = { id: 'p1', kind: 'PANEL', pose: { position: { x: 10, y: 0 } } }
  assert.equal(atHomeHeading([P], { x: 0, y: 0 }), 'UNKNOWN')
  assert.equal(atHomeHeading([H], null), 'UNKNOWN')
  assert.equal(atHomeHeading([H], { x: 0, y: 0, frame: 'odom' }), 'UNKNOWN')
  assert.equal(atHomeHeading([H], { x: 0, y: 0, frame: 'map' }), 'HOME')
})

// ── #66: frame が map でない位置・開いた直後は順番の先頭 ──
test('#66: nextDest は frame が odom の位置を位置不明として先頭にする', () => {
  const P = (id, x) => ({ id, kind: 'PANEL', pose: { position: { x, y: 0 } } })
  const H = (x) => ({ id: 'h1', kind: 'HOME', pose: { position: { x, y: 0 } } })
  const pins = [P('p1', 0), P('p2', 10), P('p3', 20), H(30)]
  // odom の位置は p2 の真上でも、盤の順番によらず先頭
  assert.equal(nextDest(pins, { x: 10, y: 0, frame: 'odom' }).pin.id, 'p1')
  assert.equal(nextDest(pins, { x: 19.9, y: 0, frame: 'odom' }).pin.id, 'p1')
  // odom で待機場所の真上でも先頭（HOME の決まりより frame を先に見る）
  assert.equal(nextDest(pins, { x: 30, y: 0, frame: 'odom' }).pin.id, 'p1')
  // frame が map なら従来どおり位置で決める
  assert.equal(nextDest(pins, { x: 0.1, y: 0, frame: 'map' }).pin.id, 'p2')
  assert.equal(nextDest(pins, { x: 9, y: 0, frame: 'map' }).pin.id, 'p2')
  // frame の無い位置（従来の呼び出し・試験の種）は従来どおり
  assert.equal(nextDest(pins, { x: 0.1, y: 0 }).pin.id, 'p2')
  // nextPanelPin も同じ（表示の「いまいる盤」側）
  assert.equal(nextPanelPin(pins, { x: 10, y: 0, frame: 'odom' }).id, 'p1')
})

test('#66: 会場地図を開いた直後（forceFirstPanel）は 2 番目の盤が近くても先頭、出すと従来どおり', () => {
  const P = (id, x) => ({ id, kind: 'PANEL', pose: { position: { x, y: 0 } } })
  const H = (x) => ({ id: 'h1', kind: 'HOME', pose: { position: { x, y: 0 } } })
  const pins = [P('p1', 0), P('p2', 10), P('p3', 20), H(30)]
  const nearP2 = { x: 9.9, y: 0, frame: 'map' }
  assert.equal(nextDest(pins, nearP2, { forceFirstPanel: true }).pin.id, 'p1')
  // 最後の盤の近くでも先頭（HOME にならない）
  assert.equal(nextDest(pins, { x: 19.9, y: 0, frame: 'map' }, { forceFirstPanel: true }).pin.id, 'p1')
  // 出発後は従来どおり（近くて盤の上に居れば次）
  assert.equal(nextDest(pins, nearP2).pin.id, 'p3')
  assert.equal(nextDest(pins, nearP2, {}).pin.id, 'p3')
  assert.equal(nextDest(pins, nearP2, { forceFirstPanel: false }).pin.id, 'p3')
  // 盤が無ければ従来どおり null
  assert.equal(nextDest([H(0)], nearP2, { forceFirstPanel: true }), null)
})

// ── SM-3.1.2-119: 会場地図を持たない間は行き先と「走行」を塞ぐ ───────────────
test('SM-3.1.2-119: VENUE_GATED_MODES は transitions.yaml T-VUL-* と同じ 6 モード', () => {
  assert.deepEqual([...VENUE_GATED_MODES].sort(), ['AT_HOME', 'AT_PANEL', 'HOME_NAV', 'IDLE', 'PANEL_NAV', 'SUMMON'])
})

test('SM-3.1.2-119: 会場地図が無ければ 6 モードで 4 つ全部 venue_not_loaded（移動中・作業中・ピン無しより優先）', () => {
  const all = { destHome: 'venue_not_loaded', destNextPanel: 'venue_not_loaded', destSummonHere: 'venue_not_loaded', destMove: 'venue_not_loaded' }
  for (const [mode, st] of [['AT_HOME', 'IDLE_H'], ['AT_HOME', 'PAUSE'], ['AT_PANEL', 'IDLE_P'], ['AT_PANEL', 'WORKING'], ['IDLE', 'NONE'],
    ['PANEL_NAV', 'PAUSE'], ['PANEL_NAV', 'NAV'], ['HOME_NAV', 'PAUSE'], ['SUMMON', 'PAUSE']]) {
    for (const pins of [PINS_BOTH, []]) {
      const r = onsiteReasons({
        mode, stateName: st, attributes: attributesLike, pins, working: st === 'WORKING', venueUnloaded: true,
      })
      assert.deepEqual({ ...r, manual: undefined }, { ...all, manual: undefined }, `${mode}/${st}`)
    }
  }
})

test('SM-3.1.2-119: 会場地図があれば（または未受信 false なら）従来どおり。対象外モードも巻き込まない', () => {
  for (const [mode, st] of [['AT_HOME', 'IDLE_H'], ['AT_PANEL', 'IDLE_P']]) {
    assert.deepEqual(onsiteReasons({ mode, stateName: st, attributes: attributesLike, pins: PINS_BOTH, venueUnloaded: false }), {}, mode)
    assert.deepEqual(onsiteReasons({ mode, stateName: st, attributes: attributesLike, pins: PINS_BOTH }), {}, mode)
  }
  for (const mode of ['PREP', 'MANUAL', 'REPLAY']) {
    const r = onsiteReasons({ mode, stateName: 'X', attributes: attributesLike, pins: PINS_BOTH, venueUnloaded: true })
    assert.equal(r.destMove, undefined, mode)
    assert.equal(r.destHome, undefined, mode)
  }
})

test('SM-3.1.2-119: 「走行」を塞ぐのは会場地図が無い移動系の PAUSE／BLOCKED だけ', () => {
  for (const mode of ['PANEL_NAV', 'HOME_NAV', 'SUMMON']) {
    assert.equal(runBlockedByVenue(mode, 'PAUSE', true), true, mode)
    assert.equal(runBlockedByVenue(mode, 'BLOCKED', true), true, mode)
    assert.equal(runBlockedByVenue(mode, 'PAUSE', false), false, mode)
    assert.equal(runBlockedByVenue(mode, 'NAV', true), false, mode)
  }
  assert.equal(runBlockedByVenue('AT_HOME', 'PAUSE', true), false)
  assert.equal(runBlockedByVenue('REPLAY', 'PAUSE', true), false)
  assert.equal(runBlockedByVenue('PANEL_NAV', 'PAUSE', undefined), false)
})

test('onsiteReasons: 会場地図を開くまで（IDLE・AT_HOME）は 4 つとも「開いてから」', () => {
  const pins = [{ id: 'h', kind: 'HOME' }, { id: 'p', kind: 'PANEL' }]
  for (const [mode, stateName] of [['IDLE', 'NONE'], ['AT_HOME', 'IDLE_H'], ['AT_HOME', 'PAUSE']]) {
    const closed = onsiteReasons({ mode, stateName, attributes: {}, pins, mapOpened: false })
    for (const k of ['destHome', 'destNextPanel', 'destSummonHere', 'destMove']) assert.equal(closed[k], 'open_venue_first')
    const opened = onsiteReasons({ mode, stateName, attributes: {}, pins, mapOpened: true })
    for (const k of ['destHome', 'destNextPanel', 'destSummonHere', 'destMove']) assert.equal(opened[k], undefined)
  }
  // 盤の前・移動中の理由は変えない。機体が未読込と言っているときはその理由が先
  assert.equal(onsiteReasons({ mode: 'AT_PANEL', stateName: 'IDLE_P', attributes: {}, pins, mapOpened: false }).destHome, undefined)
  assert.equal(onsiteReasons({ mode: 'PANEL_NAV', stateName: 'NAV', attributes: {}, pins, mapOpened: false }).destHome, 'goto_moving')
  assert.equal(onsiteReasons({ mode: 'AT_HOME', stateName: 'IDLE_H', attributes: {}, pins, mapOpened: false, venueUnloaded: true }).destHome, 'venue_not_loaded')
})
