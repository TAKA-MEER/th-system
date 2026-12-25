// index.html を作る: node docs/plan/depth-camera-3d/build.mjs
// ほかの材料で作る: node build.mjs <data.json> <出力.html>（公開できない場所の材料は、材料も出力もリポジトリの外に置く）
// web_ui の npm install が済んでいること。
import { createRequire } from 'node:module'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
const here = new URL('./', import.meta.url)
const esbuild = createRequire(new URL('../../../th_ws/web_ui/package.json', here))('esbuild')
const [data, out] = process.argv.slice(2).map((p) => resolve(p))
const r = await esbuild.build({
  entryPoints: [new URL('main.js', here).pathname], bundle: true, minify: true, write: false, format: 'esm', charset: 'utf8',
  plugins: [{ name: 'data', setup(b) { if (data) b.onResolve({ filter: /data\.json$/ }, () => ({ path: data })) } }],
  alias: { three: new URL('../../../th_ws/sim_viewer/web/vendor/three.module.js', here).pathname },
})
const js = r.outputFiles[0].text.replaceAll('</script', '<\\/script')
writeFileSync(out ?? new URL('index.html', here), readFileSync(new URL('page.html', here), 'utf8').replace('/*BUNDLE*/', () => js))
