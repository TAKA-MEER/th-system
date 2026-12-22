// shell/tabletSound.js — タブレットの音と振動を鳴らす側（Spec-webui.md §1.0.1。D132）。
// 何を鳴らすかは bandSound.js。ここは時計・端末の音と振動・画面に触れるのを待つことだけ。
// 状態は画面（AppShell）の作り直しをまたいで持つ（同じ知らせを鳴らし直さない）。
import { getAudioState, playTone, unlockAudio } from '../voice/audioPlayer.js'
import { isVoiceMasterOn } from '../parts/voiceMaster.js'
import {
  initialBandSound, stepBandSound, toneMs, vibrationPattern, TONE_SPECS,
} from './bandSound.js'

// 「試しに鳴らす」の音と音の間
const TEST_GAP_MS = 500
// 画面に触れたとみなす操作（指で触れた場合、ブラウザは指を離した時に音を許す）
const GESTURES = ['pointerdown', 'pointerup', 'touchend', 'click', 'keydown']

let sound = initialBandSound()
let input = null
let repeatTimer = null
let testTimers = []
let current = null

function vibrate(pattern) {
  try {
    if (typeof navigator.vibrate === 'function') navigator.vibrate(pattern)
  } catch { /* 振動できなくても画面は動かす */ }
}

function cut() {
  if (!current) return
  current.cancel()
  current = null
  vibrate(0)
}

function play(tone) {
  cut()
  try {
    current = playTone(TONE_SPECS[tone])
  } catch {
    current = null
  }
  if (current) vibrate(vibrationPattern(TONE_SPECS[tone]))
}

function stopTest() {
  testTimers.forEach(clearTimeout)
  testTimers = []
}

function step() {
  clearTimeout(repeatTimer)
  if (!input) return
  const nowMs = Date.now()
  const r = stepBandSound(sound, {
    ...input, nowMs, ready: isVoiceMasterOn() && getAudioState() === 'running',
  })
  sound = r.state
  if (r.play) {
    stopTest()
    play(r.play)
  }
  if (r.nextAtMs != null) repeatTimer = setTimeout(step, Math.max(0, r.nextAtMs - nowMs))
}

function unlockThenStep() {
  try {
    return unlockAudio().then((ok) => { step(); return ok })
  } catch {
    return Promise.resolve(false)
  }
}

// 帯の一覧が描かれるたびに呼ぶ。同じ一覧なら何も鳴らない。
export function updateTabletSound(items, pressedEstop) {
  input = { items, pressedEstop }
  step()
}

// 画面に触れるのを待って音を使えるようにする。戻り値は片付け。
export function attachTabletSound() {
  const onGesture = () => {
    if (getAudioState() !== 'running') unlockThenStep()
  }
  const onVisible = () => { if (!document.hidden) step() }
  GESTURES.forEach((e) => window.addEventListener(e, onGesture, true))
  document.addEventListener('visibilitychange', onVisible)
  return () => {
    GESTURES.forEach((e) => window.removeEventListener(e, onGesture, true))
    document.removeEventListener('visibilitychange', onVisible)
    clearTimeout(repeatTimer)
  }
}

// 設定を変えた直後に呼ぶ。「出さない」なら鳴っている音・振動・繰り返しをすぐ止める。
export function tabletSoundSettingChanged() {
  if (!isVoiceMasterOn()) {
    stopTest()
    cut()
  }
  step()
}

export function canPlayTabletSound() {
  return getAudioState() !== 'unavailable'
}

// 赤 → 黄 → 白 を順に鳴らす（押した操作の中から呼ぶ）
export function testTabletSound() {
  return unlockThenStep().then((ok) => {
    if (!ok || !isVoiceMasterOn()) return
    stopTest()
    let at = 0
    for (const tone of ['red', 'yellow', 'white']) {
      testTimers.push(setTimeout(() => play(tone), at))
      at += toneMs(TONE_SPECS[tone]) + TEST_GAP_MS
    }
  })
}
