// 押せない理由の吹き出しの置き場所（Spec-webui §3.3.3）。座標は #app の中の論理座標。
export const REASON_GAP = 10
export const REASON_MARGIN = 8
const ARROW_INSET = 16

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))

export function reasonPlace({ button, bubble, frame }) {
  const centerX = button.x + button.w / 2
  const minX = frame.x + REASON_MARGIN
  const maxX = frame.x + frame.w - REASON_MARGIN - bubble.w
  // 吹き出しが枠より広いときも左端は内側に置く
  const x = maxX < minX ? minX : clamp(centerX - bubble.w / 2, minX, maxX)
  const arrowX = clamp(centerX - x, ARROW_INSET, Math.max(ARROW_INSET, bubble.w - ARROW_INSET))

  const aboveSpace = button.y - frame.y
  const belowSpace = frame.y + frame.h - (button.y + button.h)
  const aboveY = button.y - REASON_GAP - bubble.h
  const belowY = button.y + button.h + REASON_GAP

  let side
  let y
  if (aboveSpace >= bubble.h + REASON_GAP) {
    side = 'above'
    y = aboveY
  } else if (belowSpace >= bubble.h + REASON_GAP) {
    side = 'below'
    y = belowY
  } else {
    // どちらにも入らないときは、少しでも空いている側を枠の中へ収める
    side = belowSpace >= aboveSpace ? 'below' : 'above'
    const minY = frame.y
    const maxY = frame.y + frame.h - bubble.h
    y = clamp(side === 'above' ? aboveY : belowY, minY, Math.max(minY, maxY))
  }
  return { x, y, side, arrowX }
}
