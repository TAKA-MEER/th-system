// screens/onsiteSteps.js — S-20 / S-21 の手順バー判定の純関数（brief-onsite-ux UX-1）。
//
// UI が「いま何すべきか」を読み取れるように、各画面の作業手順を段に分け、
// 完了条件を既存の購読値から導く。ROS も React も使わないので
// test/unit/onsite-steps.test.js からそのまま検証できる。
//
// 戻り値 { steps: [{ id, labelKey, done }], currentIndex }。
// currentIndex は「未完了の最初の段」（0 始まり）。全部完了なら最後の段を現在扱い。
// labelKey は i18n/screens.js の S20_STEP_* / S21_STEP_* 定数名。id は S20/S21 の
// ラベル対応表（S20_STEP_LABELS / S21_STEP_LABELS）のキーに使う。

/**
 * S-20 / S-21 の「手動」ボタンが効くモードか（brief-onsite-ux UX-2-d）。
 * attributes.yaml の jog: denied（IDLE / INIT / CARRY / ESTOP / CALIB / OPCHECK）は
 * jog_gate（C++）も guards.py も受け付けない。表示だけ非活性にして原因を見せる。
 * 安全側の設定（attributes.yaml / jog_gate / guards）は触らない。
 * @param {string|null} mode /system/state の mode。
 * @param {Object} attributes web_ui/src/generated/attributes.json。
 * @returns {boolean} true なら押せる。
 */
export function jogAllowedForMode(mode, attributes) {
  return attributes?.[mode]?.jog !== 'denied'
}

/**
 * 押せないボタンの直下に出す理由バッジ（brief-onsite-ux UX-2-b / brief-onsite-ux-fix UX-6-b）。
 * 画面だけで判定できる理由に限る（サーバ側でしか分からない理由は今までどおり
 * 拒否ウィンドウで出す）。i18n/reasons.js（th_state が返す reject_reason_key の写し）
 * は経由しない。返すのは画面ローカルの意味キーで、文言解決は呼び出し側
 * （S20Prep.jsx / S21Test.jsx）が i18n/screens.js の BADGE_* と、guards.py に
 * 実在するキーだけ i18n/reasons.js の REJECT_REASONS を引いて行う。
 *
 * - manual: 'jog_denied'（attributes[mode].jog==='denied'）または
 *   'wait_clear_active'（SUMMON/WAIT_CLEAR 中は手動操作できない）。
 * - destHome / destNextPanel / destSummonHere（S-21「次の行き先」3 ボタン）:
 *   working 中はどれも 'working_in_progress'（guards.py _goto_allowed は
 *   ctx.flags.working を pin_kinds より先に見るため、working 中はピンの
 *   有無に関係なく拒否される）。working でなければ、PANEL ピンが無ければ
 *   destNextPanel に 'no_panel_pin'（_goto_allowed: kind==='PANEL' は
 *   'PANEL' in ctx.pin_kinds を要求）、HOME ピンが無ければ destHome に
 *   'no_home_pin'（venue_nav_core.find_home_goal が HOME ピンを探す）。
 *   ただし mode が PANEL_NAV / SUMMON / HOME_NAV のときは working や
 *   ピンの有無より先に、4 つ全部（destMove＝ピン行の「移動」を含む）に
 *   PAUSE なら 'goto_paused'、それ以外は 'goto_moving' を返す
 *   （SM-3.1.2-118。transitions.yaml T-NAV-goto-reject と同じ集合）。
 *   行き先を選べるのは AT_HOME の IDLE_H / PAUSE、AT_PANEL の IDLE_P、IDLE だけ。
 *   mapOpened が false（主表示が「会場地図を開く」の間）で mode が IDLE / AT_HOME なら 4 つ全部 'open_venue_first'。
 *   venueUnloaded（会場地図を持たない。SM-3.1.2-119）が真で mode が IDLE / AT_HOME / AT_PANEL /
 *   PANEL_NAV / SUMMON / HOME_NAV なら、上のどれより先に 4 つ全部へ 'venue_not_loaded'。
 * @param {{mode?: string|null, stateName?: string|null, attributes?: Object,
 *         pins?: Array, working?: boolean}} _
 * @returns {Object} ボタン id → 意味キー。無ければ空。
 */
// 行き先を選べないモード（SM-3.1.2-118。PAUSE を含む全状態）。
// 機体側の拒否は th_state の T-NAV-goto-reject と venue_navigator の select_pin 拒否。
export const GOTO_BLOCKED_MODES = ['PANEL_NAV', 'SUMMON', 'HOME_NAV']

// 会場地図を持たないと行き先と「走行」を塞ぐモード（SM-3.1.2-119。transitions.yaml
// T-VUL-goto / T-VUL-idle-goto / T-VUL-run と同じ集合。IDLE・AT_HOME・AT_PANEL は行き先、
// 移動系は「走行」と行き先）。
export const VENUE_GATED_MODES = ['IDLE', 'AT_HOME', 'AT_PANEL', 'PANEL_NAV', 'SUMMON', 'HOME_NAV']

// 「走行」（ui.run）を塞ぐか。会場地図が無く、PAUSE から再開する移動系モードのとき。
export function runBlockedByVenue(mode, stateName, venueUnloaded) {
  return venueUnloaded === true && GOTO_BLOCKED_MODES.includes(mode)
    && (stateName === 'PAUSE' || stateName === 'BLOCKED')
}

// 「中断」（ui.abort → AT_HOME/IDLE_H）を出す状態（Spec-webui §3.11 S-21）。
// 移動中（NAV・ALIGN）も出す（2026-11-13 D12。行き先を押したら即出発するので、
// 誤選択からすぐ止める出口として要る）。経路が塞がれた BLOCKED と、一時停止中の
// PAUSE も出す。SUMMON の POINT にも出す（SM-3.1.2-143。2026-11-12 A-12。
// 2 点指示は受け付けるのに抜けるボタンが無かった）。WAIT_CLEAR の ui.abort は
// 退避待ちのやり直しで意味が違うので、ここでは出さない。
export const ABORT_STATES = ['NAV', 'ALIGN', 'BLOCKED', 'PAUSE']
export function abortAvailable(mode, stateName) {
  if (mode === 'SUMMON' && stateName === 'POINT') return true
  return GOTO_BLOCKED_MODES.includes(mode) && ABORT_STATES.includes(stateName)
}

export function onsiteReasons({
  mode, stateName, attributes, pins = [], working = false, venueUnloaded = false, mapOpened = true,
} = {}) {
  const reasons = {}
  if (working) {
    // 8-g P2-ui: 停止命令（WORKING）の間は手動も押せない（機体側は
    // override_common で working_in_progress を返す）。
    reasons.manual = 'working_in_progress'
  } else if (!jogAllowedForMode(mode, attributes)) {
    reasons.manual = 'jog_denied'
  } else if (mode === 'SUMMON' && stateName === 'WAIT_CLEAR') {
    reasons.manual = 'wait_clear_active'
  }
  if (venueUnloaded === true && VENUE_GATED_MODES.includes(mode)) {
    // SM-3.1.2-119: 会場地図が無い。移動中・作業中・ピンの有無より先に、この理由を出す
    // （直す方法が「地図を開き直す」しか無いので）。
    reasons.destHome = 'venue_not_loaded'
    reasons.destNextPanel = 'venue_not_loaded'
    reasons.destSummonHere = 'venue_not_loaded'
    reasons.destMove = 'venue_not_loaded'
  } else if (!mapOpened && ['IDLE', 'AT_HOME'].includes(mode) && !working) {
    // 主表示が「会場地図を開く」の間。機体は試験準備の地図のままでも行き先を受けうるが、
    // 地図を見ずに出発させない（Spec-webui.md §3.11。2026-12-16）。
    reasons.destHome = 'open_venue_first'
    reasons.destNextPanel = 'open_venue_first'
    reasons.destSummonHere = 'open_venue_first'
    reasons.destMove = 'open_venue_first'
  } else if (GOTO_BLOCKED_MODES.includes(mode)) {
    const key = stateName === 'PAUSE' ? 'goto_paused' : 'goto_moving'
    reasons.destHome = key
    reasons.destNextPanel = key
    reasons.destSummonHere = key
    reasons.destMove = key
  } else if (working) {
    reasons.destHome = 'working_in_progress'
    reasons.destNextPanel = 'working_in_progress'
    reasons.destSummonHere = 'working_in_progress'
  } else {
    if (!pins.some((p) => p?.kind === 'PANEL')) reasons.destNextPanel = 'no_panel_pin'
    if (!pins.some((p) => p?.kind === 'HOME')) reasons.destHome = 'no_home_pin'
  }
  return reasons
}

// S-21 の「行き先を選ぶ」段の完了判定に使うモード群（S21Test.jsx からも参照する）。
export const NAV_MODES = ['SUMMON', 'PANEL_NAV', 'AT_PANEL', 'HOME_NAV']

/**
 * S-21 の「測定機能へ」（ui.working）が押せる状態か（2026-12-07 F-66。
 * Spec-webui §3.11／Spec-onsite §7.2）。機体側の遷移（SM-3.1.2-148・-150）と
 * 同じ集合で、画面が押せなくして理由を出すための表示だけの判定。
 * AT_PANEL/IDLE_P・PAUSE、AT_HOME/IDLE_H・PAUSE、
 * PANEL_NAV・SUMMON・HOME_NAV の PAUSE（移動の一時停止中）。
 * 機体側が本当に拒否するかは transitions.yaml が正（UI は先に決めすぎない）。
 * @param {string|null} mode /system/state の mode。
 * @param {string|null} stateName /system/state の state。
 * @returns {boolean} true なら押せる。
 */
export function measureOpenableFor(mode, stateName) {
  if (mode === 'AT_PANEL') return stateName === 'IDLE_P' || stateName === 'PAUSE'
  if (mode === 'AT_HOME') return stateName === 'IDLE_H' || stateName === 'PAUSE'
  if (GOTO_BLOCKED_MODES.includes(mode)) return stateName === 'PAUSE'
  return false
}

/**
 * 右列 ①「どこへ・あとどれだけ」の残り距離（m）。経路（/plan）があれば機体に
 * 最も近い経路点から先の長さ、無ければ行き先ピンまでの直線距離。どちらも
 * 分からないときは null（画面は距離を出さない。値をでっち上げない）。
 * @param {{plannedPath?: Array, robotPose?: {x: number, y: number},
 *         destPin?: {pose?: {position?: {x: number, y: number}}}} _
 * @returns {number|null}
 */
export function remainingToDest({ plannedPath = [], robotPose = null, destPin = null } = {}) {
  if (robotPose && Array.isArray(plannedPath) && plannedPath.length > 1) {
    let best = 0
    let bestD = Infinity
    for (let i = 0; i < plannedPath.length; i += 1) {
      const d = Math.hypot(plannedPath[i].x - robotPose.x, plannedPath[i].y - robotPose.y)
      if (d < bestD) { bestD = d; best = i }
    }
    let remain = 0
    for (let i = best; i < plannedPath.length - 1; i += 1) {
      remain += Math.hypot(plannedPath[i + 1].x - plannedPath[i].x, plannedPath[i + 1].y - plannedPath[i].y)
    }
    return remain
  }
  const p = destPin?.pose?.position
  if (robotPose && p && typeof p.x === 'number' && typeof p.y === 'number') {
    return Math.hypot(p.x - robotPose.x, p.y - robotPose.y)
  }
  return null
}

/**
 * 「次の配電盤」のピン。機体が次に向かう配電盤（順番昇順）。
 * 機体位置が分からないときは順番先頭。最後の盤まで来た後は無し（null）。
 * 機体が最も近い盤の前（到着半径未満でない）なら、その盤自体が次。
 * 盤の上に居る（到着半径未満）なら、その次が次。
 * pins は登録順を順番とする（panelOrderOf と同じ扱い。mapGeometry.js 側の
 * 順番付けをここで再実装しないよう、呼び出し側で順序済みの配列を渡す）。
 * @param {Array} pins 配電盤ピン（順番昇順）
 * @param {{x: number, y: number}|null} robotPose
 * @returns {Object|null}
 */
const ARRIVED_M = 0.5

// 位置の frame が map でないときは「会場地図の上の位置が分からない」として扱う（#66）。
// useRoutePose は header.frame_id を frame に付ける。frame の無い位置（試験の種・
// 従来の呼び出し）は従来どおり位置として使う（frame キー自体が無いときだけ）。
function poseFrameUnknown(robotPose) {
  return !!robotPose && 'frame' in robotPose && robotPose.frame !== 'map'
}

export function nextPanelPin(pins = [], robotPose = null) {
  const panels = pins.filter((p) => p?.kind === 'PANEL')
  if (panels.length === 0) return null
  if (!robotPose || poseFrameUnknown(robotPose)) return panels[0]
  let nearest = 0
  let bestD = Infinity
  panels.forEach((p, i) => {
    const pos = p.pose?.position
    if (!pos) return
    const d = Math.hypot(pos.x - robotPose.x, pos.y - robotPose.y)
    if (d < bestD) { bestD = d; nearest = i }
  })
  if (bestD >= ARRIVED_M) return panels[nearest]
  return panels[nearest + 1] ?? null
}

function distTo(pin, robotPose) {
  const pos = pin?.pose?.position
  if (!pos) return Infinity
  return Math.hypot(pos.x - robotPose.x, pos.y - robotPose.y)
}

// 機体が待機場所ピンの上にいるか（#68）。「上」は到着半径（ARRIVED_M）未満で、
// かつ待機場所がどの配電盤よりも近い（盤が無ければ距離だけ）。nextDest と
// atHomeHeading が同じ判定を共有する（ずれないように）。
function onHomePin(home, panels, robotPose) {
  if (!home) return false
  const dHome = distTo(home, robotPose)
  if (dHome >= ARRIVED_M) return false
  if (panels.length === 0) return true
  return dHome < Math.min(...panels.map((p) => distTo(p, robotPose)))
}

/**
 * 行き先が無い待機（モード `AT_HOME`。状態は `IDLE_H`・`PAUSE`・`WORKING` の
 * どれでも）で、右列 ① の見出しを機体の位置から選ぶ（#68。Spec-webui.md §3.11）。
 * 待機場所の上の判定は nextDest と同じ onHomePin を使う。
 * - HOME: 機体が待機場所ピンの上（到着半径未満で、どの配電盤より近い）。
 * - MIDWAY: 待機場所から離れている。
 * - UNKNOWN: 位置が無い・frame が map でない・待機場所ピンが無い。
 * @param {Array} pins
 * @param {{x: number, y: number, frame?: string}|null} robotPose
 * @returns {'HOME'|'MIDWAY'|'UNKNOWN'}
 */
export function atHomeHeading(pins = [], robotPose = null) {
  const home = pins.find((p) => p?.kind === 'HOME') ?? null
  if (!home || !robotPose || poseFrameUnknown(robotPose)) return 'UNKNOWN'
  const panels = pins.filter((p) => p?.kind === 'PANEL')
  return onHomePin(home, panels, robotPose) ? 'HOME' : 'MIDWAY'
}

/**
 * 「次の配電盤」ボタンの行き先（Spec-webui §3.11「次の配電盤」の行。2026-12-15）。
 * - 位置不明 → 先頭の盤。
 * - 待機場所の上（到着半径未満）で、待機場所がどの盤よりも近い → 先頭の盤
 *   （最寄りの盤ではない。2 周目も 1 番から回る。同距離なら盤を優先）。
 * - それ以外は nextPanelPin の決め方。最後の盤の上なら待機場所（HOME ピンが無ければ pin: null）。
 * @param {Array} pins 配電盤ピン（順番昇順）を含むピン一覧
 * @param {{x: number, y: number}|null} robotPose
 * @param {{forceFirstPanel?: boolean}} [options] 会場地図を開いてから一度も出発して
 *   いない間は true にして順番の先頭にする（#66。表示と行き先で同じ値を渡すこと）。
 * @returns {{kind: 'PANEL', pin: Object}|{kind: 'HOME', pin: Object|null}|null}
 *   配電盤が 1 つも無いとき null。
 */
export function nextDest(pins = [], robotPose = null, { forceFirstPanel = false } = {}) {
  const panels = pins.filter((p) => p?.kind === 'PANEL')
  if (panels.length === 0) return null
  if (forceFirstPanel || !robotPose || poseFrameUnknown(robotPose)) return { kind: 'PANEL', pin: panels[0] }
  const home = pins.find((p) => p?.kind === 'HOME') ?? null
  if (home && onHomePin(home, panels, robotPose)) {
    return { kind: 'PANEL', pin: panels[0] }
  }
  const next = nextPanelPin(pins, robotPose)
  if (next) return { kind: 'PANEL', pin: next }
  return { kind: 'HOME', pin: home }
}

function currentIndexOf(done) {
  const i = done.findIndex((d) => !d)
  return i === -1 ? done.length - 1 : i
}

/**
 * S-20 試験準備の 5 段。
 * 段 1「地図を作る」は元々 `mode === 'PREP'`（この画面が出ている時点で満たす）
 * ので常に完了扱いにしていたが、brief-onsite-ux2 F-6 で「地図作成開始」を押して
 * 表示を解禁するまでは未完了にする（mapRevealed）。既定は後方互換のため true
 * （呼び出し側が省略した既存呼び出し・テストは従来どおり常に完了扱いのまま）。
 * @param {{pins?: Array, personTargets?: Object, unsaved?: Array, mapRevealed?: boolean}} _
 *   pins: /onsite/pins（PinList）、personTargets: /person/targets、
 *   unsaved: /system/state の unsaved（配列の生値。未変更なら undefined/falsy）、
 *   mapRevealed: 画面ローカル state（「地図作成開始」を押して表示を解禁したか）。
 */
export function prepSteps({
  pins = [], personTargets = {}, unsaved, mapRevealed = true,
} = {}) {
  const homeDone = pins.some((p) => p?.kind === 'HOME')
  const panelDone = pins.some((p) => p?.kind === 'PANEL')
  const targetDone = (personTargets.selected_index ?? -1) >= 0
  // 段 5「保存」は「未保存が空」かつ待機場所・配電盤の登録済み。
  const unsavedEmpty = !(Array.isArray(unsaved) && unsaved.length > 0)
  const steps = [
    { id: 'map', labelKey: 'S20_STEP_MAP', done: mapRevealed === true },
    { id: 'target', labelKey: 'S20_STEP_TARGET', done: targetDone },
    { id: 'home', labelKey: 'S20_STEP_HOME', done: homeDone },
    { id: 'panel', labelKey: 'S20_STEP_PANEL', done: panelDone },
    { id: 'save', labelKey: 'S20_STEP_SAVE', done: unsavedEmpty && homeDone && panelDone },
  ]
  return { steps, currentIndex: currentIndexOf(steps.map((s) => s.done)) }
}

/**
 * S-21 試験（当日）の 5 段。
 * @param {{homeDeclared?: boolean, mapOpened?: boolean, selectedPinId?: string|null,
 *         mode?: string|null, stateName?: string|null}} _
 *   homeDeclared: /onsite/home_declared、mapOpened: /map_session/open の応答 success
 *   （画面ローカル state で保持。ROS 側に状態が無いため UX-3 の報告対象）、
 *   selectedPinId: ピン行の選択、mode / stateName: /system/state。
 */
export function testSteps({ homeDeclared, mapOpened, selectedPinId, mode, stateName } = {}) {
  const navMode = NAV_MODES.includes(mode)
  const steps = [
    { id: 'open', labelKey: 'S21_STEP_OPEN', done: mapOpened === true },
    { id: 'home', labelKey: 'S21_STEP_HOME', done: homeDeclared === true },
    { id: 'dest', labelKey: 'S21_STEP_DEST', done: selectedPinId != null || navMode },
    { id: 'move', labelKey: 'S21_STEP_MOVE', done: mode === 'AT_PANEL' },
    { id: 'work', labelKey: 'S21_STEP_WORK', done: mode === 'SUMMON' },
  ]
  return { steps, currentIndex: currentIndexOf(steps.map((s) => s.done)) }
}
/**
 * 点（経路の終端など）に最も近いピン。行き先を特定できないまま移動中が
 * 始まったとき（画面を開き直した等）、経路の終端から行き先のピンを見つけるためのもの。
 * @param {Array} pins
 * @param {{x: number, y: number}|null} point
 * @returns {Object|null}
 */
export function pinNearestToPoint(pins = [], point = null) {
  if (!point || typeof point.x !== 'number' || typeof point.y !== 'number') return null
  let best = null
  let bestD = Infinity
  pins.forEach((p) => {
    const pos = p?.pose?.position
    if (!pos) return
    const d = Math.hypot(pos.x - point.x, pos.y - point.y)
    if (d < bestD) { bestD = d; best = p }
  })
  return best
}
