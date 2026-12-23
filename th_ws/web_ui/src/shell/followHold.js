// shell/followHold.js — 追従が物で止まっている間だけ、その知らせ（ros/useFollowHold.js の
// 返り値。止めている物の点を持つ）を追従のレーダー（parts/FollowRadar.jsx）へ渡す文脈（D148）。
// 物で止まっていない・人に近づいて止まった・途絶した間は null。購読は AppShell の 1 か所だけ。
import { createContext } from 'react'

export const FollowHoldContext = createContext(null)
