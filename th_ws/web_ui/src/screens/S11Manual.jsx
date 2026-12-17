// screens/S11Manual.jsx — S-11, 手動走行 (Spec-webui.md §3.4・§3.5)。
//
// 型「走らせる」（RunLayout）。主表示＝左に計器、右に機体のまわりの図。
// 左上＝終了＋自動ブレーキの切り替え（ロック付き）。右列 ① は空けて位置を保ち、
// ②「停止する」だけ（幅いっぱい。走行の契機はスティックだけ）、④ 速度のスライダ＋
// スティック＋速度の段。タブは使わない。古い操作カードは使わない。
import { useState } from 'react'
import { useSystemState } from '../ros/useSystemState.js'
import { useTrigger } from '../ros/useTrigger.js'
import { useLimiterStatus } from '../ros/useLimiterStatus.js'
import { useScan } from '../ros/useScan.js'
import { useWheelSpeeds } from '../ros/useWheelSpeeds.js'
import { useOdomTwist } from '../ros/useOdomTwist.js'
import { useTunableParams } from '../ros/useTunableParams.js'
import { useEffect } from 'react'
import { canToggleAutoBrake, approachDistance, approachIsAround, showApproachWarning } from '../shell/autoBrake.js'
import { RunLayout } from '../shell/Layouts.jsx'
import AutoBrakeLockToggle from '../parts/AutoBrakeLockToggle.jsx'
import HelpTip from '../parts/HelpTip.jsx'
import ReasonButton from '../parts/ReasonButton.jsx'
import SpeedGauge from '../parts/SpeedGauge.jsx'
import SurroundView from '../parts/SurroundView.jsx'
import JogConsole from '../parts/JogConsole.jsx'
import { JOG_HEADING, AB_CAP, STOPONE_DENY } from '../i18n/screens.js'
import { guideFor, brakeCutOf, isStoppedOut } from '../parts/surroundGeom.js'
import { useSlowingHold } from '../parts/useSlowingHold.js'
import { rangesFromFlat } from './calibCore.js'
import attributes from '../generated/attributes.json'
import { S11_APPROACH_WARN, S11_APPROACH_WARN_AROUND } from '../i18n/screens.js'
import { OP_LABELS } from '../i18n/states.js'
import './manualRun.css'
import './drive.css'

// 自動ブレーキの表示（T1-5）。正本は /system/state.auto_brake（機体側）。
function useAutoBrake(state) {
  const autoBrakeDefault = attributes?.MANUAL?.auto_brake_default === 'on'
  const [local, setLocal] = useState(null)
  if (state?.auto_brake != null) return [!!state.auto_brake, setLocal]
  const value = local ?? autoBrakeDefault
  return [value, setLocal]
}

// 死角（lidar_filter の blind_angle_ranges。画面に値を持たない）。
function useBlindRanges(ros) {
  const { getTunableParams } = useTunableParams(ros)
  const [ranges, setRanges] = useState([])
  useEffect(() => {
    let alive = true
    getTunableParams('lidar_filter', ['blind_angle_ranges'])
      .then((v) => { if (alive) setRanges(rangesFromFlat(v.blind_angle_ranges ?? [])) })
      .catch(() => { if (alive) setRanges([]) })
    return () => { alive = false }
  }, [getTunableParams])
  return ranges
}

export default function S11Manual({ onFinish }) {
  const { ros, state, stale } = useSystemState()
  const sendTrigger = useTrigger()
  const limiter = useLimiterStatus(ros)
  const scan = useScan(ros)
  const wheels = useWheelSpeeds(ros)
  const twist = useOdomTwist(ros)
  const blindRanges = useBlindRanges(ros)
  const disabledAll = stale || state?.mode == null

  const [brake] = useAutoBrake(state)
  const stateName = state?.state ?? null
  const canToggle = !disabledAll && canToggleAutoBrake(state, attributes, stale)

  const measured = wheels?.measured ?? []
  const command = wheels?.command ?? []
  const latestM = measured[measured.length - 1] ?? null
  const v = latestM ? (latestM.left + latestM.right) / 2 : null
  const guide = guideFor(v, twist?.wz)
  // #50: 黄のガイド線と「減速中」は、障害物で減速している間（機体の slowing。0.5 秒の保ち付き）だけ。
  // 加速の途中や速度の段の上限で in > out になっても出さない。
  const slowing = useSlowingHold(limiter)
  const brakeActive = slowing

  // 近い点の距離（機体の外形から。LimiterStatus の approach_clearance_m など）。
  const nearDist = approachDistance(limiter)
  const nearText = (showApproachWarning(limiter, brake) || slowing || (brakeCutOf(limiter) > 0 && isStoppedOut(limiter))) && nearDist != null && Number.isFinite(nearDist)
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

  return (
    <div id="s11" className="screen">
      <RunLayout
        opbar={(
          <>
            <HelpTip helpKey="finish">
              <button
                type="button"
                className="btn exit"
                data-testid="s11-finish"
                disabled={disabledAll}
                onClick={handleFinish}
              >
                <span>{OP_LABELS.finish}</span>
              </button>
            </HelpTip>
            <span className="cap">{AB_CAP}</span>
            <HelpTip helpKey="brake">
              <AutoBrakeLockToggle brake={brake} canToggle={canToggle} prefix="s11" mode={state?.mode} stateName={stateName} />
            </HelpTip>
          </>
        )}
        main={(
          <div className="s11-main">
            {/* モックアップの S-11: まわりの図は主表示の右（左 410 を空ける）、計器は左に幅 390 の区画を重ねる */}
            <div className="surround-wrap">
              <HelpTip helpKey="s11-surround">
                <SurroundView
                  scan={scan}
                  blindRanges={blindRanges}
                  guide={guide}
                  brakeActive={brakeActive}
                  slowing={slowing}
                  nearText={nearText}
                />
              </HelpTip>
            </div>
            <HelpTip helpKey="s11-gauge"><SpeedGauge measured={measured} command={command} twist={twist} limiter={limiter} /></HelpTip>
          </div>
        )}
        where={<div aria-hidden="true" />}
        toggle={(
          // 「停止する」だけ（幅いっぱい・高さ 68。モックアップの .b.stopone）。走っている（RUN）間だけ押せる。
          // 走行の契機はスティックだけ（Spec-webui §3.4）
          <div className="stopone-wrap" data-testid="s11-stop-run">
            <HelpTip helpKey="toggle">
              <ReasonButton
                className="stopone"
                data-testid="s11-stop-run-stop"
                disabled={disabledAll || stateName !== 'RUN'}
                reason={STOPONE_DENY}
                reasonTestId="s11-stop-reason"
                onClick={() => sendTrigger('ui.stop')}
              >
                <span>停止する</span>
              </ReasonButton>
            </HelpTip>
          </div>
        )}
        ops={<div aria-hidden="true" />}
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
