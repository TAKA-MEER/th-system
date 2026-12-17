// LoadingNote の純ロジック（#81）。段（/slam_control/open_stage）と
// 経過秒の決め方をここに閉じ、LoadingNote.jsx は配線だけにする。
// 段: 'restarting' → 準備しています / 'loading' → 地図を読み込んでいます /
// 空・不明 → その場の文脈（localize_quality が searching のときだけ
// 「いまの位置を探しています」、それ以外は地図を読み込んでいます）。
export const LOADING_STAGE_RESTARTING = 'restarting'
export const LOADING_STAGE_LOADING = 'loading'

export const LOADING_TEXT_PREPARING = '準備しています'
export const LOADING_TEXT_MAP = '地図を読み込んでいます'
export const LOADING_TEXT_SEARCHING = 'いまの位置を探しています'

export function loadingStageText(stage, localizeQuality) {
  if (stage === LOADING_STAGE_RESTARTING) return LOADING_TEXT_PREPARING
  if (stage === LOADING_STAGE_LOADING) return LOADING_TEXT_MAP
  if (localizeQuality === 'searching') return LOADING_TEXT_SEARCHING
  return LOADING_TEXT_MAP
}

// 経過秒。開始時刻の差から求める（+1 していく方式ではない）。
export function loadingElapsedSec(startMs, nowMs) {
  if (startMs == null || nowMs == null) return 0
  const sec = Math.floor((nowMs - startMs) / 1000)
  return sec > 0 ? sec : 0
}

// 表示中（active）の間は開始時刻を保つ。段が変わっても active は true の
// ままなので、ここでは開始時刻を戻さない（秒数が数え直されない）。
// active=false で次の表示に備えて空へ戻す。
export function loadingStartMs(prevStartMs, active, nowMs) {
  if (!active) return null
  if (prevStartMs == null) return nowMs
  return prevStartMs
}
