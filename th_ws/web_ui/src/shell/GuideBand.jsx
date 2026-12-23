// shell/GuideBand.jsx — 状態の帯に出す、試験準備の手順の案内（Spec-webui §3.3.6。D140）。
// 白地に緑の枠。絵 → 番号と手順の名前、その下に 1 行の文 → 進むボタン。
// どこまで縮めるか（data-guide）は shell/bandFit.js の fitWithGuide が決め、形は theme.css。
// 知らせではないので role=status の外に置き、読み上げにも音にも割り込まない。
import HelpArt from '../parts/helpArt/index.jsx'
import { PG_ARIA, PG_MINI, PG_MINI_ENTRY, PG_MINI_OF, PG_NUMBER_ARIA } from '../i18n/prepGuide.js'

export default function GuideBand({ guide }) {
  const { phase, step, done, name, count, text, scene, action, canAct } = guide
  const number = phase === 'finished' ? 4 : step
  return (
    <div className="pg" role="group" aria-label={PG_ARIA} data-testid="prep-guide" data-phase={phase} data-step={step ?? ''}>
      <div className="pg-art"><HelpArt scene={scene} /></div>
      <div className="pg-nums">
        {[1, 2, 3, 4].map((n) => (
          <button
            key={n}
            type="button"
            className={`pg-n${n === step ? ' cur' : ''}${done[n - 1] ? ' done' : ''}`}
            data-testid={`prep-guide-${n}`}
            aria-label={PG_NUMBER_ARIA(n, done[n - 1])}
            aria-current={n === step ? 'step' : undefined}
            disabled={phase !== 'steps'}
            onClick={() => guide.onStep(n)}
          >
            {n}
            {done[n - 1] && (
              <svg className="pg-ok" viewBox="0 0 20 20" aria-hidden="true">
                <circle cx="10" cy="10" r="9.5" /><path d="M5.5 10.5l3 3 6-6.5" />
              </svg>
            )}
          </button>
        ))}
      </div>
      <div className="pg-name" data-testid="prep-guide-name">
        <b>{name}</b>{count && <span className="pg-count">{count}</span>}
      </div>
      <div className="pg-text" data-testid="prep-guide-text">{text}</div>
      {action && (
        <button type="button" className="pg-act" data-testid="prep-guide-act" disabled={!canAct} onClick={() => guide.onAct()}>
          {action}
        </button>
      )}
      <div className="pg-mini" data-testid="prep-guide-mini">
        {number ? <><span>{PG_MINI}</span><b>{PG_MINI_OF(number)}</b></> : <b>{PG_MINI_ENTRY}</b>}
      </div>
    </div>
  )
}
