// 教示（手動）で「まだ経路を作っていない」か（SM-3.1.2-012・-016・-153）。
// S-13 の札と「保存」が使う。このときの「終了」は機体が確認の窓を出さずに抜ける（SM-3.1.1-10）。
// 地図の用意中は、前の経路の値や空の値が届いていても作っていない。
// 時間も見る: その場で回っただけなら距離は 0 のままだが、もう作り始めている。
// 量が届いていない間は決めつけず、保存は機体に任せる。
export function teachNotStarted(state, status) {
  if (state?.mode !== 'TEACH_MANUAL') return false
  if (state.record_preparing) return true
  return status?.recorded_m === 0 && status?.elapsed_sec === 0
}
