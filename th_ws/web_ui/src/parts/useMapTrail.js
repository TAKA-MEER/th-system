// parts/useMapTrail.js — 試験準備の「機体が走った所」（D129）。
// 画面を読み込み直しても表示の範囲が急に狭まらないよう、範囲だけを会場地図の識別子
// （/map_session/status の instance_id）ごとに端末へ覚える。識別子が分かるまで（''）は
// 画面の中だけで持つ。保存できない端末では覚えないだけ。
import { useEffect, useState } from 'react'
import { addToTrail } from '../mapExtent.js'

export const MAP_TRAIL_STORAGE_PREFIX = 'th.mapTrail.'

function readTrail(id) {
  try {
    const v = JSON.parse(window.localStorage.getItem(MAP_TRAIL_STORAGE_PREFIX + id))
    return Array.isArray(v)
      ? v.filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))
      : []
  } catch {
    return []
  }
}

function writeTrail(id, hull) {
  try {
    window.localStorage.setItem(MAP_TRAIL_STORAGE_PREFIX + id, JSON.stringify(hull))
  } catch { /* 保存できなくても使える */ }
}

// id: 会場地図の識別子。null なら走った所を使わない画面。
// 戻り値 { id, hull: [[x, y], ...] }。
export function useMapTrail(id, pose) {
  const [trail, setTrail] = useState({ id: '', hull: [] })
  const x = pose && pose.frame !== 'odom' ? pose.x : null
  const y = pose && pose.frame !== 'odom' ? pose.y : null
  useEffect(() => {
    if (id == null) return
    setTrail((prev) => {
      let hull = prev.hull
      if (prev.id !== id) {
        // 識別子が分かる前に集めた分は引き継ぐ。別の地図の分は持ち込まない
        hull = id ? readTrail(id) : []
        if (prev.id === '') for (const [a, b] of prev.hull) hull = addToTrail(hull, a, b)
      }
      if (x != null) hull = addToTrail(hull, x, y)
      return prev.id === id && hull === prev.hull ? prev : { id, hull }
    })
  }, [id, x, y])
  useEffect(() => {
    if (trail.id && trail.hull.length) writeTrail(trail.id, trail.hull)
  }, [trail])
  return trail
}
