// parts/JogConsole.jsx — the stick console shared by the perpetual drive tab
// and the W-6 floating panel (DetailedDesign-wp3.md WP-UI-03 §8.1: "同じ部品を
// 出す（大きさも同じ）"). It is the mockup `#tplStick`'s `.stickBox`:
//   .slider (a continuous speed %) + VirtualStick + SpeedPreset
//
// It owns the drag-state (held / raw vn,wn) and the speed preset, scales the
// normalized command by the preset (vx = vn * speedPct, wz = wn * speedPct),
// and drives ros/useJogLease.js -- the only place anything is published.
// The scaled { vx, wz } is a -1..1 ratio, not m/s: the physical ceiling lives
// in jog_gate on the robot (v_jog_max / w_jog_max. W-07). Because `scaled` is
// recomputed on every render and useJogLease reads the latest cmd from a ref
// each tick, changing the preset (or slider) while a finger is still on the
// stick takes effect from the next 10 Hz tick.
//
// It never publishes directly; all it knows about the wire is that
// useJogLease exists. This keeps "送出を 1 箇所に閉じる" (§4.2).
import { useEffect, useState } from 'react'
import { useJogLease } from '../ros/useJogLease.js'
import { scaleJogCmd } from './stickGeometry.js'
import { clampPresetForZone } from '../screens/screenZone.js'
import { useKeyboardJog } from './useKeyboardJog.js'
import { useScreenFrozen } from '../shell/screenFrozen.js'
import VirtualStick from './VirtualStick.jsx'
import SpeedPreset from './SpeedPreset.jsx'
import preset from '../generated/speed_presets.json'
import { SPD_SLIDER_ARIA, KBD_HINT, KBD_HINT_KEYS } from '../i18n/screens.js'
import './jogConsole.css'

export default function JogConsole({ ros, disabled: disabledProp = false, keyboard = false, inZone = false, onHeldChange = null }) {
  // D107: 非常停止の間は画面が残る。指令は出さない（無効化＝その場で 0 を 1 回送って止める）
  const frozen = useScreenFrozen()
  const disabled = disabledProp || frozen
  const [selectedPct, setSelectedPct] = useState(preset.speed_preset_mid)
  // 場内の画面（S-20・S-21）は中速までに制限する（Spec-webui.md「速度プリセット」）。
  // 選択が高速のまま場内の画面に入っても、ここで中速に落ちる（表示・送出の両方）。
  // 上限の権威は機体側（ブラウザは割合を返すだけ）。
  const speedPct = clampPresetForZone(selectedPct, inZone, preset.speed_preset_mid)
  const setSpeedPct = setSelectedPct
  const [held, setHeld] = useState(false)
  const [rawCmd, setRawCmd] = useState({ vn: 0, wn: 0 })

  // WS-4: keyboard is a second proportional source for the same state machine.
  // The stick wins while it is being touched; otherwise the keyboard command
  // drives. publish stays in useJogLease (the only place anything is sent).
  // `keyboard` は 1 画面に 1 つだけ true にする（window の keydown は全 JogConsole に
  // 届くので、常設スティック＋W-6 の両方が反応すると指令が二重になる）。
  const kbd = useKeyboardJog(keyboard && !disabled)
  const effectiveHeld = held || kbd.held
  const effectiveRaw = held ? rawCmd : kbd.cmd

  // Scaled to "the chosen speed as a ratio of the jog ceiling";
  // jog_gate holds the actual m/s rad/s ceilings (WP-UI-03 §3.3 / W-07).
  // WS-9T: scaleJogCmd leaves a pure in-place turn unscaled by speedPct so the
  // low forward preset doesn't also slow cornering (stickGeometry.js).
  const scaled = scaleJogCmd(effectiveRaw, speedPct)

  // S-20: スティックに触れている間は「保存」を押せなくする（Spec-webui §3.10）。
  // 親（画面）が生の held を知るための通知だけ。送出は useJogLease のまま。
  useEffect(() => { onHeldChange?.(effectiveHeld) }, [effectiveHeld])

  // Keep operator release distinct from a safety/UI disable: only the former
  // gets a braking tail; disabling must stop the publisher immediately.
  useJogLease(ros, effectiveHeld, scaled, !disabled)

  const handleChange = (cmd) => {
    setHeld(true)
    setRawCmd({ vn: cmd.vn, wn: cmd.wn })
  }
  const handleRelease = () => {
    setHeld(false)
    setRawCmd({ vn: 0, wn: 0 })
  }

  return (
    <div className="stickBox">
      <div className="slider">
        {/* 塗り（いまの速さの割合）。見た目は走らせる型の右列だけ（jogConsole.css） */}
        <i className="sl-fill" style={{ height: `${speedPct * 100}%` }} aria-hidden="true" />
        <input
          type="range"
          min="0"
          max={Math.round((inZone ? preset.speed_preset_mid : 1) * 100)}
          step="5"
          value={Math.round(speedPct * 100)}
          aria-label={SPD_SLIDER_ARIA}
          onChange={(e) => setSpeedPct(Number(e.target.value) / 100)}
        />
      </div>
      <VirtualStick disabled={disabled} onChange={handleChange} onRelease={handleRelease} />
      <SpeedPreset value={speedPct} onSelect={setSpeedPct} allowHigh={!inZone} />
      {keyboard && (
        <div className={`kbdHint${kbd.held ? ' on' : ''}`}>
          <span className="kbdKeys">{KBD_HINT_KEYS}</span>
          <span className="kbdDesc">{KBD_HINT}</span>
        </div>
      )}
    </div>
  )
}
