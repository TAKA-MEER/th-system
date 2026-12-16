// trackerBooting.js — レーダーの「起動中…」表示の純ロジック（Spec-webui §3.5）。
//
// 「起動中…」は「人検出を入にしてから最初の検出（/person/targets）が届くまで」だけ。
// 検出が動き始めたあとに候補が0人なだけなら、起動中ではなく
// 「試験員が検出されていません」（RADAR_EMPTY）を出す。橋渡しノードは
// 検出のたびに候補0人でも配信し、切にした瞬間にも1通配信するため、
// 「入のあとに届いた1通」で見分けられる。入→切→入では起動中に戻す。
//
// state: { prevOn, seen }。step(state, on, newMessage) -> 新しい state。
// booting は on && !seen（prevOn で立ち上がりを処理済みのときだけ seen を見るので、
// state の形はこの2つだけで足りる）。
export const TRACKER_BOOTING_INITIAL = { prevOn: false, seen: false }

export function trackerBootingStep(state, on, newMessage) {
  const enabled = on === true
  const rising = enabled && !state.prevOn
  let seen = state.seen
  if (rising) {
    seen = false
  } else if (newMessage && enabled) {
    seen = true
  }
  return { prevOn: enabled, seen }
}

export function trackerBooting(state) {
  return state.prevOn && !state.seen
}
