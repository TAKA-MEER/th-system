// e2e/helpPlaceCases.js — 説明の置き場所の試験（help-place.spec.js）で開く画面と、そこで見る鍵。
// 1 件 = [名前, 画面, /system/state, 種, 出すまでに押すボタン, 見る鍵]。
// 説明のあるボタンが増えたら、出ている場面の鍵の列に足す（足し忘れは help-place.spec.js の 1 件目が落とす）。
import { HELP_TEXTS } from '../src/i18n/help.js'

const pin = (id, name, kind, x, y, yawDeg = 90) => {
  const r = (yawDeg * Math.PI) / 180
  return {
    id, name, kind, registered_at: '',
    pose: { position: { x, y, z: 0 }, orientation: { x: 0, y: 0, z: Math.sin(r / 2), w: Math.cos(r / 2) } },
  }
}
export const PINS = [
  pin('h1', '待機場所', 'HOME', 0.6, 0.8, 0),
  pin('p1', '盤 A', 'PANEL', 4.2, 1.4), pin('p2', '盤 B', 'PANEL', 5.4, 3.4, 180), pin('p3', '盤 C', 'PANEL', 1.6, 4, 200),
]
// 7 m × 5 m の部屋（壁と空き）
const W = 140
const H = 100
export const MAP = {
  info: { width: W, height: H, resolution: 0.05, origin: { position: { x: 0, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } } },
  data: Array.from({ length: W * H }, (_, i) => {
    const x = i % W
    const y = Math.floor(i / W)
    return x < 3 || y < 3 || x > W - 4 || y > H - 4 ? 100 : 0
  }),
}
const SCAN = {
  angle_min: -3.14, angle_increment: 0.0175, range_min: 0.1, range_max: 12,
  ranges: Array.from({ length: 360 }, (_, i) => 2 + Math.sin(i / 20)),
}
const TARGETS = {
  candidates: [{ x: 1.2, y: 0.4 }, { x: -0.8, y: 0.6 }], selected_index: 0, confidence: 0.87, is_lost: false, lost_reason: '',
}
export const ONSITE = {
  __thTestOnsitePins: PINS, __thTestOnsiteMap: MAP, __thTestRoutePose: { x: 0.6, y: 0.8, yaw: 0, frame: 'map' },
  __thTestPersonTargets: TARGETS, __thTestHomeDeclared: true, __thTestScan: SCAN,
  __thTestMapSession: { slot: 'VENUE', mode: 'MAPPING', dirty: true, instance_id: 'v1', view_rotation_deg: 0 },
}
const ROUTES = Array.from({ length: 3 }, (_, i) => ({
  id: `route_r${i}`, name: `経路${'ABC'[i]}`, length_m: 3.14 + i, point_count: 12 + i, start_yaw: 0.1, recorded_at: 0,
}))
const PREVIEW = Array.from({ length: 40 }, (_, i) => ({ x: i * 0.1 + 1, y: 2 + Math.sin(i / 5) }))
const ROUTE = {
  __thTestRouteCatalog: ROUTES, __thTestRoutePreview: PREVIEW, __thTestRouteMap: MAP, __thTestPersonTargets: TARGETS,
  __thTestOdomPose: { x: 1, y: 2, yaw: 0 }, __thTestRoutePose: { x: 1, y: 2, yaw: 0, frame: 'map' },
  __thTestRouteStatus: { recorded_m: 12.4, elapsed_sec: 92, points: 100, target_index: 5, cross_track_m: 0.1, cross_track_max_m: 0.3, start_yaw: 0.5, saved: false, current: { id: 'route_r0', name: '経路A' } },
}
const CALIB = {
  item: 'LINEAR', step: 'S3', result: 'WAIT_MEASURED', preview_before: '{"a":1}', preview_after: '{"a":2}',
  detail: {
    commanded: 1.0, current: { wheel_radius_scale: 1.0 }, progress: 0.4, warnings: [],
    last_calibrated: { LINEAR: '2026-10-01T10:00:00', ROTATION: '', IMU: '' },
    history: { LINEAR: [{ generation: 1, values: { wheel_radius_scale: 0.98 }, calibrated_at: '2026-09-30T09:00:00' }], ROTATION: [], IMU: [] },
  },
}
const T = { tracker_enabled: true, auto_brake: true }
const PREP = { mode: 'PREP', state: 'MAPPING', ...T }
const tid = (id) => `[data-testid="${id}"]`
const VENUE = { ...ONSITE, __thTestMapSession: { slot: 'VENUE', mode: 'LOCALIZING', dirty: false, instance_id: 'v1', view_rotation_deg: 0 } }
const set = (fn, value) => ({ fn, value }) // 開いたあとに届く 1 通
const start = tid('s20-map-gate-start')
const MAPKEYS = ['map-reset-view', 'map-follow', 'map-costmap', 'map-legend']

const KEYS3D = ['map-reset-view', 'map-3d-height', 'map-3d', 'map-legend']

const COLOR = { __thTestMapColor: { status: '{"colored":1}', picture: null } } // カメラの色を敷ける（DC-7）

export const CASES = [
  ['S-00', 'S00', { mode: 'INIT' }, {}, [], ['s00-advance', 's00-dev']],
  ['S-01', 'S01', { mode: 'IDLE', ...T }, {}, [],
    ['s01-field', 's01-drive', 's01-maint', 's01-auto', 's01-settings', 's01-shutdown', 's01-connect']],
  ['S-01 試験場', 'S01', { mode: 'IDLE', ...T }, {}, ['[data-help-key="s01-field"] .tile'], ['s01-back', 's01-mode-prep', 's01-mode-at-home']],
  ['S-01 走行', 'S01', { mode: 'IDLE', ...T }, {}, ['[data-help-key="s01-drive"] .tile'],
    ['s01-mode-follow', 's01-mode-manual', 's01-mode-teach-follow', 's01-mode-teach-manual', 's01-mode-replay']],
  ['S-01 点検', 'S01', { mode: 'IDLE', ...T }, {}, ['[data-help-key="s01-maint"] .tile'], ['s01-mode-opcheck', 's01-mode-calib']],
  ['S-10', 'S10', { mode: 'FOLLOW', state: 'SELECT', ...T }, ONSITE, [], ['finish', 'look', 's10-distance', 's10-radar', 's10-range', 'jog-speed']],
  ['S-11', 'S11', { mode: 'MANUAL', state: 'PAUSE', ...T }, ONSITE, [], ['finish', 'brake', 's11-gauge', 's11-surround', 'jog-speed']],
  ['S-12 入口', 'S12', { mode: 'TEACH_FOLLOW', state: 'ROUTE_SEL', ...T }, ROUTE, [], ['s12-new-start', 's12-reselect', 's10-radar', 's10-range']],
  ['S-12 記録', 'S12', { mode: 'TEACH_FOLLOW', state: 'REC', ...T }, ROUTE, [], ['look', 'teach-save', 's10-distance', 's12-map', 's10-radar', 's10-range']],
  ['S-13 入口', 'S13', { mode: 'TEACH_MANUAL', state: 'ROUTE_SEL', ...T }, ROUTE, [], ['s13-new-start', 's13-reselect']],
  ['S-13 記録', 'S13', { mode: 'TEACH_MANUAL', state: 'PAUSE', ...T }, ROUTE, [], ['finish', 'brake', 'teach-save', ...MAPKEYS]],
  ['S-14 入口', 'S14', { mode: 'REPLAY', state: 'ROUTE_SEL', ...T }, { ...ROUTE, __thTestRouteTrash: [{ id: 'gone', name: '消した経路', length_m: 1 }] }, [], ['s14-proceed', 's14-delete', 's14-undo']],
  ['S-14 再生', 'S14', { mode: 'REPLAY', state: 'READY', ...T }, ROUTE, [],
    ['finish', 's14-dir', 's14-global', 's14-speed', 's14-reselect', 'manual', ...MAPKEYS]],
  ['S-20 入口（前回あり）', 'S20', PREP, ONSITE, [], ['s20-resume', 's20-reset', 'finish', 'tracker', 'brake']],
  ['S-20 入口（前回なし）', 'S20', PREP, { ...ONSITE, __thTestOnsitePins: [] }, [], ['s20-start-map']],
  ['S-20 地図', 'S20', PREP, ONSITE, [start],
    ['s20-method', 's20-reg-home', 's20-reg-panel', 's20-order-start', 's20-return-home', 'save', 'jog-speed',
      'map-rotate-left', 'map-rotate-right', ...MAPKEYS]],
  ['S-20 地図（カメラの色）', 'S20', PREP, { ...ONSITE, ...COLOR }, [start], ['map-camcolor', 'map-3d', ...MAPKEYS]],
  ['S-20 地図（3D）', 'S20', PREP, { ...ONSITE, ...COLOR }, [start, tid('s20-map-3d-toggle')], [...KEYS3D, 's20-order-start']],
  ['S-20 ピン', 'S20', PREP, ONSITE, [start, tid('s20-map-pin-p2')],
    ['s20-pin-rename', 's20-pin-delete', 's20-pin-close', 's20-pin-prev', 's20-pin-next', 's20-pin-reregister']],
  ['S-20 順番', 'S20', PREP, ONSITE, [start, tid('s20-order-start')], ['s20-order-commit', 's20-order-redo', 's20-order-cancel']],
  ['S-20 人の位置', 'S20', { ...PREP, state: 'REGISTER' }, ONSITE, [start], ['record', 's20-reg-cancel']],
  ['S-20 壁に近い', 'S20', PREP, { ...ONSITE, __thTestPinWarning: { active: true, nearest_m: 0.2, min_m: 0.35, retreat_ok: true, retreat_x: 3, retreat_y: 2, retreat_yaw: 0 } },
    [start], ['s20-pinwarn-retreat', 's20-pinwarn-place', 's20-reg-cancel']],
  ['S-20 地図をタップ', 'S20', PREP, ONSITE, [start, tid('s20-method-tap'), tid('s20-reg-panel'), 'tapMap'], ['s20-maptap-confirm', 's20-reg-cancel']],
  ['S-21 会場地図なし', 'S21', { mode: 'AT_HOME', ...T }, { ...ONSITE, __thTestMapSession: { slot: 'VENUE', mode: 'UNLOADED', dirty: false, instance_id: 'x' } }, [], ['venueOpen']],
  ['S-21 待機', 'S21', { mode: 'AT_HOME', ...T }, VENUE, [], ['finish', 'tracker', 'nextPanel', 'destHome', 'summon', 'manual', 'measure', 'camera', ...MAPKEYS]],
  ['S-21 地図（カメラの色）', 'S21', { mode: 'AT_HOME', ...T }, { ...VENUE, ...COLOR }, [], ['map-camcolor', 'map-3d', ...MAPKEYS]],
  ['S-21 地図（3D）', 'S21', { mode: 'AT_HOME', ...T }, { ...VENUE, ...COLOR }, [tid('s21-map-3d-toggle')], KEYS3D],
  ['S-21 ピン', 'S21', { mode: 'AT_HOME', ...T }, VENUE, [tid('s21-map-pin-p2')], ['pinGo']],
  ['S-21 手動の窓', 'S21', { mode: 'AT_HOME', ...T }, VENUE, [tid('s21-manual')], ['jog-speed']],
  ['S-21 呼び寄せ', 'S21', { mode: 'SUMMON', state: 'POINT', ...T }, VENUE, [], ['record']],
  ['S-21 測定', 'S21', { mode: 'AT_PANEL', state: 'WORKING', working: true, ...T }, VENUE, [], ['unstop', 'measure-open']],
  ['S-21 塞がれ', 'S21', { mode: 'PANEL_NAV', state: 'BLOCKED', ...T, since: { sec: 1000, nanosec: 0 }, header: { stamp: { sec: 1080, nanosec: 0 } } }, VENUE, [], ['reroute']],
  ['S-30', 'S30', { mode: 'OPCHECK', state: 'LIST' }, {}, [], ['s30-back', 's30-confirm']],
  ['S-30 結果', 'S30', { mode: 'OPCHECK', state: 'LIST' },
    {}, [set('__thSetTestOpcheckStatus', { item: 'IMU', result: 'NG', detail: 'needs_calibration', next_screen: 'imu_calib', basis_json: '[]' })], ['s30-goto']],
  ['S-30 途中', 'S30', { mode: 'OPCHECK', state: 'RUNNING_CHECK' },
    { __thTestOpcheckStatus: { item: 'LIDAR', result: 'UNKNOWN', detail: '', next_screen: '' }, __thTestScan: SCAN }, [], ['s30-abort']],
  ['S-31', 'S31', { mode: 'OPCHECK', state: 'REPAIR' },
    { __thTestOpcheckStatus: { item: 'ESTOP', result: 'NG', detail: 'no_press', next_screen: 'repair' } }, [], ['s31-abort', 's31-back', 's31-chk']],
  ['S-40', 'S40', { mode: 'CALIB', state: 'S3' }, { __thTestCalibStatus: CALIB }, [], ['s40-next', 's40-history']],
  ['S-40 履歴', 'S40', { mode: 'CALIB', state: 'LIST' }, { __thTestCalibStatus: { ...CALIB, result: 'IDLE' } }, [tid('s40-history')], ['s40-history-close']],
  ['S-40 完了', 'S40', { mode: 'CALIB', state: 'LIST' }, { __thTestCalibStatus: { ...CALIB, result: 'IDLE', item: '' } },
    [set('__thSetTestCalibStatus', { ...CALIB, result: 'COMMITTED', item: '' })], ['s40-opcheck']],
  ['S-50 走行', 'S01', { mode: 'IDLE', ...T }, {}, [tid('s01-open-settings'), tid('s50-sec-run')],
    ['s50-back', 's50-save', 's50-run', 's50-loc', 's50-notify', 's50-screen', 's50-link', 's50-log', 's50-blind', 's50-dev']],
  ['S-50 知らせる', 'S01', { mode: 'IDLE', ...T }, {}, [tid('s01-open-settings'), tid('s50-sec-notify')], ['s50-speaker-test', 's50-speaker-manual-chime']],
  ['S-50 画面', 'S01', { mode: 'IDLE', ...T }, {}, [tid('s01-open-settings'), tid('s50-sec-screen')], ['s50-orientation', 's50-font', 's50-help']],
  ['S-50 死角', 'S01', { mode: 'IDLE', ...T }, {}, [tid('s01-open-settings'), tid('s50-sec-blind')], ['s50-goto-calib']],
  ['S-50 開発', 'S01', { mode: 'IDLE', ...T }, {}, [tid('s01-open-settings'), tid('s50-sec-dev')], ['s50-dev-toggle']],
  ['S-60', 'S60', { mode: 'AUTO_MEASURE', state: 'WAIT', ...T }, {}, [], ['s60-finish']],
]

// 説明を出さないもの（止める操作・押している間だけ動く操作・機体の作業をやめるもの）
export const NOT_SHOWN = ['stop', 'run', 'resume', 'replay', 'toggle', 'abort', 's30-motor', 's40-abort']
export const ALL_KEYS = Object.keys(HELP_TEXTS)

export async function openCase(page, [, screen, state, seeds, steps], font = 'normal', extra = {}) {
  await page.clock.install({ time: new Date('2026-01-01T00:00:00') })
  await page.addInitScript(({ s, scr, sd, f }) => {
    localStorage.setItem('th.fontScale', f)
    window.__thTestState = s
    window.__thTestScreen = scr
    window.__thTestMappingActive = false
    window.__thTestResumeVenueMap = { success: true, message: '' }
    for (const k of Object.keys(sd)) window[k] = sd[k]
  }, { s: state, scr: screen, sd: { ...seeds, ...extra }, f: font })
  await page.goto('/')
  await page.locator('#body').waitFor()
  for (const step of steps) {
    if (step.fn) {
      await page.evaluate(({ fn, value }) => window[fn](value), step)
    } else if (step === 'tapMap') { // 仮のピンを置く
      const b = await page.locator('[data-testid="s20-map"]').first().boundingBox()
      await page.mouse.click(b.x + b.width * 0.5, b.y + b.height * 0.6)
    } else {
      await page.locator(step).first().click({ timeout: 5000 })
    }
    await page.clock.runFor(200)
  }
  await page.mouse.move(2, 2) // 押したあとのカーソルで、別の説明が出ないように
}

// ペンで 2 秒押す（本番と同じ道。押した扱いは help-press.spec.js が本物の指で見る）
export async function showHelp(page, key) {
  const found = await page.evaluate((k) => {
    const el = [...document.querySelectorAll(`[data-help-key="${k}"]`)]
      .find((e) => (e.getClientRects().length ? e : e.firstElementChild)?.getClientRects().length)
    if (!el) return false
    const target = el.firstElementChild ?? el
    target.scrollIntoView({ block: 'nearest' })
    target.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'pen', isPrimary: true, bubbles: true }))
    return true
  }, key)
  if (!found) return false
  await page.clock.runFor(2050)
  return true
}
export const hideHelp = (page) => page.evaluate(() => {
  window.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'pen', bubbles: true }))
  document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
})
