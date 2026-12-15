// ros/usePlannedPath.js — subscribes to /plan (nav_msgs/Path, planner_server が
// ComputePathToPose を実行するたびに publish するグローバル経路) for the
// S-20/S-21 地図タブ（brief-MAP-COSTMAP）。新規に publish する必要は無く、
// 既存のトピックを購読するだけ。
//
// このトピックも names.json の endpoints に無いため ros/topics.js の TOPICS には
// 足さない（useOnsiteMapView.js / useCostmap.js と同じ取り扱い）。
//
// /plan は replan 時だけ publish される低頻度トピック（latched ではない）なので
// throttle は掛けない。戻り値は poses を [ { x, y }, ... ] に整形した配列（map フレーム
// なので座標変換は不要）。空/未受信なら [] を返す（null ではなく空配列 — 呼び出し側は
// path.length > 0 だけ見ればよい）。
//
// 経路を出す期間は機体の状態で決める（plannedPathState.js の plannedPathPhase）。
// 移動していない（'none'）間は同じ render から [] を返し、保持値も捨てる（隠すだけだと、
// 次の移動が始まって新しい /plan が届くまでの間に前の経路が出る）。'none' の間に届いた
// /plan は捨てる（中断の直後に遅れて届く計算結果。新しい経路は必ず移動に入ってから届く）。
// 購読は phase が変わっても張り直さず、最新の phase を ref で見る。
// TEST_MODE のシードは window.__thTestPlannedPath（配列を直接入れる。
// 例 [{x:0,y:0},{x:0.5,y:0.1}...]） / window.__thSetTestPlannedPath。後者も本番の受信と
// 同じ入口（acceptRef）を通る。
import { useEffect, useRef, useState } from 'react'
import { plannedPathPhase } from './plannedPathState.js'

const TEST_MODE = typeof window !== 'undefined' && window.__thTestState !== undefined

const PLANNED_PATH_TOPIC = '/plan'
const PLANNED_PATH_MSG = 'nav_msgs/Path'

const EMPTY = []

export function usePlannedPath(ros, systemState) {
  const topicRef = useRef(null)
  const phase = plannedPathPhase(systemState?.mode, systemState?.state)
  const phaseRef = useRef(phase)
  phaseRef.current = phase
  const [path, setPath] = useState(
    TEST_MODE && phase !== 'none' ? (window.__thTestPlannedPath ?? EMPTY) : EMPTY)

  // 本番の受信と試験の差し込みが共通で通る入口。移動していない間は捨てる。
  const acceptRef = useRef(null)
  acceptRef.current = (v) => {
    if (phaseRef.current === 'none') return
    setPath(v)
  }

  // 移動していない間は保持値も捨てる（次の移動で前の経路が出ないように）。
  useEffect(() => {
    if (phase === 'none') setPath(EMPTY)
  }, [phase])

  useEffect(() => {
    if (!TEST_MODE) return undefined
    window.__thSetTestPlannedPath = (v) => acceptRef.current(v)
    return () => { delete window.__thSetTestPlannedPath }
  }, [])

  useEffect(() => {
    if (TEST_MODE || !ros) { topicRef.current = null; return undefined }
    const ROSLIB = window.ROSLIB
    if (!ROSLIB) return undefined
    topicRef.current = new ROSLIB.Topic({
      ros,
      name: PLANNED_PATH_TOPIC,
      messageType: PLANNED_PATH_MSG,
      queue_length: 1,
      compression: 'cbor',
    })
    topicRef.current.subscribe((msg) => {
      const poses = (msg?.poses ?? []).map((p) => ({
        x: p.pose.position.x,
        y: p.pose.position.y,
      }))
      acceptRef.current(poses)
    })
    return () => {
      topicRef.current?.unsubscribe()
      topicRef.current = null
    }
  }, [ros])

  return phase === 'none' ? EMPTY : path
}