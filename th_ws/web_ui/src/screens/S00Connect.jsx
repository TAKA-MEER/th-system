// screens/S00Connect.jsx — S-00, the connection-check screen (SCREEN_NAMES.S00
// in i18n/screens.js; DetailedDesign-wp1.md WP-UI-02).
//
// Spec-webui §3.1 (型: 見る・変える): 主表示は機器のつながりの図
// （タブレット → PC → Wi-Fi AP → ラズパイ → LiDAR・ESP32、AP の先にカメラ）。
// 各機器に結果の印と実データ（受信の間隔・応答の時間）。つながらない機器から
// 先の線を灰の点線にする。必須と任意は印の大きさで分け、任意はだめでも
// 図の線を灰にしない。図の下に対処を 1 行と確かめた時刻を出す。
// 右列は上＝「メインメニューへ」、下＝自動判定の 4 つの印、最下段に
// 「開発モードの設定」。ヘッダの札は「確認中」／「再起動中　n 回目」。
// 「開き直したときに INIT 以外ならその画面を開く」振る舞い（screenRouting）
// は変えない。
import { useSystemState } from '../ros/useSystemState.js'
import { useAutoCheckStatus } from '../ros/useAutoCheckStatus.js'
import { useLinkStatus } from '../ros/useLinkStatus.js'
import { linkRowView, linkDownKeys, isWiredPcLink, isApDown } from '../ros/linkStatusState.js'
import HelpTip from '../parts/HelpTip.jsx'
import HelpButton from '../parts/HelpButton.jsx'
import LinkDiagram from '../parts/LinkDiagram.jsx'
import ReasonButton from '../parts/ReasonButton.jsx'
import { useHeaderChip } from '../shell/headerChip.js'
import {
  S00_RESTART_CHIP, S00_DIAG_PC, S00_DIAG_AP, S00_DIAG_TABLET, S00_DIAG_LIDAR, S00_DIAG_ESP32, S00_DIAG_CAM,
  S00_DIAG_DEPTH, S00_DIAG_DEPTH_LOST,
  S00_DIAG_CHECKED_AT,
  S00_DIAG_FIX_LIDAR, S00_DIAG_FIX_ESP32, S00_DIAG_FIX_PC, S00_DIAG_FIX_AP, S00_DIAG_FIX_AP_DOWN, S00_DIAG_AP_DOWN_DETAIL, S00_DIAG_FIX_CAM,
  S00_DIAG_WIRED, S00_DIAG_RPI_AP_WIRED,
  S00_LINK_TEXT, S00_ADVANCE, S00_OPEN_DEV,
  S00_AUTO_TITLE, S00_AUTO_CHECKING, S00_AUTO_OK, S00_AUTO_WARN, S00_AUTO_NG,
  S00_AUTO_SUPPRESSED, S00_AUTO_NOT_YET,
  S00_AUTO_ITEM_LABELS, S00_AUTO_ITEM_ORDER,
  s00AutoResultLabel,
} from '../i18n/screens.js'
import { DISCONNECTED_LABEL } from '../i18n/states.js'
import { LIDAR_BLIND_MISMATCH_GUIDE } from '../i18n/checks.js'

// 自動判定の総合 → 印の形と色クラス。
function autoOverallMark(auto) {
  if (!auto) return { cls: 'none', sym: '—', label: S00_AUTO_NOT_YET }
  if (auto.suppressed) return { cls: 'none', sym: '—', label: S00_AUTO_SUPPRESSED }
  switch (auto.overall) {
    case 'OK': return { cls: 'ok', sym: '✓', label: S00_AUTO_OK }
    case 'WARN': return { cls: 'warn', sym: '!', label: S00_AUTO_WARN }
    case 'NG': return { cls: 'ng', sym: '×', label: S00_AUTO_NG }
    default: return { cls: 'warn', sym: '!', label: S00_AUTO_CHECKING }
  }
}

function autoItemMark(result) {
  switch (result) {
    case 'OK': return { cls: 'ok', sym: '✓' }
    case 'WARN': return { cls: 'warn', sym: '!' }
    case 'NG': return { cls: 'ng', sym: '×' }
    default: return { cls: 'none', sym: '—' }
  }
}

// 図の配置（モックアップ connectView と同じ。viewBox 920×470）。
const N = {
  pc: { x: 140, y: 250, name: S00_DIAG_PC, req: true },
  ap: { x: 450, y: 250, name: S00_DIAG_AP, req: true, w: 270 },
  tab: { x: 450, y: 70, name: S00_DIAG_TABLET, req: true },
  lidar: { x: 760, y: 110, name: S00_DIAG_LIDAR, req: true },
  esp: { x: 760, y: 250, name: S00_DIAG_ESP32, req: true },
  cam: { x: 760, y: 400, name: S00_DIAG_CAM, req: false },
}
// デプスカメラ（任意）はつながったときだけ足す。カメラを少し下げて間に入れる
const N_DEPTH = {
  ...N,
  depth: { x: 760, y: 337, name: S00_DIAG_DEPTH, req: false, w: 230 },
  cam: { ...N.cam, y: 421 },
}
const EDGES = [['pc', 'ap'], ['ap', 'tab'], ['ap', 'lidar'], ['ap', 'esp'], ['ap', 'cam']]

// onOpenSettings（2026-09-23）: 機器が揃わず INIT を抜けられないときに、開発モードの
// 設定（S-50 の開発モードの区分）へ入って項目を外し、IDLE へ進むための導線。
export default function S00Connect({ onAdvance, onOpenSettings }) {
  const { state, stale, ros } = useSystemState()
  const { auto } = useAutoCheckStatus(ros)
  const { link } = useLinkStatus(ros)
  const mode = state?.mode ?? null
  const ready = !stale && mode != null && mode !== 'INIT'
  const overall = autoOverallMark(auto)
  // 1b-6 SG-C4: 項目別の状態が届いているのに必須 3 者が揃わないときは
  // 「必須機器が繋がっていません」。
  const linkNotReady = linkDownKeys(link).length > 0
  // 1b-6 SG-B7: 再起動中（start.sh が数えた起動回数が 2 以上）の表示。
  const restartAttempt = link?.restart?.attempt
  const restarting = !stale && !ready && restartAttempt != null && restartAttempt >= 2
  // F-69: PC↔ラズパイが有線のとき。図の線の組みは変えず、PC→ラズパイ箱の線だけ有線の見た目にする。
  const wired = isWiredPcLink(link)
  // #36: 機体側が「PC からラズパイへ届く経路が無い」と言うとき。画面が rosbridge につながっていても AP は×。
  const apDown = isApDown(link)

  // 図の各機器の状態。実データだけ出す（届かない値を作らない）。
  // PC は nodes、LiDAR は lidar、ESP32 は feedback・loopback 両方。
  // AP・タブレットはこの画面（タブレット）が rosbridge に繋がっているか。
  // カメラは機体側に状態が届かないので「—」を出す（値は作らない）。
  const pcView = linkRowView(link, 'nodes', S00_LINK_TEXT)
  const lidarView = linkRowView(link, 'lidar', S00_LINK_TEXT)
  const espFbView = linkRowView(link, 'esp32_feedback', S00_LINK_TEXT)
  const espLbView = linkRowView(link, 'esp32_loopback', S00_LINK_TEXT)
  const espOk = espFbView.tone === 'tone-ok' && espLbView.tone === 'tone-ok'
  const espKnown = espFbView.tone !== 'tone-warn'
  const nodes = {
    pc: stale ? { m: 'ng', tone: 'tone-ng', detail: DISCONNECTED_LABEL }
      : { m: pcView.tone === 'tone-ok' ? 'ok' : pcView.tone === 'tone-ng' ? 'ng' : 'none', tone: pcView.tone, detail: pcView.detail },
    ap: stale ? { m: 'ng', tone: 'tone-ng', detail: '' }
      : apDown ? { m: 'ng', tone: 'tone-ng', detail: S00_DIAG_AP_DOWN_DETAIL }
      : { m: 'ok', tone: 'tone-ok', detail: '' },
    tab: stale ? { m: 'ng', tone: 'tone-ng', detail: DISCONNECTED_LABEL } : { m: 'ok', tone: 'tone-ok', detail: '' },
    lidar: stale ? { m: 'ng', tone: 'tone-ng', detail: DISCONNECTED_LABEL }
      : { m: lidarView.tone === 'tone-ok' ? 'ok' : lidarView.tone === 'tone-ng' ? 'ng' : 'none', tone: lidarView.tone, detail: lidarView.detail },
    esp: stale ? { m: 'ng', tone: 'tone-ng', detail: DISCONNECTED_LABEL }
      : espOk ? { m: 'ok', tone: 'tone-ok', detail: espFbView.detail }
      : espKnown ? { m: 'ng', tone: 'tone-ng', detail: espFbView.detail || espLbView.detail }
      : { m: 'none', tone: 'tone-warn', detail: '' },
    cam: { m: 'none', tone: '', detail: '' },
  }
  // 無いことを「だめ」と示さない。使えていたものが途絶えたときも × にしない（Spec-webui §3.1）
  const depth = stale ? null : link?.depthCamera ?? null
  if (depth) {
    nodes.depth = depth.state === 'ok' ? { m: 'ok', tone: 'tone-ok', detail: '' }
      : { m: 'none', tone: '', detail: S00_DIAG_DEPTH_LOST }
  }

  // 図の節点の実データ（リンク行の detail）。カメラは値が無いので出さない。
  // 図の中は短く（モックアップ「0.1 秒ごと」の位置）。点数などの続き（・の後ろ）は落とす。
  // PC は揃っているときは何も出さない（モックアップ）。足りないときだけ不足を出す。
  const short = (t) => (t ? String(t).split('・')[0] : '')
  const DATA = {
    pc: nodes.pc.m === 'ok' ? '' : short(nodes.pc.detail), ap: '', tab: '',
    lidar: short(nodes.lidar.detail), esp: short(nodes.esp.detail), cam: '', depth: nodes.depth?.detail ?? '',
  }
  DATA.ap = nodes.ap.m === 'ng' ? nodes.ap.detail : ''

  // 図の部品は異常の窓（W-1）と共通（parts/LinkDiagram.jsx）。つながっていない機器から先の線は
  // 灰の点線。必須でない（カメラ）の無到達では線を灰にしない（D101）。
  // F-69: 有線のときは PC→機体の通信装置の線だけを二重線にし、ラベルを付ける。
  // タブレットの節点と必須扱いは変えない: Spec-webui §3.1 の図の説明はタブレットを
  // 残したままで、有線のときの変更は PC↔ラズパイの線だけと定めている（§6.1.1 の
  // 「有線のときは PC の画面だけで操作」は運用の約束であって、図から落とす定めではない）。
  const diagNodes = Object.fromEntries(Object.entries(depth ? N_DEPTH : N).map(([k, n]) => [k, {
    ...n,
    ...nodes[k],
    name: k === 'ap' && wired ? S00_DIAG_RPI_AP_WIRED : n.name,
    data: DATA[k],
  }]))
  const svg = (
    <LinkDiagram
      viewBox="0 0 920 470"
      testPrefix="s00"
      nodes={diagNodes}
      edges={depth ? [...EDGES, ['ap', 'depth']] : EDGES}
      keepLive={['cam', 'depth']}
      wiredEdge={wired ? 'pc-ap' : null}
      wiredLabel={wired ? (
        <text
          x={295} y={200} textAnchor="middle" fontSize="20" fontWeight="800"
          style={{ fill: 'var(--tx)', paintOrder: 'stroke', stroke: 'var(--panel)', strokeWidth: 6 }}
          data-testid="s00-wired-label"
        >
          {S00_DIAG_WIRED}
        </text>
      ) : null}
    />
  )

  // 対処の 1 行（だめな機器だけ）。
  let fix = null
  if (!stale) {
    // AP が原因のときは LiDAR・ESP32 も×になるので、AP の対処を先に出す。
    if (apDown) fix = S00_DIAG_FIX_AP_DOWN
    else if (nodes.lidar.m === 'ng') fix = S00_DIAG_FIX_LIDAR
    else if (nodes.esp.m === 'ng') fix = S00_DIAG_FIX_ESP32
    else if (nodes.pc.m === 'ng') fix = S00_DIAG_FIX_PC
    else if (nodes.ap.m === 'ng' || nodes.tab.m === 'ng') fix = S00_DIAG_FIX_AP
  }
  const checkedAt = new Date().toLocaleTimeString('ja-JP', { hour12: false })


  // 札（ヘッダ）: 再起動中は「再起動中　n 回目」（Spec-webui §3.1・D21。以前は右列に文を出していた）
  useHeaderChip(restarting ? S00_RESTART_CHIP(restartAttempt) : null)

  // 自動判定は印で読む（Spec-webui §3.1「自動判定の印」・P1: ✓ 正常／! 要確認／× だめ／— まだ）。総合の語は
  // 読み上げ用。開発モードで警告を消しているときだけ、印を出さずに 1 行で言う。
  // 未着のときも印は出す（—）。届いても場所が動かない
  const autoView = auto ?? { suppressed: false, items: {} }

  return (
    <div className="screen layout" id="s00">
      {/* 骨組みは見る・変える型と同じ（モックアップ connectView）: 操作バー（「？」だけ）＋図と右列（380） */}
      <div className="opbar" data-pos="opbar"><HelpButton /></div>
      <div className="content g-conn">
        <div className="diag" data-testid="s00-diagram" data-pos="main">
          {svg}
          <div className="fix">
            {fix && (
              <>
                <span className="mk ng" aria-hidden="true">×</span>
                <span data-testid="s00-fix">{fix}</span>
              </>
            )}
            <span className="time" data-testid="s00-fixed-at">{S00_DIAG_CHECKED_AT(checkedAt)}</span>
          </div>
        </div>
        <div className="side2" data-pos="ops">
          <HelpTip helpKey="s00-advance">
            <ReasonButton
              className="big"
              data-testid="s00-advance"
              disabled={!ready}
              reason={!ready ? (restarting ? `制御系を再起動しています（${restartAttempt} 回目）` : (linkNotReady ? '必須機器が繋がっていません' : '確認中')) : null}
              reasonTestId="s00-advance-reason"
              onClick={onAdvance}
            >
              <span>{S00_ADVANCE}</span>
            </ReasonButton>
          </HelpTip>
          <div data-testid="s00-auto-check">
            <h3>{S00_AUTO_TITLE}</h3>
            <p className={autoView.suppressed ? 'ov' : 'vh'} data-testid="s00-auto-overall">{overall.label}</p>
            {!autoView.suppressed && (
              <div className="ac">
                {S00_AUTO_ITEM_ORDER.map((key) => {
                  const it = autoView.items[key] ?? { result: auto ? 'CHECKING' : '', reason: '' }
                  const mk = autoItemMark(it.result)
                  return (
                    <div key={key} data-testid={`s00-auto-${key}`}>
                      <span className={`mk sm ${mk.cls}`} aria-hidden="true">{mk.sym}</span>
                      <span>{S00_AUTO_ITEM_LABELS[key]}</span>
                      {/* 結果は印の形で読む（P1）。語は読み上げ用。理由（no_data など）は要確認・異常のときだけ見せる */}
                      {it.result && <span className="vh">{s00AutoResultLabel(it.result)}</span>}
                      {it.reason && it.result !== 'OK' ? (
                        <span className="rs">
                          {key === 'LIDAR' && it.reason === 'blind_mismatch' ? LIDAR_BLIND_MISMATCH_GUIDE : it.reason}
                        </span>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            )}
          </div>
          <div className="push-bottom">
            {onOpenSettings && (
              <HelpTip helpKey="s00-dev">
                <button
                  type="button"
                  className="btn"
                  data-testid="s00-open-dev"
                  onClick={onOpenSettings}
                >
                  {S00_OPEN_DEV}
                </button>
              </HelpTip>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
