// shell/targetMemory.js — 対象を見失ったことと、最後に見えた位置（Spec-webui.md §3.5。D135）。
// ROS も React も持ち込まない純関数。時刻は引数。node --test で直接試験する。
//
// 位置の直しには /odom（車輪の積算）を使う。短い時間なら途切れず滑らかで、地図上の
// 自己位置のように合わせ直しで飛ばない。飛んだ・途絶えたときは丸を消す（違う場所を示さない）。

// この時間より長く /odom が来なければ、その間の動きは分からないものとする
export const ODOM_STALE_MS = 1000
// 1 通の間にこれより大きく動いていたら「位置が飛んだ」。機体が出せる速さより十分大きい値
const JUMP_BASE_M = 0.3
const JUMP_PER_S_M = 1.5
const JUMP_BASE_RAD = 0.5
const JUMP_PER_S_RAD = 2.5

// 対象を使うモード（それ以外では覚えない）
export const TARGET_MODES = ['FOLLOW', 'TEACH_FOLLOW', 'PREP', 'SUMMON']

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a))

// odom の 1 通を取り込む。途切れ・飛びがあれば epoch を進める（前に覚えた位置は直せなくなる）。
// state: { pose:{x,y,yaw}, atMs, epoch } | null
export function stepOdom(state, pose, nowMs) {
  if (!state) return { pose, atMs: nowMs, epoch: 0 }
  const dt = Math.max(0, nowMs - state.atMs) / 1000
  const moved = Math.hypot(pose.x - state.pose.x, pose.y - state.pose.y)
  const turned = Math.abs(wrap(pose.yaw - state.pose.yaw))
  const broken = nowMs - state.atMs > ODOM_STALE_MS
    || moved > JUMP_BASE_M + JUMP_PER_S_M * dt
    || turned > JUMP_BASE_RAD + JUMP_PER_S_RAD * dt
  return { pose, atMs: nowMs, epoch: state.epoch + (broken ? 1 : 0) }
}

const freshOdom = (odom, nowMs) => (odom && nowMs - odom.atMs <= ODOM_STALE_MS ? odom : null)

export const EMPTY_TARGET_MEMORY = { mode: null, last: null, lost: false }

// /person/targets の 1 通（またはモードの変化）を取り込む。
export function stepTargetMemory(memory, { mode, targets, odom = null, nowMs = 0 }) {
  if (!TARGET_MODES.includes(mode)) return EMPTY_TARGET_MEMORY
  const mem = memory.mode === mode ? memory : { ...EMPTY_TARGET_MEMORY, mode }
  if (!targets) return mem
  // 人検出を切ったのは見失いではない
  if (targets.lost_reason === 'disabled') return { ...EMPTY_TARGET_MEMORY, mode }
  const selected = targets.candidates?.[targets.selected_index ?? -1]
  if (selected && targets.is_lost === false) {
    const o = freshOdom(odom, nowMs)
    return {
      mode, lost: false,
      last: { x: selected.x, y: selected.y, odom: o ? { ...o.pose, epoch: o.epoch } : null },
    }
  }
  // 一度も選べていない間の is_lost は「見失った」ではない
  if (targets.is_lost && mem.last && !mem.lost) return { ...mem, lost: true }
  return mem
}

// 覚えた位置を、いまの機体から見た位置に直す。from/to は odom の姿勢。
export function compensate(point, from, to) {
  const wx = from.x + Math.cos(from.yaw) * point.x - Math.sin(from.yaw) * point.y
  const wy = from.y + Math.sin(from.yaw) * point.x + Math.cos(from.yaw) * point.y
  const dx = wx - to.x
  const dy = wy - to.y
  return {
    x: Math.cos(to.yaw) * dx + Math.sin(to.yaw) * dy,
    y: -Math.sin(to.yaw) * dx + Math.cos(to.yaw) * dy,
  }
}

// レーダーに残す点線の丸の位置（機体基準）。出せなければ null。
export function ghostPosition(memory, odom, nowMs) {
  const from = memory.lost ? memory.last?.odom : null
  const now = freshOdom(odom, nowMs)
  if (!from || !now || from.epoch !== now.epoch) return null
  return compensate(memory.last, from, now.pose)
}
