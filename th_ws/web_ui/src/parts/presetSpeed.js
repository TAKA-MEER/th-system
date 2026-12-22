// parts/presetSpeed.js — 速度の段の割合が、手動走行で何 m/s になるか（D131）。
//
// 手動走行の前進の上限は 2 段。
//   1. jog_gate: 画面が送る比率（スティック × 速度の段の割合）× v_jog_max
//   2. obstacle_limiter: 手動走行（S-11・MANUAL）の速度上限 v_max で切る
// よって実際の速さ = min(割合 × v_jog_max, v_max)。
// どちらも /params/get の効き値を使う（画面に数字を持たない）。
export const PRESET_SPEED_PARAMS = ['v_jog_max', 'v_max']

const positive = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0

// ratio: 0〜1 の割合。limits: {v_jog_max, v_max}。求められないときは null。
export function manualSpeedMps(ratio, limits) {
  const jog = limits?.v_jog_max
  const max = limits?.v_max
  if (!positive(ratio) || !positive(jog) || !positive(max)) return null
  return Math.min(Math.min(1, ratio) * jog, max)
}
