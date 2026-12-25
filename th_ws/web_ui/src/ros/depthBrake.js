// ros/depthBrake.js — /depth_camera/brake（std_msgs/String の JSON。発行者は機体の depth_brake）の
// 読み取りと途絶の判定。カメラだけが見つけた障害物の知らせ（Spec-safety.md §2.6。機体は止まらない）。
// ROS/React に依存しない純関数。時刻は画面の時計の受信時刻から数える。

// 0.5 秒ごとに届く。無線の途切れを見込む
export const DEPTH_BRAKE_STALE_MS = 2000

// msg.data -> 'forward' | 'reverse' | null（知らせるものが無い・読めない・カメラが見えていない）
export function parseDepthBrake(data) {
  let j
  try { j = JSON.parse(data) } catch { return null }
  if (!j || j.camera_ok !== true || (j.state !== 'SLOW' && j.state !== 'STOP')) return null
  return j.direction === 'forward' || j.direction === 'reverse' ? j.direction : null
}

export function freshDepthBrake(got, nowMs) {
  return got && nowMs - got.receivedAtMs < DEPTH_BRAKE_STALE_MS ? got.direction : null
}
