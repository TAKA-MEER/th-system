// shell/GuideBanner.jsx — W-3 案内の帯 (1b-6, SG-B2).
//
// Spec-webui.md §4.0・§4.2: 本文に重ねて出す帯（出ても消えても画面は動かない）。
// 置き場 (#winGuide。重ねる場所と見た目は theme.css) は shell/Windows.jsx が持ち、中身だけがこの部品。
// 文言は i18n/guides.js。閉じるボタンあり (W6_CLOSE「閉じる」を流用)。
import { guideLabel } from '../i18n/guides.js'
import { W6_CLOSE } from '../i18n/screens.js'

export default function GuideBanner({ guideKey, guideDetail, onClose }) {
  const text = guideLabel(guideKey)
  if (!text) return null
  return (
    <>
      <span className="g-tx" data-testid="w3-guide" role="status">{text}{guideDetail ? `（${guideDetail}）` : ''}</span>
      <button type="button" className="btn sm" data-testid="w3-guide-close" onClick={onClose}>
        {W6_CLOSE}
      </button>
    </>
  )
}
