// parts/RouteEntryCard.jsx — 教示（S-12・S-13）の入口のカード（Spec-webui §3.6「入口」。D106・D120）。
//
// モックアップの .center .card.wide と同じ形: 主表示の中央に 1 枚のカード。
// 上に高さ 60 の「新しい経路を記録する」（右に名前）、下に見出し「録り直す」と既存の経路の一覧
// （行は parts/RouteRow.jsx。新しく記録した順。D157）。
// D120: 既存の経路の一覧だけをカードの中でスクロールし、「新しい経路を記録する」はスクロールの外に固定する
// （経路が多いと一覧が主表示を押し出して下の方を選べなかった実機の指摘）。
// 録り直す（既存の上書き）と、同じ名前での新規は二段階（1 回目で黄の「もう一度押すと上書き」）。
// 選んだらすぐに記録が始まる（SM-3.1.2-012。「記録開始」ボタンは無い）。
import ArmedButton from './ArmedButton.jsx'
import HelpTip from './HelpTip.jsx'
import RouteRow from './RouteRow.jsx'
import { sortRoutes } from './routeList.js'
import {
  S13_NEW_START, S13_ROUTE_NAME_LABEL, S13_ROUTE_NAME_PLACEHOLDER,
  S13_RESELECT, S13_RESELECT_ARMED, S14_EMPTY,
} from '../i18n/screens.js'

export default function RouteEntryCard({
  prefix, routes = [], name, onNameChange, newCollides = false, onNew, onReselect, disabled = false,
  // 開始を押せない理由（S-12 の対象なし等）。渡された間は開始ボタンを使えなくし、
  // 理由をカードに出す。渡さなければ従来どおり（S-13 は変えない）。
  denyReason = null,
}) {
  const startDisabled = disabled || !!denyReason
  const rowLabel = (head, tail) => (
    <>
      <span>{head}　{tail}</span>
    </>
  )
  return (
    <div className={`center drv-entry ${prefix}-entry`}>
      <div className="card wide" data-mc="entry-card">
        {denyReason && (
          <div className="note" data-testid={`${prefix}-entry-reason`}>押せません　{denyReason}</div>
        )}
        {/* D120: 「新しい経路を記録する」はスクロールの外に固定（カードの上）。一覧だけが下でスクロールする。 */}
        <div className="rt rt-new" data-mc="entry-new" data-testid={`${prefix}-new-start`}>
            <HelpTip helpKey={newCollides ? `${prefix}-reselect` : `${prefix}-new-start`}>
              {newCollides ? (
                <ArmedButton
                  className="rt-go"
                  idleLabel={rowLabel(S13_RESELECT, name.trim())}
                  armedLabel={rowLabel(S13_RESELECT_ARMED, name.trim())}
                  onConfirm={onNew}
                  disabled={startDisabled}
                />
              ) : (
                <button type="button" className="btn rt-go primary" disabled={startDisabled} onClick={onNew}>
                  <span>{S13_NEW_START}</span>
                </button>
              )}
            </HelpTip>
            <small>
              <label>
                {S13_ROUTE_NAME_LABEL}
                <input
                  type="text"
                  data-testid={`${prefix}-route-name`}
                  value={name}
                  placeholder={S13_ROUTE_NAME_PLACEHOLDER}
                  onChange={(e) => onNameChange(e.target.value.replace(/[\\/]/g, '_'))}
                />
              </label>
            </small>
        </div>
        {routes.length > 0 && <div className="rt-head">{S13_RESELECT}</div>}
        <div className="rtl rtl-list" data-mc="entry-list" data-testid={`${prefix}-route-list`}>
          {routes.length === 0 ? (
            <div className="rt-empty" data-testid={`${prefix}-empty`}>{S14_EMPTY}</div>
          ) : sortRoutes(routes).map((r) => (
            <HelpTip key={r.id} helpKey={`${prefix}-reselect`}>
              <ArmedButton
                className="rr"
                testId={`${prefix}-route-row`}
                /* 「録り直す」は見出しに 1 回だけ出し、行には読み上げ用に残す */
                idleLabel={<><span className="rr-sr">{S13_RESELECT}　</span><RouteRow route={r} /></>}
                armedLabel={<><RouteRow route={r} /><span className="rr-armed">{S13_RESELECT_ARMED}</span></>}
                onConfirm={() => onReselect(r.id)}
                disabled={startDisabled}
              />
            </HelpTip>
          ))}
        </div>
      </div>
    </div>
  )
}
