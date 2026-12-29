// i18n/reasons.js — reject_reason_key -> Japanese.
// Source of truth: docs/plan/detailed/DetailedDesign-state.md §10.
// th_state never returns Japanese; the UI looks the key up here (only
// when a button is actually pressed and rejected — §7.2 U-11).
import { TOGGLE_RESUME } from './states.js'
import { BAND_VENUE_LOST } from './band.js'
export const REJECT_REASONS = {
  not_allowed: '今の状態ではこの操作はできません',
  pin_close_to_wall: 'このピンは壁に近すぎます（下の選択肢から選んでください）',
  mode_entry_denied: '今のモードからは移動できません',
  tracker_lost: '対象を見失っています',
  no_target_selected: '対象が選ばれていません',
  working_in_progress: '作業中は行き先を選べません',
  // SM-3.1.1-19（2026-11-10）: 走行を止める回復フォルトが残っている間のモード・
  // 行き先選択を拒否する（P1 が機体側で返すキー）。
  recoverable_fault_active: '異常が解消していません',
  // SM-3.1.2-118: 盤前移動・呼び寄せ・待機場所へ戻る途中（一時停止中を含む）は行き先を選べない。
  goto_while_nav: `移動中・一時停止中は行き先を選べません。「${TOGGLE_RESUME}」で続きを走るか、「中断」してから選んでください`,
  // SM-3.1.2-119: 会場地図を持たない間は行き先を選べない・「走行」で再開できない。
  venue_not_loaded: '推定が立ち上がり直したため会場地図がありません。待機場所へ手で戻して地図を開き直してください',
  // SM-3.1.2-166: 推定が落ちて経路の地図を失った。再生・再開・地図全体から探す。
  replay_map_lost: '位置が分からなくなりました。経路を選び直してください',
  // SM-3.1.2-167: 地図を作っている間に推定が落ちた。保存・待機場所に戻る。帯と同じ文。
  venue_mapping_lost: `${BAND_VENUE_LOST.name}。${BAND_VENUE_LOST.next}`,
  // SM-3.1.2-144: PREP の「待機場所へ」。会場地図が無く地図作成も始まっていない。
  prep_map_not_started: '地図がまだありません。地図作成を開始してから戻ってください',
  estop_disabled_in_carry: '非常停止中は非常停止を操作できません',
  estop_engaged: '非常停止が作動中です',
  hw_estop_still_pressed: '物理非常停止ボタンが押されたままです',
  route_not_found: '指定した経路が見つかりません',
  no_route_recorded: '教示済みの経路がありません',
  map_update_unavailable: '地図の書き足しは現在使えません（自己位置推定が地図を書き換えないため）',
  map_update_off: '地図の更新を切っているため保存できません',
  replay_at_end: '機体は向かう先の端にいます。進む向きを変えてください',
  device_not_connected: '必要な機器が接続されていません',
  link_not_ready: '必須機器の疎通が取れていません',
  wait_clear_active: '退避待ち中は手動操作できません',
  calib_not_verified: '校正の検証が済んでいません',
  params_placeholder_blocking: '起動を止める暫定値が残っています',
  blind_mask_uncalibrated: '死角マスクが未校正です',
  unsaved_remains: '未保存のデータが残っています',
  // 運用の終了は停止中（メインメニュー画面）からだけ受け付ける（/shutdown/execute）
  shutdown_not_idle: '走行中・操作中・非常停止中は制御系を停止できません。メインメニュー画面で停止中にしてください',
  // brief-onsite-register-fix REG-1: ピン登録（pin_registrar）の拒否理由。
  // pin_registrar.py が返す reject_reason_key をそのままキーにする（target_lost は
  // 登録専用で、既存の対象選択用 tracker_lost とは別物として両方残す）。
  no_target: '対象が検出されていません',
  // brief-tracker-default-off §3.1: state_manager が tracker_enabled=false を
  // 拒否したときの理由キー（SUMMON 全状態・PREP/REGISTER）。UI 側は同じ状態で
  // 「人検出を停止」を予め無効化するので、主に競合（押した瞬間の遷移など）で
  // 届く。キー→日本語の対応はここで保つ。
  tracker_required: '人検出が必要です',
  // 1b-15 SG-B10: 自動ブレーキの切替は手動系（手動走行・教示（手動）・ジョグ中）だけ。
  // 自律系は無効化できない（Spec-safety.md §2.1）。
  auto_brake_locked: 'この状態では自動ブレーキを切り替えられません',
  // 1b-7 SG-B11: 保存＝経路の確定。SAVED で「走行」・スティックを拒否した
  // ときの理由キー（T-TEACH-05/-05J/-05M。Spec-modes.md SM-3.1.2-017/-018）。
  // S-13 が state.last_reject_reason から出す。
  teach_saved_finalized: '保存済みのため経路の続きは作れません',
  // 2026-12-15（SM-3.1.2-154）: 保存の書き出し中に走行・スティックを操作した（T-TEACH-16）。
  teach_saving: '保存中です。終わるまでお待ちください',
  // D162（SM-3.1.2-012・-015）: 教示（手動）の地図の用意中にスティックを倒した。S-13 の札も同じ文。
  teach_preparing: '地図を用意しています。少し待ってください',
  // SM-3.1.2-016・-153: 一度も倒していない教示（手動）は保存できない。
  teach_not_started: 'まだ経路を作っていません。スティックを倒して走らせてください',
  // D112（T-TEACH-11）: 「終了」の保存の確認待ちの間にスティックを操作した。
  teach_finish_pending: '保存の確認中です。窓で答えてください',
  target_lost: '対象を見失っています',
  low_confidence: '追跡信頼度が不足しています',
  no_map_tf: '自己位置（地図座標）が取得できません',
  no_pending: '登録を開始してから押してください',
  no_first_point: '1 回目を押してから 2 回目を押してください',
  two_point_too_close: '人がほとんど動いていません。機体に向いてほしい方向へ、人が一歩進んでから押してください',
  // 壁の警告で人が「やめる」を選んだ（pin_registrar が evt.register_rejected に載せる。拒否ではなく取りやめ）。
  pin_close_to_wall_cancelled: '登録をやめました',
  // 2 点指示の途中で会場地図の世代が変わった（pin_registrar が記録した点を捨てる）。
  map_changed: '地図が変わりました。もう一度登録してください',
  // 8-g P5a-ui: 自律測定の入口の拒否（Spec-modes.md SM-3.1.2-120）。
  measure_link_lost: '測定機能と通信できません（生存確認が届いていません）',
  measure_version_mismatch: '測定機能との確認版が一致しません',
  // 8-g P3-ui: 盤前の旋回・前後の並進（ADJUST）。詳細設計 §6.4（P3-ui の表）。
  // path_obstacle は並進の進む先に障害物がある拒否（SM-3.1.2-127・-136）。
  path_obstacle: '進む先に障害物があります',
  // adjust_in_progress は旋回中・並進中に停止命令を解けない拒否（SM-3.1.2-138）。
  adjust_in_progress: '旋回中・並進中は腕が起きているため解けません',
  // 2026-12-07（F-66）: 「測定機能へ」の -150 の拒否（走っている間・自分で
  // 動き出す状態と呼び寄せの位置指定・退避待ち）。画面は押せなくして同じ理由を出す。
  measure_needs_stop: '止めてから押してください',
  // adjust_timeout は旋回・並進が時間内に終わらなかった結果の理由。
  adjust_timeout: '旋回・並進が時間内に終わりませんでした',
  // 8-g P8（§6.9）: 塞がれた理由（/measure/status.blocked_reason）。
  // goal_obstacle は着く所の円に物、path_unknown は手前 1.5 m に地図が無い、
  // path_blocked はそれ以外の塞がれ。corner_obstacle は既存。
  goal_obstacle: '行き先の周りに物があります',
  path_unknown: '手前の地図がまだありません',
  path_blocked: '経路が塞がれています',
}

export const UNKNOWN_REASON_LABEL = '拒否されました（理由不明）'

export function reasonLabel(key) {
  if (!key) return null
  return REJECT_REASONS[key] ?? UNKNOWN_REASON_LABEL
}
