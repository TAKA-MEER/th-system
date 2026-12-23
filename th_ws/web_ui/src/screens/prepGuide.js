// screens/prepGuide.js — 試験準備（S-20）の手順の案内の判定（D140）。
// React を使わない純関数。画面へのつなぎ込みは④が行う。
//
// 入力（S20Prep.jsx で手に入るもの）:
//   showMap      ← showMap（入口カード中は false）
//   pins         ← pins（useOnsitePins。{id, name, kind, pose} の配列）
//   pinsReceived ← ピンの一覧を受け取ったか（真偽。つなぐ側が渡す。現状 useOnsitePins は
//                  返さないため④が用意する。空を「未受信」と区別する）
//   unsaved      ← unsaved（state?.unsaved が空でない）
//   returning    ← returning（stateName === 'RETURN'。自分で走っている間）
//   saved        ← stateName === 'SAVED'（保存成功の目印）
//   saveSeq      ← 保存成功のたびに増える番号（任意。現状 S20Prep に無い。
//                  ピン変更後の再保存は SAVED→SAVED の自己遷移で stateName が
//                  変わらないため、④が保存成功時に渡す）
//   orderSent    ← 順番送信成功（現状 S20Prep の commitOrdering は editPin の
//                  結果を見ていない。④が success のとき true を渡す）
//   orderSeq     ← 順番送信成功のたびに増える番号（任意）
//
// ピン一覧の「まだ受け取っていない空」と「受け取った空（新しい試験日）」は pinsReceived で分ける。
// 新しい試験日の判定は「ピンを受け取っていて、前にピンがあった（hadPins）のに空になった」だけ。
// 地図の世代（map_session の instance_id）は制御系の再起動で変わり、再開で戻るので使わない。
// hadPins は保存する。受信前の空では済みの印も手順も動かさない。

const STEP_COUNT = 4
export const PREP_GUIDE_STORAGE_KEY = 'th.prepGuide'

function isValidStep(v) {
  return Number.isInteger(v) && v >= 1 && v <= STEP_COUNT
}

export function createPrepGuideState() {
  return {
    shown: false,
    step: null,
    step2Done: false,
    step3Done: false,
    savedOk: false,
    savedSig: null,
    resumedSaved: false,
    hadPins: false,
    entryPinsSeen: false,
    lastSaved: null,
    lastUnsaved: null,
    lastSaveSeq: null,
    lastOrderSent: null,
    lastOrderSeq: null,
    lastDone: null,
  }
}

export function parsePrepGuide(raw) {
  const base = createPrepGuideState()
  if (raw == null) return base
  let obj
  try {
    obj = typeof raw === 'string' ? JSON.parse(raw) : raw
  } catch {
    return base
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return base
  const hadProgress = obj.step2Done === true || obj.step3Done === true
    || obj.savedOk === true || obj.resumedSaved === true
  return {
    ...base,
    shown: obj.shown === true,
    step: isValidStep(obj.step) ? obj.step : null,
    step2Done: obj.step2Done === true,
    step3Done: obj.step3Done === true,
    savedOk: obj.savedOk === true,
    savedSig: typeof obj.savedSig === 'string' ? obj.savedSig : null,
    resumedSaved: obj.resumedSaved === true,
    hadPins: obj.hadPins === true || (obj.hadPins === undefined && hadProgress),
    lastDone: Array.isArray(obj.lastDone) && obj.lastDone.length === STEP_COUNT
      ? obj.lastDone.map((x) => x === true) : null,
  }
}

export function serializePrepGuide(state) {
  const s = state && typeof state === 'object' ? state : createPrepGuideState()
  return {
    v: 1,
    shown: s.shown === true,
    step: isValidStep(s.step) ? s.step : null,
    step2Done: s.step2Done === true,
    step3Done: s.step3Done === true,
    savedOk: s.savedOk === true,
    savedSig: typeof s.savedSig === 'string' ? s.savedSig : null,
    resumedSaved: s.resumedSaved === true,
    hadPins: s.hadPins === true,
    lastDone: Array.isArray(s.lastDone) && s.lastDone.length === STEP_COUNT
      ? s.lastDone.map((x) => x === true) : null,
  }
}

function defaultStorage() {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null
  }
}

export function readPrepGuide(storage) {
  try {
    const st = storage ?? defaultStorage()
    if (!st || typeof st.getItem !== 'function') return createPrepGuideState()
    return parsePrepGuide(st.getItem(PREP_GUIDE_STORAGE_KEY))
  } catch {
    return createPrepGuideState()
  }
}

export function writePrepGuide(state, storage) {
  try {
    const st = storage ?? defaultStorage()
    if (!st || typeof st.setItem !== 'function') return
    st.setItem(PREP_GUIDE_STORAGE_KEY, JSON.stringify(serializePrepGuide(state)))
  } catch {
    // 読めない・書けない端末では何もしない。
  }
}

export function prepPinsSignature(pins) {
  if (!Array.isArray(pins)) return ''
  return JSON.stringify(pins.map((p) => {
    const pose = p?.pose
    return [
      p?.id ?? '',
      p?.name ?? '',
      p?.kind ?? '',
      pose?.position?.x ?? null,
      pose?.position?.y ?? null,
      pose?.position?.z ?? null,
      pose?.orientation?.x ?? null,
      pose?.orientation?.y ?? null,
      pose?.orientation?.z ?? null,
      pose?.orientation?.w ?? null,
    ]
  }))
}

function normalizeInput(input) {
  const src = input && typeof input === 'object' ? input : {}
  const pins = Array.isArray(src.pins) ? src.pins : []
  let panelCount = 0
  let homeExists = false
  for (const p of pins) {
    if (!p) continue
    if (p.kind === 'HOME') homeExists = true
    if (p.kind === 'PANEL') panelCount += 1
  }
  return {
    showMap: src.showMap === true,
    pinsNonEmpty: pins.length > 0,
    pinsReceived: src.pinsReceived === true,
    pinsSig: prepPinsSignature(pins),
    homeExists,
    panelCount,
    unsaved: src.unsaved === true,
    returning: src.returning === true,
    saved: src.saved === true,
    saveSeq: Number.isFinite(src.saveSeq) ? src.saveSeq : null,
    orderSent: src.orderSent === true,
    orderSeq: Number.isFinite(src.orderSeq) ? src.orderSeq : null,
  }
}

function pinsKnown(n) {
  return n.pinsReceived || n.pinsNonEmpty
}

function computeDone(s, n) {
  const step1 = n.homeExists
  const step2 = n.panelCount >= 1
    && (s.step2Done === true || s.resumedSaved === true)
  const step3 = s.step3Done === true || n.panelCount < 2 || s.resumedSaved === true
  const step4 = s.savedOk === true && !n.unsaved
    && (s.savedSig == null || !n.pinsNonEmpty || s.savedSig === n.pinsSig)
  return [step1, step2, step3, step4]
}

function effectiveDone(s, n) {
  if (!pinsKnown(n)) {
    if (Array.isArray(s.lastDone) && s.lastDone.length === STEP_COUNT) {
      return s.lastDone.map((x) => x === true)
    }
    // 受信前で直前の済みも残っていないときは、分かる印だけを保つ。
    return [
      false,
      s.step2Done === true || s.resumedSaved === true,
      s.step3Done === true || s.resumedSaved === true,
      s.savedOk === true && !n.unsaved,
    ]
  }
  return computeDone(s, n)
}

function firstUndone(done) {
  for (let i = 0; i < STEP_COUNT; i += 1) {
    if (!done[i]) return i + 1
  }
  return null
}

function targetsForStep(step) {
  if (step === 1) return ['s20-reg-home']
  if (step === 2) return ['s20-reg-panel', 'stick']
  if (step === 3) return ['s20-order-start']
  if (step === 4) return ['save']
  return []
}

export function derivePrepGuide(state, input) {
  if (!state || state.shown !== true) return null
  const n = normalizeInput(input)
  const done = effectiveDone(state, n)
  const panelCount = n.panelCount
  if (!n.showMap) {
    return {
      phase: 'entry',
      step: null,
      done,
      panelCount,
      action: null,
      targets: n.returning ? [] : ['s20-resume'],
    }
  }
  if (done.every(Boolean)) {
    return {
      phase: 'finished',
      step: null,
      done,
      panelCount,
      action: 'close',
      targets: [],
    }
  }
  const step = isValidStep(state.step) ? state.step : (firstUndone(done) ?? 1)
  const action = step === 2 ? 'all_registered' : step === 3 ? 'order_ok' : null
  return {
    phase: 'steps',
    step,
    done,
    panelCount,
    action,
    targets: n.returning ? [] : targetsForStep(step),
  }
}

function sameDone(a, b) {
  if (a === b) return true
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function samePrepGuideState(a, b) {
  if (a === b) return true
  if (!a || !b) return false
  const keys = Object.keys(b)
  if (Object.keys(a).length !== keys.length) return false
  for (const k of keys) {
    if (k === 'lastDone') {
      if (!sameDone(a.lastDone, b.lastDone)) return false
    } else if (a[k] !== b[k]) {
      return false
    }
  }
  return true
}

export function updatePrepGuide(prevState, input) {
  const prev = prevState && typeof prevState === 'object'
    ? prevState : createPrepGuideState()
  const s = { ...createPrepGuideState(), ...prev }
  if (Array.isArray(prev.lastDone)) s.lastDone = prev.lastDone.slice()
  const n = normalizeInput(input)
  // 受け取る前の空では何も変えない（済みの印も手順も動かさない）。
  if (!pinsKnown(n)) return prev
  const prevDone = Array.isArray(s.lastDone) ? s.lastDone.slice() : computeDone(s, n)
  let reset = false

  // ピンが「あった → 受け取った空」になったら新しい試験日（reset_pins）。
  // 受信前の空（pinsReceived=false）では戻さない。
  if (n.pinsNonEmpty) {
    s.hadPins = true
    if (!n.showMap) s.entryPinsSeen = true
  } else if (n.pinsReceived && s.hadPins === true) {
    reset = true
    s.hadPins = false
  }
  if (reset) {
    s.step2Done = false
    s.step3Done = false
    s.savedOk = false
    s.savedSig = null
    s.resumedSaved = false
    s.step = null
    s.entryPinsSeen = false
    s.lastDone = null
  }

  // 入口で前回のピンを見ていて地図作成に入った＝保存済みの地図を開いた。
  if (!reset && n.showMap && s.entryPinsSeen === true) {
    s.resumedSaved = true
    s.entryPinsSeen = false
  }

  // 順番を機体へ送って成功（押した瞬間だけ見る）。
  if (!reset) {
    if (n.orderSent && s.lastOrderSent !== true) s.step3Done = true
    if (n.orderSeq != null && s.lastOrderSeq != null
        && n.orderSeq !== s.lastOrderSeq) s.step3Done = true
  }
  s.lastOrderSent = n.orderSent
  if (n.orderSeq != null) s.lastOrderSeq = n.orderSeq

  // 保存の成功と、保存後の登録・順番の変更。
  const firstSaveObs = s.lastSaved === null && s.lastUnsaved === null
    && s.lastSaveSeq === null
  let saveEvent = false
  if (!reset && !firstSaveObs) {
    if (n.saveSeq != null && s.lastSaveSeq != null && n.saveSeq !== s.lastSaveSeq) {
      saveEvent = true
    }
    if (n.saved && s.lastSaved === false) saveEvent = true
    if (s.lastUnsaved === true && !n.unsaved && n.saved) saveEvent = true
  }
  if (reset) {
    s.savedOk = false
    s.savedSig = null
  } else {
    if (saveEvent && !n.unsaved) {
      s.savedOk = true
      s.savedSig = n.pinsNonEmpty ? n.pinsSig : null
    } else if (firstSaveObs && n.saved && !n.unsaved) {
      s.savedOk = true
      if (s.savedSig == null && n.pinsNonEmpty) s.savedSig = n.pinsSig
    }
    if (s.savedOk) {
      if (n.unsaved) {
        s.savedOk = false
      } else if (s.savedSig == null && n.pinsNonEmpty) {
        s.savedSig = n.pinsSig
      } else if (s.savedSig != null && n.pinsNonEmpty && s.savedSig !== n.pinsSig) {
        s.savedOk = false
      }
    }
  }
  s.lastSaved = n.saved
  s.lastUnsaved = n.unsaved
  if (n.saveSeq != null) s.lastSaveSeq = n.saveSeq

  const nextDone = computeDone(s, n)
  const allDone = nextDone.every(Boolean)
  const prevAllDone = prevDone.every(Boolean)

  if (reset) {
    s.step = s.shown ? (n.showMap ? 1 : null) : null
  } else if (s.shown) {
    if (!n.showMap) {
      // 入口の間は step を出さない（derivePrepGuide が entry を返す）。
    } else if (allDone) {
      s.step = null
    } else if (prevAllDone && !allDone) {
      // 全部済み（finished）のあとに変更があったら手順 4 に戻る。
      s.step = 4
    } else {
      const cur = isValidStep(s.step) ? s.step : null
      if (cur == null) {
        s.step = firstUndone(nextDone)
      } else if (!prevDone[cur - 1] && nextDone[cur - 1]) {
        // 済んだ手順の行き先は、済んでいない最初の手順。
        s.step = firstUndone(nextDone)
      }
    }
  } else if (allDone) {
    s.step = null
  }

  s.lastDone = nextDone.slice()
  return samePrepGuideState(prev, s) ? prev : s
}

export function startPrepGuide(prevState, input) {
  const s = updatePrepGuide(prevState, input)
  const n = normalizeInput(input)
  const done = effectiveDone(s, n)
  const next = { ...s, shown: true }
  if (!n.showMap) {
    next.step = null
  } else if (done.every(Boolean)) {
    next.step = null
  } else {
    next.step = firstUndone(done)
  }
  next.lastDone = done.slice()
  return next
}

export function stopPrepGuide(prevState, input) {
  const s = updatePrepGuide(prevState, input)
  if (s.shown === false && s.step === null) return s
  return { ...s, shown: false, step: null }
}

export function goToPrepGuideStep(prevState, input, step) {
  const s = updatePrepGuide(prevState, input)
  if (!s.shown || !isValidStep(step) || s.step === step) return s
  return { ...s, step }
}

export function advancePrepGuide(prevState, input) {
  const s = updatePrepGuide(prevState, input)
  const g = derivePrepGuide(s, input)
  if (!g) return s
  if (g.phase === 'finished') {
    return { ...s, shown: false, step: null }
  }
  if (g.phase !== 'steps') return s
  const pinsAvailable = pinsKnown(normalizeInput(input))
  let next = s
  let changed = false
  if (g.action === 'all_registered' && s.step2Done !== true
      && pinsAvailable && g.panelCount >= 1) {
    next = { ...next, step2Done: true }
    changed = true
  }
  if (g.action === 'order_ok' && s.step3Done !== true && pinsAvailable) {
    next = { ...next, step3Done: true }
    changed = true
  }
  if (!changed) return s
  return updatePrepGuide(next, input)
}
