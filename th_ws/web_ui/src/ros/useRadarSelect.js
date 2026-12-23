// ros/useRadarSelect.js — レーダー（S-10・S-12）の人を押して対象を選ぶ。
import { useRef } from 'react'
import { useSelectionWatch } from './useSelectionWatch.js'
import { PERSON_FAILED, PERSON_OTHER } from '../i18n/screens.js'

const selectedOf = (m) => (m?.is_lost ? -1 : m?.selected_index ?? -1)

// targets は usePersonTargets()。返り値 { select(index, point), alert }。
// point は押した候補の座標（base_link）、alert は選べなかったときの文か null。
export function useRadarSelect({ targets, selectable, sendTrigger }) {
  const latest = useRef(targets)
  latest.current = targets
  const watch = useSelectionWatch(() => ({
    msg: latest.current, points: latest.current?.candidates ?? [], selected: selectedOf(latest.current),
  }), selectable)

  async function select(index, point) {
    const mine = watch.stop()
    const prev = latest.current?.candidates?.[selectedOf(latest.current)] ?? null
    let res = null
    try {
      res = await sendTrigger('ui.select_target', { index, x: point.x, y: point.y })
    } catch { /* 送れなかった */ }
    if (res?.accepted) watch.start(mine, point, prev)
  }

  const alert = watch.verdict === 'failed' ? PERSON_FAILED : watch.verdict === 'other' ? PERSON_OTHER : null
  return { select, alert }
}
