// D140 試験準備（S-20）の手順の案内の判定の単体テスト。
// 期待値は実装の関数から作らず、リテラルで縛る。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  PREP_GUIDE_STORAGE_KEY,
  advancePrepGuide,
  createPrepGuideState,
  derivePrepGuide,
  goToPrepGuideStep,
  parsePrepGuide,
  readPrepGuide,
  startPrepGuide,
  stopPrepGuide,
  updatePrepGuide,
  writePrepGuide,
} from '../../src/screens/prepGuide.js'

const HOME = { id: 'h', name: 'HOME', kind: 'HOME', pose: { position: { x: 0, y: 0 } } }
const P1 = { id: 'p1', name: 'P1', kind: 'PANEL', pose: { position: { x: 1, y: 0 } } }
const P2 = { id: 'p2', name: 'P2', kind: 'PANEL', pose: { position: { x: 2, y: 0 } } }
const P3 = { id: 'p3', name: 'P3', kind: 'PANEL', pose: { position: { x: 3, y: 0 } } }

const BASE = {
  showMap: true,
  pins: [],
  pinsReceived: true,
  unsaved: false,
  returning: false,
  saved: false,
  orderSent: false,
}

function upd(state, patch = {}) {
  return updatePrepGuide(state, { ...BASE, ...patch })
}

function started(patch = {}) {
  const input = { ...BASE, ...patch }
  let s = updatePrepGuide(createPrepGuideState(), input)
  s = startPrepGuide(s, input)
  return { state: s, input }
}

function memStorage(initial = {}) {
  const m = new Map(Object.entries(initial))
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)) },
    removeItem: (k) => { m.delete(k) },
  }
}

test('最初は guide は null。入口で始めると entry で入口ボタンを指す', () => {
  assert.equal(derivePrepGuide(createPrepGuideState(), BASE), null)
  const input = { ...BASE, showMap: false }
  let s = startPrepGuide(createPrepGuideState(), input)
  assert.deepEqual(derivePrepGuide(s, input), {
    phase: 'entry',
    step: null,
    done: [false, false, true, false],
    panelCount: 0,
    action: null,
    targets: ['s20-resume'],
  })
  // 入口に前回のピンがあっても入口ボタンの helpKey は同じ
  const prevInput = { ...BASE, showMap: false, pins: [HOME, P1] }
  s = startPrepGuide(createPrepGuideState(), prevInput)
  assert.equal(derivePrepGuide(s, prevInput).phase, 'entry')
  assert.deepEqual(derivePrepGuide(s, prevInput).targets, ['s20-resume'])
})

test('入口で見た前回のピンから地図作成に入ると、2・3 も初めから済み', () => {
  const entryInput = { ...BASE, showMap: false, pins: [HOME, P1] }
  let s = startPrepGuide(createPrepGuideState(), entryInput)
  const mapInput = { ...entryInput, showMap: true }
  s = updatePrepGuide(s, mapInput)
  const g = derivePrepGuide(s, mapInput)
  assert.deepEqual(g.done, [true, true, true, false])
  assert.equal(g.panelCount, 1)
  assert.equal(g.phase, 'steps')
  assert.equal(g.step, 4)
  assert.equal(g.action, null)
  assert.deepEqual(g.targets, ['save'])
})

test('前回の地図に配電盤が 0 件なら、開いても 2 は済みにしない', () => {
  const entryInput = { ...BASE, showMap: false, pins: [HOME] }
  let s = startPrepGuide(createPrepGuideState(), entryInput)
  const mapInput = { ...entryInput, showMap: true }
  s = updatePrepGuide(s, mapInput)
  const g = derivePrepGuide(s, mapInput)
  assert.deepEqual(g.done, [true, false, true, false])
  assert.equal(g.panelCount, 0)
  assert.equal(g.step, 2)
  // 盤を 1 件登録すると 2 が済み、3 も <2 で済みなので 4 へ進む
  const added = { ...mapInput, pins: [HOME, P1] }
  s = updatePrepGuide(s, added)
  const g2 = derivePrepGuide(s, added)
  assert.deepEqual(g2.done, [true, true, true, false])
  assert.equal(g2.step, 4)
})

test('手順 1: 待機場所ピンで済みになり、済んでいない次の手順 2 へ自動で進む', () => {
  const empty = { ...BASE, pins: [] }
  let { state: s } = started(empty)
  let g = derivePrepGuide(s, empty)
  assert.equal(g.phase, 'steps')
  assert.equal(g.step, 1)
  assert.equal(g.action, null)
  assert.deepEqual(g.targets, ['s20-reg-home'])

  const withHome = { ...BASE, pins: [HOME] }
  s = updatePrepGuide(s, withHome)
  g = derivePrepGuide(s, withHome)
  assert.deepEqual(g.done, [true, false, true, false])
  assert.equal(g.step, 2)
  assert.equal(g.action, 'all_registered')
  assert.deepEqual(g.targets, ['s20-reg-panel', 'stick'])
})

test('手順 2: 配電盤が増えただけでは進めず、「全て登録した」で進む', () => {
  const one = { ...BASE, pins: [HOME, P1] }
  let { state: s } = started(one)
  s = updatePrepGuide(s, one)
  assert.equal(derivePrepGuide(s, one).step, 2)

  const two = { ...BASE, pins: [HOME, P1, P2] }
  s = updatePrepGuide(s, two)
  let g = derivePrepGuide(s, two)
  assert.deepEqual(g.done, [true, false, false, false])
  assert.equal(g.panelCount, 2)
  assert.equal(g.step, 2)

  s = advancePrepGuide(s, two)
  g = derivePrepGuide(s, two)
  assert.deepEqual(g.done, [true, true, false, false])
  assert.equal(g.step, 3)
  assert.equal(g.action, 'order_ok')
  assert.deepEqual(g.targets, ['s20-order-start'])
})

test('手順 2: 盤が 1 件なら「全て登録した」のあと 3 は <2 で済みなので 4 へ', () => {
  const one = { ...BASE, pins: [HOME, P1] }
  let { state: s } = started(one)
  s = updatePrepGuide(s, one)
  s = advancePrepGuide(s, one)
  const g = derivePrepGuide(s, one)
  assert.deepEqual(g.done, [true, true, true, false])
  assert.equal(g.step, 4)
  assert.equal(g.action, null)
  assert.deepEqual(g.targets, ['save'])
})

test('手順 3: 配電盤 0・1 件は済み、2 件は未完了（境界）', () => {
  for (const [panels, expected] of [[[], true], [[P1], true], [[P1, P2], false]]) {
    const input = { ...BASE, pins: [HOME, ...panels] }
    let { state: s } = started(input)
    s = updatePrepGuide(s, input)
    const g = derivePrepGuide(s, input)
    assert.equal(g.done[2], expected, `panels=${panels.length}`)
    assert.equal(g.panelCount, panels.length)
  }
})

test('手順 3: 順番を機体へ送って成功したら済みになり 4 へ進む', () => {
  const input = { ...BASE, pins: [HOME, P1, P2] }
  let { state: s } = started(input)
  s = updatePrepGuide(s, input)
  s = advancePrepGuide(s, input)
  assert.equal(derivePrepGuide(s, input).step, 3)

  const sent = { ...input, orderSent: true }
  s = updatePrepGuide(s, sent)
  const g = derivePrepGuide(s, sent)
  assert.deepEqual(g.done, [true, true, true, false])
  assert.equal(g.step, 4)
  assert.equal(g.action, null)
})

test('手順 3: 「この順でよい」で済みになり 4 へ進む', () => {
  const input = { ...BASE, pins: [HOME, P1, P2] }
  let { state: s } = started(input)
  s = updatePrepGuide(s, input)
  s = advancePrepGuide(s, input)
  assert.equal(derivePrepGuide(s, input).action, 'order_ok')

  s = advancePrepGuide(s, input)
  const g = derivePrepGuide(s, input)
  assert.deepEqual(g.done, [true, true, true, false])
  assert.equal(g.step, 4)
})

test('手順 4: 保存でき、未保存が無いとき済み。全部済んだら finished と close', () => {
  const input = { ...BASE, pins: [HOME, P1, P2], unsaved: true }
  let { state: s } = started(input)
  s = updatePrepGuide(s, input)
  s = advancePrepGuide(s, input)
  s = advancePrepGuide(s, input)
  let g = derivePrepGuide(s, input)
  assert.equal(g.step, 4)
  assert.deepEqual(g.done, [true, true, true, false])

  // 保存の成功が来ても未保存が残っていれば済みにしない
  const savedButUnsaved = { ...input, saved: true, unsaved: true }
  s = updatePrepGuide(s, savedButUnsaved)
  g = derivePrepGuide(s, savedButUnsaved)
  assert.equal(g.done[3], false)
  assert.equal(g.step, 4)

  const saved = { ...input, saved: true, unsaved: false }
  s = updatePrepGuide(s, saved)
  g = derivePrepGuide(s, saved)
  assert.deepEqual(g, {
    phase: 'finished',
    step: null,
    done: [true, true, true, true],
    panelCount: 2,
    action: 'close',
    targets: [],
  })
})

test('finished のあとに未保存の変更があれば手順 4 に戻る', () => {
  const input = { ...BASE, pins: [HOME, P1, P2], unsaved: false }
  let { state: s } = started(input)
  s = updatePrepGuide(s, input)
  s = advancePrepGuide(s, input)
  s = advancePrepGuide(s, input)
  s = updatePrepGuide(s, { ...input, saved: true })
  assert.equal(derivePrepGuide(s, { ...input, saved: true }).phase, 'finished')

  const changed = { ...input, saved: true, unsaved: true }
  s = updatePrepGuide(s, changed)
  const g = derivePrepGuide(s, changed)
  assert.equal(g.phase, 'steps')
  assert.equal(g.step, 4)
  assert.deepEqual(g.done, [true, true, true, false])
})

test('保存のあとに配電盤を足す・順番を変えると 4 の済みが外れて手順 4 に戻る', () => {
  const base = { ...BASE, pins: [HOME, P1, P2], saved: true, unsaved: false, saveSeq: 0 }
  let { state: s } = started(base)
  s = updatePrepGuide(s, base)
  s = advancePrepGuide(s, base)
  s = advancePrepGuide(s, base)
  // 保存済みで未保存が無いので、初めから finished
  assert.equal(derivePrepGuide(s, base).phase, 'finished')

  // 配電盤を足す → 4 が外れて手順 4
  const added = { ...base, pins: [HOME, P1, P2, P3] }
  s = updatePrepGuide(s, added)
  let g = derivePrepGuide(s, added)
  assert.equal(g.phase, 'steps')
  assert.equal(g.step, 4)
  assert.equal(g.done[3], false)

  // 再保存（saveSeq が増える）でまた finished
  const resaved = { ...added, saveSeq: 1 }
  s = updatePrepGuide(s, resaved)
  assert.equal(derivePrepGuide(s, resaved).phase, 'finished')

  // 順番だけ入れ替えても 4 が外れて手順 4
  const reordered = { ...resaved, pins: [HOME, P2, P1] }
  s = updatePrepGuide(s, reordered)
  g = derivePrepGuide(s, reordered)
  assert.equal(g.phase, 'steps')
  assert.equal(g.step, 4)
  assert.deepEqual(g.done, [true, true, true, false])
})

test('finished のあとに前の手順も崩れる変更があっても、手順 4 に戻る', () => {
  const input = { ...BASE, pins: [HOME, P1, P2] }
  let { state: s } = started(input)
  s = updatePrepGuide(s, input)
  s = advancePrepGuide(s, input)
  s = advancePrepGuide(s, input)
  s = updatePrepGuide(s, { ...input, saved: true })
  assert.equal(derivePrepGuide(s, { ...input, saved: true }).phase, 'finished')

  // 待機場所が消えて未保存にもなった（手順 1 も崩れる）→ 4 に戻す
  const broken = { ...input, saved: true, unsaved: true, pins: [P1, P2] }
  s = updatePrepGuide(s, broken)
  const g = derivePrepGuide(s, broken)
  assert.equal(g.phase, 'steps')
  assert.equal(g.step, 4)
  assert.deepEqual(g.done, [false, true, true, false])
})

test('番号でどの手順にも移れる。移っても済みは変わらず、勝手に次へ飛ばない', () => {
  const empty = { ...BASE, pins: [] }
  let { state: s } = started(empty)
  assert.equal(derivePrepGuide(s, empty).step, 1)

  // 先の手順 3 へ移ってから、手順 1 を済ませる
  s = goToPrepGuideStep(s, empty, 3)
  let g = derivePrepGuide(s, empty)
  assert.equal(g.step, 3)
  assert.deepEqual(g.done, [false, false, true, false])
  const withHome = { ...BASE, pins: [HOME] }
  s = updatePrepGuide(s, withHome)
  g = derivePrepGuide(s, withHome)
  assert.deepEqual(g.done, [true, false, true, false])
  assert.equal(g.step, 3)

  // 済んだ手順 1 へ戻っても、その場で次へ飛ばさない
  s = goToPrepGuideStep(s, withHome, 1)
  assert.equal(derivePrepGuide(s, withHome).step, 1)
  s = updatePrepGuide(s, withHome)
  assert.equal(derivePrepGuide(s, withHome).step, 1)
})

test('済んだ手順 2 に戻って「全て登録した」を押すと、済んでいない最初の手順へ進む', () => {
  const input = { ...BASE, pins: [HOME, P1, P2] }
  let { state: s } = started(input)
  s = advancePrepGuide(s, input)
  assert.equal(derivePrepGuide(s, input).step, 3)

  s = goToPrepGuideStep(s, input, 2)
  s = updatePrepGuide(s, input)
  // 移っただけ・入力が来ただけでは飛ばない
  assert.equal(derivePrepGuide(s, input).step, 2)
  s = advancePrepGuide(s, input)
  assert.equal(derivePrepGuide(s, input).step, 3)

  // 先に残っている手順があれば、次の番号ではなくそこへ
  const noHome = { ...input, pins: [P1, P2] }
  s = goToPrepGuideStep(s, noHome, 2)
  s = advancePrepGuide(s, noHome)
  assert.equal(derivePrepGuide(s, noHome).step, 1)
})

test('済んだ手順 3 に戻って「この順でよい」を押すと、済んでいない最初の手順へ進む', () => {
  const input = { ...BASE, pins: [HOME, P1, P2] }
  let { state: s } = started(input)
  s = advancePrepGuide(s, input)
  s = advancePrepGuide(s, input)
  assert.equal(derivePrepGuide(s, input).step, 4)

  s = goToPrepGuideStep(s, input, 3)
  s = updatePrepGuide(s, input)
  assert.equal(derivePrepGuide(s, input).step, 3)
  s = advancePrepGuide(s, input)
  assert.equal(derivePrepGuide(s, input).step, 4)

  // 配電盤 1 件で初めから済みの手順 3 でも進む
  const one = { ...BASE, pins: [HOME, P1] }
  let { state: s1 } = started(one)
  s1 = goToPrepGuideStep(s1, one, 3)
  s1 = advancePrepGuide(s1, one)
  assert.equal(derivePrepGuide(s1, one).step, 2)
})

test('全部済んでいるとき、番号で戻って押すと finished（出したまま）', () => {
  // 続きから開いた地図は 2・3 が初めから済み。保存もできている
  const entry = { ...BASE, showMap: false, pins: [HOME, P1, P2] }
  let s = startPrepGuide(createPrepGuideState(), entry)
  const input = { ...entry, showMap: true, saved: true }
  s = updatePrepGuide(s, input)
  assert.equal(derivePrepGuide(s, input).phase, 'finished')

  for (const step of [2, 3]) {
    s = goToPrepGuideStep(s, input, step)
    assert.equal(derivePrepGuide(s, input).phase, 'finished')
    assert.equal(derivePrepGuide(s, input).action, 'close')
  }
})

test('残っていた手順 2 を「全て登録した」で済ませて全部そろうと finished', () => {
  const input = { ...BASE, pins: [HOME, P1], saved: true }
  let { state: s } = started(input)
  s = goToPrepGuideStep(s, input, 2)
  s = advancePrepGuide(s, input)
  const g = derivePrepGuide(s, input)
  assert.equal(g.phase, 'finished')
  assert.equal(s.shown, true)
  assert.equal(s.step, null)
})

test('ピンを受け取る前は、押しても進まない', () => {
  const input = { ...BASE, pins: [HOME, P1, P2] }
  let { state: s } = started(input)
  s = advancePrepGuide(s, input)
  const before = { ...BASE, pins: [], pinsReceived: false }
  for (const step of [2, 3]) {
    s = goToPrepGuideStep(s, input, step)
    const after = advancePrepGuide(s, before)
    assert.equal(after.step, step)
    assert.equal(after.step3Done, false)
  }
})

test('配電盤が 0 件の手順 2 は、先の手順が残っていても押して移らない', () => {
  const none = { ...BASE, pins: [] }
  let { state: s } = started(none)
  s = goToPrepGuideStep(s, none, 2)
  s = advancePrepGuide(s, none)
  assert.equal(derivePrepGuide(s, none).step, 2)
  assert.equal(s.step2Done, false)
})

test('今の手順が未完了→完了に変わったときだけ次へ進む', () => {
  const input = { ...BASE, pins: [HOME, P1, P2] }
  let { state: s } = started(input)
  s = updatePrepGuide(s, input)
  assert.equal(derivePrepGuide(s, input).step, 2)

  // 手順 2 にいる間に手順 1（待機場所）が外れても、手順 2 は飛ばない
  const noHome = { ...input, pins: [P1, P2] }
  s = updatePrepGuide(s, noHome)
  const g = derivePrepGuide(s, noHome)
  assert.equal(g.step, 2)
  assert.equal(g.done[0], false)
})

test('待機場所へ戻る途中は targets を空にする', () => {
  const input = { ...BASE, pins: [HOME, P1, P2] }
  let { state: s } = started(input)
  s = updatePrepGuide(s, input)
  assert.deepEqual(derivePrepGuide(s, input).targets, ['s20-reg-panel', 'stick'])

  const returning = { ...input, returning: true }
  s = updatePrepGuide(s, returning)
  assert.deepEqual(derivePrepGuide(s, returning).targets, [])

  const entry = { ...BASE, showMap: false, pins: [HOME], returning: true }
  const es = startPrepGuide(createPrepGuideState(), entry)
  assert.deepEqual(derivePrepGuide(es, entry).targets, [])
})

test('途中でやめても、出しているか・2 と 3 を押したかを覚えていて再開できる', () => {
  const input = { ...BASE, pins: [HOME, P1, P2] }
  let { state: s } = started(input)
  s = updatePrepGuide(s, input)
  s = advancePrepGuide(s, input)
  assert.equal(derivePrepGuide(s, input).step, 3)

  s = stopPrepGuide(s, input)
  assert.equal(derivePrepGuide(s, input), null)

  s = startPrepGuide(s, input)
  const g = derivePrepGuide(s, input)
  assert.equal(g.phase, 'steps')
  assert.equal(g.step, 3)
  assert.deepEqual(g.done, [true, true, false, false])
})

test('読み込み直し: 出しているか・2 と 3 を押したかを localStorage から戻す', () => {
  const input = { ...BASE, pins: [HOME, P1, P2] }
  let { state: s } = started(input)
  s = updatePrepGuide(s, input)
  s = advancePrepGuide(s, input)
  s = advancePrepGuide(s, input)
  assert.equal(derivePrepGuide(s, input).step, 4)

  const st = memStorage()
  writePrepGuide(s, st)
  const loaded = readPrepGuide(st)
  assert.equal(loaded.shown, true)
  assert.equal(loaded.step2Done, true)
  assert.equal(loaded.step3Done, true)
  assert.equal(loaded.step, 4)

  const g = derivePrepGuide(updatePrepGuide(loaded, input), input)
  assert.equal(g.phase, 'steps')
  assert.equal(g.step, 4)
  assert.deepEqual(g.done, [true, true, true, false])
})

test('localStorage が壊れていても読めなくても落ちない', () => {
  const corrupt = memStorage({ [PREP_GUIDE_STORAGE_KEY]: '{bad' })
  assert.deepEqual(readPrepGuide(corrupt), createPrepGuideState())

  const wrong = memStorage({
    [PREP_GUIDE_STORAGE_KEY]: JSON.stringify({
      shown: 'yes', step: 9, step2Done: 1, step3Done: null, savedOk: 'x',
      savedSig: 3, resumedSaved: 1, hadPins: 'yes', lastDone: [true, false],
    }),
  })
  const parsed = readPrepGuide(wrong)
  assert.equal(parsed.shown, false)
  assert.equal(parsed.step, null)
  assert.equal(parsed.step2Done, false)
  assert.equal(parsed.step3Done, false)
  assert.equal(parsed.savedOk, false)
  assert.equal(parsed.savedSig, null)
  assert.equal(parsed.resumedSaved, false)
  assert.equal(parsed.hadPins, false)
  assert.equal(parsed.lastDone, null)

  const throwing = {
    getItem() { throw new Error('blocked') },
    setItem() { throw new Error('blocked') },
  }
  assert.deepEqual(readPrepGuide(throwing), createPrepGuideState())
  assert.doesNotThrow(() => writePrepGuide(createPrepGuideState(), throwing))
  assert.doesNotThrow(() => readPrepGuide())
  assert.deepEqual(parsePrepGuide(null), createPrepGuideState())
  assert.deepEqual(parsePrepGuide([]), createPrepGuideState())
})

test('hadPins が無い旧保存データは、進んだ印があればピンがあったとみなす', () => {
  const old = memStorage({
    [PREP_GUIDE_STORAGE_KEY]: JSON.stringify({
      shown: true, step: 2, step2Done: true, step3Done: true,
    }),
  })
  const parsed = readPrepGuide(old)
  assert.equal(parsed.hadPins, true)

  const empty = { ...BASE, pins: [], pinsReceived: true }
  const reset = updatePrepGuide(parsed, empty)
  assert.equal(reset.hadPins, false)
  assert.equal(reset.step2Done, false)
  assert.equal(reset.step3Done, false)
})

test('制御系を起動し直して入口→再開しても、手順 1〜3 の済みを消さない', () => {
  // 旧実装が地図の世代に使っていた値。いまは入力に無く、渡されても無視する。
  const prev = { ...BASE, pins: [HOME, P1, P2, P3], unsaved: false, saved: true, mapId: 'gen-A' }
  let { state: s } = started(prev)
  s = updatePrepGuide(s, prev)
  s = advancePrepGuide(s, prev)
  s = advancePrepGuide(s, prev)
  assert.equal(derivePrepGuide(s, prev).phase, 'finished')

  // 起動し直しで新しい世代の入口（ピンは前回のものがまだ届いている）
  const entry = { ...prev, showMap: false, mapId: 'gen-B' }
  s = updatePrepGuide(s, entry)
  assert.equal(derivePrepGuide(s, entry).phase, 'entry')

  // 続きから再開で保存済みの地図へ（未保存あり）
  const resumed = { ...prev, showMap: true, unsaved: true, mapId: 'gen-A' }
  s = updatePrepGuide(s, resumed)
  const g = derivePrepGuide(s, resumed)
  assert.deepEqual(g.done, [true, true, true, false])
  assert.equal(g.phase, 'steps')
  assert.equal(g.step, 4)
  assert.equal(g.panelCount, 3)
})

test('受け取る前の空では何も変えず、受け取った空で新しい試験日として初めに戻す', () => {
  const input = { ...BASE, pins: [HOME, P1, P2] }
  let { state: s } = started(input)
  s = updatePrepGuide(s, input)
  s = advancePrepGuide(s, input)
  s = advancePrepGuide(s, input)
  const before = derivePrepGuide(s, input)
  assert.deepEqual(before.done, [true, true, true, false])
  assert.equal(before.step, 4)

  // 画面を閉じている間に別端末が新しい試験日にした想定で、保存から読み直す
  const st = memStorage()
  writePrepGuide(s, st)
  const loaded = readPrepGuide(st)
  assert.equal(loaded.hadPins, true)

  // 未受信の空: 済みの印も手順も動かさない
  const unreceived = { ...BASE, pins: [], pinsReceived: false }
  const kept = updatePrepGuide(loaded, unreceived)
  const gKept = derivePrepGuide(kept, unreceived)
  assert.deepEqual(gKept.done, before.done)
  assert.equal(gKept.step, 4)
  assert.equal(kept.step2Done, true)
  assert.equal(kept.step3Done, true)
  assert.equal(kept.hadPins, true)

  // 受け取った空: 初めに戻す（手順 3 は 2 件未満で済みのまま）
  const receivedEmpty = { ...unreceived, pinsReceived: true }
  const reset = updatePrepGuide(kept, receivedEmpty)
  const g = derivePrepGuide(reset, receivedEmpty)
  assert.deepEqual(g.done, [false, false, true, false])
  assert.equal(g.step, 1)
  assert.equal(reset.step2Done, false)
  assert.equal(reset.step3Done, false)
  assert.equal(reset.hadPins, false)
  assert.equal(reset.savedOk, false)
})

test('画面を閉じている間に新しい試験日になった場合も、開き直して空を受け取ったら戻す', () => {
  const input = { ...BASE, pins: [HOME, P1, P2] }
  let { state: s } = started(input)
  s = updatePrepGuide(s, input)
  s = advancePrepGuide(s, input)
  s = advancePrepGuide(s, input)
  s = stopPrepGuide(s, input)

  const st = memStorage()
  writePrepGuide(s, st)
  const loaded = readPrepGuide(st)
  const empty = { ...BASE, pins: [], pinsReceived: true }
  const reset = updatePrepGuide(loaded, empty)
  assert.equal(reset.step2Done, false)
  assert.equal(reset.step3Done, false)
  assert.equal(reset.hadPins, false)
  assert.equal(reset.step, null)

  const restarted = startPrepGuide(reset, empty)
  const g = derivePrepGuide(restarted, empty)
  assert.equal(g.phase, 'steps')
  assert.equal(g.step, 1)
  assert.deepEqual(g.done, [false, false, true, false])
})

test('配電盤が 0 件なら「全て登録した」を押していても手順 2 は済みにしない', () => {
  const one = { ...BASE, pins: [HOME, P1] }
  let { state: s } = started(one)
  s = updatePrepGuide(s, one)
  s = advancePrepGuide(s, one)
  assert.equal(s.step2Done, true)

  const zero = { ...one, pins: [HOME] }
  s = updatePrepGuide(s, zero)
  let g = derivePrepGuide(s, zero)
  assert.equal(g.panelCount, 0)
  assert.equal(g.done[1], false)
  assert.equal(g.done[2], true)

  // 0 件で「全て登録した」を押しても済みにならず、盤を足しただけでも済みにしない
  const empty = { ...BASE, pins: [HOME] }
  let { state: s2 } = started(empty)
  s2 = updatePrepGuide(s2, empty)
  assert.equal(derivePrepGuide(s2, empty).step, 2)
  s2 = advancePrepGuide(s2, empty)
  assert.equal(s2.step2Done, false)
  assert.equal(derivePrepGuide(s2, empty).step, 2)

  const added = { ...empty, pins: [HOME, P1] }
  s2 = updatePrepGuide(s2, added)
  g = derivePrepGuide(s2, added)
  assert.equal(g.done[1], false)
  assert.equal(g.step, 2)
})

test('手順 3 を先に済ませたら、残っている手順 1 へ進む', () => {
  const input = { ...BASE, pins: [P1, P2] }
  let { state: s } = started(input)
  assert.equal(derivePrepGuide(s, input).step, 1)

  s = goToPrepGuideStep(s, input, 3)
  const sent = { ...input, orderSent: true }
  s = updatePrepGuide(s, sent)
  const g = derivePrepGuide(s, sent)
  assert.deepEqual(g.done, [false, false, true, false])
  assert.equal(g.step, 1)
})

test('手順 4 を先に済ませたら、残っている手順 1 へ進む', () => {
  const input = { ...BASE, pins: [], unsaved: true }
  let { state: s } = started(input)
  assert.equal(derivePrepGuide(s, input).step, 1)

  s = goToPrepGuideStep(s, input, 4)
  assert.equal(derivePrepGuide(s, input).step, 4)
  const saved = { ...input, saved: true, unsaved: false }
  s = updatePrepGuide(s, saved)
  const g = derivePrepGuide(s, saved)
  assert.deepEqual(g.done, [false, false, true, true])
  assert.equal(g.step, 1)
})

test('保存後に読み込み直しても、ピンが変わっていなければ finished のまま', () => {
  const input = { ...BASE, pins: [HOME, P1, P2], unsaved: false, saved: true }
  let { state: s } = started(input)
  s = updatePrepGuide(s, input)
  s = advancePrepGuide(s, input)
  s = advancePrepGuide(s, input)
  s = updatePrepGuide(s, input)
  assert.equal(derivePrepGuide(s, input).phase, 'finished')

  const st = memStorage()
  writePrepGuide(s, st)
  const loaded = readPrepGuide(st)
  const gSame = derivePrepGuide(updatePrepGuide(loaded, input), input)
  assert.equal(gSame.phase, 'finished')

  const changed = { ...input, pins: [HOME, P1, P2, P3] }
  const gChanged = derivePrepGuide(updatePrepGuide(loaded, changed), changed)
  assert.equal(gChanged.phase, 'steps')
  assert.equal(gChanged.step, 4)
  assert.equal(gChanged.done[3], false)
})
