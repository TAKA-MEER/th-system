// shell/useSaveConfirm.js — W-4 保存確認の寿命を持つ hook (1b-7, SG-B3 / A-16).
//
// /system/effect の購読は ros/useSystemEffect.js、振り分けと開く条件は
// shell/effectDispatch.js（dispatchEffect／saveAskItems）。ここは
// 「ask が来て未保存（教示の記録・試験場内地図）があれば W-4 を立て、答えたら降ろす」だけを
// する。表示は shell/Windows.jsx（シェル所有の W-4）。
//
// W-3（useGuideBanner.js）と違い、モード変化での自動クローズはしない。
// ask が届いた時点で FSM は既に IDLE で、W-4 への答え（保存／破棄）が次の操作だからである。
// ESTOP／CARRY・IDLE 離脱でのクローズは AppShell 側。
//
// A-16: 試験場内地図が未保存のとき、「保存」は /map_session/open（slot VENUE・save。
// 運用の終了の一覧と同じ経路。IDLE から通る）、「破棄」は /slam_control/discard_map。
// 失敗したら W-4 を閉じずに理由を出す（保存できていないのに閉じて安心させない）。
// 教示の記録は従来どおり ui.save／ui.discard（T-IDLE-01/02）。
//
// D112（SM-3.1.1-10）: 教示の「終了」は機体が FINISH（保存の確認待ち）で止まる。この間の
// W-4 は機体の状態から出す（effect の取りこぼし・再読込でも出る）。3 つの答え:
// 保存して終了 ui.save → IDLE ／ 破棄して終了 ui.discard → IDLE ／ やめる ui.finish_cancel → PAUSE。
// 窓は機体が FINISH を出るまで残る（出る＝答えが通った）。送って拒否されたら窓を残して理由を出す。
import { useCallback, useEffect, useRef, useState } from 'react'
import { useSystemEffect } from '../ros/useSystemEffect.js'
import { useRouteStatus } from '../ros/useRouteStatus.js'
import { useOnsiteService } from '../ros/useOnsiteService.js'
import { useStdTrigger } from '../ros/useStdTrigger.js'
import { dispatchEffect, saveAskItems } from './effectDispatch.js'
import { SAVE_ASK_FAILED } from '../i18n/states.js'

export function useSaveConfirm(ros, unsaved, sendTrigger, finishPending = false) {
  const effect = useSystemEffect(ros)
  const routeStatus = useRouteStatus(ros)
  const onsite = useOnsiteService()
  const discardMap = useStdTrigger('/slam_control/discard_map')
  const [ask, setAsk] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  // FINISH の窓: 機体の状態から出す。答えを送ったあとは FINISH を出るまで隠す。
  const [finishAnswered, setFinishAnswered] = useState(false)
  const [finishRouteId, setFinishRouteId] = useState(null)
  useEffect(() => { if (!finishPending) setFinishAnswered(false) }, [finishPending])
  // FINISH の間は状態から出す窓が正。effect 由来の窓が残っていると、答えて IDLE になった途端に
  // 古い 2 択の窓が出直すので、FINISH に入ったら捨てて、FINISH 中の effect は取り込まない。
  const finishPendingRef = useRef(false)
  finishPendingRef.current = finishPending
  useEffect(() => { if (finishPending) { setAsk(null); setError(null) } }, [finishPending])

  // effect 到着時の判定に使う最新値。state 変数だと effect 到着 effect（deps [effect]）の
  // クロージャが古くなるため ref で持つ。
  const statusRef = useRef(null)
  statusRef.current = routeStatus
  const unsavedRef = useRef([])
  unsavedRef.current = unsaved ?? []

  useEffect(() => {
    if (!effect) return
    const decided = dispatchEffect(effect)
    if (decided.kind !== 'ask_save' && decided.kind !== 'ask_save_if_unsaved') return
    if (decided.routeId) setFinishRouteId(decided.routeId)
    if (finishPendingRef.current) return
    const items = saveAskItems(decided, statusRef.current, unsavedRef.current)
    if (items.route || items.venueMap) {
      setError(null)
      setAsk({ kind: decided.kind, routeId: decided.routeId, ...items })
    }
  }, [effect])

  const closeSaveAsk = useCallback(() => { setAsk(null); setError(null) }, [])

  const finishAsk = finishPending && !finishAnswered
    ? { kind: 'finish', finish: true, route: true, venueMap: false, routeId: finishRouteId }
    : null
  const shown = finishAsk ?? ask

  const run = useCallback(async (kind) => {
    if (!shown || busy) return
    if (shown.finish) {
      setBusy(true)
      setError(null)
      try {
        const trigger = kind === 'save' ? 'ui.save' : kind === 'discard' ? 'ui.discard' : 'ui.finish_cancel'
        const res = await sendTrigger(trigger)
        if (!res || res.accepted === false) { setError(SAVE_ASK_FAILED); return }
        setFinishAnswered(true)
      } catch {
        setError(SAVE_ASK_FAILED)
      } finally {
        setBusy(false)
      }
      return
    }
    setBusy(true)
    setError(null)
    try {
      if (shown.venueMap) {
        const res = await (kind === 'save' ? onsite.saveVenueMap() : discardMap())
        if (!res || res.success === false) {
          setError(res?.message || SAVE_ASK_FAILED)
          return
        }
      }
      if (shown.route) {
        sendTrigger(kind === 'save' ? 'ui.save' : 'ui.discard').catch(() => {})
      }
      setAsk(null)
    } catch {
      setError(SAVE_ASK_FAILED)
    } finally {
      setBusy(false)
    }
  }, [shown, busy, onsite, discardMap, sendTrigger])

  return {
    saveAsk: shown,
    saveBusy: busy,
    saveError: error,
    closeSaveAsk,
    saveYes: useCallback(() => run('save'), [run]),
    saveNo: useCallback(() => run('discard'), [run]),
    saveCancel: useCallback(() => run('cancel'), [run]),
  }
}
