// screens/S01Main.jsx — S-01, the main menu screen (SCREEN_NAMES.S01 in
// i18n/screens.js; DetailedDesign-wp1.md WP-UI-02).
//
// Spec-webui §3.2: 一番上は 5 タイル（試験場 ▸・走行 ▸・点検と校正 ▸・自律測定・
// 設定）と下の段の「運用の終了」「接続確認」。下の階層は「戻る」で上へ。
// タイルの大きさの順位は mainMenuItems.js の TILE_SIZES の 1 か所だけが持つ。
// ライン誘導・電子リードの入口は消した（2026-11-27 D7）。
//
// Two independent things live here: mode selection (menuItems() drives which
// of the 9 buttons are enabled -- screens/mainMenuItems.js) and the
// shutdown flow (SHUTDOWN_TITLE in i18n/screens.js; DetailedDesign-webui.md
// §8.3 / DetailedDesign-state.md §12.5's 5 steps). Both use the shared
// WindowShell (shell/WindowShell.jsx) via the W-4 confirm window portal.
//
// 1b-6 (SG-B6): W-4 の「保存」「破棄」は項目ごとの本物の操作を呼ぶ。
//   venue_map … 保存: /map_session/open (slot VENUE, mode save)
//               破棄: /slam_control/discard_map
//   route     … 保存: ui.save ／ 破棄: ui.discard（T-IDLE-01/02）
//   calib・map_patch … 機体側に画面から呼べる操作が無い（報告参照）。
//               ボタンを出さず理由を出し、「停止する」は押せないままにする。
// 「処理済み」は操作の応答ではなく、/shutdown/prepare を呼び直して一覧から
// 消えたことで決める（機体側が正本。応答だけで済んだことにしない）。
import { useState, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { useSystemState } from '../ros/useSystemState.js'
import { useRouteCatalog } from '../ros/useRouteCatalog.js'
import { useAutoCheckStatus } from '../ros/useAutoCheckStatus.js'
import { useMeasureStatus } from '../ros/useMeasureStatus.js'
import { useLinkStatus } from '../ros/useLinkStatus.js'
import { linkDownKeys } from '../ros/linkStatusState.js'
import { autoCheckWarns } from '../ros/autoCheckState.js'
import { useTrigger } from '../ros/useTrigger.js'
import { useStdTrigger } from '../ros/useStdTrigger.js'
import { useOnsiteService } from '../ros/useOnsiteService.js'
import { SERVICES } from '../ros/topics.js'
import { useConfirmWindow } from '../shell/confirmWindow.js'
import WindowShell from '../shell/WindowShell.jsx'
import ArmedButton from '../parts/ArmedButton.jsx'
import HelpTip from '../parts/HelpTip.jsx'
import HelpButton from '../parts/HelpButton.jsx'
import ReasonButton from '../parts/ReasonButton.jsx'
import { menuItems, TOP_TILES, GROUP_TILES, needsFinishEscape, measureBlockReason, AUTO_MEASURE_MODE } from './mainMenuItems.js'
import attributes from '../generated/attributes.json'
import modeEntry from '../generated/mode_entry.json'
import { modeLabel } from '../i18n/modes.js'
import { reasonLabel, UNKNOWN_REASON_LABEL } from '../i18n/reasons.js'
import {
  IconBack,
} from '../parts/icons.jsx'
import {
  S01_TILE_FIELD, S01_TILE_DRIVE, S01_TILE_MAINT, S01_TILE_AUTO, S01_TILE_AUTO_NO_LINK, S01_TILE_SETTINGS, S01_TILE_SUB,
  S01_BACK, S01_AUTO_TITLE, S01_AUTO_NO, S01_AUTO_YES,
  S01_FINISH_ESCAPE,
  S01_NET_TITLE, S01_NET_WARN, S01_BATTERY_TITLE, S01_BATTERY_NA,
  S01_NET_SUPPRESSED, S01_NET_OPEN, S01_NET_LINK_DOWN, S00_ITEMS,
  WIN_REASON_TITLE, WIN_REASON_OK,
  SHUTDOWN_TITLE, SHUTDOWN_UNSAVED_LABEL, SHUTDOWN_NONE, SHUTDOWN_BUTTON,
  SHUTDOWN_WIN_NONE, SHUTDOWN_SAVE,
  SHUTDOWN_DISCARD_IDLE, SHUTDOWN_DISCARD_ARMED, SHUTDOWN_CANCEL, SHUTDOWN_CONFIRM,
  SHUTDOWN_LOADING, SHUTDOWN_STOPPING, SHUTDOWN_BLOCKED_HINT,
  SHUTDOWN_DONE_TITLE, SHUTDOWN_DONE_BODY, SHUTDOWN_DONE_RESTART, SHUTDOWN_DONE_CLOSE, SHUTDOWN_RESOLVED,
  SHUTDOWN_LOAD_ERROR, SHUTDOWN_ITEM_FAILED, SHUTDOWN_NO_ACTION, unsavedCountLabel, unsavedLabel,
} from '../i18n/screens.js'

// タイルの印（モックアップ ic() と同じ線画。24 の枠・線 1.8）。D28: 印はメインメニューだけ
const MENU_PATHS = {
  field: <><path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2z" /><path d="M9 4v14M15 6v14" /></>,
  drive: <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="2.5" /><path d="M12 3v6.5M4.6 15.6l5.1-2.3M19.4 15.6l-5.1-2.3" /></>,
  maint: <><rect x="5" y="4" width="14" height="17" rx="2" /><path d="M9 4V2.5h6V4" /><path d="M8.5 10.5l1.6 1.6 3.4-3.4M8.5 16.5l1.6 1.6 3.4-3.4" /></>,
  measure: <><path d="M3.5 17a8.5 8.5 0 1 1 17 0" /><path d="M12 17l4.5-5.5" /><circle cx="12" cy="17" r="1.4" /><path d="M6 13.5l1 .6M18 13.5l-1 .6M12 9v1.2" /></>,
  gear: <><circle cx="12" cy="12" r="3.2" /><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1" /></>,
  day: <><path d="M5 21V3.5" /><path d="M5 4h12l-2.5 4.5L17 13H5" /></>,
  prep: <><path d="M3 6l6-2 6 2 6-2v8" /><path d="M3 6v14l6-2 4 1.4" /><path d="M9 4v14" /><path d="M15 21l1-3.5 5-5 2.5 2.5-5 5z" /></>,
  follow: <><circle cx="7.5" cy="4.5" r="2" /><path d="M7.5 7.5v6l-2 6.5M7.5 13.5l2.5 6.5M4.5 10.5h6" /><path d="M14 12h7.5M18.5 9l3 3-3 3" /></>,
  manual: <><circle cx="12" cy="6.5" r="3" /><path d="M12 9.5v6" /><rect x="4.5" y="15.5" width="15" height="5.5" rx="2" /></>,
  replay: <><path d="M2.5 19c3.5-9 7.5 3 11.5-6.5" /><circle cx="2.5" cy="19" r="1" fill="currentColor" /><path d="M14.5 8.5l7 4-7 4z" /></>,
  teachF: <><circle cx="7" cy="4.5" r="2" /><path d="M7 7.5v6l-2 6.5M7 13.5l2.5 6.5M4 10.5h6" /><circle cx="17.5" cy="12" r="4.2" /><circle cx="17.5" cy="12" r="1.6" fill="currentColor" /></>,
  teachM: <><circle cx="8" cy="7" r="2.6" /><path d="M8 9.6v5" /><rect x="2.5" y="14.6" width="11" height="5" rx="2" /><circle cx="17.5" cy="10" r="4.2" /><circle cx="17.5" cy="10" r="1.6" fill="currentColor" /></>,
  check: <><rect x="5" y="4" width="14" height="17" rx="2" /><path d="M9 4V2.5h6V4" /><path d="M8.5 11.5l2 2 4.5-4.5" /></>,
  calib: <><rect x="2.5" y="8" width="19" height="8" rx="1.5" /><path d="M6.5 8v3M10.5 8v4M14.5 8v3M18.5 8v4" /></>,
}
const MenuIcon = ({ k }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {MENU_PATHS[k]}
  </svg>
)
const TILE_ICONS = Object.fromEntries(Object.keys(MENU_PATHS).map((k) => [k, <MenuIcon k={k} />]))
const GROUP_ICON = { field: <MenuIcon k="field" />, drive: <MenuIcon k="drive" />, maint: <MenuIcon k="maint" /> }

const GROUP_NAMES = { field: S01_TILE_FIELD, drive: S01_TILE_DRIVE, maint: S01_TILE_MAINT }

const TILE_GC = {
  field: '#26a69a',
  drive: '#8f8a3e',
  maint: '#a1887f',
}

const TILE_HELP = {
  field: 's01-field', drive: 's01-drive', maint: 's01-maint',
  auto: 's01-auto', settings: 's01-settings',
}

const MODE_HELP = {
  FOLLOW: 's01-mode-follow', MANUAL: 's01-mode-manual',
  TEACH_FOLLOW: 's01-mode-teach-follow', TEACH_MANUAL: 's01-mode-teach-manual',
  REPLAY: 's01-mode-replay', PREP: 's01-mode-prep', AT_HOME: 's01-mode-at-home',
  OPCHECK: 's01-mode-opcheck', CALIB: 's01-mode-calib',
}

// グリッドの置き場所（モックアップ LAYOUT・TOP_TILES・GROUPS の既定）。階層ごと・向きごと
const LAYOUT = {
  top: {
    landscape: { cols: '1.35fr 1fr 1fr', rows: '1fr 1fr .42fr' },
    portrait: { cols: '1fr 1fr', rows: '1.25fr 1fr .42fr' },
  },
  field: { landscape: { cols: '1.3fr 1fr', rows: '1fr' }, portrait: { cols: '1fr', rows: '1.3fr 1fr' } },
  drive: { landscape: { cols: 'repeat(6,1fr)', rows: '1.3fr 1fr' }, portrait: { cols: '1fr 1fr', rows: '1.25fr 1fr 1fr' } },
  maint: { landscape: { cols: '1.4fr 1fr', rows: '1fr' }, portrait: { cols: '1fr', rows: '1.3fr 1fr' } },
}
const AREAS = {
  landscape: {
    field: '1/1/4/2', drive: '1/2/3/3', maint: '1/3/3/4', auto: '3/2/4/3', settings: '3/3/4/4',
    AT_HOME: '1/1/2/2', PREP: '1/2/2/3',
    FOLLOW: '1/1/2/4', MANUAL: '1/4/2/7', REPLAY: '2/1/3/3', TEACH_FOLLOW: '2/3/3/5', TEACH_MANUAL: '2/5/3/7',
    OPCHECK: '1/1/2/2', CALIB: '1/2/2/3',
  },
  portrait: {
    field: '1/1/2/3', drive: '2/1/3/2', maint: '2/2/3/3', auto: '3/1/4/2', settings: '3/2/4/3',
    AT_HOME: '1/1/2/2', PREP: '2/1/3/2',
    FOLLOW: '1/1/2/2', MANUAL: '1/2/2/3', REPLAY: '2/1/3/2', TEACH_FOLLOW: '2/2/3/3', TEACH_MANUAL: '3/1/4/2',
    OPCHECK: '1/1/2/2', CALIB: '2/1/3/2',
  },
}

function parseUnsaved(message) {
  try {
    const list = JSON.parse(message || '[]')
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

export default function S01Main({ onEnter, onOpenSettings, onOpenConnect }) {
  const { state, stale, ros } = useSystemState()
  const routes = useRouteCatalog(ros)
  const { auto } = useAutoCheckStatus(ros)
  const { measure } = useMeasureStatus(ros)
  const [measureReasonKey, setMeasureReasonKey] = useState(null)
  const { link } = useLinkStatus(ros)
  // S-00 の機器別の行と同じ値（Spec-webui.md §3.2「S-00 と同じ内容を要約表示」）。
  const linkDown = linkDownKeys(link)
  const sendTrigger = useTrigger()
  const shutdownPrepare = useStdTrigger(SERVICES.SHUTDOWN_PREPARE)
  const shutdownExecute = useStdTrigger(SERVICES.SHUTDOWN_EXECUTE)
  const discardMap = useStdTrigger('/slam_control/discard_map')
  const onsite = useOnsiteService()
  const confirmWindow = useConfirmWindow()

  const [lvl, setLvl] = useState('top')
  // null | { kind: 'reason', reasonKey } | { kind: 'shutdown' } | { kind: 'auto' }
  const [activeWindow, setActiveWindow] = useState(null)

  const [shutdownPhase, setShutdownPhase] = useState('idle') // idle|loading|ready|executing|stopping|done
  const [unsavedItems, setUnsavedItems] = useState([])
  const [resolvedItems, setResolvedItems] = useState(new Set())
  const [shutdownError, setShutdownError] = useState(null) // reject_reason_key, or a raw string for load failures
  const [busyKey, setBusyKey] = useState(null)       // 保存／破棄の応答待ちの項目
  const [itemErrors, setItemErrors] = useState({})   // 項目 → 失敗の理由（文字列）
  const [shutdownDoneClosed, setShutdownDoneClosed] = useState(false)  // #58: 完了の窓だけ閉じたか（区画の知らせは残す）

  // 1b-6 SG-B6: /shutdown/execute が通っただけでは完了にしない。実際に止まった
  // （接続が切れて stale になった）のを確かめてから「電源を切って構いません」を出す。
  useEffect(() => {
    if (shutdownPhase === 'stopping' && stale) setShutdownPhase('done')
  }, [shutdownPhase, stale])

  // #58: 完了の窓は接続が切れた（stale）状態で出す。窓のホスト（confirmOpen）は
  // stale では閉じられないので、完了になったら開く。閉じるのは窓だけ。
  useEffect(() => {
    if (shutdownPhase === 'done' && !shutdownDoneClosed) confirmWindow.open()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shutdownPhase, shutdownDoneClosed])

  // #58: 機体とまたつながったら、窓も区画の知らせも消して初めの状態に戻す。
  useEffect(() => {
    if (shutdownPhase === 'done' && !stale) {
      setShutdownPhase('idle')
      setShutdownDoneClosed(false)
      confirmWindow.close()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shutdownPhase, stale])

  function closeShutdownDone() {
    setShutdownDoneClosed(true)
    confirmWindow.close()
  }

  const mode = state?.mode ?? null
  // M-1 (nothing pressable while starting up) + the general fail-safe rule
  // that a stale link disables every operation (DetailedDesign-wp1.md
  // WP-UI-01 §6.2). menuItems() itself already returns all-disabled for
  // mode INIT/unknown; this additionally covers "we have a last-known mode
  // but the link just went stale".
  const disabledAll = stale || mode == null || mode === 'INIT'

  // D165: 「自律測定」に入れない理由。灰色にするのも、押して断るのもこの 1 つで決める。
  const measureBlocked = measureBlockReason(measure, stale)

  const items = menuItems(state, modeEntry, attributes, {
    // 1b-11 SG-B13 / #44: 経路の本数は /route/catalog。一覧を受け取っていて 0 件の
    // ときだけ止める（未受信なら本数は分からないので止めず、押せば機体側が拒否する）。
    routeCount: routes.received === true ? routes.length : undefined,
  })
  const liveUnsaved = state?.unsaved ?? []

  function closeWindow() {
    setActiveWindow(null)
    confirmWindow.close()
  }

  function openReason(reasonKey) {
    setActiveWindow({ kind: 'reason', reasonKey })
    confirmWindow.open()
  }

  // 8-g P5a-ui: W-4 の「許可する」： 1 回だけ ui.goto を送り、拒否されたら理由を出す。
  // 入口は ui.enter_mode ではなく ui.goto{kind:AUTO_MEASURE}（C-15-auto-measure）。
  async function confirmMeasure() {
    closeWindow()
    try {
      const res = await sendTrigger('ui.goto', { kind: AUTO_MEASURE_MODE })
      if (!res?.accepted) {
        setMeasureReasonKey(res?.reject_reason_key ?? null)
        return
      }
      if (onEnter) onEnter(AUTO_MEASURE_MODE)
    } catch {
      setMeasureReasonKey(null)
    }
  }

  async function enterMode(targetMode) {
    try {
      const res = await sendTrigger('ui.enter_mode', { mode: targetMode })
      if (!res?.accepted) {
        openReason(res?.reject_reason_key ?? null)
        return
      }
      // accepted: hand off to main.jsx, which owns the screen FSM — the
      // destination for this mode comes from the MODE_TO_SCREEN map there.
      // If no screen is mapped yet (e.g. a mode whose screen is a later
      // packet), it's a no-op here; /system/state will reflect the mode
      // change anyway.
      if (onEnter) onEnter(targetMode)
    } catch {
      openReason(null)
    }
  }

  async function handleMenuClick(item) {
    if (disabledAll) return
    if (!item.enabled) {
      openReason(item.reasonKey)
      return
    }
    await enterMode(item.mode)
  }

  function handleTile(tile) {
    if (disabledAll) return
    if (tile.kind === 'group') {
      setLvl(tile.key)
    } else if (tile.kind === 'settings') {
      if (onOpenSettings) onOpenSettings()
    } else if (tile.kind === 'auto') {
      // 8-g P5a-ui: 「自律測定」の入口。測定機能と通信できない間（measureBlocked）は
      // renderTile が ReasonButton で描き、理由の吹き出しだけを出すのでここへは来ない。
      setMeasureReasonKey(null)
      setActiveWindow({ kind: 'auto' })
      confirmWindow.open()
    } else if (tile.kind === 'mode') {
      const item = items.find((it) => it.mode === tile.mode)
      if (item) handleMenuClick(item)
    }
  }

  async function handleFinishEscape() {
    if (disabledAll) return
    try {
      const res = await sendTrigger('ui.finish')
      if (!res?.accepted) {
        openReason(res?.reject_reason_key ?? null)
        return
      }
      if (onEnter) onEnter('IDLE')
    } catch {
      openReason(null)
    }
  }

  async function openShutdown() {
    if (disabledAll) return
    setActiveWindow({ kind: 'shutdown' })
    confirmWindow.open()
    setShutdownPhase('loading')
    setShutdownError(null)
    try {
      const res = await shutdownPrepare()
      setUnsavedItems(parseUnsaved(res?.message))
      setResolvedItems(new Set())
      setItemErrors({})
      setShutdownPhase('ready')
    } catch {
      setUnsavedItems([])
      setResolvedItems(new Set())
      setShutdownError(SHUTDOWN_LOAD_ERROR)
      setShutdownPhase('ready')
    }
  }

  // 項目ごとの本物の操作（無いものは null）。上のファイル冒頭コメント参照。
  const ITEM_ACTIONS = {
    venue_map: {
      save: () => onsite.saveVenueMap(),
      discard: () => discardMap(),
    },
    route: {
      save: () => sendTrigger('ui.save'),
      discard: () => sendTrigger('ui.discard'),
    },
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

  // 操作を呼び、/shutdown/prepare を呼び直して一覧から消えたら処理済みにする。
  async function runItem(key, kind) {
    const action = ITEM_ACTIONS[key]?.[kind]
    if (!action || busyKey) return
    setBusyKey(key)
    setItemErrors((prev) => ({ ...prev, [key]: null }))
    try {
      const res = await action()
      if (res && (res.success === false || res.accepted === false)) {
        setItemErrors((prev) => ({ ...prev, [key]: res.message || reasonLabel(res.reject_reason_key) || SHUTDOWN_ITEM_FAILED }))
        return
      }
      // 機体側が反映するまで少し待ちながら確かめる（教示経路の確定は非同期）。
      for (let i = 0; i < 8; i += 1) {
        const p = await shutdownPrepare()
        const remaining = parseUnsaved(p?.message)
        if (!remaining.includes(key)) {
          setResolvedItems((prev) => new Set(prev).add(key))
          return
        }
        await sleep(400)
      }
      setItemErrors((prev) => ({ ...prev, [key]: SHUTDOWN_ITEM_FAILED }))
    } catch {
      setItemErrors((prev) => ({ ...prev, [key]: SHUTDOWN_ITEM_FAILED }))
    } finally {
      setBusyKey(null)
    }
  }

  const allResolved = unsavedItems.length === 0 || unsavedItems.every((k) => resolvedItems.has(k))

  async function confirmShutdown() {
    if (!allResolved || shutdownPhase !== 'ready') return
    setShutdownPhase('executing')
    setShutdownError(null)
    try {
      const res = await shutdownExecute()
      if (res?.success) {
        // 完了は stale（実際に止まったこと）を見てから。ここでは進捗表示にして
        // ウィンドウを閉じる（応答を待たずに完了を出さない。SG-B6）。
        setShutdownPhase('stopping')
        closeWindow()
      } else {
        setShutdownError(res?.message || 'unsaved_remains')
        setShutdownPhase('ready')
      }
    } catch {
      setShutdownError(SHUTDOWN_LOAD_ERROR)
      setShutdownPhase('ready')
    }
  }

  function renderTile(tile, key) {
    const isGroup = tile.kind === 'group'
    const isMode = tile.kind === 'mode'
    let name = ''
    let item = null
    if (isGroup) name = GROUP_NAMES[tile.key]
    else if (tile.kind === 'auto') name = S01_TILE_AUTO
    else if (tile.kind === 'settings') name = S01_TILE_SETTINGS
    else if (isMode) {
      item = items.find((it) => it.mode === tile.mode)
      name = modeLabel(tile.mode)
    }
    // 「設定」は FSM を動かさないので disabledAll に縛らない（昔から）。
    const disabled = tile.kind === 'settings' ? false : (disabledAll || (item ? !item.enabled : false))
    const testId = isMode ? `s01-mode-${tile.mode}`
      : tile.kind === 'auto' ? 's01-mode-AUTO_MEASURE'
      : tile.kind === 'settings' ? 's01-open-settings'
      : `s01-group-${tile.key}`
    const helpKey = isMode ? MODE_HELP[tile.mode] : TILE_HELP[tile.key]
    const reason = disabled && item && !disabledAll ? (reasonLabel(item.reasonKey) ?? null) : null
    // 区画の色（mockup pal-new。--gc は CSS が地の色・アイコン・縁に使う）。
    // 試験場 #26a69a／走行 #8f8a3e（黄土。紫は使わない）／点検と校正 #a1887f。
    // 自律測定・設定は無地（白）。
    const gc = isGroup ? TILE_GC[tile.key]
      : isMode ? TILE_GC[lvl]
      : null
    const tileStyle = { '--area-l': AREAS.landscape[key], '--area-p': AREAS.portrait[key], ...(gc ? { '--gc': gc } : {}) }
    // D165: 測定機能と通信できない間は灰色にし、名前の下に添える。押すと吹き出しで理由を出し、
    // 許可の窓は開かない。押せるボタンなので aria-disabled は付けない（添えた文が名前に入る）。
    const noLink = tile.kind === 'auto' && measureBlocked != null
    const tileBody = (
      <>
        <span className="tile-ic" aria-hidden="true">{TILE_ICONS[tile.icon]}</span>
        <span className="nm">{name}{isGroup && <span className="ar">▸</span>}</span>
        {isGroup && <span className="sub">{S01_TILE_SUB[tile.key]}</span>}
        {noLink && <span className="sub">{S01_TILE_AUTO_NO_LINK}</span>}
      </>
    )
    // #44: 一覧を受け取っていて 0 件なら、押す前に画面で止めて吹き出しで理由を出す
    // （送って中央の窓を出す往復をなくす）。未受信なら従来どおり送り、機体の拒否は窓で受ける。
    const replayNoRoute = isMode && tile.mode === 'REPLAY' && item != null && !item.enabled
      && !disabledAll && item.reasonKey === 'no_route_recorded' && routes.received === true && routes.length === 0
    if (noLink && !disabledAll) {
      return (
        <HelpTip key={tile.key} helpKey={helpKey}>
          <ReasonButton
            className={`tile ${tile.size} nolink`}
            wrapStyle={tileStyle}
            disabled
            aria-disabled={undefined}
            reason={reasonLabel(measureBlocked) ?? UNKNOWN_REASON_LABEL}
            reasonTestId="s01-measure-reason"
            data-testid={testId}
            data-tile-size={tile.size}
          >
            {tileBody}
          </ReasonButton>
        </HelpTip>
      )
    }
    if (replayNoRoute) {
      return (
        <HelpTip key={tile.key} helpKey={helpKey}>
          <ReasonButton
            className={`tile ${tile.size} ${gc ? 'g' : ''} dis`}
            wrapStyle={tileStyle}
            disabled
            reason={reason}
            reasonTestId="s01-mode-REPLAY-reason"
            onClick={() => handleTile(tile)}
            data-testid={testId}
            data-tile-size={tile.size}
            data-reason={reason ?? ''}
          >
            {tileBody}
          </ReasonButton>
        </HelpTip>
      )
    }
    return (
      <HelpTip key={tile.key} helpKey={helpKey}>
        <button
          type="button"
          className={`tile ${tile.size} ${gc ? 'g' : ''} ${disabled ? 'dis' : ''} ${noLink ? 'nolink' : ''}`}
          style={tileStyle}
          disabled={tile.kind === 'settings' ? undefined : (disabledAll ? disabledAll : undefined)}
          onClick={() => handleTile(tile)}
          data-testid={testId}
          data-tile-size={tile.size}
          data-reason={reason ?? ''}
        >
          {tileBody}
        </button>
      </HelpTip>
    )
  }

  // 向きは固定の論理キャンバスで決まる（#stage[data-orientation]）。横長・縦長の両方の値を CSS 変数で渡し、
  // theme.css が向きで選ぶ（描画のときに向きを読まない）
  const topTiles = (lvl === 'top' ? TOP_TILES : GROUP_TILES[lvl]).map((t) => renderTile(t, t.key))

  const groupName = GROUP_NAMES[lvl]

  // §3.2「接続確認（S-00 の要約。押すと S-00 相当の詳細）」: モックアップ（§6.7）どおり操作バーの右に
  // 「接続確認」を置く（どの階層でも同じ場所）。平常のときは要約を出さない（§0 原則 10・D45）。
  // 未接続・自動判定の要確認・開発モードで消しているときだけ右列の上に 1 区画出す。
  const netDetail = onOpenConnect && (
    <HelpTip helpKey="s01-connect">
      <button
        type="button"
        className="btn exit"
        onClick={onOpenConnect}
        data-testid="s01-net-open"
      >
        <span>{S01_NET_OPEN}</span>
      </button>
    </HelpTip>
  )
  const autoWarn = !!auto && !auto.suppressed && autoCheckWarns(auto)
  const netNotice = linkDown.length > 0 || autoWarn || !!auto?.suppressed

  return (
    <div className="screen layout" id="s01">
      <div className="opbar" data-pos="opbar">
        {lvl !== 'top' && (
          <HelpTip helpKey="s01-back">
            <button
              type="button"
              className="btn exit"
              onClick={() => setLvl('top')}
              data-testid="s01-back"
            >
              <IconBack />
              <span>{S01_BACK}</span>
            </button>
          </HelpTip>
        )}
        {/* 接続確認は右端（モックアップ: margin-left:auto の空の印の後ろ） */}
        <span className="push" />
        {netDetail}
        <HelpButton />
      </div>
      <div className="content g-menu">
        <div className="mcol" data-pos="main">
          {lvl !== 'top' && (
            <div className="banner" style={{ '--gc': TILE_GC[lvl] }}>
              <span className="banner-ic" aria-hidden="true">{GROUP_ICON[lvl]}</span>{groupName}
            </div>
          )}
          <div
            className="tiles"
            data-testid="s01-tiles"
            data-lvl={lvl}
            style={{
              '--cols-l': LAYOUT[lvl].landscape.cols, '--rows-l': LAYOUT[lvl].landscape.rows,
              '--cols-p': LAYOUT[lvl].portrait.cols, '--rows-p': LAYOUT[lvl].portrait.rows,
            }}
          >
            {topTiles}
          </div>
        </div>
        <div className="side" data-pos="ops">
          {/* バッテリー（モックアップの区画）。機体から値が届かないので「—」（Spec-webui §0・brief「届かない値」） */}
          <div className="sec" data-testid="s01-battery">
            <h3>{S01_BATTERY_TITLE}</h3>
            <div className="big">{S01_BATTERY_NA}</div>
          </div>

          <div className="sec full" data-testid="s01-shutdown-card">
            <h3>{SHUTDOWN_TITLE}</h3>
            {shutdownPhase === 'done' ? (
              <div className="note" data-testid="shutdown-done-note">
                <div className="b">{SHUTDOWN_DONE_TITLE}</div>
                <div>{SHUTDOWN_DONE_BODY}</div>
                <div>{SHUTDOWN_DONE_RESTART}</div>
              </div>
            ) : shutdownPhase === 'stopping' ? (
              <div className="note" data-testid="shutdown-stopping">
                <div className="b">{SHUTDOWN_STOPPING}</div>
              </div>
            ) : (
              <>
                <div className="kv">
                  {SHUTDOWN_UNSAVED_LABEL}
                  <span className={`cnt ${liveUnsaved.length ? '' : 'none'}`}>
                    {liveUnsaved.length ? unsavedCountLabel(liveUnsaved.length) : SHUTDOWN_NONE}
                  </span>
                </div>
                <HelpTip helpKey="s01-shutdown">
                  <button type="button" className="btn halt" disabled={disabledAll} onClick={openShutdown} data-testid="s01-shutdown">
                    {SHUTDOWN_BUTTON}
                  </button>
                </HelpTip>
              </>
            )}
          </div>
          {/* 異常のときだけ出る区画は右列の下に足す（出入りしても上のボタンを動かさない） */}
          {netNotice && (
            <div className="sec net" data-testid="s01-net-summary">
              <h3>{S01_NET_TITLE}</h3>
              {/* 1 行だけ（未接続 ＞ 自動判定の要確認 ＞ 開発モードで消している） */}
              {linkDown.length > 0 ? (
                <div className="kv warn" data-testid="s01-net-link-down">
                  {S01_NET_LINK_DOWN}
                  {linkDown.map((k) => S00_ITEMS.find((it) => it.key === k)?.label ?? k).join('、')}
                </div>
              ) : autoWarn ? (
                <div className="kv warn" data-testid="s01-net-warn">{S01_NET_WARN}</div>
              ) : (
                <div className="kv">{S01_NET_SUPPRESSED}</div>
              )}
            </div>
          )}

          {needsFinishEscape(mode) && (
            <div className="sec full esc">
              <button
                type="button"
                className="btn danger wide"
                disabled={disabledAll}
                onClick={handleFinishEscape}
                data-testid="s01-finish-escape"
              >
                {S01_FINISH_ESCAPE}
              </button>
            </div>
          )}

        </div>
      </div>

      {activeWindow?.kind === 'reason' && confirmWindow.isOpen && confirmWindow.mountNode && createPortal(
        <WindowShell className="confirm" testId="s01-reason-window" title={WIN_REASON_TITLE}>
          <p>{reasonLabel(activeWindow.reasonKey) ?? UNKNOWN_REASON_LABEL}</p>
          <div className="mt">
            <button type="button" className="btn primary" onClick={closeWindow}>{WIN_REASON_OK}</button>
          </div>
        </WindowShell>,
        confirmWindow.mountNode,
      )}

      {measureReasonKey && (
        <div className="note" role="alert" data-testid="s01-measure-reason">
          {reasonLabel(measureReasonKey) ?? UNKNOWN_REASON_LABEL}
        </div>
      )}

      {activeWindow?.kind === 'auto' && confirmWindow.isOpen && confirmWindow.mountNode && createPortal(
        <WindowShell className="confirm" testId="s01-auto-window" title={S01_AUTO_TITLE}
          footer={<>
            <button type="button" className="btn" onClick={closeWindow} data-testid="s01-permit-no">{S01_AUTO_NO}</button>
            <button type="button" className="btn primary" onClick={confirmMeasure} data-testid="s01-permit-yes">{S01_AUTO_YES}</button>
          </>}>
        </WindowShell>,
        confirmWindow.mountNode,
      )}

      {/* W-4 運用の終了（Spec-webui §3.2.1・モックアップ menu shutdown）: 題と、未保存の項目ごとに「保存」「破棄」の行。
          下端は「やめる」と「停止する」。未保存が残る間「停止する」は押せず、押すと理由（§3.3.3） */}
      {activeWindow?.kind === 'shutdown' && confirmWindow.isOpen && confirmWindow.mountNode && createPortal(
        <WindowShell className="confirm s01-shutdown-win" testId="s01-shutdown-window" title={SHUTDOWN_TITLE}
          footer={<>
            <button type="button" className="btn" onClick={closeWindow}>{SHUTDOWN_CANCEL}</button>
            <ReasonButton
              disabled={shutdownPhase !== 'ready' || !allResolved}
              reason={shutdownPhase === 'ready' && !allResolved ? SHUTDOWN_BLOCKED_HINT(unsavedItems.length - resolvedItems.size) : null}
              reasonTestId="shutdown-blocked-reason"
              onClick={confirmShutdown}
              data-testid="shutdown-confirm"
            >
              {SHUTDOWN_CONFIRM}
            </ReasonButton>
          </>}>
          {shutdownPhase === 'loading' && <p className="wl mut">{SHUTDOWN_LOADING}</p>}
          {shutdownPhase !== 'loading' && (
            <>
              {unsavedItems.length === 0 ? (
                <p className="wl">{SHUTDOWN_WIN_NONE}</p>
              ) : (
                <div className="srows">
                  {unsavedItems.map((key) => (
                    <div className="srow" key={key}>
                      <span className="sname">{unsavedLabel(key)}</span>
                      {resolvedItems.has(key) ? (
                        <span className="sdone">{SHUTDOWN_RESOLVED}</span>
                      ) : !ITEM_ACTIONS[key] ? (
                        <span className="sdone" data-testid={`shutdown-noaction-${key}`}>{SHUTDOWN_NO_ACTION}</span>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="btn"
                            disabled={busyKey != null}
                            onClick={() => runItem(key, 'save')}
                            data-testid={`shutdown-save-${key}`}
                          >
                            {SHUTDOWN_SAVE}
                          </button>
                          <ArmedButton
                            idleLabel={SHUTDOWN_DISCARD_IDLE}
                            armedLabel={SHUTDOWN_DISCARD_ARMED}
                            onConfirm={() => runItem(key, 'discard')}
                          />
                        </>
                      )}
                      {itemErrors[key] && (
                        <div className="serr" data-testid={`shutdown-error-${key}`}>{itemErrors[key]}</div>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {shutdownError && <p className="wl">{reasonLabel(shutdownError) ?? shutdownError}</p>}
            </>
          )}
        </WindowShell>,
        confirmWindow.mountNode,
      )}

      {/* #58: 停止完了の窓。接続が切れた状態で出す（stopping の間は出さない）。
          「閉じる」で窓だけ消え、区画の知らせは残る。つながり直すと両方消える。 */}
      {shutdownPhase === 'done' && !shutdownDoneClosed && confirmWindow.isOpen && confirmWindow.mountNode && createPortal(
        <WindowShell className="confirm s01-shutdown-done-win" testId="s01-shutdown-done-window" title={SHUTDOWN_DONE_TITLE}
          footer={<button type="button" className="btn primary" data-testid="s01-shutdown-done-close" onClick={closeShutdownDone}>{SHUTDOWN_DONE_CLOSE}</button>}>
          <p className="wl">{SHUTDOWN_DONE_BODY}{SHUTDOWN_DONE_RESTART}</p>
        </WindowShell>,
        confirmWindow.mountNode,
      )}
    </div>
  )
}
