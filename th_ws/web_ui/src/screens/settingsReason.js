// screens/settingsReason.js — S-50 の「変えた理由」の選択肢と送る文
// （Spec-webui.md §3.15、2026-12-29 D164）。React 非依存（node --test から読める）。
//
// 機体側の params_audit は空の理由を断る（PT-4）。選んでいないときも
// 「選択なし」を送り、空の文字は送らない（「ほか」で文字が空なら「ほか」）。

export const OTHER_CHOICE = 'ほか'
export const NO_CHOICE_REASON = '選択なし'

// 区分ごとの選択肢。key は画面の data-testid 用、label はそのまま送る理由。
export const SETTINGS_REASON_CHOICES = {
  run: [
    { key: 'slow', label: '遅すぎた' },
    { key: 'fast', label: '速すぎた' },
    { key: 'fit', label: '現場に合わせた' },
    { key: 'testing', label: '試している' },
    { key: 'reverted', label: '元に戻した' },
    { key: 'other', label: OTHER_CHOICE },
  ],
  link: [
    { key: 'addr', label: 'アドレスが変わった' },
    { key: 'device', label: '機器を替えた' },
    { key: 'testing', label: '試している' },
    { key: 'other', label: OTHER_CHOICE },
  ],
}

// 未選択の状態。保存が済んだらこれに戻す。
export const EMPTY_SETTINGS_REASON = Object.freeze({ choice: null, other: '' })

// 1 回押すと選ばれ、同じものをもう一度押すと外れる。別のものを押すと
// 選び直し（「ほか」の文字は消す）。
export function toggleSettingsReason(state, choice) {
  if (state?.choice === choice) return EMPTY_SETTINGS_REASON
  return { choice, other: '' }
}

// 機体へ送る理由の文。
export function buildSettingsReason(state) {
  const choice = state?.choice
  if (!choice) return NO_CHOICE_REASON
  if (choice !== OTHER_CHOICE) return choice
  const text = String(state?.other ?? '').trim()
  return text ? `${OTHER_CHOICE}: ${text}` : OTHER_CHOICE
}
