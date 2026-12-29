// e2e/layout-stability.spec.js — 内容で枠とボタンが動かないこと（D106・brief-F0 の 2）。
//
// 2026-11-28 ユーザー指摘「少しのことでカードやボタンが動く」。同じ画面の中で、
//   状態・数値の桁（0.0 と 12.4）・ラベルの長さ（短い名前と長い名前）・帯や警告の有無・選択の有無
// を揺らしても、操作バー・右列（①〜④）・手順の下端の「枠」と「押すもの」の rect が 1 px 以内で
// 変わらないことを、横長 1280×720 と縦長 960×1280 の両方で確かめる。
//
// 測るもの: 枠 [data-pos=…]（大きさ 0 の枠も測る。場所を空けていないこと自体が動く原因）と、
//   その中の押すもの（button・role=tab・input・.stoprun）。押すものは data-testid（無ければ枠と順番）で対にし、
//   揺らす前後の両方にあるものだけ比べる（現れる・消える部品は、ほかを動かさなければよい）。
// 今の時点で動いてしまう画面は FIXME に理由を書いて test.fixme にする（画面ごとの段で外す）。
import { test, expect } from '@playwright/test'
import { GUIDES } from '../src/i18n/guides.js'
import { isBandGuide } from '../src/shell/stateBand.js'

const PIN = (id, name, kind, x, y) => ({
  id, name, kind, registered_at: '',
  pose: { position: { x, y, z: 0 }, orientation: { x: 0, y: 0, z: 0.7071, w: 0.7071 } },
})
const PINS_SHORT = [PIN('p1', 'A-1', 'PANEL', 2, 1), PIN('p2', 'A-2', 'PANEL', 4, 1), PIN('p6', '待機場所', 'HOME', 0, 0)]
const PINS_LONG = [PIN('p1', '第二実験棟 東側 配電盤 A-1 予備系統', 'PANEL', 2, 1), PIN('p2', 'A-2', 'PANEL', 4, 1), PIN('p6', '待機場所', 'HOME', 0, 0)]
const TARGETS = (sel) => ({
  candidates: [{ x: 1.2, y: 0.4 }, { x: -0.8, y: 0.6 }], selected_index: sel, confidence: 0.87, is_lost: false, lost_reason: '',
})
const ROUTES = (name) => [
  { id: 'route_a', name, length_m: 8.2, point_count: 60, start_yaw: 0.1, recorded_at: 0 },
  { id: 'route_b', name: '経路B', length_m: 12.4, point_count: 90, start_yaw: 0.1, recorded_at: 0 },
]
const PREVIEW = Array.from({ length: 40 }, (_, i) => ({ x: i * 0.2, y: Math.sin(i / 5) }))
const ONSITE = {
  __thTestOnsitePins: PINS_SHORT, __thTestPersonTargets: TARGETS(0),
  __thTestOdomPose: { x: 0, y: 0, yaw: 0 }, __thTestRoutePose: { x: 0, y: 0, yaw: 0 }, __thTestHomeDeclared: true,
  // 会場地図を開いている（機体の /map_session/status の LOCALIZING）。地図を出した上で揺らす
  __thTestMapSession: { slot: 'VENUE', mode: 'LOCALIZING', dirty: false, instance_id: 'x' },
}
// 帯（W-3 の案内。/system/effect の guide）。揺らしたら帯が本当に出たことも確かめる（出ていなければ何も揺らしていない）
const GUIDE = { name: 'guide', dest: 'WebUI', args_json: JSON.stringify({ key: 'register_rejected' }) }
const banner = async (page) => {
  await page.evaluate((m) => window.__thSetTestSystemEffect(m), GUIDE)
  await expect(page.getByTestId('w3-guide')).toBeVisible()
}
// 押せないボタンを押して、理由の吹き出しを出す（出たことも確かめる）。
// 捕まえたポインタなどに邪魔されないよう dispatchEvent で押す
const reason = (btn, bubble) => async (page) => {
  await page.getByTestId(btn).dispatchEvent('click')
  await expect(page.locator(bubble)).toBeVisible()
}

// 種の書き換え（ros/use*.js の試験用の縫い目）。fn を配列にすると、在るものを全部呼ぶ（1 つも無ければ落とす）
const set = (fn, v) => async (page) => page.evaluate(({ fs, x }) => {
  const have = fs.filter((f) => typeof window[f] === 'function')
  if (!have.length) throw new Error(`${fs.join('/')} が無い（この画面はその種を購読していない）`)
  for (const f of have) window[f](x)
}, { fs: [].concat(fn), x: v })
const st = (v) => set('__thSetTestState', v)
const click = (id) => async (page) => page.getByTestId(id).click()

// [名前, 画面, 初めの状態, 種, [ [揺らし方の名前, 揺らし方], ... ]]
const CASES = [
  ['S-10 追従走行', 'S10', { mode: 'FOLLOW', state: 'SELECT', tracker_enabled: true }, { ...ONSITE, __thTestPersonTargets: TARGETS(-1) }, [
    ['選択の有無', set('__thSetTestPersonTargets', TARGETS(0))],
    ['状態 CONFIRM', st({ mode: 'FOLLOW', state: 'CONFIRM', tracker_enabled: true })],
    ['状態 RUN', st({ mode: 'FOLLOW', state: 'RUN', tracker_enabled: true })],
    ['状態 PAUSE', st({ mode: 'FOLLOW', state: 'PAUSE', tracker_enabled: true })],
    ['帯あり', banner],
    // UIR-F2: 対象までの距離の桁（0.4 m と 12.4 m）・「向く」の押せない理由
    ['数値の桁', set('__thSetTestPersonTargets', { ...TARGETS(0), candidates: [{ x: 12.4, y: 0.4 }, { x: -0.8, y: 0.6 }] })],
    ['押せない理由', reason('s10-face', '[data-testid="s10-face-reason"]')],
  ]],
  ['S-11 手動走行', 'S11', { mode: 'MANUAL', state: 'PAUSE', tracker_enabled: true }, {}, [
    ['状態 RUN', st({ mode: 'MANUAL', state: 'RUN', tracker_enabled: true })],
    ['数値の桁', set('__thSetTestOdomTwist', { linear: { x: 0.45, y: 0, z: 0 }, angular: { x: 0, y: 0, z: -1.25 } })],
    ['帯あり', banner],
    ['状態 PAUSE', st({ mode: 'MANUAL', state: 'PAUSE', tracker_enabled: true })],
    // UIR-F2: 計器の値の桁・近い障害物の距離・自動ブレーキの鍵の 1 回目（語が長くなる）
    ['計器の桁', set('__thSetTestWheelSpeeds', { measured: [{ t: Date.now() / 1000, left: -0.35, right: 0.42 }], command: [{ t: Date.now() / 1000, left: 10.36, right: 0.44 }] })],
    ['近い障害物', set('__thSetTestLimiterStatus', { action: 'CLAMP', applied_limit_mps: 0.5, in_linear: 0.4, out_linear: 0.13, approach_warning: true, approach_clearance_m: 0.12 })],
    ['鍵の 1 回目', click('s11-auto-brake-toggle')],
  ]],
  ['S-12 教示（追従）', 'S12', { mode: 'TEACH_FOLLOW', state: 'REC', tracker_enabled: true },
    { __thTestRouteCatalog: ROUTES('経路A'), __thTestRoutePreview: PREVIEW, __thTestPersonTargets: TARGETS(0), __thTestRouteStatus: { recorded_m: 1.3, elapsed_sec: 9, points: 10, saved: false } }, [
    ['数値の桁', set('__thSetTestRouteStatus', { recorded_m: 12.4, elapsed_sec: 912, points: 100, saved: false })],
    ['状態 PAUSE', st({ mode: 'TEACH_FOLLOW', state: 'PAUSE', tracker_enabled: true })],
    ['状態 REC', st({ mode: 'TEACH_FOLLOW', state: 'REC', tracker_enabled: true })],
    // UIR-F2: 選択の有無・保存の結果（主表示の上端に重ねる）・保存の押せない理由
    ['選択の有無', set('__thSetTestPersonTargets', TARGETS(-1))],
    ['量の桁の上限', set('__thSetTestRouteStatus', { recorded_m: 999.9, elapsed_sec: 5999, points: 100, saved: false })],
    ['状態 SAVED', st({ mode: 'TEACH_FOLLOW', state: 'SAVED', tracker_enabled: true })],
    ['押せない理由', reason('s12-save', '[data-testid="s12-save-reason"]')],
  ]],
  ['S-13 教示（手動）', 'S13', { mode: 'TEACH_MANUAL', state: 'PAUSE', tracker_enabled: true }, { __thTestRoutePreview: PREVIEW, __thTestRouteStatus: { recorded_m: 1.3, points: 10, saved: false } }, [
    ['状態 REC', st({ mode: 'TEACH_MANUAL', state: 'REC', tracker_enabled: true })],
    ['数値の桁', set('__thSetTestRouteStatus', { recorded_m: 12.4, points: 100, saved: false })],
    // UIR-F2: 記録の量（start_yaw が届いても出ない）・近い障害物・鍵の 1 回目・保存の押せない理由（SAVED）
    ['開始時の向き', set('__thSetTestRouteStatus', { recorded_m: 12.4, elapsed_sec: 912, points: 100, start_yaw: 1.2, saved: false })],
    ['近い障害物', set('__thSetTestLimiterStatus', { action: 'PASS', applied_limit_mps: 0.5, approach_warning: true, approach_clearance_m: 0.12 })],
    ['量の桁の上限', set('__thSetTestRouteStatus', { recorded_m: 999.9, elapsed_sec: 5999, points: 100, saved: false })],
    ['一度も倒していない', set('__thSetTestRouteStatus', { recorded_m: 0, elapsed_sec: 0, points: 0, saved: false })],
    ['状態 PAUSE（一度も倒していない）', st({ mode: 'TEACH_MANUAL', state: 'PAUSE', tracker_enabled: true })],
    ['鍵の 1 回目', click('s13-auto-brake-toggle')],
    ['状態 SAVED', st({ mode: 'TEACH_MANUAL', state: 'SAVED', tracker_enabled: true })],
    ['押せない理由', reason('s13-save', '[data-testid="s13-save-reason"]')],
  ]],
  ['S-14 教示再生', 'S14', { mode: 'REPLAY', state: 'READY', tracker_enabled: true },
    { __thTestRouteCatalog: ROUTES('A'), __thTestRoutePreview: PREVIEW, __thTestRouteStatus: { target_index: 1, cross_track_m: 0.0, cross_track_max_m: 0.0 } }, [
    ['状態 RUN', st({ mode: 'REPLAY', state: 'RUN', tracker_enabled: true })],
    ['数値の桁', set('__thSetTestRouteStatus', { target_index: 5, cross_track_m: 12.4, cross_track_max_m: 12.4 })],
    ['ラベルの長さ', set('__thSetTestRouteCatalog', ROUTES('第二実験棟の東側をぐるりと回る長い名前の経路'))],
    ['押せない理由', reason('s14-reselect', '[data-testid="s14-reselect-reason"]')],
    ['帯あり', banner],
    ['状態 PAUSE', st({ mode: 'REPLAY', state: 'PAUSE', tracker_enabled: true })],
    // UIR-F3: 位置合わせの段（確度の印と語）・地図の読み込み中（札と ① の経路名）・終点（① の名前と「終点」）・停止│再生の押せない理由
    ['確度 見つからない', async (page) => {
      await st({ mode: 'REPLAY', state: 'LOCALIZE', tracker_enabled: true })(page)
      await set('__thSetTestRouteStatus', { localize_quality: 'failed' })(page)
    }],
    ['押せない理由（再生）', reason('stop-run-toggle-run-why', '[data-testid="stop-run-toggle-run-reason"]')],
    ['確度 離れている', set('__thSetTestRouteStatus', { localize_quality: 'off_route' })],
    ['地図の読み込み中', set('__thSetTestRouteStatus', { current: { id: 'route_a', name: '第二実験棟の東側をぐるりと回る長い名前の経路' } })],
    ['終点', async (page) => {
      await st({ mode: 'REPLAY', state: 'PAUSE', tracker_enabled: true })(page)
      await set('__thSetTestRouteStatus', { arrived: true, current: { id: 'route_a', name: '第二実験棟の東側をぐるりと回る長い名前の経路' } })(page)
    }],
  ]],
  ['S-20 試験準備', 'S20', { mode: 'PREP', state: 'MAPPING', tracker_enabled: true }, { ...ONSITE, __thTestMappingActive: true }, [
    ['状態 REGISTER', st({ mode: 'PREP', state: 'REGISTER', tracker_enabled: true })],
    ['状態 MAPPING・未保存あり', st({ mode: 'PREP', state: 'MAPPING', tracker_enabled: true, unsaved: ['venue_map'] })],
    ['ラベルの長さ', set('__thSetTestOnsitePins', PINS_LONG)],
    // UIR-F3: 地図の下の帯の手順（順番決め・登録中）・方式の切り替え・押せない理由・登録の結果の文・未保存の印
    ['方式 いまの姿勢で', click('s20-method-pose')],
    ['押せない理由（予約）', reason('s20-stop-run-run-why', '[data-testid="s20-stop-run-run-reason"]')],
    ['帯 順番決め', click('s20-order-start')],
    ['帯 登録中', st({ mode: 'PREP', state: 'REGISTER', tracker_enabled: true, unsaved: ['venue_map'] })],
    ['人検出が止まっている', st({ mode: 'PREP', state: 'MAPPING', tracker_enabled: false, unsaved: ['venue_map'] })],
    ['状態 RETURN', st({ mode: 'PREP', state: 'RETURN', tracker_enabled: true })],
  ]],
  ['S-21 試験（当日）', 'S21', { mode: 'AT_HOME', state: 'IDLE_H', tracker_enabled: true }, ONSITE, [
    ['状態 移動中', st({ mode: 'PANEL_NAV', state: 'NAV', tracker_enabled: true, target_pin: 'p1' })],
    ['数値の桁', set(['__thSetTestOdomPose', '__thSetTestRoutePose'], { x: -10, y: -8, yaw: 0 })],
    ['ラベルの長さ', set('__thSetTestOnsitePins', PINS_LONG)],
    ['状態 一時停止', st({ mode: 'PANEL_NAV', state: 'PAUSE', tracker_enabled: true, target_pin: 'p1' })],
    ['状態 盤の前', st({ mode: 'AT_PANEL', state: 'IDLE_P', tracker_enabled: true })],
    // UIR-F3: 測定中（停止を解く）・呼び寄せの帯・退避待ちの帯・経路待ちの窓・中断の押せない理由・会場地図なし
    ['状態 測定中', st({ mode: 'AT_PANEL', state: 'WORKING', tracker_enabled: true })],
    ['状態 呼び寄せ', st({ mode: 'SUMMON', state: 'POINT', tracker_enabled: true })],
    ['状態 退避待ち', async (page) => {
      await set('__thSetTestWaitClear', { distance_m: 12.4, remaining_sec: 7, satisfied: false, verdict: 'WAITING' })(page)
      await st({ mode: 'SUMMON', state: 'WAIT_CLEAR', tracker_enabled: true })(page)
    }],
    ['状態 経路待ち', st({ mode: 'PANEL_NAV', state: 'BLOCKED', tracker_enabled: true, target_pin: 'p1' })],
    ['押せない理由（中断）', async (page) => {
      await st({ mode: 'AT_HOME', state: 'IDLE_H', tracker_enabled: true })(page)
      await reason('s21-abort', '[data-testid="s21-abort-reason"]')(page)
    }],
    ['会場地図なし', set('__thSetTestMapSession', { slot: 'VENUE', mode: 'UNLOADED', dirty: false, instance_id: 'x' })],
  ]],
  // UIR-F4: 一覧でモーターを選んだ所から（選んだ項目の手順の文は一覧の下に常に出る。何も選んでいなければ
  // まだ OK でない最初の項目を選んでおく）。点検中・方向の済・車輪の値が届く・結果で、一覧と手順の枠が動かない
  ['S-30 始業点検', 'S30', { mode: 'OPCHECK', state: 'LIST' }, {}, [
    ['押せない理由', reason('s30-abort', '.reason-bubble')],
    ['状態 点検中', async (page) => {
      await st({ mode: 'OPCHECK', state: 'RUNNING_CHECK' })(page)
      await set('__thSetTestOpcheckStatus', { item: 'MOTOR', result: 'UNKNOWN', detail: 'done= hold=NONE', next_screen: '' })(page)
    }],
    ['方向の済', set('__thSetTestOpcheckStatus', { item: 'MOTOR', result: 'UNKNOWN', detail: 'done=FORWARD,BACK hold=NONE', next_screen: '' })],
    ['車輪の値が届く', set('__thSetTestWheelSpeeds', { measured: [{ t: Date.now() / 1000, left: -10.35, right: 0.42 }], command: [{ t: Date.now() / 1000, left: 10.36, right: 0.44 }] })],
    ['押せない理由（確かめる）', reason('s30-confirm', '.reason-bubble')],
    ['結果あり', set('__thSetTestOpcheckStatus', { item: 'MOTOR', result: 'OK', detail: '', next_screen: '' })],
  ], click('s30-item-MOTOR')],
  ['S-31 故障診断', 'S31', { mode: 'OPCHECK', state: 'REPAIR' }, { __thTestOpcheckStatus: { item: 'MOTOR', result: 'NG', detail: 'sign_mismatch_L', next_screen: 'repair' } }, [
    ['チェックを付ける', click('s31-chk-MOTOR-0')],
  ]],
  ['S-40 校正', 'S40', { mode: 'CALIB', state: 'S1' }, { __thTestCalibStatus: { item: 'LINEAR', step: 'S1', result: 'GUIDE', detail: { commanded: 1.0, progress: 0 } } }, [
    ['状態 S2', async (page) => {
      await st({ mode: 'CALIB', state: 'S2' })(page)
      await set('__thSetTestCalibStatus', { item: 'LINEAR', step: 'S2', result: 'RUNNING', detail: { commanded: 1.0, progress: 0.4 } })(page)
    }],
    ['状態 S3', async (page) => {
      await st({ mode: 'CALIB', state: 'S3' })(page)
      await set('__thSetTestCalibStatus', { item: 'LINEAR', step: 'S3', result: 'WAIT_MEASURED', detail: { commanded: 1.0, progress: 1 } })(page)
    }],
    // UIR-F4: 確認の段で補正前後の表が出る・検証の段
    ['プレビューが出る', set('__thSetTestCalibStatus', { item: 'LINEAR', step: 'S3', result: 'PREVIEW_OK', preview_before: '{"wheel_radius_scale": 1.0}', preview_after: '{"wheel_radius_scale": 0.97}', detail: { commanded: 1.0, progress: 1 } })],
    ['状態 S4', async (page) => {
      await st({ mode: 'CALIB', state: 'S4' })(page)
      await set('__thSetTestCalibStatus', { item: 'LINEAR', step: 'S4', result: 'VERIFY_RUNNING', detail: { commanded: 1.0, progress: 0.5 } })(page)
    }],
  ]],
  ['S-50 設定', 'S01', { mode: 'IDLE', state: 'NONE', tracker_enabled: true }, {}, [
    ['区分 知らせる', click('s50-sec-notify')],
    ['区分 開発モード', click('s50-sec-dev')],
    ['区分 異常の履歴', click('s50-sec-log')],
  ], async (page) => { await page.getByTestId('s01-open-settings').click(); await page.getByTestId('s50-sec-run').click() }],
]

// UIR-F1: S-00・S-01・W-2（非常停止の間も画面が変わらない。D107）
const LINK_ITEM = { ok: true, age_ms: 80, ignored: false, excluded: false }
const LINK = (lidarOk, attempt) => ({
  items: {
    esp32_feedback: LINK_ITEM, esp32_loopback: LINK_ITEM, nodes: { ...LINK_ITEM, missing: [] },
    lidar: lidarOk ? { ...LINK_ITEM, points: 720, expected_points: 720 } : { ok: false, age_ms: null, points: 0, expected_points: 720, ignored: false, excluded: false },
  },
  estop_hw: { seen: true, pressed: false }, ...(attempt ? { restart: { attempt, calls: 1 } } : {}),
})
const AUTO = (r) => ({ overall: r === 'OK' ? 'OK' : 'NG', suppressed: false, items: { ESTOP: { result: 'OK', reason: '' }, IMU: { result: 'OK', reason: '' }, LIDAR: { result: r, reason: r === 'OK' ? '' : 'no_data' } } })
CASES.push(
  ['S-00 接続確認', 'S00', { mode: 'INIT', state: 'CHECK' }, { __thTestLinkStatus: LINK(false), __thTestAutoCheck: null }, [
    ['自動判定が届く', set('__thSetTestAutoCheck', AUTO('NG'))],
    ['再起動中', set('__thSetTestLinkStatus', LINK(false, 2))],
    ['揃った・進める', async (page) => { await set('__thSetTestLinkStatus', LINK(true))(page); await st({ mode: 'IDLE', state: 'NONE' })(page) }],
    ['自動判定 OK', set('__thSetTestAutoCheck', AUTO('OK'))],
    ['押せない理由', async (page) => {
      await st({ mode: 'INIT', state: 'CHECK' })(page)
      await reason('s00-advance', '[data-testid="s00-advance-reason"]')(page)
    }],
  ]],
  ['S-01 メインメニュー', 'S01', { mode: 'IDLE', state: 'NONE', tracker_enabled: true }, { __thTestAutoCheck: AUTO('OK') }, [
    ['未保存あり', st({ mode: 'IDLE', state: 'NONE', tracker_enabled: true, unsaved: ['venue_map', 'route'] })],
    ['自動判定の警告', set('__thSetTestAutoCheck', AUTO('NG'))],
    ['人検出が止まっている', st({ mode: 'IDLE', state: 'NONE', tracker_enabled: false, unsaved: ['venue_map', 'route'] })],
  ]],
  ['W-2 非常停止（手動走行の上）', 'S11', { mode: 'MANUAL', state: 'RUN', tracker_enabled: true }, {}, [
    ['非常停止', st({ mode: 'ESTOP', state: 'NONE', prev_mode: 'MANUAL', estop_from_ui: true, estop_ui: true, estop_hw: false })],
    ['機体のボタン', st({ mode: 'CARRY', state: 'NONE', prev_mode: 'MANUAL', estop_ui: false, estop_hw: true })],
  ]],
)

// 今の時点で動いてしまうもの（画面ごとの段で外す）。キーは `<名前> <向き>`。
const FIXME = {}

const SIZES = [
  { name: '横長', width: 1280, height: 720 },
  { name: '縦長', width: 960, height: 1280 },
]
// band: 試験準備・試験の地図の下の帯（UIR-F3）。帯の中身が手順・警告に置き換わっても、帯の枠は動かない
const SLOTS = ['opbar', 'where', 'toggle', 'ops', 'jog', 'main', 'band', 'list', 'body', 'foot']
const WATCH = ['opbar', 'where', 'toggle', 'ops', 'jog', 'band', 'foot']

async function measure(page) {
  return page.evaluate(({ slots, watch }) => {
    const out = {}
    const app = document.getElementById('app').getBoundingClientRect()
    const r = (e) => { const b = e.getBoundingClientRect(); return [b.left - app.left, b.top - app.top, b.width, b.height].map((v) => Math.round(v * 10) / 10) }
    const shown = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden'
    for (const s of slots) {
      const el = document.querySelector(`#body [data-pos="${s}"]`)
      if (el && shown(el)) out[`[${s}]`] = r(el)
    }
    for (const s of watch) {
      const el = document.querySelector(`#body [data-pos="${s}"]`)
      if (!el) continue
      const items = [...el.querySelectorAll('button, [role="tab"], input, .stoprun')].filter(shown)
      items.forEach((e, i) => {
        const key = e.dataset.testid ? `${s}:${e.dataset.testid}` : `${s}:${e.tagName.toLowerCase()}#${i}`
        out[key] = r(e)
      })
    }
    return out
  }, { slots: SLOTS, watch: WATCH })
}

function diff(a, b) {
  const moved = []
  for (const k of Object.keys(a)) {
    if (!(k in b)) continue
    const d = a[k].map((v, i) => b[k][i] - v)
    if (d.some((x) => Math.abs(x) > 1)) moved.push(`${k} [x,y,w,h]${JSON.stringify(a[k])}→${JSON.stringify(b[k])}`)
  }
  return moved
}

for (const size of SIZES) {
  for (const [name, screen, state, seeds, variants, before] of CASES) {
    test(`${name}（${size.name}）: 状態・桁・ラベル・帯・選択で操作バーと右列が動かない`, async ({ page }) => {
      const fx = FIXME[`${name} ${size.name}`]
      test.fixme(!!fx, fx)
      await page.setViewportSize({ width: size.width, height: size.height })
      await page.addInitScript(({ s, scr, sd }) => {
        window.__thTestState = s
        window.__thTestScreen = scr
        for (const k of Object.keys(sd)) window[k] = sd[k]
      }, { s: state, scr: screen, sd: seeds })
      await page.goto('/')
      await page.locator('#body').waitFor()
      await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important}' })
      if (before) await before(page)
      await page.waitForTimeout(100)
      const base = await measure(page)
      expect(Object.keys(base).length, '測る枠が無い').toBeGreaterThan(2)
      const moved = []
      for (const [vn, apply] of variants) {
        await apply(page)
        await page.waitForTimeout(100)
        const now = await measure(page)
        for (const m of diff(base, now)) moved.push(`${vn}: ${m}`)
      }
      expect(moved, `${name}（${size.name}）で動いたもの`).toEqual([])
    })
  }
}

// ---------------------------------------------------------------------------
// W-3 案内の帯は重ねて出す（Spec-webui §4.0・§4.2、DetailedDesign-webui §6.1）。
// 出ても消えても、本文・ヘッダ・全ての枠・見えている押すものが 0.5 px も動かない。
// 以前の「帯あり」は S-20・S-21・S-00・S-01・S-30・S-31・S-40・S-50 に無く、S-20/S-21 と
// 型の無い画面で帯が本文を押し下げていたのを見逃した。
// ---------------------------------------------------------------------------
// D123 で状態の帯（ヘッダ）へ移した案内は W-3 に出ない。W-3 に残るものを使う
const SHORT = { name: 'guide', dest: 'WebUI', args_json: JSON.stringify({ key: 'register_rejected' }) }
const LONGEST_KEY = Object.keys(GUIDES).filter((k) => !isBandGuide(k)).reduce((a, k) => (GUIDES[k].length > GUIDES[a].length ? k : a))
const LONG_DETAIL = '保存先 /home/robot/th_ws/data/venue/maps/第二実験棟の東側配電盤まわり_2026-12-15 が書き込み不可です'
const LONGEST = { name: 'guide', dest: 'WebUI', args_json: JSON.stringify({ key: LONGEST_KEY, detail: LONG_DETAIL }) }
const GUIDE_CASES = [
  ...CASES.map(([name, screen, state, seeds, , before]) => [name, screen, state, seeds, before]),
  ['S-20 試験準備（登録中）', 'S20', { mode: 'PREP', state: 'REGISTER', tracker_enabled: true }, { ...ONSITE, __thTestMappingActive: true }],
  ['S-21 試験（呼び寄せ）', 'S21', { mode: 'SUMMON', state: 'POINT', tracker_enabled: true }, ONSITE],
]

async function openCase(page, size, [, screen, state, seeds, before]) {
  await page.setViewportSize({ width: size.width, height: size.height })
  await page.addInitScript(({ s, scr, sd }) => {
    window.__thTestState = s
    window.__thTestScreen = scr
    for (const k of Object.keys(sd)) window[k] = sd[k]
  }, { s: state, scr: screen, sd: seeds })
  await page.goto('/')
  await page.locator('#body').waitFor()
  await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important}' })
  if (before) await before(page)
  await parkMouse(page)
  await page.waitForTimeout(150)
}

// マウスをどの部品の上でもない所へ退ける。before のクリックのあとマウスが部品（S-50 なら s50-sec-run）の上に
// 残ると、0.7 秒後に HelpTip のヘルプの吹き出し（「×」付き）が開き、帯と関係なく対象の集合が変わる
async function parkMouse(page) {
  await page.mouse.move(0, 0)
}

// 帯以外の「全て」の rect: #body・#hdr・全ての [data-pos]・見えている押すもの
async function snapshot(page) {
  return page.evaluate(() => {
    const app = document.getElementById('app').getBoundingClientRect()
    const r = (e) => { const b = e.getBoundingClientRect(); return [b.left - app.left, b.top - app.top, b.width, b.height] }
    const shown = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden'
    const guide = document.getElementById('winGuide')
    const out = {}
    const add = (k, e) => { let key = k, n = 1; while (key in out) key = `${k}~${++n}`; out[key] = r(e) }
    for (const id of ['body', 'hdr']) add(`#${id}`, document.getElementById(id))
    document.querySelectorAll('[data-pos]').forEach((e) => { if (!guide.contains(e)) add(`[${e.dataset.pos}]`, e) })
    document.querySelectorAll('button, [role="tab"], input, select, a[href], .stoprun').forEach((e) => {
      if (guide.contains(e) || !shown(e)) return
      add(`push:${e.dataset.testid || `${e.tagName.toLowerCase()}:${(e.textContent || '').trim().slice(0, 12)}`}`, e)
    })
    return out
  })
}

function sameSet(a, b, label) {
  const ka = Object.keys(a).sort().join('\n'), kb = Object.keys(b).sort().join('\n')
  expect(kb, `${label}: 対象の集合が変わった`).toEqual(ka)
  const moved = []
  for (const k of Object.keys(a)) {
    if (a[k].some((v, i) => Math.abs(v - b[k][i]) > 0.5)) moved.push(`${k} ${JSON.stringify(a[k].map((v) => Math.round(v * 10) / 10))}→${JSON.stringify(b[k].map((v) => Math.round(v * 10) / 10))}`)
  }
  expect(moved, `${label}: 動いたもの`).toEqual([])
}

for (const size of SIZES) {
  for (const c of GUIDE_CASES) {
    test(`${c[0]}（${size.name}）: 案内の帯が出ても消えても画面が動かない`, async ({ page }) => {
      await openCase(page, size, c)
      const before = await snapshot(page)
      expect(Object.keys(before).length, '比較対象が空').toBeGreaterThan(5)
      expect(Object.keys(before).some((k) => k.startsWith('push:')), '押すものが 1 つも無い').toBe(true)
      await page.evaluate((m) => window.__thSetTestSystemEffect(m), SHORT)
      const g = page.getByTestId('w3-guide')
      await expect(g).toBeVisible()
      await expect(g).toHaveText(GUIDES.register_rejected)
      await page.waitForTimeout(100)
      sameSet(before, await snapshot(page), '帯が出ている間')
      await page.getByTestId('w3-guide-close').click()
      await parkMouse(page)
      await expect(g).toBeHidden()
      await page.waitForTimeout(100)
      sameSet(before, await snapshot(page), '帯を閉じた後')
    })

    test(`${c[0]}（${size.name}）: 案内の帯の置き場（最長の文でも）`, async ({ page }) => {
      await openCase(page, size, c)
      for (const effect of [SHORT, LONGEST]) {
        await page.evaluate((m) => window.__thSetTestSystemEffect(m), effect)
        await expect(page.getByTestId('w3-guide')).toBeVisible()
        await page.waitForTimeout(100)
        const r = await page.evaluate(() => {
          const app = document.getElementById('app').getBoundingClientRect()
          const R = (e) => { const b = e.getBoundingClientRect(); return { l: b.left - app.left, t: b.top - app.top, r: b.right - app.left, b: b.bottom - app.top } }
          const shown = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden'
          const guide = document.getElementById('winGuide')
          const tx = guide.querySelector('.g-tx')
          const drv = !!document.querySelector('.content.g-drv')
          const q = (sel) => [...document.querySelectorAll(sel)].filter(shown).map(R)
          const main = document.querySelector('#body [data-pos="main"]')
          const opbar = document.querySelector('#body [data-pos="opbar"]')
          return {
            drv, g: R(guide), clipped: tx.scrollHeight > tx.clientHeight + 1 && getComputedStyle(tx).webkitLineClamp === 'none',
            lines: Math.round(tx.getBoundingClientRect().height / parseFloat(getComputedStyle(tx).lineHeight)),
            main: main ? R(main) : null, opbar: opbar ? R(opbar) : null,
            bands: q('.s20-band, .s21-summon-band'),
            btns: q('#body [data-pos="opbar"] button, #body [data-pos="opbar"] input, #body [data-pos="opbar"] [role="tab"]'),
            avoid: [...document.querySelectorAll('#hdr, [data-pos="where"], [data-pos="toggle"], [data-pos="ops"], [data-pos="jog"], #release')]
              .filter(shown).map((e) => ({ id: e.id || e.dataset.pos, ...R(e) })),
          }
        })
        const inside = (a, o, tol = 0.5) => a.l >= o.l - tol && a.r <= o.r + tol && a.t >= o.t - tol && a.b <= o.b + tol
        const hit = (a, o) => a.l < o.r && o.l < a.r && a.t < o.b && o.t < a.b
        const label = `${effect === LONGEST ? '最長' : '通常'}`
        expect(r.lines, `${label}: 2 行まで`).toBeLessThanOrEqual(2)
        if (r.drv) {
          expect(r.main, '主表示が無い').not.toBeNull()
          expect(inside(r.g, r.main), `${label}: 帯が主表示の中に収まる ${JSON.stringify([r.g, r.main])}`).toBe(true)
          for (const b of r.bands) {
            expect(inside(b, r.g, 0.6) && inside(r.g, b, 0.6), `${label}: 下の帯をちょうど覆う ${JSON.stringify([r.g, b])}`).toBe(true)
          }
        } else {
          expect(r.opbar, '操作バーが無い').not.toBeNull()
          expect(inside(r.g, r.opbar), `${label}: 帯が操作バーの中に収まる ${JSON.stringify([r.g, r.opbar])}`).toBe(true)
          for (const b of r.btns) expect(hit(r.g, b), `${label}: 操作バーのボタンと重ならない ${JSON.stringify([r.g, b])}`).toBe(false)
        }
        for (const a of r.avoid) expect(hit(r.g, a), `${label}: ${a.id} と重ならない ${JSON.stringify([r.g, a])}`).toBe(false)
      }
    })
  }
}
