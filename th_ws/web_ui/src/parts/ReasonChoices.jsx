// parts/ReasonChoices.jsx — S-50 の「変えた理由」（D164）。
// 選択肢から 1 回押して選ぶ本物のボタン（aria-pressed）。「ほか」のときだけ
// 文字の欄を出す（空でもよい）。欄は「ほか」と同じ段の残りに置き、入らなければ折り返す。
import { useId } from 'react'
import { OTHER_CHOICE } from '../screens/settingsReason.js'

export default function ReasonChoices({
  label, choices, value, disabled, testIdPrefix, onToggle, onOtherChange,
}) {
  const labelId = useId()
  return (
    <div className="s50-field" role="group" aria-labelledby={labelId}>
      <h3 id={labelId}>{label}</h3>
      <div className="s50-reasons">
        {choices.map(({ key, label: text }) => (
          <button
            key={key}
            type="button"
            className={`btn ${value.choice === text ? 'on' : ''}`}
            aria-pressed={value.choice === text}
            disabled={disabled}
            onClick={() => onToggle(text)}
            data-testid={`${testIdPrefix}-${key}`}
          >
            {text}
          </button>
        ))}
        {value.choice === OTHER_CHOICE && (
          <input
            type="text"
            value={value.other}
            disabled={disabled}
            onChange={(e) => onOtherChange(e.target.value)}
            aria-label={`${label}（${OTHER_CHOICE}の内容）`}
            data-testid={`${testIdPrefix}-other-input`}
          />
        )}
      </div>
    </div>
  )
}
