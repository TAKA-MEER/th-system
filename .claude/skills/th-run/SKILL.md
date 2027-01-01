---
name: th-run
description: th-system を起動して確かめる手順（開発モード dev_mode / dev_ignore、Gazebo シミュレーション、manual_sim、テレオペ）。機器が揃わない状態で画面や FSM を確かめるとき、シミュレーションを起動するときに読む。
---

# 起動して確かめる

## 開発モードを使う（検証で安全装置の解除に手間取らないための道具）

**機器が揃っていなくても起動確認を通せる。**実機・ラズパイ・ESP32 のどれかが無い状態でも、
画面と FSM を動かして確かめられる。**検証する側（AI エージェントを含む）が WebUI を
開かずに使えるようにしてある**（ユーザー決定 2026-09-20）。

```bash
ros2 launch th_bringup bringup.launch.py dev_mode:=true dev_ignore:=link   # 機器ゼロでも IDLE まで進む
ros2 launch th_bringup bringup.launch.py dev_mode:=true dev_ignore:=link,lidar_fault,scan_stop lidar_source:=network  # LiDAR 無しで手動走行
ros2 param set /connectivity_checker dev_mode true|false          # 走らせたまま切替
ros2 param set /connectivity_checker dev_ignore_scan_stop true    # 項目を走らせたまま切替
ros2 topic echo /system/dev_mode --once                           # いまの状態（JSON）
```

- **2026-09-23 改定: `dev_mode:=true` だけでは何も外れない**（通常運用と同じ）。外す項目を
  `dev_ignore:=`（カンマ区切り）か画面で選ぶ。項目: `link`（疎通確認）/ `lidar_fault`
  （`LIDAR_LOST` を出さない）/ `scan_stop`（`/scan` 途絶でも MANUAL と始業点検のモーター確認を止めない。障害物は見えない。速度上限は通常と同じ、
  それ以外の AUTO は止めたまま）/ `opcheck`（起動時の自動点検の警告を出さない）/ `auto_brake`（自律系・場内でも
  自動ブレーキを OFF に切り替えられる。選んだだけでは OFF にならない）/ `battery`（ゲート未実装で記録のみ）。
- 画面から使うなら S-50（設定）の「開発モード」区分、または URL に `?dev=1`。**S-00（疎通確認）で
  止まったら「開発モードの設定」から入れる**（`link` を外して IDLE へ進む）。
  **状態の正本は機体側**（`connectivity_checker`）で、画面はそれを表示している。
- **開発モードで「無視できない制限」は定めない**（ユーザー決定 2026-09-23）。ただし項目の無い
  もの（物理非常停止・ESP32 ウォッチドッグ・UI 非常停止など）は通常どおり効く。
  `safety_monitor` と `obstacle_limiter` は `dev_mode` パラメータを受け取らず、`/system/dev_mode`
  の **effective に明示された自分の項目だけ**を見る。未受信・3 秒以上更新なし・読めない JSON は
  何も外さない（`th_safety/dev_mode_core.hpp`）。
- **開発モードで通した検証結果を、通常モードの結果と取り違えないこと。**
  ON/OFF と無視項目はログに残る。
- 仕様は [Spec-webui.md](docs/plan/spec/Spec-webui.md) §5・§5.1 と
  [Spec-safety.md](docs/plan/spec/Spec-safety.md) §10。**通常運用での権限・誤有効化の
  対策は未確定**（`O-d6`。通常運用に入る直前に決める）。

## シミュレーション起動

```bash
# SLAM で地図作成（初回）
ros2 launch th_bringup gazebo.launch.py

# 既存地図でナビゲーション
ros2 launch th_bringup gazebo.launch.py \
  slam:=false map_yaml:=/root/th_ws/src/th_bringup/maps/th_map.yaml

# シナリオプリセットで起動（narrow_room / wide_area / cluttered /
# lost_reacquire / panel_shuttle。th_bringup/config/scenarios/ 参照）
ros2 launch th_bringup gazebo.launch.py scenario:=narrow_room

# キーボードテレオペ（別ターミナル）
ros2 launch th_bringup teleop.launch.py           # /cmd_vel_nav 経由（twist_mux → obstacle_limiter を通る。state_manager が IDLE だと並進は 0）
ros2 launch th_bringup teleop.launch.py direct:=true  # /cmd_vel 直接（予備の手段。安全チェーンを丸ごと迂回し、
  # UI 非常停止も障害物の停止も効かない。「速度指令の流れ」の既知の例外）
```

**人が WebUI で操作して 3D で動きを見るなら直下の `sim.cmd`**（Linux は `sim.sh`。説明書は `docs/シミュレーションの始め方.md`。現場のシーンを使うときは `th_ws\manual_sim.cmd`＝`docs/simulation.md`「人が操作するシミュレーション」）。

`gazebo.launch.py` は現行の `state_manager`・`venue_navigator`・`measure_*`・rosbridge も起動するので、WebUI や測定機能の sim から操作できる（`docs/simulation.md`）。**旧 FSM（`/mode_manager/set_mode`）を CLI で追従に切り替えても機体は走らない**（`state_manager` が `IDLE` のままで速度上限が `stop`。地図なし追従は出力先の `/cmd_vel_retreat` が twist_mux に届かない）。`docs/simulation.md` の追従のシナリオは旧設計の記録。

## シミュレーション固有のノード

`gazebo.launch.py` が起動するが `bringup.launch.py` には含まれないノード:

- `gazebo_person_relay.py` — Gazebo の Actor/モデル位置を `/person/status` に変換。`GetEntityState` サービス → `/gazebo/model_states` → `/gazebo/link_states` の順にフォールバック。TF は使わずロボット相対座標を直接計算（`robot_name` パラメータで参照）。
- `person_mover.py` — cylinder モデルをシナリオ制御（patrol/approach/static パターン）
- `obstacle_mover.py` — ランダムに動く障害物（`obstacle:=true`。回避の確認用）
