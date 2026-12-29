// D166・D167・D171: 入り切りの語は「切」「入」（文では「切る」「入れる」）。「ON」「OFF」「出す」「出さない」と、
// 登録の方式の古い語（「人の位置で」「いまの姿勢で」「地図をタップして」）を画面・ヘルプ・読み上げに残さない。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { transformSync } from 'esbuild'
import * as S from '../../src/i18n/screens.js'

const SRC = fileURLToPath(new URL('../../src/', import.meta.url))
const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (
  e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]))
const sources = files(SRC).filter((f) => /\.jsx?$/.test(f)).map((f) => ({
  name: relative(SRC, f).replaceAll('\\', '/'),
  // esbuild に通すとコメントが落ちる
  code: transformSync(readFileSync(f, 'utf8'), { loader: 'jsx', charset: 'utf8', legalComments: 'none', minifyWhitespace: true }).code,
}))
// 設定の値の名前（'on'／'off'）や AUTO_BRAKE_OFF のような識別子は画面に出ないので対象外
const OLD = [
  /(?<![A-Za-z_$])(?:ON|OFF)(?![A-Za-z_$])/,
  /["'`>]出(?:す|さない)["'`<]/, /「出(?:す|さない)」/, /(?:表示|音|ヘルプ)を?出さない/,
  /人の位置で(?!」)[^す]|いまの姿勢で(?!」)|地図をタップして/,
  /オン(?:に|・)|オフ/,
]

test('src の文字列・JSX の文に、入り切りと登録の方式の古い語が無い', () => {
  assert.ok(sources.length > 100, `調べたファイルが少なすぎる: ${sources.length}`)
  const bad = []
  for (const { name, code } of sources) {
    for (const re of OLD) for (const m of code.matchAll(new RegExp(`.{0,30}${re.source}.{0,30}`, 'g'))) bad.push(`${name}: ${m[0]}`)
  }
  assert.deepEqual(bad, [])
})

test('決めた語になっている', () => {
  assert.deepEqual([S.SWITCH_OFF, S.SWITCH_ON], ['切', '入'])
  assert.deepEqual([S.W6_AUTO_BRAKE_OFF, S.W6_AUTO_BRAKE_ON], ['切', '入'])
  assert.deepEqual(S.S01_GROUP_NAMES, { field: '試験場', drive: '走行', maint: '点検と校正' })
  const all = Object.values(S)
  for (const w of ['人の位置', 'いまの姿勢', '地図で指定']) assert.ok(all.includes(w), w)
})

test('「切」「入」のボタンは共通部品だけが描く', () => {
  const users = sources.filter(({ code }) => /SWITCH_(?:ON|OFF)\b/.test(code)).map((s) => s.name).sort()
  assert.deepEqual(users, ['i18n/screens.js', 'parts/OnOffSwitch.jsx'])
})
