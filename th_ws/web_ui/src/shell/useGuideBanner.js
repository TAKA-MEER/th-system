// shell/useGuideBanner.js — 案内 (guide) の寿命を持つ hook (1b-6, SG-B2 / D123)。
//
// /system/effect の購読は ros/useSystemEffect.js (1 箇所)、振り分けは
// shell/effectDispatch.js。ここは「guide が来たら立て、閉じる条件で降ろす」だけをする。
// 出し先は 2 つ:
//   - W-3 の帯 (shell/GuideBanner.jsx)。作業する場所の近くに出すもの。後から来たものに掛け替わる。
//   - ヘッダ下段の状態の帯 (shell/stateBand.js)。同時に起きているものは全部持つ。
import { useEffect, useRef, useState } from 'react'
import { useSystemEffect } from '../ros/useSystemEffect.js'
import { dispatchEffect, shouldGuideClose, initEstopHeldGuideKey } from './effectDispatch.js'
import { isBandGuide, stepBandGuide, nextBandExpiryMs } from './stateBand.js'

export function useGuideBanner(ros, mode, sinceMs, estopHw, stateName, { unsaved, targets } = {}) {
  const effect = useSystemEffect(ros)
  const [guide, setGuide] = useState(null)
  const [band, setBand] = useState([])
  const [tick, setTick] = useState(0)
  // D136: 別の道が無かったと届いた回数（塞がれの知らせが読む）
  const [noPathSeq, setNoPathSeq] = useState(0)

  // effect が届くたびに振り分け、guide だけ立てる。mode は「届いたときの
  // モード」として記録する (deps に mode を入れると、モード変化で再実行され
  // modeAtOpen が付け替わって自動クローズが効かなくなるため入れない)。
  // seenPressed は届いた時点で押されていれば真 (遅れて届いた guide 用)。
  useEffect(() => {
    if (!effect) return
    const decided = dispatchEffect(effect)
    if (decided.kind !== 'guide') return
    if (decided.key === 'reroute_no_path') { setNoPathSeq((n) => n + 1); return }
    const next = {
      key: decided.key,
      detail: decided.detail ?? null,
      modeAtOpen: mode,
      stampMs: decided.stampMs,
      shownAtMs: Date.now(),
      seenPressed: estopHw,
    }
    if (isBandGuide(next.key)) setBand((prev) => [...prev.filter((g) => g.key !== next.key), next])
    else setGuide(next)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effect])

  // W-3 の自動クローズ: guide より後に入ったモードへの変化、またはキーごとの解消条件。
  useEffect(() => {
    if (guide && shouldGuideClose(guide, { mode, stateName, sinceMs, estopHw })) setGuide(null)
  }, [guide, mode, stateName, sinceMs, estopHw])

  // 帯の案内の自動クローズ (閉じるボタンは無い)。ラッチもここで進める。
  const unsavedKey = (unsaved ?? []).join(',')
  useEffect(() => {
    if (band.length === 0) return
    const ctx = {
      nowMs: Date.now(), mode, stateName, estopHw, unsaved: unsaved ?? [], targets,
      commonClose: (g) => shouldGuideClose(g, { mode, stateName, sinceMs, estopHw }),
    }
    const stepped = band.map((g) => stepBandGuide(g, ctx))
    if (stepped.some((g, i) => g !== band[i])) setBand(stepped.filter(Boolean))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [band, mode, stateName, sinceMs, estopHw, unsavedKey, targets, tick])

  // 白の案内は次の受信を待たず、時計で消す。
  const expiry = nextBandExpiryMs({ nowMs: Date.now(), guides: band })
  useEffect(() => {
    if (expiry == null) return undefined
    const t = setTimeout(() => setTick((x) => x + 1), Math.max(0, expiry - Date.now()) + 1)
    return () => clearTimeout(t)
  }, [expiry])

  // 起動時の物理非常停止の案内は状態から導く (一回きりの effect を取りこぼす
  // 画面でも出す。SM-3.1.2-003)。押されている間だけ帯に出る。
  const heldKey = initEstopHeldGuideKey({ mode, estopHw })
  const bandGuides = heldKey && !band.some((g) => g.key === heldKey)
    ? [...band, { key: heldKey, detail: null }] : band

  return {
    guideKey: guide?.key ?? null,
    guideDetail: guide?.detail ?? null,
    closeGuide: () => setGuide(null),
    bandGuides,
    noPathSeq,
  }
}
