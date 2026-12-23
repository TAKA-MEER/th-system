// parts/helpArt/index.jsx — ヘルプの動く絵（Spec-webui §3.3.6「絵」。D141）。
//
// 使い方: <HelpArt scene={HELP_ART[helpKey]} />。知らない場面の名前なら何も描かない。
// 名前の表は artMap.js（JSX を含まない）。
import './helpArt.css'
import { PREP } from './scenesPrep.jsx'
import { RUN } from './scenesRun.jsx'
import { MENU } from './scenesMenu.jsx'

export { HELP_ART, GUIDE_ART } from './artMap.js'

export const SCENES = { ...PREP, ...RUN, ...MENU }

export function HelpArt({ scene }) {
  const draw = Object.hasOwn(SCENES, scene ?? '') ? SCENES[scene] : null
  if (!draw) return null
  return (
    // key: 場面が変わったら描き直して、動きを頭から始める
    <svg key={scene} className="ha-art" viewBox="0 0 402 200" aria-hidden="true" focusable="false" data-scene={scene}>
      {draw()}
    </svg>
  )
}

export default HelpArt
