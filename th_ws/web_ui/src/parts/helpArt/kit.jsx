// parts/helpArt/kit.jsx — ヘルプの絵の部品（Spec-webui §3.3.6「絵」）。
//
// ピン・壁・人は、画面の地図（parts/OnsiteMap.jsx）と同じ形で描き、色は parts/mapColors.js を使う。
// 機体と「始点」の印は Spec-webui §6.1（D146。見本 docs/plan/spec/img/map-marks.html）の形。
// 機体の形はここの Robot だけが持つ。経路・ピンより手前に描く（場面では後ろに並べる）。
// 絵の座標は 402 × 200。説明の箱では約 0.75 倍になるので、文字は 18 以上にする（13 px 以上で読める）。
import {
  MAP_FREE, MAP_OCCUPIED, MAP_COST, MAP_GO, MAP_WARN, MAP_PIN, MAP_PIN_EDGE, MAP_PIN_VISITED, MAP_SCAN,
} from '../mapColors.js'

export const INK = 'var(--tx,#161b22)'
export const PAPER = 'var(--panel,#ffffff)'
export const SOFT = 'var(--bd-hi,#b9c2ce)'
export const SEL = 'var(--sel-bg,#5b6675)'
export const OK = 'var(--ok,#1f7a35)'
export const FAULT = 'var(--fault,#b3261e)'
export const ROBOT_FILL = '#1f7a35' // 機体の濃い緑（D146）
export { MAP_FREE, MAP_OCCUPIED, MAP_COST, MAP_GO, MAP_WARN, MAP_PIN, MAP_PIN_EDGE, MAP_PIN_VISITED, MAP_SCAN }

// ha-ml が 1 周で動く幅。流れる絵はこの間隔で同じ形を並べる。
export const LOOP_PX = 120

const px = (v) => (v == null ? undefined : `${v}px`)

// 動き。c＝helpArt.css の ha-<c>。x・y＝始まりの位置（終わりからの差）、r＝始まりの向き（度）、o＝回転・拡大の中心
function vars({ x, y, x2, y2, r, sx, sy, d, o }) {
  const v = {
    '--ha-x': px(x), '--ha-y': px(y), '--ha-x2': px(x2), '--ha-y2': px(y2),
    '--ha-r': r == null ? undefined : `${r}deg`, '--ha-sx': sx, '--ha-sy': sy, '--ha-d': d,
    transformOrigin: o ? `${o[0]}px ${o[1]}px` : '0px 0px',
  }
  return Object.fromEntries(Object.entries(v).filter(([, val]) => val !== undefined))
}
export function A({ c, children, ...p }) {
  return <g className={`ha-an ha-${c}`} style={vars(p)}>{children}</g>
}
export function At({ x = 0, y = 0, r = 0, k = 1, children }) {
  return <g transform={`translate(${x} ${y}) rotate(${r}) scale(${k})`}>{children}</g>
}

// ---- 地図にあるもの ----
export function Robot({ x = 0, y = 0, r = 0, k = 1 }) {
  return (
    <At x={x} y={y} r={r} k={k}>
      <rect x="-24" y="-24" width="48" height="48" rx="5.5" fill={MAP_PIN_EDGE} stroke={MAP_PIN} strokeWidth="2" />
      <rect x="-19.5" y="-19.5" width="39" height="39" rx="3" fill={ROBOT_FILL} />
      <path d="M15.4 0L-12 11L-5.3 0L-12 -11Z" fill={MAP_PIN_EDGE} />
    </At>
  )
}
// 配電盤のピン（四角に向きの三角。番号は回さない）。sel＝選んでいる（反転）、visited＝着いた、ghost＝点線の下書き
export function Pin({ x = 0, y = 0, r = 0, k = 1, n, sel, visited, ghost }) {
  const fill = sel || ghost ? MAP_PIN_EDGE : visited ? MAP_PIN_VISITED : MAP_PIN
  const edge = sel || ghost ? MAP_PIN : MAP_PIN_EDGE
  const st = { fill, stroke: edge, strokeWidth: 2.4, strokeLinejoin: 'round', strokeDasharray: ghost ? '5 3.5' : undefined }
  return (
    <At x={x} y={y} k={k}>
      <g transform={`rotate(${r})`}>
        <rect x="-17" y="-17" width="34" height="34" rx="4" {...st} />
        <path d="M18.5 -14L34 0L18.5 14Z" {...st} />
      </g>
      {n != null && <Num sel={sel || ghost}>{n}</Num>}
    </At>
  )
}
export function Num({ children, sel }) {
  return <text y="8.5" fontSize="24" fontWeight="800" textAnchor="middle" fill={sel ? MAP_PIN : MAP_PIN_EDGE}>{children}</text>
}
// 待機場所のピン（向きの方へ尖った家形。r=-90 で上向き）
export function Home({ x = 0, y = 0, r = -90, k = 1 }) {
  return (
    <At x={x} y={y} r={r} k={k}>
      <path d="M25.5 0L14 -17H-17V17H14Z" fill={MAP_PIN} stroke={MAP_PIN_EDGE} strokeWidth="2.4" strokeLinejoin="round" />
    </At>
  )
}
export function Person({ x = 0, y = 0, k = 1 }) {
  return (
    <At x={x} y={y} k={k}>
      <circle cy="-22" r="14" fill={MAP_PIN} />
      <path d="M-25 32q25 -52 50 0Z" fill={MAP_PIN} />
    </At>
  )
}
export function Room({ x = 20, y = 18, w = 362, h = 164 }) {
  return <rect x={x} y={y} width={w} height={h} fill={MAP_FREE} stroke={MAP_OCCUPIED} strokeWidth="7" />
}
// 角のある部屋（見本の「左へ回す」「全体表示」の地図）
export function LRoom() {
  return <path d="M90 45H230V80H312V155H90Z" fill={MAP_FREE} stroke={MAP_OCCUPIED} strokeWidth="7" />
}
export function Block({ x, y, w = 46, h = 80 }) {
  return <rect x={x} y={y} width={w} height={h} fill={MAP_OCCUPIED} />
}
// 盤そのもの（壁に付いた箱）
export function Board({ x, y, k = 1 }) {
  return (
    <At x={x} y={y} k={k}>
      <rect width="30" height="70" fill={SOFT} stroke={INK} strokeWidth="2.5" />
      <path d="M18 16L9 38H17L12 56L23 31H15Z" fill={INK} />
    </At>
  )
}
// 走る道（c を渡すと、機体に合わせて引かれていく）・行き先の輪・経路の両端
// 引かれていく線は path に形を渡す（d は ha-dl の、角で残っている割合）
export function Way({ d, path = d, c, dash, w = 5, ...p }) {
  if (!c) return <path d={path} fill="none" stroke={MAP_GO} strokeWidth={w} strokeLinejoin="round" strokeDasharray={dash ? '10 7' : undefined} />
  return <path className={`ha-an ha-${c}`} style={vars({ ...p, d: path === d ? undefined : d })} d={path} pathLength="1" fill="none" stroke={MAP_GO} strokeWidth={w} strokeLinejoin="round" />
}
export function Ring({ x, y, r = 33 }) {
  return <circle cx={x} cy={y} r={r} fill="none" stroke={MAP_GO} strokeWidth="4.5" />
}
export function Start({ x, y }) { return <circle cx={x} cy={y} r="9" fill={MAP_PIN_EDGE} stroke={MAP_PIN} strokeWidth="4.5" /> }
export function Goal({ x, y }) { return <circle cx={x} cy={y} r="9" fill={MAP_FREE} stroke={MAP_GO} strokeWidth="5" /> }
// 押した所・立っている所の印（画面の下書きの印と同じ、点線の丸と向きの線）
export function Spot({ x, y, line = true }) {
  return (
    <At x={x} y={y}>
      <circle r="17" fill={MAP_PIN_EDGE} stroke={MAP_PIN} strokeWidth="3.5" strokeDasharray="7 4.5" />
      {line && <path d="M0 0H36" stroke={MAP_PIN} strokeWidth="5.5" strokeLinecap="round" />}
    </At>
  )
}

// ---- 画面・印 ----
export function T({ x, y, s = 19, a = 'middle', fill = INK, children }) {
  return <text x={x} y={y} fontSize={s} fontWeight="700" textAnchor={a} fill={fill}>{children}</text>
}
export function Card({ x, y, w, h, rx = 6 }) {
  return <rect x={x} y={y} width={w} height={h} rx={rx} fill={PAPER} stroke={INK} strokeWidth="3" />
}
export function Arrow({ x, y, r = 0, w = 40 }) {
  return (
    <At x={x} y={y} r={r}>
      <path d={`M0 0H${w - 3}M${w - 16} -13L${w} 0L${w - 16} 13`} stroke={INK} strokeWidth="5" fill="none" strokeLinejoin="round" />
    </At>
  )
}
export function Good({ x = 365, y = 60, k = 1 }) {
  return (
    <At x={x} y={y} k={k}>
      <circle r="24" fill={OK} />
      <path d="M-12 0l9 10l16 -19" stroke={PAPER} strokeWidth="6" fill="none" />
    </At>
  )
}
export function Bad({ x = 0, y = 0, k = 1 }) {
  return (
    <At x={x} y={y} k={k}>
      <rect x="-22" y="-22" width="44" height="44" rx="6" fill={FAULT} />
      <path d="M-11 -11L11 11M11 -11L-11 11" stroke={PAPER} strokeWidth="6" />
    </At>
  )
}
export function Caution({ x, y, k = 1 }) {
  return (
    <At x={x} y={y} k={k}>
      <path d="M0 -26L28 22H-28Z" fill={MAP_WARN} stroke={INK} strokeWidth="3.5" strokeLinejoin="round" />
      <path d="M0 -10V6M0 11V17" stroke={INK} strokeWidth="5.5" />
    </At>
  )
}
// 止まった印（「停止する」と同じ黒）
export function Halt({ x, y, k = 1 }) {
  return (
    <At x={x} y={y} k={k}>
      <rect x="-22" y="-22" width="44" height="44" rx="8" fill={INK} />
      <rect x="-9" y="-9" width="18" height="18" fill={PAPER} />
    </At>
  )
}
// 入れ物。保存は右（見本の形）、開くは左の小さい方
export function Folder({ small }) {
  return <path d={small ? 'M22 78h40l12 14h52v72H22Z' : 'M240 70h50l14 16h78v90H240Z'} fill={SOFT} stroke={INK} strokeWidth="3" />
}
export function Trash({ x, y }) {
  return (
    <At x={x} y={y}>
      <path d="M-24 -18L-18 34H18L24 -18Z" fill={SOFT} stroke={INK} strokeWidth="3.5" strokeLinejoin="round" />
      <path d="M-31 -21H31M-10 -21V-30H10V-21M-8 -6L-6 22M8 -6L6 22" stroke={INK} strokeWidth="4" fill="none" />
    </At>
  )
}
export function Knob({ x = 0, y = 0 }) {
  return <circle cx={x} cy={y} r="21" fill={SEL} stroke={INK} strokeWidth="3" />
}
export function Stick({ x = 0, y = 0, k = 1, children }) {
  return (
    <At x={x} y={y} k={k}>
      <circle r="54" fill={PAPER} stroke={INK} strokeWidth="3.5" />
      {[0, 90, 180, 270].map((r) => <path key={r} transform={`rotate(${r})`} d="M47 0L37 -7V7Z" fill={INK} />)}
      {children ?? <Knob />}
    </At>
  )
}
export function Finger({ x, y }) {
  return (
    <At x={x} y={y}>
      <path d="M0 0c-9 0 -11 8 -7 14l17 28c-9 -4 -17 -2 -17 5c0 5 8 6 14 11c7 7 14 12 26 12h16l14 -34c3 -9 -7 -17 -16 -16l-20 3l-19 -19c-3 -3 -5 -4 -8 -4Z"
        fill={PAPER} stroke={INK} strokeWidth="3.5" strokeLinejoin="round" />
    </At>
  )
}
export function Lock({ x, y, open, k = 1 }) {
  return (
    <At x={x} y={y} k={k}>
      <path d={open ? 'M-13 -2V-16a13 13 0 0 1 24 -7' : 'M-13 -2V-12a13 13 0 0 1 26 0V-2'} fill="none" stroke={INK} strokeWidth="6" />
      <rect x="-21" y="-3" width="42" height="33" rx="4" fill={INK} />
    </At>
  )
}
export function Gear({ x, y, k = 1 }) {
  return (
    <At x={x} y={y} k={k}>
      {[0, 45, 90, 135].map((r) => <rect key={r} x="-7" y="-32" width="14" height="64" rx="3" transform={`rotate(${r})`} fill={INK} />)}
      <circle r="23" fill={INK} /><circle r="10" fill={PAPER} />
    </At>
  )
}
export function Wrench({ x = 0, y = 0, k = 1 }) {
  return (
    <At x={x} y={y} r={45} k={k}>
      <path d="M-8 -10V34a8 8 0 0 0 16 0V-10A21 21 0 0 0 11 -46V-28L0 -21L-11 -28V-46A21 21 0 0 0 -8 -10Z" fill={INK} />
    </At>
  )
}
export function Waves({ x, y, k = 1 }) {
  return (
    <At x={x} y={y} k={k}>
      <path d="M0 -11a16 16 0 0 1 0 22M9 -21a30 30 0 0 1 0 42" fill="none" stroke={INK} strokeWidth="5" strokeLinecap="round" />
    </At>
  )
}
// 一覧の 1 行
export function Row({ x, y, w = 150, h = 36, on, children }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <rect width={w} height={h} rx="5" fill={on ? SEL : PAPER} stroke={INK} strokeWidth="2.5" />
      {children ?? <path d={`M14 ${h / 2}H${w - 46}`} stroke={on ? PAPER : SOFT} strokeWidth="7" strokeLinecap="round" />}
    </g>
  )
}
// 経路の小さな絵（一覧の行の中）。v で形を変える
const TRACES = ['M14 24L48 12L84 24L118 12', 'M14 12H60V25H118', 'M14 27Q66 -10 118 27']
export function Trace({ v = 0, color = MAP_GO }) {
  return <path d={TRACES[v]} fill="none" stroke={color} strokeWidth="4.5" strokeLinejoin="round" />
}
// タブレット・画面の枠
export function Screen({ x, y, w = 130, h = 110, children }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <rect width={w} height={h} rx="9" fill={INK} />
      <rect x="8" y="8" width={w - 16} height={h - 16} rx="2" fill={PAPER} />
      {children}
    </g>
  )
}
// メニュー（見本の「終了」のタイル）
export function Tiles({ x, y }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <rect width="130" height="120" fill={PAPER} stroke={INK} strokeWidth="3" />
      {[0, 1, 2, 3].map((i) => <rect key={i} x={16 + (i % 2) * 52} y={16 + (i >> 1) * 48} width="44" height="38" fill={SOFT} />)}
    </g>
  )
}
// 物差し
export function Ruler({ x, y, w = 250 }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <rect width={w} height="26" fill={PAPER} stroke={INK} strokeWidth="2.5" />
      <path d={Array.from({ length: Math.ceil(w / 25) - 1 }, (_, i) => `M${(i + 1) * 25} 0V${i % 2 ? 15 : 9}`).join('')} stroke={INK} strokeWidth="2.5" />
    </g>
  )
}
