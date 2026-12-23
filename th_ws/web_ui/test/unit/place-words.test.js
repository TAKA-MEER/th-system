// D151: 画面に出る語は「地点」。「配電盤」「盤」と内部の番号（home・panel_N）を出さない
// （Spec-webui.md §8.1・§6.1）。本物の画面の文字は e2e/place-words.spec.js が集めて調べる。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { transformSync } from 'esbuild'

const SRC = fileURLToPath(new URL('../../src/', import.meta.url))
const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (
  e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]))
const rel = (f) => relative(SRC, f).replaceAll('\\', '/')

// 例外（理由つき）。N36 の 2 文は読み上げの音声（mp3）と一緒に直すもので、別の担当
// （feat/place-robot）が受け持つ。その直しが入れば、この例外は何にも当たらなくなる。
const ALLOWED = { 'voice/announcements.js': ['配電盤への移動開始', '配電盤 1 へ移動'] }

test('src の文字列・JSX の文（コメントは除く）に「配電盤」「盤」が無い', () => {
  const bad = []
  const targets = files(SRC).filter((f) => /\.(jsx?|json)$/.test(f))
  assert.ok(targets.length > 100, `調べたファイルが少なすぎる: ${targets.length}`)
  for (const f of targets) {
    // esbuild に通すとコメントが落ちる
    let code = transformSync(readFileSync(f, 'utf8'), {
      loader: f.endsWith('.json') ? 'json' : 'jsx', charset: 'utf8', legalComments: 'none', minifyWhitespace: true,
    }).code
    for (const s of ALLOWED[rel(f)] ?? []) code = code.replaceAll(s, '')
    for (const m of code.matchAll(/.{0,30}盤.{0,30}/g)) bad.push(`${rel(f)}: ${m[0]}`)
  }
  assert.deepEqual(bad, [])
})

// 文の表（i18n）の全部の値。関数の文は、数と名前を入れて呼ぶ。
function texts(v, path, out) {
  if (typeof v === 'string') out.push([path, v])
  else if (typeof v === 'function') {
    for (const args of [[2, 3], ['名前', '名前'], ['PANEL', 1], ['HOME', 1]]) {
      try {
        let r = v(...args)
        // 知らない値はそのまま返す関数があるので、入れた記号は結果から抜いて調べる
        if (typeof r === 'string') r = r.replaceAll('HOME', '').replaceAll('PANEL', '')
        texts(r, `${path}()`, out)
      } catch { /* 型の合わない引数 */ }
    }
  } else if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) texts(x, `${path}.${k}`, out)
  }
  return out
}

test('i18n の全部の文（凡例・ヘルプ・拒否の理由を含む）に「盤」と内部の番号が無い', async () => {
  const dir = join(SRC, 'i18n')
  const out = []
  for (const f of files(dir)) {
    const mod = await import(new URL(`../../src/i18n/${relative(dir, f).replaceAll('\\', '/')}`, import.meta.url))
    for (const [name, v] of Object.entries(mod)) texts(v, `${rel(f)}:${name}`, out)
  }
  assert.ok(out.length > 500, `集めた文が少なすぎる: ${out.length}`)
  assert.deepEqual(out.filter(([, s]) => /盤|panel_|\bhome\b/i.test(s)), [])
})
