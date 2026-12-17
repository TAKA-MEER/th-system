// #76: 画面の下限は registry の two_point_min_spacing_m が正本。
// 生成物（scripts/gen_two_point_min_spacing.py の出力）が registry とずれたら落とす
// （speed-presets-from-registry.test.js と同じ流儀）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const yaml = readFileSync(
  fileURLToPath(new URL('../../../src/th_params/config/registry.yaml', import.meta.url)),
  'utf8',
)
const generated = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../src/generated/two_point_min_spacing.json', import.meta.url)), 'utf8'),
)

test('generated two_point_min_spacing.json matches registry.yaml', () => {
  const block = /- name: two_point_min_spacing_m\n([\s\S]*?)(?=\n- |\z)/.exec(yaml)
  assert.ok(block, 'registry に two_point_min_spacing_m がない')
  const value = Number(/value:\s*([0-9.]+)/.exec(block[1])[1])
  assert.equal(generated.two_point_min_spacing_m, value)
})
