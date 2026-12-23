// ros/followHold.js — /follow/hold（th_system_msgs/FollowHold。追従が自分から止まった
// 理由と、止めている物の点）の読み取りと途絶の判定。ROS/React に依存しない純関数。
// 時刻は画面の時計の受信時刻から数える（機体の時刻とは比べない）。
import { stampSec } from '../parts/scanPose.js'

export const FOLLOW_HOLD_STALE_MS = 1000

// msg -> { reason, points, stampSec, header, receivedAtMs } | null
export function parseFollowHold(msg, nowMs) {
  if (!msg) return null
  return {
    reason: msg.reason ?? '',
    points: (msg.points ?? []).map((p) => ({ x: p.x, y: p.y })),
    stampSec: stampSec(msg.header),
    header: msg.header ?? null,
    receivedAtMs: nowMs,
  }
}

// 受信から 1.0 秒たったら null（途絶）。
export function freshFollowHold(hold, nowMs) {
  return hold && nowMs - hold.receivedAtMs < FOLLOW_HOLD_STALE_MS ? hold : null
}
