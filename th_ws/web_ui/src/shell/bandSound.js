// shell/bandSound.js — 状態の帯の知らせから、鳴らす音を決める（Spec-webui.md §1.0.1「タブレットの音」。D132）。
// ROS・React・Web Audio を持ち込まない純関数。時刻は引数。node --test で直接試験する。
// 鳴らす条件は別に作らない。stateBand.js の一覧の、前回と今回の差だけを見る。

// 赤が残る間の繰り返し
export const RED_REPEAT_MS = 10000
// 同じ知らせが消えてからこの時間以内に出直しても、鳴らし直さない（ちょうどは鳴らさない）
export const REFLASH_MS = 5000

// 鳴らさない知らせ。機体の非常停止ボタン（estop_hw）は 1 回だけ鳴らして繰り返さないので、ここには入れない（D138）。
export const NEVER_SOUND_KEYS = ['auto_brake_off']
// 赤でも 1 回だけで繰り返さない知らせ（新しく出たときだけ鳴らす。D138）
export const ONE_SHOT_RED_KEYS = ['estop_hw']
// この端末で画面の非常停止を押している間に出るもの（押した本人には鳴らさない）。
// 「停止する」「中断」は帯に知らせを増やさないので、ここには無い。
export const SELF_PRESS_KEYS = ['estop_ui']

export const TONE_SPECS = {
  red: { wave: 'square', gain: 0.2, freq: 330, ms: 250, repeats: 2, gapMs: 120 },
  yellow: { wave: 'triangle', gain: 0.35, freq: 988, ms: 250, repeats: 1, gapMs: 0 },
  white: { wave: 'triangle', gain: 0.3, freq: [660, 990], ms: 140, repeats: 2, gapMs: 40 },
}

export function toneMs({ ms, repeats, gapMs }) {
  return repeats * ms + (repeats - 1) * gapMs
}

// navigator.vibrate に渡す形。音と同じ区切り。
export function vibrationPattern({ ms, repeats, gapMs }) {
  const out = []
  for (let i = 0; i < repeats; i++) {
    if (i > 0) out.push(gapMs)
    out.push(ms)
  }
  return out
}

const RANK = { red: 3, yellow: 2, white: 1 }

// 知らせ 1 件の音の種類。白は「終わった」（✓）だけ。鳴らさないものは null。
function toneOf(item) {
  if (NEVER_SOUND_KEYS.includes(item.key)) return null
  if (item.tone === 'white') return item.icon === 'done' ? 'white' : null
  return item.tone
}

export function initialBandSound() {
  return { shown: [], silenced: [], goneAt: {}, redAtMs: null, oneShotDone: false, playing: null }
}

// stepBandSound(state, { items, nowMs, ready, pressedEstop }) -> { state, play, nextAtMs }
//   items: stateBandItems の戻り値／ready: いま音を出せる（画面に触れたあと・設定が「出す」）
//   pressedEstop: この端末が画面の非常停止を押している
//   play: 'red' | 'yellow' | 'white' | null（一度に 1 つ）／nextAtMs: 次に赤を繰り返す時刻
export function stepBandSound(state, { items, nowMs, ready = false, pressedEstop = false }) {
  const present = new Map()
  for (const item of items) {
    const tone = toneOf(item)
    if (tone) present.set(item.key, tone)
  }
  // 押した非常停止は、帯から消えるまで黙らせたままにする（解除して確認を待つ間も出ているため）
  const silenced = new Set(state.silenced.filter((k) => present.has(k)))
  if (pressedEstop) for (const k of SELF_PRESS_KEYS) if (present.has(k)) silenced.add(k)

  const goneAt = { ...state.goneAt }
  for (const k of state.shown) if (!present.has(k)) goneAt[k] = nowMs

  const fresh = [...present.keys()].filter((k) => !state.shown.includes(k) && !silenced.has(k))
  const busy = state.playing && nowMs < state.playing.untilMs ? RANK[state.playing.tone] : 0

  const isOneShot = (k) => ONE_SHOT_RED_KEYS.includes(k)
  const oneShotPresent = [...present].some(([k, tone]) =>
    isOneShot(k) && tone === 'red' && !silenced.has(k))
  const oneShotDone = oneShotPresent ? !!state.oneShotDone : false
  // 繰り返す赤（機体の非常停止ボタン以外）が残っている間だけ 10 秒ごとに鳴らす
  const repeatingRed = [...present].some(([k, tone]) =>
    tone === 'red' && !isOneShot(k) && !silenced.has(k))

  let redAtMs = repeatingRed ? state.redAtMs ?? nowMs : null
  // 新しい赤はすぐ鳴らす。赤が鳴っている最中に増えた分は、その音に含める
  if (repeatingRed && fresh.some((k) => present.get(k) === 'red') && busy < RANK.red) redAtMs = nowMs

  const oneShotPending = oneShotPresent && !oneShotDone
  let play = null
  let nextOneShotDone = oneShotDone
  if (ready) {
    const playRepeatingRed = repeatingRed && redAtMs != null && nowMs >= redAtMs
    const playOneShot = oneShotPending && busy < RANK.red
    if (playRepeatingRed || playOneShot) {
      play = 'red'
      if (repeatingRed) redAtMs = nowMs + RED_REPEAT_MS
      if (oneShotPending) nextOneShotDone = true
    } else {
      // 赤が鳴っている最中の 1 回だけの非常停止は、その音に含める
      if (oneShotPending && busy >= RANK.red) nextOneShotDone = true
      // 黄・白は出た時にしか鳴らさない（鳴らせなければ捨てる）
      for (const k of fresh) {
        const tone = present.get(k)
        if (tone === 'red' || RANK[tone] <= busy || (play && RANK[tone] <= RANK[play])) continue
        if (goneAt[k] != null && nowMs - goneAt[k] <= REFLASH_MS) continue
        play = tone
      }
    }
  }

  return {
    play,
    nextAtMs: ready && repeatingRed ? redAtMs : null,
    state: {
      shown: [...present.keys()],
      silenced: [...silenced],
      goneAt,
      redAtMs,
      oneShotDone: nextOneShotDone,
      playing: play ? { tone: play, untilMs: nowMs + toneMs(TONE_SPECS[play]) } : state.playing,
    },
  }
}
