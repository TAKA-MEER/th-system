// ros/useRouteDelete.js — 教示経路の削除（/route/delete。D114・D158）と「元に戻す」（/route/restore）。
//
// 削除の戻りは { success, message }。success は「一覧から消えた」（機体は戻せる所へ移すだけ）。
// 元に戻すは画面が「戻す」と見せていた経路の id を渡し、戻りは { success, id, message }。
//
// TEST_MODE: 呼び出しは window.__thRouteDeleteCalls／__thRouteRestoreCalls に記録し、
// window.__thTestDeleteRoute／__thTestRestoreRoute を返事に使う（値か関数。無ければ success:false）。
import { useCallback } from 'react'
import { useSystemState } from './useSystemState'
import { callRouteService } from './routeServices.js'

const TEST_MODE = typeof window !== 'undefined' && window.__thTestState !== undefined

const TEST_KEYS = {
  ROUTE_DELETE: ['__thRouteDeleteCalls', '__thTestDeleteRoute'],
  ROUTE_RESTORE: ['__thRouteRestoreCalls', '__thTestRestoreRoute'],
}

export function useRouteDelete() {
  const { ros } = useSystemState()

  const call = useCallback((name, id) => {
    if (TEST_MODE) {
      const [calls, stubKey] = TEST_KEYS[name]
      window[calls] = [...(window[calls] ?? []), { id }]
      const stub = window[stubKey]
      return Promise.resolve((typeof stub === 'function' ? stub(id) : stub) ?? { success: false, message: '' })
    }
    return callRouteService(window.ROSLIB, ros, name, id)
  }, [ros])

  return {
    deleteRoute: useCallback((id) => call('ROUTE_DELETE', id), [call]),
    restoreRoute: useCallback((id) => call('ROUTE_RESTORE', id), [call]),
  }
}
