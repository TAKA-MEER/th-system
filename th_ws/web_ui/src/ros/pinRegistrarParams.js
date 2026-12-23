// ros/pinRegistrarParams.js — usePinRegistrarParams の値の扱い（React を持たない）。

// 画面の名前 → pin_registrar のパラメータ名
export const PIN_PARAM_NAMES = {
  minClearanceHomeM: 'pin_min_clearance_m',
  minClearancePanelM: 'pin_min_clearance_panel_m',
  lethalThreshold: 'pin_lethal_threshold',
  searchRadiusM: 'pin_clearance_search_r_m',
  minSpacingM: 'two_point_min_spacing_m',
  minConfidence: 'min_confidence',
}

const valid = (v) => typeof v === 'number' && v > 0

export function pinParamsComplete(values) {
  return Object.values(PIN_PARAM_NAMES).every((n) => valid(values?.[n]))
}

// 読めた項目だけを入れ替える（一度読めた値は、読み直しの失敗では消さない）。
// 何も変わらなければ prev をそのまま返す（画面の描き直しを増やさない）。
export function mergePinParams(prev, values) {
  const next = {}
  let changed = prev == null
  for (const [key, name] of Object.entries(PIN_PARAM_NAMES)) {
    next[key] = valid(values?.[name]) ? values[name] : (prev?.[key] ?? null)
    if (next[key] !== prev?.[key]) changed = true
  }
  return changed ? next : prev
}
