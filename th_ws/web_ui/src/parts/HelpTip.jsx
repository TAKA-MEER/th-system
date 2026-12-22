// parts/HelpTip.jsx — ヘルプ表示（Spec-webui §3.3.6）。
//
// マウスは重ねて約0.7秒、タッチ・ペンは長押し約0.6秒。止める操作・押している間だけ動く操作は
// 対象外（helpKey を渡さない）。ヘッダと「停止する」は、ヘルプが出ていても1回で効く
// （この部品はクリックを止めない。preventDefault・stopPropagation をしない）。
// 次のボタンを押し損ねないために: マウスで出た吹き出しはポインタを通し（× も出さない。
// ボタンから外すと消える）、包んだボタンを押したら待ち時間も吹き出しも消す。
// 長押しで出た吹き出しは残り、× で閉じる。
// 出す・出さないは端末ごと（parts/helpPrefs.js。読めないときは「出す」）。
// 位置はボタンの下：ヘッダには絶対に重ねない。
import { useEffect, useRef, useState } from 'react'
import { helpText } from '../i18n/help.js'
import { readHelpEnabled } from './helpPrefs.js'

const HOVER_MS = 700
const LONG_PRESS_MS = 600

export default function HelpTip({ helpKey, children }) {
  const [shown, setShown] = useState(null) // null | 'mouse' | 'touch'
  const timerRef = useRef(null)
  const text = helpKey ? helpText(helpKey) : null
  const [title, ...rest] = (text ?? '').split('\n')
  const body = rest.join('\n')

  function clearTimer() {
    clearTimeout(timerRef.current)
    timerRef.current = null
  }

  useEffect(() => () => clearTimer(), [])

  if (!helpKey || !text || !readHelpEnabled()) {
    return <span className="help-wrap">{children}</span>
  }

  return (
    <span
      className="help-wrap"
      data-help-key={helpKey}
      onPointerEnter={(e) => {
        if (e.pointerType !== 'mouse') return
        clearTimer()
        timerRef.current = setTimeout(() => setShown((v) => v ?? 'mouse'), HOVER_MS)
      }}
      onPointerLeave={() => {
        clearTimer()
        setShown((v) => (v === 'mouse' ? null : v))
      }}
      onPointerDownCapture={(e) => {
        // 吹き出しの中（×）では消さない（消すと × の click が届かず、下の部品へ抜ける）
        if (e.target.closest('.help-pop')) return
        clearTimer()
        setShown(null)
        if (e.pointerType === 'mouse') return
        timerRef.current = setTimeout(() => setShown('touch'), LONG_PRESS_MS)
      }}
      onPointerUp={clearTimer}
      onPointerCancel={clearTimer}
    >
      {children}
      {shown && (
        <span className={`help-pop${shown === 'mouse' ? ' hover' : ''}`} role="tooltip" data-testid={`help-${helpKey}`}>
          <span className="help-title">{title}</span>
          {body && <span className="help-body">{body}</span>}
          {shown === 'touch' && (
            <button
              type="button"
              className="help-close"
              aria-label="ヘルプを閉じる"
              onClick={() => setShown(null)}
            >
              ×
            </button>
          )}
        </span>
      )}
    </span>
  )
}
