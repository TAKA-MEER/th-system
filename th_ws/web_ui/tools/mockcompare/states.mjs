// tools/mockcompare/states.mjs — 状態の対応表（モックアップの状態 ↔ 実画面の状態）。
//
// 1 項目 = 1 つの比べる状態。名前は `<画面>-<状態>`。
//   mock   モックアップで状態を作る JS（docs/manual/tools/capture.py の HELPERS_JS と同じ小道具）:
//            st('replay','run')                画面 replay の状態 run（data-scr / data-sub をクリック）
//            st('follow','entry',{teach:true}) 教示（追従・手動）は teach を立てる
//            ab('fault')                       異常: none / fault / estop / carry / resolved
//            act1('jog')                       画面の中のボタン（data-act）を押す
//          S・render() などモックアップの関数もそのまま呼べる。向き（S.ori）は道具が後から設定する。
//   real   実画面で状態を作るもの:
//            screen   window.__thTestScreen（main.jsx）。省略すると 'S01'
//            state    window.__thTestState（ros/useSystemState.js）
//            seeds    window.<名前> に入れる種（__thTestOnsitePins など。e2e/helpers.js と同じ）
//            after    読み込み後に page で行うこと（async (page) => {...}）
//          null のときは載せられなかった状態。why に理由を書く（報告の「載せられなかった状態」）。
//   oris   測る向き（既定 ['L','P']）
//   regions 比べる領域を名前で絞る（regions.mjs の name）。窓の状態（W-1・W-2）は下の画面（S-14 など）の
//          中身を測らず、窓・ヘッダ・骨組みだけを比べる。下の画面の中身はその画面の状態（S14-run など）が測る
//   ignore 意図して合わせない領域 { 領域名: '理由（spec の節など）' } か { 領域名: { why, only: ['x','y','w','h','字','色','背景',…] } }。表には「除外」として残り、超過に数えない。
//          spec とモックアップが食い違う所・機体から届かない値など（brief-F0「一致させない」）だけに使う
//
// 実画面の値（地図・点群・数値）はモックアップの見本と違ってよい。枠と配置を比べる（brief-F0）。

const pin = (id, name, kind, x, y, yawDeg = 90) => {
  const r = (yawDeg * Math.PI) / 180
  return {
    id, name, kind, registered_at: '',
    pose: { position: { x, y, z: 0 }, orientation: { x: 0, y: 0, z: Math.sin(r / 2), w: Math.cos(r / 2) } },
  }
}
const PINS = [
  pin('p1', 'A-1', 'PANEL', 2, 1, 92), pin('p2', 'A-2', 'PANEL', 4, 1, 91),
  pin('p3', 'B-1', 'PANEL', 2, 3), pin('p4', 'B-2', 'PANEL', 4, 3),
  pin('p5', 'C-1', 'PANEL', 6, 2), pin('p6', '待機場所', 'HOME', 0, 0, 274),
]
const TARGETS = {
  candidates: [{ x: 1.2, y: 0.4 }, { x: -0.8, y: 0.6 }, { x: 2, y: 1 }, { x: -2, y: 1 }],
  selected_index: 0, confidence: 0.87, is_lost: false, lost_reason: '',
}
const TARGETS_NONE = { ...TARGETS, selected_index: -1 }
const ONSITE = {
  __thTestOnsitePins: PINS, __thTestPersonTargets: TARGETS,
  __thTestOdomPose: { x: 0, y: 0, yaw: 0 }, __thTestRoutePose: { x: 0, y: 0, yaw: 0 },
  __thTestHomeDeclared: true,
  __thTestMapSession: { slot: 'VENUE', mode: 'LOCALIZING', dirty: false, instance_id: 'x' },
}
const ROUTES = [
  { id: 'route_c2', name: '試験ブロックC2', length_m: 24.6, point_count: 180, start_yaw: 0.1, recorded_at: 0 },
  { id: 'route_a', name: '経路A', length_m: 8.2, point_count: 60, start_yaw: 0.1, recorded_at: 0 },
  { id: 'route_b', name: '経路B', length_m: 12.4, point_count: 90, start_yaw: 0.1, recorded_at: 0 },
]
// 経路が多い状態（D120: 一覧だけをスクロールし、操作を固定することの確認用。30 件）
const ROUTES_MANY = [
  ...ROUTES,
  ...Array.from({ length: 27 }, (_, i) => ({
    id: `route_m${i}`, name: `経路 ${i + 3}`, length_m: 3 + (i + 3) * 0.1, point_count: 10 + i, start_yaw: 0, recorded_at: 0,
  })),
]
const PREVIEW = Array.from({ length: 40 }, (_, i) => ({ x: i * 0.2, y: Math.sin(i / 5) }))
const SCAN = {
  angle_min: -3.14, angle_increment: 0.0175, range_min: 0.1, range_max: 12,
  ranges: Array.from({ length: 360 }, (_, i) => 2 + Math.sin(i / 20)),
}
const REPLAY = { __thTestRouteCatalog: ROUTES, __thTestRoutePreview: PREVIEW, __thTestScan: SCAN }
const LINK_ITEM = { ok: true, age_ms: 80, ignored: false, excluded: false }
const LINK_OK = {
  items: {
    esp32_feedback: LINK_ITEM, esp32_loopback: LINK_ITEM,
    lidar: { ...LINK_ITEM, points: 720, expected_points: 720 }, nodes: { ...LINK_ITEM, missing: [] },
  },
  estop_hw: { seen: true, pressed: false },
}
const LINK_LIDAR = {
  ...LINK_OK,
  items: { ...LINK_OK.items, lidar: { ok: false, age_ms: null, points: 0, expected_points: 720, ignored: false, excluded: false } },
}
const AUTO_ITEM = { result: 'OK', reason: '' }
const AUTO_OK = { overall: 'OK', suppressed: false, items: { ESTOP: AUTO_ITEM, IMU: AUTO_ITEM, LIDAR: AUTO_ITEM } }
const AUTO_LIDAR = { overall: 'CHECKING', suppressed: false, items: { ESTOP: AUTO_ITEM, IMU: AUTO_ITEM, LIDAR: { result: 'CHECKING', reason: '' } } }
const CALIB_DETAIL = {
  commanded: 1.0, current: { wheel_radius_scale: 1.0 }, progress: 0.4, warnings: [],
  last_calibrated: { LINEAR: '2026-10-01T10:00:00', ROTATION: '', IMU: '' },
  history: { LINEAR: [{ generation: 1, values: { wheel_radius_scale: 0.98 }, calibrated_at: '2026-09-30T09:00:00' }], ROTATION: [], IMU: [] },
}
const calib = (o = {}) => ({ item: 'LINEAR', step: 'S1', result: 'GUIDE', preview_before: '{"a":1}', preview_after: '{"a":2}', detail: CALIB_DETAIL, ...o })
const opcheck = (item, result = 'UNKNOWN', detail = '') => ({ __thTestOpcheckStatus: { item, result, detail, next_screen: '' } })

const click = (testId) => async (page) => { await page.getByTestId(testId).click() }
const clicks = (...ids) => async (page) => { for (const id of ids) await page.getByTestId(id).click() }
const fault = (f) => async (page) => { await page.evaluate((p) => window.__thSetTestFault(p), f) }
const setState = (st) => async (page) => { await page.evaluate((p) => window.__thSetTestState(p), st) }
const LIDAR_FAULT = { active: true, fault_type: 'LIDAR_LOST', severity: 'RECOVERABLE' }

// 全状態に効く除外（理由つき）。画面ごとのものは各状態の ignore に書く
export const GLOBAL_IGNORE = {
  // Spec-webui §1.1「高見舎ロゴ」。実装は本物のロゴ（src/shell/logo.js。横長 56×24 を白地の札に載せる）、
  // モックアップは仮の「TH」（30×30）。ロゴが 38 px 広いぶん、プロジェクト名と画面名称が右へずれる（x だけ除く）
  'header-logo': 'Spec-webui §1.1: 本物の高見舎ロゴ（モックアップは仮の TH）',
  'header-brand': { why: 'ロゴの幅の差（header-logo）で右へずれる', only: ['x'] },
  'header-title': { why: 'ロゴの幅の差（header-logo）で右へずれる', only: ['x'] },
}

// 窓の状態で比べる領域（UIR-F1）。下の画面の中身（右列のボタン・計器など）はその画面の状態が測る
const WIN_REGIONS = [
  'header', 'header-r1', 'header-r2', 'header-logo', 'header-brand', 'header-title', 'header-zone', 'header-state', 'header-alert',
  'estop-plate', 'estop', 'body', 'opbar', 'opbar-exit', 'content', 'main', 'rcol',
  'scrim', 'window', 'window-btn', 'relbar',
]
// Spec-webui §3.3.1: 「非常停止中」の札は非常停止の組の色（赤）。モックアップの札は中立の白
const ESTOP_CHIP = { 'header-state': { why: 'Spec-webui §3.3.1: 「非常停止中」の札は非常停止の色（モックアップは中立の白）', only: ['色', '背景'] } }
// 解消のあとのヘッダの「直近の異常」（Spec-webui §1）を出すための履歴の種（機体の /system/fault_history の形）
const FAULT_HISTORY = { __thTestFaultHistory: { records: [{ fault_type: 'LIDAR_LOST', started_at: Math.floor(Date.now() / 1000) - 5, duration_s: 0.1, ongoing: false, mode: 'REPLAY', state: 'RUN', severity: 'RECOVERABLE', outcome: 'PAUSED' }] } }
// S50-log 用: モックアップの異常の履歴と同じ 6 件（新しい順）。H8。
const FH_LOG_T0 = Math.floor(Date.now() / 1000)
const FAULT_HISTORY_LOG = { __thTestFaultHistory: { records: [
  { fault_type: 'LIDAR_LOST', started_at: FH_LOG_T0 - 3600, duration_s: 0.4, ongoing: false, mode: 'PANEL_NAV', state: 'RUN', severity: 'RECOVERABLE', outcome: 'PAUSE' },
  { fault_type: 'ESP32_DISCONNECTED', started_at: FH_LOG_T0 - 7200, duration_s: 45, ongoing: false, mode: 'MANUAL', state: 'RUN', severity: 'RECOVERABLE', outcome: 'PAUSE' },
  { fault_type: 'UI_ESTOP', started_at: FH_LOG_T0 - 10800, duration_s: 44, ongoing: false, mode: 'PREP', state: 'RUN', severity: 'RECOVERABLE', outcome: 'PAUSE' },
  { fault_type: 'ESP32_DISCONNECTED', started_at: FH_LOG_T0 - 12600, duration_s: 20, ongoing: false, mode: 'TEACH_MANUAL', state: 'RUN', severity: 'RECOVERABLE', outcome: 'PAUSE' },
  { fault_type: 'LIDAR_LOST', started_at: FH_LOG_T0 - 13200, duration_s: 39, ongoing: false, mode: 'TEACH_MANUAL', state: 'RUN', severity: 'RECOVERABLE', outcome: 'PAUSE' },
  { fault_type: 'PERSON_DETECTOR_LOST', started_at: FH_LOG_T0 - 14400, duration_s: 3, ongoing: false, mode: 'SUMMON', state: 'RUN', severity: 'RECOVERABLE', outcome: 'PAUSE' },
] } }

// S-00・S-01 の安定性の試験の印（data-pos="main"・"ops"）が「走らせる型」の main・rcol-ops のセレクタに当たる。
// 同じ箱は conn-diag・conn-side・menu-tiles・menu-side で比べているので、ここでは数えない（道具の対応の都合）
const POS_HOOKS = {
  main: '安定性の試験の印（data-pos）。同じ箱は conn-diag／menu-tiles で比べている',
  'rcol-ops': '安定性の試験の印（data-pos）。同じ箱は conn-side／menu-side で比べている',
}
const S = (name, mock, real, extra = {}) => {
  const st = { name, mock, real, ...extra }
  if (/^S0[01]-/.test(name)) st.ignore = { ...POS_HOOKS, ...(extra.ignore ?? {}) }
  return st
}
const NA = (why) => ({ na: why })
// S-11 の計器の値（モックアップの drive と同じ数）。出力・エンコーダは機体から届かないので「—」のまま
const DRIVE_T = Math.floor(Date.now() / 1000)
const DRIVE_TELEM = {
  __thTestWheelSpeeds: { measured: [{ t: DRIVE_T, left: 0.35, right: 0.42 }], command: [{ t: DRIVE_T, left: 0.36, right: 0.44 }] },
  __thTestOdomTwist: { vx: 0.38, wz: 0.15 },
  __thTestLimiterStatus: { action: 'PASS', applied_limit_mps: 0.5, in_linear: 0.4, out_linear: 0.4 },
}
// UIR-F2: 「向く」を押せる段の違い（機体が受け付ける順。th_state の FOLLOW は SELECT で対象があるときだけ ui.confirm を受け、
// CONFIRM（向いた後）と PAUSE では受けない。モックアップは「選んだ」「一時停止」でも押せる絵）
// Spec-webui §3.3.1（D90）: 押せる「向く」は薄い緑（モックアップの明るい地では --act が無く白に落ちている）
const LOOK_GREEN = { why: 'Spec-webui §3.3.1 D90: 押せる「向く」は薄い緑（モックアップは白）', only: ['背景', '枠'] }
const LOOK_ORDER = { 'rcol-btn-1': { why: '機体が受け付ける順: 向くは SELECT で対象があるときだけ（CONFIRM・PAUSE は押せない見た目）', only: ['色', '背景', '枠'] } }

export const STATES = [
  // ---------------- S-00 接続確認（見る・変える）----------------
  // UIR-F1: 「そろった」はメインメニューへ進める（mode IDLE。札なし）。自動判定の種は機体が送る項目（非常停止・IMU・LiDAR）。
  // モックアップの「モーター」は機体の自動点検に無い（始業点検で手で確かめる）ので、印の数は 3 つ（ignore）
  S('S00-ok', "st('connect','ok')", { screen: 'S00', state: { mode: 'IDLE', state: 'NONE' }, seeds: { __thTestLinkStatus: LINK_OK, __thTestAutoCheck: AUTO_OK } }),
  S('S00-lidar', "st('connect','lidar')", { screen: 'S00', state: { mode: 'INIT', state: 'CHECK' }, seeds: { __thTestLinkStatus: LINK_LIDAR, __thTestAutoCheck: AUTO_LIDAR } }),
  S('S00-camera', "st('connect','camera')", NA('実画面の接続確認にカメラの項目が無い（機体の疎通確認がカメラを見ていない）')),
  S('S00-restart', "st('connect','restart')", { screen: 'S00', state: { mode: 'INIT', state: 'CHECK' }, seeds: { __thTestLinkStatus: { ...LINK_LIDAR, restart: { attempt: 2, calls: 1 } }, __thTestAutoCheck: AUTO_OK } }),

  // ---------------- S-01 メインメニュー ----------------
  S('S01-top', "st('menu','top')", { screen: 'S01', state: { mode: 'IDLE', state: 'NONE', tracker_enabled: true } }),
  S('S01-field', "st('menu','field')", { screen: 'S01', state: { mode: 'IDLE', state: 'NONE', tracker_enabled: true }, after: click('s01-group-field') }),
  S('S01-drive', "st('menu','drive')", { screen: 'S01', state: { mode: 'IDLE', state: 'NONE', tracker_enabled: true }, after: click('s01-group-drive') }),
  S('S01-maint', "st('menu','maint')", { screen: 'S01', state: { mode: 'IDLE', state: 'NONE', tracker_enabled: true }, after: click('s01-group-maint') }),
  S('S01-shutdown', "st('menu','shutdown')", { screen: 'S01', state: { mode: 'IDLE', state: 'NONE', tracker_enabled: true, unsaved: ['venue_map', 'route'] },
    seeds: { __thTestServices: { '/shutdown/prepare': { success: true, message: JSON.stringify(['venue_map', 'route']) } } }, after: click('s01-shutdown') },
  { ignore: { 'window-btn-6': { why: 'Spec-webui §3.2.1「停止する」（モックアップは「止める」）', only: ['太さ', '色'] } } }),
  S('S01-autoask', "st('menu','autoask')", { screen: 'S01', state: { mode: 'IDLE', state: 'NONE', tracker_enabled: true }, after: click('s01-open-auto') }),

  // ---------------- S-10 追従走行（走らせる）----------------
  S('S10-pick', "st('follow','pick')", { screen: 'S10', state: { mode: 'FOLLOW', state: 'SELECT', tracker_enabled: true }, seeds: { ...ONSITE, __thTestPersonTargets: TARGETS_NONE } }),
  S('S10-ready', "st('follow','ready')", { screen: 'S10', state: { mode: 'FOLLOW', state: 'CONFIRM', tracker_enabled: true }, seeds: ONSITE }, { ignore: LOOK_ORDER }),
  S('S10-run', "st('follow','run')", { screen: 'S10', state: { mode: 'FOLLOW', state: 'RUN', tracker_enabled: true }, seeds: ONSITE }),
  S('S10-paused', "st('follow','paused')", { screen: 'S10', state: { mode: 'FOLLOW', state: 'PAUSE', tracker_enabled: true }, seeds: ONSITE }, { ignore: LOOK_ORDER }),

  // ---------------- S-11 手動走行（走らせる）----------------
  S('S11-idle', "st('manual','idle')", { screen: 'S11', state: { mode: 'MANUAL', state: 'PAUSE', tracker_enabled: true } },
    { ignore: { 'header-state': '機体の状態の名前: 手動走行の入口は PAUSE（attributes の initial_state）で、札「一時停止中」を出す（モックアップの「止まっている」は札なし）' } }),
  S('S11-drive', "st('manual','drive')", { screen: 'S11', state: { mode: 'MANUAL', state: 'RUN', tracker_enabled: true }, seeds: { __thTestScan: SCAN, ...DRIVE_TELEM } }),
  S('S11-back', "st('manual','back')", { screen: 'S11', state: { mode: 'MANUAL', state: 'RUN', tracker_enabled: true }, seeds: { __thTestScan: SCAN } }),
  S('S11-spin', "st('manual','spin')", { screen: 'S11', state: { mode: 'MANUAL', state: 'RUN', tracker_enabled: true }, seeds: { __thTestScan: SCAN } }),
  S('S11-near', "st('manual','near')", { screen: 'S11', state: { mode: 'MANUAL', state: 'RUN', tracker_enabled: true }, seeds: { __thTestScan: SCAN } }),
  S('S11-paused', "st('manual','paused')", { screen: 'S11', state: { mode: 'MANUAL', state: 'PAUSE', tracker_enabled: true } }),

  // ---------------- S-12 教示（追従）----------------
  S('S12-entry', "st('follow','entry',{teach:true})", { screen: 'S12', state: { mode: 'TEACH_FOLLOW', state: 'ROUTE_SEL', tracker_enabled: true }, seeds: { __thTestRouteCatalog: ROUTES, __thTestPersonTargets: TARGETS } },
    { ignore: { 'rcol-btn-1': { why: '機体が受け付ける順: 記録の前に対象を提示する（DF-D-6）ので、入口でも対象があれば向くを押せる（薄い緑。D90）', only: ['色', '背景', '枠'] } } }),
  // 経路が多い状態（D120: 一覧だけをスクロールし「新しい経路」は固定する。mock 側は S.many で 30 件を出す）
  S('S12-entry-many', "S.many=true; st('follow','entry',{teach:true}); render()", { screen: 'S12', state: { mode: 'TEACH_FOLLOW', state: 'ROUTE_SEL', tracker_enabled: true }, seeds: { __thTestRouteCatalog: ROUTES_MANY, __thTestPersonTargets: TARGETS } },
    { ignore: { 'rcol-btn-1': { why: '機体が受け付ける順: 記録の前に対象を提示する（DF-D-6）ので、入口でも対象があれば向くを押せる（薄い緑。D90）', only: ['色', '背景', '枠'] } } }),
  S('S12-pick', "st('follow','pick',{teach:true})", NA('実画面の教示（追従）は経路を選んだ直後に記録へ進み、「対象を選ぶ」の段を別に持たない（機体が受け付ける順。brief-F0 一致させない）')),
  S('S12-ready', "st('follow','ready',{teach:true})", NA('同上（「選んだ・止まっている」の段が無い）')),
  S('S12-run', "st('follow','run',{teach:true})", { screen: 'S12', state: { mode: 'TEACH_FOLLOW', state: 'REC', tracker_enabled: true }, seeds: { __thTestRouteCatalog: ROUTES, __thTestRoutePreview: PREVIEW, __thTestPersonTargets: TARGETS, __thTestRouteStatus: { recorded_m: 12.4, elapsed_sec: 92, points: 100, start_yaw: 0.5, saved: false } } },
    { ignore: { 'rcol-btn-2': { why: '機体が受け付ける順: 教示は REC からも ui.save を受ける（T-TEACH-04）ので保存を押せる（モックアップは止めてから）', only: ['色', '背景', '枠'] } } }),
  S('S12-paused', "st('follow','paused',{teach:true})", { screen: 'S12', state: { mode: 'TEACH_FOLLOW', state: 'PAUSE', tracker_enabled: true }, seeds: { __thTestRouteCatalog: ROUTES, __thTestRoutePreview: PREVIEW, __thTestPersonTargets: TARGETS } },
    { ignore: { 'rcol-btn-1': LOOK_GREEN } }),

  // ---------------- S-13 教示（手動）----------------
  S('S13-entry', "st('manual','entry',{teach:true})", { screen: 'S13', state: { mode: 'TEACH_MANUAL', state: 'ROUTE_SEL', tracker_enabled: true }, seeds: { __thTestRouteCatalog: ROUTES } }),
  S('S13-entry-many', "S.many=true; st('manual','entry',{teach:true}); render()", { screen: 'S13', state: { mode: 'TEACH_MANUAL', state: 'ROUTE_SEL', tracker_enabled: true }, seeds: { __thTestRouteCatalog: ROUTES_MANY } }),
  // UIR-F2: モックアップの「止まっている」は記録中の札（経路を選ぶと REC。スティックを離しても REC のまま）
  S('S13-idle', "st('manual','idle',{teach:true})", { screen: 'S13', state: { mode: 'TEACH_MANUAL', state: 'REC', tracker_enabled: true }, seeds: { __thTestRoutePreview: PREVIEW } },
    { ignore: { 'rcol-btn-1': { why: '機体が受け付ける順: 記録中（REC）は動いていなくても ui.stop で一時停止にできる（T-TEACH-02）', only: ['色', '背景', '枠'] } } }),
  S('S13-drive', "st('manual','drive',{teach:true})", { screen: 'S13', state: { mode: 'TEACH_MANUAL', state: 'REC', tracker_enabled: true }, seeds: { __thTestRoutePreview: PREVIEW, __thTestScan: SCAN } },
    { ignore: { 'rcol-btn-2': { why: '機体が受け付ける順: 教示は REC からも ui.save を受ける（T-TEACH-04）。画面はスティックを握っているかを状態で持たない', only: ['色', '背景', '枠'] } } }),
  S('S13-paused', "st('manual','paused',{teach:true})", { screen: 'S13', state: { mode: 'TEACH_MANUAL', state: 'PAUSE', tracker_enabled: true }, seeds: { __thTestRoutePreview: PREVIEW } }),
  S('S13-saved', "st('manual','saved',{teach:true})", { screen: 'S13', state: { mode: 'TEACH_MANUAL', state: 'SAVED', tracker_enabled: true }, seeds: { __thTestRoutePreview: PREVIEW } }),

  // ---------------- S-14 教示再生 ----------------
  S('S14-select', "st('replay','select')", { screen: 'S14', state: { mode: 'REPLAY', state: 'ROUTE_SEL', tracker_enabled: true }, seeds: REPLAY }),
  // 経路が多い状態（D120: 一覧だけをスクロールし、トグル・進む・削除は固定する）
  S('S14-select-many', "S.many=true; st('replay','select'); render()", { screen: 'S14', state: { mode: 'REPLAY', state: 'ROUTE_SEL', tracker_enabled: true }, seeds: { ...REPLAY, __thTestRouteCatalog: ROUTES_MANY } }),
  // UIR-F3: 位置合わせの段は /route/status の localize_quality で作る（s14Localize.js）。地図の読み込み中は
  // 地図（/route/map_view）がまだ届いていない LOCALIZE（mapLoadingVisible）
  S('S14-loading', "st('replay','loading')", { screen: 'S14', state: { mode: 'REPLAY', state: 'LOCALIZE', tracker_enabled: true }, seeds: { ...REPLAY, __thTestRouteStatus: { current: { id: 'route_c2', name: '試験ブロックC2' } } } }),
  S('S14-search', "st('replay','search')", { screen: 'S14', state: { mode: 'REPLAY', state: 'LOCALIZE', tracker_enabled: true }, seeds: { ...REPLAY, __thTestRouteStatus: { localize_quality: 'searching' } } },
    { ignore: { 'rcol-btn-1': { why: '機体が受け付ける順: 探索中（searching）は探索と地図の読み直しの最中で、完全グローバルの探索を重ねて出さない（s14Localize.js・S14Replay の globalDisabled）', only: ['色', '背景', '枠'] } } }),
  S('S14-notfound', "st('replay','notfound')", { screen: 'S14', state: { mode: 'REPLAY', state: 'LOCALIZE', tracker_enabled: true }, seeds: { ...REPLAY, __thTestRouteStatus: { localize_quality: 'failed' } } }),
  S('S14-far', "st('replay','far')", { screen: 'S14', state: { mode: 'REPLAY', state: 'LOCALIZE', tracker_enabled: true }, seeds: { ...REPLAY, __thTestRouteStatus: { localize_quality: 'off_route' } } }),
  S('S14-ready', "st('replay','ready')", { screen: 'S14', state: { mode: 'REPLAY', state: 'READY', tracker_enabled: true }, seeds: { ...REPLAY, __thTestRouteStatus: { localize_quality: 'high' } } }),
  S('S14-run', "st('replay','run')", { screen: 'S14', state: { mode: 'REPLAY', state: 'RUN', tracker_enabled: true }, seeds: { ...REPLAY, __thTestRouteStatus: { target_index: 5, cross_track_m: 0.1, cross_track_max_m: 0.3 } } }),
  S('S14-paused', "st('replay','paused')", { screen: 'S14', state: { mode: 'REPLAY', state: 'PAUSE', tracker_enabled: true }, seeds: REPLAY }),
  // 終点: 記録の終端まで走り切った一時停止（/route/status の arrived。§3.7「止まった理由」）
  S('S14-end', "st('replay','end')", { screen: 'S14', state: { mode: 'REPLAY', state: 'PAUSE', tracker_enabled: true }, seeds: { ...REPLAY, __thTestRouteStatus: { arrived: true, current: { id: 'route_c2', name: '試験ブロックC2' } } } },
    { ignore: { 'rcol-btn-2': { why: '機体が受け付ける順: 終点も PAUSE なので「経路を選び直す」を受ける（T-REPLAY-11・SM-3.1.2-103。モックアップは終点で押せない絵）', only: ['色', '背景', '枠'] } } }),

  // ---------------- S-20 試験準備 ----------------
  // 入口: 地図作成が止まっている（/map_session の地図作成中でない。A-9）間は主表示の中央のカード
  S('S20-entry', "st('prep','entry')", { screen: 'S20', state: { mode: 'PREP', state: 'MAPPING', tracker_enabled: true, zone: 'IN' }, seeds: { ...ONSITE, __thTestMappingActive: false } },
    { ignore: Object.fromEntries(['mapctl', 'mapctl-btn-1', 'mapctl-btn-2', 'mapctl-btn-3'].map((k) => [k, '機体から届かない値: 入口では地図作成を始めていないので地図が無く、地図の道具も出さない（モックアップは前回の地図をカードの後ろに描く）'])) }),
  S('S20-mapping', "st('prep','mapping')", { screen: 'S20', state: { mode: 'PREP', state: 'MAPPING', tracker_enabled: true, zone: 'IN', unsaved: ['venue_map'] }, seeds: { ...ONSITE, __thTestMappingActive: true } }),
  S('S20-reg', "st('prep','reg')", { screen: 'S20', state: { mode: 'PREP', state: 'REGISTER', tracker_enabled: true, zone: 'IN', unsaved: ['venue_map'] }, seeds: { ...ONSITE, __thTestMappingActive: true } },
    { ignore: {
      'rcol-btn-1': { why: '機体が受け付ける順: 保存は試験準備のどの段でも受ける（T-PREP-12 の * --ui.save）。モックアップは地図作成中だけ押せる絵', only: ['色', '背景', '枠'] },
    } }),
  S('S20-return', "st('prep','return')", { screen: 'S20', state: { mode: 'PREP', state: 'RETURN', tracker_enabled: true, zone: 'IN', unsaved: ['venue_map'] }, seeds: { ...ONSITE, __thTestMappingActive: true } }),

  // ---------------- S-21 試験（当日）----------------
  S('S21-unloaded', "st('day','unloaded')", { screen: 'S21', state: { mode: 'AT_HOME', state: 'IDLE_H', tracker_enabled: true, zone: 'IN' }, seeds: { ...ONSITE, __thTestMapSession: { slot: 'VENUE', mode: 'UNLOADED', dirty: false, instance_id: 'x' } } }),
  // D111: 待機場所にいる間も「待機場所」は押せるまま（SM-3.1.2-118）。モックアップも押せる絵に直した
  S('S21-home', "st('day','home')", { screen: 'S21', state: { mode: 'AT_HOME', state: 'IDLE_H', tracker_enabled: true, zone: 'IN' }, seeds: ONSITE }),
  S('S21-moving', "st('day','moving')", { screen: 'S21', state: { mode: 'PANEL_NAV', state: 'NAV', tracker_enabled: true, zone: 'IN' }, seeds: ONSITE }),
  S('S21-paused', "st('day','paused')", { screen: 'S21', state: { mode: 'PANEL_NAV', state: 'PAUSE', tracker_enabled: true, zone: 'IN' }, seeds: ONSITE }),
  S('S21-blocked', "st('day','blocked')", { screen: 'S21', state: { mode: 'PANEL_NAV', state: 'BLOCKED', tracker_enabled: true, zone: 'IN' }, seeds: ONSITE }),
  S('S21-panel', "st('day','panel')", { screen: 'S21', state: { mode: 'AT_PANEL', state: 'IDLE_P', tracker_enabled: true, zone: 'IN' }, seeds: ONSITE },
    { ignore: { 'rcol-btn-7': { why: '機体から届かない値: 種にカメラ機能の開く先（/params/get）が無く、「カメラ」は押せない見た目', only: ['色', '背景'] } } }),
  S('S21-working', "st('day','working')", { screen: 'S21', state: { mode: 'AT_PANEL', state: 'WORKING', tracker_enabled: true, zone: 'IN' }, seeds: ONSITE }),
  S('S21-summon', "st('day','summon')", { screen: 'S21', state: { mode: 'SUMMON', state: 'POINT', tracker_enabled: true, zone: 'IN' }, seeds: ONSITE }),
  S('S21-waitclear', "st('day','waitclear')", { screen: 'S21', state: { mode: 'SUMMON', state: 'WAIT_CLEAR', tracker_enabled: true, zone: 'IN' }, seeds: { ...ONSITE, __thTestWaitClear: { distance_m: 0.4, remaining_sec: 7, satisfied: false, verdict: 'WAITING' } } },
    { ignore: { 'rcol-btn-1': { why: '機体が受け付ける順: 退避待ち（SUMMON/WAIT_CLEAR）はジョグを受けない（onsiteSteps の wait_clear_active）。モックアップは押せる絵', only: ['色', '背景', '枠'] } } }),

  // ---------------- S-30 始業点検・S-31 故障診断（手順を進める）----------------
  // モックアップの一覧はモーターを選んだ所（S.check.sel='motor'）。実画面も一覧でモーターを押して同じにする
  S('S30-list', "st('check','list')", { screen: 'S30', state: { mode: 'OPCHECK', state: 'LIST' }, after: click('s30-item-MOTOR') }),
  S('S30-estop', "st('check','estop')", { screen: 'S30', state: { mode: 'OPCHECK', state: 'RUNNING_CHECK' }, seeds: opcheck('ESTOP') }),
  // モックアップの絵は前・後・左を済ませた所（印 3 つ）
  S('S30-motor', "st('check','motor')", { screen: 'S30', state: { mode: 'OPCHECK', state: 'RUNNING_CHECK' }, seeds: opcheck('MOTOR', 'UNKNOWN', 'done=FORWARD,BACK,LEFT hold=NONE') }),
  S('S30-imu', "st('check','imu')", { screen: 'S30', state: { mode: 'OPCHECK', state: 'RUNNING_CHECK' }, seeds: opcheck('IMU') }),
  // 結果が出たら機体は一覧（LIST）へ戻り、結果の表示は画面が持つ（Spec-webui §3.12「結果」）。届いた結果で作る
  S('S30-lidarNg', "st('check','lidarNg')", { screen: 'S30', state: { mode: 'OPCHECK', state: 'LIST' }, seeds: { __thTestScan: SCAN },
    after: async (page) => { await page.evaluate(() => window.__thSetTestOpcheckStatus({ item: 'LIDAR', result: 'NG', detail: 'blind_mismatch', next_screen: 'lidar_calib', basis_json: JSON.stringify([
      { key: 'coverage_gap_deg', value: 7.5, threshold: 20, unit: 'deg', cmp: 'lt', ok: true },
      { key: 'scan_period_s', value: 0.1, threshold: 2, unit: 's', cmp: 'le', ok: true },
      { key: 'blind_offset_deg', value: 95.1, threshold: 5, unit: 'deg', cmp: 'le', ok: false }]) })) } }),
  S('S31-repair', "st('check','repair')", { screen: 'S31', state: { mode: 'OPCHECK', state: 'REPAIR' }, seeds: opcheck('MOTOR', 'NG', 'sign_mismatch_L') }),

  // ---------------- S-40 校正（手順を進める）----------------
  S('S40-list', "st('calib','list')", { screen: 'S40', state: { mode: 'CALIB', state: 'LIST' }, seeds: { __thTestCalibStatus: calib({ result: 'IDLE', item: '', step: '' }) } }),
  S('S40-s1', "st('calib','s1')", { screen: 'S40', state: { mode: 'CALIB', state: 'S1' }, seeds: { __thTestCalibStatus: calib({ step: 'S1', result: 'GUIDE' }) } }),
  S('S40-s2', "st('calib','s2')", { screen: 'S40', state: { mode: 'CALIB', state: 'S2' }, seeds: { __thTestCalibStatus: calib({ step: 'S2', result: 'RUNNING' }) } }),
  // モックアップの確認は実測を入れて補正前後の値が出た所（機体の PREVIEW_OK。「確定する」を押せる）
  S('S40-s3', "st('calib','s3')", { screen: 'S40', state: { mode: 'CALIB', state: 'S3' }, seeds: { __thTestCalibStatus: calib({ step: 'S3', result: 'PREVIEW_OK' }) } }),
  S('S40-s4', "st('calib','s4')", { screen: 'S40', state: { mode: 'CALIB', state: 'S4' }, seeds: { __thTestCalibStatus: calib({ step: 'S4', result: 'VERIFY' }) } },
    { ignore: { 'foot-btn-2': { why: '機体が受け付ける順: 検証（S4）は ui.calib_next を受けない（検証の実測を送ると機体が確定して一覧へ戻る。T-CAL-05）ので「完了」は押せない見た目。モックアップは押せる絵', only: ['色', '背景', '枠'] } } }),
  S('S40-imu1', "st('calib','imu1')", { screen: 'S40', state: { mode: 'CALIB', state: 'S1' }, seeds: { __thTestCalibStatus: calib({ item: 'IMU', step: 'S1', result: 'GUIDE' }) } }),
  // モックアップの死角は「選ぶ」の段（まわりの図の上でなぞる）。実画面でなぞるのは S2（BlindScanSelect）
  S('S40-blind', "st('calib','blind')", { screen: 'S40', state: { mode: 'CALIB', state: 'S2' }, seeds: { __thTestCalibStatus: calib({ item: 'BLIND', step: 'S2', result: 'RUNNING' }), __thTestScan: SCAN } },
    { ignore: { 'foot-btn-2': { why: '機体が受け付ける順: 死角の選ぶ段（S2）は ui.calib_next を受けない（選んだ範囲は図の下の「確認」で送り、機体の evt.calib_step_done で確かめるの段へ進む。T-CAL-03）。モックアップは押せる絵', only: ['色', '背景', '枠'] } } }),
  // 履歴: 一覧の右上の「履歴」を押す（モックアップの hist は直進の履歴を開いた所）
  S('S40-hist', "st('calib','hist')", { screen: 'S40', state: { mode: 'CALIB', state: 'LIST' }, seeds: { __thTestCalibStatus: calib({ result: 'IDLE', item: '', step: '' }) }, after: click('s40-history') }),

  // ---------------- S-50 設定（見る・変える）----------------
  // notify・screen・dev: 押したときに効くので「保存」もいつ効くかの印も無い（D109。spec §3.15・モックアップも同じ）
  // log は履歴のある状態で比べる（モックアップの異常の履歴と同じ件数・順）。シードは下の FAULT_HISTORY_LOG。
  ...['run', 'loc', 'notify', 'screen', 'link', 'log', 'blind', 'dev'].map((sec) =>
    S(`S50-${sec}`, `st('settings','${sec}')`, {
      screen: 'S01', state: { mode: 'IDLE', state: 'NONE', tracker_enabled: true },
      ...(sec === 'log' ? { seeds: FAULT_HISTORY_LOG } : {}),
      after: clicks('s01-open-settings', `s50-sec-${sec}`),
    }, sec === 'link' ? { ignore: { 'foot-btn-1': { why: '機体から届かない値: 種にカメラのアドレスが無く、保存は押せない見た目', only: ['色', '背景'] } } } : {})),

  // ---------------- S-60 自律測定 ----------------
  S('S60-wait', "st('auto','wait')", NA('実機では未実装の画面（モックアップの付録）')),
  S('S60-turn', "st('auto','turn')", NA('同上')),
  S('S60-paused', "st('auto','paused')", NA('同上')),

  // ---------------- 窓（異常・非常停止・確認）----------------
  // モックアップの図解（docs/manual/tools/shots.py）と同じく、教示再生の再生中に重ねる
  S('W1-fault', "st('replay','run'); ab('fault')", { screen: 'S14', state: { mode: 'REPLAY', state: 'PAUSE', tracker_enabled: true }, seeds: REPLAY, after: fault(LIDAR_FAULT) }, { regions: WIN_REGIONS }),
  S('W1-resolved', "st('replay','run'); ab('fault'); ab('resolved')", { screen: 'S14', state: { mode: 'REPLAY', state: 'PAUSE', tracker_enabled: true }, seeds: { ...REPLAY, ...FAULT_HISTORY }, after: async (page) => { await fault(LIDAR_FAULT)(page); await fault({ ...LIDAR_FAULT, active: false })(page) } }, { regions: WIN_REGIONS }),
  // 実画面は再生中から非常停止へ移す。D107（UIR-F1）で、非常停止の間も再生の画面のまま窓を重ねる（モックアップと同じ）
  S('W2-estop', "st('replay','run'); ab('estop')", { screen: 'S14', state: { mode: 'REPLAY', state: 'RUN', tracker_enabled: true }, seeds: REPLAY,
    after: setState({ mode: 'ESTOP', state: 'NONE', prev_mode: 'REPLAY', estop_from_ui: true, estop_ui: true, estop_hw: false }) },
    { regions: WIN_REGIONS, ignore: ESTOP_CHIP }),
  S('W2-carry', "st('replay','run'); ab('carry')", { screen: 'S14', state: { mode: 'REPLAY', state: 'RUN', tracker_enabled: true }, seeds: REPLAY,
    after: setState({ mode: 'CARRY', state: 'NONE', prev_mode: 'REPLAY', estop_hw: true }) },
    { regions: WIN_REGIONS, ignore: ESTOP_CHIP }),
  // W-4（記録の保存の確認）: モックアップは教示（手動）の記録中に「終了」。実画面も同じく、機体は「終了」で
  // FINISH（保存の確認待ち）に止まり、教示の画面の上に W-4 を出す（D112。transitions.yaml T-TEACH-07）。
  // 「やめる」「破棄して終了」「保存して終了」の 3 つ。
  S('W4-save', "st('manual','drive',{teach:true}); act1('exit')", { screen: 'S13', state: { mode: 'TEACH_MANUAL', state: 'FINISH', tracker_enabled: true },
    seeds: { __thTestSystemEffect: { name: 'ask_save_if_unsaved', dest: 'WebUI', args_json: JSON.stringify({ route_id: '経路 4' }) }, __thTestRouteStatus: { points: 12, saved: false, state: 'REC', recorded_m: 8.6, elapsed_sec: 30 } } },
    { regions: ['scrim', 'window', 'window-btn'] }),
  // W-6（手動の窓）: 教示再生の再生中に右列の「手動」で開く（モックアップ act1('jog')）
  S('W6-jog', "st('replay','run'); act1('jog')", { screen: 'S14', state: { mode: 'REPLAY', state: 'RUN', tracker_enabled: true }, seeds: REPLAY, after: click('s14-manual') },
    { regions: [...WIN_REGIONS, 'w6', 'w6-head', 'w6-close', 'w6-brake', 'w6-stick', 'w6-speed'] }),
]
