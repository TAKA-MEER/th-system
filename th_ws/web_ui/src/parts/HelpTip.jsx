// parts/HelpTip.jsx — ボタンの説明の出し方（Spec-webui §3.3.6。D141）。
//
// 2 秒の長押し（タッチ・ペン）か、マウスのカーソルを 2 秒重ねると parts/helpStore.js に
// 開くだけ。描くのと消すのは parts/HelpLayer.jsx。
// 2 秒より前に指を離せばふつうの押下。長押しで説明が出たあとの指を離した click は、
// このボタンの分だけ捨てる（ほかのボタンの click には触れない）。
// 止める操作・押している間だけ動く操作は対象外（helpKey を渡さない。包みもしない）。
// flat: 包みを箱にしない（display:contents）。絶対配置や flex・grid の中へ、並びを変えずに足すとき。
// data-help-key は説明を切っていても残す（手順の案内が枠を描く相手を探すのに使う）。
import { useEffect, useRef } from 'react'
import { helpText } from '../i18n/help.js'
import { readHelpEnabled } from './helpPrefs.js'
import { closeHelp, getHelp, openHelp } from './helpStore.js'

export const HELP_DELAY_MS = 2000
// これより指が動いたら、押しているのではなくスクロールしている
export const HELP_MOVE_PX = 10
// 指を離してから click が届くまで待つ時間
const CLICK_WAIT_MS = 1000

// 長押しで説明を出した指を離しても、そのボタンは押されない。離したあと同じボタンを
// 押し始めたら解く。別の指でほかの所を押しても解かない（解くと最初の指の click が通る）。
function swallowClick(anchor, pointerId) {
  let timer = null
  let released = false
  const onClick = (e) => {
    if (!anchor.contains(e.target)) return
    e.preventDefault()
    e.stopImmediatePropagation()
    disarm()
  }
  const onDown = (e) => { if (released && anchor.contains(e.target)) disarm() }
  const onEnd = (e) => {
    if (e.pointerId !== pointerId) return
    released = true
    timer = setTimeout(disarm, CLICK_WAIT_MS)
  }
  const events = [['click', onClick], ['pointerdown', onDown], ['pointerup', onEnd], ['pointercancel', onEnd]]
  function disarm() {
    clearTimeout(timer)
    for (const [type, fn] of events) window.removeEventListener(type, fn, true)
  }
  for (const [type, fn] of events) window.addEventListener(type, fn, true)
}

export default function HelpTip({ helpKey, flat = false, children }) {
  const className = flat ? 'help-wrap flat' : 'help-wrap'
  const ref = useRef(null)
  const timerRef = useRef(null)
  const pressRef = useRef(null) // { x, y }（タッチ・ペンで押している間だけ）
  const pointerTypeRef = useRef('mouse')

  function clearTimer() {
    clearTimeout(timerRef.current)
    timerRef.current = null
    pressRef.current = null
  }

  useEffect(() => () => {
    clearTimer()
    if (getHelp()?.anchorEl === ref.current) closeHelp()
  }, [])

  if (!helpKey) return <span className={className}>{children}</span>
  if (!helpText(helpKey) || !readHelpEnabled()) {
    return <span className={className} data-help-key={helpKey}>{children}</span>
  }

  const open = (via) => {
    timerRef.current = null
    openHelp({ key: helpKey, anchorEl: ref.current, via })
  }

  return (
    <span
      ref={ref}
      className={className}
      data-help-key={helpKey}
      onPointerEnter={(e) => {
        if (e.pointerType !== 'mouse') return
        clearTimer()
        // 長押しで出したものは、カーソルが通っても置き換えない
        timerRef.current = setTimeout(() => {
          if (getHelp()?.anchorEl !== ref.current) open('mouse')
        }, HELP_DELAY_MS)
      }}
      onPointerLeave={(e) => {
        if (e.pointerType !== 'mouse') return
        clearTimer()
        const help = getHelp()
        if (help?.via === 'mouse' && help.anchorEl === ref.current) closeHelp()
      }}
      onPointerDownCapture={(e) => {
        pointerTypeRef.current = e.pointerType
        clearTimer()
        if (e.pointerType === 'mouse' || !e.isPrimary) return
        pressRef.current = { x: e.clientX, y: e.clientY }
        const { pointerId } = e
        timerRef.current = setTimeout(() => {
          swallowClick(ref.current, pointerId)
          open('touch')
        }, HELP_DELAY_MS)
      }}
      // 中の部品が伝わりを止めても（レーダーの表示範囲のスライダ）指の動きを見落とさない
      onPointerMoveCapture={(e) => {
        const p = pressRef.current
        if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > HELP_MOVE_PX) clearTimer()
      }}
      onPointerUp={clearTimer}
      onPointerCancel={clearTimer}
      // 長押しで OS のメニューを出さない（マウスの右クリックは触れない）
      onContextMenu={(e) => { if (pointerTypeRef.current !== 'mouse') e.preventDefault() }}
    >
      {children}
    </span>
  )
}
