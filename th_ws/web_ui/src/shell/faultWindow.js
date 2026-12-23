// shell/faultWindow.js — 異常の窓（W-1）に何を出すか（Spec-webui.md §4。D123）。
// ROS も React も持ち込まない純関数。同時に起きている異常の集め方と「両方切れた」の判定は
// 状態の帯（stateBand.js）と同じものを使う（窓だけの別の判定を作らない）。
import { linkDownNotice } from './stateBand.js'
import { faultShortLabel, faultAction } from '../i18n/faults.js'
import { WIN_FAULT_TITLE, WIN_LINK_DOWN_TITLE, WIN_LINK_DOWN_SUB } from '../i18n/states.js'

// つながりの図に出る装置（異常の種別 -> 図の節点）
const DEVICE_NODES = { LIDAR_LOST: 'lidar', ESP32_DISCONNECTED: 'esp' }

// types は unionFaultTypes() の戻り値（先に確かめるものが先）。
// -> { title, sub, action, diagram: null | { strong, down: [節点] }, lines: [{ type, name, action }] }
export function faultWindowPlan(types) {
  const list = types ?? []
  const name = (t) => faultShortLabel(t === 'UNKNOWN' ? '' : t)
  const rest = (skip) => list.filter((t) => !skip.includes(t))
    .map((type) => ({ type, name: name(type), action: faultAction(type) }))

  const link = linkDownNotice(list)
  if (link) {
    const [a, b] = link.parts
    return {
      title: WIN_LINK_DOWN_TITLE,
      sub: WIN_LINK_DOWN_SUB(a.name, b.name),
      action: null,
      diagram: { strong: 'ap', down: ['ap', 'lidar', 'esp'] },
      lines: rest(link.parts.map((p) => p.type)),
    }
  }
  const device = list.find((t) => DEVICE_NODES[t])
  const first = device ?? list[0]
  if (!first) return { title: WIN_FAULT_TITLE, sub: null, action: faultAction(''), diagram: null, lines: [] }
  return {
    title: name(first),
    sub: null,
    action: faultAction(first),
    diagram: device ? { strong: DEVICE_NODES[device], down: [DEVICE_NODES[device]] } : null,
    lines: rest([first]),
  }
}
