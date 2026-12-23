// parts/useMapPicture.js — MapPicture の png を開いて画面の配色に直し、<image> に出せる形にする。
// 戻り値: { url, width, height, resolution, origin_x, origin_y, known }。
// 絵が無い・まだ開けていない・壊れていて開けないときは null（前の地図の絵を残さない）。
import { useEffect, useState } from 'react'
import { hasPicture, pngDataUrl, recolor } from './mapPicture.js'

export function useMapPicture(picture) {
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
      const known = recolor(data.data, canvas.width, canvas.height)
      ctx.putImageData(data, 0, 0)
      const { resolution, origin_x, origin_y } = picture
      setDone({
        picture,
        pic: { url: canvas.toDataURL(), width: canvas.width, height: canvas.height, resolution, origin_x, origin_y, known },
      })
    }
    img.src = pngDataUrl(picture.png)
    return () => { live = false }
  }, [picture])
  return done && done.picture === picture ? done.pic : null
}
