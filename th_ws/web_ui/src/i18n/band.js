// i18n/band.js — ヘッダ下段の「状態の帯」の文（Spec-webui.md §1.0.1・§3.5。D123・D135）。
// 「何が起きたか（name）＋次にすること（next）」。故障の文は faults.js、到着の文は guides.js が正。
// next が長いものは短い形（nextShort）も持つ。幅が足りないときは、省く前に短い形へ替える。

// LiDAR と走行制御MCU が両方切れた（分かるのは両方が切れたことまでなので、装置が落ちたとは言わない）。
export const BAND_LINK_DOWN_NAME = '機体の通信装置から先が切断'
export const BAND_LINK_DOWN_NEXT = 'まず電源を確かめる'
export const BAND_GROUP_MARK = '▸'

export const BAND_STALE_NAME = '機体との通信が切れました'
export const BAND_STALE_NEXT = '機体の通信装置の電源を確かめる'

// 速度が 0 に落ちている理由（limits.js の stopReason のキー）
export const BAND_STOP_REASONS = {
  obstacle: { name: '前に障害物があります', next: 'どけるか、向きを変える' },
  presence: {
    name: '画面との通信を確かめています', next: '消えないときは画面に 1 回触れる', nextShort: '画面に 1 回触れる',
  },
  uncalibrated: { name: '死角の校正が済んでいません', next: '校正する' },
  blocked: {
    name: '目的地までの経路が見つかりません', next: '行く手の障害物を確かめる（自動で再試行中）',
    nextShort: '行く手の障害物を確かめる',
  },
}

// カメラだけが見つけた障害物（機体は止まらない。Spec-safety.md §2.6）
const BAND_CAMERA_NEXT = { next: '自動では止まりません。確かめる', nextShort: '自動では止まりません' }
export const BAND_CAMERA_OBSTACLE = {
  forward: { name: 'カメラが前に障害物を見つけました', ...BAND_CAMERA_NEXT },
  reverse: { name: 'カメラが後ろに障害物を見つけました', ...BAND_CAMERA_NEXT },
}

// 使えていたデプスカメラの映像が途絶えている（Spec-safety.md §2.6）
export const BAND_DEPTH_CAMERA_LOST = {
  name: 'デプスカメラの映像が途絶えています', next: 'LiDAR だけで走ります',
}

// 地図を作っている間に自己位置推定が落ちた（Spec-webui.md §3.10。SM-3.1.2-167）。
// 「保存」「待機場所に戻る」を押したときの理由も同じ文（reasons.js）。
export const BAND_VENUE_LOST = {
  name: '地図の作成が途切れました。この地図は保存できません',
  next: '「終了」して入り直し、前回の続きから始めるか、新しく作る',
  nextShort: '「終了」して入り直す',
}

// 経路が塞がれている（D136）。時間とボタンは StateBand.jsx が並べる。
export const BAND_BLOCKED_NAME = '経路が塞がれています'
export const BAND_BLOCKED_NEXT = '物をどける　空けば自動で続きを走ります'
export const BAND_BLOCKED_NEXT_SHORT = '空けば自動で続きを走ります'
export const BAND_BLOCKED_SEARCHING = '別の道を探しています'
export const BAND_BLOCKED_NO_PATH = '別の道は見つかりませんでした　空けば自動で続きを走ります'
export const BAND_BLOCKED_NO_PATH_SHORT = '別の道は見つかりませんでした'
export const BAND_REROUTE = '別の道を探す'
export const BAND_REROUTE_BUSY = '探しています'

export const BAND_TARGET_LOST = {
  name: '対象を見失いました', next: '立ってほしい位置に立つ・候補を押して選び直す', nextShort: '立ってほしい位置に立つ',
}

// 案内（transitions.yaml の guide の key）のうち帯に出すもの（黄）
export const BAND_GUIDES = {
  target_lost: BAND_TARGET_LOST,
  summon_target_lost: {
    name: '呼び寄せ中に対象を見失いました', next: BAND_TARGET_LOST.next, nextShort: BAND_TARGET_LOST.nextShort,
  },
  line_lost: { name: '誘導線を見失いました', next: '機体を誘導線の上に戻す' },
  summon_clear_timeout: { name: '退避待ちが時間切れになりました', next: '呼び寄せをやり直す' },
  leash_not_connected: { name: 'リードデバイスが接続されていません', next: '接続を確かめる' },
  venue_save_failed: { name: '地図を保存できませんでした', next: 'もう一度保存する' },
  teach_save_failed: {
    name: '教示を保存できませんでした', next: '経路は残っています。もう一度保存する', nextShort: 'もう一度保存する',
  },
  estop_held_at_boot: { name: '起動時に非常停止ボタンが押されたままです', next: '戻してください' },
}

// 教示の保存（名前は /route/status に無ければ省く）
export const BAND_SAVING = (name) => (name ? `「${name}」を保存しています` : '保存しています')
export const BAND_SAVED = (name) => (name ? `「${name}」を保存しました` : '保存しました')
export const BAND_SAVED_LENGTH = (m) => `${m.toFixed(1)} m`

// 「？」を押したときの一言（§3.3.6）
export const BAND_HELP_HINT = '調べたいボタンを 2 秒長押しすると説明が出ます'
export const BAND_HELP_OFF = 'ボタンの説明は「設定」で切っています'
