// ros/paramsPending.js — SG-B8。効いている値と保存済み上書きの差分表示の
// 純粋ヘルパー（React 非依存。node --test から直接読める）。
// useParamsOverrides.js から再 export する。

// 効いている値と保存済みの上書き値の差だけを抜き出す。
// 戻り値は [{name, effective, pending}]（差があるものだけ。順序は names 順）。
// 保存の判定（SG-B8 の続き）: 比べる相手は「次に効く値」＝保存済みの上書き
// （pending）があればそれ、無ければいま効いている値（effective）。
// effective と比べると、pending がある状態で effective の値へ戻した保存が
// 「変わっていない」と誤判定されて送られず、次回起動で古い pending が効いてしまう。
export function nextBootValue(name, effective, pending) {
  if (pending != null && Object.prototype.hasOwnProperty.call(pending, name)) {
    return pending[name]
  }
  return effective?.[name]
}

// draft のうち「次に効く値と違うもの」だけを {name: draft値} で返す。
// draft に無い名前は送らない（読み込み前など）。
export function saveChanges(names, draft, effective, pending) {
  const changed = {}
  for (const name of names) {
    if (draft == null || !Object.prototype.hasOwnProperty.call(draft, name)) continue
    if (draft[name] !== nextBootValue(name, effective, pending)) changed[name] = draft[name]
  }
  return changed
}

export function pendingDiff(names, effective, pending) {
  const out = []
  for (const name of names) {
    if (pending != null && Object.prototype.hasOwnProperty.call(pending, name)) {
      out.push({ name, effective: effective?.[name] ?? null, pending: pending[name] })
    }
  }
  return out
}
