// Spec-webui §3.5: レーダーの「起動中…」は「人検出を入にしてから最初の検出が
// 届くまで」だけ。判定は純ロジック src/ros/trackerBooting.js。
// 橋渡しノードは候補0人でも配信し、切にした瞬間にも1通配信するので、
// 「入のあとに届いた1通」で見分ける。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  TRACKER_BOOTING_INITIAL, trackerBootingStep, trackerBooting,
} from '../../src/ros/trackerBooting.js'

function run(steps) {
  let s = TRACKER_BOOTING_INITIAL
  const out = []
  for (const [on, newMessage] of steps) {
    s = trackerBootingStep(s, on, newMessage)
    out.push(trackerBooting(s))
  }
  return out
}

test('入にしてから最初の検出が届くまで「起動中」', () => {
  assert.deepEqual(run([[true, false]]), [true])
})

test('1通届いたあとは候補0人でも起動中ではない（「検出されていません」になる）', () => {
  assert.deepEqual(run([[true, false], [true, true], [true, false]]), [true, false, false])
})

test('入→切→入で起動中に戻り、次の1通で消える', () => {
  // 立ち上がりと同時の1通（同ステップ）は「入になったあと」の1通に数えない
  assert.deepEqual(
    run([[true, true], [true, true], [false, true], [true, false], [true, true]]),
    [true, false, false, true, false],
  )
})

test('画面を途中で開いてすでに動いているときは、次の1通が届くまで起動中', () => {
  // 初回 step が on=true・newMessage=false（開いたばかりでまだ届いていない）
  assert.deepEqual(run([[true, false], [true, true]]), [true, false])
})

test('切のあいだに届いた1通は数えない（入にし直したら起動中から）', () => {
  assert.deepEqual(run([[false, true], [true, false]]), [false, true])
})

test('切のあいだは起動中ではない', () => {
  assert.deepEqual(run([[false, false], [false, true]]), [false, false])
})
