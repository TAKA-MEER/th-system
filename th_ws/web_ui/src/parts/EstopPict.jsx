// parts/EstopPict.jsx — 機体の非常停止ボタンの絵と「回して戻す」矢印（Spec-webui §3.12・§4 W-2。#90）。
// 始業点検の非常停止の項目と、非常停止の窓で共通。
export default function EstopPict({
  pushed = false, backTestId = 's30-estop-release-arrow-back',
  arrowTestId = 's30-estop-release-arrow', headTestId = 's30-estop-release-arrowhead',
}) {
  return (
    <svg viewBox="0 0 200 170" aria-hidden="true">
      {/* 戻す絵の楕円の矢印: 奥（上側）の弧はボタンの後ろに隠れるよう先に描く。
          右へひねる＝上から見て時計回りなので、手前（下側）の弧は右から左へ動き、左寄りに左向きの矢じりを置く。 */}
      {!pushed && (
        <path
          data-testid={backTestId}
          d="M8 100A92 18 0 0 1 192 100"
          stroke="currentColor" strokeWidth="7" fill="none" strokeLinecap="round"
        />
      )}
      <rect x="30" y={pushed ? 96 : 80} width="140" height={pushed ? 40 : 56} rx="10" fill="#b71c1c" />
      <rect x="20" y="130" width="160" height="30" rx="6" fill="#ffd100" stroke="#161b22" strokeWidth="2" />
      {pushed
        ? <path
            data-testid="s30-estop-push-arrow"
            d="M100 10v60M80 50l20 22 20-22"
            stroke="currentColor" strokeWidth="8" fill="none" strokeLinecap="round"
          />
        : (
          <>
            <path
              data-testid={arrowTestId}
              d="M192 100A92 18 0 0 1 29.5 111.6"
              stroke="currentColor" strokeWidth="7" fill="none" strokeLinecap="round"
            />
            <polygon
              data-testid={headTestId}
              points="10,107 31.8,101.2 27.3,121.6"
              fill="currentColor"
            />
          </>
        )}
    </svg>
  )
}
