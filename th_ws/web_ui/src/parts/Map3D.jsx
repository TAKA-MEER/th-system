// parts/Map3D.jsx — 地図の「3D で見る」（画面上の操作と ROS の購読。DetailedDesign-depthcamera.md §11）。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSystemState } from '../ros/useSystemState.js'
import { TOPICS, MSG_TYPES } from '../ros/topics.js'
import { useLatest, useTestMapColor } from '../ros/useMapColor.js'
import { useMapPicture } from './useMapPicture.js'
import { muteColors } from './mapCamColor.js'
import { MAP_PIN, MAP_PIN_EDGE, MAP_PIN_VISITED } from './mapColors.js'
import { panelOrderOf } from '../mapGeometry.js'
import { pinName } from './pinName.js'
import { canShow3d, unpackVoxels } from './map3dData.js'
import {
  HEIGHT_MAX, projectPoint, panView, turnView, zoomView, startView, voxelFaces, wallFaces,
} from './map3dShape.js'
import { createMap3DScene } from './map3dScene.js'

const TEST_MODE = typeof window !== 'undefined' && window.__thTestState !== undefined
const VOXELS_TOPIC = '/depth_map/voxels'
const VOXELS_TYPE = 'th_system_msgs/MapVoxels'

export default function Map3D({
  testId,
  mapData,
  pins = [],
  visitedPinIds = [],
  robotPose = null,
  plannedPath = [],
  blockedPoint = null,
  initialView,
  resetView = null,
  resetSeq = 0,
  cut = HEIGHT_MAX,
  onError = null,
}) {
  const fallbackView = useMemo(() => startView({ x: 0, y: 0, ppm: 60, rotDeg: 0 }), [])
  const [view, setView] = useState(() => initialView ?? fallbackView)
  const [size, setSize] = useState(null)
  const [moving, setMoving] = useState(false)
  const [ready, setReady] = useState(false)
  const [voxels, setVoxels] = useState(null)
  const [voxelCount, setVoxelCount] = useState(0)
  const [loading, setLoading] = useState(true)
  const [sceneEpoch, setSceneEpoch] = useState(0)

  const rootRef = useRef(null)
  const canvasRef = useRef(null)
  const sceneRef = useRef(null)
  const failRef = useRef(onError)
  failRef.current = onError
  const viewRef = useRef(view)
  viewRef.current = view
  const sizeRef = useRef(size)
  sizeRef.current = size
  const pointersRef = useRef(new Map())
  const settleRef = useRef(0)
  const lastVoxelKeyRef = useRef(null) // 実際にほどいて描いた点のキー（同じ中身は作り直さない）
  const pendingKeyRef = useRef(null) // 次にほどくべきキー（動かしている間は保留）
  const unpackDeferRef = useRef(0) // 動かしている間のほどく遅延タイマ
  const seenResetRef = useRef(resetSeq)

  const { ros } = useSystemState()
  const testColor = useTestMapColor()
  const liveVoxels = useLatest(ros, VOXELS_TOPIC, VOXELS_TYPE, true)
  const livePicture = useLatest(ros, TOPICS.DEPTH_MAP_PICTURE, MSG_TYPES.MAP_PICTURE, true)
  const voxelMsg = TEST_MODE ? testColor?.voxels : liveVoxels
  const pictureMsg = TEST_MODE ? testColor?.picture : livePicture
  const pic = useMapPicture(pictureMsg, muteColors, true)

  const voxelKey = useMemo(() => {
    if (!voxelMsg) return null
    const data = voxelMsg.data
    return `${voxelMsg.count}|${voxelMsg.resolution}|${typeof data === 'string' ? data : `n:${data?.length ?? ''}`}`
  }, [voxelMsg])

  useEffect(() => {
    if (!voxelMsg) { setLoading(true); return undefined }
    pendingKeyRef.current = voxelKey
    if (lastVoxelKeyRef.current === voxelKey) return undefined
    let live = true
    const run = () => {
      if (!live) return
      if (pendingKeyRef.current !== voxelKey) return // 新しい点が届いていたら、古い方は処理しない
      lastVoxelKeyRef.current = voxelKey
      setLoading(true)
      unpackVoxels(voxelMsg).then((next) => {
        if (!live) return
        setVoxels(next)
        setVoxelCount(next.count)
        setLoading(false)
      }).catch(() => {
        if (!live) return
        setVoxels(null)
        setVoxelCount(0)
        setLoading(false)
      })
    }
    // 指で動かしている間は作り直さず、止まって 0.2 秒たったら行う
    if (moving) { unpackDeferRef.current = setTimeout(run, 200) }
    else run()
    return () => { live = false; clearTimeout(unpackDeferRef.current) }
  }, [voxelMsg, voxelKey, moving])

  const wallShape = useMemo(() => wallFaces(mapData), [mapData])
  const voxelShape = useMemo(() => (
    voxels ? voxelFaces(voxels, mapData, cut >= HEIGHT_MAX - 1e-9 ? Infinity : cut) : null
  ), [voxels, mapData, cut])

  useEffect(() => {
    const root = rootRef.current
    if (!root) return undefined
    const measure = () => {
      const w = root.clientWidth
      const h = root.clientHeight
      if (!(w > 0 && h > 0)) return
      setSize((prev) => (prev && prev.w === w && prev.h === h ? prev : { w, h }))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(measure)
    ro.observe(root)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !canShow3d()) { failRef.current?.(); return undefined }
    let scene
    try {
      scene = createMap3DScene(canvas, { onLost: () => failRef.current?.() })
    } catch {
      failRef.current?.()
      return undefined
    }
    sceneRef.current = scene
    setSceneEpoch((n) => n + 1)
    return () => {
      if (sceneRef.current === scene) sceneRef.current = null
      scene.dispose()
    }
  }, [])

  useEffect(() => {
    if (!sceneEpoch || !sceneRef.current) return
    sceneRef.current.setMap(mapData, wallShape)
  }, [sceneEpoch, mapData, wallShape])

  useEffect(() => {
    if (!sceneEpoch || !sceneRef.current) return
    sceneRef.current.setVoxels(voxelShape)
  }, [sceneEpoch, voxelShape])

  useEffect(() => {
    if (!sceneEpoch || !sceneRef.current) return
    sceneRef.current.setPicture(pic)
  }, [sceneEpoch, pic])

  useEffect(() => {
    if (!sceneEpoch || !sceneRef.current) return
    sceneRef.current.setRobot(robotPose)
  }, [sceneEpoch, robotPose])

  useEffect(() => {
    if (!sceneEpoch || !sceneRef.current) return
    sceneRef.current.setPath(plannedPath, blockedPoint)
  }, [sceneEpoch, plannedPath, blockedPoint])

  useEffect(() => {
    if (!sceneEpoch || !sceneRef.current || !size) return
    const ok = sceneRef.current.render(view, size.w, size.h, moving)
    if (!ok) { failRef.current?.(); return }
    if (!loading) setReady(true)
  }, [
    sceneEpoch, view, size, moving, loading, voxelShape, mapData, wallShape, pic,
    robotPose, plannedPath, blockedPoint,
  ])

  useEffect(() => {
    if (seenResetRef.current === resetSeq) return
    seenResetRef.current = resetSeq
    if (resetView) {
      setView(resetView)
      setMoving(false)
    }
  }, [resetSeq, resetView])

  useEffect(() => {
    if (!TEST_MODE) return undefined
    const f = (x, y, z = 0) => {
      const v = viewRef.current
      const s = sizeRef.current
      const canvas = canvasRef.current
      if (!v || !s || !canvas) return [0, 0]
      const [px, py] = projectPoint(v, s.w, s.h, x, y, z)
      const rect = canvas.getBoundingClientRect()
      const k = canvas.clientWidth > 0 ? rect.width / canvas.clientWidth : 1
      return [rect.left + px * k, rect.top + py * k]
    }
    window.__thMap3dPoint = f
    return () => { if (window.__thMap3dPoint === f) delete window.__thMap3dPoint }
  }, [])

  const bumpMove = useCallback(() => {
    setMoving(true)
    clearTimeout(settleRef.current)
    settleRef.current = setTimeout(() => setMoving(false), 200)
  }, [])

  useEffect(() => () => clearTimeout(settleRef.current), [])

  useEffect(() => {
    const root = rootRef.current
    if (!root) return undefined
    const onWheel = (e) => {
      e.preventDefault()
      setView((v) => zoomView(v, e.deltaY < 0 ? 1.12 : 1 / 1.12))
      bumpMove()
    }
    root.addEventListener('wheel', onWheel, { passive: false })
    return () => root.removeEventListener('wheel', onWheel)
  }, [bumpMove])

  function handlePointerDown(e) {
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* noop */ }
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
  }

  function handlePointerMove(e) {
    const p = pointersRef.current.get(e.pointerId)
    if (!p) return
    const root = rootRef.current
    if (!root) return
    const rect = root.getBoundingClientRect()
    const k = root.clientWidth > 0 ? rect.width / root.clientWidth : 1
    const dx = (e.clientX - p.x) / k
    const dy = (e.clientY - p.y) / k
    if (pointersRef.current.size === 2) {
      const other = [...pointersRef.current].find(([id]) => id !== e.pointerId)?.[1]
      if (!other) return
      const dist = Math.hypot(e.clientX - other.x, e.clientY - other.y)
      const prevDist = Math.max(1, Math.hypot(p.x - other.x, p.y - other.y))
      setView((v) => panView(zoomView(v, dist / prevDist), dx / 2, dy / 2))
    } else if (e.buttons === 2 || e.shiftKey) {
      setView((v) => panView(v, dx, dy))
    } else if (e.buttons === 1) {
      setView((v) => turnView(v, dx, dy))
    } else {
      return
    }
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    bumpMove()
  }

  function handlePointerEnd(e) {
    pointersRef.current.delete(e.pointerId)
  }

  const pinEls = size ? pins.map((pin) => {
    const x = pin.pose?.position?.x ?? 0
    const y = pin.pose?.position?.y ?? 0
    const [px, py] = projectPoint(view, size.w, size.h, x, y, 0.55)
    const home = pin.kind === 'HOME'
    const order = home ? null : panelOrderOf(pins, pin.id)
    const visited = !home && visitedPinIds.includes(pin.id)
    const fill = visited ? MAP_PIN_VISITED : MAP_PIN
    return (
      <div
        key={pin.id}
        className="map3dPin"
        data-testid={`${testId}-map-3d-pin-${pin.id}`}
        style={{ left: `${px}px`, top: `${py}px` }}
      >
        <span
          className={`map3dPinMark${home ? ' home' : ''}`}
          style={{ background: fill, color: MAP_PIN_EDGE, borderColor: MAP_PIN_EDGE }}
        >
          {home ? '⌂' : (order ?? '')}
        </span>
        <span className="map3dPinName">{pinName(pin, pins)}</span>
      </div>
    )
  }) : null

  return (
    <div
      ref={rootRef}
      className="map3dRoot"
      data-testid={`${testId}-map-3d`}
      data-ready={ready ? 'true' : 'false'}
      data-voxels={voxelCount}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
    >
      <canvas ref={canvasRef} className="map3dCanvas" />
      {loading ? <div className="map3dLoading">カメラが見た物を読み込んでいます</div> : null}
      {pinEls}
    </div>
  )
}
