// shell/limits.js — display-only helpers for the shell.
// These decide what the UI *shows*; they are never the source of truth for
// what is *allowed* — th_state (transitions.yaml) is authoritative and can
// still reject a call the UI thought looked fine (DetailedDesign-webui.md
// §4.1: "the UI may pre-decide for convenience, but it is not the
// authority").

// resumeChoices(mode, attributes) -> 'yes_no' | 'ack_only' | 'none'
// Reads generated/attributes.json (built from th_state/config/attributes.yaml
// by scripts/gen_attributes.py). Never hardcode per-mode choices here (U-6).
export function resumeChoices(mode, attributes) {
  return attributes?.[mode]?.resume ?? 'none'
}

// isW1Active(mode, stateName, faultActive, pauseReason) -> bool
//
// W-1 (the fault/estop window, DetailedDesign-webui.md §6) fires in two
// cases that share one window (§6.2 "the same window turns into resume?",
// E-5): mode itself is 'ESTOP' (C-06a/C-06b), or a recoverable fault has
// pushed the *current* mode into PAUSE without changing it (C-03 --
// DetailedDesign-state.md §4.1, WP-UI-01 §11 "W-1 generalization").
//
// 1b-1 SG-A12: a third case. When the operating terminal leaves mid-drive,
// state_manager parks the mode in PAUSE with pause_reason === 'presence_lost'
// (C-16, Spec-safety.md §6.2.2). There is no fault, so faultActive never
// fires -- and the returning terminal missed the one-shot open_window effect
// entirely. The reason persists in /system/state, so the window is derived
// from state and survives a page reload.
//
// WS-9Z (2026-09-09): call this with the *raw* live faultActive only from
// shell/AppShell.jsx, which latches the result across a fault that clears
// before the next render (safety_monitor's RECOVERABLE faults often clear
// within ~100ms; state_manager's C-03 leaves mode/state parked in PAUSE
// regardless, pending an explicit ui.resume_* this same window offers --
// see AppShell.jsx's faultPauseSeen for why the latch exists and what broke
// without it). AppShell passes the latched result down to Windows.jsx as
// the `w1Active` prop; nothing else should call this function directly, or
// the same real-fault-clears-before-render race reopens (it did once
// already: this function used to be called independently from both files,
// "computed twice ... risking drift" per this comment's own prior wording,
// and only one of the two copies got the fix).
//
// 1b-1 (PREP/RETURN の帰還の一時停止): 第4のケース。PREP の `PREP/PAUSE` は
// 「RETURN（自動帰還）の一時停止」以外に存在せず（ジョグ・回復フォルト・端末離脱・
// 非常停止からの「戻る」で入る）、出る手段は W-1 の「はい」（T-PREP-16→RETURN）／
// 「いいえ」（T-PREP-17→MAPPING）だけ。PREP の run_state は MAPPING で、走行ボタン
// （ui.run）は inert のため、他モードのように「走行」で戻る迂回路が無い。
// pause_reason は jog・空（非常停止から戻った場合）・fault などになるので理由を問わず出す。
// ただしジョグ中（jogActive）は W-1 で手動操作パネルを覆わない。離したら出る。
// attributes.yaml で表せる性質ではない（run_state はあるが走行ボタンが効かない）
// ので、PREP を明示する。他モードのジョグ PAUSE は走行ボタンで戻れるので対象外。
// isWorkingActive(systemState) -> bool
//
// 「停止命令の間」（測定機能へ）かどうか。8-g P2-ui では WORKING だけ、
// P3-ui から ADJUST（盤前の旋回・前後の並進）も含む。行き先・呼び寄せ・
// 手動の無効化、W-1 の判定・ラッチ、「測定機能の画面へ」の表示などは
// すべてこの 1 か所を見る（S-21 と AppShell がこれを呼ぶ）。
// 2026-12-07（F-66）から AT_HOME の停止命令も同じ（機体側の working が
// AT_PANEL・AT_HOME の両方で立つ）。
// /system/state.working がブーリアンで届けばそれを優先する（押下前の
// AT_PANEL / WORKING 由来の ESTOP・CARRY の間も true になるため、その
// 場合は状態名より機体の値が正）。届いていない古い機体向けに状態名で
// 補う。引数は /system/state の形そのもの（{ state, working }）。
export function isWorkingActive(systemState) {
  if (!systemState) return false
  if (typeof systemState.working === 'boolean') return systemState.working
  return systemState.state === 'WORKING' || systemState.state === 'ADJUST'
}

// フォルトではないのに機体が自分で一時停止した理由（W-1 を「確認」で閉じる形で出す）
export const HOLD_PAUSE_REASONS = ['presence_lost', 'depth_camera_lost']

export function isW1Active(mode, stateName, faultActive, pauseReason = '', jogActive = false) {
  return mode === 'ESTOP' || (stateName === 'PAUSE' && !!faultActive)
    || (stateName === 'PAUSE' && HOLD_PAUSE_REASONS.includes(pauseReason))
    || (mode === 'PREP' && stateName === 'PAUSE' && !jogActive)
    || ((mode === 'AT_PANEL' || mode === 'AT_HOME') && isWorkingActive({ state: stateName }) && !!faultActive)
}

// stateToBlueButton(mode, stateName, attributes) -> 'stop' | 'run' | 'check' | null
//
// §4.3 (U-17): exactly one button in the operation card is blue, and it
// reflects "what is happening now" — stopped / confirming-or-selecting /
// running. attributes.json gives us the two states with unambiguous
// meaning (resume_state = the paused/stopped state, run_state = the
// driving state); anything else is treated as an in-between
// selection/setup phase, which the "check" (confirm) slot represents.
export function stateToBlueButton(mode, stateName, attributes) {
  if (!stateName || stateName === 'NONE') return null
  const attrs = attributes?.[mode]
  if (!attrs) return null
  if (stateName === attrs.run_state) return 'run'
  if (stateName === attrs.resume_state) return 'stop'
  return 'check'
}

// showEstopRelease(uiEngaged, mode, estopUi) -> bool
//
// 画面下端の「非常停止を解除」バーを出すか（Spec-safety.md §4.2「解除の配置」。SG-C10）。
// このバーが解除できるのは UI 非常停止（/safety/estop_ui）だけ。重大フォルトで入った
// ESTOP は押しても何も起きない（解除は W-1 の「確認」／「元のモードに戻る」）ので出さない。
//   - 自分が押した（uiEngaged）あいだ
//   - ESTOP・CARRY で、UI 非常停止が実際に保持されているあいだ（再読込・別の端末が押した場合。
//     CARRY の窓は「下の『非常停止を解除する』を押す」と案内するので、帯が無いと抜けられない。D133）
export function showEstopRelease(uiEngaged, mode, estopUi) {
  return !!uiEngaged || ((mode === 'ESTOP' || mode === 'CARRY') && !!estopUi)
}

// headerTone(mode, devMode, stale) -> 'estop' | 'carry' | 'dev' | 'normal'
//
// ヘッダの色（SG-C3）。Spec-webui.md §8「非常停止＝赤／解除待ち＝紫」、§5「開発モード中は
// ヘッダの色を変える」。優先は安全側から: 非常停止 > 手押し > 開発モード。
// 通信が古い（stale）ときは機体の状態が分からないので色で断言しない（normal）。
export function headerTone(mode, devMode, stale = false) {
  if (stale) return devMode ? 'dev' : 'normal'
  if (mode === 'ESTOP') return 'estop'
  if (mode === 'CARRY') return 'carry'
  if (devMode) return 'dev'
  return 'normal'
}

// opButtonTone(slot, blue) -> 'current' | 'confirm' | 'next-stop' | 'next-run' | 'face'
//
// Spec-webui.md §3.3.1（U-17）の色の表:
//   青（塗り）          = いまの状態 … 停止／確認／走行のうち、いま該当している 1 つだけ（'current'）
//   緑（塗り）          = 押すと確定する動作 … 保存（'confirm'）
//   赤（塗り）          = 次に押す「停止」 … 青が走行か確認のときの停止（'next-stop'）
//   白い太枠＋面        = 次に押す「走行」 … 青が停止のときの走行（'next-run'）
//   面＋枠              = 押せるが、いまの状態でも次に押すものでもない（'face'。手動もここ）
// 押せるボタンを背景透明の枠のみで描かない（無効ボタンの薄い表示と見分けるため）。
// slot は 'stop'|'check'|'run'|'save'|'manual'、blue は stateToBlueButton() の結果。
// 色の決め方はここ 1 か所。OperationCard.jsx は返り値をクラスにするだけ
// （画面ごとに決めさせない）。
export function opButtonTone(slot, blue) {
  if (slot === 'save') return 'confirm'
  if ((slot === 'stop' || slot === 'check' || slot === 'run') && blue === slot) return 'current'
  if (slot === 'stop' && (blue === 'run' || blue === 'check')) return 'next-stop'
  if (slot === 'run' && blue === 'stop') return 'next-run'
  return 'face'
}

// operationCardLayout(mode, attributes) -> { stop, check, run, save, manual }
//
// Only `stop`, `run` and `save` can be derived purely from mode + attributes.
// `check` and `manual` depend on which screen is showing the card (e.g.
// S-10 has "confirm", S-11 does not; S-14 has "manual", S-10 does not — see
// DetailedDesign-webui.md §4.2), which isn't known until screens exist
// (WP-UI-02+). Screens should treat this as a starting point and override
// `check` / `manual` explicitly.
// obstacleWarning(limiterStatus) -> { level: 'none'|'warn'|'stop', distance_m } | null
//
// /safety/limiter_status から UI 表示用の障害物警告を返す（WP-TRANSIT-01 §4.1）。
// action 文字列（"PASS" / "CLAMP" / "STOP"）で閾値判定は obstacle_limiter 側が
// 持っており、UI は nearest_obstacle_m をそのまま表示するだけ。
// 未受信（null）のときは安全側として null を返す——"障害物なし" と表示しない
//（DetailedDesign-wp3.md §6.2 / §6.2 の fail-safe）。
export function obstacleWarning(limiterStatus) {
  if (!limiterStatus) return null
  const action = limiterStatus.action
  const level = action === 'STOP' ? 'stop' : action === 'CLAMP' ? 'warn' : 'none'
  return { level, distance_m: limiterStatus.nearest_obstacle_m }
}

export function operationCardLayout(mode, attributes) {
  const attrs = attributes?.[mode]
  if (!attrs) return { stop: false, check: false, run: false, save: false, manual: false }
  return {
    stop: true,
    check: false,
    run: attrs.run_state != null,
    save: !!attrs.has_record,
    manual: false,
  }
}


// ── WS-9R (2026-09-04): 止まっている理由 ──────────────────────────────
//
// 実機フィードバック「謎の一時停止が発生する。画面をスクロールしたりすると
// 復帰する」。速度上限が 0 に落ちても、フォルトでも一時停止でもないので画面に
// 何も出ず、操作者に理由が分からなかった。
//
// 2026-09-04 追修正（実機「基本的に常に出ていて邪魔。一部表示を隠してしまう」）:
//   1. **機体が走るはずのときだけ**出す。走らせていない間は速度指令が無いのが
//      normal で、リミッタは常に ZERO_STALE を返す。それを「止まっている理由」
//      として出すと待機中ずっと帯が出たままになる。
//      判定は attributes.yaml の run_state（REPLAY→RUN / TEACH_MANUAL→REC）。
//   2. ZERO_STALE は理由から外した。操作者に打つ手が無いうえ、RUN に入った直後
//      に一瞬出て点滅する。ノードが死んだ場合は経路状態やフォルトが先に出る。
//
// D147: 追従が自分から止まった理由（/follow/hold。ros/useFollowHold.js の返り値）。
// 追従走行・教示（追従）だけに効く。届いていない・途絶（null）や理由が空なら null で、
// そのときは安全装置の STOP だけで決める。
export const FOLLOW_MODES = ['FOLLOW', 'TEACH_FOLLOW']
export function followStopKind(state, followHold) {
  if (!FOLLOW_MODES.includes(state?.mode)) return null
  const reason = followHold?.reason
  return reason === 'obstacle' || reason === 'person_close' ? reason : null
}

// stopReason(state, limiterStatus, fault, attributes, followHold)
//   -> 'fault'|'presence'|'obstacle'|'person_close'|'uncalibrated'|'blocked'|null
// 'person_close'（対象の人に近づいて止まっている）は帯に文を出さない。安全装置が
// 対象の脚で STOP を出していても障害物と書かないための種類。
// null は「出さない」。厳しい順に判定する。
export function stopReason(state, limiterStatus, fault, attributes, followHold = null) {
  if (!state) return null
  // 2026-09-09 実機フィードバック「動かない。失敗理由も出ない」: venue_navigator
  // が Nav2 の経路計画そのものに失敗すると mode はそのまま state だけ BLOCKED
  // になる（T-PNAV-04/T-HNAV-04、evt.blocked）。この BLOCKED は
  // attributes[mode].run_state と一致しない（run_state は 'NAV'）ため、下の
  // 走行状態ゲートで弾かれて何も表示されなかった——機体は動こうとして失敗して
  // いるのに、画面には「移動中」の表示すら出ない無反応に見えていた。
  // BLOCKED はどのモードでも「経路計画の失敗」以外の意味を持たないので、
  // ゲートより先にモード非依存で見る。
  if (state.state === 'BLOCKED') return 'blocked'
  // 走るはずでないなら何も出さない（待機・経路選択・準備完了・一時停止中）。
  // ただしジョグ中は run_state と一致しなくても「動かそうとしている間」として通す（#79）。
  const runState = attributes?.[state.mode]?.run_state
  const jogging = state.jog_active === true
  if (!jogging && (!runState || state.state !== runState)) return null

  // 非常停止（ESTOP / CARRY）の分岐はここに要らない。どちらも attributes.yaml の
  // run_state が null なので、上の走行状態ゲートが先に null を返す。W-1 の窓が
  // 別に説明もする。書いても到達しない＝壊しても誰も気づけないコードになるので
  // 置かない（変異チェックで実際に素通りすることを確認した）。
  // フォルトで止まっているとき（W-1 の窓が別に出るので、ここでは種別だけ返す）
  if (fault?.active) return 'fault'
  // 在席未確認: derive_limits が 0 台にフェイルセーフした形
  // （zone=NA かつ speed_limit=stop）。WS-9R 以降ここに落ちるのは
  // 「アプリが前面に無い」か「接続が切れている」ときだけ。
  if (state.zone === 'NA' && state.speed_limit === 'stop') return 'presence'
  if (limiterStatus?.action === 'BLOCKED_UNCALIBRATED') return 'uncalibrated'
  const follow = followStopKind(state, followHold)
  if (follow) return follow
  if (limiterStatus?.action === 'STOP') return 'obstacle'
  return null
}


// ── #49: 障害物の帯をスティック離したあとも残す（2026-12-16） ──
 // obstacle の間だけ、最後に obstacle だった時刻から 5 秒残す。動けるようになった
 // （走行中・ジョグ中で limiter が STOP でない状態が movingClearMs 続いた）・
 // モード／画面が変わった・非常停止／フォルトになったら消す。短い STOP/PASS の
 // 点滅ではちらつかないよう、一瞬の PASS だけでは消さない。
export const OBSTACLE_HOLD_MS = 5000
export const OBSTACLE_MOVING_CLEAR_MS = 1000

export function obstacleHoldReason({
  reason = null, nowMs = 0, holdUntilMs = null, heldMode = null, heldScreenId = null,
  mode = null, screenId = null, canMove = false, canMoveSinceMs = null,
  movingClearMs = OBSTACLE_MOVING_CLEAR_MS, estopOrFault = false,
} = {}) {
  if (reason === 'obstacle') return 'obstacle'
  if (reason != null) return reason
  if (holdUntilMs == null || nowMs >= holdUntilMs) return null
  if (estopOrFault) return null
  if (mode !== heldMode || screenId !== heldScreenId) return null
  if (canMove && canMoveSinceMs != null && nowMs - canMoveSinceMs >= movingClearMs) return null
  return 'obstacle'
}

// ── D122（#39）: 障害物で止まっている間の札「障害物待ち」 ──
//
// 動いているという札（走行中・移動中・待機場所へ移動中・旋回中）を、障害物で
// 止まっている間だけ「障害物待ち」に替えるための判断。stopReason はモードの
// run_state と一致しない状態（PREP/RETURN・ADJUST など）では障害物を拾わない
// ので使わない。下段の帯（#49）のように 5 秒残す・スティックを離したあとも
// 残す、はしない。STOP になったらすぐ出し、STOP でなくなったら 0.5 秒続いて
// から戻す（短い STOP/PASS の点滅を防ぐ）。状態やモードが変わったら保ちを
// 捨ててすぐ新しい状態の札にする。
export const OBSTACLE_WAIT_STATES = ['RUN', 'NAV', 'RETURN', 'ADJUST']
export const OBSTACLE_WAIT_HOLD_MS = 500

// waitingChip({ state, limiterStatus, faultActive, nowMs, prev, followHold })
//   -> { shown, active, hold }
// shown: 「障害物待ち」を出すか。active: いま STOP で出している最中か。
// hold: 次の描画に prev として渡す { key, untilMs }（保ちの終わり。無ければ null）。
// 異常の間・在席未確認（zone=NA かつ speed_limit=stop）の間は出さない（保ちも捨てる）。
// 追従の理由（D147）は obstacle を安全装置の STOP と同じに扱い、person_close では
// STOP でも出さない（対象の脚を障害物と呼ばない）。
export function waitingChip({
  state = null, limiterStatus = null, faultActive = false, nowMs = 0, prev = null,
  followHold = null,
} = {}) {
  if (faultActive) return { shown: false, active: false, hold: null }
  const stateName = state?.state ?? null
  if (!OBSTACLE_WAIT_STATES.includes(stateName)) return { shown: false, active: false, hold: null }
  if (state.zone === 'NA' && state.speed_limit === 'stop') return { shown: false, active: false, hold: null }
  const key = `${state.mode}:${stateName}`
  const follow = followStopKind(state, followHold)
  if (follow === 'person_close') return { shown: false, active: false, hold: null }
  if (follow === 'obstacle' || limiterStatus?.action === 'STOP') {
    return { shown: true, active: true, hold: { key, untilMs: nowMs + OBSTACLE_WAIT_HOLD_MS } }
  }
  if (prev && prev.key === key && nowMs < prev.untilMs) {
    return { shown: true, active: false, hold: prev }
  }
  return { shown: false, active: false, hold: null }
}

// #49: 機体が実際に動いているか。スティックを離しただけでも action は PASS になるので、
// 速度が出ているかで見る（値が無ければ動いていないとみなし、理由を残す側に倒す）。
export function limiterMoving(status) {
  if (!status || status.action === 'STOP') return false
  const v = status.out_linear
  if (typeof v !== 'number' || !Number.isFinite(v)) return false
  return Math.abs(v) >= 0.001
}

// 障害物の理由の保持を、描画 1 回ごとに 1 歩進める。hold は前回の返り値をそのまま渡す。
// 一度消したら保持も捨てる（期限内に一時停止へ落ちても出直さない）。
export function obstacleHoldStep(hold, input = {}) {
  const { nowMs = 0, mode = null, screenId = null, running = false,
    estopOrFault = false, reason = null, limiterStatus = null } = input
  let h = hold
  if (h && (estopOrFault || h.mode !== mode || h.screenId !== screenId)) h = null
  if (reason === 'person_close') h = null
  if (reason === 'obstacle') {
    if (limiterStatus?.action === 'STOP') {
      h = { untilMs: nowMs + OBSTACLE_HOLD_MS, mode, screenId, canMoveSinceMs: null }
    }
    return { reason: 'obstacle', hold: h, wakeAtMs: null }
  }
  if (reason != null) {
    return { reason, hold: null, wakeAtMs: null }
  }
  if (!h) return { reason: null, hold: null, wakeAtMs: null }
  if (nowMs >= h.untilMs) return { reason: null, hold: null, wakeAtMs: null }
  const canMove = !!running && limiterMoving(limiterStatus)
  if (canMove) {
    if (h.canMoveSinceMs == null) h = { ...h, canMoveSinceMs: nowMs }
    if (nowMs - h.canMoveSinceMs >= OBSTACLE_MOVING_CLEAR_MS) {
      return { reason: null, hold: null, wakeAtMs: null }
    }
  } else {
    h = { ...h, canMoveSinceMs: null }
  }
  const wake = h.canMoveSinceMs != null
    ? Math.min(h.untilMs, h.canMoveSinceMs + OBSTACLE_MOVING_CLEAR_MS)
    : h.untilMs
  return { reason: 'obstacle', hold: h, wakeAtMs: wake }
}
