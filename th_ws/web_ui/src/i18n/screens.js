// i18n/screens.js — display strings for screens/ (S-00 / S-01, WP-UI-02).
// Source of truth: docs/plan/spec/Spec-webui.md §3.1 / §3.2 / §3.2.1,
// DetailedDesign-webui.md §8.3, DetailedDesign-state.md §12.1/§12.2/§12.5.
//
// screens/ isn't one of U-4's three machine-checked directories (shell/
// parts/ros), but the task's intent ("Japanese lives only under i18n/")
// applies here too -- see DetailedDesign-wp1.md WP-UI-02 instructions.
import { S40_ITEM_LABELS } from './calib.js'
import { TOGGLE_REPLAY, TOGGLE_RESUME } from './states.js'
export const SCREEN_NAMES = {
  S00: '接続確認',
  S01: 'メインメニュー',
  // S-10 追従走行（FOLLOW）・S-12 教示（追従）（TEACH_FOLLOW）。
  // 型「走らせる」（Spec-webui.md §3.4）。正式値は names.json / Spec-webui.md §2 が正。
  S10: '追従走行',
  S12: '教示（追従）',
  // S-11 手動走行（Spec-webui.md §2 の画面名の表）。
  S11: '手動走行',
  // P5 / demo-teach-replay: S-13 教示（手動）と S-14 教示再生。
  // 正式値は names.json / Spec-webui.md §3.7 が正。
  S13: '教示（手動）',
  S14: '教示再生',
  // WP-UI-06: S-20 試験準備（PREP）。Spec-webui.md §3.10。
  S20: '試験準備',
  // WP-UI-07: S-21 試験（PANEL_NAV / SUMMON / AT_PANEL / HOME_NAV）。
  S21: '試験',
  // WS-9X: S-50 設定（Spec-webui.md §3.15）。S-01 の「保守・設定」から開く
  // IDLE のサブ画面。
  S50: '設定',
  // WP-UI-08: S-30 始業点検（OPCHECK）/ S-31 故障診断（OPCHECK・state REPAIR）。
  // Spec-webui.md §3.12 / §3.13。
  S30: '始業点検',
  S31: '故障診断',
  // WP-MAINT-03: S-40 校正（CALIB）。Spec-webui.md §3.14。
  S40: '校正',
  // 8-g P5a-ui: S-60 自律測定（AUTO_MEASURE）。Spec-webui.md §3.16。
  S60: '自律測定',
}

// ---------------------------------------------------------------- S-00 ----
// 再起動中の札（Spec-webui §3.1「状態の札 確認中／再起動中　2 回目」・D21）
export const S00_RESTART_CHIP = (n) => `再起動中　${n} 回目`
export const S00_DIAG_PC = 'PC'
export const S00_DIAG_AP = '機体の通信装置'
export const S00_DIAG_TABLET = 'タブレット'
export const S00_DIAG_LIDAR = 'LiDAR'
export const S00_DIAG_ESP32 = '走行制御MCU'
export const S00_DIAG_CAM = 'カメラ'
export const S00_DIAG_DEPTH = 'デプスカメラ'
export const S00_DIAG_DEPTH_LOST = '途絶えています'
export const S00_DIAG_WIRED = '有線（LAN ケーブル）'
export const S00_DIAG_RPI_AP_WIRED = '機体の通信装置'
export const S00_DIAG_REQUIRED = '必須'
export const S00_DIAG_OPTIONAL = '任意'
export const S00_DIAG_CHECKED_AT = (time) => `確かめた時刻 ${time}`
export const S00_DIAG_FIX_LIDAR = 'LiDAR の電源とケーブルを確かめる'
export const S00_DIAG_FIX_ESP32 = '走行制御MCU の電源とケーブルを確かめる'
export const S00_DIAG_FIX_PC = 'PC 側のノードの起動を確かめる'
export const S00_DIAG_FIX_AP = 'タブレットを機体の通信装置に近づけて確かめる'
// #36: 機体側が「PC からラズパイへ届く経路が無い・口が落ちている」と言うとき（pc_link.up が false）。
export const S00_DIAG_FIX_AP_DOWN = 'PC が機体の通信装置につながっていません。機体の通信装置の電源・ケーブル・PC のつなぎ先を確かめる'
export const S00_DIAG_AP_DOWN_DETAIL = 'PC から届かない'
export const S00_DIAG_FIX_CAM = 'カメラの電源を確かめる（なくても運用に入れます）'
export const S00_CHECK_TITLE = '疎通確認'
export const S00_COL_DEVICE = '機器'
export const S00_COL_REQ = '扱い'
export const S00_COL_STATUS = '状態'
export const S00_REQUIRED = '必須'
export const S00_MONITOR = '監視'

// DetailedDesign-state.md §12.2's four pass/fail rows. key は /system/link_status の
// items のキーと同じ（各行は項目別の状態を出す。2026-10-04）。
export const S00_ITEMS = [
  { key: 'esp32_feedback', label: '走行制御MCU（クローラのフィードバック）' },
  { key: 'esp32_loopback', label: '走行制御MCU（速度指令の折り返し）' },
  { key: 'lidar', label: '機体の通信装置（LiDAR）' },
  { key: 'nodes', label: 'PC（ノード起動）' },
]

export const S00_STATUS_CHECKING = '確認中'
export const S00_STATUS_OK = '疎通'
// 機器別の行（/system/link_status。ros/linkStatusState.js の linkRowView に渡す）。
export const S00_LINK_TEXT = {
  checking: S00_STATUS_CHECKING, ok: `✓ ${S00_STATUS_OK}`, ng: '× 未接続', excluded: '対象外',
  excludedDetail: 'シミュレーションでは判定しない',
  nodesOk: '必須ノードが揃っている', nodesMissing: '不足: ', unknown: '不明',
  never: '一度も受信していない', lastRx: '最後の受信 ', points: '点数 ',
  ignored: '（開発モードで無視中）', msAgo: ' ms 前', secAgo: ' 秒前',
  loopNoReport: '走行制御MCU が折り返しを報告していない（ファームの書き込みが必要）',
  loopNotAlive: '走行制御MCU に速度指令が届いていない',
  blockedBy: '別の PC が制御中（',
}

// DetailedDesign-safety.md §8.3 / this packet's brief: Wi-Fi AP is a single
// point of failure, shown here explicitly, and it is *not* one of the four
// required rows above (C-01).
export const S00_AP_LABEL = '機体の通信装置'
export const S00_AP_NOTE = '単一障害点'
// 1b-6 SG-C4: AP とタブレットの状態。どちらもこの画面（タブレット）が rosbridge に
// 繋がっているかで決める（AP を直接測る手段は無い。繋がっていれば AP を通れている）。
export const S00_AP_OK = '✓ 通信できている'
export const S00_AP_UNKNOWN = '× 通信できていない'
export const S00_TABLET_LABEL = 'タブレット（この画面）'
export const S00_TABLET_OK = '✓ 接続している'

export const S00_OVERALL_TITLE = '総合'
export const S00_READY = '運用に入れます'
export const S00_CHECKING = '確認中'
// 1b-6 SG-C4: 項目別の状態が届いているのに必須 3 者が揃わないとき。
// 従来は「確認中」のままで、何を待っているか分からなかった。
export const S00_NOT_READY = '必須機器が繋がっていません'
// 1b-6 SG-B7: start.sh が数えた起動回数（control_attempt。2 以上が再起動）。
// Spec-ops.md §2.4・Spec-webui.md §3.1 の文言どおり。
export const S00_RESTARTING = (n) => `制御系を再起動しています（${n} 回目）`
export const S00_ADVANCE = 'メインメニューへ'
// 疎通確認で止まったときに開発モードの設定へ入る導線（2026-09-23）
export const S00_OPEN_DEV = '開発モードの設定'

// 起動時の自動点検の総合ステータス（Spec-ops.md §2.6。/opcheck/auto_status）。
// S-00 の「総合」の下に出す。NG でも運用に入れる（警告のみ。C-r4）。
export const S00_AUTO_TITLE = '始業点検の自動判定'
export const S00_AUTO_CHECKING = '判定中…'
export const S00_AUTO_OK = '自動判定: すべて正常'
export const S00_AUTO_WARN = '自動判定: 要確認'
export const S00_AUTO_NG = '自動判定: 要確認（警告のみで運用に入れます）'
export const S00_AUTO_SUPPRESSED =
  '開発モードで警告を消しています（判定自体は続いています）'
export const S00_AUTO_NOT_YET = '自動判定の結果はまだ届いていません'
// 1b-6 SG-C4: 自動点検の項目別の結果を日本語で出す（OK/NG/WARN の英字を出さない）。
export const S00_AUTO_RESULT_LABELS = {
  OK: '正常',
  WARN: '要確認',
  NG: '異常',
  CHECKING: '判定中',
}

export function s00AutoResultLabel(result) {
  return S00_AUTO_RESULT_LABELS[result] ?? result
}
export const S00_AUTO_ITEM_LABELS = {
  ESTOP: '非常停止ボタン',
  IMU: 'IMU',
  LIDAR: 'LiDAR',
}
export const S00_AUTO_ITEM_ORDER = ['ESTOP', 'IMU', 'LIDAR']

// ---------------------------------------------------------------- S-01 ----
export const GROUP_MOVE_TITLE = '移動'
export const GROUP_FIELD_TITLE = '試験場'
// 8-g P5a-ui: S-01 の「測定」群（Spec-webui.md §3.2）。
export const GROUP_MEASURE_TITLE = '測定'
// WS-9X: 「設定」ボタン（S-50 を開く）をこのカードに同居させたので「保守・設定」。
export const GROUP_MAINT_TITLE = '保守・設定'

// "この方式は使えません" (mockup's winDisabled) generalized: also used when
// an *enabled-looking* button is rejected by /system/trigger at the moment
// it's pressed (§4.1: the UI may pre-decide for convenience, but th_state
// is the authority and can still say no -- U-11 "拒否された理由 | UI
// (ウィンドウ。押されて初めて出す)").
export const WIN_REASON_TITLE = 'この操作はできません'
export const WIN_REASON_OK = '確認'

// ネットワーク接続確認の要約（Spec-webui.md §3.2・Spec-ops.md §2.6）。
// S-00 と同じ内容の要約。NG / WARN のときに警告を出す（タップで S-00 相当へ）。
// 警告だけで、ボタン類の活性は変えない（C-r4）。
export const S01_NET_TITLE = 'ネットワーク接続確認'
export const S01_NET_OK = '接続・自動判定ともに正常です'
export const S01_NET_CHECKING = '確認中…'
export const S01_NET_WARN = '始業点検の自動判定に要確認があります'
export const S01_NET_SUPPRESSED = '自動判定の警告を開発モードで消しています'
// モックアップ（操作バーの右）。押すと S-00 相当の詳細
export const S01_NET_OPEN = '接続確認'
export const S01_BATTERY_TITLE = 'バッテリー'
export const S01_BATTERY_NA = '—'
export const S01_NET_LINK_DOWN = '未接続: '

// 運用の終了 (DetailedDesign-webui.md §8.3 / Spec-webui.md §3.2.1).
export const S01_TILE_FIELD = '試験場'
export const S01_TILE_DRIVE = '走行'
export const S01_TILE_MAINT = '点検と校正'
// ▸ のタイルの中身（Spec-webui.md §3.2）。開く前に何があるか分かるように名前の下へ添える。
export const S01_TILE_SUB = {
  field: '試験準備・試験（当日）',
  drive: '追従・手動・教示・再生',
  maint: '始業点検・校正',
}
export const S01_TILE_AUTO = '自律測定'
// D165: 測定機能と通信できない間、「自律測定」の名前の下に出す（Spec-webui.md §3.2）。
export const S01_TILE_AUTO_NO_LINK = '測定機能とつながっていません'
export const S01_TILE_SETTINGS = '設定'
export const S01_BACK = '戻る'
export const S01_CONNECT = '接続確認'
export const S01_AUTO_TITLE = '自律動作を許可しますか'
export const S01_AUTO_NO = '許可しない'
export const S01_AUTO_YES = '許可する'
export const SHUTDOWN_TITLE = '運用の終了'
export const SHUTDOWN_UNSAVED_LABEL = '未保存のデータ'
export const SHUTDOWN_NONE = 'なし'
export const SHUTDOWN_BUTTON = '制御系を停止する'
export const SHUTDOWN_HINT = '押すと一覧を表示します'

export const SHUTDOWN_WIN_TITLE = '制御系を停止します'
export const SHUTDOWN_WIN_INTRO = '停止する前に、未保存のデータの扱いを決めてください。'
export const SHUTDOWN_WIN_NONE = '未保存のデータはありません。'
export const SHUTDOWN_SAVE = '保存'
export const SHUTDOWN_DISCARD_IDLE = '破棄'
export const SHUTDOWN_DISCARD_ARMED = '本当に破棄'
export const SHUTDOWN_CANCEL = 'やめる'
export const SHUTDOWN_CONFIRM = '停止する'
export const SHUTDOWN_LOADING = '確認しています…'
// 1b-6 SG-B6: /shutdown/execute が通ったあと、実際に止まった（接続が切れた）のを
// 確かめるまでの進捗（Spec-webui.md §3.2.1 手順 5）。応答が来ただけでは
// 「電源を切って構いません」を出さない。
export const SHUTDOWN_STOPPING = '停止しています…'
// 未保存が残っている間は「停止する」を押せない（§3.2.1 手順 4）。押せない理由。
export const SHUTDOWN_BLOCKED_HINT = (n) => `未保存の扱いを決めてください（残り ${n} 件）`

// 保存・破棄の操作が通らなかった／反映が確認できなかったとき（項目の下に出す）。
export const SHUTDOWN_ITEM_FAILED = '処理できませんでした。もう一度お試しください。'
// 機体側に画面から呼べる保存・破棄の操作が無い項目（校正の補正値・地図の書き足し）。
export const SHUTDOWN_NO_ACTION = 'この画面からは扱えません'

export const SHUTDOWN_DONE_TITLE = '停止が完了しました'
export const SHUTDOWN_DONE_BODY = '電源を切って構いません。'
// #58: 停止完了の窓と区画の知らせに添える（もう一度使うときの手順）
export const SHUTDOWN_DONE_RESTART = 'もう一度使うときは、PCで起動し直してください'
export const SHUTDOWN_DONE_CLOSE = '閉じる'
export const SHUTDOWN_RESOLVED = '処理済み'

// /shutdown/prepare itself failing to answer (rosbridge hiccup, not a
// th_state rejection) -- distinct from reject_reason_key, which is only for
// an actual accepted:false / success:false response.
export const SHUTDOWN_LOAD_ERROR = '確認できませんでした。もう一度お試しください。'

export function unsavedCountLabel(n) {
  return `${n} 件`
}

// §12.5's "unsaved になりうるもの" -- SystemState.unsaved / /shutdown/prepare
// carry these four type keys, never Japanese (th_state never returns
// Japanese -- DetailedDesign-webui.md §7).
export const UNSAVED_LABELS = {
  venue_map: '試験場内地図',
  route: '教示経路',
  calib: '校正の補正値',
  map_patch: '地図の書き足し',
}

export function unsavedLabel(key) {
  return UNSAVED_LABELS[key] ?? key
}

// ---------------------------------------------------------------- 走行タブ / W-6 ----
// DetailedDesign-wp3.md WP-UI-03. parts/screens は日本語リテラル禁止 (c4) なので、
// スティック・速度プリセット・W-6 パネルの表示文字はすべてここに置く。
export const SPD_HIGH = '高速'
export const SPD_MID = '中速'
export const SPD_LOW = '低速'
export const SPD_SLIDER_ARIA = '速度'

// stickGeometry.js が返す label キー → 日本語。8方向セクターの動作表示。
export const STICK_LABELS = {
  forward: '前進',
  arc: '緩旋回',
  turn: '超信地旋回',
  rev_arc: '後退緩旋回',
  reverse: '後退',
}
export const STICK_ACTIVE = '操作中'
// 走らせる型の右列 ④ の見出し（モックアップの <h3>手動</h3>）
export const JOG_HEADING = '手動'
export const STICK_FWD = '前進'
export const STICK_BACK = '後退'
export const STICK_LEFT = '左'
export const STICK_RIGHT = '右'

// driveTab kind='follow' の状況 (差し込み口は WP-UI-04 で埋める)。空カーソルの aria 用。
export const FOLLOW_RADAR_SLOT = '対象選択'

// W-6 手動操作パネル (DetailedDesign-webui.md §6.3)。
export const W6_TITLE = '手動'
export const W6_CLOSE = '閉じる'
// SG-C9 (W-6 分)。後方の死角は Spec-safety.md §2.3 の文言。自動ブレーキの状態は
// ジョグ中に必ず出す（Spec-modes.md §8「無効化不可が外れることを試験員に隠さない」）。
export const W6_AUTO_BRAKE_LABEL = '自動ブレーキ'
export const W6_AUTO_BRAKE_ON = 'ON'
export const W6_AUTO_BRAKE_OFF = 'OFF'
export const W6_AUTO_BRAKE_UNKNOWN = '不明'
// A-15: W-6 と自律系の画面の切替。2026-11-27 書き直し後は W-4 でなくロックの2回押し。
export const AB_TO_OFF = 'OFF にする'
// 手動系の操作バーの語（モックアップの .opbar .cap「自動ブレーキ」）
export const AB_CAP = '自動ブレーキ'
// 手動系の「停止する」（1 つだけ）を止まっている間に押したときの理由（§3.3.3）
export const STOPONE_DENY = '止まっています'
export const AB_LOCK_ON = '入' // 鍵の印。押してもすぐには外れない
export const AB_LOCK_ARMED = 'もう一度押すと外す' // 黄。約3秒で戻る
export const AB_LOCK_OPEN = '切│入' // ロックが外れた表示
export const AB_LOCK_OFF = '切'
export const AB_TO_ON = 'ON にする'
export const AB_HINT_OFF = 'OFF のあいだは障害物に近づいても減速しません。画面の警告を見て操作してください'
export const AB_CONFIRM_TITLE = '自動ブレーキを OFF にしますか'
export const AB_CONFIRM_BODY = '障害物に近づいても自動で減速・停止しません。画面の警告を見て自分で止めてください。'
export const AB_CONFIRM_YES = 'OFF にする'
export const AB_CONFIRM_NO = 'やめる'
export const AB_DEV_CARD_TITLE = '自動ブレーキ（開発モード）'

// 手動操作タブの「手動」ボタン (driveTab kind='manual' から W-6 を開く)。
export const DRIVE_MANUAL = '手動'
// テスト用ドライブ画面の「離れる」ボタン (U3-1 の unmount 確認用に
// DriveTab をマウントから外す。実画面の画面遷移に置き換わる)。
export const DRIVE_LEAVE = '離れる'

// ---------------------------------------------------------------- S-11 (手動走行) ----
// DetailedDesign-wp3.md WP-TRANSIT-01 §4.2 / mockup L620-656。
// parts/screens は日本語リテラル禁止 (c4) なので、S-11 の表示文字はすべてここに置く。
export const S11_TAB_DRIVE = '走行'
export const S11_OBSTACLE_TITLE = '障害物'
export const S11_OBSTACLE_WARN = (d) => `前方 ${d} m に障害物（警告）`
export const S11_OBSTACLE_STOP = (d) => `前方 ${d} m に障害物（停止）`
export const S11_OBSTACLE_PASS = '障害物なし'
// 未受信のときの表示（"障害物なし" と出さない。安全側 DetailedDesign-wp3.md §6.2）
export const S11_OBSTACLE_UNKNOWN = '障害物情報なし'
export const S11_AUTO_BRAKE_LABEL = '自動ブレーキ'
export const S11_AUTO_BRAKE_OFF = 'OFF'
export const S11_AUTO_BRAKE_ON = 'ON'
// 1b-15 SG-B10: 切替ボタンと ON→OFF の確認（W-4。Spec-webui.md §3.5）、OFF 中の接近警告。
export const S11_AUTO_BRAKE_TO_OFF = 'OFF にする'
export const S11_AUTO_BRAKE_TO_ON = 'ON にする'
export const S11_AUTO_BRAKE_HINT_OFF = 'OFF のあいだは障害物に近づいても減速しません。画面の警告を見て操作してください'
export const S11_AUTO_BRAKE_CONFIRM_TITLE = '自動ブレーキを OFF にしますか'
export const S11_AUTO_BRAKE_CONFIRM_BODY = '障害物に近づいても自動で減速・停止しません。画面の警告を見て自分で止めてください。'
export const S11_AUTO_BRAKE_CONFIRM_YES = 'OFF にする'
export const S11_AUTO_BRAKE_CONFIRM_NO = 'やめる'
export const S11_APPROACH_WARNING = '障害物に近づいています（自動ブレーキ OFF のため減速しません）'
// 接近警告の距離は機体の外形（一番近い面）から（A-17）。d は m。
// 機体のまわりの図の近い物（D137）
export const S11_NEAR_CM = (d) => `${Math.round(d * 100)} cm`
export const S11_NEAR_UNREADY = '近い物の表示は準備中'
export const S11_APPROACH_WARN = (d) => `機体から前方 ${Math.round(d * 100)} cm に障害物（警告）`
export const S11_APPROACH_WARN_AROUND = (d) => `機体の周囲から ${Math.round(d * 100)} cm に障害物（警告）`
export const S11_REAR_TITLE = '後退'
export const S11_REAR_NOTE = '後方は LiDAR の死角。後退速度を制限中'
export const S11_MANUAL_TITLE = '手動操作'
// S-11 計器（Spec-webui.md §3.5 D81・D82）。語は間の列に 1 つずつだけ。
export const S11_GAUGE_SPEED_UNIT = 'm/s'
export const S11_GAUGE_ROT_UNIT = '°/s'
export const S11_GAUGE_ACTUAL = '速度'
export const S11_GAUGE_TARGET = '目標'
export const S11_GAUGE_OUTPUT = '出力'
export const S11_GAUGE_ENCODER = 'エンコーダ'
export const S11_GAUGE_LEFT = '左'
export const S11_GAUGE_RIGHT = '右'
export const S11_GAUGE_PERCENT = '%'
export const S11_GAUGE_PER_SEC = '/秒'
export const S11_GAUGE_NO_VALUE = '—'
export const S11_GAUGE_NEAR_LABEL = (text) => text
// #50: 障害物で速度が落ちている間、機体のそばに出す（Spec-webui §3.5）
export const S11_SLOWING = '減速中'

// ---------------------------------------------------------------- S-10（追従走行）・S-12（教示（追従））----
// Spec-webui.md §3.4・§3.6。型「走らせる」。主表示は対象選択レーダー
// （RadarSelect）。右列 ① S-10 は対象までの距離、S-12 は記録の量。
// ② 停止│走行 ③ 向く（薄い緑の別ボタン。ui.confirm）④ スティック常設。
export const S10_DISTANCE_LABEL = '対象まで'
export const S10_NO_TARGET = '対象を選んでいません'
export const S10_DIST = (m) => `${m.toFixed(1)} m`
// レーダーの左上の見出し（モックアップの .radar .cap）。対象を選んでいる間は番号と信頼度
export const S10_RADAR_CAP = (n, conf) => (conf == null ? `対象: ${n} 番` : `対象: ${n} 番（信頼度 ${conf}%）`)
export const S12_REC_LABEL = '記録'
export const S12_REC_M = (m) => `${Number(m).toFixed(1)} m`
export const S12_REC_TIME = (sec) => { const t = Math.max(0, Math.round(Number(sec))); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}` }
export const S12_MAP_CAPTION = '地図と経路'
export const S12_MAP_SWAP = '地図とレーダーの大きさを入れ替え'
export const S12_RUN_DENY_ROUTE = '経路を選んでから'
export const S10_RUN_DENY_TARGET = '対象を選んでから'
export const S10_RUN_DENY_FACE = '向いてから'
export const S10_FACE_DENY_RUNNING = '走っています'
export const S10_FACE_DENY_FACED = '向いています'
export const S10_FACE_DENY_STOPPED = '止まっています'
export const S12_SAVE_DENY_EMPTY = '記録がまだありません'
export const S12_SAVE_DENY_SAVED = '保存しました'
// 2026-12-15（SM-3.1.2-016）: 保存の書き出し中。終わるまで「保存」は押せない。
export const S12_SAVE_DENY_SAVING = '保存中です'
export const S12_SAVING = '保存しています…'

// ---------------------------------------------------------------- S-13 (教示（手動）) ----
// P5 / demo-teach-replay. Spec-transit.md §0.5 / U-5: 教示（手動）＝手動走行画面＋
// 「教示」タブ 1 枚。走行部分は S-11 と完全に共通、教示タブに入るのは「経路の選択
// （新規／既存）」と「記録の状況（距離・時間）」だけ。
// 走行に関する見出し（障害物／後退／手動操作）は S-11 の定数を再利用する。
export const S13_TAB_TEACH = '教示'
export const S13_TEACH_TITLE = '教示'
export const S13_ROUTE_NAME_LABEL = '名前'
export const S13_ROUTE_NAME_PLACEHOLDER = '経路名を入力'
// 1b-7 S-13: 経路選択（Spec-webui.md §3.6「新規経路」／「既存経路の再設定」）。
// 「記録開始」ボタンは無い（Spec-transit.md §3.2 手順 4）。選ぶとすぐに記録が始まる。
export const S13_ROUTE_NEW_TITLE = '新規経路'
export const S13_ROUTE_EXISTING_TITLE = '既存経路の再設定'
export const S13_NEW_START = '新しい経路を記録する'
// 既存の録り直し・同名の新規は上書き（旧版は 1 世代残る）なので二段階アーム式
// （Spec-webui.md §6）。parts/ArmedButton.jsx の idle/armed に渡す。
export const S13_RESELECT = '録り直す'
export const S13_RESELECT_ARMED = 'もう一度押すと上書き'
// 入口のカードの経路の長さ（RouteEntryCard）
export const ROUTE_LEN = (m) => `${Number(m).toFixed(1)} m`
export const S13_RECORDING = '記録中'
export const S13_PAUSED = '一時停止中'
export const S13_PAUSE_HINT = 'スティックを操作すると続きから記録します'
export const S13_SAVED = '保存しました'
export const S13_SAVE_FAILED = '保存されていません'
// A-21: 経路（posegraph/JSON）は保存できたが地図の画像（pgm/yaml）を残せなかった。
// 黙って「保存しました」にせず、再生で何が使えなくなるかを出す
// （Spec-transit.md §3.5。RouteStatus.map_save_failed）。
export const S13_MAP_SAVE_WARNING =
  '地図の画像を保存できませんでした。この経路は途中からの再開と「地図全体から探す」が使えません（始点に置けば再生はできます）'
export const S13_RECORDED_LABEL = '記録距離'
export const S13_POINTS_LABEL = '点数'
export const S13_ELAPSED_LABEL = '経過時間'
export const ROUTE_UNNAMED_LABEL = '名前なし'
export const S13_SEC = (s) => `${s} 秒`
export const S13_M = (m) => `${m} m`
// 1b-7 S-13: 選択直後から記録が始まる（Spec-transit.md §3.2 手順 2〜4）。
export const S13_REC_DIRECTION = '新規か既存かを選ぶと、すぐに記録が始まります。保存するまで終点は確定しません。'

// ---------------------------------------------------------------- S-14 (教示再生) ----
// P5 / demo-teach-replay. Spec-webui.md §3.7 の簡略版。
export const S14_TAB_REPLAY = '再生'
export const S14_SELECT_TITLE = '経路を選択'
export const S14_EMPTY = '教示済みの経路がありません'
// D130: 進む向き（「順再生」「逆再生」の語は画面に出さない）
export const S14_DIR_TITLE = '進む向き'
export const S14_DIR_TO_START = '始点へ'
export const S14_DIR_TO_END = '終点へ'
export const S14_DIR_REASON_RUN = '停止中に変更'
export const S14_DIR_REASON_SEARCHING = '位置を探しています'
export const S14_DIR_REASON_UNDECIDED = '位置が決まると選べます'
export const S14_NOTE_AMBIGUOUS = '機体がいるのは始点側か終点側か、確かめてください'
export const S14_NOTE_OPPOSITE_FAILED = '反対の端では位置が合いません'
export const S14_PROCEED = 'この経路で進む'
export const S14_PROCEED_NO_ROUTE = '記録した経路がありません'
export const S14_PROCEED_NO_SELECT = '経路を選んでください'
export const S14_DELETE = '削除'
export const S14_DELETE_FAILED = (message) => message || '削除できませんでした'
// D158: 名前は行の幅で省くので、文は 2 つに分ける
export const S14_DELETED_NAME = (name) => `「${name}」を`
export const S14_DELETED = '削除しました'
export const S14_UNDO = '元に戻す'
export const S14_UNDO_FAILED = (message) => message || '元に戻せませんでした'
export const S14_POSE_TITLE = '初期姿勢'
export const S14_POSE_LOCALIZE = '初期姿勢を推定しています…'
export const S14_POSE_LOCALIZE_TIMEOUT =
  '初期姿勢を推定できません。機体を始点マークに置き直すか、教示からやり直してください'
export const S14_POSE_READY = `推定できました。地図と位置を確認して『${TOGGLE_REPLAY}』を押してください`
export const S14_POSE_RUN = '再生中'
export const S14_POSE_PAUSE = '一時停止（記録の終端に達しました。戻るなら再生する、終わるなら終了を押してください）'
// WS-9P (2026-09-04): PAUSE は終端到達だけでなくフォルト・ジョグ介入・停止ボタンでも
// 起きる。以前はすべて上の「終了を押してください」を出していたため、ESP32 が一瞬
// 途切れて止まっただけの操作者に「もう終わりだ」と誤って案内していた。
export const S14_POSE_PAUSE_RESUMABLE =
  `一時停止中。「${TOGGLE_RESUME}」を押すと止まったところから続きを走ります。`
export const S14_LENGTH = '距離'
export const S14_POINTS = '点数'
// WS-9T: 再生速度の低速/中速/高速 切替（走行中も変更可）。
export const S14_SPEED_TITLE = '再生速度'
// 経路からのずれ（Spec-webui.md §3.7 / Spec-transit.md §4.4）。
// 走行中、現在位置が経路から横にどれだけ外れているか [m] とこの再生での最大値。
// 地図の左上に小さく出し続ける（着いても消さない。D139）。
export const S14_XTRACK_TITLE = 'ずれ'   // モックアップの ① と同じ語（値と 1 行に収める）
export const S14_XTRACK_EMPTY = '--'
export const S14_XTRACK_VALUE = (nowM, maxM) => `${nowM.toFixed(2)} m　最大 ${maxM.toFixed(2)} m`
// 初期姿勢の確度（W-01 P3 / DetailedDesign-transit-localize-options.md §4）。
// /route/status（RouteStatus）の localize_quality を数値なしの 2 値＋目安文に写す。
// 数値を出さないのは設計判断（数値の意味を試験員に説明できないため）。
export const S14_QUALITY_TITLE = '確度'
export const S14_QUALITY_HIGH = '高い'
// high の ① の表示（Spec-webui.md §3.7 の確度の印の 4 語）。確度の 2 値は文に残さない。
export const S14_QUALITY_DECIDED = '位置が決まりました'
export const S14_QUALITY_LOW = '低い'
export const S14_QUALITY_LOW_HINT = '似た場所が複数あり、取り違えの可能性があります'
export const S14_QUALITY_FAILED = '見つかりません'
export const S14_QUALITY_FAILED_HINT = '「地図全体から探す」を押すか、経路を選び直してください'
// A-24: 自己位置は決まったが経路から離れすぎていて途中復帰できない。
// 推定の失敗（見つかりません）と区別する。「地図全体から探す」は押せる。
export const S14_QUALITY_OFF_ROUTE = '経路から離れています'
export const S14_QUALITY_OFF_ROUTE_HINT = '経路の近く（2 m 以内）に置き直してください'
export const S14_QUALITY_SEARCHING = '探しています'
// 1b-11 SG-B19: 探索・読み直しの待ち時間（Spec-transit.md §4.2.2）。
// 原因を断定しない文言にする（§4.2.3）。
export const S14_QUALITY_SEARCHING_HINT = '地図を読み込んでいます。短い経路で数秒、長い地図で30〜45秒かかります'
// A-22: 経路を選んでから地図を読み込み終わるまで、地図の上に出す（Spec-webui.md §3.7）。
export const S14_MAP_LOADING = '地図を読み込んでいます'
export const S14_LOADING_CHIP = '読み込み中'   // ヘッダの札（§3.7 の地図の読み込み。モックアップ）
// 経路一覧の「地図の画像なし」の印と、選んだときの 1 行（Spec-webui.md §3.7・A-21）。
// 地図の有無は、機体が一覧に載せる RouteInfo.has_picture で分かる。
export const S14_NO_MAP_TAG = '地図の画像なし'
export const S14_NO_MAP_LINE = '始点の印に置いて再生する（途中からの再開はできない）'
// 終端（§3.7）。① に経路名と併せて出す。
export const S14_END = '終点'
export const S14_START_LABEL = '始点'
// 経路を選び直す（§3.7。一時停止中だけ。T-REPLAY-11）。押せない間の理由も出す。
export const S14_RESELECT = '経路を選び直す'
export const S14_RESELECT_REASON = '再生の前か一時停止中に選び直せます'
// SM-3.1.2-166: 経路の地図を失っている間の「進む向き」の一言（幅が狭いので短い形）。
export const S14_DIR_REASON_MAP_LOST = '経路を選び直してください'
// 向かう先の端にもういるとき（#52・D130）。END＝終点へ向かう向きで終点にいる
export const S14_AT_END_FWD = '機体は終点にいます'
export const S14_AT_END_REV = '機体は始点にいます'
// 経路を選ぶまでは「再生」は押せない（§3.7 入口）。押せない理由（§3.3.3）。
export const S14_SELECT_REASON = '経路を選んでから'
// 「地図全体から探す」ボタン（Spec-webui.md §3.7）。押すと ui.localize_global。
// FSM は REPLAY/LOCALIZE でだけ受け付ける（transitions.yaml T-REPLAY-03）。
export const S14_GLOBAL_BUTTON = '地図全体から探す'
export const S14_GLOBAL_REASON = '位置を探している間に使えます'
// A-21: 地図の画像（pgm/yaml）を持たない経路（localize_quality='unknown'）の案内。
// 始点決め打ちでしか再生できず、「地図全体から探す」は押しても効かないので
// 無効にし、理由をこの文で示す（Spec-transit.md §4.2）。
export const S14_NO_MAP_GUIDE =
  'この経路は地図の画像が無いため、始点の印に置いて再生してください。途中からの再開と「地図全体から探す」は使えません'
// 1b-11 SG-B14: 地図の更新トグル（Spec-webui.md §3.7）。既定 OFF。
// ON のときだけ操作カードに「保存」が出る（Spec-transit.md §0.1）。
export const S14_MAP_UPDATE_TITLE = '地図の更新'
export const S14_MAP_UPDATE_ON = 'ON（書き足し中）'
export const S14_MAP_UPDATE_OFF = 'OFF'
export const S14_MAP_UPDATE_NOTE = '地図の書き足しは現在使えません（自己位置推定が地図を書き換えないため）'

// ---------------------------------------------------------------- 経路プレビュー（WS-3） ----
// src/screens/RoutePreview.jsx の表示文字列。
export const ROUTE_PREVIEW_EMPTY = '経路がありません'

// ---------------------------------------------------------------- キーボード操作（WS-4） ----
// parts/JogConsole.jsx の操作キー凡例。押下中のキーは .kbdHint.on でハイライト。
export const KBD_HINT_KEYS = 'W/A/S/D または矢印キー'
export const KBD_HINT = 'で走行'

// ---------------------------------------------------------------- S-20 (試験準備) ----
// WP-UI-06。Spec-webui.md §3.10 / mockup 957〜1054 行。
// 日本語はパケットの常規則どおり i18n だけに置く（screens/S20Prep.jsx と
// parts/RadarSelect.jsx はこの定数だけを参照する）。
export const S20_TAB_MAP = '地図'
export const S20_TAB_TARGET = '対象選択'
export const S20_UNSAVED = '未保存'
export const S20_MAP_TITLE = '試験場内地図'
export const S20_MAP_ARIA = '試験場内地図とピン'
export const S20_MAP_ROBOT = '現在位置'
export const S20_MAP_NO_POSE = '現在位置を取得中…'
export const S20_SUBTAB_REGISTER = '登録'
export const S20_SUBTAB_PINS = 'ピン'
export const S20_REGISTER_TITLE = '登録'
export const S20_REG_HOME = '人の位置で待機場所を登録'
export const S20_REG_PANEL = '人の位置で地点を登録'
// brief-onsite-register-fix REG-2: 機体姿勢での登録（/onsite/register_pin,
// method=ROBOT_POSE）。2 点指示（人が立つ場所を指定）と違い、機体の現在位置・
// 向きでその場で登録する。
export const S20_REG_HOME_HERE = 'いまの姿勢で待機場所を登録'
export const S20_REG_PANEL_HERE = 'いまの姿勢で地点を登録'
export const S20_REG_HERE_NOTE =
  '「待機場所/地点を登録」は 2 点指示（人が立つ場所）、「いまの姿勢で登録」は機体の現在位置で登録します'
export const S20_REG_HERE_OK = (kind) =>
  `${kind === 'HOME' ? '待機場所' : '地点'}を機体のいまの姿勢で登録しました`
// 失敗で機体の message が空のときの既定文言（失敗の知らせは自動で消えず残るため）。
export const S20_REG_FAILED_DEFAULT = '登録できませんでした'
// 地図をタップして登録（D152〜D154。Spec-onsite.md §3.7）。地図の下の帯の文とボタン。
export const S20_PLACE_CONFIRM = 'この位置で登録'
export const S20_PLACE_EMPTY = '地図を押して、仮のピンを置く'
export const S20_PLACE_ADJUST = 'ピンを動かし、丸を回して向きを合わせる'
export const S20_PLACE_NEAR = '壁に近すぎます　壁から離す'
export const S20_PLACE_WALL = '壁の上には置けません　壁の無い所を押す'
export const S20_PLACE_WALL_MOVE = '壁の上には動かせません　壁の無い所へ'
export const S20_PLACE_SENDING = '登録しています'
export const S20_PLACE_OK = '登録しました'
export const S20_PLACE_NO_REPLY = '機体から返事がありません。もう一度「この位置で登録」を押してください'
export const S20_PLACE_YAW = '向き'
export const S20_MAP_RESET_VIEW = '全体表示'
export const MAP_FOLLOW_ROBOT = '機体を追う'
export const MAP_FOLLOW_NO_POSE = '機体の位置が分かりません'
// Step 1: 立ち位置。Step 2: 向きたい方向へ一歩進んだ場所（Spec-onsite §3.1 F-08）。
// 同じ文言だと「2 回目も同じ場所で押せばよい」と誤解される
// （実機 2026-09-09。two_point_too_close の連発の原因）。
export const S20_WIZ_MSG_STEP1 = '登録したい場所に立つ'
export const PLACE_STEP2 = '機体を向けたい方へ、一歩進む'
// ①・②のボタン（S-21 の呼び寄せも同じ語。D156）
export const PLACE_RECORD_1 = 'ここを記録'
export const PLACE_RECORD_2 = 'この向きで記録'
// 地図の人を押して対象を選ぶ間の文（D155。ros/usePersonPlacing.js）
export const PERSON_PICK = '人を地図で押して選ぶ'
export const PERSON_NO_DATA = '人の位置が届いていません'
export const PERSON_UNMATCHED = '人の位置を地図に合わせています'
export const PERSON_RETAP = '人が動いたため選べませんでした。もう一度、人を押してください'
export const PERSON_OTHER = '別の人が選ばれました。もう一度、人を押してください'
// 送ったあと、押した人が選ばれなかった（レーダーと地図で同じ文。Spec-modes §9.1）
export const PERSON_FAILED = '選べませんでした。もう一度押してください'
export const PERSON_KEEP = '人を替えるときは「やめる」を押してから選んでください'
export const PERSON_SENDING = '機体の返事を待っています'
// ②を押せない理由（parts/twoPointPin.js の blocked。無いものは i18n/reasons.js）
export const PERSON_BLOCKED = {
  no_params: '機体の設定を読んでいます',
  no_target: '対象の位置が分かりません',
  too_close: 'まだ近すぎます。機体を向けたい方へ、もう少し進んでください',
}
// ①からやり直しになった理由（同じく reason）
export const PERSON_RESTART = {
  send_failed: '機体から返事がありません。もう一度「ここを記録」を押してください',
  no_point: '記録した位置が届きませんでした。もう一度「ここを記録」を押してください',
  disabled: '人検出が止まったため、1 回目からやり直してください',
  target_lost: '人が見えなくなったため、1 回目からやり直してください',
}
// WS-9AB (2026-09-10): 壁近接警告の 3 択ダイアログ。
export const S20_PINWARN_MSG = (near, min) =>
  `このピンは壁から ${near} m しか離れていません（推奨 ${min} m 以上）。`
  + 'この位置だと地点へ経路が引けず、機体が止まる可能性があります。'
// #74: 下がっても壁から離れない向きでは「離して登録」を出さず、これを出す。
export const S20_PINWARN_NO_RETREAT = 'この向きでは、下がっても壁から離れません。「やめる」を押して、向きか位置を変えて登録し直してください'
export const S20_PINWARN_PLACE = 'このまま登録'
export const S20_PINWARN_RETREAT = '壁から離して登録'
export const S20_PINWARN_CANCEL = 'やめる'
export const S20_PINS_TITLE = 'ピン'
export const S20_PIN_EDIT = '編集'
export const S20_PIN_RENAME = '改名'
export const S20_PIN_DELETE = '削除'
// SG-C12: ピン削除は二段階アーム式（Spec-webui.md §6）。部品は既存の ArmedButton。
export const S20_PIN_DELETE_ARMED = '本当に削除する'
export const S20_PIN_CANCEL = 'やめる'
// SG-B16 (1b-11): 同じ id・同じ名前のまま位置と向きを登録し直す
// （Spec-onsite.md §2.3）。機体の現在姿勢（map 座標）で上書きする。
export const S20_PIN_REREGISTER_MAPTAP = '地図タップで位置と向きを登録し直す'
export const S20_PIN_REREGISTER_HERE = 'いまの機体位置で更新'
export const S20_PIN_REREGISTER_NO_POSE = '機体の地図上の位置がまだ分かりません'
export const S20_PIN_YAW = (deg) => `向き ${deg}°`
export const S20_RETURN_HOME = '1 ボタンで待機場所に戻す'
export const S20_RETURN_HINT = '待機場所を登録すると使えます'
// brief-onsite-ux UX-1: S-20 の手順バー（screens/onsiteSteps.js の id に対応）と
// 「次にやること」ボタン（parts/StepBar.jsx / S20Prep.jsx の next-action）。
export const S20_STEP_MAP = '地図を作る'
export const S20_STEP_TARGET = '対象を選ぶ'
export const S20_STEP_HOME = '待機場所を登録'
export const S20_STEP_PANEL = '地点を登録'
export const S20_STEP_SAVE = '保存'
export const S20_NEXT_SELECT_TARGET = '対象を選ぶ'
export const S20_NEXT_REG_HOME = '人の位置で待機場所を登録'
export const S20_NEXT_REG_PANEL = '人の位置で地点を登録'
export const S20_NEXT_SAVE = '保存'
// brief-onsite-ux2 F-6: 「地図作成開始」を押すまで地図を出さない表示ゲート。
export const S20_MAP_GATE_MSG = '地図作成を開始してください'
export const S20_MAP_GATE_BUTTON = '地図作成開始'
export const S20_NEXT_START_MAPPING = '地図作成開始'
// WS-9Y: 前回セッションのピンが残っているときだけ出す「新しい試験日として開始」。
// ArmedButton（二段階確認）で discard_map → reset_pins の順に呼ぶ。
export const S20_RESET_BANNER = '前回の試験場内地図・ピンが残っています。そのまま使う場合はこのまま「地図作成開始」を押してください。'
export const S20_RESET_IDLE = '新しい試験日として開始（前回の地図・ピンを消去）'
export const S20_RESET_ARMED = 'もう一度押すと消去します'
export const S20_RESET_BUSY = '地図を初期化しています…'
export const S20_MAP_LOADING = '地図を読み込んでいます'   // D121: 入口で押した直後、機体が開くまで（モックアップの entry_loading）
export const S20_RETRY = 'もう一度'   // D121: 失敗したときの「もう一度」
export const S20_RESET_FAIL = '初期化に失敗しました'
// 画面の作り直し（Spec-webui.md §3.10）。タブ・次にやること・手順バーは無い。
export const S20_METHOD_PERSON = '人の位置で'
export const S20_METHOD_POSE = 'いまの姿勢で'
export const S20_METHOD_TAP = '地図をタップして'
export const S20_REG_HOME_SHORT = '待機場所を登録'
export const S20_RETURN_HOME_SHORT = '待機場所に戻る'
export const S20_REG_PANEL_SHORT = '地点を登録'
export const S20_RESUME = '続きから再開'
// 続きから再開の前提（前回の会場地図を開く初期姿勢＝待機場所ピン。Spec-webui §3.10）。
export const S20_RESUME_HINT = '機体を待機場所に置いてから押してください'
export const S20_START_MAPPING = '地図作成を開始'
export const S20_ENTRY_REMAINING = (n) => `前回の試験場内地図とピン（${n} 件）が残っています`
export const S20_PIN_COUNT = (n) => `ピン ${n} 件`
// D159: 会場地図の入口（S-20・S-21）
export const VENUE_PREV = '前回の会場地図'
export const VENUE_SAVED_AT = (t) => `${t} に保存`
export const S20_RESERVED_NOTE = '追従走行の予約'
export const S20_ORDER_START = '順番を決める'
export const S20_ORDER_COUNT = (n, total) => `順番 ${n} / ${total}`
export const S20_ORDER_NEXT = (n) => `${n} 番目の地点を押す`
export const S20_ORDER_DONE = 'すべて決めました'
export const S20_ORDER_COMMIT = '決める'
export const S20_ORDER_REDO = 'やり直す'
export const S20_ORDER_FAILED = '順番を変えられませんでした。もう一度「決める」を押してください'
export const S20_PIN_CLOSE = '閉じる'
export const S20_PIN_ORDER_POS = (i, total) => `順番 ${i} / ${total}`
export const S20_PIN_PREV = '前へ'
export const S20_PIN_NEXT = '後へ'
export const S20_PIN_REREGISTER_PERSON = '人の位置で登録し直す'
// UIR-F3: 地図の下の帯の見出し（モックアップの .flow .stp）
export const S20_KIND_HOME = '待機場所'
// D150: 名前を付けていないピンの出し方（parts/pinName.js だけが使う）。番号が無ければ付けない。
export const PIN_AUTO_HOME = '待機場所'
export const PIN_AUTO_PANEL = (n) => (n == null ? '地点' : `地点 ${n}`)
export const S20_KIND_PANEL = '地点'
export const S20_WIZ_STEP_KIND = (kind, n) => `${kind} ${n}/2`
export const S20_PINWARN_TITLE = '壁に近い'
export const S20_REREG_TITLE = '登録し直す'
// ① の左（いましていること。モックアップの where の span）
export const S20_WHERE_REG = '待機場所を登録'
export const S20_WHERE_REG_PANEL = '地点を登録'
export const S20_WHERE_RETURN = '待機場所へ'
export const S20_REASON_RETURNING = '待機場所へ戻る途中です'
export const S20_ENTRY_CHIP = '準備中'
export const S20_REASON_REG_RETURNING = '待機場所へ戻る途中は登録できません'
export const S20_REASON_ENTRY = '地図作成を始めてから押せます'
export const S20_REASON_NO_HOME = '待機場所が登録されていません'
export const S20_REASON_STICK_SAVE = 'スティックに触れている間は保存できません'
export const S20_REASON_SAVE_STOP = '停止してから保存できます'
export const S20_REASON_REG_TRACKER = '人検出を動かすと登録できます'
export const S20_REASON_REG_TARGET = '対象を選んでから登録できます'
export const S20_REASON_REG_BUSY = '登録中は別の登録を始められません'
export const S20_REASON_REG_MAP = '地図作成を始めてから登録できます'
export const S20_REASON_ORDER_PANELS = '地点を 2 件以上登録してから決められます'
export const S20_REASON_FIRST = 'いちばん前です'
export const S20_REASON_LAST = 'いちばん後ろです'
export const S20_REASON_REREG_PERSON = '人の位置での登録し直しは機体に対応していません'

// 対象選択レーダー（parts/RadarSelect.jsx。S-10 / S-12 で共用。Spec-webui.md §9.1）。
// 「対象」と 0 人の文は、地図の上の人（S-20 / S-21。D155）でも使う。
export const RADAR_ARIA = '対象選択レーダー'
export const RADAR_EMPTY = '試験員が検出されていません'
export const RADAR_SELECTED = '対象'
// brief-onsite-fix F-2: レーダー機体マークの「前」ラベル。
export const RADAR_HEADING = '前'
// 表示範囲（2026-12-18 決定）。スライダのラベルと、輪・スライダ横の距離の数字（m）。
export const RADAR_RANGE_LABEL = '表示範囲'
export const RADAR_METERS = (v) => `${v} m`
export const RADAR_RANGE_ARIA = 'レーダーの表示範囲'

// ---------------------------------------------------------------- 人検出の開始/停止
// S-20/S-21。切り替えは左上の操作バー（parts/PersonDetectToggle.jsx）。
export const TRACKER_OFF = '人検出が止まっています'
export const TRACKER_OFF_HOW = '左上の「人検出」を「入」にする'
// 起動中（フラグは true だが候補がまだ出ない。DR-SPAAM の activate から最初の
// 検出まで実測約 5.8 s）。
export const TRACKER_BOOTING = '起動中…'
// 「停止」を押せない理由の事前表示（SUMMON 全状態・PREP/REGISTER は人検出が要る。
// ROS 側の拒否理由 tracker_required の UI 側での事前表示。押せても拒否される
// ことがアスキーではなく画面でも分かるようにする）。
export const TRACKER_STOP_DENIED = '人検出を止められません（この操作に人検出が必要です）'

// ---------------------------------------------------------------- S-21 試験（WP-UI-07） ----
// screens/S21Test.jsx の表示文字列。brief-UI-S21 / mockup 1055〜1153 行。
// 2 点指示ウィザードと「地図」「対象選択」タブは S-20 の定数をそのまま流用する。
export const S21_SELECT_HINT = '行き先を選んでください'
export const S21_SUBTAB_DEST = '行き先'
export const S21_SUBTAB_SUMMON = '呼び寄せ'
export const S21_SUBTAB_ATPANEL = '到着'
export const S21_PREP_TITLE = '準備 ／ (a) ピンを選ぶ'
export const S21_NOW_AT_HOME = 'いま待機場所にいる'
// brief-onsite-fix E: 保存した会場地図（slot:VENUE）を当日に開き直すボタン。
export const S21_OPEN_VENUE_MAP = '保存した会場地図を開く'
// 機体が会場地図を読み込み済みと伝えているとき（画面を作り直した後など。押さなくてよい）。
export const S21_VENUE_ALREADY_OPEN = '会場地図は開いています（開き直す必要はありません）'
export const S21_OPEN_VENUE_DONE = '会場地図を開きました'
// 失敗時に message が空で返ることがある（空の黄色い箱だけが出るのを防ぐ）。
export const S21_OPEN_VENUE_FAIL = '会場地図を開けませんでした。「もう一度」を押してください'
// WS-9Y: /map_session/open（reload。最大 45s+30s）の間、地図タブに出す
// オーバーレイ文言。押す前提は「機体を待機場所（HOME ピン）に置いてから」。
export const S21_MAP_LOADING = '地図を読み込んでいます'
export const S21_RETRY = 'もう一度'   // D121: 失敗したら理由と「もう一度」を出す
export const S21_HEAD_DEST = '行き先'
export const S21_PREP_CHIP = '準備中'
export const S21_HEAD_PANEL = '到着'
export const S21_WIZ_STEP_LABEL = (n) => `呼び寄せ ${n}/2`
export const S21_OPEN_VENUE_HINT = '機体を待機場所（登録した待機場所ピンの位置と向き）に置いてから押してください'
// 置き直し方（Spec-webui.md §3.11）。「置いてから」だけでは戻す方法が分からなかった（2026-12-16）。
export const S21_OPEN_VENUE_HOW = '離れているときは、この画面の「手動」で動かすか、手で押して移します'
// 開けない間の理由。読み込み中と、手動操作などで止まっていないときを分ける。
export const S21_OPEN_VENUE_DENY = '機体が止まり、手動操作を終えてから押せます'
// brief-onsite-ux2 F-6: 「会場地図を開く」まで地図タブに地図を出さない表示ゲート。
export const S21_MAP_GATE_MSG = '保存した会場地図を開いてください'
export const S21_HOME_UNDECLARED = '未宣言'
export const S21_HOME_DECLARED = '宣言済み'
export const S21_HOME_DECLARE = '宣言する'
export const S21_HOME_FORCE_DECLARE = '強制的に宣言'
export const S21_HOME_RETRY_LATER = 'あとで'
export const S21_PIN_MOVE = '移動'
export const S21_NEXT_DEST_TITLE = '次の行き先'
export const S21_DEST_HOME = '待機場所'
// #68: 行き先が無い待機（AT_HOME）で機体が待機場所ピンの上にいないときの見出し
export const S21_WHERE_MIDWAY = '途中で止まっています'
export const S21_DEST_NEXT_PANEL = '次の地点'
// 次の行き先は機体が決める（D127）。届くまでは押せない見た目にして理由を出す。
export const S21_NEXT_UNKNOWN = '次の行き先がまだ届いていません'
// 最後の地点の前では「次の地点」の語が「次の行き先」になり、名前の行が「待機場所 へ」になる
export const S21_DEST_NEXT_DEST = '次の行き先'
export const S21_DEST_LAST_HOME = '最後の地点なので 待機場所 へ'
export const S21_DEST_SUMMON_HERE = '呼び寄せ'
export const S21_PICK_PANEL_HINT = '移動したいピンを押してください'
// UX-7: ピンが 1 件も無いときの空表示。以前はカード見出し（S21_PREP_TITLE）を
// そのまま出していて、同じ文字列が 2 回並んでいた。
export const S21_PINS_EMPTY = '登録済みのピンがありません（前日の試験準備で登録します）'
export const S21_SUMMON_TITLE = '(b) 呼び寄せ'
export const S21_SUMMON_START = '呼び寄せ（2 点指示）'
export const S21_WAIT_TITLE = '退避待ち — 退いてください'
// SG-C8: 見失っている間（distance_m < 0）は距離を出さない。
export const S21_WAIT_DIST = (m) => (m < 0 ? '—' : `${m.toFixed(1)} m`)
// SG-C8: 宣言成功時のずれ量（DeclareHome の offset_m/offset_deg）。
export const S21_HOME_OFFSET = (m, deg) => `ずれ ${m.toFixed(2)}m・${deg.toFixed(0)}°`
export const S21_WAIT_CANCEL = '中止'
export const S21_WAIT_CLEARING = '対象の場所が空き次第、自動で続行します'
export const S21_ATPANEL_TITLE = '到着'
// S-21 の「カメラ」ボタン（Spec-onsite.md §7.2。2026-11-20）。開く先は
// S-50 の「一般」タブで変えられるパラメータ camera_ui_url で、WebUI は
// 実行時に /params/get で効き値を読む（ビルド時生成物は読まない）。
export const S21_CAMERA = 'カメラ'
export const S21_CAMERA_NO_URL = 'カメラの場所が設定されていません（S-50 の「一般」で設定します）'
export const S21_CAMERA_BAD_URL = 'カメラの場所は http:// または https:// で始めてください（S-50 の「一般」で直します）'
export const S21_MAP_UPDATE = '地図の更新'
export const S21_MAP_UPDATE_OFF = 'OFF'
export const S21_MAP_UPDATE_NOTE = '地図の書き足しは現在使えません（自己位置推定が地図を書き換えないため）'
// brief-onsite-ux UX-1: S-21 の手順バー（screens/onsiteSteps.js の id に対応）と
// 「次にやること」ボタン（parts/StepBar.jsx / S21Test.jsx の next-action）。
export const S21_STEP_OPEN = '会場地図を開く'
export const S21_STEP_HOME = '待機場所を宣言'
export const S21_STEP_DEST = '行き先を選ぶ'
export const S21_STEP_MOVE = '移動'
export const S21_STEP_WORK = 'カメラ/呼び寄せ'
export const S21_NEXT_OPEN_VENUE = '会場地図を開く'
export const S21_NEXT_DECLARE_HOME = '待機場所を宣言'
export const S21_NEXT_PICK_DEST = '行き先を選ぶ'
export const S21_NEXT_STOP = '停止'
export const S21_NEXT_CAMERA = 'カメラ'
export const S21_NEXT_SUMMON = '呼び寄せ'
// 右列の「中断」
export const S21_ABORT = '中断'
export const S21_PAUSED_MSG = '一時停止中'
// SM-3.1.2-143（2026-11-12 A-12）: 呼び寄せの位置指定（SUMMON/POINT）でも
// 「中断」で行き先選択へ戻れる。2 点指示の案内と一緒に出す。
export const S21_POINT_MSG = '呼び寄せの位置を決めています（「中断」で行き先選択へ戻ります）'
// brief-onsite-ux-fix UX-6: 画面ローカルの「押せない理由」バッジ。
// i18n/reasons.js の REJECT_REASONS は th_state（FSM）が返すキーの写しなので、
// 画面だけで判定できる理由はここに置く（onsiteSteps.js の onsiteReasons() が使う）。
export const BADGE_JOG_DENIED = 'このモードでは手動操作できません'
export const BADGE_NO_PANEL_PIN = '地点のピンが登録されていません'
export const BADGE_NO_HOME_PIN = '待機場所ピンが登録されていません'
// SM-3.1.2-118: 移動の一時停止中・移動中は行き先を選べない（「次の行き先」とピン行の「移動」）。
export const BADGE_GOTO_PAUSED = `一時停止中は選べません（「${TOGGLE_RESUME}」で続き、または「中断」して選び直し）`
// SM-3.1.2-119: 会場地図を持たない（自己位置推定が立ち上がり直した等）間は、
// 行き先と「走行」を押せない。画面は幅が狭いので理由の前半（推定が立ち上がり直した）は省く。機体の拒否理由は reasons.js venue_not_loaded。
export const BADGE_VENUE_NOT_LOADED = '会場地図がありません。待機場所へ手で戻して、地図を開き直してください'
// 会場地図を開くまでは行き先を選べない（主表示に「会場地図を開く」が出ている間。Spec-webui.md §3.11）。
export const BADGE_OPEN_VENUE_FIRST = '会場地図を開いてから選べます'
export const BADGE_GOTO_MOVING = '移動中は行き先を選べません。着いてから選んでください'
// S-21 作り直し（Spec-webui §3.11）。タブ・手順バー・待機場所の宣言を無くし、
// 右列の固定 9 個と地図の吹き出しに置き換えた。
export const S21_PIN_GO = '行き先にする'
export const S21_MEASURE = '測定機能へ'
export const S21_UNSTOP = '停止を解く'
export const S21_UNSTOP_TITLE = '腕が格納位置にありますか'
export const S21_UNSTOP_BODY = '測定機構の腕が格納位置にあることを確かめてください'
export const S21_UNSTOP_YES = '解く'
export const S21_UNSTOP_NO = 'やめる'
export const S21_MEASURE_AT_PANEL_ONLY = '地点に着いたときだけ押せます'
// 2026-12-07（F-66）: 「測定機能へ」は機体が止まっているとき（盤前・待機場所・
// ジョグ中・移動の一時停止中）に押せる。走っている間・自分で動き出す状態
// と呼び寄せの位置指定・退避待ちでは押せない。
export const S21_MEASURE_STOP_FIRST = '止めてから押してください'
export const S21_UNSTOP_ADJUST = '測定機能が旋回中なので解けません'
export const S21_ABORT_NONE = '取り消す行き先がありません（移動中・一時停止中・呼び寄せの位置指定中に押せます）'
export const S21_NO_TARGET = '対象を選んでから記録できます'
export const S21_WHERE_REMAIN = (m) => `残り ${m.toFixed(1)} m`
export const S21_WHERE_AT_PANEL = (name) => `${name} に到着`
export const S21_WHERE_TO = (name) => `${name} へ`
export const S21_SUMMON_POS = '呼び寄せの位置'
export const S21_WIZ_STEP1 = '機体に来てほしい場所に立つ'

// ---------------------------------------------------------------- S-50 設定（WS-9X） ----
// screens/S50Settings.jsx の表示文字列。Spec-webui.md §3.15 のタブ構成。
export const S01_SETTINGS = '設定'            // S-01「保守・設定」カードのボタン
// brief-UI-S21-entry: S-01「試験場」の「試験」ボタン（mockup 555 行の文言どおり。
// S-21 は FSM のモードではないので PREP のようなモード遷移ボタンではない）。
export const S01_ONSITE_TEST = '試験（当日）'
// 8-g P5a-ui: S-01 の「自律測定」の群のボタン表示。modeLabel（自律測定）と
// 一致するが、ボタンの文字は画面の台帳（i18n/screens.js）で保つ。
export const S01_MEASURE = '自律測定'
// S-01「自律測定」の理由表示（W-4 を出さない場面の文言は i18n/reasons.js）。
// ここは許容ダイアログ（W-4）の見出し・ボタンと、理由を添える行の文言。
export const S01_PERMIT_TITLE = '自律動作を許可しますか'
export const S01_PERMIT_NO = '許可しない'
export const S01_PERMIT_YES = '許可する'
export const S01_MEASURE_NO_LINK = '測定機能と通信できないため自律測定に入れません'
// brief-onsite-fix A: 画面の無いモードで S-01 が出ているとき、ui.finish で IDLE に戻す導線。
export const S01_FINISH_ESCAPE = '終了して待機に戻る'
// 1b-11 SG-B13: 教示 2 種は保管場所起点（Spec-transit.md §0.6・§3.5）。
// 判定は人の責任なので S-01 に常時出す（DetailedDesign-transit.md §0.4）。
export const S01_TEACH_NOTE = '教示は保管場所から開始してください（復路では教示できません）'
// ------------------------------------------------------------- S-60 自律測定 ----
// Spec-webui.md §3.16 / DetailedDesign-measure.md §6.2 の P5a-ui の決まり。
// 置くのは「測定機能の画面へ」「自律測定を終了」「手動」と状態の表示だけ
// （行き先選び・設定・「走行」は置かない。走行は測定機能の画面の meas.start）。
export const S60_OPEN_MEASURE = '測定機能の画面へ'
export const S60_FINISH = '自律測定を終了'
export const S60_MANUAL = '手動'
export const S60_STATE_WAIT = '指示待ち'
// 自律測定を終了する前の腕の格納の確認（W-4。SM-3.1.1-18）。
export const S60_ARM_TOGGLE_TITLE = '腕の格納の確認'
export const S60_ARM_QUESTION = '測定機構の腕が格納位置にあることを確かめましたか'
export const S60_ARM_CANCEL = 'やめる'
export const S60_ARM_OK = 'メインメニューへ'
// ------------------------------------------------------------- S-21 測定機能へ ----
// 8-g P2-ui: S-21 の「測定機能へ」（停止命令）・WORKING の表示・「停止を解く」。
// Spec-webui.md §3.11 / DetailedDesign-measure.md §6.3。
export const S21_MEASURE_GO = '測定機能へ'
export const S21_OPEN_MEASURE = '測定機能の画面へ'
export const S21_WORKING_STATE = '測定中（停止命令）'
export const S21_WORKING_UNLOCK = '停止を解く'
export const S21_WORKING_UNLOCK_OK = '解く'
export const S50_BACK = '戻る'
export const S50_SEC_RUN = '速さとブレーキ'
export const S50_SEC_LOC = '再生の位置合わせ'
export const S50_SEC_NOTIFY = '知らせる'
export const S50_SEC_SCREEN = '画面'
export const S50_SEC_LINK = 'つなぎ先'
export const S50_SEC_LOG = '異常の履歴'
export const S50_SEC_BLIND = 'LiDAR 死角'
export const S50_SEC_DEV = '開発モード'
export const S50_WHEN_NEXT_BOOT = '次の起動から'
export const S50_WHEN_MAP_RELOAD = '次に地図を読み直したときから'
export const S50_WHEN_NOW = 'すぐ'
export const S50_HELP_TITLE = 'ヘルプ表示'
export const S50_HELP_SHOW = '出す'
export const S50_HELP_HIDE = '出さない'
export const S50_TAB_GENERAL = '一般'
export const S50_TAB_DISPLAY = '表示'
export const S50_TAB_DEV = '開発モード'
// 変更可能なのは停止中（IDLE・PREP の地図作業中・非ジョグ）のときだけ
// （config_manager がサーバ側で同じ条件を再確認する。1b-5）。
export const S50_GUARD = '停止中（IDLE・PREP の地図作業中）のときだけ変更できます（今は変更不可）'
export const S50_SAVE_YAML = 'YAML に保存'
export const S50_SAVING = '保存中…'
export const S50_SAVED = '保存しました'
export const S50_SAVE_FAILED = '保存に失敗しました'
// 速さとブレーキの保存の結果が食い違うとき、どちらの結果かを前に付ける（「保存」の左）。
export const S50_STATUS_PRESET = '速さ'
export const S50_STATUS_BRAKE = 'ブレーキ'
export const S50_LOAD_FAILED = '現在値を取得できませんでした'
// 一般タブ: 3 セクション見出し
export const S50_SEC_FOLLOW = '軌跡追従（follow_planner_mapless）'
// 一般タブの区画切替（短い名前。見出しの方は上の S50_SEC_*）
export const S50_SEC_FOLLOW_TAB = '軌跡追従'
export const S50_SEC_LIDAR_TAB = 'LiDAR 死角'
export const S50_SEC_SLAM_TAB = '自己位置推定'
export const S50_SEC_PRESET_TAB = '速度プリセット'
export const S50_SEC_LIDAR = 'LiDAR 死角マスク（lidar_filter）'
// 死角マスクは S-50 では編集しない（2026-10-02 Spec-webui.md §3.15）。
// 変更は校正 S-40 の「LiDAR 死角」だけ。ここは今の値の表示と導線だけを置く。
export const S50_BLIND_GOTO_CALIB = '校正で変更する'
export const S50_BLIND_NOTE =
  '今の死角マスクの表示だけです。変えるときは校正（S-40 の「LiDAR 死角」）で行います'
  + '（上限の検査・安全判定への同時反映・履歴が付きます）。'
export const S50_SEC_SLAM = '再生の自己位置推定'
export const S50_SLAM_NOTE =
  '変更は「YAML に保存」してから、次に「この経路で進む」を押したときに有効になります'
  + '（SLAM がその場では読み直さないため）。補正頻度を上げる＝間隔を小さく、'
  + '廊下でのずれに強くする＝探索窓を広げる。'
// SG-B8: 速度プリセット区画（/params/set 経由。次の起動から効く）。
export const S50_SEC_PRESET = '速度プリセットの割合'
export const S50_PRESET_NOTE =
  '「保存」は走行中の値に触れません。次の起動から有効になります'
  + '（再起動後に反映）。保存済みでまだ効いていない値は「次の起動から」で示します。'
  + '低速≦中速≦高速でなければ保存できません（高速の上限は 100%）。'
// いつ効くかは横の印（「次の起動から」など。P6）が言うので、ボタンは「保存」だけ（モックアップ）
export const S50_PRESET_SAVE = '保存'
export const S50_REASON_LABEL = '変えた理由'
// 速度の段の割合の下に添える（D131）。速さが求められないときは % だけ
export const S50_PRESET_PERCENT = (pct, mps) => (mps == null ? `${pct} %` : `${pct} %（手動走行で約 ${mps} m/s）`)
export const S50_PRESET_NEXT_PREFIX = '次の起動から'
// 一般タブ: 機体のスピーカー（Spec-safety §11。周囲への報知。実行中に変えられる）
export const S50_SEC_SPEAKER_TAB = 'スピーカー'
export const S50_SEC_SPEAKER = '機体のスピーカー（周囲への報知）'
export const S50_SPEAKER_NOTE =
  '自律で走っている間・塞がれ待ち・接近警告のときに機体から音が出ます。'
  + '変えた値は機体に残り、再起動後も維持します。'
export const S50_SPEAKER_ON = 'スピーカー ON'
export const S50_SPEAKER_OFF = 'スピーカー OFF'
export const S50_SPEAKER_VOLUME = '音量'
export const S50_SPEAKER_MANUAL_CHIME = '手動でも鳴らす'
export const S50_SPEAKER_TEST = '試しに鳴らす'
export const S50_SPEAKER_TEST_SENT = '鳴らしました'
export const S50_SPEAKER_SEND_FAILED = '送信できませんでした'
export const S50_SPEAKER_NO_REPLY = 'スピーカー応答なし（走行は止まりません）'
export const S50_SPEAKER_PLAYING = '再生中'
// SG-C14: 自動ブレーキの既定（場外の手動・場内）。S-50 で変えた既定は
// 再起動後も維持する（/params/set 経由。次の起動から効く）。
export const S50_SEC_BRAKE_TAB = '自動ブレーキ'
export const S50_SEC_BRAKE = '自動ブレーキの既定'
export const S50_BRAKE_NOTE =
  '場外の手動は既定 OFF（警告のみ）、場内は既定 ON（Spec-safety §2.1）。'
  + '「保存」は走行中の値に触れません。次の起動から有効になります。'
  + '自律系の無効化不可・ゾーン不明時の ON は変わりません（安全側）。'
export const S50_BRAKE_OUTDOOR = '場外の手動'
export const S50_BRAKE_INDOOR = '場内'
export const S50_BRAKE_OFF = 'OFF'
export const S50_BRAKE_ON = 'ON'
// S-21 の「カメラ」ボタンの開く先（2026-11-20。/params/set 経由。次の起動から効く）。
export const S50_SEC_CAMERA_TAB = 'カメラ'
export const S50_SEC_CAMERA = 'カメラ機能の画面の場所'
export const S50_CAMERA_NOTE =
  '試験画面（S-21）の「カメラ」ボタンが別タブで開く先です。'
  + 'カメラの IP は機体の通信装置が配るので、現場で変わったらここで直します。'
  + '「保存」は走行中の値に触れません。次の起動から有効になります。'
  + 'http:// か https:// で始まるものだけ保存できます。'
export const S50_CAMERA_URL_LABEL = 'アドレス（http:// または https:// で始めます）'
export const S50_CAMERA_BAD_URL = 'http:// または https:// で始まるアドレスにしてください'
// SG-C14: 速度プリセット 3 段階の順序（低速≦中速≦高速、高の天井は 100%）。
// 違反は保存不可。キーは ros/presetOrder.js の presetOrderError と揃える。
export const S50_PRESET_ORDER_REASONS = {
  below_min: '割合は 0.05 以上にしてください',
  over_ceiling: '高速は 100%（1.0）以下にしてください',
  low_gt_mid: '低速は中速以下にしてください',
  mid_gt_high: '中速は高速以下にしてください',
}
// 表示タブ: 文字サイズ
export const S50_FONT_TITLE = '文字サイズ'
export const S50_FONT_NORMAL = '標準'
export const S50_FONT_LARGE = '大'
export const S50_FONT_XLARGE = '特大'
// SG-C14: 表示タブ（タブレットの音の出す／出さない・縦横の固定 3 択・コストマップ表示/非表示）。
// いずれもブラウザに記憶され、すぐ反映される（機体を動かさない表示だけの設定）。
export const S50_VOICE_TITLE = 'タブレットの音'
export const S50_VOICE_ON = '出す'
export const S50_VOICE_OFF = '出さない'
export const S50_VOICE_TEST = '試しに鳴らす'
export const S50_VOICE_TEST_OFF = '「出す」にすると鳴らせます'
export const S50_VOICE_UNAVAILABLE = 'この端末では音を出せません'
export const S50_ORIENTATION_TITLE = '縦横の固定'
export const S50_ORIENTATION_AUTO = '自動'
export const S50_ORIENTATION_PORTRAIT = '縦固定'
export const S50_ORIENTATION_LANDSCAPE = '横固定'
export const S50_COSTMAP_TITLE = '地図の表示項目'
export const S50_COSTMAP_SHOW = 'コストマップ表示'
export const S50_COSTMAP_HIDE = 'コストマップ非表示'
// 開発モードタブ
export const S50_DEV_TITLE = '開発モード'
export const S50_DEV_ENABLE = '開発モードを有効にする'
export const S50_DEV_DISABLE = '開発モードを無効にする'
export const S50_DEV_NOTE =
  'ON にしただけでは通常運用と同じです。外したい項目を下で選んでください。'
  + '状態の正本は機体側（/system/dev_mode）にあり、この画面はそれを表示します。'
// 項目ごとの選択（WP-DEV-01B §2。一括トグルにしない）
export const S50_DEV_ITEMS_TITLE = '無視する警告（項目ごと）'
export const S50_DEV_ITEM_LINK = '機器未接続・通信不通'
export const S50_DEV_ITEM_LINK_DESC = '起動時の機器確認を進める（INIT/CHECK→IDLE）'
export const S50_DEV_ITEM_LIDAR_FAULT = 'LiDAR 切断のフォルト'
export const S50_DEV_ITEM_LIDAR_FAULT_DESC = 'LIDAR_LOST を出さない（出ていれば解除する）'
export const S50_DEV_ITEM_SCAN_STOP = 'LiDAR 無しの手動停止'
export const S50_DEV_ITEM_SCAN_STOP_DESC =
  'LiDAR が無くても手動走行と始業点検のモーター確認ができる。速度上限は通常と同じ。障害物は見えず自動では止まらないので注意。自律走行は止まったまま'
export const S50_DEV_ITEM_BATTERY = 'バッテリー電圧低下'
export const S50_DEV_ITEM_OPCHECK = '始業点検の総合 NG'
export const S50_DEV_ITEM_OPCHECK_DESC =
  '選ぶと起動時の自動点検の警告を出さなくなります（判定自体は止めません）'
export const S50_DEV_ITEM_AUTO_BRAKE = '自律系・場内の自動ブレーキ OFF'
export const S50_DEV_NO_GATE =
  '※ バッテリーは選んでも今は何も起きません（止める側の仕組みが未実装のため。選択だけ記録されます）'
// いま何を無視しているか（WP-DEV-01B §3）
export const S50_DEV_EFFECTIVE_TITLE = 'いま無視しているもの'
export const S50_DEV_NONE = 'なし（通常運用）'
export const S50_DEV_ESTOP_UNKNOWN =
  '※ 物理非常停止ボタンの状態は未受信です（ESP32 不在）。押下が分かれば起動確認は止まります'
// Spec-safety.md §10（2026-09-23 改定）: 開発モードで無視できない制限は定めない。
// 選んだ項目だけが外れ、項目の無いもの（非常停止など）は通常どおり効く。
export const S50_DEV_SCOPE_NOTE =
  '※ 外れるのは選んだ項目だけです。項目の無いもの（非常停止ボタン・ESP32 のウォッチドッグなど）は通常どおり効きます'
export const S50_DEV_SEND_FAILED = '機体への送信に失敗しました'

// ---------------------------------------------------------------- S-30 (始業点検) ----
// WP-UI-08 / WP-MAINT-01。Spec-webui.md §3.12、DetailedDesign-maintenance.md §2。
// 日本語は i18n だけに置く（screens/S30Opcheck.jsx・parts/HoldButton.jsx・
// parts/WheelSpeedView.jsx はこの定数だけを参照する）。
export const S30_ITEM_LABELS = {
  ESTOP: '非常停止ボタン',
  MOTOR: 'モーター・エンコーダ',
  IMU: 'IMU',
  LIDAR: 'LiDAR',
}
export const S30_ITEM_ORDER = ['ESTOP', 'MOTOR', 'IMU', 'LIDAR']

export const S30_LIST_TITLE = '始業点検'
export const S30_COL_ITEM = '項目'
export const S30_COL_RESULT = '結果'
export const S30_OVERALL_TITLE = '総合'
export const S30_RESULT_UNKNOWN = '未確認'
export const S30_RESULT_OK = '正常'
export const S30_RESULT_WARN = '要確認'
export const S30_RESULT_NG = 'NG'
export const S30_RESULT_RUNNING = '確認中'
// 結果 -> pill の色クラス（.pill ok/warn/ng。tone 無しは既定色）。
export const S30_RESULT_TONE = { OK: 'ok', WARN: 'warn', NG: 'ng' }

export function s30OverallLabel(results) {
  const values = S30_ITEM_ORDER.map((item) => results?.[item]?.result)
  if (values.some((r) => r === 'NG')) {
    const n = values.filter((r) => r === 'NG').length
    return `総合: 要修理 ${n} 件`
  }
  if (values.some((r) => r === 'WARN')) {
    const n = values.filter((r) => r === 'WARN').length
    return `総合: 要確認 ${n} 件`
  }
  if (values.every((r) => r === 'OK')) return '総合: すべて正常'
  return '総合: 未確認の項目があります'
}

export const S30_DETAIL_PLACEHOLDER = '項目を選んでください'
export const S30_ABORT = '中断（一覧へ戻る）'
export const S30_ABORT_NOTE = '結果は記録しません。左の一覧から別の項目を選ぶと切り替わります'
export const S30_DETAIL_RUNNING_OTHER = '別の項目を確認中です'
export const S30_GOTO_CALIB = '校正へ'
// 判定の保持表示（Spec-webui §3.12「結果」）。「戻る」を押すまで消さない。
export const S30_RESULT_BACK = '戻る'
// 判定の根拠（Spec-webui §3.12「判定の根拠」/ 2026-10-13 決定）。機体が basis_json に
// 載せるキー -> 日本語。結果には「測った値 ／ 基準」を並べ、基準を満たさなかった項目を強調する。
export const S30_BASIS_TITLE = '判定の根拠'
export const S30_BASIS_VALUE = '測定値'
export const S30_BASIS_THRESHOLD = '基準'
export const S30_BASIS_UNMEASURED = '測れず'
export const S30_BASIS_LABELS = {
  coverage_gap_deg: '無効帯の最大幅',
  scan_period_s: '受信周期',
  blind_offset_deg: '死角のズレ',
  scan_alive: 'スキャンの受信',
  imu_alive: 'IMU の受信',
  imu_bias: '静止時のバイアス',
  imu_max_wz: '最大角速度',
  calib_sys: '校正 sys',
  calib_gyro: '校正 gyro',
  calib_accel: '校正 accel',
  calib_mag: '校正 mag',
}
const S30_BASIS_UNITS = { deg: '°', s: ' 秒', 'rad/s': ' rad/s', '': '' }
const S30_BASIS_DECIMALS = { deg: 1, s: 2, 'rad/s': 3, '': 0 }
function s30BasisNum(v, unit) {
  const d = S30_BASIS_DECIMALS[unit] ?? 2
  // rad/s は 0.000 のように桁を揃える。それ以外は末尾の 0 を落とす（20.0 -> 20）。
  return unit === 'rad/s' ? v.toFixed(d) : String(Number(v.toFixed(d)))
}
export function s30BasisValueText(b) {
  if (b.value == null) return S30_BASIS_UNMEASURED
  return `${s30BasisNum(b.value, b.unit)}${S30_BASIS_UNITS[b.unit] ?? ` ${b.unit}`}`
}
export function s30BasisThresholdText(b) {
  if (b.threshold == null) return ''
  const n = `${s30BasisNum(b.threshold, b.unit)}${S30_BASIS_UNITS[b.unit] ?? ` ${b.unit}`}`
  // 例: 「20° 未満」「2 秒以内」「3 以上」（単位が秒・rad/s のときは詰める）
  const sp = b.unit === 's' || b.unit === 'rad/s' ? '' : ' '
  if (b.cmp === 'lt') return `${n}${sp}未満`
  if (b.cmp === 'ge') return `${n}${sp}以上`
  return `${n}${sp}以内`
}
export const S30_GOTO_REPAIR_NOTE = '故障診断へ移動します'
export const S30_RECHECK = 'もう一度確認する'

// 項目 1: ESTOP（DetailedDesign-maintenance.md §2.2 の 4 段）。
export const S30_ESTOP_STEP1 = '非常停止ボタンを押してください'
export const S30_ESTOP_STEP2 = '押されていることが画面に出ています。実物と一致していますか'
export const S30_ESTOP_STEP3 = '非常停止ボタンを解除してください'
export const S30_ESTOP_STEP4 = '解除されたことが画面に出ています。一致していますか'

// 項目 2: MOTOR（DetailedDesign-maintenance.md §2.3）。
export const S30_MOTOR_FORWARD = '前'
export const S30_MOTOR_BACK = '後'
export const S30_MOTOR_LEFT = '左'
export const S30_MOTOR_RIGHT = '右'
export const S30_MOTOR_MEANINGS = '前＝前に進む／後＝後ろに進む／左＝その場で左に回る／右＝その場で右に回る'
export const S30_MOTOR_CMD_L = '指令(左)'
export const S30_MOTOR_CMD_R = '指令(右)'
export const S30_MOTOR_MEAS_L = '実測(左)'
export const S30_MOTOR_MEAS_R = '実測(右)'

// 項目 3/4: IMU・LIDAR は /opcheck/status の内容（判定と理由）をそのまま出す。
export const S30_STATUS_DETAIL_TITLE = '判定の詳細'
export const S30_STATUS_WAITING = 'データ待ち…'
// 確かめている間。数秒で終わることを先に言い、知らせが止まったら次にすることを出す（Spec-webui.md §3.12）。
export const S30_STATUS_MEASURING = '測っています（数秒で結果が出ます）'
export const S30_NO_REPLY =
  '点検の応答がありません。「やめる」で一覧へ戻ってやり直してください。続くときは、PC の start.sh を Ctrl+C で止めて起動し直してください'
// SG-C13: IMU の校正状態・LiDAR のライブスキャンと死角マスク（Spec-checks.md §2.4 #3・#4）
export const S30_IMU_CALIB_TITLE = '校正状態（3 が校正済み）'
export const S30_IMU_CALIB_LABELS = { sys: 'sys', gyro: 'gyro', accel: 'accel', mag: 'mag' }
export const S30_LIDAR_VIEW_TITLE = '生スキャン（灰色の扇＝死角マスク、濃い点＝マスクの内側）'
export const S30_LIDAR_NO_SCAN = 'スキャン待ち…'
export const S30_LIDAR_MASK_UNKNOWN = '死角マスクを取得できませんでした'


// ---- UIR-P7（Spec-webui §3.12・§3.13・§3.14。モックアップ check/calib と同じ語）----
export const S30_BACK = '戻る'
export const S30_CONFIRM = '確かめる'
export const S30_ABORT2 = 'やめる'
export const S30_GOTO_REPAIR = '故障診断へ'
export const S30_COUNTS_TITLE = '結果の数'
export const S30_LIDAR_KEEP_AWAY = '機体から 1 m 以上離れてください'
// 選んだ項目の手順文（Spec-checks.md §2.4。モックアップ CHECK_STEPS と同じ文）。
export const S30_STEPS = {
  ESTOP: ['「確かめる」を押す', '非常停止ボタンを押す', '画面の「押す」に印が付いたら、実物と見比べる', 'ボタンを回して戻す', '「戻す」に印が付いたら、実物と見比べる'],
  MOTOR: ['機体のまわりを空けて「確かめる」を押す', '前・後・左・右を 1 つずつ押し続ける（押している間だけ動く）', '機体が動いたかを目で見る', '4 方向とも指令と実測が合えば印が付く'],
  IMU: ['機体を動かさずに「確かめる」を押す', '止まったまま待つ（ジャイロのずれを測る）', 'だめなら IMU の校正へ'],
  LIDAR: ['「確かめる」を押す', '機体から 1 m 以上離れてください', '図の柱の位置と実物の柱を見比べる', '死角がずれていれば LiDAR の死角の校正へ'],
}
// いまの段（0始まり）。実行中だけ 1 へ進み、押下・解除の進みで動く。
export function s30StepIndex(item, { running, sawPress, sawRelease, answered }) {
  if (item === 'ESTOP' && running) return !sawPress ? 1 : !answered?.press ? 2 : !sawRelease ? 3 : 4
  if (!running) return 0
  return 1
}
export const S31_ABORT = 'やめる'
export const S31_TO_CHECK = '始業点検へ戻る'

// ---------------------------------------------------------------- S-31 (故障診断) ----
export const S31_TITLE = '故障診断'
export const S31_INTRO = '始業点検で NG が検出されました。修理が必要です。'
export const S31_SYMPTOM_TITLE = '症状'
export const S31_NO_SYMPTOM = '症状の情報がありません（画面を開き直した可能性があります）'
export const S31_BACK_TO_LIST = '一覧へ戻る'
export const S31_HINTS_TITLE = 'チェック手順'
export const S31_HINTS_NOTE = 'この画面は診断結果を示すだけです。修理は人が行い、直ったら「一覧へ戻る」で始業点検をやり直してください。'

// ---------------------------------------------------------------- S-30 → S-40 の誘導 ----
 // S-30 の「校正へ」から S-40 に入ったとき、CALIB/LIST で 1 回だけ出す案内
 // （計画書 §6 #11。受け渡しは screens/calibGuide.js の { from, result, target }）。
 // 自動で開始しない（開始は人が押す。Spec.md SD-8）ので「「開始」を押して」と書く。
 // WARN（IMU・LiDAR の要確認）から来ることもあるので結果を見て言い換える
 // （IMU の NG は故障診断へ行き、ここには来ない。opcheck_runner.py 参照）。
export function s40CalibGuideText(guide) {
  const op = S30_ITEM_LABELS[guide?.from] ?? guide?.from ?? ''
  const item = S40_ITEM_LABELS[guide?.target] ?? guide?.target ?? ''
  const word = guide?.result === 'WARN' ? '要確認' : 'NG'
  return `始業点検の${op}が${word}でした。「${item}」の「開始」を押して校正してください。`
}

// S-50 のフォルト履歴タブ（Spec-webui.md §3.15。2026-10-12）。
export const S50_TAB_FAULT_HISTORY = 'フォルト履歴'
