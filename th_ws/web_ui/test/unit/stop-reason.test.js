// WS-9R (2026-09-04): stopReason() の単体テスト。
//
// 実機フィードバック（1回目）「謎の一時停止が発生する。画面をスクロールしたり
// すると復帰する」。速度上限が 0 に落ちても画面に何も出ず理由が分からなかった。
//
// 実機フィードバック（2回目）「赤い帯、とくに『速度指令が届いていないため停止
// しています』が基本的に常に出ていて邪魔。一部表示を隠してしまっている」。
// 走らせていない間は速度指令が無いのが normal で、リミッタは常に ZERO_STALE を
// 返す。それを理由として出すと待機中ずっと帯が出たままになる。
//   → 機体が走るはずのとき（state == attributes[mode].run_state）だけ出す。
//   → ZERO_STALE は理由から外す。
import test from 'node:test'
import assert from 'node:assert/strict'
import { stopReason, obstacleHoldReason, OBSTACLE_HOLD_MS } from '../../src/shell/limits.js'

// attributes.yaml と同じ形（run_state だけ使う）。
const ATTRS = {
  IDLE: { run_state: null },
  REPLAY: { run_state: 'RUN' },
  TEACH_MANUAL: { run_state: 'REC' },
  ESTOP: { run_state: null },
  CARRY: { run_state: null },
}

const RUNNING = { mode: 'REPLAY', state: 'RUN', zone: 'OUT', speed_limit: 'v_max' }
const PASS = { action: 'PASS' }

test('走れているときは null', () => {
  assert.equal(stopReason(RUNNING, PASS, null, ATTRS), null)
})

test('状態が未受信なら null（憶測で理由を出さない）', () => {
  assert.equal(stopReason(null, PASS, null, ATTRS), null)
})

// ── 走るはずでない間は何も出さない（実機 2回目の指摘） ──────────────
test('待機中は理由を出さない', () => {
  const idle = { mode: 'IDLE', state: 'NONE', zone: 'NA', speed_limit: 'stop' }
  assert.equal(stopReason(idle, { action: 'ZERO_STALE' }, null, ATTRS), null)
})

test('経路選択中や一時停止中も出さない', () => {
  for (const st of ['ROUTE_SEL', 'LOCALIZE', 'READY', 'PAUSE']) {
    const s = { mode: 'REPLAY', state: st, zone: 'NA', speed_limit: 'stop' }
    assert.equal(stopReason(s, { action: 'ZERO_STALE' }, null, ATTRS), null,
      `state=${st} で帯を出してはいけない`)
  }
})

test('速度指令の途絶はもう理由にしない（待機中の通常状態なので）', () => {
  assert.equal(stopReason(RUNNING, { action: 'ZERO_STALE' }, null, ATTRS), null)
})

test('attributes が無ければ出さない（憶測しない）', () => {
  assert.equal(stopReason(RUNNING, { action: 'STOP' }, null, undefined), null)
})

test('教示中は REC が走行状態', () => {
  const rec = { mode: 'TEACH_MANUAL', state: 'REC', zone: 'OUT', speed_limit: 'v_max' }
  assert.equal(stopReason(rec, { action: 'STOP' }, null, ATTRS), 'obstacle')
  const paused = { ...rec, state: 'PAUSE' }
  assert.equal(stopReason(paused, { action: 'STOP' }, null, ATTRS), null)
})

// ── 走行中の理由（優先順位） ────────────────────────────────────
test('フォルトは在席未確認より先に出す', () => {
  const state = { mode: 'REPLAY', state: 'RUN', zone: 'NA', speed_limit: 'stop' }
  assert.equal(stopReason(state, PASS, { active: true }, ATTRS), 'fault')
})

test('zone=NA かつ speed_limit=stop は在席未確認', () => {
  const state = { mode: 'REPLAY', state: 'RUN', zone: 'NA', speed_limit: 'stop' }
  assert.equal(stopReason(state, PASS, null, ATTRS), 'presence')
})

test('zone=NA でも speed_limit が stop でなければ在席未確認ではない', () => {
  const state = { mode: 'REPLAY', state: 'RUN', zone: 'NA', speed_limit: 'v_check' }
  assert.equal(stopReason(state, PASS, null, ATTRS), null)
})

test('障害物での停止を拾う', () => {
  assert.equal(stopReason(RUNNING, { action: 'STOP' }, null, ATTRS), 'obstacle')
})

test('死角未校正での停止を拾う', () => {
  assert.equal(
    stopReason(RUNNING, { action: 'BLOCKED_UNCALIBRATED' }, null, ATTRS), 'uncalibrated')
})

test('リミッタ未受信なら null（憶測で理由を出さない）', () => {
  assert.equal(stopReason(RUNNING, null, null, ATTRS), null)
})

test('非常停止・手押しは走行状態が無いのでゲートで落ちる', () => {
  // ここを個別の分岐で書くと到達しないコードになる（run_state が null）。
  // ゲートが受け持っていることを固定しておく。
  for (const mode of ['ESTOP', 'CARRY']) {
    const s = { mode, state: 'NONE', zone: 'NA', speed_limit: 'stop' }
    assert.equal(stopReason(s, { action: 'STOP' }, { active: true }, ATTRS), null)
  }
})

// ── 2026-09-09 実機フィードバック「動かない。失敗理由も出ない」 ─────────
// venue_navigator の evt.blocked は state だけを BLOCKED にする（mode はその
// ままなので run_state と一致しない）。走行状態ゲートより先に見る必要がある。
test('BLOCKED は run_state と一致しなくても拾う（走行状態ゲートの前で見る）', () => {
  const s = { mode: 'PANEL_NAV', state: 'BLOCKED', zone: 'OUT', speed_limit: 'v_slow' }
  // PANEL_NAV は ATTRS に無い（未定義 attributes でもゲートに落ちずに拾えること）。
  assert.equal(stopReason(s, null, null, ATTRS), 'blocked')
})

// ── #79: ジョグ中は走行中と同じ判定（LOCALIZE・PAUSE など run_state でない状態でも）──
test('#79: jog_active の間は LOCALIZE/PAUSE/READY でも障害物停止を拾う', () => {
  for (const st of ['LOCALIZE', 'PAUSE', 'READY', 'ROUTE_SEL']) {
    const s = { mode: 'REPLAY', state: st, zone: 'OUT', speed_limit: 'v_max', jog_active: true }
    assert.equal(stopReason(s, { action: 'STOP' }, null, ATTRS), 'obstacle', `state=${st}`)
  }
})

test('#79: jog_active でなければ従来どおり run_state 以外は出さない', () => {
  for (const st of ['LOCALIZE', 'PAUSE', 'READY']) {
    const s = { mode: 'REPLAY', state: st, zone: 'OUT', speed_limit: 'v_max', jog_active: false }
    assert.equal(stopReason(s, { action: 'STOP' }, null, ATTRS), null, `state=${st}`)
  }
})

test('#79: jog_active でも ZERO_STALE は理由にしない・待機中は出しっぱなしにしない', () => {
  const s = { mode: 'REPLAY', state: 'PAUSE', zone: 'OUT', speed_limit: 'v_max', jog_active: true }
  assert.equal(stopReason(s, { action: 'ZERO_STALE' }, null, ATTRS), null)
  const idle = { mode: 'IDLE', state: 'NONE', zone: 'NA', speed_limit: 'stop', jog_active: false }
  assert.equal(stopReason(idle, { action: 'STOP' }, null, ATTRS), null)
})

test('#79: jog_active の間は未校正・在席も走行中と同じ判定', () => {
  const base = { mode: 'REPLAY', state: 'LOCALIZE', zone: 'OUT', speed_limit: 'v_max', jog_active: true }
  assert.equal(stopReason(base, { action: 'BLOCKED_UNCALIBRATED' }, null, ATTRS), 'uncalibrated')
  assert.equal(stopReason({ ...base, zone: 'NA', speed_limit: 'stop' }, { action: 'PASS' }, null, ATTRS), 'presence')
  assert.equal(stopReason(base, { action: 'PASS' }, { active: true }, ATTRS), 'fault')
})

// ── #49: 障害物の帯を残す純関数 ──
test('#49: obstacleHoldReason は境界の前後で残る／消える（5 秒）', () => {
  const base = { reason: null, holdUntilMs: 10000, heldMode: 'REPLAY', heldScreenId: 'S-14', mode: 'REPLAY', screenId: 'S-14' }
  assert.equal(obstacleHoldReason({ ...base, nowMs: 9999 }), 'obstacle')
  assert.equal(obstacleHoldReason({ ...base, nowMs: 10000 }), null)
  assert.equal(obstacleHoldReason({ ...base, nowMs: 10001 }), null)
  assert.equal(OBSTACLE_HOLD_MS, 5000)
})

test('#49: obstacleHoldReason は動けるようになったら（継続して）消える・点滅では消えない', () => {
  const base = { reason: null, holdUntilMs: 10000, heldMode: 'REPLAY', heldScreenId: 'S-14', mode: 'REPLAY', screenId: 'S-14', canMove: true }
  // 一瞬の PASS（点滅）の間は残る
  assert.equal(obstacleHoldReason({ ...base, nowMs: 5100, canMoveSinceMs: 5000 }), 'obstacle')
  // 動ける状態が続いたら消える
  assert.equal(obstacleHoldReason({ ...base, nowMs: 6100, canMoveSinceMs: 5000 }), null)
  // 継続時刻がまだ付いていない間は消さない（点滅の初回描画でちらつかせない）
  assert.equal(obstacleHoldReason({ ...base, nowMs: 5100 }), 'obstacle')
  assert.equal(obstacleHoldReason({ ...base, nowMs: 5100, canMove: false, canMoveSinceMs: 5000 }), 'obstacle')
})

test('#49: obstacleHoldReason はモード・画面が変わったら消える', () => {
  const base = { reason: null, nowMs: 6000, holdUntilMs: 10000, heldMode: 'REPLAY', heldScreenId: 'S-14' }
  assert.equal(obstacleHoldReason({ ...base, mode: 'TEACH_MANUAL', screenId: 'S-14' }), null)
  assert.equal(obstacleHoldReason({ ...base, mode: 'REPLAY', screenId: 'S-13' }), null)
  assert.equal(obstacleHoldReason({ ...base, mode: 'REPLAY', screenId: 'S-14' }), 'obstacle')
})

test('#49: obstacleHoldReason は非常停止・フォルトで消え、他の理由は保持より優先する', () => {
  const base = { reason: null, nowMs: 6000, holdUntilMs: 10000, heldMode: 'REPLAY', heldScreenId: 'S-14', mode: 'REPLAY', screenId: 'S-14' }
  assert.equal(obstacleHoldReason({ ...base, estopOrFault: true }), null)
  assert.equal(obstacleHoldReason({ ...base, reason: 'fault' }), 'fault')
  assert.equal(obstacleHoldReason({ ...base, reason: 'blocked' }), 'blocked')
  assert.equal(obstacleHoldReason({ ...base, reason: 'obstacle', holdUntilMs: null }), 'obstacle')
  assert.equal(obstacleHoldReason({ ...base, reason: null, holdUntilMs: null }), null)
})

test('BLOCKED はフォルト・リミッタ未受信より優先して出す', () => {
  const s = { mode: 'PANEL_NAV', state: 'BLOCKED', zone: 'NA', speed_limit: 'stop' }
  assert.equal(stopReason(s, null, { active: true }, ATTRS), 'blocked')
})
