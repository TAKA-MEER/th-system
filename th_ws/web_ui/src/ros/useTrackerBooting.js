// useTrackerBooting.js — 「起動中…」表示のフック（S-10/S-12 共用）。
//
// 判定そのものは純ロジック trackerBooting.js（trackerBootingStep）。
// ここは配線だけ: enabled の変化と、targets が新しいオブジェクトになったこと
// （＝/person/targets が1通届いたこと）を純ロジックへ渡す。
// テストモードでは __thSetTestPersonTargets の呼び出しが1通分になる
// （初期seedは「まだ届いていない」扱いなので、画面を途中で開いて
// すでに検出が動いているときは、次の1通で消える）。
import { useState } from 'react'
import { TRACKER_BOOTING_INITIAL, trackerBootingStep } from './trackerBooting.js'

export function useTrackerBooting(enabled, targets) {
  const on = enabled === true
  const [boot, setBoot] = useState(() => ({ ...TRACKER_BOOTING_INITIAL, targets }))
  // 描画中に直す（React の「props 変化での state 調整」）。effect だと
  // 立ち上がり直後の1フレームだけ古い seen で誤表示になる。
  if (targets !== boot.targets || on !== boot.prevOn) {
    setBoot({ ...trackerBootingStep(boot, on, targets !== boot.targets), targets })
  }
  // 調整が入る前の boot（prevOn=false のまま on=true）でも起動中にするため、
  // prevOn と on が食い違うときは seen を見ない。
  const seen = boot.prevOn === on ? boot.seen : false
  return on && !seen
}
