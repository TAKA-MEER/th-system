// /follow/path（nav_msgs/Path・frame base_link）をレーダーの点列に直す純関数。
// 別フレーム・壊れた点・空の Path は描かない（古い/空の経路を出さない wrinkle）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { followPathToPoints } from '../../src/ros/useFollowPath.js'

const pose = (x, y) => ({ pose: { position: { x, y, z: 0 } } })

test('followPathToPoints: base_link の Path を点列にする', () => {
  const msg = { header: { frame_id: 'base_link' }, poses: [pose(0, 0), pose(1.5, 0.2), pose(3, -0.4)] }
  assert.deepEqual(followPathToPoints(msg), [{ x: 0, y: 0 }, { x: 1.5, y: 0.2 }, { x: 3, y: -0.4 }])
})

test('followPathToPoints: frame が無い形（テストの種）も受ける', () => {
  assert.deepEqual(followPathToPoints({ poses: [pose(1, 2)] }), [{ x: 1, y: 2 }])
  assert.deepEqual(followPathToPoints([{ x: 1, y: 2 }, { x: 3, y: 4 }]), [{ x: 1, y: 2 }, { x: 3, y: 4 }])
})

test('followPathToPoints: 別フレームの Path は描かない', () => {
  const msg = { header: { frame_id: 'odom' }, poses: [pose(1, 2), pose(3, 4)] }
  assert.deepEqual(followPathToPoints(msg), [])
})

test('followPathToPoints: 空・壊れた Path は空（描かない）', () => {
  assert.deepEqual(followPathToPoints(null), [])
  assert.deepEqual(followPathToPoints(undefined), [])
  assert.deepEqual(followPathToPoints({}), [])
  assert.deepEqual(followPathToPoints({ header: { frame_id: 'base_link' }, poses: [] }), [])
  // 読めない点だけ落とす（全部が壊れていれば空）
  const msg = { poses: [pose(1, 2), { pose: { position: { x: 'x', y: 1 } } }, pose(NaN, 0), null] }
  assert.deepEqual(followPathToPoints(msg), [{ x: 1, y: 2 }])
})
