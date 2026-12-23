// test/unit/help-art.test.js — ヘルプの動く絵と文（Spec-webui §3.3.6・§6.1、D141・D146）。
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import esbuild from 'esbuild'
import { HELP_TEXTS, helpText } from '../../src/i18n/help.js'
import { HELP_ART, GUIDE_ART } from '../../src/parts/helpArt/artMap.js'
import { headPath, robotMark } from '../../src/parts/robotMark.js'

const web = fileURLToPath(new URL('../../', import.meta.url))
const art = path.join(web, 'src/parts/helpArt')
const css = readFileSync(path.join(art, 'helpArt.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

// .jsx は node から直接読めないので、束ねてから静的に描く
let html = {}
let render
before(async () => {
  const dir = mkdtempSync(path.join(web, 'node_modules', '.help-art-'))
  try {
    const r = await esbuild.build({
      stdin: {
        contents: `import { renderToStaticMarkup } from 'react-dom/server'
          import { HelpArt, SCENES } from './src/parts/helpArt/index.jsx'
          export const names = Object.keys(SCENES)
          export const render = (scene) => renderToStaticMarkup(<HelpArt scene={scene} />)`,
        resolveDir: web, loader: 'jsx',
      },
      bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic', loader: { '.css': 'empty' },
    })
    const file = path.join(dir, 'art.cjs')
    writeFileSync(file, r.outputFiles[0].text)
    const mod = (await import(pathToFileURL(file).href)).default
    render = mod.render
    html = Object.fromEntries(mod.names.map((n) => [n, mod.render(n)]))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---- CSS を読む（入れ子は @keyframes と @media だけ） ----
const frames = {} // 名前 → { 割合: { 性質: 値 } }
for (const [, name, body] of css.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)) {
  frames[name] = {}
  for (const [, sel, decl] of body.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const p of sel.split(',')) Object.assign(frames[name][parseFloat(p)] ??= {}, decls(decl))
  }
}
function decls(s) {
  return Object.fromEntries(s.split(';').filter((x) => x.trim()).map((x) => {
    const i = x.indexOf(':')
    return [x.slice(0, i).trim(), x.slice(i + 1).trim()]
  }))
}
const flat = css.replace(/@keyframes\s+[\w-]+\s*\{(?:[^{}]*\{[^{}]*\})*\s*\}/g, '')
const rules = Object.fromEntries([...flat.replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*\s*\}/g, '')
  .matchAll(/\.([\w-]+)\{([^{}]*)\}/g)].map(([, c, d]) => [c, decls(d)]))
// その割合の値。書いていない割合は、前後が同じ値ならその値、違えば「途中」
function at(f, prop, pct) {
  const ks = Object.keys(f).map(Number).filter((k) => prop in f[k]).sort((a, b) => a - b)
  const lo = ks.filter((k) => k <= pct).pop()
  const hi = ks.find((k) => k >= pct)
  return f[lo][prop] === f[hi][prop] ? f[lo][prop] : `途中 ${lo}-${hi}`
}
const props = (f) => [...new Set(Object.values(f).flatMap(Object.keys))]
const classOf = (name) => Object.entries(rules).find(([, d]) => d['animation-name'] === name)

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (
    e.isDirectory() ? walk(path.join(dir, e.name)) : /\.jsx?$/.test(e.name) ? [path.join(dir, e.name)] : []))
}

test('全部の説明の鍵に絵があり、その絵が描ける', () => {
  assert.deepEqual(Object.keys(HELP_ART).sort(), Object.keys(HELP_TEXTS).sort())
  for (const [key, scene] of Object.entries(HELP_ART)) assert.ok(html[scene]?.startsWith('<svg'), `${key} → ${scene}`)
  assert.deepEqual(Object.keys(GUIDE_ART), ['1', '2', '3', '4'])
  for (const scene of Object.values(GUIDE_ART)) assert.ok(html[scene], scene)
  const used = new Set([...Object.values(HELP_ART), ...Object.values(GUIDE_ART)])
  assert.deepEqual(Object.keys(html).filter((s) => !used.has(s)), [], '使われていない絵')
})

test('画面が使っている helpKey には、文と絵がある', () => {
  const keys = new Set()
  for (const f of walk(path.join(web, 'src'))) {
    for (const [, k] of readFileSync(f, 'utf8').matchAll(/helpKey="([^"]+)"/g)) keys.add(k)
  }
  assert.ok(keys.size > 40, `読めた鍵が少なすぎる: ${keys.size}`)
  for (const k of keys) { assert.ok(helpText(k), k); assert.ok(HELP_ART[k], k) }
})

test('知らない鍵・知らない絵で落ちない', () => {
  assert.equal(helpText('no-such-key'), null)
  for (const s of ['no-such-scene', undefined, null, '', 'toString']) assert.equal(render(s), '')
})

test('文は「名前＋1〜2 行」で、内輪の語を含まない', () => {
  const NG = ['方式', '2 点指示', '２点指示', '初期姿勢', '上の階層', '車輪', '自己位置', 'ローカライズ', '遷移', 'モード', 'フォルト', 'ジョグ', '並進']
  for (const [key, text] of Object.entries(HELP_TEXTS)) {
    const [name, body, ...rest] = text.split('\n')
    assert.ok(name && body && rest.length === 0, `${key}: 形が「名前\\n文」でない`)
    assert.ok(body.length <= 48, `${key}: 長い（${body.length} 字）`)
    assert.ok(body.endsWith('。'), key)
    const t = text.replaceAll('開発モード', '') // ボタンの名前
    for (const w of NG) assert.ok(!t.includes(w), `${key} に「${w}」`)
  }
})

test('自動ブレーキの文は、鍵のあとに「切」を押すところまで書く', () => {
  assert.match(HELP_TEXTS.brake, /鍵を 2 回.*「切」を押す/)
})

test('動きは全部 4 秒で、終わりの 1 秒以上は止まり、境で飛ばない', () => {
  assert.match(rules['ha-an'].animation, /^4s ease-in-out infinite both$/)
  assert.ok(Object.keys(frames).length >= 20)
  const cyclic = new Set(['ha-rt', 'ha-rr', 'ha-zo']) // 元へなめらかに戻る絵。結果は 50〜82% で止める
  for (const [name, f] of Object.entries(frames)) {
    const [, rule] = classOf(name) ?? assert.fail(`${name} を使うクラスが無い`)
    assert.ok(!('animation-duration' in rule) && !('animation' in rule), `${name}: 周期を変えない`)
    if (name === 'ha-ml') { assert.equal(f[100].transform, 'translate(-120px,0px)'); continue }
    const hidden = props(f).includes('opacity') && at(f, 'opacity', 0) === '0' && at(f, 'opacity', 100) === '0'
    if (!hidden) for (const p of props(f)) assert.equal(at(f, p, 0), at(f, p, 100), `${name} の ${p} が境で飛ぶ`)
    const hold = cyclic.has(name) ? [52, 80] : [69, 94]
    for (const p of props(f)) {
      assert.equal(at(f, p, hold[0]), at(f, p, hold[1]), `${name} の ${p} が止まっていない`)
      // 動きを減らす設定で止まる場面（クラスの地の指定）＝結果の場面
      assert.equal(rule[p], at(f, p, hold[1]), `${name} の ${p}: 地の指定が結果とちがう`)
    }
  }
})

test('流れ続ける絵は、1 周の幅と同じ間隔で並べる', () => {
  assert.match(readFileSync(path.join(art, 'kit.jsx'), 'utf8'), /LOOP_PX = 120\b/)
  assert.deepEqual(Object.keys(html).filter((s) => html[s].includes('ha-ml')), ['follow'])
})

test('動きを減らす設定では、動きだけを切る', () => {
  assert.match(flat, /@media \(prefers-reduced-motion:reduce\)\{\s*\.ha-an\{animation:none\}\s*\}/)
})

test('名前は ha- で始まり、使うクラスには動きの定義がある', () => {
  for (const n of [...Object.keys(frames), ...Object.keys(rules)]) assert.match(n, /^ha-/)
  for (const [scene, h] of Object.entries(html)) {
    const cls = [...h.matchAll(/class="([^"]+)"/g)].map(([, c]) => c)
    assert.ok(cls.length >= 2, `${scene}: 動きが無い`)
    for (const c of cls) {
      // 動きは必ず ha-an（周期・減らす設定）と一緒に付ける
      if (c !== 'ha-art') assert.match(c, /^ha-an ha-\w+$/, scene)
      for (const one of c.split(' ')) assert.ok(rules[one], `${scene}: ${one}`)
    }
  }
})

test('絵の器: 大きさ・読み上げなし・外部の物を読まない・文字は 18 以上', () => {
  for (const [scene, h] of Object.entries(html)) {
    assert.match(h, /^<svg class="ha-art" viewBox="0 0 402 200" aria-hidden="true" focusable="false"/)
    assert.doesNotMatch(h, /<image|<use|href=|url\(|NaN|undefined|\[object/, scene)
    for (const [, s] of h.matchAll(/font-size="([\d.]+)"/g)) assert.ok(Number(s) >= 18, `${scene}: 文字 ${s}`)
  }
})

test('機体は決まった形（濃い緑・白い縁・細い黒の線・白い三角）は地図と同じ parts/robotMark.js で描き、経路とピンより手前に描く', () => {
  const src = readdirSync(art).filter((f) => f.endsWith('.jsx'))
  const has = src.filter((f) => /'#1f7a35'/.test(readFileSync(path.join(art, f), 'utf8')))
  assert.deepEqual(has, [], '絵の側に機体の色・形を写さない')
  const { head, layers } = robotMark(24)
  const mark = layers.map((l) => (l.kind === 'box'
    ? `<rect x="${-l.half}" y="${-l.half}" width="${2 * l.half}" height="${2 * l.half}" rx="${l.rx}" fill="${l.fill}"></rect>`
    : `<path d="${headPath(head)}" fill="${l.fill}" stroke-linejoin="round"></path>`)).join('')
  for (const s of ['home', 'panel', 'drive', 'ret', 'goPin', 'replayRun', 'teachFollow', 'nextPanel', 'reregister', 'testDay']) {
    const at = html[s].indexOf(mark)
    assert.ok(at >= 0, `${s}: 機体の形`)
    const last = Math.max(html[s].lastIndexOf('stroke="#4caf50"'), html[s].lastIndexOf('L34 0L18.5 14Z'), html[s].lastIndexOf('L14 -17H-17'))
    assert.ok(last >= 0 && last < at, `${s}: 機体が手前でない`)
  }
})
