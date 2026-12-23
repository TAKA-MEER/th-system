// shell/FaultDiagram.jsx — 異常の窓（W-1）の中の機器のつながりの図（Spec-webui §4。D123）。
// PC → 機体の通信装置 → LiDAR・走行制御MCU。部品は S-00 と共通（parts/LinkDiagram.jsx）。
import LinkDiagram from '../parts/LinkDiagram.jsx'
import { S00_DIAG_PC, S00_DIAG_AP, S00_DIAG_LIDAR, S00_DIAG_ESP32 } from '../i18n/screens.js'
import { WIN_DIAG_CHECK_HERE } from '../i18n/states.js'

const LAYOUT = {
  pc: { x: 70, y: 115, name: S00_DIAG_PC, req: true, w: 110 },
  ap: { x: 335, y: 115, name: S00_DIAG_AP, req: true, w: 250 },
  lidar: { x: 650, y: 50, name: S00_DIAG_LIDAR, req: true, w: 190 },
  esp: { x: 650, y: 180, name: S00_DIAG_ESP32, req: true, w: 190 },
}
const EDGES = [['pc', 'ap'], ['ap', 'lidar'], ['ap', 'esp']]

export default function FaultDiagram({ strong, down }) {
  const nodes = Object.fromEntries(Object.entries(LAYOUT).map(([k, n]) => [k, {
    ...n, m: down.includes(k) ? 'ng' : 'ok', strong: k === strong, sub: WIN_DIAG_CHECK_HERE,
  }]))
  return (
    <div className="w1-diag" data-testid="w1-diagram">
      <LinkDiagram viewBox="0 0 750 230" testPrefix="w1" nodes={nodes} edges={EDGES} />
    </div>
  )
}
