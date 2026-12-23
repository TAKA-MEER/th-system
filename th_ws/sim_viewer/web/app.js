// app.js — 3D ビューア本体。左に 3D、右に WebUI（iframe）。
// 補間・座標変換・画面の状態は pure.js（DOM なし・node --test 対象）に分けてある。
// three.js は 0.170.0 を vendor/ に同梱（CDN は使わない。LICENSE 同梱）。
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import * as pure from './pure.js'
import * as report from './report.js'

const $ = (id) => document.getElementById(id)
const viewerPane = $('viewerPane')
const uiPane = $('uiPane')
const divider = $('divider')
const canvasWrap = $('canvasWrap')
const staleBanner = $('staleBanner')
const noticeBanner = $('noticeBanner')
const statusMode = $('statusMode')
const statusCmd = $('statusCmd')
const statusVel = $('statusVel')
const statusRtf = $('statusRtf')

const host = location.hostname || 'localhost'
$('webuiFrame').src = `http://${host}:5173/`
$('webuiLink').href = `http://${host}:5173/`

let bounds = [-10, 10, -10, 10]
let viewMode = 'follow'
let tool = 'view'
const orbit = { azimuth: 0.8, elevation: 0.9, distance: 8, center: null }
const samples = []
let lastScan = null
let lastRobotPose = [0, 0, 0]
let lastPersonPose = null
let personHidden = false
let ws = null
// 報告のフォームに書く状況（report.js）。
let config = null
let lastStatus = null
let modeHistory = []

// ── three の用意 ───────────────────────────────────────────────
const renderer = new THREE.WebGLRenderer({ antialias: true })
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
$('scene').appendChild(renderer.domElement)

const scene = new THREE.Scene()
scene.background = new THREE.Color('#eef1f5')
const camera = new THREE.PerspectiveCamera(55, 1, 0.05, 500)
scene.add(new THREE.HemisphereLight(0xffffff, 0x8a97a5, 1.1))
const sun = new THREE.DirectionalLight(0xffffff, 1.6)
sun.position.set(6, 12, 4)
scene.add(sun)

// 追いかける視点の壁回避用（光線は最大 10 Hz、判定は pure.chooseFollowCamera）。
const occlusionRaycaster = new THREE.Raycaster()
const occluderMeshes = []
let followTop = false
let cachedHitDistance = null
let lastRaycastMs = -1000
let cameraInitialized = false

function threePos(world) {
  const [x, y, z] = pure.worldToThree(world)
  return new THREE.Vector3(x, y, z)
}

// 床（範囲は config.json で受けてから作り直す）
let floorMesh = null
let grid = null
function buildFloor() {
  if (floorMesh) { scene.remove(floorMesh); floorMesh.geometry.dispose() }
  if (grid) { scene.remove(grid); grid.geometry.dispose() }
  const w = Math.max(bounds[1] - bounds[0], 1)
  const d = Math.max(bounds[3] - bounds[2], 1)
  const cx = (bounds[0] + bounds[1]) / 2
  const cy = (bounds[2] + bounds[3]) / 2
  floorMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(w, d),
    new THREE.MeshLambertMaterial({ color: '#dde3ea' }),
  )
  floorMesh.rotation.x = -Math.PI / 2
  floorMesh.position.copy(threePos([cx, cy, 0]))
  scene.add(floorMesh)
  const size = Math.max(w, d)
  grid = new THREE.GridHelper(size, Math.round(size), 0xb9c2ce, 0xd7dde5)
  grid.position.copy(threePos([cx, cy, 0.01]))
  scene.add(grid)
}

// ── 機体・人・箱 ───────────────────────────────────────────────
function makeRobot() {
  const group = new THREE.Group()
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(0.5, 0.2, 0.5),
    new THREE.MeshLambertMaterial({ color: '#2a5fa8' }),
  )
  body.position.y = 0.15
  group.add(body)
  const front = new THREE.Mesh(
    new THREE.BoxGeometry(0.08, 0.1, 0.2),
    new THREE.MeshLambertMaterial({ color: '#d9a800' }),
  )
  front.position.set(0.29, 0.15, 0)
  group.add(front)
  const lidar = new THREE.Mesh(
    new THREE.CylinderGeometry(0.06, 0.06, 0.08, 20),
    new THREE.MeshLambertMaterial({ color: '#161b22' }),
  )
  lidar.position.y = 0.3
  group.add(lidar)
  return group
}

function makePerson() {
  const group = new THREE.Group()
  const torso = new THREE.Mesh(
    new THREE.CylinderGeometry(0.18, 0.18, 1.4, 20),
    new THREE.MeshLambertMaterial({ color: '#e07b24' }),
  )
  torso.position.y = 0.7
  group.add(torso)
  const head = new THREE.Mesh(
    new THREE.SphereGeometry(0.13, 20, 14),
    new THREE.MeshLambertMaterial({ color: '#f2d5ae' }),
  )
  head.position.y = 1.55
  group.add(head)
  return group
}

const robotObj = makeRobot()
scene.add(robotObj)
const personObj = makePerson()
scene.add(personObj)

// 人の行き先の印（床の上の輪）。
const destinationMarkerMesh = new THREE.Mesh(
  new THREE.RingGeometry(0.22, 0.3, 32),
  new THREE.MeshBasicMaterial({
    color: '#e07b24', transparent: true, opacity: 0.95, side: THREE.DoubleSide,
  }),
)
destinationMarkerMesh.rotation.x = -Math.PI / 2
destinationMarkerMesh.visible = false
scene.add(destinationMarkerMesh)
let destinationMarker = null

function showDestinationMarker(x, y) {
  destinationMarker = { x, y }
  destinationMarkerMesh.position.copy(threePos([x, y, 0.04]))
  destinationMarkerMesh.visible = true
}

function clearDestinationMarker(event = null) {
  if (!destinationMarker) return
  if (!pure.destinationMarkerShouldClear(destinationMarker, lastPersonPose, event)) return
  destinationMarker = null
  destinationMarkerMesh.visible = false
}

const boxMeshes = new Map()
for (let i = 1; i <= 6; i += 1) {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(0.3, 0.6, 0.3),
    new THREE.MeshLambertMaterial({ color: '#3366bb' }),
  )
  mesh.visible = false
  mesh.userData.boxId = `sim_box_${i}`
  scene.add(mesh)
  boxMeshes.set(mesh.userData.boxId, mesh)
}

// 通った跡（追加分だけを書き込む。上限で一周したら描き直す）。
const TRAIL_MAX = 4000
let trailCount = 0
const trailGeometry = new THREE.BufferGeometry()
trailGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3 * TRAIL_MAX), 3))
trailGeometry.setDrawRange(0, 0)
const trail = new THREE.Line(trailGeometry,
  new THREE.LineBasicMaterial({ color: '#1f4f96', transparent: true, opacity: 0.55 }))
trail.frustumCulled = false
scene.add(trail)
let lastTrail = null
function appendTrail(worldPose) {
  if (lastTrail) {
    const d = Math.hypot(worldPose[0] - lastTrail[0], worldPose[1] - lastTrail[1])
    if (d < 0.05) return
  }
  lastTrail = [worldPose[0], worldPose[1]]
  if (trailCount >= TRAIL_MAX) trailCount = 0
  const p = threePos([worldPose[0], worldPose[1], 0.03])
  const attr = trailGeometry.getAttribute('position')
  attr.setXYZ(trailCount, p.x, p.y, p.z)
  trailCount += 1
  attr.needsUpdate = true
  trailGeometry.setDrawRange(0, trailCount)
}

// LiDAR の点
const scanGeometry = new THREE.BufferGeometry()
scanGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3 * 4096), 3))
const scanPoints = new THREE.Points(scanGeometry,
  new THREE.PointsMaterial({
    color: '#00b7ff', size: 4, sizeAttenuation: false, depthTest: false,
  }))
scanPoints.renderOrder = 10
scanPoints.visible = false
scanPoints.frustumCulled = false
scene.add(scanPoints)
function updateScanPoints() {
  const pts = pure.scanToWorldPoints(lastScan)
  const attr = scanGeometry.getAttribute('position')
  const n = Math.min(pts.length, 4096)
  for (let i = 0; i < n; i += 1) {
    const p = pure.worldToThree([pts[i][0], pts[i][1], 0.25])
    attr.setXYZ(i, p[0], p[1], p[2])
  }
  attr.needsUpdate = true
  scanGeometry.setDrawRange(0, n)
}

// ── シーンの読み込み（scene.glb があればそれ、無ければ primitives） ──
// 読み込みは一時グループに積んでから最後に scene へ移す。途中で失敗したら
// 一時グループごと片付けるので、読みかけの物が画面に残らない。
function disposeObject(root) {
  root.traverse((obj) => {
    if (obj.geometry) obj.geometry.dispose()
    const materials = Array.isArray(obj.material) ? obj.material : [obj.material]
    for (const material of materials) {
      if (material) material.dispose()
    }
  })
}

async function loadScene() {
  const glbGroup = new THREE.Group()
  glbGroup.rotation.x = -Math.PI / 2 // Z 上 → Y 上（pure.worldToThree と同じ回転）
  try {
    const res = await fetch('./scene.glb', { method: 'GET' })
    if (res.ok) {
      const gltf = await new GLTFLoader().loadAsync('./scene.glb')
      glbGroup.add(gltf.scene)
      scene.add(glbGroup)
      gltf.scene.traverse((obj) => {
        if (obj.isMesh && !/floor|ground/i.test(obj.name || '')) {
          occluderMeshes.push(obj)
        }
      })
      // glb の床と自前の床が同じ高さで重なってちらつくため、自前のは隠す。
      // 格子（1 cm 上）は出したままにする。
      if (floorMesh) floorMesh.visible = false
      return
    }
  } catch (_e) {
    // glb が読めなければ primitives へ落とす（途中の物は残さない）。
    scene.remove(glbGroup)
    disposeObject(glbGroup)
  }
  const primGroup = new THREE.Group()
  try {
    const res = await fetch('./primitives.json')
    if (!res.ok) return
    const data = await res.json()
    for (const prim of data.primitives ?? []) {
      const color = prim.color ?? [0.6, 0.6, 0.6, 1]
      const material = new THREE.MeshLambertMaterial({
        color: new THREE.Color(color[0], color[1], color[2]),
        transparent: color[3] !== undefined && color[3] < 1,
        opacity: color[3] ?? 1,
      })
      let mesh
      if (prim.kind === 'cylinder') {
        mesh = new THREE.Mesh(
          new THREE.CylinderGeometry(prim.radius, prim.radius, prim.length, 20),
          material)
      } else {
        // three の寸法は (x, 高さ=z, 奥行=y)。
        mesh = new THREE.Mesh(
          new THREE.BoxGeometry(prim.size[0], prim.size[2], prim.size[1]),
          material)
      }
      mesh.position.copy(threePos(prim.pose))
      mesh.rotation.y = prim.pose[5] ?? 0
      primGroup.add(mesh)
    }
    scene.add(primGroup)
    occluderMeshes.push(...primGroup.children)
  } catch (_e) {
    // primitives が無ければ床だけでも出す（途中の物は残さない）。
    scene.remove(primGroup)
    disposeObject(primGroup)
  }
}

async function init() {
  try {
    const res = await fetch('./config.json')
    if (res.ok) {
      config = await res.json()
      if (Array.isArray(config.bounds)) bounds = config.bounds
    }
  } catch (_e) { /* 既定の範囲で続ける */ }
  buildFloor()
  await loadScene()
}
init()

// ── WebSocket ──────────────────────────────────────────────────
function send(message) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(message))
  }
}

function connect() {
  ws = new WebSocket(`ws://${host}:8091`)
  ws.onmessage = (event) => {
    let msg
    try { msg = JSON.parse(event.data) } catch (_e) { return }
    if (msg.type === 'pose') {
      personHidden = Boolean(msg.person_hidden)
      if (personHidden) clearDestinationMarker('person_hide')
      samples.push({
        wallMs: performance.now(),
        robot: msg.robot, person: msg.person, boxes: msg.boxes ?? [],
        cmd: msg.cmd ?? [0, 0], vel: msg.vel ?? [0, 0],
      })
      if (samples.length > 240) samples.splice(0, samples.length - 240)
    } else if (msg.type === 'scan') {
      lastScan = msg
      if (scanPoints.visible) updateScanPoints()
    } else if (msg.type === 'notice') {
      clearDestinationMarker('notice')
      noticeBanner.textContent = msg.text
      noticeBanner.hidden = false
      clearTimeout(noticeBanner.hideTimer)
      noticeBanner.hideTimer = setTimeout(() => { noticeBanner.hidden = true }, 3000)
    } else if (msg.type === 'status') {
      lastStatus = msg
      modeHistory = report.pushModeHistory(modeHistory, msg, new Date())
      statusMode.textContent = report.modeText(msg) ?? '接続中…'
      const cls = pure.rtfClass(msg.rtf)
      statusRtf.textContent = msg.rtf === null || msg.rtf === undefined
        ? 'RTF: -' : `RTF: ${Number(msg.rtf).toFixed(2)}`
      statusRtf.className = `status ${cls}`
    }
  }
  ws.onclose = () => {
    setTimeout(connect, 1000)
  }
  ws.onerror = () => { try { ws.close() } catch (_e) { /* noop */ } }
}
connect()

// ── 描画ループ ─────────────────────────────────────────────────
function resize() {
  const w = canvasWrap.clientWidth || 1
  const h = canvasWrap.clientHeight || 1
  renderer.setSize(w, h)
  camera.aspect = w / h
  camera.updateProjectionMatrix()
}
new ResizeObserver(resize).observe(canvasWrap)
resize()

let lastCmdText = ''
let lastVelText = ''
let lastFrameMs = null
function frame() {
  requestAnimationFrame(frame)
  const now = performance.now()
  const dt = lastFrameMs === null ? 0 : Math.min(0.1, (now - lastFrameMs) / 1000)
  lastFrameMs = now
  const pose = pure.interpolateSamples(samples, now - pure.INTERP_DELAY_MS)
  const stale = pure.isStale(samples, now)
  staleBanner.hidden = !stale
  if (pose) {
    lastRobotPose = [pose.robot[0], pose.robot[1], pose.robot[2] ?? 0]
    lastPersonPose = pose.person
    robotObj.position.copy(threePos([pose.robot[0], pose.robot[1], 0]))
    robotObj.rotation.y = pose.robot[2] ?? 0
    personObj.visible = !personHidden
    personObj.position.copy(threePos([pose.person[0], pose.person[1], 0]))
    personObj.rotation.y = pose.person[2] ?? 0
    clearDestinationMarker()
    const byId = new Map((pose.boxes ?? []).map((b) => [b[0], b]))
    for (const [id, mesh] of boxMeshes) {
      const box = byId.get(id)
      mesh.visible = Boolean(box)
      if (box) {
        mesh.position.copy(threePos([box[1], box[2], 0.3]))
        mesh.rotation.y = 0
      }
    }
    appendTrail(pose.robot)
    const cmdText = pure.formatVelocity('指令', pose.cmd, stale)
    if (cmdText !== lastCmdText) { statusCmd.textContent = cmdText; lastCmdText = cmdText }
    const velText = pure.formatVelocity('実際', pose.vel, stale)
    if (velText !== lastVelText) { statusVel.textContent = velText; lastVelText = velText }

    if (viewMode === 'follow') {
      const desired = pure.followCamera(pose.robot)
      const robotTop = threePos([pose.robot[0], pose.robot[1], 0.5])
      if (now - lastRaycastMs >= 100) {
        lastRaycastMs = now
        const dirVec = new THREE.Vector3(...desired.position).sub(robotTop)
        const dist = dirVec.length()
        occlusionRaycaster.far = dist
        occlusionRaycaster.set(robotTop, dirVec.normalize())
        const hits = occlusionRaycaster.intersectObjects(occluderMeshes, false)
        cachedHitDistance = hits.length > 0 ? hits[0].distance : null
      }
      const choice = pure.chooseFollowCamera({
        robotPose: pose.robot,
        robotTop: robotTop.toArray(),
        desired: desired.position,
        hitDistance: cachedHitDistance,
        previousTop: followTop,
      })
      followTop = choice.mode === 'top'
      const targetPos = new THREE.Vector3(...choice.position)
      if (!cameraInitialized) {
        camera.position.copy(targetPos)
        cameraInitialized = true
      } else {
        camera.position.lerp(targetPos, 1 - Math.exp(-dt / 0.2))
      }
      camera.lookAt(...desired.target)
    } else {
      let cam
      if (viewMode === 'top') cam = pure.topCamera(pose.robot)
      else {
        const center = pure.effectiveOrbitCenter(pose.robot, orbit.center)
        cam = pure.orbitCamera(center, orbit.azimuth, orbit.elevation, orbit.distance)
      }
      camera.position.set(...cam.position)
      camera.lookAt(...cam.target)
      cameraInitialized = true
    }
  }
  renderer.render(scene, camera)
}
frame()

// ── 床のクリックと視点のドラッグ ───────────────────────────────
const raycaster = new THREE.Raycaster()
const pointer = new THREE.Vector2()
let downInfo = null

renderer.domElement.addEventListener('contextmenu', (event) => event.preventDefault())
renderer.domElement.addEventListener('pointerdown', (event) => {
  renderer.domElement.setPointerCapture(event.pointerId)
  downInfo = {
    x: event.clientX, y: event.clientY, t: performance.now(),
    button: event.button,
    drag: pure.orbitDragKind({
      viewMode, tool, button: event.button, shiftKey: event.shiftKey,
    }),
  }
})
renderer.domElement.addEventListener('pointermove', (event) => {
  if (pure.shouldEndPointerDrag(event.buttons)) {
    downInfo = null
    return
  }
  if (!downInfo || viewMode !== 'free') return
  const dx = event.clientX - downInfo.x
  const dy = event.clientY - downInfo.y
  if (Math.abs(dx) + Math.abs(dy) < 2) return
  if (downInfo.drag === 'rotate' && tool === 'view') {
    orbit.azimuth -= dx * 0.005
    orbit.elevation = Math.min(1.45, Math.max(0.1, orbit.elevation + dy * 0.005))
  } else if (downInfo.drag === 'pan') {
    const center = pure.effectiveOrbitCenter(lastRobotPose, orbit.center)
    orbit.center = pure.panOrbitCenter(center, {
      dx, dy,
      azimuth: orbit.azimuth,
      distance: orbit.distance,
      viewportHeight: renderer.domElement.clientHeight || 1,
      fovDeg: camera.fov,
    })
  } else {
    return
  }
  downInfo = { ...downInfo, x: event.clientX, y: event.clientY }
})
renderer.domElement.addEventListener('wheel', (event) => {
  if (viewMode !== 'free') return
  orbit.distance = Math.min(60, Math.max(2, orbit.distance * Math.exp(event.deltaY * 0.001)))
}, { passive: true })

renderer.domElement.addEventListener('pointercancel', () => { downInfo = null })
renderer.domElement.addEventListener('lostpointercapture', () => { downInfo = null })
renderer.domElement.addEventListener('pointerup', (event) => {
  if (!downInfo) return
  const moved = Math.hypot(event.clientX - downInfo.x, event.clientY - downInfo.y)
  const heldMs = performance.now() - downInfo.t
  const wasPan = downInfo.drag === 'pan'
  const wasRight = downInfo.button !== 0
  downInfo = null
  if (moved > 5 || heldMs > 500 || tool === 'view' || wasPan || wasRight) return
  const rect = renderer.domElement.getBoundingClientRect()
  pointer.set(
    ((event.clientX - rect.left) / rect.width) * 2 - 1,
    -((event.clientY - rect.top) / rect.height) * 2 + 1,
  )
  raycaster.setFromCamera(pointer, camera)
  if (tool === 'box_remove') {
    const hits = raycaster.intersectObjects(
      [...boxMeshes.values()].filter((m) => m.visible), false)
    if (hits.length > 0) {
      send({ type: 'box_remove', id: hits[0].object.userData.boxId })
    }
    return
  }
  const origin = raycaster.ray.origin
  const dir = raycaster.ray.direction
  const hit = pure.floorPointFromRay(
    [origin.x, origin.y, origin.z], [dir.x, dir.y, dir.z])
  if (!hit || !pure.isInsideBounds(hit[0], hit[1], bounds)) return
  const [x, y] = hit
  const effects = pure.floorClickEffects(tool, x, y, 0.8)
  if (!effects.message) return
  if (effects.marker === 'show') showDestinationMarker(x, y)
  else if (effects.marker === 'clear') clearDestinationMarker('person_place')
  send(effects.message)
})

// ── ツールバーと分割線 ─────────────────────────────────────────
document.querySelectorAll('[data-view]').forEach((btn) => {
  btn.addEventListener('click', () => {
    viewMode = btn.dataset.view
    document.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('active', b === btn))
  })
})
document.querySelectorAll('[data-tool]').forEach((btn) => {
  btn.addEventListener('click', () => {
    tool = btn.dataset.tool
    document.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('active', b === btn))
  })
})
$('hidePerson').addEventListener('click', () => {
  clearDestinationMarker('person_hide')
  send({ type: 'person_hide' })
})
$('clearBoxes').addEventListener('click', () => send({ type: 'box_clear' }))
$('resetOrbit').addEventListener('click', () => {
  orbit.center = pure.resetOrbitCenter()
})
function syncScanVisibility() {
  scanPoints.visible = pure.scanPointsShouldBeVisible($('showScan').checked)
  if (scanPoints.visible) updateScanPoints()
}
$('showScan').addEventListener('change', syncScanVisibility)
window.addEventListener('pageshow', syncScanVisibility)
syncScanVisibility()

report.attachReportButtons({
  bugButton: $('reportBug'),
  ideaButton: $('reportIdea'),
  getSnapshot: () => ({
    now: new Date(),
    config,
    status: lastStatus,
    history: modeHistory,
    pose: samples[samples.length - 1] ?? null,
    stale: pure.isStale(samples, performance.now()),
  }),
  openWindow: (...args) => window.open(...args),
})

let dividerStart = null
divider.addEventListener('pointerdown', (event) => {
  dividerStart = {
    x: event.clientX,
    width: uiPane.getBoundingClientRect().width,
  }
  divider.setPointerCapture(event.pointerId)
})
divider.addEventListener('pointermove', (event) => {
  if (!dividerStart) return
  const total = document.body.clientWidth
  const next = pure.clampRightWidth(
    dividerStart.width - (event.clientX - dividerStart.x), total)
  uiPane.style.width = `${next}px`
  uiPane.style.flexBasis = `${next}px`
})
divider.addEventListener('pointerup', () => { dividerStart = null })
