// parts/LinkDiagram.jsx — 機器のつながりの図。S-00 接続確認（screens/S00Connect.jsx）と
// 異常の窓（W-1。shell/Windows.jsx）で共通の部品（Spec-webui §3.1・§4。D123）。
// 節点 nodes[k] = { x, y, name, req, m: 'ok'|'ng'|'none', tone?, data?, w?, strong?, sub? }。
// つながらない節点（m !== 'ok'）への線は灰の点線。strong は先に確かめる装置（赤で塗り、sub を添える）。
// wiredEdge はその線を二重線で描く（F-69 の有線）。
export default function LinkDiagram({
  viewBox, nodes, edges, testPrefix, keepLive = [], wiredEdge = null, wiredLabel = null,
}) {
  // 必須でない節点（keepLive）の無到達では線を灰にしない（D101）。
  const edgeDead = (to) => !keepLive.includes(to) && nodes[to].m !== 'ok'

  const edge = (a, b) => {
    const [p, q] = [nodes[a], nodes[b]]
    const dead = edgeDead(b)
    return (
      <line
        key={`${a}-${b}`}
        x1={p.x} y1={p.y} x2={q.x} y2={q.y}
        stroke={dead ? 'var(--bd-hi)' : 'var(--ok)'}
        strokeWidth={dead ? 3 : 5}
        strokeDasharray={dead ? '10 10' : undefined}
        data-testid={`${testPrefix}-edge-${b}`}
        data-dead={dead ? 'true' : 'false'}
      />
    )
  }
  // F-69: 有線のときも線の組みは無線と同じ。その 1 本だけを生死に従う色の二重線
  // （太い線の上に背景色の細い線）にする。
  const doubleEdge = (a, b) => {
    const [p, q] = [nodes[a], nodes[b]]
    const dead = edgeDead(b)
    const common = {
      x1: p.x, y1: p.y, x2: q.x, y2: q.y,
      strokeDasharray: dead ? '10 10' : undefined,
    }
    return (
      <g key={`${a}-${b}-wired`} data-testid={`${testPrefix}-edge-${b}`} data-dead={dead ? 'true' : 'false'} data-wired="true">
        <line {...common} stroke={dead ? 'var(--bd-hi)' : 'var(--ok)'} strokeWidth={dead ? 3 : 5} />
        <line {...common} stroke="var(--panel)" strokeWidth={dead ? 1 : 2} />
      </g>
    )
  }
  const node = (k) => {
    const n = nodes[k]
    const { m, strong = false } = n
    const sub = strong ? n.sub : n.data
    // 大きさ・字はモックアップ（必須 200・任意 170 ／ 高さ 76・62）。ただし実データ（受信の間隔）は
    // モックアップの見本より長いので必須の箱を 230 にし、実データの字は §1.2 の 15 px 以上に保つ
    // （図は横長で 0.91 倍に縮むので 17）。
    const w = n.w ?? (n.req ? 230 : 170)
    const h = n.req ? 76 : 62
    const sym = { ok: '✓', ng: '×', none: '—' }[m]
    const fill = { ok: 'var(--ok)', ng: 'var(--fault)', none: 'var(--ctrl-hi)' }[m]
    return (
      <g key={k} data-testid={`${testPrefix}-node-${k}`} data-m={m} data-tone={n.tone}
        data-strong={strong ? 'true' : undefined}>
        <rect
          x={n.x - w / 2} y={n.y - h / 2} width={w} height={h} rx="8"
          style={{ fill: strong ? 'var(--fault)' : 'var(--panel)', stroke: m === 'ng' ? 'var(--fault)' : 'var(--bd-hi)' }}
          strokeWidth={m === 'ng' ? 4 : 2}
        />
        {m === 'ng' ? (
          <rect x={n.x - w / 2 + 10} y={n.y - 15} width="30" height="30" rx="5" style={{ fill: strong ? 'var(--fault-on)' : fill }} />
        ) : (
          <circle cx={n.x - w / 2 + 26} cy={n.y} r={n.req ? 16 : 12} style={{ fill }} />
        )}
        <text
          x={n.x - w / 2 + 26 - (m === 'ng' ? 1 : 0)} y={n.y + 7} textAnchor="middle"
          fontSize={n.req ? 20 : 16} fontWeight="900"
          style={{ fill: m === 'ok' ? '#fff' : m === 'ng' ? (strong ? 'var(--fault)' : 'var(--fault-on)') : '#161b22' }}
        >
          {sym}
        </text>
        <text
          x={n.x - w / 2 + 50} y={n.y + (sub ? -1 : 7)}
          fontSize={n.req ? 20 : 17} fontWeight={n.req ? 800 : 600}
          style={{ fill: strong ? 'var(--fault-on)' : 'var(--tx)' }}
        >
          {n.name}
        </text>
        {sub ? (
          <text x={n.x - w / 2 + 50} y={n.y + 21} fontSize="17" fontWeight={strong ? 700 : undefined}
            style={{ fill: strong ? 'var(--fault-on)' : 'var(--mut)' }}>
            {sub}
          </text>
        ) : null}
      </g>
    )
  }
  return (
    <svg viewBox={viewBox} preserveAspectRatio="xMidYMid meet" data-testid={`${testPrefix}-diag`}>
      {edges.map(([a, b]) => (wiredEdge === `${a}-${b}` ? doubleEdge(a, b) : edge(a, b)))}
      {wiredLabel}
      {Object.keys(nodes).map(node)}
    </svg>
  )
}
