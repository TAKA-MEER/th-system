// ros/routeServices.js — 教示経路のサービスの呼び出し（/route/delete・/route/restore・/route/preview）。
// どれも引数は経路の id だけ。/system/trigger のイベントではないので useTrigger.js の外。
// ROS も React も import しない（node --test で名前・型・引数を縛る）。
import { SERVICES, SRV_TYPES } from './topics.js'

export function callRouteService(ROSLIB, ros, name, id) {
  return new Promise((resolve, reject) => {
    if (!ros || !ROSLIB) {
      reject(new Error('rosbridge is not connected'))
      return
    }
    const svc = new ROSLIB.Service({ ros, name: SERVICES[name], serviceType: SRV_TYPES[name] })
    svc.callService(new ROSLIB.ServiceRequest({ id }), resolve, reject)
  })
}
