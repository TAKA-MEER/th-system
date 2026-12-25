// 地図の 3D 表示の触れる見本（検討用。製品の画面ではない）。材料は data.json（sim で実際に作った 3D 地図）。
// 作り方: README.md
import * as THREE from 'three'
import { muteColors } from '../../../th_ws/web_ui/src/parts/mapCamColor.js'
import D from './data.json'

const VOXEL = 0.05
const WALL_H = 0.8 // 仮（LiDAR の地図は高さを持たない）
const SMALL_H = 0.25 // 仮（小さい点の集まり。机の脚など）
const $ = (id) => document.getElementById(id)
const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
const S = { coarse: true, view: '3d', color: true, walls: true, front: true, cut: 1.2, az: -0.6, el: 0.85, cx: 0, cy: 0, ppm: 60 }

const renderer = new THREE.WebGLRenderer({ canvas: $('gl'), antialias: true })
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
const scene = new THREE.Scene()
scene.background = new THREE.Color('#dde2e8')
scene.add(new THREE.HemisphereLight('#ffffff', '#b8bec8', 2.1))
const sun = new THREE.DirectionalLight('#ffffff', 1.5)
sun.position.set(-3, -5, 8)
scene.add(sun)
const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, -100, 100)
cam.up.set(0, 0, 1)

// ── 床（LiDAR の地図の空き・未探索）と、カメラの色 ──
const m = D.map
const grid = new Int8Array(bytes(m.data).buffer)
function plane(canvas, x, y, w, h, z) {
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.magFilter = THREE.NearestFilter
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, transparent: true }))
  mesh.position.set(x + w / 2, y + h / 2, z)
  scene.add(mesh)
  return mesh
}
{
  const c = Object.assign(document.createElement('canvas'), { width: m.w, height: m.h })
  const img = new ImageData(m.w, m.h)
  for (let i = 0; i < grid.length; i += 1) {
    const j = ((m.h - 1 - Math.floor(i / m.w)) * m.w + (i % m.w)) * 4
    img.data.set(grid[i] < 0 ? [0, 0, 0, 0] : [255, 255, 255, 255], j)
  }
  c.getContext('2d').putImageData(img, 0, 0)
  plane(c, m.x, m.y, m.w * m.res, m.h * m.res, 0)
}
let floorColor = null
const pic = new Image()
pic.onload = () => {
  const c = Object.assign(document.createElement('canvas'), { width: D.pic.w, height: D.pic.h })
  const g = c.getContext('2d')
  g.drawImage(pic, 0, 0)
  const px = g.getImageData(0, 0, c.width, c.height)
  muteColors(px.data)
  g.putImageData(px, 0, 0)
  floorColor = plane(c, D.pic.x, D.pic.y, D.pic.w * D.pic.res, D.pic.h * D.pic.res, 0.003)
  draw()
}
pic.src = `data:image/png;base64,${D.pic.png}`

// ── LiDAR の壁（高さは仮）。20 マス未満の集まりは低い箱 ──
const occ = (x, y) => x >= 0 && y >= 0 && x < m.w && y < m.h && grid[y * m.w + x] > 50
const small = new Uint8Array(grid.length)
{
  const seen = new Uint8Array(grid.length)
  for (let i = 0; i < grid.length; i += 1) {
    if (seen[i] || grid[i] <= 50) continue
    const part = [i]
    seen[i] = 1
    for (let k = 0; k < part.length; k += 1) {
      const x = part[k] % m.w
      const y = Math.floor(part[k] / m.w)
      for (let dy = -1; dy < 2; dy += 1) for (let dx = -1; dx < 2; dx += 1) {
        const n = (y + dy) * m.w + x + dx
        if (occ(x + dx, y + dy) && !seen[n]) { seen[n] = 1; part.push(n) }
      }
    }
    if (part.length < 20) for (const p of part) small[p] = 1
  }
}
function walls(flat) {
  const pos = []
  const nor = []
  const quad = (a, b, c, d, n) => { pos.push(...a, ...b, ...c, ...a, ...c, ...d); for (let i = 0; i < 6; i += 1) nor.push(...n) }
  for (let y = 0; y < m.h; y += 1) for (let x = 0; x < m.w; x += 1) {
    if (!occ(x, y)) continue
    const h = flat ? 0.01 : (small[y * m.w + x] ? SMALL_H : WALL_H)
    const [x0, y0] = [m.x + x * m.res, m.y + y * m.res]
    const [x1, y1] = [x0 + m.res, y0 + m.res]
    quad([x0, y0, h], [x1, y0, h], [x1, y1, h], [x0, y1, h], [0, 0, 1])
    if (flat) continue
    if (!occ(x, y - 1)) quad([x0, y0, 0], [x1, y0, 0], [x1, y0, h], [x0, y0, h], [0, -1, 0])
    if (!occ(x, y + 1)) quad([x1, y1, 0], [x0, y1, 0], [x0, y1, h], [x1, y1, h], [0, 1, 0])
    if (!occ(x - 1, y)) quad([x0, y1, 0], [x0, y0, 0], [x0, y0, h], [x0, y1, h], [-1, 0, 0])
    if (!occ(x + 1, y)) quad([x1, y0, 0], [x1, y1, 0], [x1, y1, h], [x1, y0, h], [1, 0, 0])
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3))
  return g
}
const wall3d = new THREE.Mesh(walls(false), new THREE.MeshLambertMaterial({ color: '#8d939c', transparent: true, opacity: 0.45, depthWrite: false }))
const wall2d = new THREE.Mesh(walls(true), new THREE.MeshBasicMaterial({ color: '#808080' }))
scene.add(wall3d, wall2d)

// ── カメラが見た物。5 cm の箱（高さは本物）。低い順に並べ、上限より上は個数で切る ──
const P = D.points
const C = bytes(D.colors)
// 部屋の外側を向く壁の箱は、その向きを持たせておき、視点の側に来たら低くする（奥の物を隠さないため）。
// 外側＝0.5 m 先が空きでない向き。周りがほぼ空きの物（机など）は向きを持たない
const eye = { value: new THREE.Vector2() }
const freeAt = (x, y) => {
  const [i, j] = [Math.floor((x - m.x) / m.res), Math.floor((y - m.y) / m.res)]
  return i >= 0 && j >= 0 && i < m.w && j < m.h && grid[j * m.w + i] === 0
}
function outward(x, y) {
  let [ox, oy, n] = [0, 0, 0]
  for (let k = 0; k < 16; k += 1) {
    const [c, s] = [Math.cos(k * Math.PI / 8), Math.sin(k * Math.PI / 8)]
    if (!freeAt(x + 0.5 * c, y + 0.5 * s)) { ox += c; oy += s; n += 1 }
  }
  const d = Math.hypot(ox, oy)
  return n >= 6 && d > 2 ? [ox / d, oy / d] : [0, 0]
}
// 外から見える面だけを 1 つの形にまとめる（箱どうしが接する面と底は描かない）。高さの上限を変えたら作り直す
const N = P.length / 3
const key = (x, y, z) => (x + 512) * 1048576 + (y + 512) * 1024 + z + 512
const at = new Map()
const outs = new Float32Array(N * 2)
const cols = new Float32Array(N * 3)
for (let i = 0; i < N; i += 1) {
  at.set(key(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]), i)
  if (P[i * 3 + 2] >= 3) outs.set(outward((P[i * 3] + 0.5) * VOXEL, (P[i * 3 + 1] + 0.5) * VOXEL), i * 2)
  // 状態の色（緑・黄）と紛れないよう、鮮やかさを半分にする
  const [r, g, b] = [C[i * 3], C[i * 3 + 1], C[i * 3 + 2]]
  const l = 0.299 * r + 0.587 * g + 0.114 * b
  const f = (v) => (40 + 0.84 * (l + 0.55 * (v - l))) / 255
  const c = new THREE.Color().setRGB(f(r), f(g), f(b), THREE.SRGBColorSpace)
  cols.set([c.r, c.g, c.b], i * 3)
}
const FACES = [
  [0, 0, 1, [0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1]], [0, -1, 0, [0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1]], [0, 1, 0, [1, 1, 0, 0, 1, 0, 0, 1, 1, 1, 1, 1]],
  [-1, 0, 0, [0, 1, 0, 0, 0, 0, 0, 0, 1, 0, 1, 1]], [1, 0, 0, [1, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1]],
]
function skin(cut) {
  const top = Math.round(cut / VOXEL) // この段より上は描かない
  const [pos, nor, col, out, idx] = [[], [], [], [], []]
  for (let i = 0; i < N; i += 1) {
    const [x, y, z] = [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]
    if (z >= top) continue
    for (const [dx, dy, dz, q] of FACES) {
      const n = at.get(key(x + dx, y + dy, z + dz))
      // 隣も同じように消える・残るときだけ、間の面を省く
      if (n !== undefined && z + dz < top && outs[n * 2] === outs[i * 2] && outs[n * 2 + 1] === outs[i * 2 + 1]) continue
      const v = pos.length / 3
      for (let k = 0; k < 12; k += 3) {
        pos.push((x + q[k]) * VOXEL, (y + q[k + 1]) * VOXEL, (z + q[k + 2]) * VOXEL)
        nor.push(dx, dy, dz)
        col.push(cols[i * 3], cols[i * 3 + 1], cols[i * 3 + 2])
        out.push(outs[i * 2], outs[i * 2 + 1])
      }
      idx.push(v, v + 1, v + 2, v, v + 2, v + 3)
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3))
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
  g.setAttribute('outw', new THREE.Float32BufferAttribute(out, 2))
  g.setIndex(idx)
  return g
}
const boxes = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshLambertMaterial({ vertexColors: true }))
boxes.frustumCulled = false
boxes.material.onBeforeCompile = (sh) => {
  sh.uniforms.eye = eye
  sh.vertexShader = `attribute vec2 outw;\nuniform vec2 eye;\n${sh.vertexShader}`.replace('#include <begin_vertex>',
    `#include <begin_vertex>
    if (dot(outw, eye) > 0.25) transformed *= 0.0;`)
}
scene.add(boxes)
let skinned = 0

// ── 経路（見本では sim で通った跡）・機体 ──
function ribbon(pts, w, z) {
  const pos = []
  for (let i = 1; i < pts.length; i += 1) {
    const [a, b] = [pts[i - 1], pts[i]]
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
    const [nx, ny] = [-(b[1] - a[1]) / d * w / 2, (b[0] - a[0]) / d * w / 2]
    const q = [[a[0] + nx, a[1] + ny, z], [a[0] - nx, a[1] - ny, z], [b[0] - nx, b[1] - ny, z], [b[0] + nx, b[1] + ny, z]]
    pos.push(...q[0], ...q[1], ...q[2], ...q[0], ...q[2], ...q[3])
  }
  return new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
}
const trail = D.trail.filter((p, i, a) => i === 0 || Math.hypot(p[0] - a[i - 1][0], p[1] - a[i - 1][1]) > 0.02)
const go = { color: '#4caf50', side: THREE.DoubleSide }
scene.add(new THREE.Mesh(ribbon(trail, 0.07, 0.02), new THREE.MeshBasicMaterial(go)))
// 物の陰になった所も薄く見せる
const behind = new THREE.Mesh(ribbon(trail, 0.07, 0.02), new THREE.MeshBasicMaterial({ ...go, transparent: true, opacity: 0.35, depthTest: false }))
behind.renderOrder = 5
scene.add(behind)

const robot = new THREE.Group()
{
  const h = 0.6
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.55, h), new THREE.MeshLambertMaterial({ color: '#1f7a35' }))
  body.position.z = h / 2
  body.add(new THREE.LineSegments(new THREE.EdgesGeometry(body.geometry), new THREE.LineBasicMaterial({ color: '#ffffff' })))
  const tri = new THREE.Mesh(new THREE.ShapeGeometry(new THREE.Shape([[0.2, 0], [-0.17, 0.17], [-0.08, 0], [-0.17, -0.17]].map((p) => new THREE.Vector2(...p)))),
    new THREE.MeshBasicMaterial({ color: '#ffffff' }))
  tri.position.z = h + 0.01
  robot.add(body, tri)
  robot.position.set(D.robot[0], D.robot[1], 0)
  robot.rotation.z = D.robot[2]
  scene.add(robot)
}

// ── ピンと物の名前（正立のまま。文字は DOM） ──
const pole = new THREE.LineBasicMaterial({ color: '#1a1a1a' })
const LABELS = D.labels ?? [
  { x: -4.2, y: -2.8, z: 0.7, t: '待機場所', pin: '⌂' }, { x: 0.6, y: 3.2, z: 0.7, t: '盤 1', pin: '1' }, { x: 3.4, y: 0.2, z: 0.7, t: '盤 2', pin: '2' },
  { x: 0, y: -1.5, z: 0.85, t: '机（天板 0.70 m）' }, { x: 2.5, y: -3.4, z: 1.0, t: '張り出し 0.90 m' }, { x: -1.5, y: 0.5, z: 0.3, t: '低い箱 0.18 m' },
]
const poles = new THREE.Group()
for (const l of LABELS) {
  l.el = Object.assign(document.createElement('div'), { className: l.pin ? 'pin' : 'note' })
  l.el.innerHTML = l.pin ? `<b>${l.pin}</b><span>${l.t}</span>` : l.t
  $('labels').append(l.el)
  if (l.pin) poles.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(l.x, l.y, 0), new THREE.Vector3(l.x, l.y, l.z)]), pole))
}
scene.add(poles)

// ── 描画（動いたときだけ） ──
let asked = false
let size = [0, 0]
let moving = false // 動かしている間は粗く描き、止まって 0.2 秒たったら細かく描き直す
let settle = 0
function move() {
  moving = true
  clearTimeout(settle)
  settle = setTimeout(() => { moving = false; draw() }, 200)
  draw()
}
const times = []
function draw() {
  if (asked) return
  asked = true
  requestAnimationFrame(render)
}
function render(now) {
  asked = false
  const flat = S.view === '2d'
  const [w, h] = [$('wrap').clientWidth, $('wrap').clientHeight]
  const ratio = Math.min(window.devicePixelRatio, moving && S.coarse ? 1 : 2)
  if (ratio !== renderer.getPixelRatio()) { renderer.setPixelRatio(ratio); size = [0, 0] }
  if (size[0] !== w || size[1] !== h) { size = [w, h]; renderer.setSize(w, h, false) } // 変えるたびに絵が消えるので、変わったときだけ
  Object.assign(cam, { left: -w / 2 / S.ppm, right: w / 2 / S.ppm, top: h / 2 / S.ppm, bottom: -h / 2 / S.ppm })
  const el = flat ? Math.PI / 2 - 1e-4 : S.el
  const az = flat ? 0 : S.az
  cam.position.set(S.cx + 20 * Math.cos(el) * Math.sin(az), S.cy - 20 * Math.cos(el) * Math.cos(az), 20 * Math.sin(el))
  eye.value.set(S.front ? Math.sin(az) : 0, S.front ? -Math.cos(az) : 0)
  cam.lookAt(S.cx, S.cy, 0)
  cam.updateProjectionMatrix()
  cam.updateMatrixWorld()
  wall3d.visible = !flat && S.walls
  wall2d.visible = flat
  boxes.visible = !flat
  poles.visible = !flat
  if (floorColor) floorColor.visible = S.color
  if (skinned !== S.cut) { boxes.geometry.dispose(); boxes.geometry = skin(S.cut); skinned = S.cut }
  renderer.render(scene, cam)
  for (const l of LABELS) {
    const v = new THREE.Vector3(l.x, l.y, flat ? 0 : l.z).project(cam)
    l.el.style.transform = `translate(-50%,-50%) translate(${(v.x + 1) * w / 2}px,${(1 - v.y) * h / 2}px)`
    l.el.style.display = l.pin || (!flat && S.notes) ? '' : 'none'
  }
  // 続けて動いている間だけ数える（0.15 秒より長く空いたら、止まっていたと見て数え直す）
  if (!moving || now - times.at(-1) > 150) times.length = 0
  times.push(now)
  while (now - times[0] > 1000) times.shift()
  if (times.length > 10) {
    let worst = 0
    for (let i = 1; i < times.length; i += 1) worst = Math.max(worst, times[i] - times[i - 1])
    $('fps').textContent = `描画 毎秒 ${Math.round((times.length - 1) * 1000 / (now - times[0]))} 枚（最も遅い 1 枚 ${Math.round(worst)} ミリ秒）`
  }
}

// ── 指・マウス: 1 本＝回す（平面では動かす）、2 本＝動かす・拡大、右ドラッグ＝動かす、ホイール＝拡大 ──
const ptr = new Map()
function pan(dx, dy) {
  const flat = S.view === '2d'
  const az = flat ? 0 : S.az
  const ky = flat ? 1 : Math.sin(S.el)
  const [u, v] = [-dx / S.ppm, dy / S.ppm / ky]
  S.cx += u * Math.cos(az) - v * Math.sin(az)
  S.cy += u * Math.sin(az) + v * Math.cos(az)
}
const zoom = (k) => { S.ppm = Math.min(400, Math.max(20, S.ppm * k)) }
const el = $('gl')
el.addEventListener('contextmenu', (e) => e.preventDefault())
el.addEventListener('pointerdown', (e) => { el.setPointerCapture(e.pointerId); ptr.set(e.pointerId, [e.clientX, e.clientY]) })
for (const t of ['pointerup', 'pointercancel']) el.addEventListener(t, (e) => ptr.delete(e.pointerId))
el.addEventListener('pointermove', (e) => {
  const p = ptr.get(e.pointerId)
  if (!p) return
  const [dx, dy] = [e.clientX - p[0], e.clientY - p[1]]
  if (ptr.size === 2) {
    const o = [...ptr].find(([id]) => id !== e.pointerId)[1]
    zoom(Math.hypot(e.clientX - o[0], e.clientY - o[1]) / Math.max(1, Math.hypot(p[0] - o[0], p[1] - o[1])))
    pan(dx / 2, dy / 2)
  } else if (S.view === '2d' || e.buttons === 2 || e.shiftKey) pan(dx, dy)
  else {
    S.az -= dx * 0.008
    S.el = Math.min(1.5, Math.max(0.35, S.el + dy * 0.006))
  }
  ptr.set(e.pointerId, [e.clientX, e.clientY])
  move()
})
el.addEventListener('wheel', (e) => { e.preventDefault(); zoom(e.deltaY < 0 ? 1.12 : 1 / 1.12); move() }, { passive: false })

// ── 切り替え ──
function reset() {
  Object.assign(S, { az: -0.6, el: 0.85, cx: m.x + m.w * m.res / 2, cy: m.y + m.h * m.res / 2 })
  // 3D は回しても切れない大きさ（対角線）ではなく、いまの向きで収まる大きさにする
  const [W, H] = [m.w * m.res, m.h * m.res]
  const [c, s] = S.view === '2d' ? [1, 0] : [Math.abs(Math.cos(S.az)), Math.abs(Math.sin(S.az))]
  const tall = S.view === '2d' ? H : (W * s + H * c) * Math.sin(S.el) + 2 * S.cut * Math.cos(S.el)
  S.ppm = Math.min($('wrap').clientWidth / (W * c + H * s) / 1.08, $('wrap').clientHeight / tall / 1.06)
}
function sync() {
  for (const b of document.querySelectorAll('[data-view]')) b.setAttribute('aria-pressed', b.dataset.view === S.view)
  for (const k of ['color', 'walls', 'front', 'notes', 'coarse']) $(k).setAttribute('aria-pressed', !!S[k])
  for (const e of document.querySelectorAll('.only3d')) e.style.visibility = S.view === '3d' ? '' : 'hidden'
  $('cut').value = S.cut
  $('cutv').textContent = S.cut >= TOP ? '上限なし' : `${S.cut.toFixed(1)} m`
  draw()
}
S.notes = true
const TOP = Math.ceil((P.reduce((a, v, i) => (i % 3 === 2 && v > a ? v : a), 0) + 1) * VOXEL * 10) / 10 // 地図のいちばん高い所
$('cut').max = TOP
if (D.cut === 'all') S.cut = TOP
for (const b of document.querySelectorAll('[data-view]')) b.onclick = () => { S.view = b.dataset.view; reset(); sync() }
for (const k of ['color', 'walls', 'front', 'notes', 'coarse']) $(k).onclick = () => { S[k] = !S[k]; sync() }
$('cut').oninput = (e) => { S.cut = Number(e.target.value); sync() }
$('fit').onclick = () => { reset(); draw() }
$('spin').onclick = () => { // 1 周まわして、なめらかさを見る
  const [t0, a0] = [performance.now(), S.az]
  const step = () => {
    const k = Math.min(1, (performance.now() - t0) / 8000)
    S.az = a0 + k * 2 * Math.PI
    move()
    if (k < 1 && S.view === '3d') requestAnimationFrame(step)
  }
  step()
}
new ResizeObserver(draw).observe($('wrap'))
window.__view = (o) => { Object.assign(S, o); sync() }
reset()
sync()
