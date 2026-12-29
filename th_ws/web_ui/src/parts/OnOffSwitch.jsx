// parts/OnOffSwitch.jsx — 「切│入」の切り替え（Spec-webui §3.3.7・D166）。入り切りは全部これを使う。
//
// 左が「切」、右が「入」。選んでいる側は濃く押し込まれ、反対側は浮いている。
// 表示は value（機体や端末の状態）だけで決め、押した側を先に選んだ見た目にしない（断られたら元のまま）。
// 選んでいる側を押しても onChange は呼ばない（送らない）。押したことだけ知りたいときは onPressSelected
// （自動ブレーキ: ロックを外したあと「入」を押すと、送らずにロックがかかり直す）。
// value が null（まだ届いていない）なら、どちらも選ばない。
// 動くのは中の面（.onoff-face）だけで、ボタンと枠の位置・大きさは変わらない。
import { SWITCH_OFF, SWITCH_ON } from '../i18n/screens.js'

const SIDES = [
  { side: 'off', next: false, label: SWITCH_OFF },
  { side: 'on', next: true, label: SWITCH_ON },
]

export default function OnOffSwitch({ value = null, onChange, onPressSelected, disabled = false, label, testId, sideTestId = testId }) {
  return (
    <div className="onoff" role="group" aria-label={label} data-testid={testId}>
      {SIDES.map(({ side, next, label: text }) => {
        const selected = value === next
        return (
          <button
            key={side}
            type="button"
            className={`onoff-side${selected ? ' sel' : ''}`}
            data-testid={`${sideTestId}-${side}`}
            aria-pressed={selected}
            disabled={disabled}
            onClick={() => (selected ? onPressSelected?.() : onChange?.(next))}
          >
            <span className="onoff-face">{text}</span>
          </button>
        )
      })}
    </div>
  )
}
