// screens/S10Follow.jsx — S-10, 追従走行 (Spec-webui.md §3.4・§3.5)。
//
// 型「走らせる」（RunLayout）。主表示＝対象選択レーダー（FollowRadar。
// 候補を押して選ぶ・選択中は反転・軌跡）。右列 ① 対象までの距離
// ② 停止│走行（StopRunToggle）③ 向く（薄い緑の別ボタン。ui.confirm）
// ④ スティック常設（JogConsole。触れたらジョグ介入で一時停止）。
// 左上＝終了だけ（人検出は追従系では自動なので切り替えを置かない。
// 自動ブレーキは on_locked で切り替えなし）。タブは使わない。
//
// FSM（th_state/config/transitions.yaml）:
//   FOLLOW: SELECT --ui.select_target{index}--> SELECT（対象確定）
//           SELECT --ui.confirm--> CONFIRM（対象の方を向く。移動しない）
//           CONFIRM --ui.run--> RUN、RUN --ui.stop--> PAUSE
//           PAUSE --ui.run--> RUN、RUN --(evt.target_lost)--> SELECT
import { useState } from 'react'
import { useSystemState } from '../ros/useSystemState.js'
import { useTrigger } from '../ros/useTrigger.js'
import { usePersonTargets } from '../ros/usePersonTargets.js'
import { useTrackerBooting } from '../ros/useTrackerBooting.js'
import { useRadarSelect } from '../ros/useRadarSelect.js'
import { useFollowPath } from '../ros/useFollowPath.js'
import { RunLayout } from '../shell/Layouts.jsx'
import FollowRadar from '../parts/FollowRadar.jsx'
import StopRunToggle from '../parts/StopRunToggle.jsx'
import ReasonButton from '../parts/ReasonButton.jsx'
import HelpTip from '../parts/HelpTip.jsx'
import JogConsole from '../parts/JogConsole.jsx'
import { JOG_HEADING } from '../i18n/screens.js'
import {
  S10_DISTANCE_LABEL, S10_NO_TARGET, S10_DIST, S10_RADAR_CAP,
  S10_RUN_DENY_TARGET, S10_RUN_DENY_FACE,
  S10_FACE_DENY_RUNNING, S10_FACE_DENY_FACED, S10_FACE_DENY_STOPPED,
} from '../i18n/screens.js'
import { OP_LABELS, TOGGLE_RESUME, TOGGLE_RUN } from '../i18n/states.js'
import './follow.css'
import './drive.css'

export default function S10Follow({ onFinish }) {
  const { ros, state, stale } = useSystemState()
  const sendTrigger = useTrigger()
  const personTargets = usePersonTargets(ros)
  // 「起動中…」は人検出を入にしてから最初の検出が届くまでだけ（Spec-webui §3.5）。
  const booting = useTrackerBooting(state?.tracker_enabled, personTargets)
  // 追従系レーダーの、たどる経路（/follow/path）
  const followPath = useFollowPath(ros)
  const [stickHeld, setStickHeld] = useState(false)
  const disabledAll = stale || state?.mode == null

  const stateName = state?.state ?? null
  const candidates = personTargets?.candidates ?? []
  const selectedIndex = personTargets?.selected_index ?? -1
  const selected = candidates[selectedIndex] ?? null
  const hasTarget = selected != null

  const radarSelect = useRadarSelect({
    targets: personTargets, sendTrigger,
    selectable: state?.mode === 'FOLLOW' && stateName === 'SELECT',
  })

  // 対象までの距離（機体からの直線距離。候補は base_link 相対）。
  // 機体から届かない値は作らず、未選択なら「対象を選んでいません」。
  const dist = hasTarget
    ? Math.hypot(selected?.x ?? 0, selected?.y ?? 0)
    : null

  async function handleFinish() {
    try {
      const res = await sendTrigger('ui.finish')
      if (res?.accepted && onFinish) onFinish()
    } catch {
      // rosbridge の一時的な失敗。留まる（安全側）
    }
  }

  const stopEnabled = !disabledAll && stateName === 'RUN'
  const runEnabled = !disabledAll && (
    stateName === 'CONFIRM'
    || (stateName === 'PAUSE' && hasTarget)
  )
  const runLabel = stateName === 'PAUSE' ? TOGGLE_RESUME : TOGGLE_RUN
  // 一時停止中も対象が無ければ「再開する」は押せない（#48）。理由を出す。
  const runDenyReason = (stateName === 'SELECT' || stateName === 'PAUSE') && !hasTarget
    ? S10_RUN_DENY_TARGET
    : (stateName === 'SELECT' ? S10_RUN_DENY_FACE : null)

  const faceEnabled = !disabledAll && stateName === 'SELECT' && hasTarget
  const faceReason = stateName === 'RUN'
    ? S10_FACE_DENY_RUNNING
    : (stateName === 'CONFIRM'
      ? S10_FACE_DENY_FACED
      : (!hasTarget
        ? S10_RUN_DENY_TARGET
        : (stateName === 'PAUSE' ? S10_FACE_DENY_STOPPED : null)))

  return (
    <div id="s10" className="screen">
      <RunLayout
        opbar={(
          <HelpTip helpKey="finish">
            <button
              type="button"
              className="btn exit"
              data-testid="s10-finish"
              disabled={disabledAll}
              onClick={handleFinish}
            >
              <span>{OP_LABELS.finish}</span>
            </button>
          </HelpTip>
        )}
        main={(
          <div className="s10-main">
            {/* モックアップの .radar.big.full: 主表示の中に 12 px 空けた白い区画。左上に見出し */}
            <div className="radar-full">
              <span className="cap" data-testid="s10-radar-cap">
                {radarSelect.alert
                  ? <b className="warn" role="alert" data-testid="s10-select-failed">{radarSelect.alert}</b>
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
                storageKey="s10"
                pathPoints={followPath}
              />
            </div>
          </div>
        )}
        where={(
          <HelpTip helpKey="s10-distance">
            <span className="s10-where" data-testid="s10-distance">
              {dist != null && Number.isFinite(dist) ? (
                <>
                  <span>{S10_DISTANCE_LABEL}</span>
                  <b data-testid="s10-distance-value">{S10_DIST(dist)}</b>
                </>
              ) : (
                <span className="warn" data-testid="s10-no-target">{S10_NO_TARGET}</span>
              )}
            </span>
          </HelpTip>
        )}
        toggle={(
          <StopRunToggle
            testId="s10-stop-run"
            runLabel={runLabel}
            stopEnabled={stopEnabled}
            runEnabled={runEnabled}
            runDenyReason={runDenyReason}
            onStop={() => sendTrigger('ui.stop')}
            onRun={() => sendTrigger('ui.run')}
          />
        )}
        ops={(
          <HelpTip helpKey="look">
            <ReasonButton
              className={`look wide${faceEnabled ? ' blink-slow' : ''}`}
              data-testid="s10-face"
              disabled={disabledAll || !faceEnabled}
              reason={faceReason}
              reasonTestId="s10-face-reason"
              onClick={() => sendTrigger('ui.confirm')}
            >
              <span>向く</span>
            </ReasonButton>
          </HelpTip>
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
