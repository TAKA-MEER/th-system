// report.js — 「バグ報告」「機能提案」の中身（DOM を使わない。node --test で試験する）。
//
// GitHub の Issue フォームを、押した時の状況を書き込んだ URL で開くだけ。
// 送信は開いた画面で人がする（ここは鍵もトークンも持たない）。
// フォームの欄の id は .github/ISSUE_TEMPLATE/ の 3-sim-bug.yml と
// 2-spec-change.yml が正（report.test.mjs が突き合わせる）。
// 選択式の欄は URL では埋まらない（2026-12-17 に GitHub で確認）。

export const ISSUE_NEW_URL = 'https://github.com/TAKA-MEER/th-system/issues/new'
export const TEMPLATES = { bug: '3-sim-bug.yml', idea: '2-spec-change.yml' }
export const CONTEXT_FIELD = 'context'
export const HISTORY_MAX = 6
// シミュレーションを見ながら書けるよう、別の窓で開く。
export const WINDOW_FEATURES = 'noopener,popup,width=860,height=900'

const pad = (value) => String(value).padStart(2, '0')

function clockText(at) {
  return `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`
}

function dateText(at) {
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${clockText(at)}`
}

// 「MANUAL / RUN（非常停止）」。まだ受け取っていなければ null。
export function modeText(status) {
  if (!status || !status.mode) return null
  return `${status.mode}${status.state ? ` / ${status.state}` : ''}${status.estop ? '（非常停止）' : ''}`
}

// モードか状態が変わったときだけ足す。古いものから捨てる。
export function pushModeHistory(history, status, at) {
  const text = modeText(status)
  if (text === null) return history
  if (history.length > 0 && history[history.length - 1].text === text) return history
  return [...history, { at, text }].slice(-HISTORY_MAX)
}

const fixed = (value) => (Math.round(value * 100) / 100 + 0).toFixed(2)
const point = (x, y) => `(${fixed(x)}, ${fixed(y)})`
const heading = (yaw) => `${Math.round((yaw * 180) / Math.PI) + 0}°`

function poseLines(pose, stale) {
  if (!pose) return []
  const placed = pose.boxes ?? []
  const boxes = placed.filter((b) => String(b[0]).startsWith('sim_box_'))
  const unseen = placed.filter((b) => !String(b[0]).startsWith('sim_box_'))
  const names = (b) => `${String(b[0]).startsWith('sim_desk_') ? '机' : '低い箱'}${point(b[1], b[2])}`
  return [
    `機体: ${point(pose.robot[0], pose.robot[1])} 向き ${heading(pose.robot[2] ?? 0)}`
      + (stale ? '（映像が止まっている。最後の位置）' : ''),
    `人: ${point(pose.person[0], pose.person[1])}`,
    `箱: ${boxes.length ? boxes.map((b) => point(b[1], b[2])).join(' ') : 'なし'}`,
    ...(unseen.length ? [`LiDAR に写らない物: ${unseen.map(names).join(' ')}`] : []),
    `速度: 指令 ${fixed(pose.cmd[0])} m/s, ${fixed(pose.cmd[1])} rad/s`
      + `・実際 ${fixed(pose.vel[0])} m/s, ${fixed(pose.vel[1])} rad/s`,
  ]
}

// snapshot: { now, config, status, history, pose, stale }
//   config は config.json（読めなければ null）、pose は最後に届いた位置。
// 既定のシーンと分かっているときだけ、位置とログの名前を書く。現場のシーンは
// 非公開で、Issue は誰でも読めるため。分からないときは書かない側に倒す。
export function contextText(kind, snapshot) {
  const { now, config, status, history = [], pose = null, stale = false } = snapshot
  const isDefault = config?.default_scene === true
  const lines = [
    `シミュレーション（Gazebo）・${isDefault ? '既定のシーン' : '既定ではないシーン'}`,
    `日時: ${dateText(now)}`,
    `コミット: ${config?.commit || '不明'}`,
    `モード: ${modeText(status) ?? '不明'}`,
  ]
  if (!isDefault) lines.push('現場のシーンなら、画像・ログ・位置を貼らない')
  if (kind === 'bug') {
    if (history.length > 1) {
      lines.push(`移り変わり: ${history.map((h) => `${clockText(h.at)} ${h.text}`).join(' → ')}`)
    }
    if (isDefault) lines.push(...poseLines(pose, stale))
    const rtf = status?.rtf
    lines.push(`RTF: ${Number.isFinite(rtf) ? fixed(rtf) : '不明'}`)
    if (isDefault && config.log) lines.push(`ログ: th_ws\\sim_logs\\${config.log}`)
  }
  return lines.map((line) => `- ${line}`).join('\n')
}

export function reportUrl(kind, snapshot) {
  const params = { template: TEMPLATES[kind], [CONTEXT_FIELD]: contextText(kind, snapshot) }
  const query = Object.entries(params)
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join('&')
  return `${ISSUE_NEW_URL}?${query}`
}

// getSnapshot は押した時に呼ぶ（押した時の状況を書くため）。
export function attachReportButtons({ bugButton, ideaButton, getSnapshot, openWindow }) {
  const open = (kind) => () => openWindow(
    reportUrl(kind, getSnapshot()), '_blank', WINDOW_FEATURES)
  bugButton.addEventListener('click', open('bug'))
  ideaButton.addEventListener('click', open('idea'))
}
