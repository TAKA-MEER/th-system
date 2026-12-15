// ros/plannedPathState.js — 地図の緑の線（/plan の経路）をいつ出し、いつ消すかの判定。
// ROS も React も import しない（node --test で直接試験する）。
// 正本: Spec-webui.md §6.1「経路・行き先の輪」。
//
// /plan は Nav2 の planner が経路を計算するたびに 1 回出すだけ（latched ではない）で、
// 到着しても消えない。画面が最後の値を持ち続けると、到着後も前の経路が残る。
// そこで機体の状態（モード・状態）から 3 値を決める。
//   'trip' : 移動中（経路を受け、出す）
//   'hold' : 判断を保留（いまの値を保ち、持っていれば出す。受信も続ける）
//   'none' : 移動していない（消す。この間に届いた /plan は捨てる）
//
// 'hold' の理由: 非常停止・手押し（CARRY）の後は、再開しても /plan が出直すまで間がある。
// その間に消すと、再開後に経路が見えない時間ができる。モードが読めない間（起動直後・
// 通信の揺れ）も同じで、消さずに保つ。

// 移動中の状態（モードごと）。PANEL_NAV と HOME_NAV は全状態。
const TRIP_STATES = {
  SUMMON: ['NAV', 'ALIGN', 'BLOCKED', 'PAUSE'],
  PREP: ['RETURN', 'PAUSE'],
}
const TRIP_ALL_MODES = ['PANEL_NAV', 'HOME_NAV']
const HOLD_MODES = ['ESTOP', 'CARRY']

export function plannedPathPhase(mode, state) {
  if (mode == null || mode === '') return 'hold'
  if (HOLD_MODES.includes(mode)) return 'hold'
  if (TRIP_ALL_MODES.includes(mode)) return 'trip'
  if (TRIP_STATES[mode]?.includes(state)) return 'trip'
  return 'none'
}
