import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as report from '../web/report.js'

const at = (h, m, s) => new Date(2026, 11, 7, h, m, s)
const status = { mode: 'MANUAL', state: 'RUN', estop: false, rtf: 0.984 }
const pose = {
  robot: [-1.234, 0.5, Math.PI / 2], person: [2, -3, 0],
  boxes: [['sim_box_1', 1, 2.5], ['sim_box_2', -0.001, 4]],
  cmd: [0.3, 0], vel: [0.28, -0.1],
}
const config = { commit: 'abc1234', log: '20261207-090000.log', default_scene: true }
const history = [
  { at: at(9, 4, 1), text: 'IDLE / READY' },
  { at: at(9, 4, 50), text: 'MANUAL / RUN' },
]
const full = { now: at(9, 5, 3), config, status, history, pose, stale: false }

test('バグ報告の状況: 既定のシーンでは全部入る', () => {
  assert.equal(report.contextText('bug', full), [
    '- シミュレーション（Gazebo）・既定のシーン',
    '- 日時: 2026-12-07 09:05:03',
    '- コミット: abc1234',
    '- モード: MANUAL / RUN',
    '- 移り変わり: 09:04:01 IDLE / READY → 09:04:50 MANUAL / RUN',
    '- 機体: (-1.23, 0.50) 向き 90°',
    '- 人: (2.00, -3.00)',
    '- 箱: (1.00, 2.50) (0.00, 4.00)',
    '- 速度: 指令 0.30 m/s, 0.00 rad/s・実際 0.28 m/s, -0.10 rad/s',
    '- RTF: 0.98',
    '- ログ: th_ws\\sim_logs\\20261207-090000.log',
  ].join('\n'))
})

test('既定のシーンと分からないときは、位置もログの名前も書かない', () => {
  for (const other of [
    { ...config, default_scene: false }, { ...config, default_scene: undefined },
    { ...config, default_scene: 'true' }, null,
  ]) {
    for (const kind of ['bug', 'idea']) {
      const text = report.contextText(kind, { ...full, config: other })
      assert.match(text, /既定ではないシーン/)
      assert.match(text, /画像・ログ・位置を貼らない/)
      assert.doesNotMatch(text, /機体|人: |箱: |速度|sim_logs|20261207-090000/)
    }
  }
})

test('機能提案の状況は場面だけ（位置・速度・ログは入れない）', () => {
  assert.equal(report.contextText('idea', full), [
    '- シミュレーション（Gazebo）・既定のシーン',
    '- 日時: 2026-12-07 09:05:03',
    '- コミット: abc1234',
    '- モード: MANUAL / RUN',
  ].join('\n'))
})

test('まだ何も届いていなくても開ける', () => {
  const text = report.contextText('bug', { now: at(1, 2, 3), config: null, status: null })
  assert.match(text, /モード: 不明/)
  assert.match(text, /コミット: 不明/)
  assert.match(text, /RTF: 不明/)
})

test('映像が止まっているときは、最後の位置だと書く', () => {
  assert.match(report.contextText('bug', { ...full, stale: true }), /機体: .*映像が止まっている/)
  assert.doesNotMatch(report.contextText('bug', full), /映像が止まっている/)
})

test('移り変わりは変わったときだけ足し、古いものから捨てる', () => {
  let list = report.pushModeHistory([], status, at(1, 0, 0))
  list = report.pushModeHistory(list, { ...status, rtf: 0.5 }, at(1, 0, 1))
  assert.deepEqual(list, [{ at: at(1, 0, 0), text: 'MANUAL / RUN' }])
  list = report.pushModeHistory(list, { ...status, estop: true }, at(1, 0, 2))
  assert.equal(list[1].text, 'MANUAL / RUN（非常停止）')
  assert.equal(report.pushModeHistory(list, { mode: '' }, at(1, 0, 3)), list)
  for (let i = 0; i < 20; i += 1) {
    list = report.pushModeHistory(list, { mode: `M${i}` }, at(1, 1, i))
  }
  assert.equal(list.length, report.HISTORY_MAX)
  assert.equal(list[list.length - 1].text, 'M19')
})

test('URL の欄は、実際のフォームの欄と一致する', () => {
  for (const [kind, label] of [['bug', 'bug'], ['idea', 'spec-change']]) {
    const url = new URL(report.reportUrl(kind, full))
    assert.equal(url.origin + url.pathname,
      'https://github.com/TAKA-MEER/th-system/issues/new')
    const form = readFileSync(new URL(
      `../../../.github/ISSUE_TEMPLATE/${url.searchParams.get('template')}`,
      import.meta.url), 'utf-8')
    assert.ok(form.includes(`labels: ["${label}"`), form)
    const fields = [...url.searchParams.keys()].filter((key) => key !== 'template')
    assert.deepEqual(fields, ['context'])
    for (const field of fields) {
      assert.match(form, new RegExp(`- type: textarea\\n    id: ${field}\\n`))
    }
    assert.equal(url.searchParams.get('context'), report.contextText(kind, full))
  }
})

test('いちばん長いときも、ログイン画面を経由できる長さに収まる', () => {
  const long = Array.from({ length: report.HISTORY_MAX }, (_, i) => (
    { at: at(9, 0, i), text: `VERY_LONG_MODE_NAME / LONG_STATE_${i}（非常停止）` }))
  const boxes = Array.from({ length: 6 }, (_, i) => [`sim_box_${i}`, -10.55, -10.55])
  const url = report.reportUrl('bug', { ...full, history: long, stale: true, pose: { ...pose, boxes } })
  // ログインしていないと、GitHub は URL をもう一度エンコードして持ち回る。
  assert.ok(encodeURIComponent(url).length < 7000, String(encodeURIComponent(url).length))
})

test('ボタンは、押した時の状況で、それぞれのフォームを別の窓で開く', () => {
  const button = () => ({
    addEventListener(type, fn) { assert.equal(type, 'click'); this.click = fn },
  })
  const bugButton = button()
  const ideaButton = button()
  const opened = []
  let current = full
  report.attachReportButtons({
    bugButton, ideaButton, getSnapshot: () => current,
    openWindow: (...args) => opened.push(args),
  })
  assert.equal(opened.length, 0)
  current = { ...full, status: { mode: 'ESTOP' } }
  bugButton.click()
  ideaButton.click()
  assert.deepEqual(opened.map(([url]) => new URL(url).searchParams.get('template')),
    ['3-sim-bug.yml', '2-spec-change.yml'])
  for (const [url, target, features] of opened) {
    assert.match(new URL(url).searchParams.get('context'), /モード: ESTOP/)
    assert.equal(target, '_blank')
    assert.match(features, /noopener/)
    assert.match(features, /popup/)
  }
})
