// 押せない理由の吹き出しの置き場所（Spec-webui §3.3.3。#44・#65）。座標は #app の中の論理座標。
import test from 'node:test'
import assert from 'node:assert/strict'
import { reasonPlace, REASON_GAP, REASON_MARGIN } from '../../src/parts/reasonPlace.js'

const FRAME = { x: 0, y: 134, w: 1280, h: 666 } // ヘッダより下
const at = (button, bubble, frame = FRAME) => reasonPlace({ button, bubble, frame })

test('入るなら、ボタンのすぐ上・中央。三角はボタンの中央', () => {
  const p = at({ x: 600, y: 500, w: 100, h: 60 }, { w: 300, h: 48 })
  assert.deepEqual(p, { x: 500, y: 500 - REASON_GAP - 48, side: 'above', arrowX: 150 })
})

test('左右の端では内側へ寄せ、三角はボタンの中央を指したまま', () => {
  const l = at({ x: 20, y: 500, w: 100, h: 60 }, { w: 400, h: 48 })
  assert.equal(l.x, REASON_MARGIN)
  assert.equal(l.x + l.arrowX, 70)
  const r = at({ x: 1160, y: 500, w: 100, h: 60 }, { w: 400, h: 48 })
  assert.equal(r.x + 400, 1280 - REASON_MARGIN)
  assert.equal(r.x + r.arrowX, 1210)
})

test('ボタンが端すぎるとき、三角は角の丸みの内側で止まる', () => {
  const l = at({ x: 0, y: 500, w: 20, h: 60 }, { w: 200, h: 48 })
  assert.ok(l.arrowX >= 16, `${l.arrowX}`)
  const r = at({ x: 1260, y: 500, w: 20, h: 60 }, { w: 200, h: 48 })
  assert.ok(r.arrowX <= 200 - 16, `${r.arrowX}`)
})

test('上に入るかは、実際の高さで決める', () => {
  const button = { x: 600, y: 200, w: 100, h: 60 } // 上の空き 66
  assert.equal(at(button, { w: 300, h: 48 }).side, 'above')
  const p = at(button, { w: 300, h: 72 })
  assert.equal(p.side, 'below')
  assert.equal(p.y, 260 + REASON_GAP)
})

test('上にも下にも入らないときも、枠から出さない', () => {
  const frame = { x: 0, y: 134, w: 1280, h: 200 }
  const p = at({ x: 600, y: 150, w: 100, h: 170 }, { w: 300, h: 72 }, frame)
  assert.ok(p.y >= 134 && p.y + 72 <= 334, JSON.stringify(p))
})

test('どこのボタンでも、吹き出しは枠の中', () => {
  for (const frame of [FRAME, { x: 0, y: 112, w: 800, h: 1168 }]) {
    for (const bubble of [{ w: 120, h: 48 }, { w: 460, h: 96 }]) {
      for (let x = 0; x <= frame.w - 40; x += 20) for (let y = frame.y; y <= frame.y + frame.h - 40; y += 20) {
        const p = at({ x, y, w: 40, h: 40 }, bubble, frame)
        const ok = p.x >= REASON_MARGIN && p.x + bubble.w <= frame.w - REASON_MARGIN
          && p.y >= frame.y && p.y + bubble.h <= frame.y + frame.h
        assert.ok(ok, `${x},${y} ${JSON.stringify(p)}`)
        // 上か下に置けたら、ボタン自身に重ねない
        assert.ok(p.y + bubble.h <= y || p.y >= y + 40, `ボタンに重なる ${x},${y} ${JSON.stringify(p)}`)
      }
    }
  }
})
