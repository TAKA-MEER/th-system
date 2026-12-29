// screens/S14Replay.jsx — S-14, 教示再生 (SCREEN_NAMES.S14 in i18n/screens.js).
// Spec-webui.md §3.7。型「走らせる」（RunLayout）。タブは無い。
//
// 入口は主表示の中央のカード（左に経路の一覧と削除・元に戻す、右に選んだ経路の地図と
// 「この経路で進む」。D157・D158）。進む向き（始点へ│終点へ。
// D130）は機体が位置から決め、右列 ③ で切り替える（画面は機体の /route/status を映すだけ）。
// 主表示は OnsiteMap（地図・経路・始点・終点・機体。読み込み中は地図の上）。
// 右列 ① 確度の印／ずれ／終点、② 停止│再生、③ 完全グローバル・進む向き・再生速度・
// 経路を選び直す、④ 手動（W-6）。地図の更新の切り替えは出さない（使えない間）。
//
// FSM（th_state/config/transitions.yaml）:
//   REPLAY: ROUTE_SEL --ui.route_select {id}--> LOCALIZE
//           READY・PAUSE --ui.replay_direction {reverse}--> 同じ状態（READY で判定の端へ
//           向かう向きを選ぶと反対の端で探し直すため LOCALIZE）
//           LOCALIZE --(evt.localize_done)--> READY
//           READY --ui.run--> RUN、RUN --ui.stop--> PAUSE、PAUSE --ui.run--> RUN
//           RUN --(evt.arrived)--> PAUSE、PAUSE --ui.route_select--> LOCALIZE（選び直す）
//           PAUSE --ui.route_close--> ROUTE_SEL（開いている経路の削除の確定。#47）
//           * --ui.finish--> IDLE（終了）
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useSystemState } from '../ros/useSystemState.js'
import { useMapSessionStatus } from '../ros/useMapSessionStatus.js'
import { reasonLabel } from '../i18n/reasons.js'
import { useSlamOpenStage } from '../ros/useSlamOpenStage.js'
import { useTrigger } from '../ros/useTrigger.js'
import { useRouteCatalog } from '../ros/useRouteCatalog.js'
import { useRouteDelete } from '../ros/useRouteDelete.js'
import { useRouteTrash } from '../ros/useRouteTrash.js'
import { useSelectedRouteMap } from '../ros/useSelectedRouteMap.js'
import { sortRoutes } from '../parts/routeList.js'
import RouteRow from '../parts/RouteRow.jsx'
import RoutePane from '../parts/RoutePane.jsx'
import { useRouteStatus } from '../ros/useRouteStatus.js'
import { useRoutePreview } from '../ros/useRoutePreview.js'
import { useOdomPose } from '../ros/useOdomPose.js'
import { useRoutePose } from '../ros/useRoutePose.js'
import { useRouteMap } from '../ros/useRouteMap.js'
import { useScan } from '../ros/useScan.js'
import { useReplaySpeedPublisher } from '../ros/useReplaySpeedPublisher.js'
import { useJogPanel } from '../shell/jogPanel.js'
import { RunLayout } from '../shell/Layouts.jsx'
import { useHeaderChip } from '../shell/headerChip.js'
import StopRunToggle from '../parts/StopRunToggle.jsx'
import ReasonButton from '../parts/ReasonButton.jsx'
import ResultMark from '../parts/ResultMark.jsx'
import HelpTip from '../parts/HelpTip.jsx'
import AutoBrakeDevCard from '../parts/AutoBrakeDevCard.jsx'
import ReplaySpeedControl from '../parts/ReplaySpeedControl.jsx'
import { routeDisplayName } from '../parts/routeDisplayName.js'
import { REPLAY_SPEED_RATIOS } from '../parts/replaySpeed.js'
import OnsiteMap from '../parts/OnsiteMap.jsx'
import LoadingNote from '../parts/LoadingNote.jsx'
import { useScanOnMap } from '../ros/useScanOnMap.js'
import './S14Replay.css'
import {
  S14_SELECT_TITLE, S14_EMPTY, S14_DIR_TITLE, S14_DIR_TO_START, S14_DIR_TO_END,
  S14_DIR_REASON_RUN, S14_DIR_REASON_SEARCHING, S14_DIR_REASON_UNDECIDED, S14_PROCEED, S14_PROCEED_NO_ROUTE, S14_PROCEED_NO_SELECT,
  S14_POSE_PAUSE, S14_POSE_PAUSE_RESUMABLE,
  S14_GLOBAL_BUTTON, S14_NO_MAP_GUIDE,
  S14_RESELECT, S14_RESELECT_REASON, S14_SELECT_REASON, S14_GLOBAL_REASON, S14_DIR_REASON_MAP_LOST,
  S14_END, S14_START_LABEL,
  S14_DELETE, S14_DELETE_FAILED, S14_DELETED_NAME, S14_DELETED, S14_UNDO, S14_UNDO_FAILED,
  S14_MAP_LOADING, S14_LOADING_CHIP, S14_QUALITY_SEARCHING, S14_POSE_LOCALIZE_TIMEOUT,
  S14_XTRACK_TITLE, S14_XTRACK_EMPTY, S14_XTRACK_VALUE,
  S21_WHERE_REMAIN,
} from '../i18n/screens.js'
import {
  localizeQualityView, localizeQualityText, localizeQualityLabel, replayRunGate, mapLoadingVisible,
  replayAtEndView, replayDirectionNote,
} from './s14Localize.js'
import { noMapRoute } from './routeMapWarning.js'
import {
  shouldCloseOpenRoute, waitForRouteSel, deleteWithInUseRetry,
} from './s14Delete.js'
import { OP_LABELS, TOGGLE_REPLAY, TOGGLE_RESUME } from '../i18n/states.js'
import { S20_MAP_ARIA, S20_MAP_NO_POSE, S20_MAP_ROBOT } from '../i18n/screens.js'

// LOCALIZE が長引く = 地図の読み直しに失敗等（slam_toolbox 再起動で ~45s かかりうる）。
const LOCALIZE_TIMEOUT_MS = 60000

// 確度の印（§3.3.1。✓＝正常／!＝要確認／×＝だめ。モックアップの search は !）。
const QUALITY_MARK = {
  high: 'OK', low: 'WARN', failed: 'NG', off_route: 'NG', searching: 'WARN',
}

export default function S14Replay({ onFinish }) {
  const { ros, state, stale } = useSystemState()
  const openStage = useSlamOpenStage(ros)
  // SM-3.1.2-166: 推定が落ちて経路の地図を失った（機体の値）。読み直せたら下りる。
  const mapLost = useMapSessionStatus(ros)?.route_map_lost === true
  const sendTrigger = useTrigger()
  const routes = useRouteCatalog(ros)
  const routeStatus = useRouteStatus(ros)
  const routePreview = useRoutePreview(ros)
  const odomPose = useOdomPose(ros)
  const routePose = useRoutePose(ros)
  const routeMap = useRouteMap(ros)
  const scan = useScan(ros)
  const jogPanel = useJogPanel()
  const disabledAll = stale || state?.mode == null

  const [selectedId, setSelectedId] = useState(null)
  const [localizeStuck, setLocalizeStuck] = useState(false)
  // 一時停止中・再生前と、経路の地図を失った位置探し中だけ、選択カードをもう一度出す
  // （「経路を選び直す」。T-REPLAY-11・-11L）。
  const [reselecting, setReselecting] = useState(false)
  // 位置探し中の選び直しは状態名が変わらないので、待ち時間を数え直すために数える。
  const [localizeSeq, setLocalizeSeq] = useState(0)
  const [speedRatio, setSpeedRatio] = useState(REPLAY_SPEED_RATIOS.mid)
  useReplaySpeedPublisher(ros, speedRatio)
  const { deleteRoute, restoreRoute } = useRouteDelete()
  const trash = useRouteTrash(ros)
  const undoRoute = trash[0] ?? null
  // 削除・元に戻すの途中か（editing）と、失敗の理由（editMsg）
  const [editing, setEditing] = useState(false)
  const [editMsg, setEditMsg] = useState(null)
  const editingRef = useRef(false)
  // 削除の途中で状態が ROUTE_SEL になるのを待つため、最新の状態・status を引く。
  const stateNameRef = useRef(null)
  const routeStatusRef = useRef(null)

  const stateName = state?.state ?? null
  stateNameRef.current = stateName
  routeStatusRef.current = routeStatus
  const empty = routes.length === 0
  const selecting = stateName === 'ROUTE_SEL' || reselecting
  // SM-3.1.2-103: 位置を探している間は、経路の地図を失っているときだけ選び直せる。
  const canReselect = stateName === 'PAUSE' || stateName === 'READY'
    || (stateName === 'LOCALIZE' && mapLost)

  useEffect(() => {
    if (!canReselect) setReselecting(false)
  }, [canReselect])

  // 選んだ経路は id で持ち、いまの一覧から引く。地図・「この経路で進む」・「削除」は必ずこの
  // selected を使う（並びが変わっても、別の経路に効かない）。一覧から消えた経路は選んでいない扱い。
  const selected = routes.find((r) => r.id === selectedId) ?? null
  const selectedPreview = useSelectedRouteMap(ros, selecting ? selected : null)

  // #80: 画面を開いたとき経路が 1 件だけなら選んでおく。決めるのは開いたときの 1 回だけで、
  // 消した直後（戻せる経路がある間）は残りが 1 件でも選ばない（D158）。
  const openedRef = useRef(false)
  useEffect(() => {
    if (openedRef.current || !routes.received || !trash.received) return
    openedRef.current = true
    if (routes.length === 1 && trash.length === 0) setSelectedId((cur) => cur ?? routes[0].id)
  }, [routes, trash])

  // 元に戻した経路が一覧の見えない所にあれば、見える所まで一覧だけを動かす
  const listRef = useRef(null)
  const [restoredId, setRestoredId] = useState(null)
  const restoredShown = restoredId != null && selected?.id === restoredId
  useLayoutEffect(() => {
    if (!restoredShown) return
    setRestoredId(null)
    const list = listRef.current
    const row = list?.querySelector('[aria-checked="true"]')
    if (!row) return
    const top = row.offsetTop - list.offsetTop
    list.scrollTop = Math.min(top, Math.max(list.scrollTop, top + row.offsetHeight - list.clientHeight))
  }, [restoredShown])

  const qualityView = localizeQualityView(routeStatus?.localize_quality)
  const qualityText = localizeQualityText(qualityView.level)
  // D130: 向きを変えた先で経路から離れていると機体は走らないので、その印は走行中・
  // 一時停止中にも出す。
  const offRouteStopped = qualityView.level === 'off_route'
    && (stateName === 'RUN' || stateName === 'PAUSE')
  const showQuality = offRouteStopped || (qualityView.visible
    && (stateName === 'LOCALIZE' || stateName === 'READY'))
  const noMap = noMapRoute(routeStatus)
  const showNoMapGuide = noMap
    && (stateName === 'LOCALIZE' || stateName === 'READY')
  const showStuckNote = localizeStuck
    && qualityView.level !== 'searching'
    && qualityView.level !== 'failed'
    && qualityView.level !== 'off_route'
  const runGate = replayRunGate(stateName, routeStatus?.localize_quality, routeStatus)
  const atEndView = replayAtEndView(stateName, routeStatus)
  const directionNote = replayDirectionNote(stateName, routeStatus)
  const mapLoading = mapLoadingVisible(
    stateName, routeStatus?.localize_quality, routeMap != null)
  // 地図の読み込み中（地図がまだ届いていない）。探索中（searching）とは別に、札は「読み込み中」・
  // ① は経路の名前・「地図全体から探す」は押せない（モックアップの loading）
  const loadingOnly = mapLoading && routeStatus?.localize_quality !== 'searching'

  useEffect(() => {
    if (stateName !== 'LOCALIZE') { setLocalizeStuck(false); return undefined }
    setLocalizeStuck(false)
    const t = setTimeout(() => setLocalizeStuck(true), LOCALIZE_TIMEOUT_MS)
    return () => clearTimeout(t)
  }, [stateName, localizeSeq])

  // D130・§4.0: 右列の手動以外の操作（停止・再生・向き・探し直し・経路の選び直し）を
  // 押したら W-6 を閉じる（S21Test の fire() と同じ）。速度の段・自動ブレーキ・地図では閉じない。
  function fire(trigger, arg) {
    jogPanel.close()
    return sendTrigger(trigger, arg)
  }

  async function handleFinish() {
    try {
      const res = await sendTrigger('ui.finish')
      if (res?.accepted && onFinish) onFinish()
    } catch {
      // rosbridge の一時的な失敗。留まる（安全側）
    }
  }

  async function handleProceed() {
    if (!selected) return
    setEditMsg(null)
    const res = await fire('ui.route_select', { id: selected.id })
    if (res?.accepted && stateName === 'LOCALIZE') {
      setReselecting(false)
      setLocalizeSeq((n) => n + 1)
    }
  }

  function pick(id) {
    setSelectedId(id)
    setEditMsg(null)
  }

  // D130: 向きの切り替え。画面の選択は機体の値（/route/status）が変わるまで動かさない。
  async function handleDirection(toStart) {
    jogPanel.close()
    if (toStart === routeStatus?.reverse) return
    try {
      await sendTrigger('ui.replay_direction', { reverse: toStart })
    } catch {
      // rosbridge の一時的な失敗。留まる（安全側）
    }
  }

  // D158: 選んだ経路の削除（1 回押し）。機体は戻せる所へ移すだけで、一覧（/route/catalog）から消える。
  // #47: 選んだのがいま開いている経路で一時停止中なら、先に ui.route_close を
  // 送って ROUTE_SEL になるのを見てから（上限 3 秒。来なければ失敗）削除する。
  // 別の経路の削除では再生を終えない。
  async function deleteSelected(id) {
    const closeFirst = shouldCloseOpenRoute(
      id, routeStatusRef.current?.current?.id ?? null, stateNameRef.current)
    if (!closeFirst) return deleteRoute(id)
    const closeRes = await sendTrigger('ui.route_close')
    if (!closeRes?.accepted || !await waitForRouteSel(() => stateNameRef.current)) return null
    // 閉じた直後は、機体側が新しい状態を受け取る前に削除が届いて「使われています」と
    // 断られることがある。そのときだけ短い間隔で呼び直す（合計 2 秒以内）。
    return deleteWithInUseRetry(deleteRoute, id)
  }

  // 削除と元に戻すは 1 つずつ。処理の間は、一覧の操作のボタンを押せない。
  async function oneAtATime(call, failedText, onDone) {
    if (editingRef.current) return
    editingRef.current = true
    setEditing(true)
    setEditMsg(null)
    try {
      const res = await call().catch(() => null)
      if (res?.success) onDone(res)
      else setEditMsg(failedText(res?.message))
    } finally {
      editingRef.current = false
      setEditing(false)
    }
  }

  function handleDelete() {
    if (!selected) return
    const { id } = selected
    // 消したら何も選ばない。待つ間に選び直していたら、その選択は残す
    oneAtATime(() => deleteSelected(id), S14_DELETE_FAILED,
      () => setSelectedId((cur) => (cur === id ? null : cur)))
  }

  // 戻すのは、画面が「戻す」と見せている経路（違えば機体が断る）。一覧に戻ったら選んだ状態になる
  function handleUndo() {
    if (!undoRoute) return
    const { id } = undoRoute
    oneAtATime(() => restoreRoute(id), S14_UNDO_FAILED, (res) => {
      const back = res.id || id
      setSelectedId(back)
      setRestoredId(back)
    })
  }

  async function handleGlobalLocalize() {
    try {
      await fire('ui.localize_global')
    } catch {
      // rosbridge の一時的な失敗。留まる（安全側）
    }
  }

  // 地図の上で重ねるもの：経路・始点・終点・機体・スキャン（§3.7・§6.1）。
  const robotPose = routePose ?? odomPose
  const scanPoints = useScanOnMap(scan, robotPose)
  const previewPts = Array.isArray(routePreview) ? routePreview : []
  // preview は進む順なので、始点へ向かう間は末尾が始点。
  const toStart = routeStatus?.reverse === true
  const firstPt = previewPts[0]
  const lastPt = previewPts[previewPts.length - 1]
  const routeEnds = previewPts.length > 0 ? {
    start: { x: (toStart ? lastPt : firstPt).x, y: (toStart ? lastPt : firstPt).y },
    end: { x: (toStart ? firstPt : lastPt).x, y: (toStart ? firstPt : lastPt).y },
    keepEnd: toStart,
    startLabel: S14_START_LABEL,
    endLabel: S14_END,
  } : null

  // D139: 右列 ① は向かう端と残り。残りは機体が経路に沿って数えた値だけを出す
  // （負・未受信・古い機体では数字を作らない）。ずれは地図の左上に出し続ける。
  const driving = stateName === 'RUN' || stateName === 'PAUSE'
  const arrived = routeStatus?.arrived === true
  const headingLabel = routeStatus?.direction_decided === true
    && typeof routeStatus?.reverse === 'boolean'
    ? (routeStatus.reverse ? S14_DIR_TO_START : S14_DIR_TO_END) : null
  const remainM = routeStatus?.remaining_m
  const showRemain = typeof remainM === 'number' && Number.isFinite(remainM) && remainM >= 0
  const xtrackText = routeStatus?.cross_track_m != null && routeStatus?.cross_track_max_m != null
    ? S14_XTRACK_VALUE(routeStatus.cross_track_m, routeStatus.cross_track_max_m)
    : S14_XTRACK_EMPTY

  // D130: 着くと向きは反対に切り替わるので、着いた端の語は機体の arrived_end で決める。
  const arrivedLabel = routeStatus?.arrived_end === 'start' ? S14_START_LABEL : S14_END
  // ヘッダの札（§3.7）: 端まで走り切った一時停止はその端の名前、地図の読み込み中は「読み込み中」。
  // 機体の状態の名前（PAUSE・LOCALIZE）だけでは分からないので画面が差し替える（shell/headerChip.js）
  useHeaderChip(stateName === 'PAUSE' && arrived ? arrivedLabel
    : (loadingOnly ? S14_LOADING_CHIP : null))
  const currentRouteSrc = routeStatus?.current
    ?? selected
    ?? routes.find((r) => r.id === routeStatus?.current?.id)
    ?? null
  const currentRouteName = currentRouteSrc
    ? routeDisplayName({
        id: currentRouteSrc.id ?? routes.find((r) => r.id === currentRouteSrc.id)?.id,
        name: currentRouteSrc.name ?? routes.find((r) => r.id === currentRouteSrc.id)?.name,
      })
    : null

  const mapEl = (
    <div className="mapWrap" data-testid="s14-map-wrap">
      <OnsiteMap
        mapData={routeMap}
        pins={[]}
        robotPose={robotPose}
        plannedPath={previewPts}
        scanPoints={scanPoints}
        routeEnds={routeEnds}
        routeArrows={routeStatus?.direction_decided === true}
        extentPoints={previewPts}
        mapKey={routeStatus?.current?.id ?? ''}
        fitKey={`${previewPts.length}:${previewPts[0]?.x}:${previewPts[0]?.y}`}
        ariaLabel={S20_MAP_ARIA}
        noPoseLabel={S20_MAP_NO_POSE}
        robotLabel={S20_MAP_ROBOT}
        testId="s14"
      />
      <LoadingNote
        active={mapLoading}
        stage={openStage}
        localizeQuality={routeStatus?.localize_quality}
        stale={stale}
        testId="s14-map-overlay"
        variant="map-overlay"
      />
      {!selecting && (driving || atEndView.atEnd || directionNote) && (
        /* 左上のずれと中央の帯は同じ縦の並びに置く（重ならない）。 */
        <div className="s14-map-top">
          {driving && (
            <div className="s14-xtrack" data-testid="s14-xtrack">
              {`${S14_XTRACK_TITLE} ${xtrackText}`}
            </div>
          )}
          {(atEndView.atEnd || directionNote) && (
            <div className="s14-atend-band" role="alert">
              {atEndView.atEnd && <div data-testid="s14-at-end">{atEndView.text}</div>}
              {directionNote && <div data-testid="s14-dir-note">{directionNote}</div>}
            </div>
          )}
        </div>
      )}
      {selecting && (
        <div className="card s14-select-card" data-mc="entry-card" data-testid="s14-select-card">
          {empty ? (
            <div className="s14-list-empty" data-testid="s14-empty">{S14_EMPTY}</div>
          ) : (
            /* D120: 経路の一覧だけをスクロールする。進む・削除・元に戻すは動かない。 */
            <div ref={listRef} className="s14-list" role="radiogroup" aria-label={S14_SELECT_TITLE} data-mc="entry-list" data-testid="s14-route-list">
              {sortRoutes(routes).map((r) => (
                <div
                  key={r.id}
                  role="radio"
                  aria-checked={selected === r}
                  tabIndex={0}
                  className={`rr${selected === r ? ' on' : ''}`}
                  data-testid={`s14-select-${r.id}`}
                  onClick={() => pick(r.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      pick(r.id)
                    }
                  }}
                >
                  <RouteRow route={r} />
                </div>
              ))}
            </div>
          )}
          <RoutePane
            route={selected}
            preview={selectedPreview}
            emptyText={empty ? null : S14_PROCEED_NO_SELECT}
          />
          <div className="s14-del" data-mc="entry-fixed">
            <HelpTip helpKey="s14-delete">
              <button
                type="button"
                className="btn"
                data-testid="s14-delete"
                disabled={disabledAll || !selected || editing}
                onClick={handleDelete}
              >
                {S14_DELETE}
              </button>
            </HelpTip>
            {undoRoute && (
              <>
                <span className="s14-deleted" role="status" data-testid="s14-deleted">
                  <span>{S14_DELETED_NAME(routeDisplayName(undoRoute))}</span>
                  {S14_DELETED}
                </span>
                <HelpTip helpKey="s14-undo">
                  <button
                    type="button"
                    className="btn"
                    data-testid="s14-undo"
                    disabled={disabledAll || editing}
                    onClick={handleUndo}
                  >
                    {S14_UNDO}
                  </button>
                </HelpTip>
              </>
            )}
            {/* 失敗の理由。ボタンのすぐ上に重ね、ボタンも一覧も動かさない。次の操作か、押すと消える */}
            {editMsg && (
              <div className="note" role="alert" data-testid="s14-delete-msg" onClick={() => setEditMsg(null)}>{editMsg}</div>
            )}
          </div>
          <HelpTip helpKey="s14-proceed">
            <ReasonButton
              className="s14-proceed"
              data-testid="s14-proceed"
              disabled={disabledAll || !selected || editing}
              reason={disabledAll || editing ? null
                : (empty ? S14_PROCEED_NO_ROUTE : (!selected ? S14_PROCEED_NO_SELECT : null))}
              reasonTestId="s14-proceed-reason"
              onClick={handleProceed}
            >
              {S14_PROCEED}
            </ReasonButton>
          </HelpTip>
        </div>
      )}
    </div>
  )

  const opbar = (
    <div className="top-actions">
      <HelpTip helpKey="finish">
        <button
          type="button"
          className="btn exit"
          data-testid="s14-finish"
          disabled={disabledAll}
          onClick={handleFinish}
        >
          {/* D28: 印はメインメニューの区分だけ。終了は語だけ（モックアップ .b.exit） */}
          <span>{OP_LABELS.finish}</span>
        </button>
      </HelpTip>
    </div>
  )

  const where = (
    <div className="s14-where" data-testid="s14-where">
      {loadingOnly && currentRouteName && (
        <span data-testid="s14-loading-route">{currentRouteName}</span>
      )}
      {showQuality && (
        <span className="mkline">
          <ResultMark result={QUALITY_MARK[qualityView.level]} testId="s14-quality-mark" />
          <span data-testid="s14-localize-quality" title={qualityText ?? undefined}>
            {localizeQualityLabel(qualityView.level)}
            {qualityText !== localizeQualityLabel(qualityView.level) && (
              <span className="s14-guide">{`　${qualityText}`}</span>
            )}
          </span>
        </span>
      )}
      {showNoMapGuide && (
        <span className="note warn" role="alert" data-testid="s14-no-map">
          {S14_NO_MAP_GUIDE}
        </span>
      )}
      {showStuckNote && (
        <span className="note" data-testid="s14-localize-stuck">{S14_POSE_LOCALIZE_TIMEOUT}</span>
      )}
      {!offRouteStopped && headingLabel
        && (stateName === 'RUN' || (stateName === 'PAUSE' && !arrived)) && (
        <>
          <span data-testid="s14-heading">{headingLabel}</span>
          {showRemain && <b data-testid="s14-remain">{S21_WHERE_REMAIN(remainM)}</b>}
        </>
      )}
      {stateName === 'PAUSE' && arrived && (
        <span data-testid="s14-ended">
          <span>{currentRouteName ?? ''}</span>
          <b>{arrivedLabel}</b>
        </span>
      )}
      {stateName === 'PAUSE' && arrived && (
        <span className="s14-guide" data-testid="s14-pause-guide">{S14_POSE_PAUSE}</span>
      )}
      {stateName === 'PAUSE' && !arrived && (
        <span className="s14-guide" data-testid="s14-pause-guide">{S14_POSE_PAUSE_RESUMABLE}</span>
      )}
    </div>
  )

  // 終点まで走り切った一時停止は続きが無いので「再開する」ではない（モックアップの end。§3.7）
  const runLabel = stateName === 'PAUSE' && !arrived ? TOGGLE_RESUME : TOGGLE_REPLAY
  const stopEnabled = !disabledAll && stateName === 'RUN'
  // D130: 着いたあとも反対向きが選ばれていれば再生できる（押せないのは向かう先の端にいるときだけ）
  const runEnabled = !disabledAll && !selecting && !atEndView.atEnd && !mapLost
    && (stateName === 'READY' || stateName === 'PAUSE') && runGate.enabled
  // 向かう先の端にいる理由は地図の上の帯で示す。吹き出しを出すとトグルが高くなって
  // 下の列が動くので、ここでは出さない。
  const runDenyReason = selecting
    ? S14_SELECT_REASON
    : (mapLost ? reasonLabel('replay_map_lost')
      : (stateName === 'LOCALIZE' && !runGate.enabled ? runGate.reason : null))
  const toggle = (
    <StopRunToggle
      stopLabel="停止する"
      runLabel={runLabel}
      stopEnabled={stopEnabled}
      runEnabled={runEnabled}
      runDenyReason={runDenyReason}
      onStop={() => fire('ui.stop')}
      onRun={() => fire('ui.run')}
    />
  )

  const globalDisabled = disabledAll || mapLost || stateName !== 'LOCALIZE'
    || qualityView.level === 'searching' || noMap || loadingOnly
  const globalReason = mapLost ? reasonLabel('replay_map_lost')
    : (stateName !== 'LOCALIZE'
      ? S14_GLOBAL_REASON
      : (noMap ? S14_NO_MAP_GUIDE
        : (qualityView.level === 'searching' ? S14_QUALITY_SEARCHING : (loadingOnly ? S14_MAP_LOADING : null))))
  // D130: 進む向き。選択は機体の値を映す（決まるまではどちらも選ばない）。
  const dirDecided = routeStatus?.direction_decided === true
    && typeof routeStatus?.reverse === 'boolean' && !selecting
  const dirReason = mapLost ? S14_DIR_REASON_MAP_LOST : stateName === 'RUN' ? S14_DIR_REASON_RUN
    : (stateName === 'LOCALIZE' ? S14_DIR_REASON_SEARCHING
      : (!dirDecided || (stateName !== 'READY' && stateName !== 'PAUSE')
        ? S14_DIR_REASON_UNDECIDED : null))
  const dirDisabled = disabledAll || dirReason != null
  const directionButton = (value, label, testId) => {
    const on = dirDecided && routeStatus.reverse === value
    return (
      <button
        type="button"
        className={`seg${on ? ' on' : ''}`}
        data-testid={testId}
        aria-pressed={on}
        disabled={dirDisabled}
        onClick={() => handleDirection(value)}
      >
        {label}
      </button>
    )
  }
  const ops = (
    <>
      <HelpTip helpKey="s14-global">
        <ReasonButton
          className="wide"
          data-testid="s14-localize-global"
          disabled={globalDisabled}
          reason={globalReason}
          reasonTestId="s14-global-reason"
          onClick={handleGlobalLocalize}
        >
          <span>{S14_GLOBAL_BUTTON}</span>
        </ReasonButton>
      </HelpTip>
      <div className="s14-dir" role="group" aria-label={S14_DIR_TITLE} data-testid="s14-dir">
        <div className="s14-dir-label">
          <span>{S14_DIR_TITLE}</span>
          {dirReason && <small data-testid="s14-dir-reason">{dirReason}</small>}
        </div>
        <HelpTip helpKey="s14-dir">
          <div className="mseg">
            {directionButton(true, S14_DIR_TO_START, 's14-dir-start')}
            {directionButton(false, S14_DIR_TO_END, 's14-dir-end')}
          </div>
        </HelpTip>
      </div>
      <HelpTip helpKey="s14-speed">
        <ReplaySpeedControl
          value={speedRatio}
          onSelect={setSpeedRatio}
          disabled={disabledAll}
        />
      </HelpTip>
      <HelpTip helpKey="s14-reselect">
        <ReasonButton
          // 次に押す所（§3.7）。ゆっくりした明滅は theme.css の決まり（動きを減らす設定では止まる）
          className={`wide${mapLost && canReselect && !reselecting ? ' blink-slow' : ''}`}
          data-testid="s14-reselect"
          disabled={disabledAll || !canReselect || reselecting}
          reason={!canReselect ? S14_RESELECT_REASON : null}
          reasonTestId="s14-reselect-reason"
          onClick={() => { jogPanel.close(); setReselecting(true) }}
        >
          <span>{S14_RESELECT}</span>
        </ReasonButton>
      </HelpTip>
    </>
  )

  const jog = (
    <HelpTip helpKey="manual">
      <ReasonButton
        className="manual"
        data-testid="s14-manual"
        disabled={disabledAll}
        onClick={() => jogPanel.open()}
      >
        <span>{OP_LABELS.manual}</span>
      </ReasonButton>
    </HelpTip>
  )

  return (
    <>
      <RunLayout id="s14" opbar={opbar} main={mapEl} where={where} toggle={toggle} ops={ops} jog={jog} under={<AutoBrakeDevCard prefix="s14" />} />
    </>
  )
}
