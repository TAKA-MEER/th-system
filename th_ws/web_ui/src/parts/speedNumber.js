// parts/speedNumber.js — 速度の数字の符号と桁の純関数（H1-3）。
//
// 手動の速度表示（S-11 の計器 SpeedGauge・S-30 の車輪 WheelSpeedView）は
// 符号が付いたり消えたりすると文字列の長さが変わり、数字の位置が動いて
// ちらついていた。そこで符号の幅を常に確保する: 数字は符号のある枠と
// 数字の枠に分け、符号の枠は負のときだけ「−」を出し、0／正のときは空でも
// 幅を保つ。停止付近の微小値（-0.001 → -0.00）は 0 として符号を付けない。
//
// speedParts(v) -> { sign, text }
//   sign: '−'（負で丸めた値が 0 でない）／''（0・正・値なし）
//   text: 符号なしの数字（値なしは '—'）
// textContent は sign + text = 従来どおりの表示（例: '−0.30'／'0.30'）。

export function speedParts(v, digits = 2) {
  if (v == null || typeof v !== 'number' || !Number.isFinite(v)) {
    return { sign: '', text: '—' }
  }
  const rounded = Number(v.toFixed(digits))
  if (rounded === 0) return { sign: '', text: (0).toFixed(digits) }
  return { sign: v < 0 ? '−' : '', text: Math.abs(rounded).toFixed(digits) }
}
