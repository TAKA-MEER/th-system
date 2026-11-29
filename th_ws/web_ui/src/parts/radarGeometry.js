// parts/radarGeometry.js — RadarSelect（対象選択レーダー）の座標変換の純関数。
// .jsx から分離して node --test でユニットテストできるようにする
// （parts/stickGeometry.js と同じ流儀）。
//
// base_link（+x 前方 / +y 左）を「前方＝上・左＝左」の見下ろし図に写す。
// 画面 x は右が正なので左（+y）は -y、画面 y は下が正なので前方（+x）は -x。
// 車のパーキングセンサ表示と同じ直感（brief-onsite-fix F-1）。
export const RADAR_PX_PER_M = 60
export const RADAR_CX = 120
export const RADAR_CY = 120

export function radarToSvg(x, y) {
  return [RADAR_CX - y * RADAR_PX_PER_M, RADAR_CY - x * RADAR_PX_PER_M]
}

// H1-4: 候補が外の輪（2 m）より遠いと viewBox の外に描かれて上下で見切れていた
// （教示（追従）S-12 で実機確認）。viewBox を「候補全部が見える最小の矩形」にする
// （基準の矩形＝従来の viewBox と、候補＋余裕（選択の輪・番号・確信度のラベル分）。
// 候補が基準の中に収まるときは従来どおりで、モックアップとの一致を崩さない。
export const RADAR_CAND_MARGIN = 34

export function radarViewBox(candidates = [], pad = 0) {
  let minX = -pad
  let minY = -pad
  let maxX = 240 + pad
  let maxY = 240 + pad
  for (const c of candidates ?? []) {
    const [sx, sy] = radarToSvg(c?.x ?? 0, c?.y ?? 0)
    minX = Math.min(minX, sx - RADAR_CAND_MARGIN)
    minY = Math.min(minY, sy - RADAR_CAND_MARGIN)
    maxX = Math.max(maxX, sx + RADAR_CAND_MARGIN)
    maxY = Math.max(maxY, sy + RADAR_CAND_MARGIN)
  }
  return `${minX} ${minY} ${maxX - minX} ${maxY - minY}`
}
