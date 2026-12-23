// 人と機体が動く代役（person-map.spec.js など）。地図の上の人（D155）は知らせが 1.5 秒
// 途切れると消えるので、100 ms ごとに候補・対象・機体の位置を送り続ける。
// window.__world を書き換えると、次の知らせから変わる:
//   robot {x,y,yaw}（地図の座標）、people [{id,x,y}]（並び＝候補の番号）、selected（選ばれている人の id）、
//   confidence、silent（知らせを止める）、disabled（人検出が切）、noPose（機体の位置を止める）
// 機体の代わりに、ui.select_target は「届いた時点の並び」で人を決め、/onsite/two_point は対象の今の位置を返す。
import { gotoScreenWithOnsite } from './helpers.js'
import { MAP, PINS } from './helpPlaceCases.js'

export const PARAMS = {
  pin_min_clearance_m: 0.45, pin_min_clearance_panel_m: 0.81, pin_lethal_threshold: 65,
  pin_clearance_search_r_m: 1.2, two_point_min_spacing_m: 0.3, min_confidence: 0.6,
}
export const SESSION = { slot: 'VENUE', mode: 'MAPPING', dirty: true, instance_id: 'v1', view_rotation_deg: 0 }

function startWorld(init) {
  const w = {
    robot: { x: 2, y: 2, yaw: 0 }, people: [], selected: null, confidence: 0.87,
    silent: false, disabled: false, noPose: false, hasPoint: true, p1: null, picked: [], ...init,
  }
  window.__world = w
  const rel = (p) => {
    const dx = p.x - w.robot.x, dy = p.y - w.robot.y, c = Math.cos(w.robot.yaw), s = Math.sin(w.robot.yaw)
    return { x: c * dx + s * dy, y: -s * dx + c * dy, z: 0 }
  }
  const messages = () => {
    const t = Date.now() / 1000
    const header = { stamp: { sec: Math.floor(t), nanosec: Math.round((t % 1) * 1e9) }, frame_id: 'base_link' }
    const i = w.people.findIndex((p) => p.id === w.selected)
    const lost = w.disabled || i < 0
    const reason = w.disabled ? 'disabled' : lost ? 'not_detected' : ''
    return {
      pose: { ...w.robot, frame: 'map', t },
      targets: {
        header, candidates: w.disabled ? [] : w.people.map(rel), selected_index: lost ? -1 : i,
        confidence: lost ? 0 : w.confidence, is_lost: lost, lost_reason: reason,
      },
      status: {
        header, position: lost ? { x: 0, y: 0, z: 0 } : rel(w.people[i]), confidence: lost ? 0 : w.confidence,
        is_lost: lost, lost_reason: reason,
      },
    }
  }
  const first = messages()
  if (!w.noPose) { window.__thTestRoutePose = first.pose; window.__thTestOdomPose = first.pose }
  if (!w.silent) { window.__thTestPersonTargets = first.targets; window.__thTestPersonStatus = first.status }
  w.send = () => {
    const m = messages()
    if (!w.noPose) { window.__thSetTestRoutePose?.(m.pose); window.__thSetTestOdomPose?.(m.pose) }
    if (!w.silent) { window.__thSetTestPersonTargets?.(m.targets); window.__thSetTestPersonStatus?.(m.status) }
  }
  setInterval(w.send, 100)
  const state = (patch) => setTimeout(() => window.__thSetTestState({ ...patch, tracker_enabled: true }), 30)
  window.__thTestTrigger = {
    'ui.select_target': (_t, { index }) => {
      w.beforeSelect?.() // 番号を送ってから機体が解くまでに起きること
      const p = w.people[index]
      w.picked.push(p?.id ?? null)
      if (p && !w.ignoreSelect) w.selected = p.id
      return { accepted: true, reject_reason_key: null }
    },
    'ui.register': () => { state({ mode: 'PREP', state: 'REGISTER' }); return { accepted: true } },
    'ui.cancel': () => { state({ mode: 'PREP', state: 'MAPPING' }); return { accepted: true } },
  }
  window.__thTestTwoPoint = ({ purpose, index }) => {
    if (w.answer) { const a = w.answer(index); if (a !== undefined) return a }
    const p = w.people.find((q) => q.id === w.selected)
    if (!p) return { accepted: false, reject_reason_key: 'target_lost' }
    if (index === 1) {
      w.p1 = { x: p.x, y: p.y }
      return { accepted: true, reject_reason_key: '', yaw: 0, ...(w.hasPoint ? { has_point: true, ...w.p1 } : {}) }
    }
    const yaw = Math.atan2(p.y - w.p1.y, p.x - w.p1.x)
    w.registered = { ...w.p1, yaw, id: p.id }
    if (!w.stay) state(purpose === 'SUMMON' ? { mode: 'SUMMON', state: 'WAIT_CLEAR' } : { mode: 'PREP', state: 'MAPPING' })
    return { accepted: true, reject_reason_key: '', yaw, has_point: true, ...w.p1 }
  }
}

export async function openWorld(page, screen, { world = {}, state = {}, seeds = {}, font = 'normal', pins = PINS } = {}) {
  await page.addInitScript(([f, v, s, sd]) => {
    localStorage.setItem('th.fontScale', f)
    localStorage.setItem('th.prepGuide', JSON.stringify({ shown: false }))
    window.__thTunableStubs = { pin_registrar: { values: v } }
    window.__thTestMapSession = s
    Object.assign(window, sd)
  }, [font, PARAMS, screen === 'S21' ? { ...SESSION, mode: 'LOCALIZING' } : SESSION, seeds])
  await page.addInitScript(startWorld, world)
  await gotoScreenWithOnsite(page, screen, {
    mode: screen === 'S20' ? 'PREP' : 'SUMMON', state: screen === 'S20' ? 'MAPPING' : 'POINT',
    tracker_enabled: true, auto_brake: true, ...state,
  }, {
    pins, routeMap: MAP, mappingActive: true, openVenueMap: { success: true, message: '' },
  })
  await page.locator(`[data-testid="${screen.toLowerCase()}-map-raster"]`).waitFor()
}

export const setWorld = (page, patch) => page.evaluate((p) => { Object.assign(window.__world, p) }, patch)
export const world = (page, key) => page.evaluate((k) => window.__world[k], key)
