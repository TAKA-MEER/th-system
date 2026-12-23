// 経路のサービスを、機体と取り決めた名前・型・引数で呼ぶ（D157・D158）。
// 画面の試験（e2e）は代役で受けるので、本物の呼び出しはここで縛る。
import test from 'node:test'
import assert from 'node:assert/strict'
import { callRouteService } from '../../src/ros/routeServices.js'
import { routeKey } from '../../src/ros/useSelectedRouteMap.js'

function fake(reply) {
  const calls = []
  return {
    calls,
    Service: class { constructor(o) { this.o = o } callService(req, ok, ng) { calls.push([this.o.name, this.o.serviceType, { ...req }]); reply(ok, ng) } },
    ServiceRequest: class { constructor(v) { Object.assign(this, v) } },
  }
}

test('名前・型・引数（id だけ）', async () => {
  const R = fake((ok) => ok({ success: true }))
  for (const n of ['ROUTE_DELETE', 'ROUTE_RESTORE', 'ROUTE_PREVIEW']) {
    assert.deepEqual(await callRouteService(R, {}, n, 'r1'), { success: true })
  }
  assert.deepEqual(R.calls, [
    ['/route/delete', 'th_system_msgs/DeleteRoute', { id: 'r1' }],
    ['/route/restore', 'th_system_msgs/RestoreRoute', { id: 'r1' }],
    ['/route/preview', 'th_system_msgs/GetRoutePreview', { id: 'r1' }],
  ])
})

test('つながっていない・失敗は reject', async () => {
  await assert.rejects(callRouteService(null, null, 'ROUTE_DELETE', 'r1'))
  await assert.rejects(callRouteService(fake((ok, ng) => ng('x')), {}, 'ROUTE_DELETE', 'r1'))
})

test('覚える鍵は id・世代・記録した日時。録り直したら別のもの', () => {
  const r = { id: 'a', generation: 1, recorded_at: { sec: 5, nanosec: 0 } }
  assert.equal(routeKey({ ...r, name: 'x' }), routeKey(r))
  for (const d of [{ id: 'b' }, { generation: 2 }, { recorded_at: { sec: 6, nanosec: 0 } }]) {
    assert.notEqual(routeKey({ ...r, ...d }), routeKey(r))
  }
  assert.equal(routeKey(null), null)
})
