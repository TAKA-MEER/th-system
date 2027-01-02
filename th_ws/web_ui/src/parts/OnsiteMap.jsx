// parts/OnsiteMap.jsx — S-20 / S-21 共用の試験場内地図タブ SVG。
//
// 実地図（/onsite/map_view、map フレーム）を 1 枚の SVG に載せる。地図が届いていれば
// 占有格子ラスタを背景に、ピン（map フレーム）とロボット（map フレームに揃えた pose）を
// 同じ onsiteMapTransform() 変換で重ねる。地図が未受信（null）なら中央寄せ
// 1m=24px のフォールバック変換に落とす（固定のモックアップ部屋は描かない）。
//
// 座標が食い違わないよう、ピン・ロボット・地図ラスタは必ず onsiteMapTransform() の
// toPx() を通す（別々に書くとずれる。mapGeometry.js）。
//
// 見え方（Spec-webui.md §6.1・2026-11-27）: 色相を使わず濃淡だけで描く。
// 未探索＝画面の地と同じ色（地図の外側も）／床＝白／壁＝中間の灰／
// 点群＝壁より濃い灰（減速が始まる距離より近い点は注意の黄）／
// コストマップは「入れない所」（Nav2 の値 99・100 のセル）だけ薄い灰／
// 経路・行き先の輪＝進むの色（緑）／機体＝濃い緑の四角に白い三角（parts/robotMark.js）／BLOCKED の円＝注意の黄（点線の縁）／
// ピン・人の印は中立の色、選んでいるものは反転。仮のピン（D152・D156）だけ青。
// 色の正本は parts/mapColors.js。
// ラスタは canvas putImageData → dataURL を <image> に描くため、S-13/S-14 の
// RoutePreview と同じ occupancyGridToPixels() を使う（見た目・行反転規則を一致させる）。
//
// brief-MAP-COSTMAP: 地図タブには Nav2 のグローバル costmap（/global_costmap/costmap）
// と直近の Nav2 経路（/plan）も重ねて載せる。costmap は静的地図と解像度・原点・
// サイズが一致しないため info の四隅を toPx() で変換してから <image> に
// 載せる（costmapPixels.js）。経路は plannedPath（[{x,y},...]）を
// 進むの色の <polyline> で描き、終点に行き先の輪（進むの色の輪）を描く。
// 両方無ければ何も描かない。
//
// 「全体表示」（D129）: 地図データの全部ではなく、機体を使う所（ピン・機体・親が渡す
// extentPoints・試験準備は走った所）を枠いっぱいに出す。範囲の計算は mapExtent.js。
// 走っている間は見え方を変えず、使う所が枠の外へ出そうなときだけ広げる。
// 指で動かしたあとは広げない。「機体を追う」は D128 の寄せ方（jogFollowView）を使う。
//
// 地図の端の道具（parts/MapTools.jsx）: 「入れない所」（コストマップの入切）・
// 「凡例」・「左へ回す」「右へ回す」（試験準備だけ）。置き場所は
// toolsClassName / toolsStyle で親から渡せる（既定は右下）。
import { Component, lazy, Suspense, useContext, useEffect, useMemo, useRef, useState } from 'react'
import {
  onsiteMapTransform, yawToSvgDeg, quatToYaw,
  MAP_ROTATE_STEP_DEG, unrotateDelta, panelOrderOf,
  rotateViewPoint, svgViewScale, scaleBarMeters, clearRectOutside, jogFollowView,
} from '../mapGeometry.js'
import {
  fitCamera, expandCamera, panCamera, zoomCamera, wholeMapPpm, cameraToView, viewToCamera,
  ZOOM_IN_MIN_SPAN_M,
} from '../mapExtent.js'
import { useMapTrail } from './useMapTrail.js'
import { stopFromEdge, outlineDistanceFromPose, pointFill } from './nearEdge.js'
import { useSystemState } from '../ros/useSystemState.js'
import { useStopDistance } from '../ros/useStopDistance.js'
import ReasonButton from './ReasonButton.jsx'
import { JogPanelContext } from '../shell/jogPanel.js'
import { occupancyGridToPixels } from '../screens/routePreviewGeom.js'
import { costmapToPixels } from './costmapPixels.js'
import {
  MAP_GO, MAP_WARN, MAP_PIN, MAP_PIN_EDGE, MAP_PIN_VISITED, MAP_PLACE, MAP_UNKNOWN,
  ROBOT_HALF_M,
} from './mapColors.js'
import { useMapPicture } from './useMapPicture.js'
import { muteColors, wallPixels } from './mapCamColor.js'
import { readCostmapVisible, writeCostmapVisible } from './costmapVisibility.js'
import RouteArrows from './RouteArrows.jsx'
import HelpTip from './HelpTip.jsx'
import RobotMark from './RobotMark.jsx'
import { markReach } from './robotMark.js'
import PlacePinMark from './PlacePinMark.jsx'
import MapPeople from './MapPeople.jsx'
import { layoutPeople, personAt, labelSpot, PERSON_LABEL_PX } from './mapPeople.js'
import { useApproachView } from '../ros/useApproachView.js'
import { hitTestPin, handleViewPos, viewToWorld } from './placePin.js'
import {
  handleOffset, PLACE_PIN_HIT, PLACE_HANDLE_HIT, PLACE_HANDLE_LEN, PLACE_TAP_SLOP, PLACE_GRAB_SLOP, PLACE_EDGE,
} from './placeHandle.js'
import { placeName, NAME_FONT_PX } from './mapNames.js'
import MapTools, { IconRotateLeft, IconRotateRight, MAP_TOOLS_ROTATE_LEFT_LABEL, MAP_TOOLS_ROTATE_RIGHT_LABEL } from './MapTools.jsx'
import { canShow3d } from './map3dData.js'
import { HEIGHT_MAX, fitView, startView } from './map3dShape.js'
import './mapTools.css'
import { pinName, hasOwnName } from './pinName.js'
import { S20_MAP_RESET_VIEW, MAP_FOLLOW_ROBOT, MAP_FOLLOW_NO_POSE, RADAR_SELECTED } from '../i18n/screens.js'

// viewBox の基準の大きさ。実際の viewBox は枠の縦横比に合わせて片方の辺を伸ばす
// （両脇や上下を余らせない。D129）。1 単位の画面上の大きさは基準のときと同じ。
const MAP_VB_W = 340
const MAP_VB_H = 250

// 縮尺の線の長さ（CSS px 固定。何 m かの数字の方を変える）。
const SCALE_BAR_PX = 60

// ピンの当たり判定は 60 論理 px 以上（Spec-webui.md §1.2・§6.1）。
const PIN_HIT_R = 30

// ピンの印の大きさ（画面の px）: 四角の半分と、向きの方へ出る先（配電盤の三角・待機場所の家形）
const PIN_R = 12
const PIN_TIP = { panel: PIN_R + 12, home: PIN_R + 6 }
// 始点の印（画面の px）: 緑の丸・白い縁・細い黒の線の外側
const START_R = { dot: 7, edge: 9.5, line: 10.5 }

// 登録し直しの間の、元のピンの濃さ（仮のピンと見分ける）
const PIN_DIM = 0.4

// 手動操作パネル（W-6）で追っている間、この距離（viewBox の単位）より短い指の
// 揺れは「地図を動かした」と数えない（地図を押しただけで追うのをやめない）。
const JOG_PAN_SLOP = 4
const SHORT_TAP_MS = 500 // onShortTap: これより長く押したら数えない

const Map3D = lazy(() => import('./Map3D.jsx'))

class Map3DErrorBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { failed: false }
  }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch() {
    this.props.onError?.()
  }

  render() {
    return this.state.failed ? null : this.props.children
  }
}

// 機体の四角の半辺（SVG ピクセル）。実寸 0.55 m 角を地図の倍率で描く。
function robotHalfPx(t) {
  const mPerPx = t.view ? t.view.mPerPx : 1 / 24
  return ROBOT_HALF_M / mPerPx
}

export default function OnsiteMap({
  mapData,
  pins,
  robotPose,
  selectedPinId,
  onSelectPin,
  // D126: 着いたことのある配電盤の id（塗りを灰色にする。S-21 だけが渡す）。
  visitedPinIds = [],
  // 凡例に「着いた配電盤」を足す（Spec-webui.md §6.1。S-21 だけ）。
  legendVisited = false,
  ariaLabel,
  noPoseLabel,
  robotLabel,
  // 人（D155）。{ list: [{ index, x, y, selected }], ghost: {x,y}|null, onSelect, approach }。
  // onSelect がある間（人の位置での登録・呼び寄せ）は、人の印がほかの印より先に押され、
  // 見えている範囲の外の人も端に出す。無い間は追跡中の人を見せるだけ。
  // approach の間は、始めに一度だけ機体のまわりへ寄せ、終わったら元の見え方に戻す。
  people = null,
  // 2 点指示の仮のピン（D156）。{ x, y, yaw, dist, kind, number, near }。yaw は決まるまで null。
  aimPin = null,
  scanPoints,
  overlayText,
  costmapData = null,
  // 地図の下に敷くカメラの色（ros/useMapColor.js の戻り値。敷けるものが無ければ null）。
  camColor = null,
  plannedPath = [],
  // D130: plannedPath の順を「進む向き」として矢印を出す（S-14）。
  routeArrows = false,
  testId,
  // 地図に仮のピンを置く登録（D152）。null でない間だけ、地図を押すと仮のピンが立ち、
  // ピンと丸をつまめる。{ pin, near, number, locked, act }（parts/usePlacePin.js）。
  // locked の間（機体の返事や 3 択を待つ間）は仮のピンを見せたまま動かさない。
  place = null,
  // 登録し直しの間、元のピンを薄くする（id）。
  dimPinId = null,
  // 壁から離して登録したときのピンの位置（D62）。
  previewPose = null,
  // §3.10: 地図の向きを変えられるのは試験準備だけ。「左へ回す」「右へ回す」で
  // 15° ずつ。回すのは表示だけで、ピンや経路の座標は変えない。
  rotateEnabled = false,
  // D118: 機体に保存済みの会場地図の表示の向き（度。/map_session/status の
  // view_rotation_deg）。届くまで null で、その間は 0°。ユーザーが回したら
  // その向きを優先し、onRotationChange(deg) で機体へ送る（親が保存する）。
  rotationDeg = null,
  onRotationChange = null,
  // §6.1: 経路が塞がれた（BLOCKED）の間だけ、塞いでいる所を注意の黄の円で示す。
  // 位置は機体から届かないので、経路の先の最初の通れない点（コストマップの
  // 「入れない所」のセル上の最初の経路点）で出せる範囲で描く。コストマップが
  // 無いときは経路の終点に出す（いずれも blocked が立つ間だけ）。
  blocked = false,
  // 地図の上で位置を指す操作の間 true（登録・順番決め・呼び寄せ）。3D 表示を平面に戻す（F-75）
  pointing = false,
  // 教示再生（S-14）の経路の始点・終点の印。{ start, end, startLabel, endLabel }。
  // 始点＝進むの色の塗り丸、終点＝進むの色の輪（§6.1）。経路（plannedPath）の
  // 行き先の輪と同じ場所になるので、経路があるときは終点の輪は描かない
  // （名前だけ出す）。ピンの印とは別物（押せない・番号を出さない）。
  // 教示の記録中（S-12・S-13）は start と startLabel だけを渡す（D146）。
  routeEnds = null,
  // 経路の終点に行き先の輪を出すか。教示の記録中は終点＝機体のいる所なので出さない。
  destRing = true,
  // 地図の端の道具の置き場所（既定は右下。親から渡せる）。
  toolsClassName = '',
  toolsStyle = undefined,
  // 地図の左上の道具（Spec-webui §3.10。モックアップの .mapctl）: 回転を左上に置き、その後ろに画面の道具（topLeft）を並べる
  rotateTopLeft = false,
  topLeft = null,
  // D129「全体表示」の使う所のうち、ピンと機体のほかに親が渡す点（経路など）。
  extentPoints = null,
  // 別の地図を開いたら変わる値（会場地図の識別子・経路の id）。変わると合わせ直し、
  // 指で動かした状態も戻す。fitKey は経路の読み込みなど、合わせ直すだけの値。
  mapKey = '',
  fitKey = '',
  // 試験準備だけ: 機体が走った所も使う所にする。値は会場地図の識別子。
  trailId = null,
  // 試験準備だけ: 「全体表示」で、出す範囲を地図に重ねたボタンの下に入れない（#94）。
  clearButtons = false,
  // 仮のピンを置く所でないときに、地図の何も無い所を短く押した（#93）。
  onShortTap = null,
}) {
  // 占有格子ラスタ → dataURL。useRouteMap 由来の mapData.info/data。
  const [mapUrl, setMapUrl] = useState(null)
  useEffect(() => {
    if (!mapData?.info) { setMapUrl(null); return undefined }
    const { width, height } = mapData.info
    const data = mapData.data
    if (!(Array.isArray(data) || ArrayBuffer.isView(data)) || width <= 0 || height <= 0) {
      setMapUrl(null)
      return undefined
    }
    const off = document.createElement('canvas')
    off.width = width
    off.height = height
    const ctx = off.getContext('2d')
    const img = ctx.createImageData(width, height)
    img.data.set(occupancyGridToPixels(data, width, height))
    ctx.putImageData(img, 0, 0)
    setMapUrl(off.toDataURL())
    return undefined
  }, [mapData])

  // brief-MAP-COSTMAP: costmap（/global_costmap/costmap）は静的地図と解像度・原点・
  // サイズが一致しないため、info から実世界の四隅を求めて t.toPx() で SVG ピクセルへ
  // 変換してから <image> に載せる（単純に t.view の矩形に重ねると位置がずれる。
  // costmap の origin に回転が付くことは実運用上まず無いので矩形マッピングでよい）。
  // ラスタ化（canvas putImageData → dataURL）は地図ラスタと同じ手法。
  const [costmapUrl, setCostmapUrl] = useState(null)
  useEffect(() => {
    if (!costmapData?.info) { setCostmapUrl(null); return undefined }
    const { width, height } = costmapData.info
    const data = costmapData.data
    if (!(Array.isArray(data) || ArrayBuffer.isView(data)) || width <= 0 || height <= 0) {
      setCostmapUrl(null)
      return undefined
    }
    const off = document.createElement('canvas')
    off.width = width
    off.height = height
    const ctx = off.getContext('2d')
    const img = ctx.createImageData(width, height)
    img.data.set(costmapToPixels(data, width, height))
    ctx.putImageData(img, 0, 0)
    setCostmapUrl(off.toDataURL())
    return undefined
  }, [costmapData])

  // カメラの色（§6.1・F-73）。色が壁を隠さないよう、壁だけを上に描き直す。
  const camPic = useMapPicture(camColor?.picture, muteColors, true)
  const [wallUrl, setWallUrl] = useState(null)
  useEffect(() => {
    const { width, height } = mapData?.info ?? {}
    if (!camPic || !(width > 0 && height > 0) || !mapData.data?.length) { setWallUrl(null); return }
    const off = document.createElement('canvas')
    off.width = width
    off.height = height
    off.getContext('2d').putImageData(new ImageData(wallPixels(mapData.data, width, height), width, height), 0, 0)
    setWallUrl(off.toDataURL())
  }, [mapData, !!camPic])

  // 「入れない所」の入切（全地図で共通。localStorage。読めないときは既定）。
  const [costmapOn, setCostmapOn] = useState(readCostmapVisible)
  const handleCostmapToggle = () => {
    setCostmapOn((v) => writeCostmapVisible(!v))
  }

  // 地図の向き（回転表示）。機体に保存済みの向き（rotationDeg）を初期値とし、
  // ユーザーが回したらそちらを優先する（D118。S-21 は回せないので保存済みの
  // 向きのまま出す）。
  const storedSteps = typeof rotationDeg === 'number' && Number.isFinite(rotationDeg)
    ? (((Math.round(rotationDeg / MAP_ROTATE_STEP_DEG) % 24) + 24) % 24)
    : null
  const [rotSteps, setRotSteps] = useState(null)
  const effSteps = rotSteps ?? storedSteps ?? 0
  const rotDeg = effSteps * MAP_ROTATE_STEP_DEG
  const turnMap = (delta) => {
    const next = (effSteps + delta + 24) % 24
    if (jogOpen) setJogView((prev) => prev ?? cam) // W-6 で追っている間に回したら、いまの見え方で止める
    setRotSteps(next)
    onRotationChange?.(next * MAP_ROTATE_STEP_DEG)
  }
  const handleRotateLeft = () => turnMap(-1)
  const handleRotateRight = () => turnMap(1)

  // 見え方はカメラ（mapExtent.js: 枠の中央の map 座標と倍率）で持つ。
  // manual＝指やボタンで動かしたあと／follow＝「機体を追う」。どちらも null なら
  // 全体表示（使う所に合わせる。autoRef）。
  const [manual, setManual] = useState(null)
  const [follow, setFollow] = useState(null)
  const [resetSeq, setResetSeq] = useState(0)
  const autoRef = useRef({ key: null, cam: null })
  // W-6（手動操作パネル）を開いている間の見え方（D128）。開閉は shell/jogPanel.js。
  // 開く前の見え方には書かないので、どう閉じても元に戻る。
  // jogView＝指やボタンで動かしたあとの見え方。null の間は機体を追う。
  const jogOpen = !!useContext(JogPanelContext)?.isOpen
  const [jogView, setJogView] = useState(null)
  const [jogPpm, setJogPpm] = useState(null) // 追ったまま拡大・縮小したときの大きさ（#96）
  const [show3d, setShow3d] = useState(false)
  const [cut3d, setCut3d] = useState(HEIGHT_MAX)
  const [open3dView, setOpen3dView] = useState(null)
  const [fit3dView, setFit3dView] = useState(null)
  const [reset3dSeq, setReset3dSeq] = useState(0)
  const hasCamColor = !!camColor
  // 描ける端末かは、3D 地図があると分かってから一度だけ調べる
  const can3d = useMemo(() => hasCamColor && canShow3d(), [hasCamColor])
  const flatOnly = pointing || jogOpen
  useEffect(() => {
    if (show3d && (!can3d || !mapData?.info || flatOnly)) setShow3d(false)
  }, [show3d, can3d, mapData, flatOnly])
  const [clearRect, setClearRect] = useState(null) // 枠に対する割合
  const svgRef = useRef(null)
  // ピンと名前の大きさは画面上の大きさで固定する（§6.1: 当たり判定 60 論理 px・
  // 名前 15 px 以上。地図の表示倍率に引きずられないよう逆倍率をかける）。
  // displayK＝viewBox の 1 単位が何 CSS px か。縮尺の数字もこれで出す。
  // clientWidth/Height は枠線と祖先の transform（ステージの拡大）を含まない。
  const [size, setSize] = useState(null)
  const displayK = size ? svgViewScale(size.w, size.h, MAP_VB_W, MAP_VB_H) : 1
  const vbW = size ? size.w / displayK : MAP_VB_W
  const vbH = size ? size.h / displayK : MAP_VB_H
  const cx = vbW / 2
  const cy = vbH / 2
  // 枠に重ねたボタン（枠に対する割合）。印や名前をこの下に入れない。
  const [avoid, setAvoid] = useState([])
  const wrapRef = useRef(null)
  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return undefined
    const update = () => {
      const w = svg.clientWidth, h = svg.clientHeight
      if (!(w > 0 && h > 0)) return
      setSize((prev) => (prev && prev.w === w && prev.h === h ? prev : { w, h }))
      const f = svg.getBoundingClientRect()
      const next = [...wrapRef.current.querySelectorAll('.mapctl, .mapTools, [data-map-bar]')]
        .map((el) => el.getBoundingClientRect())
        .filter((r) => r.width > 0 && r.height > 0)
        .map((r) => [(r.left - f.left) / f.width, (r.top - f.top) / f.height, r.width / f.width, r.height / f.height]
          .map((v) => Math.round(v * 1000) / 1000))
      setAvoid((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
    }
    update()
    if (typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(update)
    ro.observe(svg)
    wrapRef.current.querySelectorAll('.mapctl, .mapTools, [data-map-bar]').forEach((el) => ro.observe(el))
    return () => ro.disconnect()
  }, [!!mapData?.info, !!toolsStyle])
  // W-6 に隠れていない所を、地図とパネルの実際の大きさから測る。
  // パネルの場所は別の部品（縦長は shell/useJogWinPlacement.js）が決めるので、次の描画で測る。
  useEffect(() => {
    if (!jogOpen) {
      setJogView(null)
      setJogPpm(null)
      setClearRect(null)
      return undefined
    }
    const svg = svgRef.current
    const panel = document.getElementById('jogWin')
    if (!svg || !panel) return undefined
    let raf = 0
    const measure = () => {
      raf = 0
      const f = svg.getBoundingClientRect()
      const p = panel.getBoundingClientRect()
      if (!(f.width > 0 && f.height > 0)) return
      const r = clearRectOutside(
        { x: f.left, y: f.top, w: f.width, h: f.height }, { x: p.left, y: p.top, w: p.width, h: p.height })
      setClearRect(r ? {
        x: (r.x - f.left) / f.width, y: (r.y - f.top) / f.height, w: r.w / f.width, h: r.h / f.height,
      } : null)
    }
    const schedule = () => { if (!raf) raf = requestAnimationFrame(measure) }
    schedule()
    const ro = new ResizeObserver(schedule)
    ro.observe(svg)
    ro.observe(panel)
    const mo = new MutationObserver(schedule)
    mo.observe(panel, { attributes: true, attributeFilter: ['style'] })
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      mo.disconnect()
    }
  }, [jogOpen])
  // 別の地図を開いたら、動かした状態を戻す（最初に識別子が分かっただけなら戻さない）。
  const mapKeyRef = useRef(mapKey)
  useEffect(() => {
    const prev = mapKeyRef.current
    mapKeyRef.current = mapKey
    if (prev && prev !== mapKey) {
      setManual(null)
      setJogView(null)
      setJogPpm(null)
    }
  }, [mapKey])
  // 点の色の基準（止める距離）は機体から読む。点群を描く画面だけ読みに行く（D137）
  const { ros } = useSystemState()
  const stopM = stopFromEdge(useStopDistance(ros, Array.isArray(scanPoints) && scanPoints.length > 0))
  const trail = useMapTrail(trailId, robotPose)
  const panRef = useRef(null)
  const grabRef = useRef(null) // 仮のピンをつまんでいる指 { id, part, start, off, moved, offset }
  // 実機確認（2026-09-15）: 同時に押されているポインタ（タッチ）を pointerId ごとに
  // 保持し、2本になったらピンチズームへ切り替える。1本の間はタップジェスチャー／パン。
  const pointersRef = useRef(new Map())
  const namesRef = useRef(new Map()) // 名前の置き場所の前回の結果
  const personLabelRef = useRef(null) // 「対象」を前回どちらの側に置いたか
  const pinchRef = useRef(null) // { dist, cam }（2本目が触れた瞬間の基準値）
  // ── いまの見え方 ──
  const plain = onsiteMapTransform(mapData, vbW, vbH)
  const info = plain.view ? mapData.info : null
  const frame = { w: vbW, h: vbH }
  const robot = robotPose ? { x: robotPose.x, y: robotPose.y } : null
  const marks = pins.map((p) => ({ x: p.pose?.position?.x ?? 0, y: p.pose?.position?.y ?? 0 }))
  if (robot) marks.push(robot)
  for (const p of [routeEnds?.start, routeEnds?.end]) if (p) marks.push(p)
  const usePoints = [
    ...marks,
    ...(extentPoints ?? []),
    ...trail.hull.map(([x, y]) => ({ x, y })),
  ]
  // 「全体表示」には仮のピンも入れる（置いた・動かしただけでは合わせ直さない）
  const fitPoints = place?.pin ? [...usePoints, { x: place.pin.x, y: place.pin.y }] : usePoints
  const fit = () => fitCamera({
    mapData, points: fitPoints, robot, rotDeg, frame, k: displayK, marks, clearRange: clearButtons,
    avoid: avoid.map(([x, y, w, h]) => ({ x: x * vbW, y: y * vbH, w: w * vbW, h: h * vbH })),
  })
  // 合わせ直すきっかけ。走っているだけでは変わらないものだけを並べる。
  const autoKey = [
    resetSeq, mapKey, fitKey, trail.id, rotDeg, size?.w, size?.h, !!robot, robotPose?.frame,
    pins.map((p) => `${p.id}:${p.pose?.position?.x}:${p.pose?.position?.y}`).join(','),
    JSON.stringify(avoid),
  ].join('|')
  let auto = autoRef.current.cam
  if (info && size) {
    // 指で触れている間と W-6 の間は変えない（閉じたあとに必要な分だけ直す）
    const held = jogOpen || pointersRef.current.size > 0 || manual || follow
    if (!auto || (!held && autoRef.current.key !== autoKey)) {
      auto = fit()
      autoRef.current = { key: autoKey, cam: auto }
    } else if (!held) {
      auto = expandCamera({ cam: auto, mapData, points: usePoints, rotDeg, frame, k: displayK })
      autoRef.current = { key: autoKey, cam: auto }
    }
  }
  if (info && !auto) auto = fit() // 枠を測る前の 1 回だけ
  const toView = (cam) => cameraToView(info, frame, cam)
  const canFollow = !!(info && robotPose && robotPose.frame !== 'odom')
  useApproachView({
    active: !!people?.approach, robot: canFollow ? robot : null, frame: size ? frame : null,
    manual, follow, mapKey, setManual, setFollow,
  })
  // 「機体を追う」と W-6 の寄せ方は同じ処理。位置が地図の座標で分かるときだけ寄せる。
  // base.zoomed（人が拡大・縮小した）なら、その大きさのまま寄せる。
  const followCamera = (clear, base) => {
    const v = jogFollowView({
      mapData, viewW: vbW, viewH: vbH, pose: robotPose, clear, rotDeg,
      baseZoom: toView(base).zoom,
      keepZoom: !!base.zoomed,
      maxZoom: (Math.min(vbW, vbH) / ZOOM_IN_MIN_SPAN_M) * info.resolution
        / Math.min(vbW / info.width, vbH / info.height),
    })
    return v ? viewToCamera(info, frame, v) : null
  }
  let cam = null
  let jogCam = null
  if (info) {
    const base = manual
      ?? (follow && canFollow ? followCamera({ x: 0, y: 0, w: vbW, h: vbH }, follow) : null)
      ?? auto
    jogCam = jogOpen && !jogView && clearRect && robotPose?.frame === 'map'
      ? followCamera({
        x: clearRect.x * vbW, y: clearRect.y * vbH, w: clearRect.w * vbW, h: clearRect.h * vbH,
      }, jogPpm ? { ...base, ppm: jogPpm, zoomed: true } : base)
      : null
    cam = (jogOpen ? (jogView ?? jogCam) : null) ?? base
  }
  // 指・ホイールで見え方を変える。W-6 の間は開く前の状態を残して別に持つ。
  function updateView(fn) {
    if (jogOpen) {
      setJogView((prev) => fn(prev ?? cam))
    } else {
      setManual((prev) => fn(prev ?? cam))
      setFollow(null)
    }
  }
  // 拡大・縮小は、機体を追っている間は追ったまま大きさだけ変える（#96）。
  function zoomView(fn) {
    if (jogOpen ? jogCam : follow && canFollow && !manual) {
      if (jogOpen) setJogPpm((prev) => fn(prev ? { ...cam, ppm: prev } : cam).ppm)
      else setFollow((prev) => ({ ...fn(prev?.zoomed ? prev : cam), zoomed: true }))
    } else {
      updateView(fn)
    }
  }
  const zoomFloor = () => Math.min(wholeMapPpm(info, rotDeg, frame), auto.ppm)
  const view = cam ? toView(cam) : null
  const t = view
    ? onsiteMapTransform(mapData, vbW, vbH, 24, 0, { zoom: view.zoom, panX: view.pan.x, panY: view.pan.y })
    : plain
  const hasMap = !!(mapUrl && t.view)
  const following = jogOpen ? !jogView && canFollow : !!follow && canFollow

  // 登録をやめた・終わったら、つまんでいた指を忘れる
  const placing = place != null
  useEffect(() => {
    if (!placing) grabRef.current = null
  }, [placing])
  // 地図・しきい値・表示の向きが変わったら、自分で回していない仮のピンの向きを決め直す
  const placeAct = place?.act
  useEffect(() => {
    placeAct?.({ type: 'refresh' }, rotDeg)
  }, [placeAct, mapData, place?.params, rotDeg])

  // ブラウザの clientX/clientY → SVG viewBox 座標。
  //
  // 実機確認（2026-09-15）: 「地図タップの位置が実際にタップした場所とずれる」
  // 不具合の原因。旧実装は getScreenCTM() の逆変換を使っていたが、このアプリは
  // shell/FixedStage.jsx が #app 全体を transform: scale(var(--stage-scale)) で
  // 画面に合わせて拡大する作りで（タブレットでは --stage-scale がほぼ確実に1以外）、
  // getScreenCTM() がこの手の祖先要素の CSS transform を正しく合成するかはブラウザ
  // 実装に依存する（デスクトップ Chrome では偶然正しく見えていた）。
  // getBoundingClientRect() は祖先の transform を含めた最終的な画面上の矩形を
  // 返すので、そこから viewBox の既定レターボックス（xMidYMid meet）を手計算する
  // 方が実装依存が無く確実。
  function clientToViewBox(clientX, clientY) {
    const svg = svgRef.current
    if (!svg) return null
    const rect = svg.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    const scale = svgViewScale(rect.width, rect.height, vbW, vbH)
    const drawW = vbW * scale, drawH = vbH * scale
    const offX = rect.left + (rect.width - drawW) / 2
    const offY = rect.top + (rect.height - drawH) / 2
    return [(clientX - offX) / scale, (clientY - offY) / scale]
  }

  function toViewBox(e) {
    return clientToViewBox(e.clientX, e.clientY)
  }

  // map の点 → 回した後の画面の px
  const screenPx = (x, y) => rotateViewPoint(...t.toPx(x, y), cx, cy, rotDeg).map((v) => v * displayK)

  // ── 仮のピン（D152）── 当たりの大きさと丸の長さは画面の px。丸の位置は viewBox の座標
  const placePin = place && t.view ? place.pin : null
  const placeView = placePin ? rotateViewPoint(...t.toPx(placePin.x, placePin.y), cx, cy, rotDeg) : null
  const placeHandleAt = (offset) => handleViewPos(
    placeView, placePin.yaw + offset, { info, rotDeg, lengthPx: PLACE_HANDLE_LEN / displayK })
  // 回している間は、つまんだときのずれのまま（指の下から丸が逃げないように）
  let placeOffset = 0
  if (placePin) {
    placeOffset = placePin.grab?.part === 'rotate' && grabRef.current
      ? grabRef.current.offset
      : handleOffset((d) => placeHandleAt(d).map((v) => v * displayK), {
        w: vbW * displayK,
        h: vbH * displayK,
        avoid: avoid.map(([x, y, w, h]) => ({
          x: x * vbW * displayK, y: y * vbH * displayK, w: w * vbW * displayK, h: h * vbH * displayK,
        })),
      })
  }
  const placeHandle = placePin ? placeHandleAt(placeOffset) : null
  const worldAt = (vb) => viewToWorld(vb, { info, view: t.view, rotDeg, cx, cy })
  const screenDist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) * displayK

  // ── 人（D155）── 印の大きさも押せる範囲も画面の px
  const frameRect = (r) => ({ x: r.x * vbW * displayK, y: r.y * vbH * displayK, w: r.w * vbW * displayK, h: r.h * vbH * displayK })
  const peopleOpts = {
    frame: { w: vbW * displayK, h: vbH * displayK },
    // 手動操作パネル（W-6）の下には置かない
    area: frameRect(jogOpen && clearRect ? clearRect : { x: 0, y: 0, w: 1, h: 1 }),
    avoid: avoid.map(([x, y, w, h]) => frameRect({ x, y, w, h })),
  }
  const pickPerson = people?.onSelect ?? null
  const peopleOnScreen = (people?.list ?? []).map((p) => {
    const [x, y] = screenPx(p.x, p.y)
    return { key: p.index ?? 0, number: p.index == null ? null : p.index + 1, selected: p.selected, person: p, x, y }
  })
  const placedPeople = pickPerson ? layoutPeople(peopleOnScreen, peopleOpts) : peopleOnScreen
  const selPerson = placedPeople.find((p) => p.selected)
  const personLabel = selPerson ? labelSpot(selPerson, placedPeople, {
    ...peopleOpts, width: PERSON_LABEL_PX * RADAR_SELECTED.length, prev: personLabelRef.current,
  }) : null
  personLabelRef.current = personLabel?.side ?? null

  function startGrab(id, pos) {
    if (!placePin || place.locked) return false
    const part = hitTestPin(pos, {
      pinView: placeView, handleView: placeHandle, handleR: PLACE_HANDLE_HIT / displayK, pinR: PLACE_PIN_HIT / displayK,
    })
    if (!part) return false
    grabRef.current = {
      id, part, start: pos, moved: false, offset: placeOffset, off: [placeView[0] - pos[0], placeView[1] - pos[1]],
    }
    place.act({ type: 'grab', part, ...worldAt(pos) }, rotDeg)
    return true
  }

  function moveGrab(pos) {
    const g = grabRef.current
    if (!placePin || place.locked) return
    if (!g.moved && screenDist(pos, g.start) < PLACE_GRAB_SLOP) return
    g.moved = true
    if (g.part === 'rotate') {
      // ピンの真上では向きが定まらない
      if (screenDist(pos, placeView) < PLACE_EDGE) return
      place.act({ type: 'drag', ...worldAt(pos) }, rotDeg)
      return
    }
    // ピンの中心は枠の外へ出さない（離したあとにつまめなくなる）
    const m = PLACE_EDGE / displayK
    const inFrame = (v, off, size) => Math.min(Math.max(v + off, m), size - m) - off
    place.act({
      type: 'drag', ...worldAt([inFrame(pos[0], g.off[0], vbW), inFrame(pos[1], g.off[1], vbH)]),
    }, rotDeg)
  }

  function endGrab(type) {
    grabRef.current = null
    place?.act({ type }, rotDeg)
  }

  // 何も無い所を押した。まだ無ければ置き、あればそこへ動かす（回した向きは保つ）
  function tapPlace(pos) {
    place.act({ type: place.pin ? 'moveTo' : 'place', kind: place.kind, ...worldAt(pos) }, rotDeg)
  }

  function handleWheel(e) {
    if (!t.view || grabRef.current) return
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15
    const floor = zoomFloor()
    zoomView((c) => zoomCamera(c, factor, frame, floor))
  }

  function pointerDist(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y)
  }

  function handlePointerDown(e) {
    const vb = toViewBox(e)
    // 人の印はほかのどの印より先。離すまでに動いたら地図の移動なので、選ぶのは離したとき
    const person = pickPerson && vb && pointersRef.current.size === 0 && !(e.button > 0)
      ? personAt(placedPeople, vb.map((v) => v * displayK)) : null
    if (!t.view && !person) return
    // ピンを押したときはポインタキャプチャもパンも始めない。キャプチャを取ると
    // click が svg へ再送出され、ピンの onClick（選択）が届かなくなる
    // （Spec-webui §3.10「ピンを押すと吹き出し」、§3.11「ピンを押して行き先」）。
    // 仮のピンを置く間は登録済みのピンを選ばないので、その上も地図と同じに扱う。
    if (!place && !person && e.target.closest?.('[data-testid*="-map-pin-"]')) return
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* noop */ }
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    // 実機確認（2026-09-15）: タブレットでピンチズームができない不具合の対策。
    // 従来 onWheel（マウスホイール）しか無く、タッチのピンチ操作を一切見ていなかった。
    if (pointersRef.current.size === 2) {
      // 2本目が触れた: 置く・つまむ・パンは中断してピンチへ切り替える（仮のピンは元の所へ）。
      if (grabRef.current) endGrab('revert')
      panRef.current = null
      const [a, b] = [...pointersRef.current.values()]
      pinchRef.current = { dist: pointerDist(a, b), cam }
      return
    }
    if (pointersRef.current.size > 2) return
    const pos = vb
    if (!pos) return
    if (person) {
      panRef.current = { last: pos, start: pos, moved: false, person: person.person }
      return
    }
    if (startGrab(e.pointerId, pos)) return
    panRef.current = { last: pos, start: pos, moved: false, tap: placing && !place.locked && !(e.button > 0),
      shortTap: !placing && onShortTap && !(e.button > 0) ? e.timeStamp : null }
  }

  function handlePointerMove(e) {
    if (!t.view && !panRef.current?.person) return
    if (pointersRef.current.has(e.pointerId)) {
      pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    }
    if (pointersRef.current.size === 2 && pinchRef.current) {
      const [a, b] = [...pointersRef.current.values()]
      if (pinchRef.current.dist > 0) {
        const factor = pointerDist(a, b) / pinchRef.current.dist
        const next = zoomCamera(pinchRef.current.cam, factor, frame, zoomFloor())
        zoomView((c) => ({ ...c, ppm: next.ppm }))
      }
      return
    }
    const pos = toViewBox(e)
    if (!pos) return
    if (grabRef.current) {
      if (grabRef.current.id === e.pointerId) moveGrab(pos)
    } else if (panRef.current) {
      const [lx, ly] = panRef.current.last
      const dx = pos[0] - lx, dy = pos[1] - ly
      if ((placing || panRef.current.person || panRef.current.shortTap != null) && !panRef.current.moved && screenDist(pos, panRef.current.start) <= PLACE_TAP_SLOP) return
      if ((following || (jogOpen && !jogView)) && !panRef.current.moved && Math.hypot(dx, dy) < JOG_PAN_SLOP) return
      panRef.current = { ...panRef.current, last: pos, moved: true }
      if (!t.view) return
      // カメラは画面の向きで動かすので、回した地図でも指と同じ向きに動く（H2-2）。
      updateView((c) => panCamera(info, rotDeg, c, dx, dy))
    }
  }

  function handlePointerUp(e) {
    pointersRef.current.delete(e.pointerId)
    if (pointersRef.current.size < 2) pinchRef.current = null
    const pan = panRef.current
    panRef.current = null
    if (grabRef.current) {
      if (grabRef.current.id === e.pointerId) endGrab('release')
    } else if (pan?.person) {
      if (!pan.moved) pickPerson?.(pan.person)
    } else if (pan?.tap && !pan.moved && place && !place.locked && t.view) {
      tapPlace(pan.start)
    } else if (pan?.shortTap != null && !pan.moved && e.timeStamp - pan.shortTap <= SHORT_TAP_MS) {
      onShortTap?.()
    }
  }

  function handlePointerCancel(e) {
    pointersRef.current.delete(e.pointerId)
    if (pointersRef.current.size < 2) pinchRef.current = null
    panRef.current = null
    if (grabRef.current?.id === e.pointerId) endGrab('revert')
  }

  function handleResetView() {
    if (show3d) {
      setReset3dSeq((n) => n + 1)
      return
    }
    if (jogOpen) {
      setJogView(fit())
      return
    }
    setManual(null)
    setFollow(null)
    setResetSeq((n) => n + 1)
  }

  function handle3dToggle() {
    if (show3d) {
      setShow3d(false)
      return
    }
    if (!can3d || flatOnly || !cam) return
    // 「全体表示」は、斜めから見て使う所が全部入る大きさ（端のボタンと名前の分を空ける）
    const [w3, h3] = [vbW * displayK, vbH * displayK]
    const bars = avoid.filter(([, y]) => y > 0.5).map(([, y]) => y)
    const whole = fitView(usePoints.map((p) => [p.x, p.y]), w3, h3, {
      rotDeg,
      maxPpm: fit().ppm * displayK,
      inset: { l: 60, r: 60, t: 70, b: (bars.length ? (1 - Math.min(...bars)) * h3 : 0) + 24 },
    })
    setFit3dView(whole)
    // 指で動かした・機体を追っているときは、いま見ている所から始める
    setOpen3dView((!manual && !follow && whole)
      || startView({ x: cam.x, y: cam.y, ppm: cam.ppm * displayK, rotDeg }))
    setCut3d(HEIGHT_MAX)
    setShow3d(true)
    onSelectPin?.(null)
  }

  function handleFollow() {
    if (jogOpen) {
      setJogView(null)
      setJogPpm(null)
      return
    }
    setManual(null)
    if (follow) {
      setFollow(null)
      setResetSeq((n) => n + 1)
    } else {
      setFollow(cam)
    }
  }

  // brief-MAP-COSTMAP: costmap の world 矩形（origin と origin+width*res /
  // +height*res）を toPx() で対角 2 点に落とし、SVG は y が下向き（worldToCanvas が
  // 上下反転済み）なので min/abs で <image> の矩形にする。
  const worldRect = (x, y, w, h) => {
    const [x0, y0] = t.toPx(x, y)
    const [x1, y1] = t.toPx(x + w, y + h)
    return { x: Math.min(x0, x1), y: Math.min(y0, y1), width: Math.abs(x1 - x0), height: Math.abs(y1 - y0) }
  }
  let costmapRect = null
  if (costmapUrl && costmapData?.info && costmapOn) {
    const info = costmapData.info
    costmapRect = worldRect(info.origin.position.x, info.origin.position.y,
      info.width * info.resolution, info.height * info.resolution)
  }

  // §6.1: 経路が塞がれた（BLOCKED）の間だけ、塞いでいる所を注意の黄の円で示す。
  // 塞いでいる場所の機体値が届かないので、経路の先の最初の通れない点
  // （コストマップの 99・100 セル上の最初の経路点）で出す。コストマップが無い
  // 場合は経路の終点に出す。
  let blockedPoint = null
  if (blocked && plannedPath.length > 0 && costmapData?.info) {
    const info = costmapData.info
    const data = costmapData.data
    if ((Array.isArray(data) || ArrayBuffer.isView(data)) && info.resolution > 0
      && info.origin?.position) {
      const yaw = quatToYaw(info.origin.orientation)
      const cos = Math.cos(-yaw), sin = Math.sin(-yaw)
      for (const p of plannedPath) {
        const dx = p.x - info.origin.position.x
        const dy = p.y - info.origin.position.y
        const gx = Math.floor((dx * cos - dy * sin) / info.resolution)
        const gy = Math.floor((dx * sin + dy * cos) / info.resolution)
        if (gx < 0 || gy < 0 || gx >= info.width || gy >= info.height) continue
        const v = data[gy * info.width + gx]
        if (v === 99 || v === 100) { blockedPoint = p; break }
      }
    }
  }
  if (!blockedPoint && blocked && plannedPath.length > 0) {
    blockedPoint = plannedPath[plannedPath.length - 1]
  }

  // brief-onsite-ux2 F-6/F-7: `${testId}-map` は「地図タブに地図 SVG が
  // マウントされているか」を e2e から直接見るための testid（F-6 の表示ゲート、
  // F-7 の重なり判定の両方が使う）。他の子要素（-map-raster / -map-pin-<id> /
  // -map-robot / -map-no-pose）と同じ `${testId}-map-*` 系列に揃える。
  //
  // brief-MAPTAP-FRONTEND: 戻り値は <svg> 単体でなくフラグメントにし、<svg> の
  // 外にツールバー（全体表示ボタン＋縮尺表示＋地図の端の道具）を置く。呼び出し元は
  // .mapWrap div でラップしているのでレイアウトは崩れない。
  //
  // 縮尺表示: 画面上の線（SCALE_BAR_PX）が何 m かを出す（ズームしても正直な値に
  // なるようバー幅は固定・ラベル側を変える）。t.view.mPerPx は viewBox の 1 単位
  // あたりの m なので、SVG の表示倍率 displayK で CSS px に直す。
  const scaleBarM = t.view ? scaleBarMeters(SCALE_BAR_PX, t.view.mPerPx, displayK) : null
  const scaleLabel = scaleBarM == null ? null
    : scaleBarM >= 1 ? `${scaleBarM.toFixed(1)}m` : `${(scaleBarM * 100).toFixed(0)}cm`
  const showDestRing = destRing && plannedPath.length > 0
  const destPoint = showDestRing ? plannedPath[plannedPath.length - 1] : null
  const routeStart = routeEnds?.start ?? null
  const routeEnd = routeEnds?.end ?? null
  const robotHalf = robotHalfPx(t) * displayK // 画面の px
  const pxPerM = robotHalf / ROBOT_HALF_M
  // map の向き → 地図の画像の上での角度（地図の原点が回っている分を引く）
  const toMapDeg = (yaw) => yawToSvgDeg(yaw - (info ? quatToYaw(info.origin.orientation) : 0))

  // ── 印の名前（D145）── 機体と重なるときは重ならない側へ移す。前回の側を覚えておき、
  // 境目で行き来させない（決まりは labelPlace.js）。計算は回した後の画面の px で行う。
  const robotOnScreen = robotPose ? {
    x: screenPx(robotPose.x, robotPose.y)[0],
    y: screenPx(robotPose.x, robotPose.y)[1],
    yaw: robotPose.yaw - (rotDeg * Math.PI) / 180,
    half: markReach(robotHalf),
  } : null
  const nameBounds = { x: 0, y: 0, w: vbW * displayK, h: vbH * displayK }
  const nameMarks = pins.map((pin) => {
    const home = pin.kind === 'HOME'
    const deg = yawToSvgDeg(pin.pose?.orientation ? quatToYaw(pin.pose.orientation) : 0) + rotDeg
    return {
      key: `pin-${pin.id}`, pin, x: pin.pose?.position?.x ?? 0, y: pin.pose?.position?.y ?? 0, half: PIN_R,
      outline: [[home ? PIN_TIP.home : PIN_TIP.panel, 0], [-PIN_R, PIN_R], [-PIN_R, -PIN_R], [PIN_R, PIN_R], [PIN_R, -PIN_R]]
        .map(([x, y]) => rotateViewPoint(x, y, 0, 0, deg)),
      // D145・D150: 自動の名前には番号が入っているので、番号を添えるのは付けた名前だけ
      name: pinName(pin, pins), number: home || !hasOwnName(pin) ? null : panelOrderOf(pins, pin.id),
      testId: `${testId}-map-pin-label-${pin.id}`,
    }
  })
  if (routeStart && routeEnds.startLabel) {
    nameMarks.push({ key: 'route-start', ...routeStart, half: START_R.line, name: routeEnds.startLabel, testId: `${testId}-map-route-start-label` })
  }
  if (routeEnd && routeEnds.endLabel) {
    // 終点の輪は地図の倍率で描く（半径 8・線 3）
    nameMarks.push({ key: 'route-end', ...routeEnd, half: 9.5 * displayK, name: routeEnds.endLabel, testId: `${testId}-map-route-end-label` })
  }
  const placed = new Map()
  for (const m of nameMarks) {
    const [x, y] = screenPx(m.x, m.y)
    placed.set(m.key, placeName({
      mark: { x, y, half: m.half, outline: m.outline }, name: m.name, number: m.number ?? null,
      robot: robotOnScreen, bounds: nameBounds, prev: namesRef.current.get(m.key) ?? null,
    }))
  }
  namesRef.current = placed
  return (
    <div className="mapWrapInner" ref={wrapRef}>
    <svg
      ref={svgRef}
      viewBox={`0 0 ${vbW} ${vbH}`}
      aria-label={ariaLabel}
      data-testid={`${testId}-map`}
      // 実機確認（2026-09-15）: パン・ピンチズームは JS 側（pointer イベント）で
      // 自前実装しているので、ブラウザの既定タッチ処理は常に止める
      // （pan-y だけでも許すと、ブラウザ既定のスクロールと自前パンが
      // 競合しうる）。
      style={{ cursor: placing && !place.pin ? 'crosshair' : 'grab', touchAction: 'none', visibility: show3d ? 'hidden' : undefined }}
      onWheel={handleWheel}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
    >
      {/* 未探索と地図の外側は床の白と見分けられる薄い灰（D117。§6.1）。 */}
      <rect width={vbW} height={vbH} fill={MAP_UNKNOWN} />
      {/* 地図の向き（回転表示）のグループ。回すのは表示だけ。 */}
      <g transform={rotDeg ? `rotate(${rotDeg} ${cx} ${cy})` : undefined}>
      {hasMap ? (
        <image
          x={t.view.offX}
          y={t.view.offY}
          width={t.view.drawW}
          height={t.view.drawH}
          href={mapUrl}
          data-testid={`${testId}-map-raster`}
        />
      ) : null}

      {hasMap && camPic && wallUrl ? (
        <>
          <image
            {...worldRect(camPic.origin_x, camPic.origin_y,
              camPic.width * camPic.resolution, camPic.height * camPic.resolution)}
            preserveAspectRatio="none" href={camPic.url} data-testid={`${testId}-map-camcolor`}
          />
          <image
            x={t.view.offX} y={t.view.offY} width={t.view.drawW} height={t.view.drawH}
            href={wallUrl} data-testid={`${testId}-map-walls`}
          />
        </>
      ) : null}

      {costmapRect ? (
        // Nav2 のグローバル costmap の「入れない所」（99・100 のセル）だけを
        // 薄い灰で重ねる（地図ラスタより上・ピンより下のレイヤ）。
        <image
          x={costmapRect.x}
          y={costmapRect.y}
          width={costmapRect.width}
          height={costmapRect.height}
          href={costmapUrl}
          data-testid={`${testId}-map-costmap`}
        />
      ) : null}

      {!show3d && Array.isArray(scanPoints) && scanPoints.length > 0 ? (
        // MAP-SCAN: LiDAR の生スキャン（/scan_filtered、base_link 相対）を
        // baseToWorld() で map 座標に変換した点群。壁より濃い灰で描き、
        // 外形から止める距離の 2 倍より近い点は注意の黄（§6.1・D137）。
        // 機体・ピン・経路の番号や形を隠さないよう、それらより下に描く。
        // 各点を個別 <circle> にする素朴な実装でよい（360 点程度なら SVG でも軽い）。
        <g data-testid={`${testId}-map-scan`}>
          {scanPoints.map((p, i) => {
            const [px, py] = t.toPx(p.x, p.y)
            // 機体の向きを使い、外形の一番近い面からの距離で塗る（D137）
            const dist = robotPose ? outlineDistanceFromPose(p, robotPose) : Infinity
            const fill = pointFill(dist, stopM)
            return <circle key={i} cx={px} cy={py} r={1.2} fill={fill} />
          })}
        </g>
      ) : null}

      {plannedPath.length > 0 ? (
        // 直近の Nav2 グローバル経路（/plan）。地図ラスタ・costmap より上、
        // ピンより下のレイヤ。進むの色の折れ線で描く。
        <polyline
          points={plannedPath.map((p) => t.toPx(p.x, p.y).join(',')).join(' ')}
          fill="none"
          stroke={MAP_GO}
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          data-testid={`${testId}-map-path`}
        />
      ) : null}

      {routeArrows && plannedPath.length > 1 ? (
        <RouteArrows
          points={plannedPath.map((p) => t.toPx(p.x, p.y))}
          displayK={displayK}
          testId={testId}
        />
      ) : null}

      {destPoint ? (
        // 行き先の輪（進むの色の輪）。経路の終点に描く。
        <circle
          cx={t.toPx(destPoint.x, destPoint.y)[0]}
          cy={t.toPx(destPoint.x, destPoint.y)[1]}
          r={8}
          fill="none"
          stroke={MAP_GO}
          strokeWidth={3}
          data-testid={`${testId}-map-dest`}
        />
      ) : null}

      {routeStart ? (
        // 始点（進むの色の塗り丸に、機体と同じ白い縁と細い黒の線）。名前は機体より手前に別に描く。
        // 終点の輪は経路の行き先の輪
        // （plannedPath の終点）と同じ場所に出るのでここでは描かない。経路が
        // 無いときだけ終点の輪も出す。
        <>
          <g
            transform={`translate(${t.toPx(routeStart.x, routeStart.y).join(' ')}) scale(${1 / displayK})`}
            data-testid={`${testId}-map-route-start`}
          >
            <circle r={START_R.line} fill={MAP_PIN} />
            <circle r={START_R.edge} fill={MAP_PIN_EDGE} />
            <circle r={START_R.dot} fill={MAP_GO} />
          </g>
          {/* D130: 始点へ向かう間は行き先の輪が始点に出るので、終点の輪も残す */}
          {routeEnd && (routeEnds.keepEnd || !destPoint) ? (
            <circle
              cx={t.toPx(routeEnd.x, routeEnd.y)[0]}
              cy={t.toPx(routeEnd.x, routeEnd.y)[1]}
              r={6} fill="none" stroke={MAP_GO} strokeWidth={3}
              data-testid={`${testId}-map-route-end`}
            />
          ) : null}
        </>
      ) : null}

      {blockedPoint ? (
        // §6.1: 経路が塞がれた所（注意の黄の円・点線の縁）。BLOCKED の間だけ。
        <circle
          cx={t.toPx(blockedPoint.x, blockedPoint.y)[0]}
          cy={t.toPx(blockedPoint.x, blockedPoint.y)[1]}
          r={14}
          fill={MAP_WARN}
          fillOpacity={0.45}
          stroke="#a88a00"
          strokeWidth={2.5}
          strokeDasharray="5 4"
          data-testid={`${testId}-map-blocked`}
        />
      ) : null}

      {pins.map((pin) => {
        const [px, py] = t.toPx(pin.pose?.position?.x ?? 0, pin.pose?.position?.y ?? 0)
        const sel = pin.id === selectedPinId
        const home = pin.kind === 'HOME'
        // 向きが分かる形（§6.1・D63）。配電盤は順番の番号を印の中に出す（D67）。
        const order = home ? null : panelOrderOf(pins, pin.id)
        const pinYaw = pin.pose?.orientation
          ? quatToYaw(pin.pose.orientation)
          : 0
        const pinDeg = yawToSvgDeg(pinYaw)
        // 選んでいるものは反転（中立の色同士の反転）。
        const visited = !home && visitedPinIds.includes(pin.id)
        const fill = sel ? MAP_PIN_EDGE : (visited ? MAP_PIN_VISITED : MAP_PIN)
        const edge = sel ? MAP_PIN : MAP_PIN_EDGE
        const textFill = sel ? MAP_PIN : MAP_PIN_EDGE
        // 仮のピンを置く間は、登録済みのピンを選ばない（D152）。
        const selectable = !placing
        const r = PIN_R
        return (
          <g
            key={pin.id}
            className={`${testId}-map-pin${sel ? ' sel' : ''}`}
            transform={`translate(${px} ${py})`}
            role="button"
            tabIndex={selectable ? 0 : -1}
            data-testid={`${testId}-map-pin-${pin.id}`}
            opacity={pin.id === dimPinId ? PIN_DIM : undefined}
            onClick={selectable ? () => onSelectPin(pin.id) : undefined}
            onKeyDown={(e) => {
              if (!selectable) return
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault(); onSelectPin(pin.id)
              }
            }}
          >
            <g transform={`scale(${1 / displayK})`}>
            {/* 当たり判定は 60 論理 px 以上（透明の大きな円で確保する） */}
            <circle r={PIN_HIT_R} fill="#ffffff" fillOpacity="0" />
            {/* 向きが分かる形: 待機場所＝向きの方へ尖った家形、配電盤＝四角に
                向きの三角。回転は機体の向きが分かるよう付ける。 */}
            <g transform={`rotate(${pinDeg})`}>
              {home ? (
                <path
                  d={`M${PIN_TIP.home} 0 L${r - 2} ${-r} H${-r} V${r} H${r - 2} Z`}
                  fill={fill}
                  stroke={edge}
                  strokeWidth={2}
                  strokeLinejoin="round"
                />
              ) : (
                <>
                  <rect
                    x={-r} y={-r} width={2 * r} height={2 * r} rx={3}
                    fill={fill} stroke={edge} strokeWidth={2}
                    data-testid={`${testId}-map-pin-shape-${pin.id}`}
                  />
                  <path
                    d={`M${r + 1} ${-r + 2} L${PIN_TIP.panel} 0 L${r + 1} ${r - 2} Z`}
                    fill={fill} stroke={edge} strokeWidth={2} strokeLinejoin="round"
                  />
                </>
              )}
            </g>
            {/* 番号はピンの向き・地図の回転に関わらず正立（モックアップ。UIR-F4）。
                地図の回転（rotDeg）を打ち消す。名前は機体より手前に別に描く */}
            <g transform={rotDeg ? `rotate(${-rotDeg})` : undefined} data-testid={`${testId}-map-pin-upright-${pin.id}`}>
              {!home && order != null ? (
                <text
                  y={4} textAnchor="middle" fontSize="13" fontWeight="700" fill={textFill}
                  data-testid={`${testId}-map-pin-order-${pin.id}`}
                >
                  {order}
                </text>
              ) : null}
            </g>
            </g>
          </g>
        )
      })}

      {robotPose ? (
        // 押すのは下のピンに通す（機体が上にいるピンも選べるように）
        <g
          className={`${testId}-map-robot`}
          transform={`translate(${t.toPx(robotPose.x, robotPose.y).join(' ')}) rotate(${yawToSvgDeg(robotPose.yaw)}) scale(${1 / displayK})`}
          pointerEvents="none"
          data-testid={`${testId}-map-robot`}
        >
          <title>{robotLabel}</title>
          {/* 先端は +x（map の yaw 0 の向き）。yawToSvgDeg は yaw 0 を rotate(0) にするので、
              ピン（+x の三角）と揃う。 */}
          <RobotMark
            half={robotHalf}
            footprintTestId={`${testId}-map-robot-footprint`}
            headTestId={`${testId}-map-robot-head`}
          />
        </g>
      ) : (
        <text x={cx} y={cy} textAnchor="middle" fill="#9aa4b2" fontSize="11" data-testid={`${testId}-map-no-pose`}>
          {noPoseLabel}
        </text>
      )}

      {/* 印の名前。機体より手前に描く。輪郭で浮かせる（モックアップの流儀）。側が替わるときは
          key で作り直し、薄く現れる（.mapName。飛んで見えない）。ピンの名前を押すとピンを選ぶ */}
      {nameMarks.map((m) => {
        const n = placed.get(m.key)
        const sel = m.pin && m.pin.id === selectedPinId
        return (
          <g
            key={`${m.key}:${n.side}:${n.withNumber}`}
            className="mapName"
            transform={`translate(${t.toPx(m.x, m.y).join(' ')}) scale(${1 / displayK}) rotate(${-rotDeg})`}
            pointerEvents={m.pin ? undefined : 'none'}
            opacity={m.pin && m.pin.id === dimPinId ? PIN_DIM : undefined}
            onClick={m.pin && !placing ? () => onSelectPin(m.pin.id) : undefined}
          >
            <text
              x={n.x} y={n.y} textAnchor={n.anchor} fontSize={NAME_FONT_PX} fontWeight="700"
              fill={sel ? MAP_PIN_EDGE : MAP_PIN}
              stroke={sel ? MAP_PIN : MAP_PIN_EDGE} strokeWidth={3} paintOrder="stroke" strokeLinejoin="round"
              data-side={n.side}
              data-testid={m.testId}
            >
              {n.text}
            </text>
          </g>
        )
      })}

      {overlayText ? (
        // WS-9Y: slam_toolbox の再起動待ち（discard_map）／読み直し待ち
        // （reload。最大 45s+30s）の間、地図が無反応に見えるのを防ぐ。
        // 全面の帯は回転の外側（画面の全体）で出す。回転の内側だと四隅が
        // 覆えず地図の回転ごと斜めに欠ける（H2-2）。
        <g data-testid={`${testId}-map-overlay`}
          transform={rotDeg ? `rotate(${-rotDeg} ${cx} ${cy})` : undefined}>
          <rect width={vbW} height={vbH} fill="#000" opacity={0.6} />
          <text x={cx} y={cy} textAnchor="middle" fill="#fff" fontSize="13">
            {overlayText}
          </text>
        </g>
      ) : null}

      {previewPose ? (
        // D62: 壁から離して登録したときのピン（中立の色の反転・点線の縁）。
        <g
          transform={`translate(${t.toPx(previewPose.x, previewPose.y)[0]} ${t.toPx(previewPose.x, previewPose.y)[1]}) rotate(${yawToSvgDeg(previewPose.yaw)})`}
          data-testid={`${testId}-map-preview`}
        >
          <circle r={9} fill={MAP_PIN_EDGE} stroke={MAP_PIN} strokeWidth={2} strokeDasharray="4 2" />
          <line x1={0} y1={0} x2={16} y2={0} stroke={MAP_PIN} strokeWidth={3} strokeLinecap="round" />
        </g>
      ) : null}

      {aimPin ? (
        <g
          transform={`translate(${t.toPx(aimPin.x, aimPin.y).join(' ')}) scale(${1 / displayK})`}
          pointerEvents="none"
          data-testid={`${testId}-map-aim`}
        >
          {aimPin.yaw != null ? (
            // 記録した所から、人のいる所まで
            <g transform={`rotate(${toMapDeg(aimPin.yaw)})`} strokeLinecap="round" data-testid={`${testId}-map-aim-line`}>
              <path d={`M0 0H${aimPin.dist * pxPerM}`} stroke={MAP_PIN_EDGE} strokeWidth={8} />
              <path d={`M0 0H${aimPin.dist * pxPerM}`} stroke={MAP_PLACE} strokeWidth={4} />
            </g>
          ) : null}
          <PlacePinMark
            kind={aimPin.kind} deg={aimPin.yaw == null ? null : toMapDeg(aimPin.yaw)} upright={-rotDeg}
            half={robotHalf} near={aimPin.near} number={aimPin.number} handle={null} testId={`${testId}-map-aim`}
          />
        </g>
      ) : null}

      {placePin ? (
        <g
          transform={`translate(${t.toPx(placePin.x, placePin.y).join(' ')}) scale(${1 / displayK})`}
          pointerEvents="none"
          data-testid={`${testId}-map-place`}
        >
          <PlacePinMark
            kind={placePin.kind}
            deg={toMapDeg(placePin.yaw)}
            upright={-rotDeg}
            half={robotHalf}
            near={place.near}
            number={place.number}
            handle={place.locked ? null : unrotateDelta(
              (placeHandle[0] - placeView[0]) * displayK, (placeHandle[1] - placeView[1]) * displayK, rotDeg)}
            testId={`${testId}-map-place`}
          />
        </g>
      ) : null}
      </g>
      {people ? (
        <g transform={`scale(${1 / displayK})`}>
          <MapPeople
            placed={placedPeople} ghost={people.ghost ? screenPx(people.ghost.x, people.ghost.y) : null}
            label={personLabel} onSelect={pickPerson} testId={testId}
          />
        </g>
      ) : null}
    </svg>
    {show3d && open3dView ? (
      <Map3DErrorBoundary onError={() => setShow3d(false)}>
        <Suspense fallback={null}>
          <Map3D
            testId={testId}
            mapData={mapData}
            pins={pins}
            visitedPinIds={visitedPinIds}
            robotPose={robotPose}
            plannedPath={plannedPath}
            blockedPoint={blockedPoint}
            initialView={open3dView}
            resetView={fit3dView}
            resetSeq={reset3dSeq}
            cut={cut3d}
            onError={() => setShow3d(false)}
          />
        </Suspense>
      </Map3DErrorBoundary>
    ) : null}
    {(rotateTopLeft && rotateEnabled && !show3d) || topLeft ? (
      <div className="mapctl" data-testid={`${testId}-map-tl`}>
        {rotateTopLeft && rotateEnabled && !show3d ? (
          <>
            <HelpTip helpKey="map-rotate-left" flat>
            <button type="button" className="mapToolBtn ico" data-testid={`${testId}-map-rotate-left`}
              aria-label={MAP_TOOLS_ROTATE_LEFT_LABEL} title={MAP_TOOLS_ROTATE_LEFT_LABEL} onClick={handleRotateLeft}>
              <IconRotateLeft />
            </button>
            </HelpTip>
            <HelpTip helpKey="map-rotate-right" flat>
            <button type="button" className="mapToolBtn ico" data-testid={`${testId}-map-rotate-right`}
              aria-label={MAP_TOOLS_ROTATE_RIGHT_LABEL} title={MAP_TOOLS_ROTATE_RIGHT_LABEL} onClick={handleRotateRight}>
              <IconRotateRight />
            </button>
            </HelpTip>
          </>
        ) : null}
        {topLeft}
      </div>
    ) : null}
    <MapTools
      testId={testId}
      costmapOn={costmapOn}
      onCostmapToggle={handleCostmapToggle}
      camColor={camColor}
      onRotateLeft={rotateEnabled && !rotateTopLeft ? handleRotateLeft : null}
      onRotateRight={rotateEnabled && !rotateTopLeft ? handleRotateRight : null}
      className={toolsClassName}
      style={toolsStyle}
      showVisited={legendVisited}
      show3d={show3d}
      can3d={can3d && !!mapData?.info}
      onToggle3d={handle3dToggle}
      threeDDisabled={flatOnly}
      threeDReason={flatOnly ? '位置を決める間と手動操作の間は平面だけです' : null}
      cut={cut3d}
      onCutChange={setCut3d}
    />
    {t.view ? (
      // 「全体表示」と縮尺は地図の左下に重ねる（§6.1。右下は地図の道具の置き場）。
      // 行自体はポインタを通す（ピンの吹き出しのボタンを覆って押せなくしない）。
      <div className="row" data-map-bar="" style={{ position: 'absolute', left: 8, bottom: 8, alignItems: 'center', zIndex: 6, pointerEvents: 'none' }}>
        <HelpTip helpKey="map-reset-view" flat>
        <button
          type="button"
          className="btn sm"
          data-testid={`${testId}-map-reset-view`}
          style={{ pointerEvents: 'auto' }}
          onClick={handleResetView}
        >
          {S20_MAP_RESET_VIEW}
        </button>
        </HelpTip>
        {!show3d ? (
          <>
            <HelpTip helpKey="map-follow" flat>
            <ReasonButton
              className={`sm mapFollowBtn${following ? ' on' : ''}`}
              wrapStyle={{ pointerEvents: 'auto' }}
              data-testid={`${testId}-map-follow`}
              aria-pressed={following}
              disabled={!canFollow}
              reason={canFollow ? null : MAP_FOLLOW_NO_POSE}
              reasonTestId={`${testId}-map-follow-reason`}
              onClick={handleFollow}
            >
              {MAP_FOLLOW_ROBOT}
            </ReasonButton>
            </HelpTip>
            {/* 数字の桁で行の幅が変わると、避ける範囲が変わって合わせ直してしまうので幅を決めておく */}
            <span className="sm mut" data-testid={`${testId}-map-scale`}
              style={{ display: 'inline-block', width: `calc(${SCALE_BAR_PX + 6}px + 4.5em)` }}>
              <span
                style={{
                  display: 'inline-block', width: SCALE_BAR_PX, height: 0,
                  borderTop: '2px solid #9aa4b2', verticalAlign: 'middle', marginRight: 6,
                }}
              />
              {scaleLabel}
            </span>
          </>
        ) : null}
      </div>
    ) : null}
    </div>
  )
}
