// ============================================================
// mapGeometry.js — 地図座標まわりの共有ジオメトリ
//
// MapView (操作 UI の地図カード) と audience/WorldCanvas (観客向け表示) の
// 両方が同じ変換を使う。片方だけ直して座標がズレる事故を防ぐため、
// 変換式はこのファイル 1 箇所にまとめる。
// ============================================================

export function quatToYaw(q) {
  return Math.atan2(2 * (q.w * q.z + q.x * q.y), 1 - 2 * (q.y * q.y + q.z * q.z))
}

// ROS の yaw（rad、反時計回り正）を SVG の rotate 角度（度、画面上は時計回り正）に変換する。
// SVG は y 軸が下向きなので、toSvg の y 反転（CY - y）と合わせるには符号を反転する
// （brief-onsite-fix F-3: 符号を反転しないと yaw=+90° で矢印が画面の下を指す）。
export function yawToSvgDeg(yawRad) {
  return -((yawRad * 180) / Math.PI) + 0
}

// 地図グリッドを canvas にどう載せるかを決める (等方スケール + 中央寄せ)。
//
// 2026-08-07 まで X と Y で別々の倍率 (canvasW/width, canvasH/height) を掛けて
// グリッドを canvas いっぱいに引き伸ばしていた。canvas と地図グリッドの縦横比が
// 違うと形が崩れ、さらに地図原点に回転が入っている場合は「回転してから非等方
// スケール」になるため直角が直角でなくなり平行四辺形に歪む。観客向け表示
// (横長ペイン全面) で顕著だった。倍率は必ず 1 つに保つこと。
//
// zoom/panX/panY は操作 UI のパン・ズーム用。観客向けは既定値のまま使う。
export function computeMapView(mapInfo, canvasW, canvasH, opts = {}) {
  const { zoom = 1, panX = 0, panY = 0 } = opts
  const fit = Math.min(canvasW / mapInfo.width, canvasH / mapInfo.height)
  const scale = fit * zoom            // canvas px / グリッドセル
  const drawW = mapInfo.width * scale
  const drawH = mapInfo.height * scale
  return {
    scale,
    drawW,
    drawH,
    offX: (canvasW - drawW) / 2 + panX,
    offY: (canvasH - drawH) / 2 + panY,
    mPerPx: mapInfo.resolution / scale,
  }
}

// map座標系の (x, y) [m] を canvas ピクセル座標 [px, py] に変換する。
// OccupancyGrid の行0はmapフレーム下端・originはセル(0,0)の座標という前提。
// view は computeMapView() の戻り値。
export function worldToCanvas(x, y, mapInfo, view) {
  const { resolution, origin } = mapInfo
  const originYaw = quatToYaw(origin.orientation)
  const dx = x - origin.position.x
  const dy = y - origin.position.y
  const cos = Math.cos(-originYaw), sin = Math.sin(-originYaw)
  const gx = (dx * cos - dy * sin) / resolution   // グリッドセル座標 (列)
  const gy = (dx * sin + dy * cos) / resolution   // グリッドセル座標 (行, 下端基準)
  return [
    view.offX + gx * view.scale,
    view.offY + view.drawH - gy * view.scale,     // 地図と同じ上下反転
  ]
}

// worldToCanvas() の逆変換。canvas ピクセル [px, py] → map座標 [x, y] [m]。
// 地図タップ登録（方式C: Spec-onsite.md §3.7）でタップ地点を map 座標に戻す。
export function canvasToWorld(px, py, mapInfo, view) {
  const { resolution, origin } = mapInfo
  const originYaw = quatToYaw(origin.orientation)
  const gx = (px - view.offX) / view.scale
  const gy = (view.offY + view.drawH - py) / view.scale
  const cos = Math.cos(originYaw), sin = Math.sin(originYaw)
  const dx = gx * resolution * cos - gy * resolution * sin
  const dy = gx * resolution * sin + gy * resolution * cos
  return [origin.position.x + dx, origin.position.y + dy]
}

// base_link 相対の点 (x=前方, y=左) を map 座標へ。
// laser_link は base_link と x/y/yaw が同一 (Z のみ車輪半径分違う、
// th_robot.urdf.xacro の laser_joint) なので、点群・脚検出候補・追跡対象の
// いずれも robotPose をそのまま使ってよい。
export function baseToWorld(localX, localY, robotPose) {
  const cos = Math.cos(robotPose.yaw), sin = Math.sin(robotPose.yaw)
  return [
    robotPose.x + localX * cos - localY * sin,
    robotPose.y + localX * sin + localY * cos,
  ]
}

// ── S-20 / S-21 共用の試験場内地図ビュー ─────────────────────────────
// 実地図（/route/map_view、map フレーム）を 1 枚の SVG に載せるための純関数
// （brief-onsite-fix C）。地図がありのときは OccupancyGrid の info から
// computeMapView() で等方スケールの view を作り、ピン・ロボットも worldToCanvas()
// で同じ変換を通す（ズレ防止）。地図が未受信（null）のときは従来 S-20/S-21 の
// 空 SVG（中央寄せ 1m=24px のデモ見た目）と同じ変換にフォールバックする。
//
// 戻り値:
//   { mapData, view, viewW, viewH, toPx(x, y) }
//     - mapData: 元の OccupancyGrid（ラスタ描画に使う）。null でもよい
//     - view: computeMapView() の戻り値（地図あり時）。null なら地図なしフォールバック
//     - toPx(x, y): map 座標 [m] → SVG ピクセル [px, py]。地図あり/なしで同じ形
export function onsiteMapTransform(mapData, viewW, viewH, fallbackPxPerM = 24, insetPx = 0,
  userView = {}) {
  // insetPx: 地図を SVG の内側に寄せる余白 [px]。ピンのラベルは丸の下 26px に
  // 描かれるので、余白ゼロだと縁のピンのラベルが SVG の外で切れる（UX-7）。
  // 既定 0 なので既存の呼び出し・ユニットテストの期待値は変わらない。
  const info = mapData?.info
  const data = mapData?.data
  const infoOk = info
    && Number.isFinite(info.resolution) && info.resolution > 0
    && Number.isInteger(info.width) && info.width > 0
    && Number.isInteger(info.height) && info.height > 0
    && info.origin?.position
  const dataOk = (Array.isArray(data) || ArrayBuffer.isView(data))
    && data.length >= info?.width * info?.height
  if (!infoOk || !dataOk) {
    const scale = fallbackPxPerM
    return {
      mapData: null,
      view: null,
      viewW,
      viewH,
      toPx(x, y) { return [viewW / 2 + x * scale, viewH / 2 - y * scale] },
    }
  }
  const view = computeMapView(
    info, viewW - insetPx * 2, viewH - insetPx * 2,
    { zoom: userView.zoom ?? 1, panX: insetPx + (userView.panX ?? 0), panY: insetPx + (userView.panY ?? 0) })
  return {
    mapData,
    view,
    viewW,
    viewH,
    toPx(x, y) { return worldToCanvas(x, y, info, view) },
  }
}

// ── 地図の向き（回転表示。Spec-webui.md §6.1・§3.10）─────────────────────
// 試験準備で「左へ回す」「右へ回す」で 15° ずつ回すのは表示だけ。ピンや経路の
// 座標・機体へ送る値は変えない。回転は SVG の rotate(deg, cx, cy) で行い、
// ポインタ→地図座標の変換では逆回転で戻す（往復で元に戻る。unit で縛る）。
// SVG の rotate は画面上で時計回りが正（deg が正＝時計回り）。
export const MAP_ROTATE_STEP_DEG = 15

// 点 (x, y) を中心 (cx, cy) のまわり SVG の rotate(deg) と同じ向きに回す。
export function rotateViewPoint(x, y, cx, cy, deg) {
  const rad = (deg * Math.PI) / 180
  const dx = x - cx, dy = y - cy
  return [cx + dx * Math.cos(rad) - dy * Math.sin(rad), cy + dx * Math.sin(rad) + dy * Math.cos(rad)]
}

// rotateViewPoint の逆。回した表示を押したポインタを地図の座標へ戻す。
export function unrotateViewPoint(x, y, cx, cy, deg) {
  return rotateViewPoint(x, y, cx, cy, -deg)
}

// ドラッグの移動量（画面の向きのベクトル）を、回した地図の座標系へ戻す。
// 回した表示では地図の中身が SVG の rotate(deg) で回っているので、画面で
// 右へ動かした量をそのまま pan に足すと、地図の座標系では斜め／逆向きに
// 動いて指と地図が合わなくなる。逆回転したベクトルを足すと指に付いて動く（H2-2）。
export function unrotateDelta(dx, dy, deg) {
  const rad = (-deg * Math.PI) / 180
  return [dx * Math.cos(rad) - dy * Math.sin(rad), dx * Math.sin(rad) + dy * Math.cos(rad)]
}

// ── SVG の表示倍率と縮尺 ───────────────────────────────────────────
// SVG の viewBox を既定の xMidYMid meet で (cssW x cssH) の箱に収めたときの
// 倍率（viewBox の 1 単位が何 CSS px か）。幅と高さのうち窮屈な方で決まる。
// 大きさがまだ取れない（非表示など）間は null。
export function svgViewScale(cssW, cssH, vbW, vbH) {
  if (!(cssW > 0 && cssH > 0)) return null
  return Math.min(cssW / vbW, cssH / vbH)
}

// 画面上で長さ barCssPx の線が表す実距離 [m]。mPerVbUnit は viewBox の 1 単位あたりの
// m（computeMapView() の mPerPx）、cssPerVbUnit は svgViewScale()。
export function scaleBarMeters(barCssPx, mPerVbUnit, cssPerVbUnit) {
  return (barCssPx / cssPerVbUnit) * mPerVbUnit
}

// 配電盤ピンの順番（1 から）。PinList の並び（配列の順）で数える。
// 順番を決める並べ替えの機体側は別（ブリーフ R）。ここでは並びの順に振るだけ。
// 配電盤でなければ null。
export function panelOrderOf(pins, id) {
  if (!Array.isArray(pins)) return null
  let n = 0
  for (const p of pins) {
    if (!p || p.kind !== 'PANEL') continue
    n += 1
    if (p.id === id) return n
  }
  return null
}

// ── 手動操作パネル（W-6）を開いている間の地図の寄せ方（Spec-webui §4.0・D128）────
// 機体のまわりに見せる広さ（機体から上下左右それぞれの距離）[m]。
export const JOG_FOLLOW_RADIUS_M = 2

// 地図の枠 frame から、手前に浮いたパネル panel に隠れていない長方形を返す
// （どちらも { x, y, w, h }、同じ座標系）。パネルの左・右・上・下の帯のうち、
// 短い方の辺が最も長いもの（同じなら広いもの）。重ならなければ枠そのもの。
// 全部隠れていれば null。
export function clearRectOutside(frame, panel) {
  const fx1 = frame.x + frame.w, fy1 = frame.y + frame.h
  const x0 = Math.max(frame.x, panel.x), x1 = Math.min(fx1, panel.x + panel.w)
  const y0 = Math.max(frame.y, panel.y), y1 = Math.min(fy1, panel.y + panel.h)
  if (x0 >= x1 || y0 >= y1) return { x: frame.x, y: frame.y, w: frame.w, h: frame.h }
  const strips = [
    { x: frame.x, y: frame.y, w: x0 - frame.x, h: frame.h },
    { x: x1, y: frame.y, w: fx1 - x1, h: frame.h },
    { x: frame.x, y: frame.y, w: frame.w, h: y0 - frame.y },
    { x: frame.x, y: y1, w: frame.w, h: fy1 - y1 },
  ].filter((r) => r.w > 0 && r.h > 0)
  strips.sort((a, b) => (Math.min(b.w, b.h) - Math.min(a.w, a.h)) || (b.w * b.h - a.w * a.h))
  return strips[0] ?? null
}

// 機体が clear（viewBox の座標の長方形）の中央に来る表示 { zoom, pan } を返す。
// 倍率は clear の短い辺に機体の前後左右 radiusM ずつが入る値。すでに baseZoom が
// それより大きければ縮めない。上限は maxZoom。地図が無ければ null。
// rotDeg は地図の回転表示（viewW/viewH の中心まわり）。
export function jogFollowView({
  mapData, viewW, viewH, insetPx = 0, pose, clear, baseZoom = 1, rotDeg = 0,
  maxZoom = 8, radiusM = JOG_FOLLOW_RADIUS_M, keepZoom = false,
}) {
  const at = (zoom) => onsiteMapTransform(mapData, viewW, viewH, 24, insetPx, { zoom })
  const one = at(1)
  if (!one.view) return null
  const fit = (one.view.mPerPx * Math.min(clear.w, clear.h)) / (2 * radiusM)
  // keepZoom: 人が拡大・縮小したあとは、その大きさのまま追う
  const zoom = keepZoom ? baseZoom : Math.min(maxZoom, Math.max(baseZoom, fit))
  const [rx, ry] = at(zoom).toPx(pose.x, pose.y)
  // 回転は pan のあとに掛かるので、行き先の点を回転の手前へ戻してから差を取る
  const [tx, ty] = unrotateViewPoint(clear.x + clear.w / 2, clear.y + clear.h / 2,
    viewW / 2, viewH / 2, rotDeg)
  return { zoom, pan: { x: tx - rx, y: ty - ry } }
}
