// D125: 画面に出る文に製品名（ESP32・ラズパイ・Wi-Fi）と「車輪」を出さない。
// i18n/*.js の文字列リテラルを静的に集めて縛る（コメントは対象外）。
// 許すのは下の一覧だけ。理由もここに書く。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const I18N_DIR = fileURLToPath(new URL('../../src/i18n/', import.meta.url))
const REPAIR_HINTS = fileURLToPath(new URL('../../src/generated/repair_hints.json', import.meta.url))
const BANNED = /ESP32|ラズパイ|Raspberry|Wi-Fi|車輪|左輪|右輪/

// 画面の文として許すもの（キーは文字列リテラルの中身そのもの）。
const ALLOWED = new Map([
  ['ESP32_DISCONNECTED', 'フォルト種別の識別子（比較用。画面には出さない）'],
  ['走行制御MCU（ESP32）切断', '異常の履歴の一覧だけ、修理で要るので製品名を残す（D125）'],
  ['※ 物理非常停止ボタンの状態は未受信です（ESP32 不在）。押下が分かれば起動確認は止まります',
    '開発モード（S-50 開発モード区分）の文は残す（D125）'],
  ['※ 外れるのは選んだ項目だけです。項目の無いもの（非常停止ボタン・ESP32 のウォッチドッグなど）は通常どおり効きます',
    '開発モード（S-50 開発モード区分）の文は残す（D125）'],
])

// コメントを飛ばして '…'・"…"・`…` の中身を集める（テンプレートの ${...} は
// 中身ごと 1 つの文字列として扱う）。
function stringLiterals(src) {
  const out = []
  let i = 0
  let quote = null
  let cur = ''
  while (i < src.length) {
    const c = src[i]
    if (quote) {
      if (c === '\\') {
        cur += src[i + 1] ?? ''
        i += 2
        continue
      }
      if (c === quote) {
        out.push(cur)
        quote = null
        cur = ''
        i += 1
        continue
      }
      cur += c
      i += 1
      continue
    }
    if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i += 1
      continue
    }
    if (c === '/' && src[i + 1] === '*') {
      i += 2
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i += 1
      i += 2
      continue
    }
    if (c === "'" || c === '"' || c === '`') {
      quote = c
      cur = ''
      i += 1
      continue
    }
    i += 1
  }
  return out
}

test('許す一覧には理由がある', () => {
  for (const [s, reason] of ALLOWED) {
    assert.ok(s.length > 0)
    assert.ok(reason && reason.length > 0, `「${s}」の理由が無い`)
  }
})

test('i18n の画面に出る文に ESP32・ラズパイ・Wi-Fi・車輪・左輪・右輪が無い（許す一覧だけ除く）', () => {
  const files = readdirSync(I18N_DIR).filter((f) => f.endsWith('.js'))
  assert.ok(files.length >= 8, `i18n のファイルが少なすぎる: ${files.join(', ')}`)
  const seenAllowed = new Set()
  for (const f of files) {
    for (const s of stringLiterals(readFileSync(I18N_DIR + f, 'utf8'))) {
      if (!BANNED.test(s)) continue
      if (ALLOWED.has(s)) {
        seenAllowed.add(s)
        continue
      }
      assert.fail(`${f}: 画面に出る文に製品名／車輪が残っている: ${JSON.stringify(s)}`)
    }
  }
  for (const s of ALLOWED.keys()) {
    assert.ok(seenAllowed.has(s), `許す一覧の「${s}」が i18n に見当たらない（もう要らない）`)
  }
})

test('故障診断の対処の文に製品名・車輪・左輪・右輪が無い', () => {
  const data = JSON.parse(readFileSync(REPAIR_HINTS, 'utf8'))
  const texts = []
  const walk = (v) => {
    if (typeof v === 'string') texts.push(v)
    else if (Array.isArray(v)) v.forEach(walk)
    else if (v && typeof v === 'object') Object.values(v).forEach(walk)
  }
  walk(data)
  assert.ok(texts.length >= 20, `対処の文が少なすぎる: ${texts.length}`)
  const bad = texts.filter((s) => BANNED.test(s))
  assert.deepEqual(bad, [], `故障診断の対処の文に製品名／車輪が残っている: ${JSON.stringify(bad)}`)
})

test('S-00 の箱名は無線・有線とも「機体の通信装置」、ESP32 の箱は「走行制御MCU」', async () => {
  const m = await import('../../src/i18n/screens.js')
  assert.equal(m.S00_DIAG_AP, '機体の通信装置')
  assert.equal(m.S00_DIAG_RPI_AP_WIRED, '機体の通信装置')
  assert.equal(m.S00_AP_LABEL, '機体の通信装置')
  assert.equal(m.S00_DIAG_ESP32, '走行制御MCU')
  assert.ok(m.S00_ITEMS.find((it) => it.key === 'lidar').label.includes('機体の通信装置'))
})

test('校正の項目名は「進む距離」「回る角度」で、車輪と書かない', async () => {
  const m = await import('../../src/i18n/calib.js')
  assert.equal(m.S40_ITEM_LABELS.LINEAR, '直進校正（進む距離）')
  assert.equal(m.S40_ITEM_LABELS.ROTATION, '旋回校正（回る角度）')
  assert.ok(!m.S40_WARNINGS.linear_not_calibrated.includes('車輪'))
})

test('フォルトの短い名前は製品名なし、履歴の一覧だけ ESP32 を添える', async () => {
  const m = await import('../../src/i18n/faults.js')
  assert.equal(m.faultShortLabel('ESP32_DISCONNECTED'), '走行制御MCU 切断')
  assert.equal(m.faultHistoryLabel('ESP32_DISCONNECTED'), '走行制御MCU（ESP32）切断')
  assert.equal(m.faultHistoryLabel('LIDAR_LOST'), m.faultShortLabel('LIDAR_LOST'))
  assert.equal(m.faultHistoryLabel(''), m.faultShortLabel(''))
})
