// parts/MapTools.jsx — 地図の端の道具（Spec-webui.md §6.1・2026-11-27 D78・D79・D95）。
//
// 右下に置く。右にレーダー・スティックがある画面はその左、下に帯がある画面は
// その上へ逃がせるように、置き場所は className / style で親から渡せる形にする
// （既定は右下）。回転と「入れない所を表示」はアイコンだけのボタン（語は aria-label
// と title）。「凡例」は語のボタン（§3.3.7・§6.1）。
//   - 「入れない所を表示」＝コストマップの入切。入っている間は反転（凡例の中の語は「入れない所」）。
//   - 「カメラの色を表示」＝地図の下に敷くカメラの色の入切。3D 地図が無いときは置かない（F-73）。
//   - 「凡例」＝押すと上へ開く 2 列の凡例。× かもう一度押すと閉じる。
//   - 「左へ回す」「右へ回す」＝地図の向きを 15° ずつ回す（試験準備だけ）。
// 地図の面には説明を出さないが、端のボタンには出す（§3.3.6）。
import { useState } from 'react'
import HelpTip from './HelpTip.jsx'
import ReasonButton from './ReasonButton.jsx'
import RobotMark from './RobotMark.jsx'
import { MAP_FREE, MAP_OCCUPIED, MAP_SCAN, MAP_NEAR, MAP_COST, MAP_GO, MAP_WARN, MAP_PIN, MAP_PIN_EDGE, MAP_PIN_VISITED, MAP_UNKNOWN } from './mapColors.js'
import { HEIGHT_MAX, HEIGHT_MIN } from './map3dShape.js'

export const MAP_TOOLS_COSTMAP_LABEL = '入れない所を表示'
export const MAP_TOOLS_CAMCOLOR_LABEL = 'カメラの色を表示'
export const MAP_TOOLS_LEGEND_LABEL = '凡例'
export const MAP_TOOLS_ROTATE_LEFT_LABEL = '左へ回す'
export const MAP_TOOLS_ROTATE_RIGHT_LABEL = '右へ回す'
export const MAP_TOOLS_LEGEND_CLOSE_LABEL = '凡例を閉じる'
export const MAP_TOOLS_3D_LABEL = '3D で見る'
export const MAP_TOOLS_3D_HEIGHT_LABEL = '見せる高さ'
export const MAP_TOOLS_3D_HEIGHT_MAX_LABEL = '上限なし'

function IconNoEntry() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" strokeWidth="2.4" />
      <line x1="5" y1="5" x2="19" y2="19" stroke="currentColor" strokeWidth="2.4" />
    </svg>
  )
}
// 立方体（3D で見る）
function Icon3D() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 2.8 20 7.4v9.2L12 21.2 4 16.6V7.4Z" />
      <path d="M4 7.4 12 12l8-4.6M12 12v9.2" />
    </svg>
  )
}
// 絵の具のパレット
function IconPalette() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3a9 9 0 1 0 0 18c1.6 0 2.2-1.1 1.6-2.3-.7-1.4.2-2.7 1.8-2.7H18a3 3 0 0 0 3-3C21 7 17 3 12 3Z" />
      <g fill="currentColor" stroke="none"><circle cx="7.6" cy="12" r="1.5" /><circle cx="10" cy="7.8" r="1.5" /><circle cx="15" cy="8" r="1.5" /></g>
    </svg>
  )
}
// 回すアイコン（モックアップの P.rotL・P.rotR と ic(): 線 1.8・丸い端）
export function IconRotateLeft() {
  return (
    <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 12a7 7 0 1 0 2.1-5" /><path d="M4 3v5h5" />
    </svg>
  )
}

export function IconRotateRight() {
  return (
    <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M19 12a7 7 0 1 1-2.1-5" /><path d="M20 3v5h-5" />
    </svg>
  )
}
function IconClose() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
      <line x1="5" y1="5" x2="19" y2="19" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
      <line x1="19" y1="5" x2="5" y2="19" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  )
}

// 地図の見方（凡例。Spec-webui.md §6.1 の 11 項目。試験（当日）は「着いた配電盤」を足す）。
const LEGEND_ITEMS = [
  { label: '通れる床', style: { background: MAP_FREE } },
  { label: '入れない所', style: { background: MAP_COST } },
  { label: '壁', style: { background: MAP_OCCUPIED } },
  { label: 'まだ見ていない所', style: { background: MAP_UNKNOWN } }, // 未探索は床の白と見分けられる薄い灰（D117。§6.1）
  { label: 'いま見えている物', style: { background: MAP_SCAN } },
  { label: '近い物', style: { background: MAP_NEAR } },
  { label: '経路を塞いでいる所', ring: MAP_WARN },
  { label: '経路', line: MAP_GO },
  { label: '機体', robot: true },
  { label: '待機場所', house: true },
  { label: '地点', panel: true },
]
// 3D 表示の凡例（F-75）。出していない物を載せない
const LEGEND_3D = [
  { label: 'カメラが見た物', style: { background: 'linear-gradient(90deg,#b98a6a,#8fa3b5)' } },
  ...LEGEND_ITEMS.filter((i) => !['入れない所', 'いま見えている物', '近い物'].includes(i.label))
    .map((i) => (i.label === '壁' ? { label: '壁（高さは仮）', style: { background: '#8d939c80' } } : i)),
]
const VISITED_ITEM = { label: '着いた地点', panel: true, fill: MAP_PIN_VISITED }

function LegendSwatch({ item }) {
  const base = { width: 22, height: 14, borderRadius: 2, border: '1px solid #555', flex: '0 0 auto' }
  if (item.style) return <span style={{ ...base, ...item.style }} />
  if (item.ring) {
    return (
      <span style={{ ...base, border: `2px dashed ${MAP_WARN}`, background: 'transparent' }} />
    )
  }
  if (item.line) {
    return (
      <span style={{ ...base, height: 0, border: 'none', alignSelf: 'center' }}>
        <span style={{ display: 'block', height: 3, background: item.line }} />
      </span>
    )
  }
  if (item.robot) {
    return (
      <svg viewBox="0 0 33 21" width="22" height="14" aria-hidden="true" data-testid="legend-robot">
        <g transform="translate(16.5 10.5)"><RobotMark half={10} /></g>
      </svg>
    )
  }
  if (item.house) {
    return (
      <svg viewBox="0 0 22 14" width="22" height="14" aria-hidden="true">
        <path d="M20 7 L13 0.5 L3 0.5 L3 13.5 L20 13.5 Z" fill={MAP_PIN} stroke={MAP_PIN_EDGE} strokeWidth="1.4" />
      </svg>
    )
  }
  // 配電盤（四角に向きの三角）。着いた配電盤は塗りだけ灰色（D126）
  const fill = item.fill ?? MAP_PIN
  return (
    <svg viewBox="0 0 22 14" width="22" height="14" aria-hidden="true">
      <rect x="1" y="1" width="12" height="12" fill={fill} stroke={MAP_PIN_EDGE} strokeWidth="1.4" />
      <path d="M13 3 L20 7 L13 11 Z" fill={fill} stroke={MAP_PIN_EDGE} strokeWidth="1.4" />
    </svg>
  )
}

export default function MapTools({
  testId,
  costmapOn,
  onCostmapToggle,
  camColor = null, // { on, toggle }。null の間はボタンを置かない
  onRotateLeft = null, // null の間は回転ボタンを出さない（試験準備だけ）
  onRotateRight = null,
  className = '',
  style = undefined,
  showVisited = false, // 凡例に「着いた地点」を足す（試験（当日）だけ）
  // 3D 表示（F-75）。can3d の間だけボタンを置き、show3d の間は高さのつまみを出す
  show3d = false,
  can3d = false,
  onToggle3d = null,
  threeDDisabled = false,
  threeDReason = null,
  cut = HEIGHT_MAX,
  onCutChange = null,
}) {
  const [legendOpen, setLegendOpen] = useState(false)
  const showRotate = onRotateLeft && onRotateRight
  return (
    <div className={`mapTools ${className}`} style={style} data-testid={`${testId}-map-tools`}>
      {legendOpen ? (
        <div className="mapLegend" data-testid={`${testId}-map-legend`} role="dialog" aria-label={MAP_TOOLS_LEGEND_LABEL}>
          <button
            type="button"
            className="mapLegendClose"
            aria-label={MAP_TOOLS_LEGEND_CLOSE_LABEL}
            title={MAP_TOOLS_LEGEND_CLOSE_LABEL}
            data-testid={`${testId}-map-legend-close`}
            onClick={() => setLegendOpen(false)}
          >
            <IconClose />
          </button>
          <ul>
            {[...(show3d ? LEGEND_3D : LEGEND_ITEMS), ...(showVisited ? [VISITED_ITEM] : [])].map((item) => (
              <li key={item.label}>
                <LegendSwatch item={item} />
                <span>{item.label}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {!show3d && showRotate ? (
        <>
          <HelpTip helpKey="map-rotate-left" flat>
          <button
            type="button"
            className="mapToolBtn"
            data-testid={`${testId}-map-rotate-left`}
            aria-label={MAP_TOOLS_ROTATE_LEFT_LABEL}
            title={MAP_TOOLS_ROTATE_LEFT_LABEL}
            onClick={onRotateLeft}
          >
            <IconRotateLeft />
          </button>
          </HelpTip>
          <HelpTip helpKey="map-rotate-right" flat>
          <button
            type="button"
            className="mapToolBtn"
            data-testid={`${testId}-map-rotate-right`}
            aria-label={MAP_TOOLS_ROTATE_RIGHT_LABEL}
            title={MAP_TOOLS_ROTATE_RIGHT_LABEL}
            onClick={onRotateRight}
          >
            <IconRotateRight />
          </button>
          </HelpTip>
        </>
      ) : null}
      {!show3d ? (
        <>
          <HelpTip helpKey="map-costmap" flat>
          <button
            type="button"
            className={`mapToolBtn${costmapOn ? ' on' : ''}`}
            data-testid={`${testId}-map-costmap-toggle`}
            aria-label={MAP_TOOLS_COSTMAP_LABEL}
            title={MAP_TOOLS_COSTMAP_LABEL}
            aria-pressed={costmapOn}
            onClick={onCostmapToggle}
          >
            <IconNoEntry />
          </button>
          </HelpTip>
          {camColor ? (
            <HelpTip helpKey="map-camcolor" flat>
            <button
              type="button"
              className={`mapToolBtn${camColor.on ? ' on' : ''}`}
              data-testid={`${testId}-map-camcolor-toggle`}
              aria-label={MAP_TOOLS_CAMCOLOR_LABEL}
              title={MAP_TOOLS_CAMCOLOR_LABEL}
              aria-pressed={camColor.on}
              onClick={camColor.toggle}
            >
              <IconPalette />
            </button>
            </HelpTip>
          ) : null}
        </>
      ) : null}
      {show3d && onCutChange ? (
        <HelpTip helpKey="map-3d-height" flat>
        <div className="mapHeight">
          <input
            type="range"
            className="mapHeightRange"
            min={HEIGHT_MIN}
            max={HEIGHT_MAX}
            step="0.1"
            value={cut}
            aria-label={MAP_TOOLS_3D_HEIGHT_LABEL}
            title={MAP_TOOLS_3D_HEIGHT_LABEL}
            data-testid={`${testId}-map-3d-height`}
            onChange={(e) => onCutChange(Number(e.target.value))}
          />
          <span className="mapHeightValue" data-testid={`${testId}-map-3d-height-value`}>
            {cut >= HEIGHT_MAX - 1e-9 ? MAP_TOOLS_3D_HEIGHT_MAX_LABEL : `${cut.toFixed(1)} m`}
          </span>
        </div>
        </HelpTip>
      ) : null}
      {can3d && onToggle3d ? (
        <HelpTip helpKey="map-3d" flat>
        <ReasonButton
          className={`mapToolBtn${show3d ? ' on' : ''}`}
          data-testid={`${testId}-map-3d-toggle`}
          aria-label={MAP_TOOLS_3D_LABEL}
          title={MAP_TOOLS_3D_LABEL}
          aria-pressed={show3d}
          disabled={threeDDisabled}
          reason={threeDReason}
          reasonTestId={`${testId}-map-3d-reason`}
          onClick={onToggle3d}
        >
          <Icon3D />
        </ReasonButton>
        </HelpTip>
      ) : null}
      <HelpTip helpKey="map-legend" flat>
      <button
        type="button"
        className={`mapToolBtn${legendOpen ? ' on' : ''}`}
        data-testid={`${testId}-map-legend-toggle`}
        aria-label={MAP_TOOLS_LEGEND_LABEL}
        title={MAP_TOOLS_LEGEND_LABEL}
        aria-expanded={legendOpen}
        onClick={() => setLegendOpen((v) => !v)}
      >
        凡例 {/* §3.3.7・§6.1: 「凡例」は語のボタン。アイコンだけは回転と「入れない所を表示」だけ */}
      </button>
      </HelpTip>
    </div>
  )
}
