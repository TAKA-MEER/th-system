// ros/useRouteDelete.js — 教示経路の削除（/route/delete。DeleteRoute。D114）の呼び出し。
//
// /system/trigger のイベントではないので useTrigger.js の外（useOnsiteService.js と同じ）。
// 戻りは { success, message }。画面は二段階（ArmedButton）で送る。
//
// TEST_MODE: 同 contract — 调用は window.__thRouteDeleteCalls に記録し、
// window.__thTestDeleteRoute を stub に読む（無ければ success:false）。
// 記録することで e2e が「2 回押して初めて呼ばれる・1 回では呼ばれない」を縛れる。
import { useCallback } from 'react'
import { useSystemState } from './useSystemState'
import { SERVICES, SRV_TYPES } from './topics'

const TEST_MODE = typeof window !== 'undefined' && window.__thTestState !== undefined

export function useRouteDelete() {
  const { ros } = useSystemState()

  const deleteRoute = useCallback((routeId) => {
    if (TEST_MODE) {
      window.__thRouteDeleteCalls = window.__thRouteDeleteCalls ?? []
      window.__thRouteDeleteCalls.push({ id: routeId })
      const stub = window.__thTestDeleteRoute
      // 関数スタブ（1 回目だけ断る等）も受け付ける。
      return Promise.resolve(
        (typeof stub === 'function' ? stub(routeId) : stub)
        ?? { success: false, message: '' })
    }
    return new Promise((resolve, reject) => {
      const ROSLIB = window.ROSLIB
      if (!ros || !ROSLIB) {
        reject(new Error('rosbridge is not connected'))
        return
      }
      const svc = new ROSLIB.Service({
        ros,
        name: SERVICES.ROUTE_DELETE,
        serviceType: SRV_TYPES.ROUTE_DELETE,
      })
      svc.callService(
        new ROSLIB.ServiceRequest({ id: routeId }), resolve, reject)
    })
  }, [ros])

  return { deleteRoute }
}
