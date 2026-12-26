// parts/map3dScene.js — three.js で 3D 地図を描く（画面にも ROS にも触れない。DetailedDesign-depthcamera.md §11）。
import * as THREE from 'three'
import { MAP_GO, MAP_PIN, MAP_UNKNOWN, MAP_WARN, ROBOT_FILL } from './mapColors.js'

function srgbToLinear(v) {
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
}

function clearGroup(group) {
  const geometries = new Set()
  const materials = new Set()
  for (const child of group.children) {
    if (child.geometry) geometries.add(child.geometry)
    if (child.material) materials.add(child.material)
  }
  group.clear()
  for (const geometry of geometries) geometry.dispose()
  for (const material of materials) material.dispose()
}

function ribbonGeometry(points, w, z) {
  const pos = []
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1]
    const b = points[i]
    if (!a || !b) continue
    const d = Math.hypot(b.x - a.x, b.y - a.y)
    if (!(d > 1e-9)) continue
    const nx = (-(b.y - a.y) / d) * (w / 2)
    const ny = ((b.x - a.x) / d) * (w / 2)
    const q = [
      [a.x + nx, a.y + ny, z], [a.x - nx, a.y - ny, z],
      [b.x - nx, b.y - ny, z], [b.x + nx, b.y + ny, z],
    ]
    pos.push(...q[0], ...q[1], ...q[2], ...q[0], ...q[2], ...q[3])
  }
  if (pos.length === 0) return null
  return new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
}

export function createMap3DScene(canvas, { onLost } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true })
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(MAP_UNKNOWN)
  scene.add(new THREE.HemisphereLight('#ffffff', '#b8bec8', 2.1))
  const sun = new THREE.DirectionalLight('#ffffff', 1.5)
  sun.position.set(-3, -5, 8)
  scene.add(sun)
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, -100, 100)
  cam.up.set(0, 0, 1)

  let disposed = false
  let lost = false
  let floorMesh = null
  let wallMesh = null
  let pictureMesh = null
  let pictureSeq = 0
  let lastRender = null
  let lastW = 0
  let lastH = 0
  let lastRatio = 0
  let pathKey = null

  const handleLost = (e) => {
    e?.preventDefault?.()
    lost = true
    onLost?.()
  }
  canvas.addEventListener('webglcontextlost', handleLost)

  function disposeMesh(mesh) {
    if (!mesh) return
    scene.remove(mesh)
    mesh.geometry?.dispose()
    mesh.material?.map?.dispose()
    mesh.material?.dispose()
  }

  const eye = { value: new THREE.Vector2() } // 視点の側（床の上の向き）
  const boxMaterial = new THREE.MeshLambertMaterial({ vertexColors: true })
  boxMaterial.onBeforeCompile = (sh) => {
    sh.uniforms.eye = eye
    sh.vertexShader = `attribute vec2 outw;\nuniform vec2 eye;\n${sh.vertexShader}`.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      if (dot(outw, eye) > 0.25) transformed *= 0.0;`,
    )
  }
  const boxes = new THREE.Mesh(new THREE.BufferGeometry(), boxMaterial)
  boxes.frustumCulled = false
  boxes.visible = false
  scene.add(boxes)

  const robot = new THREE.Group()
  robot.visible = false
  {
    const bodyGeometry = new THREE.BoxGeometry(0.55, 0.55, 0.6)
    const edgesGeometry = new THREE.EdgesGeometry(bodyGeometry)
    const shape = new THREE.Shape(
      [[0.2, 0], [-0.17, 0.17], [-0.08, 0], [-0.17, -0.17]].map((p) => new THREE.Vector2(...p)),
    )
    const triGeometry = new THREE.ShapeGeometry(shape)
    const bodyMaterial = new THREE.MeshLambertMaterial({ color: ROBOT_FILL })
    const bodyOverlay = new THREE.MeshLambertMaterial({
      color: ROBOT_FILL, transparent: true, opacity: 0.35, depthTest: false,
    })
    const edgeMaterial = new THREE.LineBasicMaterial({ color: '#ffffff' })
    const edgeOverlay = new THREE.LineBasicMaterial({
      color: '#ffffff', transparent: true, opacity: 0.35, depthTest: false,
    })
    const triMaterial = new THREE.MeshBasicMaterial({ color: '#ffffff' })
    const triOverlay = new THREE.MeshBasicMaterial({
      color: '#ffffff', transparent: true, opacity: 0.35, depthTest: false, side: THREE.DoubleSide,
    })
    const body = new THREE.Mesh(bodyGeometry, bodyMaterial)
    body.position.z = 0.3
    body.add(new THREE.LineSegments(edgesGeometry, edgeMaterial))
    const bodyGhost = new THREE.Mesh(bodyGeometry, bodyOverlay)
    bodyGhost.position.z = 0.3
    bodyGhost.renderOrder = 6
    bodyGhost.add(new THREE.LineSegments(edgesGeometry, edgeOverlay))
    bodyGhost.children[0].renderOrder = 7
    const tri = new THREE.Mesh(triGeometry, triMaterial)
    tri.position.z = 0.61
    const triGhost = new THREE.Mesh(triGeometry, triOverlay)
    triGhost.position.z = 0.61
    triGhost.renderOrder = 7
    robot.add(body, bodyGhost, tri, triGhost)
  }
  scene.add(robot)

  const poles = new THREE.LineSegments(
    new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: MAP_PIN, depthTest: false, transparent: true }))
  poles.renderOrder = 8
  poles.frustumCulled = false
  scene.add(poles)

  const pathGroup = new THREE.Group()
  scene.add(pathGroup)

  const go = { color: MAP_GO, side: THREE.DoubleSide }
  const behind = { ...go, transparent: true, opacity: 0.35, depthTest: false }

  function setMap(mapData, wallShape) {
    disposeMesh(floorMesh)
    disposeMesh(wallMesh)
    floorMesh = null
    wallMesh = null
    const info = mapData?.info
    const data = mapData?.data
    if (info && (Array.isArray(data) || ArrayBuffer.isView(data))
      && info.width > 0 && info.height > 0 && info.resolution > 0) {
      const { width, height, resolution } = info
      const originX = Number(info.origin?.position?.x ?? 0)
      const originY = Number(info.origin?.position?.y ?? 0)
      const off = document.createElement('canvas')
      off.width = width
      off.height = height
      const ctx = off.getContext('2d')
      const img = ctx.createImageData(width, height)
      for (let row = 0; row < height; row += 1) {
        for (let col = 0; col < width; col += 1) {
          const v = data[row * width + col]
          const i = ((height - 1 - row) * width + col) * 4
          if (v < 0 || v > 100) {
            img.data[i] = 0; img.data[i + 1] = 0; img.data[i + 2] = 0; img.data[i + 3] = 0
          } else {
            img.data[i] = 255; img.data[i + 1] = 255; img.data[i + 2] = 255; img.data[i + 3] = 255
          }
        }
      }
      ctx.putImageData(img, 0, 0)
      const tex = new THREE.CanvasTexture(off)
      tex.colorSpace = THREE.SRGBColorSpace
      tex.magFilter = THREE.NearestFilter
      const w = width * resolution
      const h = height * resolution
      floorMesh = new THREE.Mesh(
        new THREE.PlaneGeometry(w, h),
        new THREE.MeshBasicMaterial({ map: tex, transparent: true }),
      )
      floorMesh.position.set(originX + w / 2, originY + h / 2, 0)
      scene.add(floorMesh)
    }
    if (wallShape?.position?.length) {
      const geo = new THREE.BufferGeometry()
      geo.setAttribute('position', new THREE.Float32BufferAttribute(wallShape.position, 3))
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(wallShape.normal, 3))
      wallMesh = new THREE.Mesh(
        geo,
        new THREE.MeshLambertMaterial({ color: '#8d939c', transparent: true, opacity: 0.45, depthWrite: false }),
      )
      scene.add(wallMesh)
    }
  }

  function setVoxels(shape) {
    boxes.geometry.dispose()
    boxes.geometry = new THREE.BufferGeometry()
    boxes.visible = false
    if (!shape || shape.index.length === 0) return
    const geo = boxes.geometry
    geo.setAttribute('position', new THREE.Float32BufferAttribute(shape.position, 3))
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(shape.normal, 3))
    const col = new Float32Array(shape.color.length)
    for (let i = 0; i < col.length; i += 1) col[i] = srgbToLinear(shape.color[i])
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
    geo.setAttribute('outw', new THREE.Float32BufferAttribute(shape.outward, 2))
    geo.setIndex(new THREE.BufferAttribute(shape.index, 1))
    boxes.visible = true
  }

  function setPicture(pic) {
    const seq = ++pictureSeq
    if (!pic?.url || !(pic.width > 0 && pic.height > 0 && pic.resolution > 0)) {
      disposeMesh(pictureMesh)
      pictureMesh = null
      return
    }
    new THREE.TextureLoader().load(pic.url, (tex) => {
      if (disposed || lost || seq !== pictureSeq) { tex.dispose(); return }
      disposeMesh(pictureMesh) // 次の絵が開けてから入れ替える（床の色をちらつかせない）
      tex.colorSpace = THREE.SRGBColorSpace
      tex.magFilter = THREE.NearestFilter
      const w = pic.width * pic.resolution
      const h = pic.height * pic.resolution
      const geo = new THREE.PlaneGeometry(w, h)
      pictureMesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: tex, transparent: true }))
      pictureMesh.position.set(pic.origin_x + w / 2, pic.origin_y + h / 2, 0.003)
      scene.add(pictureMesh)
      if (lastRender) render(lastRender.view, lastRender.w, lastRender.h, lastRender.moving)
    }, undefined, () => {})
  }

  function setRobot(pose) {
    if (!pose) { robot.visible = false; return }
    robot.visible = true
    robot.position.set(Number(pose.x) || 0, Number(pose.y) || 0, 0)
    robot.rotation.z = Number(pose.yaw) || 0
  }

  function setPath(plannedPath, blockedPoint) {
    if (pathKey && pathKey.path === plannedPath && pathKey.blocked === blockedPoint) return
    pathKey = { path: plannedPath, blocked: blockedPoint }
    clearGroup(pathGroup)
    const points = Array.isArray(plannedPath) ? plannedPath : []
    const geo = ribbonGeometry(points, 0.07, 0.02)
    if (geo) {
      pathGroup.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial(go)))
      const ghost = new THREE.Mesh(geo, new THREE.MeshBasicMaterial(behind))
      ghost.renderOrder = 5
      pathGroup.add(ghost)
    }
    if (points.length > 0) {
      const last = points[points.length - 1]
      if (last) {
        const ringGeo = new THREE.RingGeometry(0.14, 0.22, 32)
        const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial(go))
        ring.position.set(last.x, last.y, 0.03)
        const ringGhost = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial(behind))
        ringGhost.position.set(last.x, last.y, 0.03)
        ringGhost.renderOrder = 5
        pathGroup.add(ring, ringGhost)
      }
    }
    if (blockedPoint) {
      const disk = new THREE.Mesh(
        new THREE.CircleGeometry(0.28, 32),
        new THREE.MeshBasicMaterial({
          color: MAP_WARN, transparent: true, opacity: 0.45, depthTest: false, side: THREE.DoubleSide,
        }),
      )
      disk.position.set(blockedPoint.x, blockedPoint.y, 0.04)
      disk.renderOrder = 6
      pathGroup.add(disk)
    }
  }

  // ピンの柱（床から名前の下まで）
  function setPins(points, top) {
    poles.geometry.dispose()
    poles.geometry = new THREE.BufferGeometry().setFromPoints(
      points.flatMap(([x, y]) => [new THREE.Vector3(x, y, 0), new THREE.Vector3(x, y, top)]))
  }

  function render(view, w, h, moving = false) {
    if (disposed || lost) return false
    lastRender = { view, w, h, moving }
    if (!view || !(w > 0 && h > 0)) return false
    const ratio = Math.min(typeof devicePixelRatio === 'number' ? devicePixelRatio : 1, moving ? 1 : 2)
    if (ratio !== lastRatio || w !== lastW || h !== lastH) {
      renderer.setPixelRatio(ratio)
      renderer.setSize(w, h, false)
      lastRatio = ratio
      lastW = w
      lastH = h
    }
    const { az, el, cx, cy, ppm } = view
    cam.left = -w / 2 / ppm
    cam.right = w / 2 / ppm
    cam.top = h / 2 / ppm
    cam.bottom = -h / 2 / ppm
    cam.position.set(
      cx + 20 * Math.cos(el) * Math.sin(az),
      cy - 20 * Math.cos(el) * Math.cos(az),
      20 * Math.sin(el),
    )
    eye.value.set(Math.sin(az), -Math.cos(az))
    cam.lookAt(cx, cy, 0)
    cam.updateProjectionMatrix()
    cam.updateMatrixWorld()
    try {
      renderer.render(scene, cam)
    } catch {
      lost = true
      onLost?.()
      return false
    }
    return true
  }

  function dispose() {
    if (disposed) return
    disposed = true
    pictureSeq += 1
    canvas.removeEventListener('webglcontextlost', handleLost)
    disposeMesh(floorMesh)
    disposeMesh(wallMesh)
    disposeMesh(pictureMesh)
    clearGroup(pathGroup)
    const geometries = new Set()
    const materials = new Set()
    scene.traverse((obj) => {
      if (obj.geometry) geometries.add(obj.geometry)
      if (obj.material) {
        const list = Array.isArray(obj.material) ? obj.material : [obj.material]
        for (const m of list) { if (m.map) materials.add(m.map); materials.add(m) }
      }
    })
    for (const g of geometries) g.dispose()
    for (const m of materials) m.dispose()
    renderer.dispose()
    renderer.forceContextLoss() // 開け閉めを繰り返しても、WebGL の数の上限に当たらないように返す
  }

  return { setMap, setVoxels, setPicture, setRobot, setPath, setPins, render, dispose }
}
