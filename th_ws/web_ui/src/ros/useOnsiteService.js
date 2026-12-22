// ros/useOnsiteService.js — onsite service calls: S-20's /onsite/two_point
// (TwoPointPress) / /onsite/edit_pin (EditPin), and S-21's /onsite/declare_home
// (DeclareHome) / /onsite/select_pin (GoToPanel) — WP-UI-06 / WP-UI-07.
// These are not /system/trigger events, so they live outside useTrigger.js;
// the response shapes are the message definitions' own
// (accepted/reject_reason_key/yaw and success/message/offset_*).
//
// /onsite/select_pin is exposed by venue_navigator but is NOT in names.json
// (the WebUI name dictionary), so inject it here as a local constant instead of
// ros/topics.js -- same carve-out as useOdomPose.js's ODOM_TOPIC. topics.js
// still carries the message type (SRV_TYPES.ONSITE_SELECT_PIN: the dictionary
// unit test only gates TOPICS / SERVICES name values).
//
// TEST_MODE: same contract as useTrigger.js / useStdTrigger.js — every call
// is recorded on window.__thOnsiteServiceCalls ({ service, request }) and
// answered from a stub read at call time (window.__thTestTwoPoint /
// window.__thTestEditPin / __thTestDeclareHome / __thTestSelectPin /
// __thTestOpenVenueMap / __thTestResumeVenueMap / __thTestSaveVenueMap / __thTestRegisterPinHere). Without a stub it resolves as
// a denial, so a spec that doesn't stub a service behaves like a rejection.
// Recording every call is what lets e2e prove a button is actually wired
// (opencode-bigpickle-evaluation's known hole: an inert button passing green).
import { useCallback } from 'react'
import { useSystemState } from './useSystemState'
import { SERVICES, SRV_TYPES } from './topics'

// names.json 辞書ゲート対象外（上記コメント参照）。
const SELECT_PIN_SERVICE = '/onsite/select_pin'
const RESOLVE_PIN_SERVICE = '/onsite/resolve_pin'  // WS-9AB。辞書ゲート対象外

const TEST_MODE = typeof window !== 'undefined' && window.__thTestState !== undefined

function defaultStub(service) {
  if (service === SERVICES.ONSITE_TWO_POINT) {
    return { accepted: false, reject_reason_key: null, yaw: 0 }
  }
  return { success: false, message: '' }
}

export function useOnsiteService() {
  const { ros } = useSystemState()

  const callService = useCallback((service, serviceType, request, stubKey) => {
    if (TEST_MODE) {
      window.__thOnsiteServiceCalls = window.__thOnsiteServiceCalls ?? []
      window.__thOnsiteServiceCalls.push({ service, request })
      const stub = window[stubKey]
      // H7: 遅延スタブ（関数→Promise）も使える。読み込み中の表示を e2e で
      // 観察するには「押した直後」を見ないと縛れないため。
      if (typeof stub === 'function') return stub(request)
      return Promise.resolve(stub !== undefined ? stub : defaultStub(service))
    }
    return new Promise((resolve, reject) => {
      const ROSLIB = window.ROSLIB
      if (!ros || !ROSLIB) {
        reject(new Error('rosbridge is not connected'))
        return
      }
      const svc = new ROSLIB.Service({ ros, name: service, serviceType })
      svc.callService(new ROSLIB.ServiceRequest(request), resolve, reject)
    })
  }, [ros])

  return {
    twoPoint: (request) => callService(
      SERVICES.ONSITE_TWO_POINT, SRV_TYPES.ONSITE_TWO_POINT, request, '__thTestTwoPoint'),
    editPin: (request) => callService(
      SERVICES.ONSITE_EDIT_PIN, SRV_TYPES.ONSITE_EDIT_PIN, request, '__thTestEditPin'),
    declareHome: (request) => callService(
      SERVICES.ONSITE_DECLARE_HOME, SRV_TYPES.ONSITE_DECLARE_HOME, request, '__thTestDeclareHome'),
    selectPin: (request) => callService(
      SELECT_PIN_SERVICE, SRV_TYPES.ONSITE_SELECT_PIN, request, '__thTestSelectPin'),
    // brief-onsite-fix E: 保存した会場地図（slot:VENUE）を当日に読み直す
    // （/map_session/open → OpenMapSession.srv）。session_id は空不可（VENUE でも
    // 検証される）なので 'venue' を渡す。has_initial_pose はここでは常に false
    // で送る ── WS-9Y（2026-09-09）: slam_control 側が /onsite/pins の HOME ピン
    // 姿勢へフォールバックする（無ければ従来どおり START_AT_FIRST_NODE）。
    // フロント側で姿勢を持つ必要はない。押す前提は「機体を待機場所（HOME ピン）
    // に置いてから」（使い方.md）。
    openVenueMap: () => callService(
      SERVICES.MAP_SESSION_OPEN, SRV_TYPES.MAP_SESSION_OPEN,
      { slot: 'VENUE', mode: 'reload', session_id: 'venue', has_initial_pose: false },
      '__thTestOpenVenueMap'),
    // S-20「続きから再開」（slot:VENUE mode:resume）。前回の会場地図を開いて地図
    // 作成を続けるまでを機体が 1 回で行う（Spec-onsite §2）。待機場所の姿勢は
    // 機体がピンから取る。
    resumeVenueMap: () => callService(
      SERVICES.MAP_SESSION_OPEN, SRV_TYPES.MAP_SESSION_OPEN,
      { slot: 'VENUE', mode: 'resume', session_id: 'venue', has_initial_pose: false },
      '__thTestResumeVenueMap'),
    // 1b-6 SG-B6: 運用の終了（S-01 の W-4）から試験場内地図を保存する
    // （slot:VENUE mode:save。停止中だけ通る＝IDLE で可）。
    saveVenueMap: () => callService(
      SERVICES.MAP_SESSION_OPEN, SRV_TYPES.MAP_SESSION_OPEN,
      { slot: 'VENUE', mode: 'save', session_id: 'venue', has_initial_pose: false },
      '__thTestSaveVenueMap'),
    // brief-onsite-register-fix REG-2: 機体姿勢での直接登録（RegisterPin.srv,
    // method=ROBOT_POSE）。2 点指示ウィザードとは独立した即時完了呼び出し。
    registerPinHere: (kind) => callService(
      SERVICES.ONSITE_REGISTER_PIN, SRV_TYPES.ONSITE_REGISTER_PIN,
      { kind, name: '', method: 'ROBOT_POSE' }, '__thTestRegisterPinHere'),
    // brief-MAPTAP-FRONTEND: 地図タップ登録（方式C, method=MAP_TAP）。
    // tap1/tap2 は map frame [m]。tap1=ゴール地点、tap2=向きを与える点。
    registerPinMapTap: ({ kind, tap1, tap2 }) => callService(
      SERVICES.ONSITE_REGISTER_PIN, SRV_TYPES.ONSITE_REGISTER_PIN,
      {
        kind, name: '', method: 'MAP_TAP',
        tap1_x: tap1.x, tap1_y: tap1.y, tap2_x: tap2.x, tap2_y: tap2.y,
      },
      '__thTestRegisterPinMapTap'),
    // WS-9AB: 壁近接警告が出ているピンの扱いを決める（place / retreat / cancel）。
    resolvePin: (action) => callService(
      RESOLVE_PIN_SERVICE, SRV_TYPES.ONSITE_RESOLVE_PIN,
      { action }, '__thTestResolvePin'),
  }
}