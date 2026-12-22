// parts/routeArrowPlacements.js — 経路に置く「進む向き」の矢印の位置と向き（D130）。
// 点列は進む順（/route/preview）の画面の座標 [[x,y],...]。向きは前後 half の点から
// 取る（0.1 m 刻みの点の揺れで矢印がばらつかないように）。
export function routeArrowPlacements(pts, spacing, half, maxCount = 40) {
  if (!Array.isArray(pts) || pts.length < 2 || !(spacing > 0)) return []
  const cum = [0]
  for (let i = 1; i < pts.length; i += 1) {
    cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]))
  }
  const total = cum[cum.length - 1]
  if (!(total > 0)) return []
  const at = (s) => {
    const d = Math.min(total, Math.max(0, s))
    let i = 1
    while (i < pts.length - 1 && cum[i] < d) i += 1
    const len = cum[i] - cum[i - 1]
    const f = len > 0 ? (d - cum[i - 1]) / len : 0
    return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * f,
      pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * f]
  }
  // 端の始点・終点の印に重ねないよう、間隔の半分から置く。短い経路は中央に 1 つ。
  const count = Math.min(maxCount, Math.max(1, Math.floor(total / spacing)))
  const step = total / count
  const out = []
  for (let k = 0; k < count; k += 1) {
    const s = step * (k + 0.5)
    const [x, y] = at(s)
    const [ax, ay] = at(s - half)
    const [bx, by] = at(s + half)
    if (bx === ax && by === ay) continue
    out.push({ x, y, deg: (Math.atan2(by - ay, bx - ax) * 180) / Math.PI })
  }
  return out
}
