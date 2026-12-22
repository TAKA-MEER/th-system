// D125: 画面に出る文に製品名（ESP32・ラズパイ・Wi-Fi）と「車輪」を出さない。
// i18n/*.js だけでなく src の .js/.jsx 全体の文字列リテラルと JSX の地の文を
// 構文として集めて縛る（コメント・正規表現・コード上の識別子は対象外）。
// 許すのは下の一覧だけ。理由もここに書く。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from '@babel/parser'

const SRC_DIR = fileURLToPath(new URL('../../src/', import.meta.url))
const REPAIR_HINTS = fileURLToPath(new URL('../../src/generated/repair_hints.json', import.meta.url))
const BANNED = /ESP32|ラズパイ|Raspberry|Wi-Fi|車輪|左輪|右輪/
const IDENTIFIER = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/

// 画面の文として許すもの（キーは文字列リテラルの中身そのもの）。
const ALLOWED = new Map([
  ['走行制御MCU（ESP32）切断', '異常の履歴の一覧だけ、修理で要るので製品名を残す（D125）'],
  ['※ 物理非常停止ボタンの状態は未受信です（ESP32 不在）。押下が分かれば起動確認は止まります',
    '開発モード（S-50 開発モード区分）の文は残す（D125）'],
  ['※ 外れるのは選んだ項目だけです。項目の無いもの（非常停止ボタン・ESP32 のウォッチドッグなど）は通常どおり効きます',
    '開発モード（S-50 開発モード区分）の文は残す（D125）'],
])

const SKIP_KEYS = new Set([
  'loc', 'start', 'end', 'extra', 'comments', 'tokens',
  'leadingComments', 'trailingComments', 'innerComments',
])

function walkAst(v, fn) {
  if (!v || typeof v !== 'object') return
  if (Array.isArray(v)) {
    for (const x of v) walkAst(x, fn)
    return
  }
  if (typeof v.type === 'string') fn(v)
  for (const [k, child] of Object.entries(v)) {
    if (SKIP_KEYS.has(k)) continue
    if (child && typeof child === 'object') walkAst(child, fn)
  }
}

function sourceFiles(dir) {
  const out = []
  for (const ent of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const p = join(dir, ent.name)
    if (ent.isDirectory()) out.push(...sourceFiles(p))
    else if (ent.name.endsWith('.js') || ent.name.endsWith('.jsx')) out.push(p)
  }
  return out
}

// 画面に出る文だけを集める。コメントは構文解析で消え、正規表現リテラル・
// 識別子は文字列ノードにならない。JSX の地の文はアポストロフィごと読める。
function screenTexts(src, file = 'src') {
  let ast
  try {
    ast = parse(src, { sourceType: 'unambiguous', plugins: ['jsx'] })
  } catch (e) {
    throw new Error(`${file}: 画面の文を読めない: ${e.message}`)
  }
  const out = []
  walkAst(ast, (node) => {
    if (node.type === 'StringLiteral') {
      if (!IDENTIFIER.test(node.value)) out.push(node.value)
    } else if (node.type === 'JSXText') {
      const s = node.value.trim()
      if (s) out.push(s)
    } else if (node.type === 'TemplateElement') {
      const s = (node.value.cooked ?? node.value.raw).trim()
      if (s) out.push(s)
    }
  })
  return out
}

test('許す一覧には理由がある', () => {
  for (const [s, reason] of ALLOWED) {
    assert.ok(s.length > 0)
    assert.ok(reason && reason.length > 0, `「${s}」の理由が無い`)
  }
})

test('画面の文の抽出はコメント・正規表現・識別子を飛ばし、JSX の地の文を拾う', () => {
  const src = `
    // ESP32 は行コメント
    /* 車輪 はブロックコメント */
    const re = /ESP32['"]/g
    const id = ESP32_DISCONNECTED
    const code = 'ESP32_DISCONNECTED'
    const product = 'ESP32'
    const left = '左クローラ'
    export const View = () => (
      <div title="右クローラ">
        {/* ESP32 は JSX コメント */}
        これは it's 左の車輪です
      </div>
    )
  `
  const texts = screenTexts(src)
  assert.ok(texts.includes('左クローラ'))
  assert.ok(texts.includes('右クローラ'))
  assert.ok(texts.includes('ESP32'))
  assert.ok(texts.some((s) => s.includes("it's 左の車輪です")))
  assert.ok(!texts.includes('ESP32_DISCONNECTED'))
  assert.ok(!texts.some((s) => s.includes('ESP32 は')))
  assert.ok(!texts.some((s) => s.includes('車輪 は')))
  assert.ok(!texts.some((s) => s === "/ESP32['\"]/g"))
})

test('src の画面に出る文に ESP32・ラズパイ・Wi-Fi・車輪・左輪・右輪が無い（許す一覧だけ除く）', () => {
  const files = sourceFiles(SRC_DIR)
  assert.ok(files.length >= 150, `src の .js/.jsx が少なすぎる: ${files.length}`)
  const seenAllowed = new Set()
  for (const file of files) {
    const rel = relative(SRC_DIR, file).replaceAll('\\', '/')
    for (const s of screenTexts(readFileSync(file, 'utf8'), rel)) {
      if (!BANNED.test(s)) continue
      if (ALLOWED.has(s)) {
        seenAllowed.add(s)
        continue
      }
      assert.fail(`${rel}: 画面に出る文に製品名／車輪が残っている: ${JSON.stringify(s)}`)
    }
  }
  for (const s of ALLOWED.keys()) {
    assert.ok(seenAllowed.has(s), `許す一覧の「${s}」が src に見当たらない（もう要らない）`)
  }
})

test('画面の文を読み飛ばしていない（既知の文が拾えている）', () => {
  const link = screenTexts(readFileSync(join(SRC_DIR, 'ros', 'linkStatusState.js'), 'utf8'))
  assert.ok(link.includes('走行制御MCU に速度指令が届いていない'))
  const wheel = screenTexts(readFileSync(join(SRC_DIR, 'parts', 'WheelSpeedView.jsx'), 'utf8'))
  assert.ok(wheel.includes('左のクローラの指令と実測'))
  assert.ok(wheel.includes('右のクローラの指令と実測'))
  const measure = screenTexts(readFileSync(join(SRC_DIR, 'screens', 'S60Measure.jsx'), 'utf8'))
  assert.ok(measure.includes('測定機能の指示で動いています。走行は測定機能の画面から行います。'))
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

// D131: 画面の文に rad/s（rad/s²）と「確信度」を出さない。許すのはファイルごとに
// 下の一覧の文字列を、書いた数だけ（増えたら落ちる）。audience/（観客向け）は対象外。
const D131_BANNED = /rad\/s|確信度/
const D131_ALLOWED = [
  ['i18n/screens.js', 'rad/s', 4, '始業点検の判定の根拠（S30_BASIS_*）は変えない'],
  ['i18n/screens.js', ' rad/s', 1, '始業点検の判定の根拠（S30_BASIS_*）は変えない'],
  ['i18n/checks.js', 'ジャイロの値が単位不一致の疑いがあります（rad/s ではない可能性）', 1,
    '始業点検の判定の根拠（wz_implausible）は変えない'],
  ['screens/S50Settings.jsx', 'rad/s', 1, 'MAPLESS_FIELDS は画面に描かない定義（下の試験で縛る）'],
  ['screens/S50Settings.jsx', 'rad/s²', 1, 'MAPLESS_FIELDS は画面に描かない定義（下の試験で縛る）'],
]

test('src の画面に出る文に rad/s・確信度が無い（許す一覧だけ除く）', () => {
  const found = new Map()
  for (const file of sourceFiles(SRC_DIR)) {
    const rel = relative(SRC_DIR, file).replaceAll('\\', '/')
    if (rel.startsWith('audience/')) continue
    for (const s of screenTexts(readFileSync(file, 'utf8'), rel)) {
      if (!D131_BANNED.test(s)) continue
      const key = `${rel}\t${s}`
      found.set(key, (found.get(key) ?? 0) + 1)
    }
  }
  const expected = new Map(D131_ALLOWED.map(([file, s, n, reason]) => {
    assert.ok(reason.length > 0)
    return [`${file}\t${s}`, n]
  }))
  assert.deepEqual(Object.fromEntries(found), Object.fromEntries(expected))
})

test('S-50 は MAPLESS_FIELDS（rad/s の定義）を画面に描かない', () => {
  const src = readFileSync(join(SRC_DIR, 'screens', 'S50Settings.jsx'), 'utf8')
  assert.ok(!/MAPLESS_FIELDS\s*(\.|\[\s*\d)|\.\.\.MAPLESS_FIELDS|of MAPLESS_FIELDS/.test(src),
    'MAPLESS_FIELDS を描くなら °/s への換算が要る（D131）')
})

// Spec-webui: LiDAR の異常の名前は「LiDAR 切断」。点群や通信が「途絶える」という現象の説明は名前ではない。
const OLD_LIDAR_NAME = /LiDAR\s*の?\s*途絶/

test('LiDAR の異常の名前は「LiDAR 切断」', async () => {
  const faults = await import('../../src/i18n/faults.js')
  const screens = await import('../../src/i18n/screens.js')
  assert.equal(faults.faultShortLabel('LIDAR_LOST'), 'LiDAR 切断')
  assert.equal(screens.S50_DEV_ITEM_LIDAR_FAULT, 'LiDAR 切断のフォルト')
})

test('画面と文書に LiDAR の古い名前（途絶）が残っていない', () => {
  const found = []
  for (const file of sourceFiles(SRC_DIR)) {
    const rel = relative(SRC_DIR, file).replaceAll('\\', '/')
    for (const s of screenTexts(readFileSync(file, 'utf8'), rel)) {
      if (OLD_LIDAR_NAME.test(s)) found.push(`${rel}: ${s}`)
    }
  }
  const root = fileURLToPath(new URL('../../../../', import.meta.url))
  for (const rel of [
    'th_ws/web_ui/src/generated/repair_hints.json',
    'docs/使い方.md',
    'docs/manual/index.html',
    'docs/plan/spec/mockup/index.html',
  ]) {
    const lines = readFileSync(join(root, rel), 'utf8').split('\n')
    lines.forEach((l, i) => { if (OLD_LIDAR_NAME.test(l)) found.push(`${rel}:${i + 1}`) })
  }
  assert.deepEqual(found, [])
})
