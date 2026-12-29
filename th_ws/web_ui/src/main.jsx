import React, { useEffect, useRef, useState } from 'react'
import ReactDOM from 'react-dom/client'
import AppShell from './shell/AppShell.jsx'
import FixedStage from './shell/FixedStage.jsx'
import { SystemStateProvider, useSystemState } from './ros/useSystemState.js'
import AudienceView from './audience/AudienceView.jsx'
import OperationCardHarness from './TestHarness.jsx'
import S00Connect from './screens/S00Connect.jsx'
import S01Main from './screens/S01Main.jsx'
import S10Follow from './screens/S10Follow.jsx'
import S12TeachFollow from './screens/S12TeachFollow.jsx'
import S11Manual from './screens/S11Manual.jsx'
import S13TeachManual from './screens/S13TeachManual.jsx'
import S14Replay from './screens/S14Replay.jsx'
import S20Prep from './screens/S20Prep.jsx'
import S21Test from './screens/S21Test.jsx'
import S30Opcheck from './screens/S30Opcheck.jsx'
import S60Measure from './screens/S60Measure.jsx'
import S31Repair from './screens/S31Repair.jsx'
import S40Calib from './screens/S40Calib.jsx'
import S50Settings from './screens/S50Settings.jsx'
import DriveTab from './screens/driveTab.jsx'
import { useJogPanel } from './shell/jogPanel.js'
import { SCREEN_NAMES, S01_GROUP_NAMES, DRIVE_MANUAL, DRIVE_LEAVE } from './i18n/screens.js'
// 画面ルーティングの純ロジックは screens/screenRouting.js（ユニットテスト対象）。
import {
  SCREEN_IDS, MODE_TO_SCREEN, resolveScreen, initialPassedConnect,
  latchFirstMode, isReopenFirstMode, holdRouteForEstop,
} from './screens/screenRouting.js'

// ?view=audience で観客向け表示 (docs/voice-and-audience.md §1)。
// App 側で分岐せずマウントするツリーごと分けている。こうしておくと
// 操作 UI のジョグ用 setInterval・音声・heartbeat が観客画面では
// そもそも起動しない = 走行制御に触れないことが構造で保証される。
const AUDIENCE = new URLSearchParams(window.location.search).get('view') === 'audience'

// window.__thTestState は e2e (Playwright) だけが addInitScript で注入する
// (ros/useSystemState.js のテストフック)。通常の起動では絶対に付かない。
const TEST_MODE = typeof window !== 'undefined' && window.__thTestState !== undefined

// window.__thTestScreen: e2e が S-00/S-01 を直接開くためのフック
// (e2e/helpers.js の gotoScreen())。既存 13 件のテスト (WP-UI-01) は
// これを付けずに __thTestState だけを注入するので、そちらは今まで通り
// OperationCardHarness を表示する -- one-primary-button.spec.js が探す
// [data-testid="opcard-harness"] を壊さないため。
const TEST_SCREEN = typeof window !== 'undefined' ? window.__thTestScreen : undefined
// e2e 専用: __thTestScreen='S00' は「S-00 を明示的に開いた」初期値になる。
// A-13 の「開き直し」を再現するときは明示的に開いていない状態にしたいので、
// __thTestReopen で connectOpen の初期値を false にする（e2e/helpers.js の
// gotoReopen()）。開き直しかどうかは最初に受け取った mode で決まる。
const TEST_REOPEN = typeof window !== 'undefined' && window.__thTestReopen === true
// e2e 専用 (§0 原則 4): 中身が例外で落ちても非常停止が残ることの試し。
// __thTestThrow があれば本文は投げるだけの部品になる。
const TEST_THROW = typeof window !== 'undefined' && window.__thTestThrow === true
function ThrowingBody() { throw new Error('e2e: throwing body') }

// e2e 用の DRIVE テスト画面: 常設走行タブ (driveTab) と、W-6 を開く「手動」
// ボタンだけを並べる。runTestDrive() は __thTestScreen === 'DRIVE_S11' を
// 注入してここへ到達する (e2e/helpers.js)。
// 「手動」「離れる」ボタンは AppShell の子として描画されるため、ここで初めて
// useJogPanel() (AppShell が提供する context) を呼べる。
function DriveTestBody({ departed, onDepart }) {
  const jogPanel = useJogPanel()
  return (
    <>
      {/* 「離れる」で DriveTab を外す。外れたことは e2e 側が
          `#body .stick svg` の消失で確かめるので、印は置かない。 */}
      {departed ? null : <DriveTab kind="manual" />}
      <button type="button" className="btn sm" onClick={() => jogPanel.open()} data-testid="open-jog">
        {DRIVE_MANUAL}
      </button>
      <button type="button" className="btn sm" onClick={onDepart} data-testid="leave-drive">
        {DRIVE_LEAVE}
      </button>
    </>
  )
}

function DriveTestScreen() {
  // U3-1 の e2e (stick-unmount-releases.spec.js) 用: 「離れる」で DriveTab を
  // マウントから外し、unmount 時にゼロが 1 回出て送出が止まることを確かめる。
  const [departed, setDeparted] = useState(false)
  return (
    <AppShell screenName={SCREEN_NAMES.S11} screenId={SCREEN_IDS.S11 ?? 'S-11'}>
      <DriveTestBody departed={departed} onDepart={() => setDeparted(true)} />
    </AppShell>
  )
}

function Screens() {
  const { state } = useSystemState()
  const mode = state?.mode ?? null
  // A-13: 画面を開いて最初に受け取った mode を 1 度だけ記録する。最初が INIT
  // 以外なら「走行中に開き直した」とみなし S-00 を通過済みにする。最初が INIT
  // なら起動直後なので、後から IDLE になってもボタンを押すまで S-00 のまま。
  const firstModeRef = useRef(null)
  firstModeRef.current = latchFirstMode(firstModeRef.current, mode)
  const reopenPassed = isReopenFirstMode(firstModeRef.current)
  // S-00 は「疎通確認」という UI 上の前段で、FSM のモードではない。
  // 通過したかどうかだけがローカル状態。
  const [passedConnect, setPassedConnect] = useState(() => initialPassedConnect(TEST_SCREEN))
  // A-13: 「S-00 を明示的に開いているか」。S-01 の「詳細を見る」や S-00 からの
  // 開発モード設定のように利用者が開いたときは出す（e2e の __thTestScreen='S00'
  // も同じ）。開き直しを再現する e2e は __thTestReopen でこちらを false にする。
  const [connectOpen, setConnectOpen] = useState(() => TEST_SCREEN === 'S00' && !TEST_REOPEN)
  // WS-9X: S-50 設定を開いているか（S-01 のサブ画面。ローカル state）。
  const [settingsOpen, setSettingsOpen] = useState(false)
  // D163: 設定を開いた起点で最初の区分を決める。メインメニューからはいつも
  // 「速さとブレーキ」（run）、S-00 の「開発モードの設定」からだけ「開発モード」。
  // passedConnect の値では決めない（読み直すと false に戻るため）。
  const [settingsInitialTab, setSettingsInitialTab] = useState('run')
  // D169: メニューの下の階層では、画面名をその階層の名前にする（S01Main が知らせる）
  const [menuLevel, setMenuLevel] = useState('top')
  // モードが実画面（S-11/S-13/S-14）に対応したら設定は畳む（走行に入った・
  // フォルトで飛んだ 等）。INIT / IDLE は S-01 のままなので開いたままでよい。
  // resolveScreen 側も base !== 'S01' なら settingsOpen を無視するので二重の安全。
  useEffect(() => {
    if (mode && MODE_TO_SCREEN[mode]) setSettingsOpen(false)
  }, [mode])

  // D107: 非常停止（ESTOP・CARRY）の間は、押す前の mode・state で画面を決める（画面を切り替えない）。
  const estopHeldRef = useRef(null)
  const hold = holdRouteForEstop(estopHeldRef.current, mode, state?.state ?? null)
  estopHeldRef.current = hold.held

  const screen = TEST_SCREEN === 'S21'
    ? 'S21'
    : resolveScreen({
      testScreen: TEST_SCREEN, passedConnect, connectOpen, reopenPassed, mode: hold.route.mode, settingsOpen,
      subState: hold.route.subState,
    })

  if (screen === 'DRIVE_S11') {
    return <DriveTestScreen />
  }
  if (screen === 'S00') {
    return (
      <AppShell screenName={SCREEN_NAMES.S00} screenId={SCREEN_IDS.S00}>
        <S00Connect
          onAdvance={() => { setConnectOpen(false); setPassedConnect(true) }}
          // S-00 から開発モード設定へ入ったら S-00 を開いたままにする（仕様 §5）:
          // link を外して IDLE へ進んでも「戻る」で S-00 に戻り、
          // 「メインメニュー画面へ」で S-01 へ進む。
          onOpenSettings={() => { setConnectOpen(true); setSettingsInitialTab('dev'); setSettingsOpen(true) }}
        />
      </AppShell>
    )
  }
  // 以下の画面の「終了」は ui.finish を送るだけでよい。受理されれば
  // FSM が IDLE になり、その /system/state を見てここが S-01 に戻す。
  // onFinish を渡して画面側から直接切り替えさせない（それをやると
  // 「画面は戻ったが FSM は戻っていない」という乖離を作り直すことになる）。
  if (screen === 'S10') {
    return (
      <AppShell screenName={SCREEN_NAMES.S10} screenId={SCREEN_IDS.S10}>
        <S10Follow />
      </AppShell>
    )
  }
  if (screen === 'S12') {
    return (
      <AppShell screenName={SCREEN_NAMES.S12} screenId={SCREEN_IDS.S12}>
        <S12TeachFollow />
      </AppShell>
    )
  }
  if (screen === 'S11') {
    return (
      <AppShell screenName={SCREEN_NAMES.S11} screenId={SCREEN_IDS.S11}>
        <S11Manual />
      </AppShell>
    )
  }
  if (screen === 'S13') {
    return (
      <AppShell screenName={SCREEN_NAMES.S13} screenId={SCREEN_IDS.S13}>
        <S13TeachManual />
      </AppShell>
    )
  }
  if (screen === 'S14') {
    return (
      <AppShell screenName={SCREEN_NAMES.S14} screenId={SCREEN_IDS.S14}>
        <S14Replay />
      </AppShell>
    )
  }
  if (screen === 'S20') {
    return (
      <AppShell screenName={SCREEN_NAMES.S20} screenId={SCREEN_IDS.S20}>
        <S20Prep />
      </AppShell>
    )
  }
  if (screen === 'S21') {
    // 2026-09-08: S-21 は AT_HOME / PANEL_NAV / SUMMON / AT_PANEL / HOME_NAV の
    // どれかで出る（MODE_TO_SCREEN）。当日の入口は S-01 の「試験（当日）」ボタン
    // ＝ ui.enter_mode{mode:'AT_HOME'}。「終了」は ui.finish を送るだけで、
    // FSM が IDLE に戻ればここが S-01 に切り替える（画面は FSM から導出する）。
    // e2e は TEST_SCREEN=='S21' 経由でもこの分岐に来る。
    return (
      <AppShell screenName={SCREEN_NAMES.S21} screenId={SCREEN_IDS.S21}>
        <S21Test />
      </AppShell>
    )
  }
  if (screen === 'S60') {
    return (
      <AppShell screenName={SCREEN_NAMES.S60} screenId={SCREEN_IDS.S60}>
        <S60Measure />
      </AppShell>
    )
  }
  if (screen === 'S30') {
    return (
      <AppShell screenName={SCREEN_NAMES.S30} screenId={SCREEN_IDS.S30}>
        <S30Opcheck />
      </AppShell>
    )
  }
  if (screen === 'S31') {
    return (
      <AppShell screenName={SCREEN_NAMES.S31} screenId={SCREEN_IDS.S31}>
        <S31Repair />
      </AppShell>
    )
  }
  if (screen === 'S40') {
    return (
      <AppShell screenName={SCREEN_NAMES.S40} screenId={SCREEN_IDS.S40}>
        <S40Calib />
      </AppShell>
    )
  }
  if (screen === 'S50') {
    return (
      <AppShell screenName={SCREEN_NAMES.S50} screenId={SCREEN_IDS.S50}>
        <S50Settings
          onBack={() => setSettingsOpen(false)}
          initialTab={settingsInitialTab}
        />
      </AppShell>
    )
  }
  return (
    <AppShell screenName={S01_GROUP_NAMES[menuLevel] ?? SCREEN_NAMES.S01} screenId={SCREEN_IDS.S01}>
      {/* onEnter は渡さない。ui.enter_mode が受理されれば FSM が
          モードを変え、その /system/state を見てここが画面を切り替える
          （「試験（当日）」= AT_HOME もこの経路）。onOpenSettings だけは
          S-50（S-01 のサブ画面）を開くローカル state。
          onOpenConnect は要約カードの「詳細を見る」→ S-00 相当へ戻る。 */}
      <S01Main
        onOpenSettings={() => { setSettingsInitialTab('run'); setSettingsOpen(true) }}
        onOpenConnect={() => setConnectOpen(true)}
        onLevel={setMenuLevel}
      />
    </AppShell>
  )
}

// SystemStateProvider はルータより外側に 1 つだけ置く。こうすることで
// (1) Screens() が mode を読んで画面を導出でき、(2) 画面が変わっても
// rosbridge 接続が張り直されない。
// 観客表示 (AudienceView) は useRosbridge を自前で持ち /system/state を
// 使わないので、無駄な接続を増やさないよう Provider の外に置く。
ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    {AUDIENCE ? <AudienceView />
      : (
        <SystemStateProvider>
          <FixedStage>
            {TEST_THROW
              ? <AppShell screenName="投げる画面"><ThrowingBody /></AppShell>
              : (TEST_MODE && !TEST_SCREEN)
                ? <AppShell><OperationCardHarness /></AppShell>
                : <Screens />}
          </FixedStage>
        </SystemStateProvider>
      )}
  </React.StrictMode>,
)
