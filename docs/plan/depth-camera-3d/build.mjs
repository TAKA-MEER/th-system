// index.html を作る: node docs/plan/depth-camera-3d/build.mjs（web_ui の npm install 済みが要る）
import { createRequire } from 'node:module'
import { readFileSync, writeFileSync } from 'node:fs'
const here = new URL('./', import.meta.url)
const esbuild = createRequire(new URL('../../../th_ws/web_ui/package.json', here))('esbuild')
const r = await esbuild.build({
  entryPoints: [new URL('main.js', here).pathname], bundle: true, minify: true, write: false, format: 'esm', charset: 'utf8',
  alias: { three: new URL('../../../th_ws/sim_viewer/web/vendor/three.module.js', here).pathname },
})
const js = r.outputFiles[0].text.replaceAll('</script', '<\\/script')
writeFileSync(new URL('index.html', here), readFileSync(new URL('page.html', here), 'utf8').replace('/*BUNDLE*/', () => js))
