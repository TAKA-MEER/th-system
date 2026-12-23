// parts/pinName.js — ピンの画面に出す名前（Spec-webui.md §6.1・D150）。
// 名前を付けていない（空白だけも含む）ピンは、配電盤のピンを「地点 N」（N は印の中の番号＝
// いまの順番）、待機場所を「待機場所」と出す。内部の番号（id）はどこにも出さない。
// 名前は画面で組み立てるだけで、機体へは送らない。
import { panelOrderOf } from '../mapGeometry.js'
import { PIN_AUTO_HOME, PIN_AUTO_PANEL } from '../i18n/screens.js'

export const hasOwnName = (pin) => !!pin?.name?.trim()

// 名前を付けていないピンの名前。番号が決まらない（一覧に無い）間は番号を付けず「地点」。
export function autoPinName(pin, pins) {
  if (pin?.kind === 'HOME') return PIN_AUTO_HOME
  return PIN_AUTO_PANEL(panelOrderOf(pins, pin?.id))
}

export const pinName = (pin, pins) => (hasOwnName(pin) ? pin.name : autoPinName(pin, pins))
