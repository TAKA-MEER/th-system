// app.js の配線の試験。DOM・three・WebSocket を代役にして本物の app.js を動かす。
// pure.js だけの試験では、app.js の変数の書き間違いや受け渡しの漏れを見つけられない。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as pure from '../web/pure.js'
import * as report from '../web/report.js'

const source = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8')
  .replace(/^import .*$/gm, '')

class Vec {
  constructor(x = 0, y = 0, z = 0) { this.set(x, y, z) }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this }
  copy(v) { return this.set(v.x, v.y, v.z) }
  sub(v) { return this.set(this.x - v.x, this.y - v.y, this.z - v.z) }
  lerp(v) { return this.copy(v) }
  length() { return Math.hypot(this.x, this.y, this.z) }
  normalize() { return this }
  toArray() { return [this.x, this.y, this.z] }
}
class Obj {
  constructor(...args) {
    this.args = args; this.children = []; this.userData = {}; this.visible = true
    this.position = new Vec(); this.rotation = new Vec()
    this.geometry = args[0]
  }
  add(...o) { this.children.push(...o) }
  remove() {}
  traverse(fn) { fn(this); this.children.forEach((c) => c.traverse(fn)) }
  lookAt() {}
  updateProjectionMatrix() {}
}
class Geometry {
  constructor() { this.attrs = {}; this.range = [0, 0] }
  setAttribute(n, a) { this.attrs[n] = a }
  getAttribute(n) { return this.attrs[n] }
  setDrawRange(a, b) { this.range = [a, b] }
  dispose() {}
}

async function startApp({ config = {}, confirm = true } = {}) {
  const elements = new Map()
  const element = (id) => {
    if (!elements.has(id)) {
      const listeners = {}
      elements.set(id, {
        id, listeners, hidden: false, textContent: '', value: '', checked: id === 'showDepth',
        style: {}, dataset: {}, clientWidth: 800, clientHeight: 600,
        classList: { toggle() {} },
        appendChild() {},
        addEventListener(type, fn) { listeners[type] = fn },
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
      })
    }
    return elements.get(id)
  }
  const objects = []
  const track = (Base) => class extends Base {
    constructor(...a) { super(...a); objects.push(this) }
  }
  const clock = { now: 1000 }
  const state = { renders: 0, reloads: 0, sent: [], intervals: [], frame: null, ws: null }
  const THREE = {
    WebGLRenderer: class {
      constructor() { this.domElement = element('canvas') }
      setPixelRatio() {} setSize() {}
      render() { state.renders += 1 }
    },
    Scene: Obj, Group: track(Obj), Mesh: track(Obj), Points: track(Obj), Line: Obj,
    GridHelper: Obj, HemisphereLight: Obj, DirectionalLight: Obj, PerspectiveCamera: Obj,
    Color: class {}, Vector3: Vec, Vector2: Vec,
    Raycaster: class { set() {} setFromCamera() {} intersectObjects() { return [] } },
    BufferGeometry: Geometry, BoxGeometry: Geometry, CylinderGeometry: Geometry,
    SphereGeometry: Geometry, PlaneGeometry: Geometry, RingGeometry: Geometry,
    BufferAttribute: class {
      constructor(array) { this.array = array }
      setXYZ(i, x, y, z) { this.array.set([x, y, z], i * 3) }
    },
    MeshLambertMaterial: class { constructor(o) { this.o = o } },
    MeshBasicMaterial: class {}, LineBasicMaterial: class {},
    PointsMaterial: class { constructor(o) { this.o = o } },
  }
  class WebSocket {
    static OPEN = 1
    constructor() { this.readyState = 1; state.ws = this }
    send(text) { state.sent.push(JSON.parse(text)) }
  }
  const env = {
    THREE, GLTFLoader: class {}, pure, report, WebSocket,
    document: { getElementById: element, querySelectorAll: () => [], body: { clientWidth: 1600 } },
    location: { hostname: 'localhost', reload() { state.reloads += 1 } },
    window: { devicePixelRatio: 1, addEventListener() {}, open() {}, confirm: () => confirm },
    performance: { now: () => clock.now },
    requestAnimationFrame: (fn) => { state.frame = fn },
    setInterval: (fn) => { state.intervals.push(fn) },
    setTimeout: () => 0, clearTimeout() {},
    ResizeObserver: class { observe() {} },
    fetch: async (url) => (url === './config.json'
      ? { ok: true, json: async () => ({ bounds: [-5, 5, -5, 5], ...config }) }
      : { ok: false }),
  }
  new Function(...Object.keys(env), `"use strict";${source}`)(...Object.values(env))
  await new Promise((resolve) => { setImmediate(resolve) })
  return {
    state, element, clock, objects,
    receive: (msg) => state.ws.onmessage({ data: JSON.stringify(msg) }),
    tick: (ms) => { clock.now += ms; state.intervals.forEach((fn) => fn()); state.frame() },
  }
}

const pose = (boxes = []) => ({
  type: 'pose', t: 1, robot: [0, 0, 0], person: [2, 2, 0], boxes, cmd: [0, 0], vel: [0, 0],
})
const status = (depth_mode, mode = 'IDLE') => ({ type: 'status', mode, state: '', rtf: 1, depth_mode })

test('カメラの点数を出し、描画が続き、2 秒来なければ途絶にして点を消す', async () => {
  const app = await startApp({ config: { depth_mode: 'on', depth_available: true } })
  app.receive(pose())
  app.receive({ type: 'depth', t: 1, p: [[1, 2, 0.7], [1, 2, 0.1]] })
  app.receive(status('on'))
  const before = app.state.renders
  app.tick(50)
  assert.ok(app.state.renders > before)
  assert.equal(app.element('statusDepth').hidden, false)
  assert.equal(app.element('statusDepth').textContent, 'カメラ: 障害物 2 点')
  const points = app.objects.find((o) => o.args[1]?.o?.color === '#ff8c00')
  assert.equal(points.visible, true)
  assert.deepEqual(points.geometry.range, [0, 2])
  app.tick(2500)
  assert.equal(app.element('statusDepth').textContent, 'カメラ: 途絶')
  assert.deepEqual(points.geometry.range, [0, 0])
})

test('置いた箱・低い箱・机を、それぞれの位置と高さに出す', async () => {
  const app = await startApp()
  app.receive(pose([['sim_box_1', 1, 2], ['sim_low_2', 3, 1], ['sim_desk_1', -2, 1]]))
  app.tick(100)
  const shown = (id) => app.objects.find(
    (o) => o.userData.boxId === id && o.userData.placeZ !== undefined)
  for (const [id, x, y, z] of [['sim_box_1', 1, 2, 0.3], ['sim_low_2', 3, 1, 0.09], ['sim_desk_1', -2, 1, 0]]) {
    const obj = shown(id)
    assert.equal(obj.visible, true, id)
    assert.deepEqual(obj.position.toArray(), pure.worldToThree([x, y, z]), id)
  }
  assert.equal(shown('sim_low_1').visible, false)
})

test('カメラの選択は、確認のあと依頼を 1 回送り、新しい値で上がったら読み直す', async () => {
  const app = await startApp({ config: { depth_mode: 'off', depth_available: true } })
  const select = app.element('depthModeSelect')
  select.value = 'on'
  select.listeners.change()
  assert.deepEqual(app.state.sent, [{ type: 'depth_mode', mode: 'on' }])
  assert.equal(app.element('restartBanner').hidden, false)
  assert.equal(select.disabled, true)
  app.receive(status('off'))
  app.tick(1000)
  assert.equal(app.state.reloads, 0)
  app.receive(status('on', ''))
  assert.equal(app.state.reloads, 0)
  app.receive(status('on'))
  assert.equal(app.state.reloads, 1)
})

test('確認を断ったら何も送らず元の選択へ戻す', async () => {
  const app = await startApp({ config: { depth_mode: 'off' }, confirm: false })
  const select = app.element('depthModeSelect')
  select.value = 'avoid'
  select.listeners.change()
  assert.deepEqual(app.state.sent, [])
  assert.equal(select.value, 'off')
})

test('使えない像では選べず、カメラなしでは点数と点の札を出さない', async () => {
  const app = await startApp({ config: { depth_mode: 'off', depth_available: false } })
  assert.equal(app.element('depthModeSelect').disabled, true)
  assert.equal(app.element('depthPointsLabel').hidden, true)
  assert.equal(app.element('statusDepth').hidden, true)
})
