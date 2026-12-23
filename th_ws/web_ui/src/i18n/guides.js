import { REJECT_REASONS } from './reasons.js'

// i18n/guides.js — guide{key} -> Japanese (W-3 banner text).
// Source of truth: th_ws/src/th_state/config/transitions.yaml の guide の
// `key` (遷移表が正。DetailedDesign-names.md §4.2 の一覧は古い)。
// Kept short (one line, §7.2 U-11): "what can be done next", not an
// explanation of design intent.
export const GUIDES = {
  estop_held_at_boot: '起動時に非常停止ボタンが押されたままです。戻してください',
  route_end: '経路の終点に到着しました',
  home_arrived: '待機場所に到着しました',
  leash_not_connected: 'リードデバイスが接続されていません',
  target_lost: '対象を見失いました。立ってほしい位置に立ってください',
  register_rejected: '登録できませんでした',
  register_target_lost: '登録中に対象を見失いました。立ってほしい位置に立ってください',
  line_lost: '誘導線を見失いました',
  summon_clear_timeout: '退避待ちが時間切れになりました',
  summon_target_lost: '呼び寄せ中に対象を見失いました',
  // D136: 「別の道を探す」で別の道が無かった。単独では出さず、帯の「経路が塞がれています」の 2 行目を替える。
  reroute_no_path: '別の道は見つかりませんでした',
  // A-11（SM-3.1.2-052）: 保存が失敗したとき。理由（detail）は帯に続けて出す。
  venue_save_failed: '地図を保存できませんでした。保存済みになっていません',
  // 2026-12-15（SM-3.1.2-152）: 教示の書き出しに失敗した／時間切れ。記録は持ったまま。
  teach_save_failed: '教示を保存できませんでした。記録は残っています',
  // 1b-11 SG-B19: 地図・経路が読めないときの原因別の案内（Spec-transit.md §4.2.3）。
  route_no_map: 'この経路には使える地図がありません。別の経路を選ぶか、教示し直してください',
  route_unreadable: '経路ファイルが読み込めません。別の経路を選ぶか、教示し直してください',
  // 下の 2 つは guide effect としては出ない (reject_reason_key 側のキー)。
  // 消すかどうかは未確定のため残す (1b-6 報告参照)。
  blind_mask_uncalibrated: '死角マスクが未校正です。校正してください',
  params_placeholder_blocking: '起動を止める暫定値が残っています',
}

export function guideLabel(key) {
  if (!key) return null
  return GUIDES[key] ?? null
}

// 帯に出す文。detail は、保存失敗などは機体が日本語で渡す。register_rejected だけは
// 理由の「キー」（pin_registrar の reason）で届くので reasons.js で日本語にする。
// 知らないキー・無いときは生のまま出さず、見出しだけにする。
// 壁の警告で人が「やめる」を選んだときは拒否ではないので「登録をやめました」。
export const REGISTER_CANCELLED_REASON = 'pin_close_to_wall_cancelled'

// D130: route_end は着いた端で文を替える（arrivedEnd は /route/status の arrived_end）。
export const ROUTE_START_GUIDE = '経路の始点に到着しました'

export function guideText(key, detail, arrivedEnd) {
  const label = key === 'route_end' && arrivedEnd === 'start'
    ? ROUTE_START_GUIDE : guideLabel(key)
  if (!label) return null
  if (key === 'register_rejected') {
    if (detail === REGISTER_CANCELLED_REASON) return REJECT_REASONS[REGISTER_CANCELLED_REASON]
    const reason = typeof detail === 'string' && Object.hasOwn(REJECT_REASONS, detail)
      ? REJECT_REASONS[detail] : null
    return reason ? `${label}（${reason}）` : label
  }
  return detail ? `${label}（${detail}）` : label
}
