// shell/useJogWinPlacement.js — 縦長のときの手動操作パネル（W-6）の置き場所。
//
// 主表示の右下に、横長と同じ内側の余白で置く（Spec-webui §4.0・D128）。縦長は
// 主表示の下に操作が並び、その高さは画面と文字サイズで変わるので、主表示を測る。
// 横長と、主表示の無い画面は style を消して theme.css の置き場所にする。
import { useLayoutEffect } from 'react'

const INSET_PX = 14

export function useJogWinPlacement(open) {
  useLayoutEffect(() => {
    if (!open) return undefined
    const app = document.getElementById('app')
    const panel = document.getElementById('jogWin')
    if (!app || !panel) return undefined
    const main = () => app.querySelector('#body [data-pos="main"]')
    const place = () => {
      panel.style.right = ''
      panel.style.bottom = ''
      const el = main()
      if (!el || app.closest('#stage')?.dataset.orientation !== 'portrait') return
      const a = app.getBoundingClientRect()
      const m = el.getBoundingClientRect()
      // ステージの拡大（transform）を外して、レイアウトの px にする
      const k = a.width / app.offsetWidth
      if (!(k > 0)) return
      panel.style.right = `${Math.round((a.right - m.right) / k) + INSET_PX}px`
      panel.style.bottom = `${Math.round((a.bottom - m.bottom) / k) + INSET_PX}px`
    }
    place()
    const ro = new ResizeObserver(place)
    ro.observe(app)
    const el = main()
    if (el) ro.observe(el)
    return () => ro.disconnect()
  }, [open])
}
