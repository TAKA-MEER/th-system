// parts/useMapPicture.js — MapPicture の png を開いて画面の配色に直し、<image> に出せる形にする。
// 戻り値: { url, width, height, resolution, origin_x, origin_y, known }。
// 絵が無い・まだ開けていない・壊れていて開けないときは null（前の地図の絵を残さない）。
import { useEffect, useState } from 'react'
import { hasPicture, pngDataUrl, recolor } from './mapPicture.js'

// paint: 画素（RGBA）を書き換える関数（同じものを渡し続ける）。既定は 3 値の地図の配色。
// keep: 次の絵を開いている間、前の絵を出しておく（同じ地図の絵が続けて届くとき。ちらつかせない）。
export function useMapPicture(picture, paint = recolor, keep = false) {
  const [done, setDone] = useState(null) // { picture, pic }
  useEffect(() => {
    if (!hasPicture(picture)) return undefined
    let live = true
    const img = new Image()
    img.onload = () => {
      if (!live) return
      const canvas = document.createElement('canvas')
      canvas.width = img.naturalWidth
      canvas.height = img.naturalHeight
      const ctx = canvas.getContext('2d')
      ctx.drawImage(img, 0, 0)
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height)
      const known = paint(data.data, canvas.width, canvas.height)
      ctx.putImageData(data, 0, 0)
      const { resolution, origin_x, origin_y } = picture
      setDone({
        picture,
        pic: { url: canvas.toDataURL(), width: canvas.width, height: canvas.height, resolution, origin_x, origin_y, known },
      })
    }
    img.src = pngDataUrl(picture.png)
    return () => { live = false }
  }, [picture, paint])
  return done && (done.picture === picture || (keep && hasPicture(picture))) ? done.pic : null
}
