// shell/Header.jsx — logo / screen name / mode / zone / fault / estop.
// Always the top layer (z-index 100, theme.css #hdr) so the estop button is
// reachable no matter what window is open (DetailedDesign-webui.md §2.1,
// U-1). Never folds the screen name, mode, or the estop button — only the
// project name / zone pill / screen-name tail may shrink (§2.5, U-10).
import { LOGO_DATA_URI } from './logo.js'
import { stateLabel, UNKNOWN_STATE_LABEL, stateChipTone, OBSTACLE_WAIT_LABEL, ZONE_LIMIT_LABEL } from '../i18n/states.js'
import { headerTone } from './limits.js'
import {
  ESTOP_ACTIVE_LABEL, ESTOP_BUTTON_LABEL,
  PROJECT_NAME_JA, REOPEN_WINDOW_LABEL, DEV_MODE_LABEL,
} from '../i18n/states.js'
import StateBand from './StateBand.jsx'

export default function Header({
  screenName,
  mode,
  stateName,
  stale,
  zone,
  devMode,
  estopEngaged,
  onEstopClick,
  faultBadgeVisible,
  onFaultBadgeClick,
  recentFaultText,
  onRecentFaultClick,
  bandItems = [],
  blockedElapsedMs = 0,
  onReroute,
  guide = null,
  onHintFit,
  chipOverride = null,
  obstacleWaiting = false,
}) {
  // §1: the header reports the current state, never merely the mode.  A
  // mode with no meaningful state deliberately has no pill.
  // 非常停止（ESTOP・CARRY）の間は札「非常停止中」（Spec-webui §4 W-2。機体のボタンでも同じ。D46）
  const inEstop = mode === 'ESTOP' || mode === 'CARRY'
  // D122（#39）: 優先は 通信断 → 非常停止・手押し → 異常 → chipOverride → 障害物待ち → 状態の札。
  // 異常の間は AppShell の判定（limits.js の waitingChip）が obstacleWaiting を false にする。
  const stateText = stale ? UNKNOWN_STATE_LABEL : inEstop ? ESTOP_ACTIVE_LABEL : chipOverride ? chipOverride
    : obstacleWaiting ? OBSTACLE_WAIT_LABEL
    : (stateName && stateName !== 'NONE' ? stateLabel(stateName) : '')
  // 「障害物待ち」の色は BLOCKED（経路待ち）と同じ中立。
  const chipTone = stale ? 'warn' : (mode === 'ESTOP' || mode === 'CARRY' ? 'estop'
    : obstacleWaiting ? 'neutral' : stateChipTone(stateName))
  const showZone = zone === 'IN'

  // C-2 (DetailedDesign-wp1.md WP-CARRY-01 §4.3): in CARRY, C-06r rejects
  // every UI estop press server-side, so `.engaged` (the look a *genuinely
  // accepted* press gets, theme.css #estopBtn.engaged) must not appear --
  // it would visually claim the press worked. The button must also not be
  // `disabled` or hidden (§6.2's safety path -- /safety/estop_ui -- keeps
  // publishing regardless, see AppShell.jsx's publishEstopUi); it only gets
  // a distinct "won't do anything" look via this class.
  const estopClass = mode === 'CARRY' ? 'disabled-in-carry' : (estopEngaged ? 'engaged' : '')

  return (
    <header id="hdr" data-tone={headerTone(mode, devMode, stale)}>
      <div className="row1">
        <div id="logo"><img src={LOGO_DATA_URI} alt="" /></div>
        <div className="proj"><small>MIRS2602-</small>{PROJECT_NAME_JA}</div>
        {/* 画面名称はプロジェクト名の真後ろ（D21。モックアップ .hdr .title）。右は札まで空ける */}
        <div id="screenName">{screenName ?? ''}</div>
        <div className="spacer" />
        {showZone && (
          <div id="zonePill" className="show">{ZONE_LIMIT_LABEL}</div>
        )}
        {devMode && (
          <div id="devPill" className="show">
            <span className="d-long">{DEV_MODE_LABEL.long}</span>
            <span className="d-short">{DEV_MODE_LABEL.short}</span>
          </div>
        )}
        {stateText && <div id="modePill" data-tone={chipTone} className={stale ? 'unknown' : ''}
          data-rec={!stale && !inEstop && stateName === 'REC' ? '' : undefined}>{stateText}</div>}
      </div>
      <div className="row2">
        <div id="faultBox">
          {/* D123: 機体からの知らせは状態の帯に全部並べる。非常停止の板・「再表示」の手前まで。 */}
          <StateBand items={bandItems} recentText={recentFaultText} onRecentClick={onRecentFaultClick}
            blockedElapsedMs={blockedElapsedMs} onReroute={onReroute}
            guide={guide} onHintFit={onHintFit} />
          {faultBadgeVisible && (
            <button id="faultBadge" className="show" onClick={onFaultBadgeClick}>
              {REOPEN_WINDOW_LABEL}
            </button>
          )}
        </div>
        <div className="estop-plate">
          <button
            id="estopBtn"
            className={estopClass}
            onClick={onEstopClick}
          >
            {ESTOP_BUTTON_LABEL}
          </button>
        </div>
      </div>
    </header>
  )
}
