// S-00 の機器別の行（/system/link_status）の純粋部 ros/linkStatusState.js の試験。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseLinkStatus, linkRowView, LINK_ITEMS, isWiredPcLink, isApDown } from '../../src/ros/linkStatusState.js'

const SAMPLE = {
  items: {
    esp32_feedback: { ok: true, age_ms: 120, ignored: false, excluded: false },
    esp32_loopback: { ok: false, age_ms: null, ignored: false, excluded: false },
    lidar: { ok: false, age_ms: 250, points: 359, expected_points: 720, ignored: false, excluded: false },
    nodes: { ok: false, missing: ['state_manager', 'obstacle_limiter'], ignored: false, excluded: false },
  },
  timeout_ms: 3000,
  estop_hw: { seen: true, pressed: false },
}

test('parse: JSON 文字列から 4 項目を取り出す', () => {
  const s = parseLinkStatus(JSON.stringify(SAMPLE))
  assert.deepEqual(Object.keys(s.items), LINK_ITEMS)
  assert.equal(s.items.esp32_feedback.ok, true)
  assert.equal(s.items.lidar.points, 359)
  assert.deepEqual(s.items.nodes.missing, ['state_manager', 'obstacle_limiter'])
})

test('parse: 壊れた JSON・items 無しは null（緑にしない）', () => {
  assert.equal(parseLinkStatus('{'), null)
  assert.equal(parseLinkStatus('{}'), null)
  assert.equal(parseLinkStatus(null), null)
})

test('parse: ok が true 以外は偽（文字列 "true" 等で緑にしない）', () => {
  const s = parseLinkStatus({ items: { esp32_feedback: { ok: 'true' } } })
  assert.equal(s.items.esp32_feedback.ok, false)
  assert.equal(s.items.lidar.ok, false)   // 欠けている項目も偽
})

test('行: 項目ごとに独立した状態と詳細を出す', () => {
  const s = parseLinkStatus(SAMPLE)
  const fb = linkRowView(s, 'esp32_feedback')
  assert.equal(fb.tone, 'tone-ok')
  assert.match(fb.detail, /120 ms 前/)
  const lb = linkRowView(s, 'esp32_loopback')
  assert.equal(lb.tone, 'tone-ng')
  assert.match(lb.detail, /ファームの書き込みが必要/)  // フィードバックはあるのに報告が無い
  const li = linkRowView(s, 'lidar')
  assert.equal(li.tone, 'tone-ng')
  assert.match(li.detail, /359／720/)
  const no = linkRowView(s, 'nodes')
  assert.match(no.detail, /state_manager, obstacle_limiter/)
})

test('行: 未受信（null）は確認中で、緑にしない', () => {
  for (const key of LINK_ITEMS) {
    const v = linkRowView(null, key)
    assert.equal(v.tone, 'tone-warn')
  }
})

test('行: 開発モードで外していても本当の状態を出し、無視中と添える', () => {
  const s = parseLinkStatus({
    items: { lidar: { ok: false, age_ms: null, ignored: true, excluded: false } },
  })
  const v = linkRowView(s, 'lidar')
  assert.equal(v.tone, 'tone-ng')
  assert.match(v.detail, /開発モードで無視中/)
})

test('行: sim で除外した項目は対象外', () => {
  const s = parseLinkStatus({ items: { esp32_feedback: { ok: false, excluded: true } } })
  assert.equal(linkRowView(s, 'esp32_feedback').label, '対象外')
})

test('S-01 要約: 繋がっていない項目だけを返す（除外・未受信は含めない）', async () => {
  const { linkDownKeys } = await import('../../src/ros/linkStatusState.js')
  assert.deepEqual(linkDownKeys(null), [])
  const s = parseLinkStatus(SAMPLE)
  assert.deepEqual(linkDownKeys(s), ['esp32_loopback', 'lidar', 'nodes'])
  const sim = parseLinkStatus({ items: { esp32_feedback: { ok: false, excluded: true },
    esp32_loopback: { ok: true }, lidar: { ok: true }, nodes: { ok: true } } })
  assert.deepEqual(linkDownKeys(sim), [])
})

test('折り返し: フィードバックは来るのに報告が無い＝古いファームと出す', () => {
  const s = parseLinkStatus({ items: {
    esp32_feedback: { ok: true, age_ms: 50 },
    esp32_loopback: { ok: false, age_ms: null, reported_age_ms: null },
  } })
  const v = linkRowView(s, 'esp32_loopback')
  assert.equal(v.tone, 'tone-ng')
  assert.match(v.detail, /ファームの書き込みが必要/)
})

test('折り返し: 報告はあるが受信中でない＝指令が届いていない', () => {
  const s = parseLinkStatus({ items: {
    esp32_feedback: { ok: true, age_ms: 50 },
    esp32_loopback: { ok: false, age_ms: null, reported_age_ms: 80 },
  } })
  assert.match(linkRowView(s, 'esp32_loopback').detail, /速度指令が届いていない/)
})

test('parse: restart（起動回数・実行回数）を落とさず通す', () => {
  const s = parseLinkStatus({ ...SAMPLE, restart: { attempt: 2, calls: 1 } })
  assert.equal(s.restart.attempt, 2)
  assert.equal(s.restart.calls, 1)
})

test('parse: restart が無い（古い機体側）ときは null', () => {
  const s = parseLinkStatus(SAMPLE)
  assert.equal(s.restart.attempt, null)
  assert.equal(s.restart.calls, null)
})

test('別の PC が制御中（bridge_blocked）: ESP32 の行に所有者のアドレスを出す', () => {
  const s = parseLinkStatus({ items: {
    esp32_feedback: { ok: false, age_ms: null },
    esp32_loopback: { ok: false, age_ms: null, reported_age_ms: null },
  }, esp32_blocked: { blocked: true, owner: '192.168.5.50' } })
  assert.equal(s.esp32Blocked.blocked, true)
  assert.equal(s.esp32Blocked.owner, '192.168.5.50')
  // ESP32 切断と区別できる表示であること（「未接続」だけでは足りない）
  assert.match(linkRowView(s, 'esp32_feedback').detail, /別の PC が制御中（192\.168\.5\.50）/)
  assert.match(linkRowView(s, 'esp32_loopback').detail, /別の PC が制御中/)
  assert.equal(linkRowView(s, 'esp32_feedback').tone, 'tone-ng')
})

test('bridge_blocked が無い（古い機体側）ときは blocked=false', () => {
  const s = parseLinkStatus(SAMPLE)
  assert.equal(s.esp32Blocked.blocked, false)
  assert.equal(s.esp32Blocked.owner, null)
})

// F-69: pc_link の判定。wired のときだけ真、無線・不明・欄なしは偽。
test('pc_link: wired のときだけ isWiredPcLink が真', () => {
  const wired = parseLinkStatus({ ...SAMPLE, pc_link: { medium: 'wired', iface: 'br0' } })
  assert.deepEqual(wired.pcLink, { medium: 'wired', iface: 'br0', up: null })
  assert.equal(isWiredPcLink(wired), true)
  const wireless = parseLinkStatus({ ...SAMPLE, pc_link: { medium: 'wireless', iface: 'wlan0' } })
  assert.equal(isWiredPcLink(wireless), false)
  const unknown = parseLinkStatus({ ...SAMPLE, pc_link: { medium: null, iface: null } })
  assert.deepEqual(unknown.pcLink, { medium: null, iface: null, up: null })
  assert.equal(isWiredPcLink(unknown), false)
  const absent = parseLinkStatus(SAMPLE)
  assert.deepEqual(absent.pcLink, { medium: null, iface: null, up: null })
  assert.equal(isWiredPcLink(absent), false)
  assert.equal(isWiredPcLink(null), false)
})

// #36: pc_link.up。false のときだけ AP 断。null・欄なし・古い機体側は今までどおり。
test('pc_link: up が false のときだけ isApDown が真', () => {
  const down = parseLinkStatus({ ...SAMPLE, pc_link: { medium: null, iface: null, up: false } })
  assert.equal(down.pcLink.up, false)
  assert.equal(isApDown(down), true)
  const up = parseLinkStatus({ ...SAMPLE, pc_link: { medium: 'wired', iface: 'br0', up: true } })
  assert.equal(up.pcLink.up, true)
  assert.equal(isApDown(up), false)
  const unknown = parseLinkStatus({ ...SAMPLE, pc_link: { medium: null, iface: null, up: null } })
  assert.equal(unknown.pcLink.up, null)
  assert.equal(isApDown(unknown), false)
  const noUp = parseLinkStatus({ ...SAMPLE, pc_link: { medium: 'wired', iface: 'br0' } })
  assert.equal(noUp.pcLink.up, null)
  assert.equal(isApDown(noUp), false)
  // 真偽以外は不明扱い（偽として読まない）
  const junk = parseLinkStatus({ ...SAMPLE, pc_link: { up: 'false' } })
  assert.equal(junk.pcLink.up, null)
  assert.equal(isApDown(junk), false)
  assert.equal(isApDown(parseLinkStatus({ ...SAMPLE })), false)
  assert.equal(isApDown(null), false)
})
