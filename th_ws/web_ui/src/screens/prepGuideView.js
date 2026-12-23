// screens/prepGuideView.js — 手順の案内の判定（prepGuide.js）を、画面に出す形にする（D140）。
// React も DOM も使わない純関数。文は i18n/prepGuide.js。
import {
  PG_ACTIONS, PG_COUNT, PG_ENTRY_NAME, PG_ENTRY_RESUME_TEXT, PG_ENTRY_TEXT, PG_FINISHED_NAME, PG_FINISHED_TEXT,
  PG_NAMES, PG_ORDER_COMMIT, PG_ORDER_PRESS, PG_ORDER_SKIP, PG_TEXTS, PG_WAIT,
} from '../i18n/prepGuide.js'

// guide:    usePrepGuide の guide（出していなければ null）
// ordering: 順番決めの途中で押したピンの id の配列（決めていなければ null）
// hasPins:  前回のピンが残っている（入口のボタンが「続きから再開」になる）
export function prepGuideView(guide, { ordering = null, hasPins = false, returning = false } = {}) {
  if (!guide) return null
  const base = { phase: guide.phase, step: guide.step, done: guide.done }
  if (guide.phase === 'entry') {
    const key = hasPins ? 's20-resume' : 's20-start-map'
    return {
      ...base, name: PG_ENTRY_NAME, count: null, text: hasPins ? PG_ENTRY_RESUME_TEXT : PG_ENTRY_TEXT,
      scene: hasPins ? 'resume' : 'startMap', action: null, canAct: false,
      targets: guide.targets.length ? [key] : [],
    }
  }
  if (guide.phase === 'finished') {
    return {
      ...base, name: PG_FINISHED_NAME, count: null, text: PG_FINISHED_TEXT, scene: 'save',
      action: PG_ACTIONS.close, canAct: true, targets: [],
    }
  }
  const { step, panelCount } = guide
  let text = PG_TEXTS[step]
  let { targets } = guide
  if (step === 3) {
    if (ordering) {
      // 押し始めたら、次に押すのは「決める」（まだ 1 つも押していない間はピンを押す）
      text = ordering.length ? PG_ORDER_COMMIT : PG_ORDER_PRESS
      targets = ordering.length && targets.length ? ['s20-order-commit'] : []
    } else if (panelCount < 2) {
      text = PG_ORDER_SKIP
      targets = []
    }
  }
  if (returning) text = PG_WAIT
  return {
    ...base, name: PG_NAMES[step], count: step === 2 ? PG_COUNT(panelCount) : null, text,
    scene: { 1: 'home', 2: 'panel', 3: 'order', 4: 'save' }[step],
    action: PG_ACTIONS[guide.action] ?? null,
    canAct: guide.action !== 'all_registered' || panelCount > 0,
    targets,
  }
}

// 「保存」を押したあとに届いた /map_session/status の 1 通が、保存できた知らせか。
// 機体は会場地図を保存できたときに必ず 1 通出し（未保存なし）、失敗したときは出さない。
// before = 押した時点の 1 通。地図が替わった・向きを変えた知らせは保存ではない。
export function isVenueSaveAck(before, msg) {
  if (!msg || msg === before || msg.slot !== 'VENUE' || msg.dirty) return false
  if (!before) return true
  return msg.instance_id === before.instance_id && msg.view_rotation_deg === before.view_rotation_deg
}
