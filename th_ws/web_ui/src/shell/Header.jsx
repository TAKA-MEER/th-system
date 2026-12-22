// shell/Header.jsx — logo / screen name / mode / zone / fault / estop.
// Always the top layer (z-index 100, theme.css #hdr) so the estop button is
// reachable no matter what window is open (DetailedDesign-webui.md §2.1,
// U-1). Never folds the screen name, mode, or the estop button — only the
// project name / zone pill / screen-name tail may shrink (§2.5, U-10).
import { LOGO_DATA_URI } from './logo.js'
import { stateLabel, UNKNOWN_STATE_LABEL, stateChipTone, OBSTACLE_WAIT_LABEL, AUTO_BRAKE_OFF_LABEL, ZONE_LIMIT_LABEL } from '../i18n/states.js'
import { faultShortLabel } from '../i18n/faults.js'
import { headerTone } from './limits.js'
import {
  CONNECTED_LABEL, DISCONNECTED_LABEL, ESTOP_ACTIVE_LABEL, ESTOP_BUTTON_LABEL,
  PROJECT_NAME_JA, REOPEN_WINDOW_LABEL, ZONE_LABELS, DEV_MODE_LABEL,
  ESTOP_CAUSE_UI, ESTOP_CAUSE_HW,
} from '../i18n/states.js'

// 注意の印（モックアップの ic('warn')）。異常の文と「自動ブレーキなし」の頭に付ける
const WARN_ICON = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 3l10 18H2z" /><path d="M12 10v5" /><circle cx="12" cy="18" r=".6" fill="currentColor" />
  </svg>
)

export default function Header({
  screenName,
  mode,
  stateName,
  stale,
  zone,
  fault,
  devMode,
  estopEngaged,
  estopFromUi = false,
  estopHw = false,
  onEstopClick,
  faultBadgeVisible,
  onFaultBadgeClick,
  recentFaultText,
  onRecentFaultClick,
  autoBrakeOff = false,
  stopBanner = null,
  stopBannerWarn = false,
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

  // Priority: link loss > estop > a recoverable fault (WP-UI-02 generalizes
  // W-1 to fault-caused PAUSE; the header follows the same priority so it
  // never claims normal while a fault window is actually open) > normal.
  let faultText = ''
  let faultDotClass = ''
  // 文の地（モックアップ .hdr .r2 .al）: 切断・非常停止中＝赤（em）／異常＝黄（ab。注意の印を付ける）
  let faultTone = ''
  if (stale) {
    faultText = DISCONNECTED_LABEL
    faultDotClass = 'ng'
    faultTone = 'em'
  } else if (inEstop) {
    // 札（非常停止中）と同じ語を並べず、どこで押されたかを言う（モックアップ abAlert）。
    // 重大フォルトで入ったときはフォルトの短い名前
    faultText = mode === 'CARRY' || (estopHw && !estopFromUi) ? ESTOP_CAUSE_HW
      : estopFromUi ? ESTOP_CAUSE_UI
      : fault?.fault_type ? faultShortLabel(fault.fault_type) : ESTOP_ACTIVE_LABEL
    faultDotClass = 'ng'
    faultTone = 'em'
  } else if (fault?.active) {
    // 短い名前（モックアップ「LiDAR 切断」）。原因と対処は W-1 の窓が言う
    faultText = faultShortLabel(fault.fault_type)
    faultDotClass = fault.severity === 'CRITICAL' ? 'ng' : 'warn'
    faultTone = 'ab'
  }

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
          {faultText && <><span id="faultDot" className={faultDotClass} />
            <span id="faultTx" className={faultTone}>{faultTone === 'ab' && WARN_ICON}{faultText}</span></>}
          {/* 解消した直近の異常を残す（Spec-webui.md §1）。押すと履歴の一覧。
              継続中のフォルトは上の faultText が優先で、これは出さない。 */}
          {recentFaultText && !stale && !fault?.active && (
            <button type="button" id="recentFault" data-testid="recent-fault" onClick={onRecentFaultClick}>
              {recentFaultText}
            </button>
          )}
          {autoBrakeOff && !stale && mode !== 'ESTOP' && mode !== 'CARRY' && (
            <span id="autoBrakeOff" role="alert">{WARN_ICON}{AUTO_BRAKE_OFF_LABEL}</span>
          )}
          {stopBanner && (
            <div className={`stop-banner${stopBannerWarn ? ' warn' : ''}`} role="status" data-testid="stop-banner">
              {stopBanner}
            </div>
          )}
          <span className="spacer grow" />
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
