// ros/usePinRegistrarParams.js — 地図での登録（D152・D153）の判定に使う値を、
// 機体の pin_registrar から読む。画面に固定値を持たない。読めていない項目は null で、
// 読み直しを続ける。読めたあとも、制御系の起動し直しに追従するよう読み直す
// （ros/useStopDistance.js と同じ作り）。
import { useEffect, useState } from 'react'
import { useTunableParams } from './useTunableParams.js'
import { PIN_PARAM_NAMES, mergePinParams, pinParamsComplete } from './pinRegistrarParams.js'

export const RETRY_MS = 2000
export const REFRESH_MS = 10000

export function usePinRegistrarParams(ros, enabled = true) {
  const { getTunableParams } = useTunableParams(ros)
  const [params, setParams] = useState(() => mergePinParams(null, null))
  useEffect(() => {
    if (!enabled) return undefined
    let alive = true
    let timer = null
    const read = () => {
      getTunableParams('pin_registrar', Object.values(PIN_PARAM_NAMES))
        .catch(() => null)
        .then((values) => {
          if (!alive) return
          setParams((prev) => mergePinParams(prev, values))
          timer = setTimeout(read, pinParamsComplete(values) ? REFRESH_MS : RETRY_MS)
        })
    }
    read()
    return () => { alive = false; clearTimeout(timer) }
  }, [getTunableParams, enabled])
  return params
}
