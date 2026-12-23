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
  unsaved: false,
  returning: false,
  mapId: 'map-1',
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

test('済んだ手順に移って「全て登録した」を押しても次へ飛ばない', () => {
  const input = { ...BASE, pins: [HOME, P1, P2] }
  let { state: s } = started(input)
  s = updatePrepGuide(s, input)
  s = advancePrepGuide(s, input)
  assert.equal(derivePrepGuide(s, input).step, 3)

  s = goToPrepGuideStep(s, input, 2)
  assert.equal(derivePrepGuide(s, input).step, 2)
  s = advancePrepGuide(s, input)
  const g = derivePrepGuide(s, input)
  assert.equal(g.step, 2)
  assert.equal(g.done[1], true)
  assert.equal(g.done[2], false)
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
      savedSig: 3, resumedSaved: 1, mapId: 5,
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
  assert.equal(parsed.mapId, '')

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

test('新しい試験日（地図の世代が変わった）ら進みを初めに戻す', () => {
  const input = { ...BASE, pins: [HOME, P1, P2], unsaved: true }
  let { state: s } = started(input)
  s = updatePrepGuide(s, input)
  s = advancePrepGuide(s, input)
  s = advancePrepGuide(s, input)
  const saved = { ...input, saved: true, unsaved: false }
  s = updatePrepGuide(s, saved)
  assert.equal(derivePrepGuide(s, saved).phase, 'finished')

  // 同じ世代・未受信（空文字）では戻さない
  const noMapId = { ...saved, mapId: '' }
  assert.equal(derivePrepGuide(updatePrepGuide(s, noMapId), noMapId).phase, 'finished')
  assert.equal(derivePrepGuide(updatePrepGuide(s, saved), saved).phase, 'finished')

  const newDay = { ...saved, mapId: 'map-2', pins: [] }
  const reset = updatePrepGuide(s, newDay)
  const g = derivePrepGuide(reset, newDay)
  assert.equal(g.phase, 'steps')
  assert.equal(g.step, 1)
  assert.deepEqual(g.done, [false, false, true, false])
  assert.equal(g.panelCount, 0)
})

test('新しい試験日（ピンがあった→空）でも戻し、まだ受け取っていない空では戻さない', () => {
  // 未受信の空: 前回の「2 を押した」を忘れない
  const persisted = parsePrepGuide(JSON.stringify({
    v: 1, shown: true, step: 2, step2Done: true, step3Done: false, mapId: 'map-1',
  }))
  const unreceived = { ...BASE, pins: [], mapId: 'map-1' }
  const kept = updatePrepGuide(persisted, unreceived)
  const gKept = derivePrepGuide(kept, unreceived)
  assert.equal(gKept.done[1], true)
  assert.equal(gKept.step, 2)

  // 一度届いたあとの空は新しい試験日
  const input = { ...BASE, pins: [HOME, P1, P2] }
  let { state: s } = started(input)
  s = updatePrepGuide(s, input)
  s = advancePrepGuide(s, input)
  assert.equal(derivePrepGuide(s, input).done[1], true)

  const empty = { ...input, pins: [] }
  s = updatePrepGuide(s, empty)
  const g = derivePrepGuide(s, empty)
  assert.deepEqual(g.done, [false, false, true, false])
  assert.equal(g.step, 1)

  // 空が続いても落ちない
  const stillEmpty = updatePrepGuide(s, empty)
  assert.equal(derivePrepGuide(stillEmpty, empty).step, 1)
})

test('別端末から新しい試験日を始めた場合も、世代かピンの変化で戻す', () => {
  const persisted = parsePrepGuide(JSON.stringify({
    v: 1, shown: true, step: 4, step2Done: true, step3Done: true, mapId: 'old-map',
  }))
  const newMap = { ...BASE, pins: [], mapId: 'new-map' }
  const reset = updatePrepGuide(persisted, newMap)
  const g = derivePrepGuide(reset, newMap)
  assert.equal(g.step, 1)
  assert.deepEqual(g.done, [false, false, true, false])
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
