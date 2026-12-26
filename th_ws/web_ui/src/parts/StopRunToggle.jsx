// parts/StopRunToggle.jsx — 停止│走行のトグル（Spec-webui §3.3.2）。
//
// 押せる側だけ塗る（止める＝黒・走る／再開＝緑）。次に押す走行はゆっくり明滅する。
// 「停止する」だけの形（手動系）も同じ部品で出せる（runLabel=null のとき）。
// 判断は shell/stopRun.js。色は theme.css の .stoprun。
import { useEffect, useId, useRef, useState } from 'react'
import { stopRunSides } from '../shell/stopRun.js'
import { REASON_BUBBLE_EVENT } from './ReasonButton.jsx'
import ReasonBubble from './ReasonBubble.jsx'
import { TOGGLE_RUN, TOGGLE_STOP } from '../i18n/states.js'

export default function StopRunToggle({
  stopLabel = TOGGLE_STOP,
  runLabel = TOGGLE_RUN,
  stopEnabled = false,
  runEnabled = false,
  reserved = false,
  stopDenyReason = null,
  runDenyReason = null,
  onStop,
  onRun,
  testId = 'stop-run-toggle',
}) {
  const sides = stopRunSides({ stopEnabled, runEnabled, reserved })
  const bubbleId = useId()
  const stopWhyRef = useRef(null)
  const runWhyRef = useRef(null)
  // 吹き出しは同時に 1 つだけ（#71）: 他の吹き出しが出たら自分の理由を消す。
  useEffect(() => {
    const onOther = (e) => { if (e.detail?.id !== bubbleId) setWhy(null) }
    window.addEventListener(REASON_BUBBLE_EVENT, onOther)
    return () => window.removeEventListener(REASON_BUBBLE_EVENT, onOther)
  }, [bubbleId])
  function showWhy(side) {
    window.dispatchEvent(new CustomEvent(REASON_BUBBLE_EVENT, { detail: { id: bubbleId } }))
    setWhy(side)
  }
  const showRun = runLabel != null
  // 理由は押せない側を押したときだけ出す（§3.3.3・D16。モックアップの .why-pop）。出しっぱなしにすると ① に重なる。
  // 押せない側は disabled のままにし、上に透明の受け口を重ねて押したことを拾う
  const [why, setWhy] = useState(null)
  const stopOff = reserved || !stopEnabled
  const runOff = reserved || !runEnabled
  useEffect(() => {
    if ((why === 'stop' && (!stopDenyReason || !stopOff)) || (why === 'run' && (!runDenyReason || !runOff))) setWhy(null)
  }, [why, stopDenyReason, runDenyReason, stopOff, runOff])
  return (
    <div className={`stoprun${reserved ? ' reserved' : ''}`} data-testid={testId}>
      <button
        type="button"
        className={`sr-stop ${sides.stop === 'paint-black' ? 'paint' : 'plain'}`}
        data-testid={`${testId}-stop`}
        disabled={reserved || !stopEnabled}
        aria-pressed={sides.stop === 'paint-black'}
        onClick={onStop}
      >
        {stopLabel}
      </button>
      {showRun && <span className="sr-sep" aria-hidden="true" />}
      {showRun && (
        <button
          type="button"
          className={`sr-run ${sides.run === 'paint-green' ? 'paint blink-slow' : 'plain'}`}
          data-testid={`${testId}-run`}
          disabled={reserved || !runEnabled}
          aria-pressed={sides.run === 'paint-green'}
          onClick={onRun}
        >
          {runLabel}
        </button>
      )}
      {/* 押せない側の受け口（押すと理由）。理由はそのボタンのそば（§3.3.3）。ヘッダには重ねない。 */}
      {stopDenyReason && stopOff && (
        <span ref={stopWhyRef} className="sr-why stop" data-testid={`${testId}-stop-why`} onClick={() => showWhy('stop')} aria-hidden="true" />
      )}
      {showRun && runDenyReason && runOff && (
        <span ref={runWhyRef} className="sr-why run" data-testid={`${testId}-run-why`} onClick={() => showWhy('run')} aria-hidden="true" />
      )}
      {why === 'stop' && stopDenyReason && (
        <ReasonBubble anchorRef={stopWhyRef} testId={`${testId}-stop-reason`}>押せません　{stopDenyReason}</ReasonBubble>
      )}
      {why === 'run' && runDenyReason && (
        <ReasonBubble anchorRef={runWhyRef} testId={`${testId}-run-reason`}>押せません　{runDenyReason}</ReasonBubble>
      )}
    </div>
  )
}
