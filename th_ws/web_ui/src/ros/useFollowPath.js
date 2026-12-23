// ros/useFollowPath.js — subscribes to /follow/path (nav_msgs/Path, frame
// base_link) for the 追従系レーダーの「機体がたどる経路」の線
// （DetailedDesign-names.md §6.3。発行者は機体の follow_runner、reliable・
// depth 1・5 Hz）。座標は base_link 相対（候補と同じ面に描ける）。
//
// TEST_MODE: window.__thTestFollowPath（seed）＋ window.__thSetTestFollowPath
// （mutate）— useScan.js と同じ形。seed は Path 形（{poses:[{pose:{position}}]}）
// でも点の配列 [{x,y},...] でもよい（e2e の都合。followPathToPoints が両方受ける）。
//
// /follow/path は名前辞書（names.json）には機体側の追従で載る形だが、
// topics.js の TOPICS には入れない（useScan.js の先頭コメント参照。辞書ゲート
// test/unit/topics-in-dictionary.test.js の対象は TOPICS/SERVICES だけなので、
// このファイルの中だけでトピック名を持つ方が、生成物 names.json の更新と
// 衝突せずに済む）。機体側が /follow/path を出すまでは購読だけが張られ、
// データが無ければ線は出ない。
//
// 古い経路は描かない: 実モードでは最後の受信から FOLLOW_PATH_STALE_MS
// （発行周期 5 Hz の目安。詰まりを考えて 1.5 秒）届かなければ線を消す。
// 空の Path（poses 0 件）も消す（followPathToPoints が空配列→null 相当）。
import { useEffect, useRef, useState } from 'react'

const TEST_MODE = typeof window !== 'undefined' && window.__thTestState !== undefined

const FOLLOW_PATH_TOPIC = '/follow/path'
const FOLLOW_PATH_MSG = 'nav_msgs/Path'
export const FOLLOW_PATH_STALE_MS = 1500
const FOLLOW_PATH_FRAME = 'base_link'

// nav_msgs/Path（またはテスト用の点配列）を base_link 相対の点 [{x,y},...] にする。
// frame_id が付いていて base_link でなければ別フレームの座標なので描かない。
// 座標が読めない点は落とす。点が無ければ空配列（描画側が何も描かない）。
export function followPathToPoints(msg) {
  if (!msg) return []
  if (Array.isArray(msg)) {
    return msg
      .filter((p) => p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)))
      .map((p) => ({ x: Number(p.x), y: Number(p.y) }))
  }
  const frame = msg.header?.frame_id
  if (frame && frame !== FOLLOW_PATH_FRAME) return []
  const poses = Array.isArray(msg.poses) ? msg.poses : []
  const out = []
  for (const entry of poses) {
    const pos = entry?.pose?.position ?? entry?.position ?? null
    if (pos && Number.isFinite(Number(pos.x)) && Number.isFinite(Number(pos.y))) {
      out.push({ x: Number(pos.x), y: Number(pos.y) })
    }
  }
  return out
}

export function useFollowPath(ros) {
  const topicRef = useRef(null)
  const staleTimerRef = useRef(null)
  const [points, setPoints] = useState(() => (
    TEST_MODE ? followPathToPoints(window.__thTestFollowPath) : []
  ))

  // TEST_MODE: let e2e mutate the seeded path after mount.
  // 実モードの鮮度切れ（タイマ）はテストでは効かせない: 種は繰り返し届く実データの
  // 代わりで、空にしたいときは e2e が空を流す。
  useEffect(() => {
    if (!TEST_MODE) return undefined
    window.__thSetTestFollowPath = (v) => setPoints(followPathToPoints(v))
    return () => { delete window.__thSetTestFollowPath }
  }, [])

  // Real mode: hold a rosbridge Topic across re-renders.
  useEffect(() => {
    if (TEST_MODE || !ros) { topicRef.current = null; return undefined }
    const ROSLIB = window.ROSLIB
    if (!ROSLIB) return undefined
    topicRef.current = new ROSLIB.Topic({
      ros,
      name: FOLLOW_PATH_TOPIC,
      messageType: FOLLOW_PATH_MSG,
      queue_length: 1,   // 最新のみ（reliable depth 1 の発行側に合わせる）
    })
    topicRef.current.subscribe((msg) => {
      setPoints(followPathToPoints(msg))
      if (staleTimerRef.current) clearTimeout(staleTimerRef.current)
      staleTimerRef.current = setTimeout(() => setPoints([]), FOLLOW_PATH_STALE_MS)
    })
    return () => {
      topicRef.current?.unsubscribe()
      topicRef.current = null
      if (staleTimerRef.current) clearTimeout(staleTimerRef.current)
      staleTimerRef.current = null
    }
  }, [ros])

  return points
}
