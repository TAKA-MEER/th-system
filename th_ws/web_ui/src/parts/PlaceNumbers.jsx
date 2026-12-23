// parts/PlaceNumbers.jsx — 仮のピンの x・y・向きの数字の欄（D154。開発モードのときだけ出す）。
// 打っている間は打った字のまま見せ、数として読めたらすぐ仮のピンへ反映する。
import { useState } from 'react'
import { S20_PLACE_YAW } from '../i18n/screens.js'

const deg = (rad) => Math.round((rad * 180) / Math.PI) + 0

export default function PlaceNumbers({ pin, disabled, act }) {
  const [edit, setEdit] = useState(null) // { key, text }
  const fields = [
    { key: 'x', label: 'x', unit: 'm', step: 0.01, value: pin.x.toFixed(2), to: (v) => ({ type: 'moveTo', x: v, y: pin.y }) },
    { key: 'y', label: 'y', unit: 'm', step: 0.01, value: pin.y.toFixed(2), to: (v) => ({ type: 'moveTo', x: pin.x, y: v }) },
    { key: 'yaw', label: S20_PLACE_YAW, unit: '°', step: 1, value: String(deg(pin.yaw)), to: (v) => ({ type: 'rotateTo', yaw: (v * Math.PI) / 180 }) },
  ]
  return (
    <span className="s20-place-nums" data-testid="s20-place-nums">
      {fields.map((f) => (
        <label key={f.key}>
          {f.label}
          <input
            type="number" step={f.step} disabled={disabled} data-testid={`s20-place-${f.key}`}
            value={edit?.key === f.key ? edit.text : f.value}
            onChange={(e) => {
              const text = e.target.value
              setEdit({ key: f.key, text })
              if (text.trim() !== '' && Number.isFinite(Number(text))) act(f.to(Number(text)))
            }}
            onBlur={() => setEdit(null)}
          />
          {f.unit}
        </label>
      ))}
    </span>
  )
}
