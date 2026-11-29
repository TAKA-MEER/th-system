// parts/SignedSpeed.jsx — 符号の幅を常に確保する速度の数字（H1-3）。
// 数字の位置が符号の有無で動かないよう、符号の枠（.spd-sign）と数字の枠
// （.spd-digits）に分ける。等幅数字は親の font-variant-numeric（#app 全体で
// tabular-nums）＋この部品の white-space:nowrap で保つ。
import { speedParts } from './speedNumber.js'

export default function SignedSpeed({ value, digits = 2 }) {
  const { sign, text } = speedParts(value, digits)
  return (
    <span className="spd-num">
      <span className="spd-sign" aria-hidden="true">{sign}</span>
      <span className="spd-digits">{text}</span>
    </span>
  )
}
