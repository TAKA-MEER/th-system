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
//
// 2026-12-15（SM-3.1.2-152・-153）: 「保存して終了」は書き出しが終わるまで機体が SAVING_EXIT で
// 待つ（終わったら IDLE）。この間の W-4 も機体の状態から出す（再読込でも出る）。題「保存しています」・
// ボタン無し。保存に失敗すると機体は FINISH に戻る。そのとき 3 つのボタンと失敗の文を出し直す
// （答えた FINISH と「入り直した」FINISH を state.since で区別する）。
import { useCallback, useEffect, useRef, useState } from 'react'
import { useSystemEffect } from '../ros/useSystemEffect.js'
import { useRouteStatus } from '../ros/useRouteStatus.js'
import { useOnsiteService } from '../ros/useOnsiteService.js'
import { useStdTrigger } from '../ros/useStdTrigger.js'
import { dispatchEffect, saveAskItems } from './effectDispatch.js'
import { SAVE_ASK_FAILED } from '../i18n/states.js'
import { teachNotStarted } from '../screens/teachStart.js'

export function useSaveConfirm(ros, unsaved, sendTrigger, finishPending = false,
  finishSince = null, savingExit = false, state = null) {
  const effect = useSystemEffect(ros)
  const routeStatus = useRouteStatus(ros)
  const onsite = useOnsiteService()
  const discardMap = useStdTrigger('/slam_control/discard_map')
  const [ask, setAsk] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  // FINISH の窓: 機体の状態から出す。答えを送ったあとは FINISH を出るまで隠す。
  // 答えたときの FINISH の入った時刻を覚える。保存に失敗して FINISH に入り直せば時刻が変わるので、
  // 古い「答えた」が残って窓が出ない、にならない（SAVING_EXIT が一瞬で戻って FINISH が
  // 続けて見えても、時刻の違いで分かる）。
  const finishKey = finishSince ?? 'finish'
  const [finishAnsweredAt, setFinishAnsweredAt] = useState(null)
  const finishAnswered = finishAnsweredAt !== null && finishAnsweredAt === finishKey
  const [finishRouteId, setFinishRouteId] = useState(null)
  useEffect(() => { if (!finishPending && !savingExit) setFinishAnsweredAt(null) }, [finishPending, savingExit])
  // FINISH の間は状態から出す窓が正。effect 由来の窓が残っていると、答えて IDLE になった途端に
  // 古い 2 択の窓が出直すので、FINISH に入ったら捨てて、FINISH 中の effect は取り込まない。
  const finishPendingRef = useRef(false)
  finishPendingRef.current = finishPending
  useEffect(() => { if (finishPending) { setAsk(null); setError(null) } }, [finishPending])
  // 保存して終了（SAVING_EXIT）→ 失敗で FINISH に戻ったら、失敗の文を添えて 3 つのボタンを出し直す。
  const savingExitRef = useRef(false)
  savingExitRef.current = savingExit
  const sawSavingExitRef = useRef(false)
  // 「保存して終了」と答えたときの FINISH の入った時刻。SAVING_EXIT は書き出しがすぐ失敗すると一瞬で、
  // 状態の購読（depth 1）が取りこぼす。見なくても、since の違う FINISH が来たら失敗とみなす。
  // 「やめる」「破棄」の答えでは持たない（やめる→PAUSE→FINISH の入り直しで失敗の文を出さない）。
  const saveAnsweredAtRef = useRef(null)
  useEffect(() => {
    if (!finishPending && !savingExit) { saveAnsweredAtRef.current = null; return }
    if (finishPending && saveAnsweredAtRef.current !== null && saveAnsweredAtRef.current !== finishKey) {
      saveAnsweredAtRef.current = null
      setError(SAVE_ASK_FAILED)
    }
  }, [finishPending, savingExit, finishKey])
  useEffect(() => {
    if (savingExit) { sawSavingExitRef.current = true; setAsk(null); setError(null); return }
    if (finishPending && sawSavingExitRef.current) setError(SAVE_ASK_FAILED)
    sawSavingExitRef.current = false
  }, [savingExit, finishPending])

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
    if (finishPendingRef.current || savingExitRef.current) return
    const items = saveAskItems(decided, statusRef.current, unsavedRef.current)
    if (items.route || items.venueMap) {
      setError(null)
      setAsk({
        kind: decided.kind, routeId: decided.routeId,
        routeName: statusRef.current?.current?.name ?? null, ...items,
      })
    }
  }, [effect])

  const closeSaveAsk = useCallback(() => { setAsk(null); setError(null) }, [])

  const finishAsk = finishPending && !finishAnswered
    ? {
        kind: 'finish', finish: true, route: true, venueMap: false, routeId: finishRouteId,
        // 一度も倒していなければ「保存して終了」は機体に断られる（SM-3.1.2-153）
        notStarted: teachNotStarted(state, routeStatus),
        routeName: routeStatus?.current?.name ?? null,
      }
    : null
  // 保存の書き出しを待っている間（SAVING_EXIT）。ボタン無しの「保存しています」。
  const savingAsk = savingExit
    ? {
        kind: 'saving', saving: true, route: true, venueMap: false, routeId: finishRouteId,
        routeName: routeStatus?.current?.name ?? null,
      }
    : null
  const shown = savingAsk ?? finishAsk ?? ask

  const run = useCallback(async (kind) => {
    if (!shown || busy || shown.saving) return
    if (shown.finish) {
      setBusy(true)
      setError(null)
      try {
        const trigger = kind === 'save' ? 'ui.save' : kind === 'discard' ? 'ui.discard' : 'ui.finish_cancel'
        const res = await sendTrigger(trigger)
        if (!res || res.accepted === false) { setError(SAVE_ASK_FAILED); return }
        setFinishAnsweredAt(finishKey)
        saveAnsweredAtRef.current = kind === 'save' ? finishKey : null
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
  }, [shown, busy, onsite, discardMap, sendTrigger, finishKey])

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
