// screens/S13TeachManual.jsx — S-13, 教示（手動）(Spec-webui.md §3.4・§3.6)。
//
// 型「走らせる」（RunLayout）。主表示＝作成中の地図と経路（OnsiteMap。機体を中心に
// 追う。入口は主表示の中央のカード）。右列 ① 記録の量 ②「停止する」だけ
// ③「保存」 ④ 速度のスライダ＋スティック＋速度の段。タブは使わない。
// 計器とガイド線は S-13 に入れない。終了で未保存があれば W-4（シェル側）。
//
// FSM: TEACH_MANUAL: ROUTE_SEL --ui.route_select--> REC、REC --ui.stop--> PAUSE、
// PAUSE --スティック--> REC、REC/PAUSE --ui.save--> SAVING --> SAVED、* --ui.finish--> IDLE
// （SAVING 中の終了は SAVING_EXIT で書き出しを待ってから IDLE。SM-3.1.2-153）
import { useState, useEffect } from 'react'
import { useSystemState } from '../ros/useSystemState.js'
import { useTrigger } from '../ros/useTrigger.js'
import { useRouteStatus } from '../ros/useRouteStatus.js'
import { useRouteCatalog } from '../ros/useRouteCatalog.js'
import { useRoutePreview } from '../ros/useRoutePreview.js'
import { useOdomPose } from '../ros/useOdomPose.js'
import { useRouteMap } from '../ros/useRouteMap.js'
import { canToggleAutoBrake, showApproachWarning, approachDistance, approachIsAround } from '../shell/autoBrake.js'
import { useLimiterStatus } from '../ros/useLimiterStatus.js'
import { RunLayout } from '../shell/Layouts.jsx'
import AutoBrakeLockToggle from '../parts/AutoBrakeLockToggle.jsx'
import ReasonButton from '../parts/ReasonButton.jsx'
import OnsiteMap from '../parts/OnsiteMap.jsx'
import HelpTip from '../parts/HelpTip.jsx'
import RouteEntryCard from '../parts/RouteEntryCard.jsx'
import JogConsole from '../parts/JogConsole.jsx'
import { JOG_HEADING, AB_CAP, STOPONE_DENY } from '../i18n/screens.js'
import { reasonLabel } from '../i18n/reasons.js'
import { mapSaveWarningVisible } from './routeMapWarning.js'
import attributes from '../generated/attributes.json'
import {
  S13_SAVED, S13_SAVE_FAILED, S13_MAP_SAVE_WARNING, S13_START_YAW_LABEL, S13_DEG,
  S12_REC_LABEL, S12_REC_M, S12_REC_TIME, S12_SAVE_DENY_EMPTY, S12_SAVE_DENY_SAVED, S12_SAVE_DENY_SAVING, S12_SAVING,
  S11_APPROACH_WARN, S11_APPROACH_WARN_AROUND,
} from '../i18n/screens.js'
import { OP_LABELS } from '../i18n/states.js'
import './manualRun.css'
import './drive.css'

function useAutoBrake(state) {
  const autoBrakeDefault = attributes?.TEACH_MANUAL?.auto_brake_default === 'on'
  const [local, setLocal] = useState(null)
  if (state?.auto_brake != null) return [!!state.auto_brake, setLocal]
  const value = local ?? autoBrakeDefault
  return [value, setLocal]
}

const TEACH_SAVED_FINALIZED = 'teach_saved_finalized'
// 保存の書き出し中に拒否された（T-TEACH-16）。保存済みの拒否と同じ場所に出す。
const TEACH_SAVING = 'teach_saving'

export default function S13TeachManual({ onFinish }) {
  const { ros, state, stale } = useSystemState()
  const sendTrigger = useTrigger()
  const routeStatus = useRouteStatus(ros)
  const routes = useRouteCatalog(ros)
  const routePreview = useRoutePreview(ros)
  const odomPose = useOdomPose(ros)
  const routeMap = useRouteMap(ros, { clearOnRestart: true })
  const limiter = useLimiterStatus(ros)
  const disabledAll = stale || state?.mode == null

  const stateName = state?.state ?? null
  const modeName = state?.mode ?? null
  const isTeach = modeName === 'TEACH_MANUAL' || modeName === 'TEACH_FOLLOW'
  const [name, setName] = useState('')

  const recording = isTeach && stateName === 'REC'
  const paused = isTeach && stateName === 'PAUSE'
  const savedState = isTeach && stateName === 'SAVED'
  // 保存の書き出し中（SM-3.1.2-016）。SAVING_EXIT は W-4 が前面に出るので主表示は出さない。
  const savingState = isTeach && stateName === 'SAVING'
  const selecting = stateName === 'ROUTE_SEL'

  const [brake] = useAutoBrake(state)
  const canToggle = !disabledAll && canToggleAutoBrake(state, attributes, stale)
  const nearDist = approachDistance(limiter)
  const approachText = showApproachWarning(limiter, brake) && nearDist != null && Number.isFinite(nearDist)
    ? (approachIsAround(limiter) ? S11_APPROACH_WARN_AROUND(nearDist) : S11_APPROACH_WARN(nearDist))
    : null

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

  const entry = selecting ? (
    <RouteEntryCard
      prefix="s13"
      routes={routes}
      name={name}
      onNameChange={setName}
      newCollides={newCollides}
      onNew={handleNewStart}
      onReselect={handleReselect}
      disabled={disabledAll}
    />
  ) : null

  return (
    <div id="s13" className="screen">
      <RunLayout
        opbar={(
          <>
            <HelpTip helpKey="finish">
              <button
                type="button"
                className="btn exit"
                data-testid="s13-finish"
                disabled={disabledAll}
                onClick={handleFinish}
              >
                <span>{OP_LABELS.finish}</span>
              </button>
            </HelpTip>
            <span className="cap">{AB_CAP}</span>
            <HelpTip helpKey="brake">
              <AutoBrakeLockToggle brake={brake} canToggle={canToggle} prefix="s13" mode={state?.mode} stateName={stateName} />
            </HelpTip>
          </>
        )}
        main={(
          <div className="s13-main">
            <OnsiteMap
              mapData={routeMap}
              pins={[]}
              robotPose={odomPose}
              plannedPath={routePreview ?? []}
              testId="s13-map"
            />
            {/* 開始時の向き（必要なときだけ。§3.6）: 主表示の左下に小さく */}
            {!selecting && st?.start_yaw != null && st?.points > 0 && (
              <span className="drv-cap">{S13_START_YAW_LABEL} <b data-testid="s13-start-yaw">{S13_DEG((st.start_yaw * 180 / Math.PI).toFixed(0))}</b></span>
            )}
            {/* 近い障害物（モックアップの .nearlab）・保存の結果・拒否の理由: 主表示の上端の中央 */}
            {(approachText || savingState || savedState || (rejectKey === TEACH_SAVED_FINALIZED || rejectKey === TEACH_SAVING)) && (
              <div className="drv-notes">
                {approachText && <span className="nearlab" role="alert" data-testid="s13-approach-warning">{approachText}</span>}
                {savingState && (
                  <span className="note" data-testid="s13-saving">{S12_SAVING}</span>
                )}
                {savedState && (saved
                  ? <span className="note" data-testid="s13-saved">{S13_SAVED}</span>
                  : <span className="note warn" data-testid="s13-save-failed">{S13_SAVE_FAILED}</span>)}
                {savedState && mapSaveWarning && (
                  <span className="note warn" role="alert" data-testid="s13-map-save-failed">{S13_MAP_SAVE_WARNING}</span>
                )}
                {(rejectKey === TEACH_SAVED_FINALIZED || rejectKey === TEACH_SAVING) && (
                  <span className="note" data-testid="s13-reject-reason">{reasonLabel(rejectKey)}</span>
                )}
              </div>
            )}
            {entry}
          </div>
        )}
        where={selecting ? null : (
          <span className="drv-rec" data-testid="s13-record-amount">
            {/* 記録の量は距離と時間を 1 行で（S-12 と同じ。点数は出さない） */}
            <span>{S12_REC_LABEL}</span>
            <b data-testid="s13-record-amount-value">
              {st?.recorded_m != null ? S12_REC_M(st.recorded_m) + '　' + (st?.elapsed_sec != null ? S12_REC_TIME(st.elapsed_sec) : '--') : '--'}
            </b>
          </span>
        )}
        toggle={(
          // 「停止する」だけ（幅いっぱい・高さ 68。モックアップの .b.stopone）。走っている（REC）間だけ押せる。
          // 走行の契機はスティックだけ（Spec-webui §3.4）
          <div className="stopone-wrap" data-testid="s13-stop-run">
            <HelpTip helpKey="toggle">
              <ReasonButton
                className="stopone"
                data-testid="s13-stop-run-stop"
                disabled={disabledAll || stateName !== 'REC'}
                reason={STOPONE_DENY}
                reasonTestId="s13-stop-reason"
                onClick={() => sendTrigger('ui.stop')}
              >
                <span>停止する</span>
              </ReasonButton>
            </HelpTip>
          </div>
        )}
        ops={(
          <div className="row s13-ops">
            <HelpTip helpKey="save">
              <ReasonButton
                className="btn save wide"
                data-testid="s13-save"
                reason={savingState ? S12_SAVE_DENY_SAVING : (savedState ? S12_SAVE_DENY_SAVED : S12_SAVE_DENY_EMPTY)}
                reasonTestId="s13-save-reason"
                disabled={disabledAll || !(recording || paused)}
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
            <JogConsole ros={ros} disabled={stale} keyboard />
          </>
        )}
      />
    </div>
  )
}
