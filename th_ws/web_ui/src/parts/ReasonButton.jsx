// parts/ReasonButton.jsx — 押せないボタンの理由（Spec-webui §3.3.3）。
//
// 押せない間は塗りを外し枠と語を残す。押すと、そのボタンのすぐ上
// （入らなければ下）に三角付きで「押せません　〈理由〉」を出す。
// ヘッダには重ねない（上に入らなければ下）。
import { useEffect, useId, useRef, useState } from 'react'
import ReasonBubble from './ReasonBubble.jsx'

// 吹き出しは同時に 1 つだけ（#71）。新しい吹き出しを出すときに全画面へ知らせ、
// 他の吹き出しは自分の表示を消す。StopRunToggle の吹き出しも同じ合図で消える。
export const REASON_BUBBLE_EVENT = 'th-reason-bubble'

export default function ReasonButton({
  className = '',
  reason = null,
  reasonTestId,
  disabled = false,
  onClick,
  wrapStyle = undefined,
  children,
  ...rest
}) {
  const [showReason, setShowReason] = useState(false)
  const btnRef = useRef(null)
  const bubbleId = useId()

  useEffect(() => {
    const onOther = (e) => { if (e.detail?.id !== bubbleId) setShowReason(false) }
    window.addEventListener(REASON_BUBBLE_EVENT, onOther)
    return () => window.removeEventListener(REASON_BUBBLE_EVENT, onOther)
  }, [bubbleId])
  const show = !!reason && showReason

  function handleClick(e) {
    if (disabled) {
      e.preventDefault()
      window.dispatchEvent(new CustomEvent(REASON_BUBBLE_EVENT, { detail: { id: bubbleId } }))
      setShowReason(true)
      return
    }
    onClick?.(e)
  }

  return (
    <span className="reason-wrap" style={wrapStyle}>
      {show && (
        <ReasonBubble anchorRef={btnRef} testId={reasonTestId}>
          押せません　{reason}
        </ReasonBubble>
      )}
      <button
        type="button"
        ref={btnRef}
        className={`btn ${className}${disabled ? ' dis' : ''}`}
        aria-disabled={disabled || undefined}
        onClick={handleClick}
        {...rest}
      >
        {children}
      </button>
    </span>
  )
}
