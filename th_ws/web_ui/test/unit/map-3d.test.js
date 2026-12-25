// 地図の「3D で見る」の純関数（DC-10。Spec-webui.md §6.1・DetailedDesign-depthcamera.md §11）。
import test from 'node:test'
import assert from 'node:assert/strict'
import zlib from 'node:zlib'
import { canShow3d, unpackVoxels, voxelsKey } from '../../src/parts/map3dData.js'
import {
  HEIGHT_MAX, HEIGHT_MIN, fitView, panView, projectPoint, startView, turnView, voxelFaces, wallFaces, zoomView,
} from '../../src/parts/map3dShape.js'

const RES = 0.05
const pack = (cells) => {
  const n = cells.length
  const b = Buffer.alloc(9 * n)
  cells.forEach(([x, y, z, r = 10, g = 20, c = 30], i) => {
    ;[x, y, z].forEach((v, k) => b.writeInt16LE(v, 2 * (k * n + i)))
    ;[r, g, c].forEach((v, k) => { b[6 * n + k * n + i] = v })
  })
  return zlib.deflateSync(b)
}
const msg = (cells) => ({ count: cells.length, resolution: RES, data: pack(cells).toString('base64') })
// 6 m 四方。原点 (-1, -1)。外周 2 マスが壁、その外は無い
const N = 120
const grid = (walls = () => false) => ({
  info: { resolution: RES, width: N, height: N, origin: { position: { x: -1, y: -1 }, orientation: { x: 0, y: 0, z: 0, w: 1 } } },
  data: Array.from({ length: N * N }, (_, i) => {
    const [x, y] = [i % N, Math.floor(i / N)]
    return x < 2 || y < 2 || x >= N - 2 || y >= N - 2 || walls(x, y) ? 100 : 0
  }),
})
const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) <= e, `${a} ≠ ${b}`)

test('届いた点をほどく（base64 でも数の並びでも）', async () => {
  const cells = [[-3, 400, 2, 200, 100, 50], [7, -8, 79, 0, 255, 1]]
  for (const m of [msg(cells), { ...msg(cells), data: [...pack(cells)] }]) {
    const v = await unpackVoxels(m)
    assert.equal(v.count, 2)
    near(v.resolution, RES)
    assert.deepEqual([...v.xyz], [-3, 400, 2, 7, -8, 79])
    assert.deepEqual([...v.rgb], [200, 100, 50, 0, 255, 1])
  }
  assert.equal((await unpackVoxels({ count: 0, resolution: 0, data: '' })).count, 0)
})

test('長さが同じでも、中身が違えば別の点とみなす（二進で届いたとき）', () => {
  const m = (...d) => ({ count: 1, resolution: 0.05, data: Uint8Array.from(d) })
  assert.equal(voxelsKey(m(1, 2, 3)), voxelsKey(m(1, 2, 3)))
  assert.notEqual(voxelsKey(m(1, 2, 3)), voxelsKey(m(1, 2, 4)))
  assert.notEqual(voxelsKey(m(1, 2, 3)), voxelsKey(m(3, 2, 1)))
  assert.equal(voxelsKey(null), null)
})

test('壊れた点は、描かずに失敗にする', async () => {
  const m = msg([[1, 2, 3]])
  await assert.rejects(unpackVoxels({ ...m, count: 2 }))
  await assert.rejects(unpackVoxels({ ...m, data: 'AAAA' }))
})

test('WebGL2 か、ほどく部品が無い端末では 3D を出さない', () => {
  const doc = (gl) => ({ createElement: () => ({ getContext: (k) => (k === 'webgl2' ? gl : null) }) })
  let freed = 0
  const gl = { getExtension: (n) => (n === 'WEBGL_lose_context' ? { loseContext: () => { freed += 1 } } : null) }
  assert.equal(canShow3d({ document: doc(gl), DecompressionStream: class {} }), true)
  assert.equal(freed, 1) // 調べるために作った物は返す
  assert.equal(canShow3d({ document: doc(null), DecompressionStream: class {} }), false)
  assert.equal(canShow3d({ document: doc(gl) }), false)
  assert.equal(canShow3d({ document: { createElement: () => { throw new Error('x') } }, DecompressionStream: class {} }), false)
})

const faces = async (cells, map = grid(), top = Infinity) => voxelFaces(await unpackVoxels(msg(cells)), map, top)

test('外から見える面だけを、本物の位置と高さで作る', async () => {
  const one = await faces([[40, 40, 10]])
  assert.equal(one.index.length, 5 * 6) // 底は描かない
  const p = one.position
  const xs = [...p].filter((_, i) => i % 3 === 0)
  const zs = [...p].filter((_, i) => i % 3 === 2)
  near(Math.min(...xs), 2); near(Math.max(...xs), 2.05)
  near(Math.min(...zs), 0.5); near(Math.max(...zs), 0.55)
  assert.equal(p.length, one.normal.length)
  assert.equal(p.length, one.color.length)
  assert.equal(p.length / 3 * 2, one.outward.length)
  // 隣り合う面は描かない
  assert.equal((await faces([[40, 40, 10], [41, 40, 10]])).index.length, 8 * 6)
  assert.equal((await faces([[40, 40, 10], [40, 40, 11]])).index.length, 9 * 6)
  // 面の向きと、頂点の回り方が合っている（裏返しだと描かれない）
  for (let i = 0; i < one.index.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => { const v = one.index[i + k] * 3; return [p[v], p[v + 1], p[v + 2]] })
    const [u, w] = [b.map((v, k) => v - a[k]), c.map((v, k) => v - a[k])]
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]]
    const m = one.index[i] * 3
    assert.ok(n.reduce((s, v, k) => s + v * one.normal[m + k], 0) > 0)
  }
})

test('見せる高さより上は描かず、切り口には面がある', async () => {
  const tower = Array.from({ length: 40 }, (_, z) => [40, 40, z])
  const f = await faces(tower, grid(), 1)
  const zs = [...f.position].filter((_, i) => i % 3 === 2)
  near(Math.max(...zs), 1)
  assert.equal(f.index.length, (20 * 4 + 1) * 6)
  assert.equal((await faces(tower, grid(), 0.01)).index.length, 0)
  assert.deepEqual([HEIGHT_MIN, HEIGHT_MAX], [0.2, 4])
})

test('色は鮮やかさを落とす（状態の緑・黄と紛れない）が、違いは残る', async () => {
  const f = await faces([[40, 40, 10, 0, 255, 0], [60, 60, 10, 255, 0, 0]])
  const c = [...f.color.slice(0, 3)] // 0〜1 の sRGB
  assert.ok(c.every((v) => v >= 0 && v <= 1))
  assert.ok(Math.max(...c) - Math.min(...c) < 0.6)
  assert.ok(c[1] > c[0] + 0.1)
})

test('部屋の外側を向く壁だけに向きを持たせる。部屋の中の物には持たせない', async () => {
  // 地図の壁は x=-1〜-0.9。カメラの壁はその表面
  const f = await faces([[-18, 40, 20], [40, 40, 20]])
  const [ox, oy] = f.outward
  assert.ok(ox < -0.9 && Math.abs(oy) < 0.3, `${[ox, oy]}`)
  assert.deepEqual([...f.outward.slice(-2)], [0, 0])
  // 地図が無くても描ける
  assert.ok((await faces([[40, 40, 20]], null)).index.length > 0)
})

test('LiDAR の壁は仮の高さ 0.8 m、小さい点の集まりは 0.25 m。原点の位置に合う', () => {
  const w = wallFaces(grid((x, y) => x >= 60 && x < 62 && y >= 60 && y < 62))
  assert.equal(w.position.length, w.normal.length)
  const at = (x, y) => {
    let top = 0
    for (let i = 0; i < w.position.length; i += 3) {
      if (Math.abs(w.position[i] - x) < 0.03 && Math.abs(w.position[i + 1] - y) < 0.03) top = Math.max(top, w.position[i + 2])
    }
    return top
  }
  near(at(-1, 2), 0.8)
  near(at(2, 2), 0.25)
  assert.equal(at(1, 1), 0)
  assert.equal(wallFaces(null).position.length, 0)
})

const W = 800
const H = 600
test('平面と同じ中央・倍率・向きのまま、斜めにする', () => {
  const v = startView({ x: 2, y: 3, ppm: 50, rotDeg: 0 })
  const [x, y] = projectPoint(v, W, H, 2, 3, 0)
  near(x, W / 2); near(y, H / 2)
  assert.equal(v.ppm, 50)
  assert.ok(v.el > 0.6 && v.el < 1.2)
  // 高い所ほど画面の上。北（+y）は上のまま、東（+x）は右のまま
  assert.ok(projectPoint(v, W, H, 2, 3, 1)[1] < y - 10)
  assert.ok(projectPoint(v, W, H, 2, 4, 0)[1] < y - 10)
  assert.ok(projectPoint(v, W, H, 3, 3, 0)[0] > x + 10)
  // 時計回りに 90° 回した平面では、+y が右、+x が下
  const r = startView({ x: 2, y: 3, ppm: 50, rotDeg: 90 })
  assert.ok(projectPoint(r, W, H, 2, 4, 0)[0] > x + 10)
  assert.ok(projectPoint(r, W, H, 3, 3, 0)[1] > y + 10)
})

test('動かすと、床の点が指についてくる', () => {
  let v = startView({ x: 2, y: 3, ppm: 50, rotDeg: 30 })
  const a = projectPoint(v, W, H, 1, 1, 0)
  v = panView(v, 40, -25)
  const b = projectPoint(v, W, H, 1, 1, 0)
  near(b[0] - a[0], 40, 1e-6); near(b[1] - a[1], -25, 1e-6)
})

test('回す・拡大する。真横・真上を越えず、中央は動かない。元の値は変えない', () => {
  const v = Object.freeze(startView({ x: 2, y: 3, ppm: 50, rotDeg: 0 }))
  const t = turnView(v, 100, 0)
  assert.notEqual(t.az, v.az)
  // 指を右へ動かすと、手前の物が右へ動く
  assert.ok(projectPoint(t, W, H, 2, 1, 0)[0] > projectPoint(v, W, H, 2, 1, 0)[0])
  for (const dy of [1e5, -1e5]) {
    const e = turnView(v, 0, dy).el
    assert.ok(e >= 0.3 && e < Math.PI / 2, `${e}`)
  }
  for (const u of [t, zoomView(v, 2)]) near(projectPoint(u, W, H, 2, 3, 0)[0], W / 2)
  assert.equal(zoomView(v, 2).ppm, 100)
  assert.ok(zoomView(v, 1e6).ppm <= 1000 && zoomView(v, 1e-6).ppm >= 2)
})

test('「全体表示」は、斜めにしても使う所が余白の内側に入る', () => {
  const pts = [[0, 0], [8, 1], [3, 6], [-2, 4]]
  const inset = { l: 60, r: 60, t: 70, b: 120 }
  for (const rotDeg of [0, 90, 210]) {
    const v = fitView(pts, W, H, { rotDeg, inset })
    const p = pts.flatMap(([x, y]) => [projectPoint(v, W, H, x, y, 0), projectPoint(v, W, H, x, y, 0.8)])
    const [xs, ys] = [p.map((q) => q[0]), p.map((q) => q[1])]
    const e = 1e-6
    assert.ok(Math.min(...xs) >= 60 - e && Math.max(...xs) <= W - 60 + e && Math.min(...ys) >= 70 - e && Math.max(...ys) <= H - 120 + e)
    // どちらかの向きは、いっぱいに使う
    assert.ok(Math.abs(Math.max(...xs) - Math.min(...xs) - (W - 120)) < e || Math.abs(Math.max(...ys) - Math.min(...ys) - (H - 190)) < e)
  }
  const one = fitView([[2, 3]], W, H, { maxPpm: 80 })
  assert.equal(one.ppm, 80) // 1 点だけでも、寄りすぎない
  assert.equal(fitView([], W, H), null)
})
