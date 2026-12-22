// ros/panelProgressState.js — /onsite/panel_progress（PanelProgress）の読み取りと、
// 「次の配電盤」ボタンが出す行き先の組み立て（D126・D127）。
// 次の行き先は機体（pin_registrar）が決める。画面は届いた 1 通を表示して送るだけ。
// ROS も React も使わない（unit 試験で縛る）。

// メッセージ -> { visited, lastId, nextKind, nextId }。読めなければ null。
export function parsePanelProgress(msg) {
  if (!msg || typeof msg !== 'object' || !Array.isArray(msg.visited_ids)) return null
  return {
    visited: msg.visited_ids,
    lastId: msg.last_id ?? '',
    nextKind: msg.next_kind ?? '',
    nextId: msg.next_id ?? '',
  }
}

// ボタンの名前と送る id の両方をこの戻り値から取る。
// { kind: 'PANEL', pin } / { kind: 'HOME', pin: Pin|null } / null（行き先なし・未受信・
// ピン一覧にまだ無い id）。
export function destFromProgress(progress, pins = []) {
  if (!progress) return null
  const find = (kind) => pins.find((p) => p?.kind === kind && p.id === progress.nextId) ?? null
  if (progress.nextKind === 'PANEL') {
    const pin = find('PANEL')
    return pin ? { kind: 'PANEL', pin } : null
  }
  if (progress.nextKind === 'HOME') return { kind: 'HOME', pin: find('HOME') }
  return null
}
