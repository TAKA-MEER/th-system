// shell/useBandSave.js — 帯に出す「教示の保存」（保存しています／保存しました）。
// 名前と長さは /route/status が持っている値だけを使う。保存すると記録を閉じて長さが
// 0 に戻るので、記録中に届いた値を覚えておく。
import { useRef, useState, useEffect } from 'react'
import { useRouteStatus } from '../ros/useRouteStatus.js'
import { routeDisplayName } from '../parts/routeDisplayName.js'

const TEACH_MODES = ['TEACH_MANUAL', 'TEACH_FOLLOW']

export function useBandSave(ros, mode, stateName) {
  const status = useRouteStatus(ros)
  const teach = TEACH_MODES.includes(mode)
  const recordRef = useRef({ name: '', meters: 0 })
  // 教示を出た・録り直しの選択に戻ったら、前の記録の値は使わない
  if (!teach || stateName === 'ROUTE_SEL') recordRef.current = { name: '', meters: 0 }
  else if (status) {
    const rec = recordRef.current
    const current = status.current
    if (current?.id || current?.name) rec.name = routeDisplayName(current)
    if (status.recorded_m > 0) rec.meters = status.recorded_m
  }

  const saving = teach && (stateName === 'SAVING' || stateName === 'SAVING_EXIT')
  const saved = teach && stateName === 'SAVED' && status?.saved === true
  const [savedAtMs, setSavedAtMs] = useState(null)
  useEffect(() => { setSavedAtMs(saved ? Date.now() : null) }, [saved])

  if (saving) return { phase: 'saving', ...recordRef.current }
  if (saved && savedAtMs != null) return { phase: 'saved', ...recordRef.current, savedAtMs }
  return null
}
