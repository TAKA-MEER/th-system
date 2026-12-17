// parts/routeDisplayName.js — 経路の表示名（#59・Spec-webui §3.6）。
// 名前が空、または名前が id と同じで生成時の形
// （route_<13桁ミリ秒> / route_YYYYMMDD_HHMMSS）の経路は
// 「名前なし M/D H:MM」（端末の現地時刻。月日は0埋めしない・分は0埋め）と出す。
// それ以外は名前のまま。機体へ送る id・保存する名前は変えない（表示だけ）。
import { ROUTE_UNNAMED_LABEL } from '../i18n/screens.js'

const MS_RE = /^route_(\d{13})$/
const STAMP_RE = /^route_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})$/

function dateFromId(id) {
  if (typeof id !== 'string') return null
  const ms = MS_RE.exec(id)
  if (ms) return new Date(Number(ms[1]))
  const s = STAMP_RE.exec(id)
  if (s) {
    return new Date(Number(s[1]), Number(s[2]) - 1, Number(s[3]), Number(s[4]), Number(s[5]), Number(s[6]))
  }
  return null
}

function isGeneratedId(id) {
  return typeof id === 'string' && (MS_RE.test(id) || STAMP_RE.test(id))
}

export function routeDisplayName(route) {
  const id = route?.id
  const name = route?.name
  const emptyName = name == null || String(name).trim() === ''
  if (name === id && isGeneratedId(id)) {
    const d = dateFromId(id)
    const mm = String(d.getMinutes()).padStart(2, '0')
    return `${ROUTE_UNNAMED_LABEL} ${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${mm}`
  }
  if (emptyName) {
    if (isGeneratedId(id)) {
      const d = dateFromId(id)
      const mm = String(d.getMinutes()).padStart(2, '0')
      return `${ROUTE_UNNAMED_LABEL} ${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${mm}`
    }
    // 生成形でない id しか無いときは従来どおり id を出す
    return id ?? ''
  }
  return name
}
