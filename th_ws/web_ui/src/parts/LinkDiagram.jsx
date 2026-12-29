// parts/LinkDiagram.jsx — 機器のつながりの図。S-00 接続確認（screens/S00Connect.jsx）と
// 異常の窓（W-1。shell/Windows.jsx）で共通の部品（Spec-webui §3.1・§4。D123）。
// 節点 nodes[k] = { x, y, name, req, m: 'ok'|'ng'|'none', tone?, data?, w?, strong?, sub? }。
// 線は 3 通り: 確かめた線（m === 'ok'）は緑の実線、切れた線（ng）と必須で値の無い線（none）は
// 灰の点線、つながりを確かめていない任意の機器（keepLive の none）への線は灰の実線（D170）。
// strong は先に確かめる装置（赤で塗り、sub を添える）。
// wiredEdge はその線を二重線で描く（F-69 の有線）。

// 節点の文（sub / data）を箱の内側で折り返す。SVG の文字は自動で折り返さないので、
// 全角は 1 文字＝fontSize、半角は 0.56 倍で幅を見積もって行に分ける。
function wrapText(text, maxW, fontSize) {
  const lines = []
  let cur = ''
  let width = 0
  for (const ch of String(text)) {
    const cw = ch.codePointAt(0) < 0x80 ? fontSize * 0.56 : fontSize
    if (cur && width + cw > maxW) {
      lines.push(cur)
      cur = ''
      width = 0
    }
    cur += ch
    width += cw
  }
  if (cur) lines.push(cur)
  return lines
}

export default function LinkDiagram({
  viewBox, nodes, edges, testPrefix, keepLive = [], wiredEdge = null, wiredLabel = null,
}) {
  // 線の状態: ok（緑の実線）・dead（灰の点線）・unchecked（灰の実線）。
  // 確かめていない任意の機器（keepLive）の none だけは灰の実線（D170）。
  const edgeState = (to) => {
    const m = nodes[to].m
    if (m === 'ok') return 'ok'
    if (m === 'none' && keepLive.includes(to)) return 'unchecked'
    return 'dead'
  }

  const edge = (a, b) => {
    const [p, q] = [nodes[a], nodes[b]]
    const st = edgeState(b)
    return (
      <line
        key={`${a}-${b}`}
        x1={p.x} y1={p.y} x2={q.x} y2={q.y}
        stroke={st === 'ok' ? 'var(--ok)' : 'var(--bd-hi)'}
        strokeWidth={st === 'ok' ? 5 : 3}
        strokeDasharray={st === 'dead' ? '10 10' : undefined}
        data-testid={`${testPrefix}-edge-${b}`}
        data-dead={st === 'dead' ? 'true' : 'false'}
        data-unchecked={st === 'unchecked' ? 'true' : 'false'}
      />
    )
  }
  // F-69: 有線のときも線の組みは無線と同じ。その 1 本だけを生死に従う色の二重線
  // （太い線の上に背景色の細い線）にする。
  const doubleEdge = (a, b) => {
    const [p, q] = [nodes[a], nodes[b]]
    const st = edgeState(b)
    const common = {
      x1: p.x, y1: p.y, x2: q.x, y2: q.y,
      strokeDasharray: st === 'dead' ? '10 10' : undefined,
    }
    return (
      <g key={`${a}-${b}-wired`} data-testid={`${testPrefix}-edge-${b}`}
        data-dead={st === 'dead' ? 'true' : 'false'}
        data-unchecked={st === 'unchecked' ? 'true' : 'false'} data-wired="true">
        <line {...common} stroke={st === 'ok' ? 'var(--ok)' : 'var(--bd-hi)'} strokeWidth={st === 'ok' ? 5 : 3} />
        <line {...common} stroke="var(--panel)" strokeWidth={st === 'ok' ? 2 : 1} />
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
    const nameSize = n.req ? 20 : 17
    // 文は箱の内側（左 50・右 10 の余白）で折り返す。1 行に収まれば従来の位置のまま。
    const subLines = sub ? wrapText(sub, w - 60, 17) : []
    const multi = subLines.length > 1
    let nameY = n.y + (sub ? -1 : 7)
    let subLineY = [n.y + 21]
    if (multi) {
      const lh = Math.min(17, Math.max(13, (h - 4 - nameSize - 2) / subLines.length))
      const total = nameSize + 2 + subLines.length * lh
      const top = n.y - total / 2
      nameY = top + nameSize * 0.82
      subLineY = subLines.map((_, i) => top + nameSize + 2 + 17 * 0.82 + i * lh)
    }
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
          x={n.x - w / 2 + 50} y={nameY}
          fontSize={n.req ? 20 : 17} fontWeight={n.req ? 800 : 600}
          style={{ fill: strong ? 'var(--fault-on)' : 'var(--tx)' }}
        >
          {n.name}
        </text>
        {sub ? (
          multi ? (
            <text x={n.x - w / 2 + 50} y={subLineY[0]} fontSize="17" fontWeight={strong ? 700 : undefined}
              style={{ fill: strong ? 'var(--fault-on)' : 'var(--mut)' }}>
              {subLines.map((line, i) => (
                <tspan key={i} x={n.x - w / 2 + 50} y={subLineY[i]}>{line}</tspan>
              ))}
            </text>
          ) : (
            <text x={n.x - w / 2 + 50} y={subLineY[0]} fontSize="17" fontWeight={strong ? 700 : undefined}
              style={{ fill: strong ? 'var(--fault-on)' : 'var(--mut)' }}>
              {sub}
            </text>
          )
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
