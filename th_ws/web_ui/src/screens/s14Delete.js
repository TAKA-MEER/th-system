// screens/s14Delete.js — S-14「削除」の純ロジック（#47 / SM-3.1.2-160）。
//
// いま開いている経路（/route/status の current.id）を一時停止中（PAUSE）に
// 消すときだけ、先に ui.route_close を送って ROUTE_SEL になるのを見てから
// 削除する。別の経路を消すときは再生を終えない。S14Replay.jsx が使う。

// 選んだ経路が「いま開いている経路」で一時停止中だけ、再生を自動で終える。
export function shouldCloseOpenRoute(selectedId, currentId, stateName) {
  return selectedId != null
    && currentId != null
    && selectedId === currentId
    && stateName === 'PAUSE'
}

// 機体が「使われています」と断ったときだけ呼び直す（route_recorder が
// 新しい状態を受け取る前に削除が届いた場合）。
export function isRouteInUseMessage(message) {
  return typeof message === 'string' && message.includes('使われています')
}

const defaultSleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })

// getStateName() が ROUTE_SEL を返すまで待つ。上限（既定 3 秒）で打ち切る。
export async function waitForRouteSel(getStateName, {
  timeoutMs = 3000, pollMs = 100, sleep = defaultSleep,
} = {}) {
  let waited = 0
  while (getStateName() !== 'ROUTE_SEL') {
    if (waited >= timeoutMs) return false
    await sleep(pollMs)
    waited += pollMs
  }
  return true
}

// 削除を呼び、「使われています」で断られたときだけ短い間隔で呼び直す
// （合計 2 秒以内）。それ以外の失敗・成功ではすぐ返す。
export async function deleteWithInUseRetry(deleteRouteFn, id, {
  retryMs = 200, retryWindowMs = 2000, sleep = defaultSleep,
} = {}) {
  let waited = 0
  let res = await deleteRouteFn(id)
  while (!res?.success && isRouteInUseMessage(res?.message) && waited < retryWindowMs) {
    await sleep(retryMs)
    waited += retryMs
    res = await deleteRouteFn(id)
  }
  return res
}
