// i18n/states.js — sub-state and shell-chrome display text.
// Examples in DetailedDesign-webui.md §7 ("対象選択中" / "確認中" / "走行中" /
// "一時停止中") come from this table. Screen-level wording refinements land in
// WP-UI-02+; this covers the generic state tokens the shell itself can see.
export const STATE_NAMES = {
  NONE: '',
  CHECK: '確認中',
  PAUSE: '一時停止中',
  // #40: 「向く」を押して対象の方を向いている間。札を出さないとヘッダが空になる。
  CONFIRM: '向いている',
  // WP-TRANSIT-04: 教示（追従）の一時停止中の「向く」。PAUSE と同じ見せ方。
  CONFIRM_PAUSE: '一時停止中',
  RUN: '走行中',
  REC: '記録中',
  NAV: '移動中',
  MAPPING: '地図作成中',
  SELECT: '対象選択中',
  // UIR-F1（D106・モックアップの札）: 選んでいる途中・一覧を見ているだけの平常の状態は札を出さない
  // （Spec-webui §0 原則 10「平常のときは何も出さない」。モックアップ S-12/S-13/S-14 の経路選択・
  // S-30/S-40 の一覧に札が無い）。
  ROUTE_SEL: '',
  DEV_CHECK: '機器確認中',
  SETUP: '準備中',
  POINT: '位置指示中',
  LIST: '',
  // UIR-F1: 教示再生の位置合わせ（モックアップ S-14 search の札）
  LOCALIZE: '位置合わせ中',
  // UIR-F1: 配電盤の前で止まっている（モックアップ S-21 panel の札「配電盤前」）
  IDLE_P: '配電盤前',
  // UIR-P3: 試験（当日）のサブ状態（モード×状態）。札の語はモックアップの札に合わせる
  // （待機中・移動中・一時停止中・経路待ち・配電盤前・測定中・旋回中・位置指示中・退避待ち）。
  // Spec-webui §8・§8.1: 内部の記号（IDLE_H など）を画面に出さない。
  IDLE_H: '待機中',
  ALIGN: '配電盤前',
  ADJUST: '旋回中',
  // WP-UI-06: PREP のサブ状態（th_state/config/transitions.yaml T-PREP-01〜15）。
  // stateLabel(state) のフォールバック（生トークン表示）を避けるために足す。
  REGISTER: '登録中',
  SAVED: '保存済み',
  // 2026-12-15（SM-3.1.2-016・-153）: 経路と地図の書き出し中（終わったら SAVED／IDLE）
  SAVING: '保存中',
  SAVING_EXIT: '保存中',
  // D112: 教示の「終了」で保存の確認を待っている間（W-4 が前面に出る）
  FINISH: '保存の確認中',
  RETURN: '待機場所へ移動中',
  EDIT: '地図編集中',
  // WP-UI-07: S-21 試験のサブ状態（transitions.yaml T-ATP-01/02・T-SUM-01/05）。
  WORKING: '測定中',
  WAIT_CLEAR: '退避待ち',
  // 8-g P5a-ui: 自律測定（AUTO_MEASURE）のサブ状態（Spec-modes.md SM-3.1.2-120）。
  // PAUSE は既存の「一時停止中」をそのまま使う（仕様 §3.16 の「一時停止」）。
  WAIT: '指示待ち',
  // T-PNAV-04/T-HNAV-04（evt.blocked）。stop-banner（STOP_REASON_LABELS.blocked）
  // が詳しい理由を出すので、ここは短い状態語のみ。
  BLOCKED: '経路待ち',
  // WP-UI-08: OPCHECK のサブ状態（transitions.yaml T-OPC-01〜08）。
  RUNNING_CHECK: '確認中',
  // 画面名称（S-31 故障診断）と同じ語なので札を出さない（Spec-webui §1.3 D88）
  REPAIR: '',
  // UIR-P7: 校正の段階（T-CAL-01〜09）。札には記号（S1〜S4）を出さない（Spec-webui §8）。
  // どの段でも「校正中」の一語。モード名はヘッダの画面名が示している。
  S1: '校正中',
  S2: '校正中',
  S3: '校正中',
  S4: '校正中',
}

export const UNKNOWN_STATE_LABEL = '不明'

export function stateLabel(stateName) {
  if (!stateName) return UNKNOWN_STATE_LABEL
  // Spec-webui §8・§8.1: 表に無い内部の記号を画面に出さない（札は出さない）。
  return STATE_NAMES[stateName] ?? ''
}

// 状態の札の色（Spec-webui §3.3.1）。札に出す語は STATE_NAMES が正。
// go=緑（進む・移動中。機体が自分で動くときだけ）/ neutral=白灰黒（記録中・一時停止・地図作成中）/
// warn=黄（注意）/ estop=赤に黄の地（非常停止中）/ none=札を出さない。
export const STATE_CHIP_TONE = {
  NONE: 'none',
  RUN: 'go', NAV: 'go', RETURN: 'go', ALIGN: 'go', ADJUST: 'go',
  PAUSE: 'neutral', CONFIRM_PAUSE: 'neutral', CONFIRM: 'neutral', REC: 'neutral', CHECK: 'neutral', SETUP: 'neutral',
  LIST: 'neutral', IDLE_P: 'neutral', IDLE_H: 'neutral', SAVED: 'neutral', FINISH: 'neutral', SAVING: 'neutral', SAVING_EXIT: 'neutral', WORKING: 'neutral',
  MAPPING: 'neutral', // 地図作成中は中立の札。緑は機体が自分で動く（進む）ときだけ（§3.3.1）。
  // UIR-F1: 経路待ち・退避待ちは中立の札（モックアップ S-21 blocked・waitclear。注意の黄は地図の
  // 塞いでいる所と W-5 の窓が受け持つ。Spec-webui §3.3.1）
  BLOCKED: 'neutral', WAIT_CLEAR: 'neutral', LOCALIZE: 'neutral',
  REGISTER: 'neutral', EDIT: 'neutral',
  SELECT: 'neutral', ROUTE_SEL: 'neutral', DEV_CHECK: 'neutral', POINT: 'neutral',
  RUNNING_CHECK: 'neutral', REPAIR: 'neutral',
  S1: 'neutral', S2: 'neutral', S3: 'neutral', S4: 'neutral',
}

export function stateChipTone(stateName) {
  if (!stateName || stateName === 'NONE') return 'none'
  return STATE_CHIP_TONE[stateName] ?? 'neutral'
}

export const AUTO_BRAKE_OFF_LABEL = '自動ブレーキなし'
export const ZONE_LIMIT_LABEL = '速度制限'

// §6.2 fail-safe banner: shown in the header when /system/state stops arriving.
export const DISCONNECTED_LABEL = '制御系と通信できません'
export const CONNECTED_LABEL = '正常'

// Project branding text (kept out of shell/ files per U-4).
export const PROJECT_NAME_JA = '高見舎プロジェクト'

// Zone: 試験場内のときだけ「速度制限」とだけ出す（Spec-webui §1）。
// 場外・対象外では出さない。
export const ZONE_LABELS = {
  IN:  { long: '速度制限', short: '速度制限' },
  OUT: { long: '試験場外', short: '場外' },
  NA:  { long: '対象外', short: '対象外' },
}

export const DEV_MODE_LABEL = { long: '開発モード', short: '開発' }

// Marker substring slam_control embeds in its /slam_control/last_result
// text when a discard succeeded ("OK: ... 破棄 ..."). Kept here (not
// literally in ros/useRosbridge.js) so U-4's "no Japanese outside i18n/"
// check on src/ros/ stays true even though this is matched against another
// node's wire text, not shown in the UI.
export const SLAM_DISCARD_MARKER = '破棄'

// Header fault badge shown after W-1 is dismissed without being resolved
// (DetailedDesign-webui.md §6.2: "non-display doesn't require resolution").
export const REOPEN_WINDOW_LABEL = '再表示 ▲'
export const ESTOP_ACTIVE_LABEL = '非常停止中'
// UIR-F1（モックアップ abAlert）: 非常停止の間、ヘッダ下段の文は札（非常停止中）と同じ語を並べず、
// どこで押されたかを言う。機体のボタンも「非常停止」として出す（「手押し」の語を出さない。D46）
export const ESTOP_CAUSE_UI = '画面の非常停止'
export const ESTOP_CAUSE_HW = '機体の非常停止ボタン'

// DetailedDesign-safety.md §8.3 / WP-UI-02: Wi-Fi AP is a single point of
// failure; S-00 shows it as a device-list row, the header carries the same
// note as a tooltip (no extra layout width, so it can't break U-10's
// "header never wraps past 2 rows").
export const AP_SPOF_NOTE = 'Wi-Fi AP は単一障害点です'

// Release bar (bottom-fixed; distinct wording from the header estop button
// per §2.2 — it must not be mistaken for the same control).
export const ESTOP_RELEASE_NOTE = '非常停止中です。解除するには下のボタンを押してください。'
export const ESTOP_RELEASE_BUTTON = '非常停止を解除する'
export const ESTOP_BUTTON_LABEL = '非常停止'

// W-1 / W-2 window chrome.
export const WIN_HIDE_LABEL = '非表示'
export const WIN_RESUME_YES = 'はい'
export const WIN_RESUME_NO = 'いいえ'
export const WIN_RESUME_ACK = '確認'
// UI 非常停止（重大フォルト無し）解除後の 2 択（2026-09-01。SM-3.1.1-11）
export const WIN_ESTOP_RESUME_PREV = '元のモードに戻る'
export const WIN_ESTOP_TO_MENU = 'メインメニューへ'
export const WIN_ESTOP_TITLE = '非常停止'
export const WIN_ESTOP_BODY = '非常停止ボタンが押されました。速度指令をゼロにしています。'
export const WIN_ESTOP_HINT = '解除は画面下端の解除バーから。解除できたら「確認」を押してください。走行は再開しません。'
// fault 起因の ESTOP（DRIVE_RUNAWAY 等）。「ボタンが押された」ではないので別文言（#1）。
export const WIN_ESTOP_SYSTEM_TITLE = '安全のため停止しました'
export const WIN_ESTOP_SYSTEM_BODY = '安全監視が異常を検知し、速度指令をゼロにしています。'
export const WIN_ESTOP_SYSTEM_HINT = '原因が解消したら「確認」を押してください。走行は再開しません。'
// WS-9O (2026-09-04): フォルト起因でも元のモードへ戻れるようになった。戻り先は
// 停止状態なので、走り出すにはもう一度「再生」を押す必要がある（Spec-safety.md §3.5.2）。
export const WIN_ESTOP_SYSTEM_HINT_RESUMABLE =
  '原因は解消しました。「確認」を押すと元のモードの停止した状態に戻ります。走行は再開しません。'

// W-1 generalized to fault-caused PAUSE, not just ESTOP (DetailedDesign-wp1.md
// WP-UI-01 §11 "W-1 の一般化" -> WP-UI-02). The body text itself (cause and
// remedy) comes from i18n/faults.js, keyed by FaultStatus.fault_type.
export const WIN_FAULT_TITLE = '異常が発生しました'
export const WIN_FAULT_HINT = '原因を取り除いてください。解消したら「確認」を押してください。走行は再開しません。'
export const WIN_RESOLVED_LABEL = '解消しました'
export const WIN_RELEASED_LABEL = '解除しました'
export const WIN_ESTOP_RESOLVED_TITLE = '非常停止を解除しました'
export const WIN_FAULT_RESOLVED_TITLE = '異常が解消しました'
// 1b-1 SG-A12: 走行中に操作端末が離れた一時停止。フォルトでは無いので
// 最初から「再開しますか」の形で出す（Spec-safety.md §6.2.2）。
export const WIN_PRESENCE_TITLE = '一時停止しました'
export const WIN_PRESENCE_BODY = '操作端末が離れたため一時停止しました。「確認」を押すと閉じます。走行は再開しません。'
// 試験準備の自動帰還の一時停止（ジョグ・非常停止から戻った場合など。理由は問わない）。
export const WIN_PREP_PAUSE_TITLE = '一時停止しました'
export const WIN_PREP_PAUSE_BODY = '自動帰還を一時停止しています。「確認」を押すと地図作成に戻ります。'
export const WIN_CARRY_TITLE = '非常停止'
export const WIN_CARRY_BODY = '非常停止ボタンが押されています。機体を動かさないでください。'
// W-4 保存確認（教示の記録。1b-7 SG-B3）。ask_save（記録途切れ）／
// ask_save_if_unsaved（「終了」で未保存あり）で開く。はい→ ui.save（保存）、
// いいえ→ ui.discard（破棄。同名の既存経路は押し出さない）。
export const WIN_SAVE_TITLE = '記録を保存しますか'
// 本文は記録の名前の 1 行（モックアップの「経路 4　8.6 m」。UIR-F4）
export function WIN_SAVE_BODY(routeDisplay) {
  return routeDisplay || '教示の記録'
}
// A-16（SM-3.1.1-10）: 「終了」の未保存に試験場内地図（試験準備で作った地図とピン）を含む。
export const WIN_SAVE_TITLE_MAP = '試験場内の地図を保存しますか'
export const WIN_SAVE_TITLE_BOTH = '保存していないものがあります'
export const SAVE_ASK_FAILED = '保存（破棄）できませんでした。もう一度試してください'
export function WIN_SAVE_BODY_MAP({ routeId, route, routeDisplay }) {
  const map = '試験場内の地図（ピンを含む）が保存されていません。' +
    '保存しないと、次に使うときは地図とピンを作り直すことになります。' +
    '破棄すると今回作った地図とピンは捨てられます。'
  if (!route) return map
  const shown = routeDisplay ?? routeId
  const what = shown ? `「${shown}」の教示の記録` : '教示の記録'
  return `${map}あわせて${what}も保存されていません（保存で一緒に保存、破棄で一緒に捨てます）。`
}
export const WIN_SAVE_YES = '保存する'
export const WIN_SAVE_NO_IDLE = '破棄する'
export const WIN_SAVE_NO_ARMED = '本当に破棄する'
// D112（SM-3.1.1-10）: 教示の「終了」の W-4。機体は FINISH で答えを待つ（モックアップ W-4 の語）。
// 破棄は二段階（1 回目は構えるだけ）。やめる→ ui.finish_cancel で記録の一時停止へ戻る。
export const WIN_FINISH_CANCEL = 'やめる'
export const WIN_FINISH_NO_IDLE = '破棄して終了'
export const WIN_FINISH_NO_ARMED = 'もう一度押すと破棄'
export const WIN_FINISH_YES = '保存して終了'
// 2026-12-15（SM-3.1.2-153）: 「保存して終了」・保存中の「終了」で書き出しを待つ間の W-4。ボタン無し。
export const WIN_SAVING_TITLE = '保存しています'
export const WIN_SAVING_BODY = '経路と地図を保存しています。終わったらメインメニューに戻ります'
export const WIN_CARRY_HINT = '機体後部の赤いボタンを右へひねって戻す'
export const WIN_CARRY_RELEASED = '解除されました'
// SM-3.1.1-14（2026-10-14）: 再開先は押下前のモードの §6 復帰先（走行中なら
// 一時停止）。再開しただけでは機体は動き出さないことをボタンに明示する。
export const WIN_CARRY_RESUME = '再開する（すぐには動き出しません）'
export const WIN_CARRY_DISMISS = '再開しない（待機に戻る）'

// C-2 (DetailedDesign-wp1.md WP-CARRY-01 §4.3, §7 / DetailedDesign-state.md
// :764): shown in W-2 regardless of whether the UI estop button has been
// pressed -- the drive is already cut for the whole time CARRY holds, not
// only after a rejected press. The event-specific reason
// (estop_disabled_in_carry, i18n/reasons.js) layers on top of this once
// SystemState.last_reject_reason actually reports the C-06r rejection.
export const WIN_CARRY_ESTOP_DISABLED = '駆動は既に切れています。'
// 2026-11-10: 手押しの間に ESP32 との通信が切れると、ボタンの状態が読めず、
// 戻しても解除できない。原因が W-2 の裏のフォルト表示にしか出ず分からなかった
// （Spec-webui.md §4 ウィンドウ表の W-2）。フォルトが消えたら文言も消える。
export const WIN_CARRY_ESP32_LOST = 'ESP32 との通信が切れているため、非常停止ボタンの状態が分かりません。ボタンを戻しても解除できません'

// 停止│走行トグルのボタンの語（Spec-webui.md §3.3.2・D13・D91）。画面の案内文が
// ボタン名を引用するときはこの定数を埋め込む（#53・#71。直書きすると食い違う）。
export const TOGGLE_STOP = '停止する'
export const TOGGLE_RUN = '走行する'
export const TOGGLE_RESUME = '再開する'
export const TOGGLE_REPLAY = '再生する'

// Operation card button labels (DetailedDesign-webui.md §4.1). `run`'s
// label varies per screen ("follow start" / "run" / "replay" / ...); this
// is only the generic default until a screen overrides it.
export const OP_LABELS = {
  stop: '停止',
  check: '確認',
  run: '走行',
  save: '保存',
  manual: '手動',
  finish: '終了',
}

// WS-9R (2026-09-04): 速度上限が 0 に落ちている理由。黙って止まるのをやめる。
export const STOP_REASON_LABELS = {
  fault: '異常を検知して停止しています。',
  presence: 'タブレットの在席が確認できないため停止しています。画面をこのアプリに戻すか、接続を確認してください。',
  obstacle: '前方に障害物があるため停止しています。',
  uncalibrated: '死角の校正が済んでいないため停止しています。',
  // 2026-09-09: venue_navigator が経路を見つけられず自動で再試行している状態
  // （evt.blocked。ゴールは変えず、経路が見つかり次第自動で動き出す）。
  blocked: '目的地までの経路が見つからず、自動で再試行しています。行く手に障害物が無いか確認してください。',
}

export function stopReasonLabel(reason) {
  return STOP_REASON_LABELS[reason] ?? null
}

// フォルト履歴（Spec-webui.md §1・§3.15・§4.1、Spec-safety.md §3.5.5。2026-10-12）。
export const FH_RESOLVED_PREFIX = '解消した異常：'
export const FH_RESOLVED_MORE = (n) => `ほか ${n} 回`
export const FH_WIN_TITLE = 'フォルト履歴'
export const FH_WIN_CLOSE = '閉じる'
export const FH_EMPTY = 'フォルトの記録はありません'
export const FH_ONGOING = '継続中'
export const FH_MODE_STATE = (mode, state) => `${mode} / ${state}`
export const FH_NOTE = '直近 50 件を新しい順に表示します（見るだけです）。'
