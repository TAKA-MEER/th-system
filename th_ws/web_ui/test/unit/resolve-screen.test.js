// WS-9X: resolveScreen の settingsOpen 分岐。S-50 設定は FSM のモードではなく
// S-01 のサブ画面なので、「本来 S-01 を出す」ときだけ S-50 に差し替える。
// 動作系モード中は settingsOpen を無視する（走行中に設定画面がかぶらない）。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  resolveScreen, MODE_TO_SCREEN, latchFirstMode, isReopenFirstMode,
} from '../../src/screens/screenRouting.js'

const base = { testScreen: undefined, passedConnect: true, mode: 'IDLE', settingsOpen: false }

test('settingsOpen かつ本来 S-01 なら S-50', () => {
  assert.equal(resolveScreen({ ...base, settingsOpen: true }), 'S50')
})

test('settingsOpen=false なら従来どおり S-01', () => {
  assert.equal(resolveScreen({ ...base }), 'S01')
})

test('動作系モード中は settingsOpen を無視して従来の画面', () => {
  for (const [mode, screen] of Object.entries(MODE_TO_SCREEN)) {
    assert.equal(
      resolveScreen({ ...base, mode, settingsOpen: true }), screen,
      `mode=${mode} は settingsOpen でも ${screen} のまま`)
  }
})

// 2026-09-23: 機器が揃わず INIT を抜けられないとき、S-00 から開発モードの設定へ
// 入れる（IDLE へ進む経路の確保）。閉じれば S-00 に戻る。
test('接続確認前でも settingsOpen なら S-50（S-00 からの開発モード導線）', () => {
  assert.equal(resolveScreen({ ...base, passedConnect: false, mode: 'INIT', settingsOpen: true }), 'S50')
})

test('接続確認前で settingsOpen=false なら S-00', () => {
  assert.equal(resolveScreen({ ...base, passedConnect: false, mode: 'INIT', settingsOpen: false }), 'S00')
})

// A-13 (2026-11-12): 開き直すと passedConnect は false に戻る。最初に受け取った
// mode が INIT 以外なら S-00（ゾーン NA・速度上限 0）に戻さず、そのモードの画面。
test('A-13: 開き直し（reopenPassed）なら mode の画面', () => {
  assert.equal(
    resolveScreen({ ...base, passedConnect: false, reopenPassed: true, mode: 'PANEL_NAV' }), 'S21')
  assert.equal(
    resolveScreen({ ...base, passedConnect: false, reopenPassed: true, mode: 'MANUAL' }), 'S11')
  assert.equal(
    resolveScreen({ ...base, passedConnect: false, reopenPassed: true, mode: 'IDLE' }), 'S01')
})

// 起動時: 最初が INIT なら、後から IDLE になってもボタンを押すまで S-00。
// reopenPassed は最初の mode で固定されるので、ここでは false のまま。
test('A-13: 起動時（最初が INIT）は IDLE になっても S-00 のまま', () => {
  assert.equal(
    resolveScreen({ ...base, passedConnect: false, reopenPassed: false, mode: 'IDLE' }), 'S00')
  assert.equal(
    resolveScreen({ ...base, passedConnect: false, reopenPassed: false, mode: 'INIT' }), 'S00')
})

test('A-13: 最初の mode で開き直しかを 1 度だけ決める', () => {
  const first = latchFirstMode(null, 'INIT')
  assert.equal(first, 'INIT')
  assert.equal(latchFirstMode(first, 'IDLE'), 'INIT')
  assert.equal(isReopenFirstMode(first), false)

  const reopened = latchFirstMode(null, 'PANEL_NAV')
  assert.equal(reopened, 'PANEL_NAV')
  assert.equal(latchFirstMode(reopened, 'MANUAL'), 'PANEL_NAV')
  assert.equal(isReopenFirstMode(reopened), true)

  assert.equal(latchFirstMode(null, null), null)
  assert.equal(isReopenFirstMode(null), false)
})

test('A-13: 明示的に開いた S-00 は mode が INIT 以外でも S-00', () => {
  assert.equal(
    resolveScreen({ ...base, passedConnect: false, mode: 'PANEL_NAV', connectOpen: true }), 'S00')
  assert.equal(
    resolveScreen({ ...base, passedConnect: true, mode: 'IDLE', connectOpen: true }), 'S00')
})

test('A-13: S-00 から開いた設定（connectOpen + settingsOpen）は S-50', () => {
  assert.equal(
    resolveScreen({ ...base, passedConnect: false, mode: 'INIT', connectOpen: true, settingsOpen: true }),
    'S50')
  assert.equal(
    resolveScreen({ ...base, passedConnect: true, mode: 'IDLE', connectOpen: true, settingsOpen: true }),
    'S50')
})

test('DRIVE_S11（e2e 合成画面）は settingsOpen より優先', () => {
  assert.equal(
    resolveScreen({ ...base, testScreen: 'DRIVE_S11', settingsOpen: true }), 'DRIVE_S11')
})

// WP-UI-06: PREP モードは S-20 試験準備。目盛りは S-01 のサブ画面である S-50 設定
// に置き換わらない（動作系モードの従来挙動。上のループに吸収済みだが、
// 失敗時に行が分かるよう明示もしておく）。
test('PREP なら S-20（settingsOpen でも）', () => {
  assert.equal(resolveScreen({ ...base, mode: 'PREP' }), 'S20')
  assert.equal(resolveScreen({ ...base, mode: 'PREP', settingsOpen: true }), 'S20')
})

// WP-UI-07: S-21 試験。PANEL_NAV / SUMMON / AT_PANEL / HOME_NAV の 4 モードが対象
// （brief-UI-S21 §2.1）。動作系モードなので settingsOpen でも置き換わらない。
test('PANEL_NAV / SUMMON / AT_PANEL / HOME_NAV なら S-21（settingsOpen でも）', () => {
  for (const mode of ['PANEL_NAV', 'SUMMON', 'AT_PANEL', 'HOME_NAV']) {
    assert.equal(resolveScreen({ ...base, mode }), 'S21', `mode=${mode} は S-21`)
    assert.equal(resolveScreen({ ...base, mode, settingsOpen: true }), 'S21',
      `mode=${mode} は settingsOpen でも S-21`)
  }
})

// brief-UI-S21 §2.1: IDLE は MODE_TO_SCREEN に入れない。S-21 をモードに関係なく
// 開く導線はテスト専用の TEST_SCREEN 経由（main.jsx 側）であり、screenRouting に
// IDLE 分岐を持たせるのは混線のもとになるので禁止。
test('IDLE は S-21 でなく S-01 のまま（screenRouting に IDLE 分岐を足さない）', () => {
  assert.equal(resolveScreen({ ...base, mode: 'IDLE' }), 'S01')
})

// 2026-09-08: S-21 は AT_HOME モード（Spec-modes.md §2.3）から導出する。
// 以前の onsiteTestOpen（S-01 のサブ画面として開くローカルフラグ）は廃止した。
test('AT_HOME なら S-21（当日の入口。mode から導出する）', () => {
  assert.equal(resolveScreen({ ...base, mode: 'AT_HOME' }), 'S21')
})

test('AT_HOME は settingsOpen より優先される（動作系モードが最優先）', () => {
  assert.equal(resolveScreen({ ...base, mode: 'AT_HOME', settingsOpen: true }), 'S21')
})

test('IDLE + settingsOpen なら S-50（AT_HOME を足しても変わらない）', () => {
  assert.equal(resolveScreen({ ...base, mode: 'IDLE', settingsOpen: true }), 'S50')
})

// 廃止したフラグを渡しても無視されること（呼び出し側の消し忘れを黙って拾わない）。
test('onsiteTestOpen は廃止済み。渡しても IDLE は S-01 のまま', () => {
  assert.equal(resolveScreen({ ...base, mode: 'IDLE', onsiteTestOpen: true }), 'S01')
})

// WP-UI-08: OPCHECK（始業点検）は S-30。REPAIR 以外の state ではどれも S-30
// のまま（screenRouting は state を見ない、が原則 -- OPCHECK だけの例外）。
test('OPCHECK かつ state が REPAIR 以外なら S-30（settingsOpen でも）', () => {
  for (const subState of ['LIST', 'RUNNING_CHECK', undefined, null]) {
    assert.equal(resolveScreen({ ...base, mode: 'OPCHECK', subState }), 'S30',
      `subState=${subState} は S-30`)
    assert.equal(resolveScreen({ ...base, mode: 'OPCHECK', subState, settingsOpen: true }), 'S30',
      `subState=${subState} は settingsOpen でも S-30`)
  }
})

// WP-UI-08: mode=OPCHECK かつ state=REPAIR のときだけ S-31（Spec-webui.md
// §3.13「S-31 故障診断 -- OPCHECK（状態 REPAIR）」）。
test('OPCHECK かつ state が REPAIR なら S-31', () => {
  assert.equal(resolveScreen({ ...base, mode: 'OPCHECK', subState: 'REPAIR' }), 'S31')
  assert.equal(resolveScreen({ ...base, mode: 'OPCHECK', subState: 'REPAIR', settingsOpen: true }), 'S31')
})

// state=REPAIR は OPCHECK 専用の分岐。他モードでは無視される（画面は mode
// だけから決まる、という 2026-09-02 の原則を崩さない）。
test('他モードでは subState=REPAIR を無視する', () => {
  assert.equal(resolveScreen({ ...base, mode: 'IDLE', subState: 'REPAIR' }), 'S01')
  assert.equal(resolveScreen({ ...base, mode: 'PREP', subState: 'REPAIR' }), 'S20')
})

// WP-MAINT-03: CALIB（校正）は state（LIST/S1〜S4）によらず S-40。
test('CALIB は state によらず S-40（settingsOpen でも）', () => {
  for (const subState of ['LIST', 'S1', 'S2', 'S3', 'S4', undefined, null]) {
    assert.equal(resolveScreen({ ...base, mode: 'CALIB', subState }), 'S40', `subState=${subState}`)
    assert.equal(resolveScreen({ ...base, mode: 'CALIB', subState, settingsOpen: true }), 'S40')
  }
})

// D107（2026-11-28）: 非常停止の間は押したときの画面のまま（メインメニューへ移らない）。
import { holdRouteForEstop } from '../../src/screens/screenRouting.js'

function routeAfter(seq) {
  let held = null
  let screen = null
  for (const [mode, subState] of seq) {
    const r = holdRouteForEstop(held, mode, subState)
    held = r.held
    screen = resolveScreen({ ...base, mode: r.route.mode, subState: r.route.subState })
  }
  return screen
}

test('D107: 手動走行で非常停止にしても S-11 のまま', () => {
  assert.equal(routeAfter([['MANUAL', 'RUN'], ['ESTOP', 'NONE']]), 'S11')
})

test('D107: 試験（当日）で非常停止にしても S-21 のまま。機体の非常停止（CARRY）でも同じ', () => {
  assert.equal(routeAfter([['AT_HOME', 'IDLE_H'], ['ESTOP', 'NONE']]), 'S21')
  assert.equal(routeAfter([['PANEL_NAV', 'NAV'], ['CARRY', 'NONE']]), 'S21')
  assert.equal(routeAfter([['PANEL_NAV', 'NAV'], ['ESTOP', 'NONE'], ['CARRY', 'NONE']]), 'S21')
})

test('D107: 故障診断（OPCHECK/REPAIR）で非常停止にしても S-31 のまま', () => {
  assert.equal(routeAfter([['OPCHECK', 'REPAIR'], ['ESTOP', 'NONE']]), 'S31')
})

test('D107: 押す前を覚えていない（非常停止の間に開き直した）ならメインメニュー', () => {
  assert.equal(routeAfter([['ESTOP', 'NONE']]), 'S01')
})

test('D107: 解除して確認したあとは機体が戻した mode で決める（IDLE ならメインメニュー）', () => {
  assert.equal(routeAfter([['REPLAY', 'RUN'], ['ESTOP', 'NONE'], ['IDLE', 'NONE']]), 'S01')
  assert.equal(routeAfter([['REPLAY', 'RUN'], ['ESTOP', 'NONE'], ['REPLAY', 'PAUSE']]), 'S14')
})
