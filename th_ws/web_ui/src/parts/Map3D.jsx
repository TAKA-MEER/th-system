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
import { unpackVoxels } from './map3dData.js'
import {
  HEIGHT_MAX, projectPoint, panView, turnView, zoomView, startView, prepareVoxels, facesBelow, wallFaces,
} from './map3dShape.js'
import { createMap3DScene } from './map3dScene.js'

const TEST_MODE = typeof window !== 'undefined' && window.__thTestState !== undefined
const PIN_TOP_M = 0.55 // ピンの名前を出す高さ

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
  const doneKeyRef = useRef(null) // いま描いている点の中身
  const seenResetRef = useRef(resetSeq)

  const { ros } = useSystemState()
  const testColor = useTestMapColor()
  const liveVoxels = useLatest(ros, TOPICS.DEPTH_MAP_VOXELS, MSG_TYPES.MAP_VOXELS, true)
  const livePicture = useLatest(ros, TOPICS.DEPTH_MAP_PICTURE, MSG_TYPES.MAP_PICTURE, true)
  const voxelMsg = TEST_MODE ? testColor?.voxels : liveVoxels
  const pictureMsg = TEST_MODE ? testColor?.picture : livePicture
  const pic = useMapPicture(pictureMsg, muteColors, true)

  const voxelKey = useMemo(() => {
    if (!voxelMsg) return null
    const data = voxelMsg.data
    return `${voxelMsg.count}|${voxelMsg.resolution}|${typeof data === 'string' ? data : `n:${data?.length ?? ''}`}`
  }, [voxelMsg])

  // 同じ中身が 10 秒ごとに届くので、変わったときだけ、指が止まってから作り直す
  useEffect(() => {
    if (!voxelMsg || moving || doneKeyRef.current === voxelKey) return undefined
    let live = true
    const done = (next) => {
      if (!live) return
      doneKeyRef.current = voxelKey
      setVoxels(next)
      setLoading(false)
    }
    unpackVoxels(voxelMsg).then(done, () => done(null)) // 壊れていたら、点なしで続ける
    return () => { live = false }
  }, [voxelMsg, voxelKey, moving])

  const wallShape = useMemo(() => wallFaces(mapData), [mapData])
  const prepared = useMemo(() => prepareVoxels(voxels, mapData), [voxels, mapData])
  const voxelShape = useMemo(
    () => facesBelow(prepared, cut >= HEIGHT_MAX - 1e-9 ? Infinity : cut), [prepared, cut])
  const pinKey = JSON.stringify(pins.map((p) => [p.pose?.position?.x ?? 0, p.pose?.position?.y ?? 0]))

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
    // canvas は毎回作る（一度返した WebGL は、同じ canvas では使えない）
    const canvas = document.createElement('canvas')
    canvas.className = 'map3dCanvas'
    rootRef.current.prepend(canvas)
    canvasRef.current = canvas
    let scene
    try {
      scene = createMap3DScene(canvas, { onLost: () => failRef.current?.() })
    } catch {
      failRef.current?.()
      return () => canvas.remove()
    }
    sceneRef.current = scene
    setSceneEpoch((n) => n + 1)
    return () => {
      if (sceneRef.current === scene) sceneRef.current = null
      scene.dispose()
      canvas.remove()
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
    if (!sceneEpoch || !sceneRef.current) return
    sceneRef.current.setPins(JSON.parse(pinKey), PIN_TOP_M)
  }, [sceneEpoch, pinKey])

  useEffect(() => {
    if (!sceneEpoch || !sceneRef.current || !size) return
    const ok = sceneRef.current.render(view, size.w, size.h, moving)
    if (!ok) { failRef.current?.(); return }
    if (!loading) setReady(true)
  }, [
    sceneEpoch, view, size, moving, loading, voxelShape, mapData, wallShape, pic,
    robotPose, plannedPath, blockedPoint, pinKey,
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
    const settle = () => {
      if (pointersRef.current.size > 0) settleRef.current = setTimeout(settle, 200) // 指を離すまでは動かしている間
      else setMoving(false)
    }
    settleRef.current = setTimeout(settle, 200)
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
    const [px, py] = projectPoint(view, size.w, size.h, x, y, PIN_TOP_M)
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
      data-voxels={voxels?.count ?? 0}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
    >
      {loading ? <div className="map3dLoading">カメラが見た物を読み込んでいます</div> : null}
      {pinEls}
    </div>
  )
}
