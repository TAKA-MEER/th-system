// e2e/jog-geometry-d162.spec.js — スティック・スライダ・速度の段の位置と大きさを変えない（Spec-webui §3.4。D162）。
// S-11・S-13 から「停止する」を、S-12・S-13 の右列から「保存」をなくしても、空いた所は空白のままにする。
// 値は、なくす前の main（0edf079a）で測った [x, y, 幅, 高さ]（#app の中の論理座標）。4 画面で同じ。
// 測り直すとき: JOG_DUMP=1 で値を表示する。
import { test, expect } from '@playwright/test'

const T = { tracker_enabled: true, auto_brake: true }
const TARGETS = { candidates: [{ x: 1.2, y: 0.4 }], selected_index: 0, confidence: 0.87, is_lost: false, lost_reason: '' }
const SCREENS = [
  ['S10', { mode: 'FOLLOW', ...T }, ['SELECT', 'RUN', 'PAUSE']],
  ['S11', { mode: 'MANUAL', ...T }, ['PAUSE', 'RUN']],
  ['S12', { mode: 'TEACH_FOLLOW', ...T }, ['ROUTE_SEL', 'REC', 'PAUSE', 'SAVING', 'SAVED']],
  ['S13', { mode: 'TEACH_MANUAL', ...T }, ['ROUTE_SEL', 'PAUSE', 'REC', 'SAVING', 'SAVED']],
]
const BEFORE = {
  横長: { slider: [866, 437, 30, 271], stick: [906, 437, 266, 271], speed0: [1182, 437, 84, 85], speed1: [1182, 530, 84, 85], speed2: [1182, 623, 84, 85] },
  縦長: { slider: [486, 967, 30, 301], stick: [526, 967, 326, 301], speed0: [862, 967, 84, 95], speed1: [862, 1070, 84, 95], speed2: [862, 1173, 84, 95] },
}

const measure = (page) => page.evaluate(() => {
  const app = document.getElementById('app')
  const a = app.getBoundingClientRect()
  const k = a.width / app.offsetWidth
  const r = (el) => { const b = el.getBoundingClientRect(); return [(b.left - a.left) / k, (b.top - a.top) / k, b.width / k, b.height / k].map((v) => Math.round(v * 10) / 10) }
  const jog = document.querySelector('.g-drv .rjog')
  const out = { slider: r(jog.querySelector('.slider')), stick: r(jog.querySelector('.stick')) }
  jog.querySelectorAll('.spd .btn').forEach((b, i) => { out[`speed${i}`] = r(b) })
  return out
})

for (const [orientation, size] of [['横長', { width: 1280, height: 720 }], ['縦長', { width: 960, height: 1280 }]]) {
  for (const font of ['normal', 'xlarge']) {
    for (const [screen, state, states] of SCREENS) {
      test(`${screen}（${orientation}・文字 ${font}）: スティック・スライダ・速度の段が、停止するをなくす前と同じ所にある`, async ({ page }) => {
        await page.setViewportSize(size)
        await page.addInitScript(({ s, scr, f, t }) => {
          localStorage.setItem('th.fontScale', f)
          window.__thTestState = s
          window.__thTestScreen = scr
          window.__thTestPersonTargets = t
          window.__thTestRouteStatus = { recorded_m: 8.6, elapsed_sec: 115, points: 80, saved: false }
        }, { s: { ...state, state: states[0] }, scr: screen, f: font, t: TARGETS })
        await page.goto('/')
        await page.locator('.g-drv .rjog .stick').waitFor()
        for (const name of states) {
          await page.evaluate((v) => window.__thSetTestState({ state: v }), name)
          await page.waitForTimeout(80)
          const now = await measure(page)
          if (process.env.JOG_DUMP) console.log(`DUMP ${orientation} ${font} ${screen} ${name} ${JSON.stringify(now)}`)
          else expect(now, `${screen} ${name}`).toEqual(BEFORE[orientation])
        }
      })
    }
  }
}
