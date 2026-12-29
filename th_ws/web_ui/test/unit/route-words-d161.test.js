// D161（Spec-webui §3.6）: 画面では、経路について「記録」「録り直す」と書かず「経路を作る」と書く。
// src の全ソースから注釈を除いた残り（画面に出る文・読み上げの文はここに含まれる）に「記録」「録」が
// あれば落とす。経路の話ではない文だけを下の一覧に理由つきで置く。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = fileURLToPath(new URL('../../src', import.meta.url))

// [ファイル, 残してよい文（その行にある字面そのまま）, 理由]
const ALLOWED = [
  ['i18n/screens.js', "'ここを記録'", '2 点指示で人の位置を覚える操作（D156）'],
  ['i18n/screens.js', "'この向きで記録'", '2 点指示の 2 回目（D156）'],
  ['i18n/screens.js', 'もう一度「ここを記録」を押してください', '2 点指示の失敗の理由（D156）'],
  ['i18n/screens.js', '記録した位置が届きませんでした', '2 点指示の位置（経路ではない）'],
  ['i18n/screens.js', '対象を選んでから記録できます', '2 点指示の「ここを記録」の理由（D156）'],
  ['i18n/help.js', 'ここを記録│この向きで記録', '2 点指示のヘルプ（D156）'],
  ['i18n/screens.js', '選択だけ記録されます', '開発モードの設定の記録（経路ではない）'],
  ['i18n/screens.js', '結果は記録しません', '始業点検の結果（経路ではない）'],
  ['i18n/states.js', 'フォルトの記録はありません', 'フォルトの履歴'],
  ['i18n/calib.js', "'記録なし'", '校正の記録'],
  ['screens/S50Settings.jsx', '軌跡点の記録間隔', '設定の項目名'],
]

function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name)
    if (e.isDirectory()) return files(p)
    return /\.(jsx?|css|json|html)$/.test(e.name) ? [p] : []
  })
}

// 注釈を消す（行数は保つ）。文字列の中の // は URL だけなので、直前が : のものは残す。
function stripComments(s) {
  return s
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ''))
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1')
}

test('画面に出る文に、経路についての「記録」「録り直す」が残っていない（D161）', () => {
  const used = new Set()
  const found = []
  for (const path of files(SRC)) {
    const name = relative(SRC, path).replaceAll('\\', '/')
    stripComments(readFileSync(path, 'utf8')).split('\n').forEach((line, i) => {
      let rest = line
      ALLOWED.forEach(([file, text], k) => {
        if (file === name && rest.includes(text)) { used.add(k); rest = rest.replaceAll(text, '') }
      })
      // 「登録」「目録」「付録」「収録」は別の語
      if (/(?<![登目付収])録/.test(rest)) found.push(`${name}:${i + 1}: ${line.trim()}`)
    })
  }
  assert.deepEqual(found, [])
  // 使われなくなった例外は残さない（後から同じ字面が経路の文に紛れないように）
  assert.deepEqual(ALLOWED.filter((_, k) => !used.has(k)).map((a) => a[1]), [])
})
