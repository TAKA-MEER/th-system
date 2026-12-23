// D155・D156: 人を地図の上に出して選ぶ計算と、2 点指示の仮のピン。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  placeCandidates, resolveTap, sampleSelection, ghostOnMap, samePersonRadius,
  PERSON_STALE_MS, SAME_PERSON_MAX_M,
} from '../../src/parts/personPlace.js'
import { startSelection, stepSelection, VERIFY_MS } from '../../src/parts/selectionCheck.js'
import {
  offscreenMarkers, stepApproach, approachCamera, worldToViewBox, APPROACH_INIT,
} from '../../src/parts/personView.js'
import { twoPointReduce, twoPointYaw, spacingOk, TWO_POINT_INIT } from '../../src/parts/twoPointPin.js'
import { addPose, stepPlace, SCAN_PLACE_INIT, HOLD_SEC } from '../../src/parts/scanPose.js'
import { computeMapView, worldToCanvas, rotateViewPoint } from '../../src/mapGeometry.js'

const D = Math.PI / 180
const close = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b}`)

const pose = (t, x = 0, y = 0, yaw = 0) => ({ t, x, y, yaw, frame: 'map' })
const buf = (...ps) => ps.reduce(addPose, [])
// base_link の候補の一覧
const msg = (t, cands, extra = {}) => ({
  header: { stamp: { sec: Math.floor(t), nanosec: Math.round((t % 1) * 1e9) }, frame_id: 'base_link' },
  candidates: cands.map(([x, y]) => ({ x, y })),
  selected_index: -1, is_lost: false, lost_reason: '', ...extra,
})

test('候補は測ったときの位置と向きで地図に置く（旋回中）', () => {
  const b = buf(pose(1.0, 1, 0, 0), pose(1.2, 1, 0, 90 * D))
  const m = msg(1.1, [[2, 0]])
  const st = stepPlace(SCAN_PLACE_INIT, m, b, placeCandidates)
  const p = st.shown.points[0]
  close(p.x, 1 + 2 * Math.cos(45 * D))
  close(p.y, 2 * Math.sin(45 * D))
  assert.equal(p.index, 0)
  assert.equal(p.msg, m)
})

test('位置がまだ届かなければ待ち、合わない間が長ければ古い人を消す', () => {
  const b = buf(pose(1.0), pose(1.05, 0.5))
  let st = stepPlace(SCAN_PLACE_INIT, msg(1.0, [[1, 0]]), b, placeCandidates)
  assert.ok(st.shown)
  st = stepPlace(st, msg(1.0 + HOLD_SEC + 0.1, [[1, 0]]), b, placeCandidates)
  assert.equal(st.shown, null)
})

test('選んでいる人の印は selected_index。見失いの間は付けない', () => {
  const two = [[1, 0], [1, 1]]
  assert.deepEqual(placeCandidates(msg(1, two, { selected_index: 1 }), pose(1)).map((p) => p.selected), [false, true])
  assert.deepEqual(placeCandidates(msg(1, two, { selected_index: 1, is_lost: true }), pose(1))
    .map((p) => p.selected), [false, false])
})

// 静止した機体で、shown の index 番を押す
function tap(shownCands, index, latestCands, over = {}) {
  const t0 = 10, t1 = over.t1 ?? 10.2
  const person = placeCandidates(msg(t0, shownCands), pose(t0))[index]
  return resolveTap({
    person,
    latest: msg(t1, latestCands, over.extra),
    ageMs: over.ageMs ?? 50,
    buf: buf(pose(t0 - 1), pose(t0), pose(t1)),
    pose: over.pose ?? pose(t1),
  })
}
const A = [2, 0], B = [2, 1.5]

test('並びが入れ替わっても、同じ人の今の番号を送る', () => {
  assert.equal(tap([A, B], 0, [B, A]).index, 1)
  assert.equal(tap([A, B], 1, [B, A]).index, 0)
})

test('人が増えても減っても、同じ人の番号になる', () => {
  assert.equal(tap([A], 0, [[0.5, -1], A]).index, 1)
  assert.equal(tap([B, A], 1, [A]).index, 0)
})

test('少し歩いた分は同じ人。時間に合わせた距離より遠ければ送らない', () => {
  assert.equal(tap([A, B], 0, [B, [2.3, 0]]).index, 1)
  assert.deepEqual(tap([A], 0, [[2.45, 0]]), { send: false, reason: 'gone' })
  // 時間が短いほど狭い
  assert.equal(tap([A], 0, [[2.2, 0]], { t1: 10.0 }).send, false)
  assert.equal(tap([A], 0, [[2.1, 0]], { t1: 10.0 }).send, true)
  assert.equal(samePersonRadius(10), SAME_PERSON_MAX_M)
})

test('いなくなった所に別の人がいても、近くにいた人なら送らない', () => {
  // B は出していたとき 0.5 m 隣。A が消えて B が A の所に来た
  assert.deepEqual(tap([A, [2, 0.5]], 0, [[2, 0.2]]), { send: false, reason: 'ambiguous' })
})

test('すれ違って近くに 2 人いるときは送らない', () => {
  assert.equal(tap([A, B], 0, [[2, 0.1], [2, -0.1]]).reason, 'ambiguous')
  assert.equal(tap([[2, 0], [2, 0.4]], 0, [[2, 0.4], [2, 0]]).reason, 'ambiguous')
})

test('押した人がいない（入れ替わって遠くの人だけ）なら送らない', () => {
  assert.equal(tap([A], 0, [B]).reason, 'gone')
  assert.equal(tap([A], 0, []).reason, 'gone')
})

test('知らせが止まった・人検出が切・位置が無い・古い表示は送らない', () => {
  assert.equal(tap([A], 0, [A], { ageMs: PERSON_STALE_MS + 1 }).reason, 'stale')
  assert.equal(tap([A], 0, [A], { extra: { lost_reason: 'disabled' } }).reason, 'disabled')
  assert.equal(tap([A], 0, [A], { pose: { t: 10.2, x: 0, y: 0, yaw: 0, frame: 'odom' } }).reason, 'no_pose')
  assert.equal(tap([A], 0, [A], { t1: 11.5 }).reason, 'old')
})

test('旋回中でも、地図の上の同じ人の番号を送る', () => {
  // 機体が 0 → 30° 回り、知らせの候補は機体基準で回って見える
  const w = [[2, 0], [2, 1.5]]
  const rel = (p, yaw) => [p[0] * Math.cos(yaw) + p[1] * Math.sin(yaw), -p[0] * Math.sin(yaw) + p[1] * Math.cos(yaw)]
  const b = buf(pose(10, 0, 0, 0), pose(10.2, 0, 0, 30 * D))
  const person = placeCandidates(msg(10, w), pose(10))[1]
  const r = resolveTap({
    person, latest: msg(10.2, [rel(w[1], 30 * D), rel(w[0], 30 * D)]), ageMs: 10, buf: b, pose: pose(10.2, 0, 0, 30 * D),
  })
  assert.equal(r.index, 0)
  close(r.y, 1.5)
})

test('最新の知らせに合う位置がまだ無ければ、時刻の近い位置だけを使う', () => {
  const person = placeCandidates(msg(10, [A]), pose(10))[0]
  const moving = buf(pose(9, -1), pose(10, 0))
  const at = (t1) => resolveTap({ person, latest: msg(t1, [A]), ageMs: 10, buf: moving, pose: pose(10) })
  assert.equal(at(10.1).send, true)
  assert.equal(at(10.3).reason, 'pose_unmatched')
})

test('機体へ送る位置は、押した時点の最新の候補の機体基準の座標そのまま', () => {
  const person = placeCandidates(msg(10, [A, B]), pose(10, 1, 1, 90 * D))[0]
  const b = buf(pose(10, 1, 1, 90 * D), pose(10.2, 1, 1, 90 * D))
  const r = resolveTap({
    person, latest: msg(10.2, [B, [2.05, 0.02]]), ageMs: 10, buf: b, pose: pose(10.2, 1, 1, 90 * D),
  })
  assert.equal(r.index, 1)
  assert.deepEqual(r.base, { x: 2.05, y: 0.02 })
})

test('確かめに渡す候補は地図の座標。見失い中は誰も選んでいない。位置が無ければ渡さない', () => {
  const at = (extra, p = pose(10, 1, 0)) => sampleSelection({ latest: msg(10, [A], extra), buf: buf(p), pose: p })
  assert.deepEqual([at({ selected_index: 0 }).points[0].x, at({ selected_index: 0 }).selected], [3, 0])
  assert.equal(at({ selected_index: 0, is_lost: true }).selected, -1)
  assert.equal(at({}, { t: 10, x: 0, y: 0, yaw: 0, frame: 'odom' }), null)
})

// 知らせを順に見せて、最後の verdict を返す。frames = [[ms, [[x,y]...], selected]]
function judge(prev, frames) {
  let s = startSelection({ x: 2, y: 0 }, prev)
  for (const [ms, cands, selected] of frames) {
    s = stepSelection(s, cands && { msg: {}, points: cands.map(([x, y]) => ({ x, y })), selected }, ms)
  }
  return s.verdict
}
const PREV = { x: 2, y: 1.4 }
const P = [2, 1.4], Q = [0.5, 0]

test('押した人が選ばれたら何も言わない。並びが変わっても、歩いても同じ人を追う', () => {
  assert.equal(judge(PREV, [[100, [P, A], 1], [VERIFY_MS, [A, P], 0]]), null)
  const walk = [0, 1, 2, 3, 4].map((i) => [100 + i * 200, [[2 + 0.3 * i, 0], P], i < 4 ? 1 : 0])
  assert.equal(judge(PREV, walk), null)
})

test('前の人のまま・誰も選ばれない・見失いは、1 秒たってから「選べなかった」', () => {
  for (const sel of [1, -1]) {
    assert.equal(judge(PREV, [[100, [A, P], sel], [VERIFY_MS - 1, [A, P], sel]]), null)
    assert.equal(judge(PREV, [[100, [A, P], sel], [VERIFY_MS, [A, P], sel]]), 'failed')
  }
  assert.equal(judge(null, [[100, [A], -1], [VERIFY_MS, [A], -1]]), 'failed')
})

test('前の人でも押した人でもない人が選ばれたら「別の人」', () => {
  assert.equal(judge(PREV, [[100, [A, P, Q], 2]]), 'other')
  assert.equal(judge(null, [[100, [A, Q], 1]]), 'other')
})

test('押した人のすぐ隣（歩いた範囲）でも、別の人は押した人とみなさない', () => {
  assert.equal(judge(null, [[900, [A, [2, 0.5]], 1]]), 'other')
})

test('押した人がいなくなって、近く（0.5 m）の別の人が選ばれても、押した人とみなさない', () => {
  assert.equal(judge(null, [[900, [[2, 0.5]], 0]]), 'other')
})

test('文を出した後に押した人が選ばれたら消える', () => {
  assert.equal(judge(PREV, [[VERIFY_MS, [A, P], 1], [1500, [A, P], 0]]), null)
})

test('一度選ばれたあとに見失っても「選べなかった」にはしない', () => {
  assert.equal(judge(PREV, [[200, [A, P], 0], [VERIFY_MS, [A, P], -1]]), null)
})

test('知らせを 1 通も確かめられなければ何も言わない', () => {
  assert.equal(judge(PREV, [[VERIFY_MS, null]]), null)
})

test('見失った位置は、いまの機体の位置と向きで地図に置く', () => {
  const g = ghostOnMap({ x: 1, y: 0 }, pose(1, 2, 3, 90 * D))
  close(g.x, 2)
  close(g.y, 4)
  assert.equal(ghostOnMap(null, pose(1)), null)
  assert.equal(ghostOnMap({ x: 1, y: 0 }, null), null)
})

test('地図の点 → viewBox は回した表示でも地図と同じ', () => {
  const info = { width: 100, height: 80, resolution: 0.1, origin: { position: { x: -5, y: -4 }, orientation: { x: 0, y: 0, z: 0, w: 1 } } }
  const view = computeMapView(info, 600, 400, { zoom: 2, panX: 10, panY: 5 })
  for (const rot of [0, 45, 90]) {
    const got = worldToViewBox(1, 2, { info, view, rotDeg: rot, cx: 300, cy: 200 })
    const want = rotateViewPoint(...worldToCanvas(1, 2, info, view), 300, 200, rot)
    close(got[0], want[0])
    close(got[1], want[1])
  }
})

const FRAME = { w: 600, h: 400 }
const OPT = { inset: { l: 20, r: 20, t: 20, b: 20 }, gap: 40 }

test('見えている人には三角を出さず、外の人は端で向きを指す', () => {
  const m = offscreenMarkers([
    { key: 'in', x: 100, y: 100 }, { key: 'r', x: 1000, y: 200 }, { key: 'u', x: 300, y: -100 },
  ], FRAME, OPT)
  assert.deepEqual(m.map((v) => v.key), ['r', 'u'])
  assert.deepEqual([m[0].x, m[0].y, m[0].angleDeg], [580, 200, 0])
  assert.deepEqual([m[1].x, m[1].y, m[1].angleDeg], [300, 20, -90])
})

test('同じ端に重なった三角は、間隔を空ける', () => {
  const m = offscreenMarkers([1, 2, 3].map((key) => ({ key, x: 1000, y: 200 })), FRAME, OPT)
  for (let i = 0; i < 3; i += 1) {
    assert.ok(m[i].x >= 20 && m[i].x <= 580 && m[i].y >= 20 && m[i].y <= 380)
    for (let j = i + 1; j < 3; j += 1) assert.ok(Math.hypot(m[i].x - m[j].x, m[i].y - m[j].y) >= 40 - 1e-6)
  }
})

test('地図の道具の置き場は避ける', () => {
  const avoid = [{ x: 540, y: 150, w: 60, h: 100 }]
  const [m] = offscreenMarkers([{ key: 0, x: 1000, y: 200 }], FRAME, { ...OPT, avoid })
  assert.ok(m.y <= 130 || m.y >= 270, `${m.x},${m.y}`)
})

test('角の方向の三角も枠の中に出る', () => {
  for (const [x, y] of [[-500, -500], [900, 900], [-500, 900], [900, -500], [-10, 200], [300, 900]]) {
    const [m] = offscreenMarkers([{ key: 0, x, y }], FRAME, OPT)
    assert.ok(m.x >= 20 - 1e-6 && m.x <= 580 + 1e-6 && m.y >= 20 - 1e-6 && m.y <= 380 + 1e-6, `${m.x},${m.y}`)
    close(Math.atan2(y - m.y, x - m.x) / D, m.angleDeg, 1e-9)
  }
})

const base = { active: true, robot: { x: 1, y: 2 }, frame: FRAME, manual: null, follow: null, mapKey: 'a' }

test('始めに一度だけ機体のまわり 3 m に寄せ、終わったら元へ戻す', () => {
  const prev = { x: 9, y: 9, ppm: 5 }
  let r = stepApproach(APPROACH_INIT, { ...base, manual: prev })
  assert.deepEqual(r.set, { manual: { x: 1, y: 2, ppm: 400 / 6 }, follow: null })
  assert.deepEqual(approachCamera({ x: 1, y: 2 }, FRAME), r.set.manual)
  r = stepApproach(r.state, { ...base, robot: { x: 5, y: 5 }, manual: r.set.manual })
  assert.equal(r.set, null)
  // 「全体表示」で見え方が戻っても、寄せ直さない
  assert.equal(stepApproach(r.state, { ...base, manual: prev }).set, null)
  r = stepApproach(r.state, { ...base, active: false, manual: { x: 0, y: 0, ppm: 1 } })
  assert.deepEqual(r.set, { manual: prev, follow: null })
  assert.equal(stepApproach(r.state, { ...base, active: false }).set, null)
})

test('機体の位置が後から届いたら一度だけ寄せる。待つ間に動かしたら寄せない', () => {
  let r = stepApproach(APPROACH_INIT, { ...base, robot: null })
  assert.equal(r.set, null)
  assert.ok(stepApproach(r.state, base).set)
  r = stepApproach(r.state, { ...base, robot: null, manual: { x: 0, y: 0, ppm: 9 } })
  r = stepApproach(r.state, { ...base, manual: { x: 0, y: 0, ppm: 9 } })
  assert.equal(r.set, null)
  assert.equal(stepApproach(r.state, { ...base, active: false }).set, null)
})

test('地図を開き直したあとは、前の見え方を戻さない', () => {
  const r = stepApproach(APPROACH_INIT, { ...base, manual: { x: 3, y: 3, ppm: 3 } })
  assert.equal(stepApproach(r.state, { ...base, active: false, mapKey: 'b' }).set, null)
})

// ── 2 点指示 ──
const PARAMS = { minSpacingM: 0.3, minConfidence: 0.5 }
const observe = (s, over = {}) => twoPointReduce(s, {
  type: 'observe', registering: true, mapId: 'm1', params: PARAMS,
  target: { lost: false, disabled: false, pos: { x: 1, y: 0 }, confidence: 0.9 }, ...over,
})
const tgt = (x, y, over = {}) => ({ target: { lost: false, disabled: false, pos: { x, y }, confidence: 0.9, ...over } })
const result = (s, res) => twoPointReduce(s, { type: 'result', seq: s.seq, res })
const send = (s, index) => twoPointReduce(s, { type: 'send', index })
const P1 = { accepted: true, has_point: true, x: 1, y: 0, reject_reason_key: '' }
const second = () => result(send(observe(TWO_POINT_INIT), 1), P1)

test('機体の two_point_core と同じ向きと長さの判定', () => {
  const cases = JSON.parse(readFileSync(new URL('./place-pin-cases.json', import.meta.url))).spacing
  assert.ok(cases.length >= 200)
  for (const c of cases) {
    const r = spacingOk(c.x, c.y, c.x2, c.y2, 0.3)
    assert.equal(r.ok, c.ok, `${c.dist}`)
    close(r.dist, c.dist, 1e-9)
    close(twoPointYaw(c.x, c.y, c.x2, c.y2), c.yaw, 1e-9)
  }
})

test('① の位置は機体の返事の x・y。返事が無ければ①の前のまま', () => {
  let s = second()
  assert.equal(s.phase, 'second')
  assert.deepEqual(s.p1, { x: 1, y: 0 })
  assert.equal(send(s, 2), s) // 対象を見る前は押せない
  s = result(send(observe(TWO_POINT_INIT), 1), { accepted: true, has_point: false, x: 0, y: 0 })
  assert.deepEqual([s.phase, s.p1, s.reason], ['first', null, 'no_point'])
  s = result(send(TWO_POINT_INIT, 1), { accepted: false, reject_reason_key: 'no_pending' })
  assert.deepEqual([s.phase, s.reason], ['first', 'no_pending'])
  s = result(send(TWO_POINT_INIT, 1), null)
  assert.equal(s.reason, 'send_failed')
})

test('向きなし → まだ足りない → 足りる', () => {
  let s = observe(second(), tgt(1.1, 0))
  assert.deepEqual([s.aim, s.yaw, s.blocked], ['none', null, 'too_close'])
  s = observe(s, tgt(1, 0.2))
  assert.equal(s.aim, 'short')
  close(s.yaw, 90 * D)
  assert.equal(s.blocked, 'too_close')
  assert.equal(send(s, 2), s)
  s = observe(s, tgt(1, -0.5))
  assert.deepEqual([s.aim, s.blocked], ['ready', null])
  close(s.yaw, -90 * D)
  assert.equal(send(s, 2).phase, 'sending2')
})

test('値が読めていない・信頼度が低い・位置が分からない間は②を押せない', () => {
  const far = tgt(2, 0)
  assert.equal(observe(second(), { ...far, params: { minSpacingM: null, minConfidence: 0.5 } }).blocked, 'no_params')
  assert.equal(observe(second(), { ...far, params: null }).blocked, 'no_params')
  assert.equal(observe(second(), { ...far, params: { minSpacingM: 0.3, minConfidence: null } }).blocked, 'no_params')
  assert.equal(observe(second(), tgt(2, 0, { confidence: 0.3 })).blocked, 'low_confidence')
  assert.equal(observe(second(), tgt(0, 0, { pos: null })).blocked, 'no_target')
})

test('見失い・人検出が切・登録を抜けた・地図の開き直しで①からやり直す', () => {
  const s = observe(second(), tgt(2, 0))
  const lost = observe(s, tgt(2, 0, { lost: true }))
  assert.deepEqual([lost.phase, lost.p1, lost.reason], ['first', null, 'target_lost'])
  assert.equal(observe(s, tgt(2, 0, { disabled: true, lost: true })).reason, 'disabled')
  assert.equal(observe(s, { registering: false }).phase, 'first')
  assert.equal(observe(s, { mapId: 'm2' }).phase, 'first')
  assert.equal(twoPointReduce(s, { type: 'reset' }).p1, null)
})

test('②を送っている間と壁の警告の間は、位置と向きを止める', () => {
  const sending = send(observe(second(), tgt(2, 0)), 2)
  assert.equal(observe(sending, tgt(1, 5, { lost: true })), sending)
  const warn = result(sending, { accepted: true, reject_reason_key: 'pin_close_to_wall' })
  assert.equal(warn.phase, 'warn')
  close(warn.yaw, 0)
  assert.equal(observe(warn, tgt(0, 5, { lost: true })), warn)
  assert.equal(observe(warn, { registering: false }).phase, 'first')
})

test('②が通ったら消し、拒否されたら①の前へ戻して仮のピンも消す', () => {
  const sending = send(observe(second(), tgt(2, 0)), 2)
  const ok = result(sending, { accepted: true, reject_reason_key: '' })
  assert.deepEqual([ok.phase, ok.p1], ['first', null])
  const ng = result(sending, { accepted: false, reject_reason_key: 'two_point_too_close' })
  assert.deepEqual([ng.phase, ng.p1, ng.yaw, ng.reason], ['first', null, null, 'two_point_too_close'])
})

test('やり直したあとに届いた古い返事は捨てる', () => {
  const sending = send(observe(TWO_POINT_INIT), 1)
  const after = observe(sending, { registering: false })
  assert.equal(after.phase, 'first')
  const again = send(observe(after), 1)
  assert.equal(twoPointReduce(again, { type: 'result', seq: sending.seq, res: P1 }), again)
})

test('同じ知らせを何度見ても状態は変わらない（フックが描き直し続けない）', () => {
  for (const s0 of [TWO_POINT_INIT, second()]) {
    for (const over of [{}, { registering: false }, { mapId: '' }]) {
      const s = observe(s0, over)
      assert.equal(observe(s, over), s)
    }
  }
})

test('同じ人とみなす上限は、機体の match_tol_m と同じ', () => {
  const block = readFileSync(new URL('../../../src/th_params/config/registry.yaml', import.meta.url), 'utf8')
    .split(/^- name: /m).find((b) => b.split(/\r?\n/)[0] === 'match_tol_m')
  assert.equal(Number(/^ {2}value: (.+)$/m.exec(block)[1]), SAME_PERSON_MAX_M)
})
