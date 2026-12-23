// ros/usePersonPlacing.js — 地図の人を押して対象を選び、2 点で場所と向きを決める
// （D155・D156。Spec-webui §6・§6.1）。S-20「人の位置で」と S-21 の呼び寄せで同じ動きにする。
// 計算と決まりは usePeopleOnMap.js・useTwoPointPin.js。ここは返事と画面の文をつなぐだけ。
import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import { usePeopleOnMap, useTargetOnMap } from './usePeopleOnMap.js'
import { useTwoPointPin } from './useTwoPointPin.js'
import { useTrackerBooting } from './useTrackerBooting.js'
import { ghostOnMap } from '../parts/personPlace.js'
import { TargetGhostContext } from '../shell/targetGhost.js'
import { REJECT_REASONS, reasonLabel, UNKNOWN_REASON_LABEL } from '../i18n/reasons.js'
import {
  MAP_FOLLOW_NO_POSE, PERSON_BLOCKED, PERSON_KEEP, PERSON_NO_DATA, PERSON_OTHER, PERSON_PICK, PERSON_RESTART,
  PERSON_RETAP, PERSON_SENDING, PERSON_UNMATCHED, RADAR_EMPTY, S10_RADAR_CAP, S21_NO_TARGET, TRACKER_BOOTING,
  TRACKER_OFF, TRACKER_OFF_HOW,
} from '../i18n/screens.js'

// 2 点指示の返事がこの時間来なければ、①から押し直せるようにする
export const TWO_POINT_REPLY_MS = 5000
// 選んだあと、機体が選んだ人を見張る長さ
const VERIFY_MS = 1000
const VERIFY_STEP_MS = 100
// 選び直しのとき、前の人が選ばれたままの知らせがまだ届きうる長さ
const VERIFY_SETTLE_MS = 500
// 壁の警告が片付いてから、機体が登録の状態を抜けるのを待つ長さ
const WARN_LEAVE_MS = 1000

function withTimeout(promise, ms) {
  let timer = null
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms) })
  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}

const NO_POSE_TEXT = { no_pose: MAP_FOLLOW_NO_POSE, pose_unmatched: PERSON_UNMATCHED, no_data: PERSON_NO_DATA }

// registering: 2 点指示の間。keepTarget: 2 点指示の途中は機体が対象の変更を受けない（S-20）。
// warnActive: 壁の警告が出ている間（S-20）。twoPoint は useOnsiteService()。
export function usePersonPlacing({
  registering, keepTarget = false, purpose, targets, status, pose, mapId, params,
  trackerEnabled, warnActive = false, twoPoint, sendTrigger,
}) {
  const { people, reason, resolve, verify } = usePeopleOnMap(targets, pose)
  const target = useTargetOnMap(status, pose)
  const ghost = ghostOnMap(useContext(TargetGhostContext), pose)
  const booting = useTrackerBooting(trackerEnabled, targets)
  const send = (req) => withTimeout(twoPoint(req), TWO_POINT_REPLY_MS)
  const { pin, press: pressTwoPoint, reset } = useTwoPointPin({ registering, mapId, target, params, send })
  const [note, setNote] = useState(null)
  const [done, setDone] = useState(null) // ②を機体が受けてから登録の状態を抜けるまで { deg, pin }
  const [warnEnded, setWarnEnded] = useState(false)
  const live = useRef({})
  live.current = { registering }

  // 登録・呼び寄せに入る・抜けるたびに、前の回の文と印を残さない
  useEffect(() => {
    setNote(null)
    setDone(null)
    reset()
  }, [registering, reset])

  // 壁の警告が片付いたら仮のピンを消す。ふつうは機体が登録の状態を抜ける。抜けなければ①から
  const warnPrev = useRef(warnActive)
  useEffect(() => {
    const ended = warnPrev.current && !warnActive
    warnPrev.current = warnActive
    setWarnEnded(ended && registering)
    if (!ended || !registering) return undefined
    const timer = setTimeout(() => { setWarnEnded(false); reset() }, WARN_LEAVE_MS)
    return () => clearTimeout(timer)
  }, [warnActive, registering, reset])

  // ── 選ぶ ──
  const watch = useRef(null)
  const stopWatch = useCallback(() => { clearInterval(watch.current); watch.current = null }, [])
  useEffect(() => stopWatch, [stopWatch])

  // 番号を送ってから機体が選ぶまでに候補の並びが変わると、別の人が選ばれうる。選ばれた人を見て知らせる
  function watchSelection(sent, reselect) {
    stopWatch()
    const from = performance.now()
    watch.current = setInterval(() => {
      const ms = performance.now() - from
      const got = verify(sent)
      if (got === 'ok') setNote((n) => (n === PERSON_OTHER ? null : n))
      else if (got === 'other' && (!reselect || ms >= VERIFY_SETTLE_MS)) setNote(PERSON_OTHER)
      if (ms >= VERIFY_MS) stopWatch()
    }, VERIFY_STEP_MS)
  }

  async function select(person) {
    if (pin.phase !== 'first' && (keepTarget || pin.phase !== 'second')) return
    if (registering && keepTarget) {
      setNote(person.selected ? null : PERSON_KEEP)
      return
    }
    const sent = resolve(person)
    if (!sent.send) {
      setNote(sent.reason === 'disabled' ? null : NO_POSE_TEXT[sent.reason] ?? PERSON_RETAP)
      return
    }
    setNote(null)
    const reselect = (targets.selected_index ?? -1) >= 0
    let res = null
    try {
      res = await sendTrigger('ui.select_target', { index: sent.index })
    } catch { /* 送れなかった。下で断られたときと同じに扱う */ }
    if (!res?.accepted) {
      setNote(reasonLabel(res?.reject_reason_key) ?? UNKNOWN_REASON_LABEL)
      return
    }
    // ①のあとに別の人へ替えたら、①の場所は前の人のもの
    if (!person.selected) reset()
    watchSelection(sent, reselect)
  }

  // ── ①・② ──
  const second = pin.phase === 'second' || pin.phase === 'sending2' || pin.phase === 'warn'
  async function press() {
    setNote(null)
    const at = pin
    const res = await pressTwoPoint(purpose)
    if (at.phase === 'second' && res?.accepted && res.reject_reason_key !== 'pin_close_to_wall'
      && live.current.registering) {
      setDone({ deg: Math.round(((res.yaw ?? 0) * 180) / Math.PI), pin: at })
    }
  }

  let blocked = null
  if (!trackerEnabled) blocked = TRACKER_OFF
  else if (pin.phase === 'first') blocked = target.lost ? S21_NO_TARGET : !target.pos ? MAP_FOLLOW_NO_POSE : null
  else if (pin.phase === 'second') blocked = pin.blocked ? PERSON_BLOCKED[pin.blocked] ?? REJECT_REASONS[pin.blocked] : null
  else blocked = PERSON_SENDING

  const selected = people?.find((p) => p.selected) ?? null
  const conf = typeof targets.confidence === 'number' ? Math.round(targets.confidence * 100) : null
  const targetText = selected ? S10_RADAR_CAP(selected.index + 1, conf) : null
  const problem = !trackerEnabled ? `${TRACKER_OFF}　${TRACKER_OFF_HOW}`
    : booting ? TRACKER_BOOTING
      : reason ? NO_POSE_TEXT[reason]
        : people.length === 0 ? RADAR_EMPTY
          : null
  const restart = pin.reason && (PERSON_RESTART[pin.reason] ?? REJECT_REASONS[pin.reason] ?? pin.reason)

  const shown = done?.pin ?? pin
  return {
    people: trackerEnabled ? people ?? [] : [],
    target: target.lost || !target.pos ? null : { ...target.pos, index: selected?.index ?? null, selected: true },
    ghost,
    selected,
    select,
    press,
    step: second || done ? 2 : 1,
    blocked,
    done,
    // 帯の文: 注意（alert）が無ければ、手順の文の代わりに出すもの（problem）、対象（targetText）
    alert: note ?? (pin.phase === 'first' && registering ? restart || null : null),
    problem: problem ?? (selected ? null : PERSON_PICK),
    targetText,
    aim: registering && shown.p1 && !warnEnded
      ? { ...shown.p1, yaw: shown.yaw, dist: shown.dist, near: pin.phase === 'warn' } : null,
  }
}
