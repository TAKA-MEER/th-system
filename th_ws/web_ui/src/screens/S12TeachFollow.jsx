// screens/S12TeachFollow.jsx — S-12, 教示（追従）(Spec-webui.md §3.4・§3.6)。
//
// 型「走らせる」（RunLayout）。主表示＝対象選択レーダー＋作成中の地図と
// 経路（OnsiteMap 小さく。押すと大小を入れ替え。入口は中央のカード）。
// 右列 ① 記録の量 ② 停止│走行 ③ 向く・保存 ④ スティック常設。
// 記録中の札はヘッダ（記録中。中立の札＋丸の印。STATE_NAMES の REC）。
//
// FSM（th_state/config/transitions.yaml）:
//   TEACH_FOLLOW: ROUTE_SEL --ui.route_select--> REC、REC --ui.stop--> PAUSE
//           PAUSE --ui.run--> REC、REC/PAUSE --ui.save--> SAVING（書き出し中）--> SAVED
//           （書き出しに失敗したら PAUSE へ戻る。SM-3.1.2-151・-152）
//           SAVED からの ui.run／スティックは拒否（記録の確定）
// 対象提示（DF-D-6）：記録開始前に対象をレーダーで提示する（機体は動かさない）。
import { useState } from 'react'
import { useSystemState } from '../ros/useSystemState.js'
import { useTrigger } from '../ros/useTrigger.js'
import { usePersonTargets } from '../ros/usePersonTargets.js'
import { useTrackerBooting } from '../ros/useTrackerBooting.js'
import { useRadarSelect } from '../ros/useRadarSelect.js'
import { useFollowPath } from '../ros/useFollowPath.js'
import { useRouteStatus } from '../ros/useRouteStatus.js'
import { useRouteCatalog } from '../ros/useRouteCatalog.js'
import { useRoutePreview } from '../ros/useRoutePreview.js'
import { useOdomPose } from '../ros/useOdomPose.js'
import { useRouteMap } from '../ros/useRouteMap.js'
import { RunLayout } from '../shell/Layouts.jsx'
import FollowRadar from '../parts/FollowRadar.jsx'
import StopRunToggle from '../parts/StopRunToggle.jsx'
import ReasonButton from '../parts/ReasonButton.jsx'
import OnsiteMap from '../parts/OnsiteMap.jsx'
import HelpTip from '../parts/HelpTip.jsx'
import RouteEntryCard from '../parts/RouteEntryCard.jsx'
import JogConsole from '../parts/JogConsole.jsx'
import { JOG_HEADING } from '../i18n/screens.js'
import { reasonLabel } from '../i18n/reasons.js'
import { mapSaveWarningVisible } from './routeMapWarning.js'
import { recordStart } from './recordStart.js'
import { S13_SAVED, S13_SAVE_FAILED, S13_MAP_SAVE_WARNING } from '../i18n/screens.js'
import {
  S12_MAP_CAPTION, S12_MAP_SWAP, S12_RUN_DENY_ROUTE, S12_REC_M, S12_REC_TIME, S12_REC_LABEL,
  S10_RUN_DENY_TARGET, S10_FACE_DENY_RUNNING, S10_FACE_DENY_FACED, S12_SAVE_DENY_EMPTY, S12_SAVE_DENY_SAVED, S12_SAVE_DENY_SAVING, S12_SAVING,
  S10_NO_TARGET, S10_RADAR_CAP,
} from '../i18n/screens.js'
import { OP_LABELS, TOGGLE_RESUME, TOGGLE_RUN } from '../i18n/states.js'
import './follow.css'
import './drive.css'

const TEACH_SAVED_FINALIZED = 'teach_saved_finalized'
// 保存の書き出し中に拒否された（T-TEACH-16）。保存済みの拒否と同じ場所に出す。
const TEACH_SAVING = 'teach_saving'

export default function S12TeachFollow({ onFinish }) {
  const { ros, state, stale } = useSystemState()
  const sendTrigger = useTrigger()
  const personTargets = usePersonTargets(ros)
  // 「起動中…」は人検出を入にしてから最初の検出が届くまでだけ（Spec-webui §3.5）。
  const booting = useTrackerBooting(state?.tracker_enabled, personTargets)
  // 追従系レーダーの、たどる経路（/follow/path）
  const followPath = useFollowPath(ros)
  const [stickHeld, setStickHeld] = useState(false)
  const routeStatus = useRouteStatus(ros)
  const routes = useRouteCatalog(ros)
  const routePreview = useRoutePreview(ros)
  const odomPose = useOdomPose(ros)
  const routeMap = useRouteMap(ros, { clearOnRestart: true })
  const disabledAll = stale || state?.mode == null

  const stateName = state?.state ?? null
  const [name, setName] = useState('')
  const [mapLarge, setMapLarge] = useState(false)

  const paused = stateName === 'PAUSE'
  // WP-TRANSIT-04: CONFIRM_PAUSE は PAUSE と同じ見せ方（「再開する」・保存・停止）。
  const pausedLike = paused || stateName === 'CONFIRM_PAUSE'
  const savedState = stateName === 'SAVED'
  // 保存の書き出し中（SM-3.1.2-016）。SAVING_EXIT は W-4 が前面に出るので主表示は出さない。
  const savingState = stateName === 'SAVING'
  const selecting = stateName === 'ROUTE_SEL'
  // CONFIRM の間も入口のカードを出す（ROUTE_SEL と同じ）。
  const confirming = stateName === 'CONFIRM'
  const entryVisible = selecting || confirming

  const candidates = personTargets?.candidates ?? []
  const selectedIndex = personTargets?.selected_index ?? -1
  const hasTarget = (candidates[selectedIndex] ?? null) != null

  // 機体が対象の選び直しを受ける状態（transitions.yaml の T-TEACH の select_target）
  const radarSelect = useRadarSelect({
    targets: personTargets, sendTrigger,
    selectable: state?.mode === 'TEACH_FOLLOW' && (entryVisible || pausedLike),
  })

  async function handleFinish() {
    try {
      const res = await sendTrigger('ui.finish')
      if (res?.accepted && onFinish) onFinish()
    } catch {
      // rosbridge の一時的な失敗。留まる（安全側）
    }
  }

  function newRouteId() {
    const trimmed = name.replace(/[\\/]/g, '_').trim()
    return trimmed || 'route_' + Date.now()
  }
  async function handleNewStart() {
    await sendTrigger('ui.route_select', { new: true, id: newRouteId() })
  }
  async function handleReselect(id) {
    await sendTrigger('ui.route_select', { id })
  }
  const newIdPreview = newRouteId()
  const newCollides = routes.some((r) => r.id === newIdPreview)

  const st = routeStatus
  const saved = st?.saved === true
  const mapSaveWarning = mapSaveWarningVisible(st)
  const rejectKey = state?.last_reject_reason ?? ''

  const entry = entryVisible ? (
    <RouteEntryCard
      prefix="s12"
      routes={routes}
      name={name}
      onNameChange={setName}
      newCollides={newCollides}
      onNew={handleNewStart}
      onReselect={handleReselect}
      disabled={disabledAll}
      denyReason={!hasTarget ? S10_RUN_DENY_TARGET : null}
    />
  ) : null

  const mapPanel = (
    <div className={`s12-map ${mapLarge ? 'large' : 'small'}`}>
      <div className="mapWrap">
        <OnsiteMap
          mapData={routeMap}
          pins={[]}
          robotPose={odomPose}
          plannedPath={routePreview ?? []}
          routeEnds={recordStart(routePreview, routeStatus)}
          destRing={false}
          extentPoints={routePreview}
          mapKey={routeStatus?.current?.id ?? ''}
          testId="s12-map"
          toolsStyle={mapLarge ? undefined : { display: 'none' }}
        />
      </div>
      <HelpTip helpKey="s12-map" flat>
      <button
        type="button"
        className="btn sm s12-map-swap"
        data-testid="s12-map-swap"
        aria-label={S12_MAP_SWAP}
        onClick={() => setMapLarge((v) => !v)}
      >
        <span>{S12_MAP_CAPTION}</span>
      </button>
      </HelpTip>
    </div>
  )

  return (
    <div id="s12" className="screen">
      <RunLayout
        opbar={(
          <HelpTip helpKey="finish">
            <button
              type="button"
              className="btn exit"
              data-testid="s12-finish"
              disabled={disabledAll}
              onClick={handleFinish}
            >
              <span>{OP_LABELS.finish}</span>
            </button>
          </HelpTip>
        )}
        main={(
          <div className="s12-main">
            <div className={`s12-radar ${mapLarge ? 'small' : 'large'}`}>
              {/* モックアップの .radar.big.full（S-10 と同じ） */}
              <div className="radar-full">
                <span className="cap">
                  {radarSelect.alert
                    ? <b className="warn" role="alert" data-testid="s12-select-failed">{radarSelect.alert}</b>
                    : hasTarget
                    ? S10_RADAR_CAP(selectedIndex + 1, typeof personTargets?.confidence === 'number' ? Math.round(personTargets.confidence * 100) : null)
                    : <b className="warn">{S10_NO_TARGET}</b>}
                </span>
                <FollowRadar
                  ros={ros}
                  touched={stickHeld && !stale}
                  candidates={candidates}
                  selectedIndex={selectedIndex}
                  booting={booting}
                  onSelect={radarSelect.select}
                  pad={30}
                  storageKey="s12"
                  pathPoints={followPath}
                />
              </div>
            </div>
            {/* モックアップでは入口では小地図を出さない。地図は経路選択で作り直すため。 */}
            {!entryVisible && mapPanel}
            {/* 保存の結果・拒否の理由は主表示の上端の中央に重ねる（右列 ① は記録の量だけ） */}
            {(savingState || savedState || (rejectKey === TEACH_SAVED_FINALIZED || rejectKey === TEACH_SAVING)) && (
              <div className="drv-notes">
                {savingState && (
                  <span className="note" data-testid="s12-saving">{S12_SAVING}</span>
                )}
                {savedState && (saved
                  ? <span className="note" data-testid="s12-saved">{S13_SAVED}</span>
                  : <span className="note warn" data-testid="s12-save-failed">{S13_SAVE_FAILED}</span>)}
                {savedState && mapSaveWarning && (
                  <span className="note warn" role="alert" data-testid="s12-map-save-failed">{S13_MAP_SAVE_WARNING}</span>
                )}
                {(rejectKey === TEACH_SAVED_FINALIZED || rejectKey === TEACH_SAVING) && (
                  <span className="note" data-testid="s12-reject-reason">{reasonLabel(rejectKey)}</span>
                )}
              </div>
            )}
            {entry}
          </div>
        )}
        where={entryVisible ? null : (
          <span className="drv-rec" data-testid="s12-record-amount">
            {/* 記録の量は距離と時間を 1 行で（「12.4 m　1:32」。点数・開始時の向きは出さない） */}
            <span>{S12_REC_LABEL}</span>
            <b data-testid="s12-record-amount-value">
              {st?.recorded_m != null ? S12_REC_M(st.recorded_m) + '　' + (st?.elapsed_sec != null ? S12_REC_TIME(st.elapsed_sec) : '--') : '--'}
            </b>
          </span>
        )}
        toggle={(
          <StopRunToggle
            testId="s12-stop-run"
            runLabel={pausedLike ? TOGGLE_RESUME : TOGGLE_RUN}
            stopEnabled={!disabledAll && (stateName === 'REC' || confirming || stateName === 'CONFIRM_PAUSE')}
            runEnabled={!disabledAll && pausedLike && hasTarget}
            runDenyReason={savingState ? S12_SAVE_DENY_SAVING : (entryVisible ? S12_RUN_DENY_ROUTE : (pausedLike && !hasTarget ? S10_RUN_DENY_TARGET : null))}
            onStop={() => sendTrigger('ui.stop')}
            onRun={() => sendTrigger('ui.run')}
          />
        )}
        ops={(
          <div className="row s12-ops">
            <HelpTip helpKey="look">
              <ReasonButton
                className="look wide"
                data-testid="s12-face"
                disabled={disabledAll || !(hasTarget && (selecting || paused))}
                reason={
                  savingState
                    ? S12_SAVE_DENY_SAVING
                    : stateName === 'REC'
                    ? S10_FACE_DENY_RUNNING
                    : (confirming || stateName === 'CONFIRM_PAUSE')
                    ? S10_FACE_DENY_FACED
                    : (!hasTarget ? S10_RUN_DENY_TARGET : null)
                }
                reasonTestId="s12-face-reason"
                onClick={() => sendTrigger('ui.confirm')}
              >
                <span>向く</span>
              </ReasonButton>
            </HelpTip>
            <HelpTip helpKey="teach-save">
              <ReasonButton
                className="btn save wide"
                data-testid="s12-save"
                disabled={disabledAll || !(stateName === 'REC' || pausedLike)}
                reason={savingState ? S12_SAVE_DENY_SAVING : (savedState ? S12_SAVE_DENY_SAVED : (entryVisible ? S12_SAVE_DENY_EMPTY : null))}
                reasonTestId="s12-save-reason"
                onClick={() => sendTrigger('ui.save')}
              >
                <span>{OP_LABELS.save}</span>
              </ReasonButton>
            </HelpTip>
          </div>
        )}
        jog={(
          <>
            <h3>{JOG_HEADING}</h3>
            <JogConsole ros={ros} disabled={stale} keyboard onHeldChange={setStickHeld} />
          </>
        )}
      />
    </div>
  )
}
