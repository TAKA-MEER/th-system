// e2e/helpers.js — shared setup for shell e2e specs.
//
// The shell must be testable with no rosbridge backend at all (there is
// none in CI, and the offline requirement means the production build must
// never depend on one to render). `window.__thTestState`, read by
// ros/useSystemState.js before it opens any WebSocket, lets a spec seed
// (and later mutate, via `window.__thSetTestState`) the SystemState the
// shell renders against.
export async function gotoWithState(page, state = {}) {
  await page.addInitScript((s) => { window.__thTestState = s }, state)
  await page.goto('/')
}

export async function setTestState(page, patch) {
  await page.evaluate((p) => window.__thSetTestState(p), patch)
}

export async function setTestFault(page, patch) {
  await page.evaluate((p) => window.__thSetTestFault(p), patch)
}

// 8-g P5a-ui: /measure/status を種にして開く。useMeasureStatus.js は
// window.__thTestMeasureStatus を初回値にし、window.__thSetTestMeasureStatus で
// 表示を更新する。
export async function gotoScreenWithMeasure(page, screen, state, measure) {
  await page.addInitScript(({ s, scr, m }) => {
    window.__thTestState = s
    window.__thTestScreen = scr
    window.__thTestMeasureStatus = m
  }, { s: state, scr: screen, m: measure })
  await page.goto('/')
}

export async function setTestMeasureStatus(page, value) {
  await page.evaluate((v) => window.__thSetTestMeasureStatus(v), value)
}

// /safety/active_faults の 1 通が届いたふり。types は辞書順の配列
// （useSystemState.js の window.__thSetTestActiveFaults が受ける形に合わせる）。
export async function setTestActiveFaults(page, types) {
  await page.evaluate((t) => window.__thSetTestActiveFaults({ types: t }), types)
}

// WP-UI-02: opens a specific screen directly (src/main.jsx's
// window.__thTestScreen hook), instead of the WP-UI-01 OperationCard
// harness gotoWithState() defaults to. Existing specs (estop-clickable etc.)
// must keep using gotoWithState() unchanged -- they depend on the harness's
// [data-testid="opcard-harness"] -- so this is a separate helper, not a
// change to gotoWithState() itself.
export async function gotoScreen(page, screen, state = {}) {
  await page.addInitScript(({ s, scr }) => {
    window.__thTestState = s
    window.__thTestScreen = scr
  }, { s: state, scr: screen })
  await page.goto('/')
}

// 起動時の自動点検（Spec-ops.md §2.6）: S-00 / S-01 を自動判定の種付きで開く。
// useAutoCheckStatus.js は window.__thTestAutoCheck を初期値にし、
// window.__thSetTestAutoCheck で表示を更新する（useDevMode.js と同じ流儀）。
// A-13: 端末を開き直した状態を再現する。__thTestScreen='S00' は通常
// 「S-00 を明示的に開いた」初期値だが、__thTestReopen を立てると開いていない
// 状態にし、最初に受け取った mode から画面を導出させる（実機で走行中に
// ブラウザを閉じて開き直したときと同じ）。mode が INIT なら S-00 のまま。
export async function gotoReopen(page, state = {}) {
  await page.addInitScript((s) => {
    window.__thTestState = s
    window.__thTestScreen = 'S00'
    window.__thTestReopen = true
  }, state)
  await page.goto('/')
}

export async function gotoScreenWithAutoCheck(page, screen, state, auto) {
  await page.addInitScript(({ s, scr, a }) => {
    window.__thTestState = s
    window.__thTestScreen = scr
    window.__thTestAutoCheck = a
  }, { s: state, scr: screen, a: auto })
  await page.goto('/')
}

export async function setTestAutoCheck(page, value) {
  await page.evaluate((v) => window.__thSetTestAutoCheck(v), value)
}

// WP-TRANSIT-01: opens a screen with a seeded /safety/limiter_status value.
// useLimiterStatus.js reads window.__thTestLimiterStatus on first render
// (mirroring __thTestState), so it must be set via addInitScript.
export async function gotoScreenWithLimiter(page, screen, state, limiter) {
  await page.addInitScript(({ s, scr, lim }) => {
    window.__thTestState = s
    window.__thTestScreen = scr
    window.__thTestLimiterStatus = lim
  }, { s: state, scr: screen, lim: limiter })
  await page.goto('/')
}

// Mutate the seeded limiter status after mount (useLimiterStatus.js installs
// window.__thSetTestLimiterStatus, mirroring __thSetTestState).
export async function setTestLimiter(page, value) {
  await page.evaluate((v) => window.__thSetTestLimiterStatus(v), value)
}

// P5 / demo-teach-replay: opens a screen with a seeded /route/catalog routes
// array. useRouteCatalog.js reads window.__thTestRouteCatalog on first render
// (mirroring __thTestLimiterStatus), so it must be set via addInitScript.
export async function gotoScreenWithRouteCatalog(page, screen, state, routes) {
  await page.addInitScript(({ s, scr, r }) => {
    window.__thTestState = s
    window.__thTestScreen = scr
    window.__thTestRouteCatalog = r
  }, { s: state, scr: screen, r: routes })
  await page.goto('/')
}

// WS-3 / demo-teach-replay: opens S-14 with the route-preview data seeded --
// /route/catalog (routes list), /route/preview (points, as [{x,y},...]) and
// /route/status (for target_index). useRouteCatalog / useRoutePreview /
// useRouteStatus read window.__thTest<Name> on first render, so all must be
// set via addInitScript.
export async function gotoScreenWithRoutePreview(page, screen, state, { routes, preview, status }) {
  await page.addInitScript(({ s, scr, r, pv, st }) => {
    window.__thTestState = s
    window.__thTestScreen = scr
    window.__thTestRouteCatalog = r
    window.__thTestRoutePreview = pv
    window.__thTestRouteStatus = st
  }, { s: state, scr: screen, r: routes, pv: preview, st: status })
  await page.goto('/')
}

// WS-6.4 / demo-teach-replay: opens the screen with the route-robot preview
// seeded -- routes/catalog, /route/preview (points), /route/status (target_index),
// the robot odom pose ({x,y,yaw} for __thTestOdomPose), a /scan_filtered
// LaserScan-minimal (angle_min/angle_increment/ranges), an optional /map
// OccupancyGrid (for __thTestRouteMap) and an optional /route/robot_pose
// ({x,y,yaw,frame} for __thTestRoutePose). useOdomPose / useRoutePreview /
// useRouteStatus / useRouteCatalog / useRouteMap / useRoutePose and
// RoutePreview's scan all read their window.__thTest<Name> on first render, so
// every seed must be set via addInitScript.
export async function gotoScreenWithRouteRobot(page, screen, state, { routes, preview, status, pose, scan, map, routePose, openStage }) {
  await page.addInitScript(({ s, scr, r, pv, st, ps, sc, mp, rp, os }) => {
    window.__thTestState = s
    window.__thTestScreen = scr
    window.__thTestRouteCatalog = r
    window.__thTestRoutePreview = pv
    window.__thTestRouteStatus = st
    if (ps) window.__thTestOdomPose = ps
    // S-13 の RoutePreview は __thTestRouteScan、S-14 の OnsiteMap 経路は
    // useScan の __thTestScan を読む。両方に seed してどちらの画面でも通るように。
    if (sc) { window.__thTestRouteScan = sc; window.__thTestScan = sc }
    if (mp) window.__thTestRouteMap = mp
    if (rp) window.__thTestRoutePose = rp
    if (os !== undefined) window.__thTestOpenStage = os
  }, { s: state, scr: screen, r: routes, pv: preview, st: status, ps: pose, sc: scan, mp: map, rp: routePose, os: openStage })
  await page.goto('/')
}

// 1b-6 (SG-B2): /system/effect を種にして画面を開く。useSystemEffect.js は
// window.__thTestSystemEffect を初回値にし、window.__thSetTestSystemEffect で
// 表示を更新する (useWaitClearStatus.js と同じ流儀)。ソケットは張らないが、
// 帯の表示は本番の購読 hook (useSystemEffect -> useGuideBanner -> GuideBanner)
// を通る (部品に直接 props を渡さない)。
export async function gotoScreenWithEffect(page, screen, state, effect) {
  await page.addInitScript(({ s, scr, e }) => {
    window.__thTestState = s
    window.__thTestScreen = scr
    if (e) window.__thTestSystemEffect = e
  }, { s: state, scr: screen, e: effect })
  await page.goto('/')
}

export async function setTestEffect(page, value) {
  await page.evaluate((v) => window.__thSetTestSystemEffect(v), value)
}

// Stubs a std_srvs/Trigger-shaped service call (ros/useStdTrigger.js's test
// hook) for /shutdown/prepare / /shutdown/execute. Must be called via
// addInitScript (before the page's first render) since S01Main reads
// window.__thTestServices synchronously on first call.
export async function stubServices(page, services) {
  await page.addInitScript((s) => { window.__thTestServices = s }, services)
}

// 1b-6 SG-B6: 接続断（stale）のふり。S-01 は /shutdown/execute の成功だけでは
// 完了を出さず、stale を待つ。ros/useSystemState.js の試験専用の縫い目。
export async function setTestStale(page, value) {
  await page.evaluate((v) => window.__thSetTestStale(v), value)
}

// WP-UI-06/07: opens S-20/S-21 with the onsite data seeded -- /onsite/pins
// (PinList's pins array), /person/targets (PersonTargets-shaped msg), /odom pose
// ({x,y,yaw}), and service stubs read at call time: /onsite/two_point
// (__thTestTwoPoint), /onsite/edit_pin (__thTestEditPin), /onsite/declare_home
// (__thTestDeclareHome), /onsite/select_pin (__thTestSelectPin). For S-21 the
// topic seeds /onsite/home_declared (__thTestHomeDeclared) and /onsite/wait_clear
// (__thTestWaitClear) are read on first render instead.
// brief-MAP-COSTMAP: S-20/S-21 の地図タブに重ねるデータもここから seed できる。
// costmap は /global_costmap/costmap（__thTestCostmap, useOnsiteCostmap）、
// plannedPath は /plan（__thTestPlannedPath, usePlannedPath、[{x,y},...] の配列）。
// どちらも無ければ not-present（描かない）側のテストになる。
// useOnsitePins / usePersonTargets / useOdomPose / useHomeDeclared /
// useWaitClearStatus read their window.__thTest<Name> on first render, so every
// seed must be set via addInitScript.
// brief-onsite-ux2 F-2: S-20/S-21 の地図タブは /route/map_view（useRouteMap,
// __thTestRouteMap）ではなく onsite 専用の /onsite/map_view（useOnsiteMapView,
// __thTestOnsiteMap）を見るようになったため、この helper の `routeMap` 引数は
// __thTestOnsiteMap を seed する（このヘルパーは S-20/S-21 専用で、S-13/S-14 の
// gotoScreenWithRouteRobot とは別系統）。
// brief-onsite-ux2 F-6: `mappingActive` は /slam_control/mapping_active
// （useMappingActive, __thTestMappingActive）を seed する。true/false/undefined
// （=不明のまま）を区別できるよう、他の bool 引数と違い `!== undefined` で判定する
// （false を明示的に seed できないと「地図作成停止中」のケースを再現できない）。
export async function gotoScreenWithOnsite(
  page, screen, state,
  {
    pins, targets, twoPoint, editPin, pose, declareHome, selectPin, homeDeclared, waitClear,
    routeMap, openVenueMap, mappingActive, personStatus, costmap, plannedPath, scan,
    pinWarning, resolvePin, paramsStubs, openStage, panelProgress,
    // S-20「続きから再開」(/map_session/open resume) の応答。unlockOnsiteMap が
    // 通るように既定は成功。失敗を見る試験は {success:false} を渡す。
    resumeVenueMap = { success: true, message: '' },
  },
) {
  await page.addInitScript(({ s, scr, p, t, tp, ep, ps, dh, sp, hd, wc, rm, ovm, ma, pst, cm, pp, sc, pw, rsp, pstub, os, pg, rvm }) => {
    window.__thTestState = s
    window.__thTestScreen = scr
    if (p) window.__thTestOnsitePins = p
    // D126・D127: /onsite/panel_progress（ros/usePanelProgress.js）。
    if (pg) window.__thTestPanelProgress = pg
    if (t) window.__thTestPersonTargets = t
    if (tp) window.__thTestTwoPoint = tp
    if (ep) window.__thTestEditPin = ep
    if (ps) {
      window.__thTestOdomPose = ps
      // brief-onsite-fix C: 地図タブのロボット位置は odom でなく map フレーム
      // （/route/robot_pose、useRoutePose）。既存 e2e は pose を渡すだけだったので、
      // 同じ値を route pose にも注入して地図上のロボットマーカーが出るようにする。
      window.__thTestRoutePose = ps
    }
    if (dh) window.__thTestDeclareHome = dh
    if (sp) window.__thTestSelectPin = sp
    if (hd) window.__thTestHomeDeclared = hd
    if (wc) window.__thTestWaitClear = wc
    if (rm) window.__thTestOnsiteMap = rm
    if (ovm) window.__thTestOpenVenueMap = ovm
    if (rvm) window.__thTestResumeVenueMap = rvm
    if (ma !== undefined) window.__thTestMappingActive = ma
    if (os !== undefined) window.__thTestOpenStage = os
    // MAP-1: 地図タブの追従対象者マーカー（ros/usePersonStatus.js）。
    if (pst) window.__thTestPersonStatus = pst
    // brief-MAP-COSTMAP: 地図タブの costmap（/global_costmap/costmap）と直近の
    // Nav2 経路（/plan）のシード（ros/useCostmap.js / ros/usePlannedPath.js）。
    if (cm) window.__thTestCostmap = cm
    if (pp) window.__thTestPlannedPath = pp
    // MAP-SCAN: 地図タブの LiDAR 点群オーバーレイ（ros/useScan.js）。
    if (sc) window.__thTestScan = sc
    // WS-9AB: 壁近接警告（ros/usePinWarning.js）と 3 択の resolve スタブ。
    if (pw) window.__thTestPinWarning = pw
    if (rsp) window.__thTestResolvePin = rsp
    // S-50 / S-21 の /params/get・/params/set スタブ（useParamsOverrides.js）。
    if (pstub) window.__thParamsStubs = pstub
  },
  {
    s: state, scr: screen, p: pins, t: targets, tp: twoPoint, ep: editPin, ps: pose,
    dh: declareHome, sp: selectPin, hd: homeDeclared, wc: waitClear, rm: routeMap, ovm: openVenueMap,
    ma: mappingActive, pst: personStatus, cm: costmap, pp: plannedPath, sc: scan,
    pw: pinWarning, rsp: resolvePin, pstub: paramsStubs, os: openStage, pg: panelProgress, rvm: resumeVenueMap,
  })
  await page.goto('/')
}

// WP-UI-06: the service calls recorded by ros/useOnsiteService.js's test hook
// (shape { service, request }).
export async function onsiteServiceCalls(page) {
  return page.evaluate(() => window.__thOnsiteServiceCalls ?? [])
}

// brief-onsite-ux2 F-6: the std_srvs/Trigger calls recorded by
// ros/useStdTrigger.js's test hook (shape { service }).
export async function stdTriggerCalls(page) {
  return page.evaluate(() => window.__thStdTriggerCalls ?? [])
}

// A-11: ros/useStdSetBool.js の test hook が記録した呼び出し（shape { service, data }）。
export async function stdSetBoolCalls(page) {
  return page.evaluate(() => window.__thStdSetBoolCalls ?? [])
}

// brief-onsite-ux2 F-6: S-20 の地図タブは「地図作成開始」を押すまで OnsiteMap を
// マウントしない。段1が既に完了扱いだった旧仕様に依存する既存 e2e（手順バーの
// current が段2から始まる、等）はこのヘルパーでゲートを開けてから続ける。
// gotoScreenWithOnsite の mappingActive を明示的に seed していない場合、
// mappingActive===null（不明）のままだとボタンが非活性なので既定で true を渡す。
export async function unlockOnsiteMap(page) {
  // 画面の作り直し（Spec-webui §3.10）: 地図作成中（mappingActive===true）は
  // 入口カードが出ずに地図が直接出る。この場合は押すものが無いので何もしない。
  const gate = page.locator('[data-testid="s20-map-gate-start"]')
  if (await gate.count()) await gate.click()
}

// brief-onsite-ux2 F-6: S-21 の地図タブは「保存した会場地図を開く」（/map_session/open
// の応答 success）まで OnsiteMap をマウントしない。呼び出し側は openVenueMap:
// { success: true, message: '' } を gotoScreenWithOnsite に渡しておくこと
// （既定スタブは success:false で解禁されない）。
export async function unlockOnsiteVenueMap(page) {
  await page.locator('[data-testid="s21-map-gate-open"]').click()
}

// WP-UI-06: mutate the seeded pins / targets after mount
// (useOnsitePins / usePersonTargets install __thSetTestOnsitePins /
// __thSetTestPersonTargets, mirroring __thSetTestState).
export async function setTestOnsitePins(page, v) {
  await page.evaluate((x) => window.__thSetTestOnsitePins(x), v)
}

// /onsite/panel_progress の次の 1 通（usePanelProgress の test hook）。
export async function setTestPanelProgress(page, v) {
  await page.evaluate((x) => window.__thSetTestPanelProgress(x), v)
}

// PanelProgress.msg の形。
export function panelProgress(nextKind, nextId, { visited = [], last = '' } = {}) {
  return { visited_ids: visited, last_id: last, next_kind: nextKind, next_id: nextId }
}

// /slam_control/mapping_active を送り直す（useMappingActive の test hook）。
export async function setTestMappingActive(page, v) {
  await page.evaluate((x) => window.__thSetTestMappingActive(x), v)
}

export async function setTestPersonTargets(page, v) {
  await page.evaluate((x) => window.__thSetTestPersonTargets(x), v)
}

// WP-UI-07: mutate the seeded /onsite/home_declared / /onsite/wait_clear values
// after mount (useHomeDeclared / useWaitClearStatus install
// __thSetTestHomeDeclared / __thSetTestWaitClear, mirroring __thSetTestState).
export async function setTestHomeDeclared(page, v) {
  await page.evaluate((x) => window.__thSetTestHomeDeclared(x), v)
}

export async function setTestWaitClear(page, v) {
  await page.evaluate((x) => window.__thSetTestWaitClear(x), v)
}

// Stubs a /system/trigger response per trigger name (ros/useTrigger.js's test
// hook, window.__thTestTrigger) so an e2e spec can drive the *accepted* path
// of ui.enter_mode (e.g. S-01 -> S-11, DetailedDesign-wp3.md WP-TRANSIT-01)
// offline. Un-stubbed triggers resolve as a denial. Must be set via
// addInitScript so the values are present before the screen renders.
export async function stubTrigger(page, triggers) {
  await page.addInitScript((t) => { window.__thTestTrigger = t }, triggers)
}

// Press-and-hold the virtual stick at `stick` (a Locator for `.stick svg`)
// with a real mouse gesture. `offsetX`/`offsetY` は中心からの倒し量を
// **短辺の半分に対する割合**で与える（右／上が正。1.0 = 円の縁）。 Uses page.mouse so the pointer is a genuine active
// pointer and the stick's setPointerCapture() succeeds; the button stays
// down for the caller to release with page.mouse.up(). See
// jog-lease-rate.spec.js / w6-stick-responds.spec.js.
export async function downOnStick(page, stick, { offsetX = 0.45, offsetY = 0 } = {}) {
  const box = await stick.boundingBox()
  if (!box) throw new Error('stick svg has no bounding box (is it visible?)')
  const cx = box.x + box.width / 2
  const cy = box.y + box.height / 2
  // オフセットは **短辺** に対する割合で与える（VirtualStick の update() と
  // 同じ基準）。走行タブでは `.stick` が横に伸びて箱が 1129x230 になるため、
  // 箱の幅を基準にすると円の外側を押すことになる。
  const span = Math.min(box.width, box.height) / 2
  await page.mouse.move(cx + offsetX * span, cy + offsetY * span)
  await page.mouse.down()
}

export async function jogPublishes(page, topic) {
  return (await page.evaluate(() => window.__thJogPublishes ?? []))
    .filter((p) => p.topic === topic)
}

// WP-DEV-01B: /system/dev_mode を種にして画面を開く。useDevMode.js は
// window.__thTestDevMode を初回値にし、window.__thSetTestDevMode で表示を
// 更新、送信は window.__thDevParamCalls に記録する（useTrigger.js と同型）。
export async function gotoScreenWithDevMode(page, screen, state, dev) {
  await page.addInitScript(({ s, scr, d }) => {
    window.__thTestState = s
    window.__thTestScreen = scr
    window.__thTestDevMode = d
  }, { s: state, scr: screen, d: dev })
  await page.goto('/')
}

export async function setTestDevMode(page, value) {
  await page.evaluate((v) => window.__thSetTestDevMode(v), value)
}

export async function devParamCalls(page) {
  return page.evaluate(() => window.__thDevParamCalls ?? [])
}

// brief-tracker-default-off §3.4: /system/set_flag の呼び出しを記録した
// window.__thSetFlagCalls（ros/useSetFlag.js のテストフック。形状
// { flag, value, requester }）。「人検出を開始/停止」が本当に送ることを
// e2e が数える（変異③: ボタンを onClick 空にするとこの配列が空のまま赤）。
export async function setFlagCalls(page) {
  return page.evaluate(() => window.__thSetFlagCalls ?? [])
}

// brief-tracker-default-off §3.4: /system/set_flag の応答スタブ
// （ros/useSetFlag.js の window.__thTestSetFlag、キー=flag名、値=関数）。
// 関数は addInitScript の引数では渡せない（シリアライズで落ち、何もスタブされない）
// ので、応答の定義を JSON で受け取り、スクリプト内で関数を組み立てる:
//   stubSetFlag(page, { tracker_enabled: { accepted: true, reject_reason_key: null } })
// goto の前に呼ぶこと（addInitScript は次のナビゲーションから効く）。
// 必須ではない（未スタブ時は拒否扱い）。
export async function stubSetFlag(page, defs) {
  await page.addInitScript((d) => {
    const stubs = {}
    for (const [flag, res] of Object.entries(d)) {
      stubs[flag] = () => ({ accepted: !!res.accepted, reject_reason_key: res.reject_reason_key ?? null })
    }
    window.__thTestSetFlag = stubs
  }, defs)
}

// SG-B9: S-50 の一般タブが読むパラメータ取得の部分スタブ。
// `window.__thTunableStubs = { [nodeName]: { values: {...} } }`（ros/useTunableParams.js
// のテストフック）。エントリがあるノードは values を返し、無いノードは reject
// （本番でノードが起動していないときの到達不能と同じ）になる。
// apply/save の呼び出しは `window.__thTunableApplyCalls` /
// `window.__thTunableSaveCalls` に記録される。
export async function gotoScreenWithTunables(page, screen, state, stubs) {
  await page.addInitScript(({ s, scr, t }) => {
    window.__thTestState = s
    window.__thTestScreen = scr
    window.__thTunableStubs = t
  }, { s: state, scr: screen, t: stubs })
  await page.goto('/')
}

export async function tunableApplyCalls(page) {
  return page.evaluate(() => window.__thTunableApplyCalls ?? [])
}

// SG-B8: S-50 の速度プリセット区画が読む /params/get・/params/set の部分スタブ
// （ros/useParamsOverrides.js のテストフック）。
// `window.__thParamsStubs = { get: {...}|(names)=>({...}), set: {...}|(values)=>({...}) }`。
// /params/set の呼び出しは `window.__thParamsSetCalls` に記録される。
export async function gotoScreenWithParams(page, screen, state, stubs) {
  await page.addInitScript(({ s, scr, p }) => {
    window.__thTestState = s
    window.__thTestScreen = scr
    window.__thParamsStubs = p
  }, { s: state, scr: screen, p: stubs })
  await page.goto('/')
}

export async function paramsSetCalls(page) {
  return page.evaluate(() => window.__thParamsSetCalls ?? [])
}

// Spec-safety §11: S-50 の機体スピーカー区画を /speaker/cue・/speaker/status の
// 種付きで開く。useSpeaker.js は window.__thTestSpeaker を初期値にし、
// window.__thSetTestSpeaker で表示を更新、送信は window.__thSpeakerParamCalls に
// 記録する（useDevMode.js と同じ流儀）。
export async function gotoScreenWithSpeaker(page, screen, state, speaker) {
  await page.addInitScript(({ s, scr, sp }) => {
    window.__thTestState = s
    window.__thTestScreen = scr
    window.__thTestSpeaker = sp
  }, { s: state, scr: screen, sp: speaker })
  await page.goto('/')
}

export async function setTestSpeaker(page, value) {
  await page.evaluate((v) => window.__thSetTestSpeaker(v), value)
}

export async function speakerParamCalls(page) {
  return page.evaluate(() => window.__thSpeakerParamCalls ?? [])
}

// S-11 の計器・まわりの図（Spec-webui.md §3.5）: /odom・WheelFeedback・
// WheelCommand（/esp32/wheel_cmd_speed）・LimiterStatus・/scan・死角の値を種で流す。
// モーター出力・エンコーダは機体から届かないので種では与えず、画面は「—」を出す。
export async function gotoScreenWithManualTelemetry(page, screen, state, telemetry) {
  await page.addInitScript(({ s, scr, t }) => {
    window.__thTestState = s
    window.__thTestScreen = scr
    window.__thTestWheelSpeeds = t.wheels ?? { measured: [], command: [] }
    window.__thTestOdomTwist = t.twist ?? null
    window.__thTestLimiterStatus = t.limiter ?? null
    window.__thTestScan = t.scan ?? null
    if (t.blindRanges) {
      window.__thTunableStubs = { lidar_filter: { values: { blind_angle_ranges: t.blindRanges } } }
    }
  }, { s: state, scr: screen, t: telemetry })
  await page.goto('/')
}

// 自動ブレーキが止める距離（obstacle_limiter の obstacle_floor_distance_m）を種で与える。
// 近い物の縁・距離・黄の点はこれを読めたときだけ出る（D137）。goto より前に呼ぶ。
export async function stubStopDistance(page, floorM = 0.575) {
  await page.addInitScript((f) => {
    window.__thTunableStubs = {
      ...(window.__thTunableStubs ?? {}),
      obstacle_limiter: { values: { obstacle_floor_distance_m: f } },
    }
  }, floorM)
}
