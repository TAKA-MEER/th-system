// parts/angleUnit.js — 回転の速さの画面表示の単位換算（D131。画面は °/s）。
// 機体との値のやり取り（トピック・パラメータ・内部の計算）は rad/s のまま。
export function radToDeg(v) {
  return typeof v === 'number' && Number.isFinite(v) ? (v * 180) / Math.PI : null
}
