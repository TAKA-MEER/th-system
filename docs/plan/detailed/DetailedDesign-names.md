# 名前辞書

[DetailedDesign.md](DetailedDesign.md) の詳細。**この文書に無い名前を実装で作ってはいけない。**

> **`DD-1`**: 名前を発明する余地をゼロにする。必要な名前が無いと分かったら、
> **実装する前にこのファイルへ行を足す。**

**この文書は機械可読にできる。**`tools/export_names.py` が §2 / §4 / §5 / §6 / §7 / §8 の
表から名前を抜き、`th_ws/web_ui/src/ros/names.json` を作る
（[webui](DetailedDesign-webui.md) **§9.1**）。**WebUI の受け入れ条件 10 がそれを使う。**

```bash
python3 docs/plan/detailed/tools/export_names.py .
```

**表の書式を変えるときは生成器も同時に直す。**列を入れ替えると黙って 0 件になる
——生成器は 0 件で非ゼロ終了するので、そこで気づける。

---

## 0. 命名規則

| 対象 | 規則 | 例 |
| --- | --- | --- |
| パッケージ | `th_<領域>` | `th_state` |
| ノード | 小文字スネーク。パッケージ名を繰り返さない | `state_manager` |
| トピック | 名前空間 `/<領域>/<名前>` | `/system/state` |
| サービス | `/<領域>/<動詞>_<目的語>` | `/onsite/register_pin` |
| モード | 大文字スネーク。**文字列**（数値定数は持たない → §2.1） | `TEACH_FOLLOW` |
| 状態 | 大文字スネーク。モード内で一意 | `WAIT_CLEAR` |
| トリガ／事象 | `<入口>.<名前>`。ドット区切り | `ui.stop` / `evt.arrived` |
| パラメータ | 小文字スネーク。**単位を接尾辞に付ける** | `clear_timeout_ms` |
| 画面 | `S-nn`。十の位が系統 | `S-21` |
| 作業パケット | `WP-<領域>-<番号>` | `WP-STATE-03` |

**速度指令トピックだけは名前空間を付けない**（`/cmd_vel_*`）。
twist_mux の設定と ROS2 の慣行がこの形であり、変えると既存の実機知見が読めなくなる。

---

## 1. パッケージ

| パッケージ | 種別 | 役割 | 現行からの由来 |
| --- | --- | --- | --- |
| `th_system_msgs` | `ament_cmake` (rosidl) | 型定義 | 既存・拡張 |
| **`th_params`** | `ament_cmake` + python | **パラメータ registry・導出・監査**（§7） | 新規（`th_config_manager` の一部を吸収） |
| **`th_state`** | `ament_cmake` + python | **状態機械**。遷移表が正本 | 新規（`th_mode_manager` を置換） |
| `th_safety` | `ament_cmake` (C++) | `safety_monitor` / **`obstacle_limiter`** / twist_mux 設定 | 既存・拡張 |
| **`th_transit`** | `ament_cmake` + python | 走行方式の挙動ノード（`FOLLOW` / `MANUAL` / `TEACH_*`） | 新規（`th_planning` を置換） |
| **`th_route`** | `ament_cmake` + python | 教示の記録・再生・**地図セッション** | 新規（`slam_control.py` を吸収） |
| **`th_onsite`** | `ament_cmake` + python | 試験場内（`PREP` / `PANEL_NAV` / `AT_PANEL` / `SUMMON` / `HOME_NAV`） | 新規（`panel_navigator` / `summon_navigator` を置換） |
| **`th_maintenance`** | `ament_cmake` + python | 始業点検・校正・故障診断 | 新規（`th_calibration` を吸収） |
| **`th_measure`** | `ament_cmake` + python | **測定機能（fk-system）とのやり取りと自律測定の挙動**（[measure](DetailedDesign-measure.md)。2026-11-04。受け手は 2026-11-23 決定） | 新規（計画書 8-g） |
| `th_perception` | `ament_cmake` + python | `lidar_filter` / `person_tracker_bridge` | 既存・ほぼ維持 |
| `th_esp32_bridge` | `ament_cmake` + python | ESP32 リンク | 既存・改修 |
| `th_bringup` | `ament_cmake` | launch / config / maps / worlds | 既存・改修 |
| `th_description` | `ament_cmake` | URDF | 既存・維持 |
| `th_testing` | `ament_cmake` + pytest | 全テスト | 既存・拡張 |
| `leg_detection_bringup` ／ `multiple_sensor_person_tracking` ／ `multiple_observation_kalman_filter` | vendored | 人物追跡 | 既存・**触らない** |
| `th_costmap_layers` | C++ | Nav2 の costmap の層 `DepthMapLayer`（3D 地図の障害物を書く。[depthcamera](DetailedDesign-depthcamera.md) §6） | 新規（2026-12-25） |

**廃止するパッケージ**: `th_mode_manager` ／ `th_planning` ／ `th_calibration` ／ `th_config_manager`。
移設先は [DetailedDesign-reuse.md](DetailedDesign-reuse.md)。

### 1.1 ノード一覧（**launch が使う名前**）

| ノード名 | パッケージ | 実行ファイル | 担当 |
| --- | --- | --- | --- |
| `state_manager` | `th_state` | `scripts/state_manager.py` | 状態機械 |
| `params_audit` | `th_params` | `scripts/params_audit.py` | パラメータ監査 |
| `safety_monitor` | `th_safety` | `src/safety_monitor.cpp` | フォルト・非常停止の集約 |
| **`obstacle_limiter`** | `th_safety` | `src/obstacle_limiter.cpp` | 最終段のリミッタ |
| **`jog_gate`** | `th_safety` | `src/jog_gate.cpp` | 手動指令のゲート（§6.1） |
| `twist_mux` | （外部） | — | 多重化 |
| `connectivity_checker` | `th_state` | `scripts/connectivity_checker.py` | 起動時の疎通確認 |
| **`localization_health`** | **`th_state`** | **`scripts/localization_health.py`** | **自己位置推定の健全性（WP-SAFE-05。`map→odom` の鮮度＋推定ノードの有無）** |
| **`nav2_startup_guard`** | **`th_state`** | **`scripts/nav2_startup_guard.py`** | **Nav2 の起動が途中で止まったら残りを有効にし、全部有効になったら終了する（2027-01-02 #95。`lifecycle_manager` が返事を無期限に待つため）** |
| **`fault_recorder`** | **`th_state`** | **`scripts/fault_recorder.py`** | **フォルト履歴の記録（Spec-safety.md §3.5.5）。`/safety/active_faults` と `/system/state` を購読し `/system/fault_history` とファイルへ書くだけ。純コアは `th_state/fault_history_core.py`。挙動に影響しない** |
| **`speaker_announcer`** | **`th_state`** | **`scripts/speaker_announcer.py`** | **機体スピーカーの報知判定（Spec-safety.md §11）。`/system/state` と `/safety/limiter_status` を見て `/speaker/cue`（`std_msgs/String` の JSON）へ 2 Hz。純コアは `th_state/speaker_announce_core.py`。報知は安全装置ではない** |
| `follow_runner` | `th_planning` | `scripts/follow_runner.py` | `FOLLOW` / `TEACH_FOLLOW` / `PREP` の走行 |
| `route_recorder` | `th_route` | `scripts/route_recorder.py` | 教示の記録 |
| `replay_runner` | `th_route` | `scripts/replay_runner.py` | 教示再生 |
| `map_session` | `th_route` | `scripts/map_session.py` | 地図スロット |
| `pin_registrar` | `th_onsite` | `scripts/pin_registrar.py` | 2 点指示・ピン |
| `venue_navigator` | `th_onsite` | `scripts/venue_navigator.py` | `PANEL_NAV` / `SUMMON` / `HOME_NAV` |
| `wait_clear_gate` | `th_onsite` | `scripts/wait_clear_gate.py` | 退避待ち |
| `opcheck_runner` | `th_maintenance` | `scripts/opcheck_runner.py` | 始業点検 |
| `opcheck_auto` | `th_maintenance` | `scripts/opcheck_auto.py` | **起動時の自動点検（Spec-ops.md §2.6。INIT 中から常時起動し、総合ステータスを `/opcheck/auto_status` に出す。`/cmd_vel_behavior` には出さない）** |
| `calib_runner` | `th_maintenance` | `scripts/calib_runner.py` | 校正 |
| `lidar_filter` | `th_perception` | `scripts/lidar_filter.py` | 死角マスク（既存） |
| `depth_obstacles` | `th_perception` | `scripts/depth_obstacles.py` | 深度から障害物の点を取り出す（任意の機器。[depthcamera](DetailedDesign-depthcamera.md) §4） |
| `depth_map` | `th_perception` | `scripts/depth_map.py` | 障害物の 3D 地図（積む・消す・会場地図と組で保存。同 §5） |
| `depth_brake` | `th_perception` | `scripts/depth_brake.py` | カメラだけが見つけた障害物の警告と記録。**止めない・`/cmd_vel` には出さない**（同 §7） |
| `person_tracker_bridge` | `th_perception` | `scripts/person_tracker_bridge.py` | 人物追跡の橋渡し（既存） |
| `esp32_bridge` | `th_esp32_bridge` | `scripts/esp32_bridge.py` | ESP32 リンク（既存） |
| **`measure_link`** | **`th_measure`** | **`scripts/measure_link.py`** | **測定機能の生存確認と `/measure/status`**（[measure](DetailedDesign-measure.md) §6.1。2026-11-23） |
| **`measure_clearance`** | **`th_measure`** | **`scripts/measure_clearance.py`** | **角が描く円の中の障害物（発進前の確認）を `/measure/corner_status` に出す**（[measure](DetailedDesign-measure.md) §6.2 P5b。2026-11-23）。P4 で `/measure/check_arm_clearance` も |
| **`measure_adjuster`** | **`th_measure`** | **`scripts/measure_adjuster.py`** | **盤前の旋回・前後の並進（`ADJUST`。Nav2 を使わない直接制御。`/cmd_vel_behavior` にだけ出す）**（[measure](DetailedDesign-measure.md) §6.4。2026-11-23） |

**`person_predictor` は廃止する。**`/cmd_vel_retreat` への捜索旋回の発行者であり、
`Spec-transit.md` §1.2「ロストしたら選択を解除して停止」と食い違う
（[DetailedDesign-transit.md](DetailedDesign-transit.md) §1.5）。

### 1.2 フレーム

| frame_id | 発行者 | 用途 |
| --- | --- | --- |
| `map` | `map_session`（slam_toolbox） | ピン・経路・Nav2 のグローバル |
| `odom` | `ekf_filter_node` | 局所的に連続。教示の経路記録 |
| `base_link` | URDF | 機体中心。人物位置・障害物判定の基準 |
| `laser_link` | URDF | `/scan` の原点。**`obstacle_limiter` は TF を引かず、URDF 由来の固定変換を起動時に 1 度取得して保持する**（20 Hz で TF を引かない） |
| `imu_link` | URDF | `/esp32/imu_data` |

**`odom → base_link` の TF を発行するのは `ekf_filter_node` だけ**（既存の不変ルールを維持）。

### 1.3 launch 引数

| 引数 | 既定 | 意味 |
| --- | --- | --- |
| `sim` | `false` | Gazebo か実機か |
| `dev_mode` | `false` | **開発モード。パラメータとして受け取るのは `connectivity_checker` だけ**（正本）。`safety_monitor` と `obstacle_limiter` は `/system/dev_mode` を購読し、`effective` の自分の項目だけに反応する（WP-DEV-01A。2026-09-23 改定・Spec-safety.md §10） |
| `dev_ignore` | `''` | 開発モードで外す項目（カンマ区切り。`link` / `lidar_fault` / `scan_stop` / `battery` / `opcheck` / `auto_brake`）。`connectivity_checker` の `dev_ignore_at_start` に渡す。`dev_mode:=true` のときだけ効く |
| `lidar_source` | **`local`** | `local`（USB 直結の `sllidar_node` を起動）/ `network`（ラズパイの `/scan` を使う）。**実装の既定は `local`。実機では `network` を必ず指定する**（`docs/使い方.md` §2。2026-09-21 に設計書が `network` と書いていたのを実装に合わせた） |
| `imu_enabled` | `false` | 既存 |
| `scenario` | `''` | Gazebo のシナリオプリセット（既存） |
| `log_level` | `info` | 既存 |

**`use_stub` / `map_yaml` は廃止する。**地図は `map_session` が管理し、
人物追跡のスタブは `scenario` 側で指定する。

`dev_mode` の受け渡しは `connectivity_checker` のノードローカルパラメータ
（`dev_mode` 本体＋項目別の `dev_ignore_<項目>`（既定はすべて偽）＋起動時の選択
`dev_ignore_at_start`（文字列）。`registry.yaml` には載せない。
`sim` と同じ扱い。WP-DEV-01A）で行う。現在の状態は `/system/dev_mode`（§6.2）に出す。
`safety_monitor`（`lidar_fault`）と `obstacle_limiter`（`scan_stop`）はこれを購読する。
未受信・3 秒以上更新なし・読めない JSON は「何も外さない」（`th_safety/dev_mode_core.hpp`）。

---

## 2. モード（18）

### 2.1 モードは文字列で持つ

**数値定数（`RobotMode.msg` の `uint8`）を廃止する。**

| 理由 | |
| --- | --- |
| 遷移表が文字列で書かれている | 数値と文字列の二重管理は必ずずれる（`DD-3`） |
| モードの増減で採番し直しになる | 17 モードは今後も増える |
| 既存の流儀と揃う | `FollowStatus` / `SearchStatus` / `SummonStatus` は既に `string state` を使い、CLAUDE.md も「文字列定義は .msg のコメントが正」としている |

**タイプミスは起動時に落ちる。**`th_state` はロード時に遷移表の全 `mode` / `state` が
下表の集合に含まれることを検証し、外れていれば起動に失敗する。

### 2.2 一覧

| 群 | モード | 表示名（`Spec-webui.md` §8.1 が正） | 画面 | ゾーン | 人物追跡 |
| --- | --- | --- | --- | --- | --- |
| 基盤 | `INIT` | 起動中 | S-00 | 非該当 | 任意 |
| | `IDLE` | 待機 | S-01 / S-21 / S-50 | 画面による | 任意 |
| | `ESTOP` | 非常停止 | 直前の画面 | 直前の画面 | 直前を継続 |
| | `CARRY` | 手押し | 直前の画面 | 直前の画面 | 直前を継続 |
| 走行方式 | `FOLLOW` | 追従走行 | S-10 | 場外 | **要** |
| | `MANUAL` | 手動走行 | S-11 | 場外 | 不要 |
| | `TEACH_FOLLOW` | 教示（追従） | S-12 | 場外 | **要** |
| | `TEACH_MANUAL` | 教示（手動） | S-13 | 場外 | 不要 |
| | `REPLAY` | 教示再生 | S-14 | 場外 | 不要 |
| 試験場内 | `PREP` | 試験準備 | S-20 | **場内** | **要**（登録時のみ） |
| | `PANEL_NAV` | 配電盤へ移動 | S-21 | **場内** | 不要 |
| | `AT_PANEL` | 配電盤前 | S-21 | **場内** | 不要 |
| | `SUMMON` | 呼び寄せ | S-21 | **場内** | **要** |
| | `HOME_NAV` | 待機場所へ移動 | S-21 | **場内** | 不要 |
| 保守 | `OPCHECK` | 始業点検 | S-30 / S-31 | **非該当** | 不要 |
| | `CALIB` | 校正 | S-40 | **非該当** | 不要 |
| 測定 | **`AUTO_MEASURE`** | 自律測定 | S-60 | **場内** | 不要（2026-11-23。状態 `WAIT`／`NAV`／`ALIGN`／`BLOCKED`／`ADJUST`／`PAUSE`。[measure](DetailedDesign-measure.md) §6.2） |

**「ゾーン」列は参考。**正は §4 の画面表（`Spec-modes.md` §7 ／ `F-19`）。

---

## 3. 状態（サブステート）

**`NONE` は「そのモードに状態が無い」ことを表す予約語。**状態を持たないモードでも空文字にしない。

| モード | 状態 |
| --- | --- |
| `INIT` | `CHECK` |
| `IDLE` | `NONE` |
| `ESTOP` | `NONE` |
| `CARRY` | `NONE` |
| `FOLLOW` | `SELECT` / `CONFIRM` / `RUN` / `PAUSE` |
| `MANUAL` | `RUN` / `PAUSE` |
| `TEACH_FOLLOW` ／ `TEACH_MANUAL` | `ROUTE_SEL` / `REC` / `PAUSE` / `FINISH` / `SAVING` / `SAVING_EXIT` / `SAVED`。**`TEACH_FOLLOW` だけ** `CONFIRM`（記録前に向く）/ `CONFIRM_PAUSE`（記録の途中で向く） |
| `REPLAY` | `ROUTE_SEL` / `LOCALIZE` / `READY` / `RUN` / `PAUSE` / `SAVED` |
| `PREP` | `MAPPING` / `REGISTER` / `RETURN` / `EDIT` / `SAVED` |
| `PANEL_NAV` | `NAV` / `BLOCKED` / `PAUSE` / `ALIGN` |
| `AT_PANEL` | `IDLE_P` / `WORKING` / `PAUSE` |
| `SUMMON` | `POINT` / `WAIT_CLEAR` / `NAV` / `BLOCKED` / `PAUSE` / `ALIGN` |
| `HOME_NAV` | `NAV` / `BLOCKED` / `PAUSE` |
| `OPCHECK` | `LIST` / `RUNNING_CHECK` / `REPAIR` |
| `CALIB` | `LIST` / `S1` / `S2` / `S3` / `S4` |

**`STOP` という状態名は存在しない**（`Spec-modes.md` §3.1.1）。「停止」は操作の名前である。

`PANEL_NAV` / `SUMMON` / `HOME_NAV` の到着は**滞在する状態ではない**。
状態として持つと**到達不能状態になり `validate()` が落ちる**ので、状態集合から外す。
到着したことは `effects: [mark_arrived]` と `/system/state.last_event` で表す。

### 3.1 フラグ

モードと直交し、モードを変えない。`SystemState` に載る。

| フラグ | 型 | 意味 | 誰が立てるか |
| --- | --- | --- | --- |
| `jog_active` | bool | 手動ジョグ介入中（**リース式** → [DetailedDesign-state.md](DetailedDesign-state.md) §5） | `th_state`（UI のリース受領） |
| `estop_ui` | bool | WebUI の非常停止が押されている | `safety_monitor` |
| `estop_hw` | bool | 物理非常停止が押されている | `safety_monitor`（ESP32 由来） |
| `tracker_enabled` | bool | 人物追跡が動いている | `th_state`（S-50 の設定） |
| `auto_brake` | bool | 自動ブレーキが有効 | `th_state`（ゾーン既定＋UI トグル） |
| `working` | bool | 盤前の「作業中」ボタンが ON | `th_state` |
| `map_update` | bool | **地図の書き足しが ON。**`REPLAY` ＋ 試験場内 4 モード（`PANEL_NAV` / `SUMMON` / `HOME_NAV` / `AT_PANEL`。[onsite](DetailedDesign-onsite.md) §3.7.3） | `th_state` |
| `unsaved` | string[] | 未保存の種別（`venue_map` / `route` / `calib` / `map_patch`） | 各機能ノードが `evt.unsaved.*` で申告 |

---

## 4. 画面（14）とゾーン

**ゾーンは 3 値である**（`Spec-modes.md` §7）。真偽値にしてはいけない
（`OPCHECK` / `CALIB` に場外の `v_max` が適用されてしまう）。

| ID | 画面名 | ゾーン | 速度上限 |
| --- | --- | --- | --- |
| `S-00` | 接続確認 | `NA` | 停止 |
| `S-01` | メインメニュー | `OUT` | 停止 |
| `S-10` | 追従走行 | `OUT` | `v_max` |
| `S-11` | 手動走行 | `OUT` | `v_max` |
| `S-12` | 教示（追従） | `OUT` | `v_max` |
| `S-13` | 教示（手動） | `OUT` | `v_max` |
| `S-14` | 教示再生走行 | `OUT` | `v_max` |
| `S-20` | 試験準備 | **`IN`** | `v_slow` |
| `S-21` | 試験 | **`IN`** | `v_slow` |
| `S-30` | 始業点検 | **`NA`** | `v_check` |
| `S-31` | 故障診断 | **`NA`** | 停止 |
| `S-40` | 校正 | **`NA`** | `v_calib` |
| `S-50` | 設定 | `OUT` | 停止 |
| `S-60` | 自律測定 | **`IN`** | `v_slow`（測定機能の指定があれば小さい方） |

> **2026-08-16 解消**: `mockup/index.html` の `SCREENS[].zone` は真偽値で `NA` を
> `false`（＝場外）に潰していたが、**3 値（`'IN'` / `'OUT'` / `'NA'`）＋画面ごとの `limit` に直した**
> （[DetailedDesign-open.md](DetailedDesign-open.md) §3 A-8）。`Spec-modes.md` §7 ／
> `Spec-webui.md` §2 の表と本表の 3 者が一致している状態が正。

### 4.1 ゾーンの合成は「速度上限の最小値」で行う

**ゾーンの強弱（`IN` > `NA` > `OUT`）で合成してはいけない。**
`NA` の画面は S-31＝停止、S-40＝`v_calib`、S-30＝`v_check` で、**`IN` の `v_slow` より低い**。
`IN` へ倒すと**上限が上がる**（S-40 で校正中に別端末が S-21 を開くと `v_calib` → `v_slow`）。

```python
def derive_limits(screens, now_ms, p):
    active = [s for s in screens.values()
              if s.interacting and now_ms - s.last_input_ms <= p.ui_active_window_s * 1000]
    if not active:
        return Limits(zone="NA", speed_limit="stop", auto_brake=True)   # 途絶は停止へ倒す
    zone  = "IN" if any(SCREEN_ZONE[s.screen_id] == "IN" for s in active) else ...
    limit = min(SCREEN_SPEED_LIMIT[s.screen_id] for s in active)        # ← 上限は最小値
    return Limits(zone=zone, speed_limit=limit, auto_brake=(zone == "IN") or default)
```

| 状況 | 速度上限 | ゾーン表示 |
| --- | --- | --- |
| 使用中の端末が 1 台 | その画面の上限 | その画面のゾーン |
| 使用中の端末が複数 | **各画面の上限の最小値** | いずれかが `IN` なら `IN` |
| **`/ui/active_screen` が途絶／使用中が 0 台** | **停止** | `NA`。自動ブレーキ ON |

**「使用中」の定義は `Spec-safety.md` §6.2 と同一**（`interacting` かつ `ui_active_window_s` 以内）。
見ているだけ・開いているだけは含めない。

### 4.2 ウィンドウ ID

| ID | 種別 |
| --- | --- |
| `W-1` | 異常ウィンドウ |
| `W-2` | 手押しウィンドウ |
| `W-3` | 案内ウィンドウ |
| `W-4` | 確認ウィンドウ |
| ~~`W-5`~~ | ~~経路ブロックウィンドウ~~（2026-12-23 D136 で廃止。番号は使い回さない） |
| `W-6` | 手動操作パネル |

案内キー（`guide{key}` の引数）: `estop_held_at_boot` / `route_end` / `home_arrived` /
`leash_not_connected` / `target_lost` / `register_rejected` / `line_lost` / `wait_clear_timeout` /
`blind_mask_uncalibrated` / `params_placeholder`。**日本語は `i18n/guides.js` が持つ。**

---

## 5. メッセージ・サービス（`th_system_msgs`）

### 5.1 メッセージ

| ファイル | フィールド | 備考 |
| --- | --- | --- |
| **`SystemState.msg`** | `Header header` / `string mode` / `string state` / `string prev_mode` / `string prev_state` / `string zone`（`IN`/`OUT`/`NA`） / `bool jog_active` / `bool estop_ui` / `bool estop_hw` / `bool estop_from_ui`（UI ボタン起因の ESTOP か。重大フォルト起因と区別。`SM-3.1.1-11`。`demo-teach-replay` で追加） / `bool tracker_enabled` / `bool auto_brake` / `bool working` / `bool map_update` / `string[] unsaved` / `builtin_interfaces/Time since` / `string last_event` / `string last_reject_reason` / `string speed_limit`（registry のパラメータ名 or `stop`） / `string pause_reason`（`""` / `fault` / `jog` / `presence_lost`。`PAUSE` に入った理由。`PAUSE` を抜けたら `""`。1b-1 SG-A12） / `bool leash_present`（リードデバイスの存在。`evt.leash_present/absent` でラッチ。1b-11 SG-B13） / `float32 measure_v_cap_mps` / `float32 measure_w_cap_radps` / `float32 measure_a_cap_mps2` / `float32 measure_alpha_cap_radps2`（測定機能の速度・加速度の上限。0 は指定なし。8-g P5c・末尾に追加） / `bool record_preparing`（教示（手動）の記録の用意中。この間 `jog_gate` は指令を通さない。`SM-3.1.2-012`・末尾に追加） | **状態の唯一の発行元。**`prev_*` は `ESTOP` / `CARRY` の復帰先ラッチ。`speed_limit` は**画面由来（§4.1 の `derive_limits()`）とモード由来（`attributes.yaml`。`AT_PANEL` × `jog_active` の `v_jog_panel` 特例を含む）を `state_manager` が合成した結果**を運ぶ（**末尾に追加**。`N-13`で新設・`N-15`でモード由来との合成に拡張。`WP-MSG-01` の `M3` は既存 msg への変更を `severity` 1 件に限定しているが、`FaultStatus.msg` への `Header` 追加（`WP-SAFE-01`）と同種の例外——消費者（`obstacle_limiter`）が実在し、追加しないと `WP-SAFE-03` が成立しない） |
| **`StateEvent.msg`** | `Header header` / `string event`（`evt.*` のみ） / `string source_node` / `string arg_json` | 挙動ノード → `th_state` |
| **`StateEffect.msg`** | `Header header` / `string name`（effect 名） / `string dest`（宛先ノード名。不明なら `unknown`） / `string args_json` | `th_state` → 挙動ノード（`route_recorder` / `replay_runner` 等）。`state_core` の effect を外へ配送する。**`demo-teach-replay` で新設** |
| **`ActiveScreen.msg`** | `Header header` / `string screen_id` / `string client_id` / `bool interacting` / **`builtin_interfaces/Time last_input`** | UI → `th_state`。**`header.stamp` は 2 Hz の定期発行時刻であって「最後の操作時刻」ではない。**`last_input` が無いと、画面を開いているだけの端末が永久に「使用中」になる |
| `FaultStatus.msg` | **`Header header`** / `bool active` / `string fault_type` / `string description` / **`string severity`**（`RECOVERABLE` / `CRITICAL`） | **`severity` を末尾に追加**（`F-20`。`WP-MSG-01`）。**`Header header` を先頭に追加**（`WP-SAFE-01`）——`WP-MSG-01` の `M3` は既存 msg への変更を `severity` 1 件に限定しており、先頭への挿入はその例外を超えるため、`/safety/fault` の publisher を書き換える `WP-SAFE-01` で追加した（`header.stamp` を読む消費者はまだ無い） |
| **`ActiveFaults.msg`** | `Header header` / `string[] types`（いま立っているフォルト種別。辞書順で安定） / `string[] severities`（`types` と同じ順。`RECOVERABLE`／`CRITICAL`） | **`safety_monitor` が `active_faults_` の変化のたびに出す（Spec-safety §3.5.5 の記録用）。`/safety/fault` は代表 1 件しか運ばず複数同時が見えないため別に出す。判定には使わない** |
| **`FaultRecord.msg`** | `string fault_type` / `float64 started_at`（epoch 秒） / `float64 duration_s`（継続中は -1.0） / `bool ongoing` / `string mode` / `string state`（発生時） / `string severity` / `string outcome`（`PAUSE`／`ESTOP`／`NONE`） | **フォルト履歴の 1 件** |
| **`FaultHistory.msg`** | `Header header` / `FaultRecord[] records`（新しい順・最大 50 件） | **`fault_recorder` が出す履歴。表示は WebUI（Spec-webui §3.15）** |
| **`LimiterStatus.msg`** | `Header header` / `bool alive` / `string action`（`PASS`/`CLAMP`/`STOP`/`ZERO_STALE`/**`BLOCKED_UNCALIBRATED`**） / `float32 in_linear` / `float32 out_linear` / `float32 nearest_obstacle_m` / `string source_class`（`MANUAL`/`AUTO`） / `float32 applied_limit_mps` / `bool approach_warning`（自動ブレーキ OFF の手動系が、ON なら減速が始まる距離に入った。速度は落とさない。1b-15 SG-B10。止まっているときは死角を除く周囲で判定） / `float32 approach_distance_m`（警告の元の距離。LiDAR の中心から。動いている間は進む向き・止まっている間は周囲の最近傍。判定に使う） / `bool approach_warning_moving`（approach_warning のうち機体が動いている間だけ立つもの。スピーカーの警告音用） / `float32 approach_clearance_m`（**画面に出す**距離。機体の外形（一番近い面）から。同じ点の集まりで最小。2026-11-13 A-17） / `bool slowing`（障害物が理由で速度が落ちている。自動ブレーキが効き、出力が障害物の上限 v_allow に張り付いて〈0.03 m/s の幅〉、その v_allow が画面・モード・測定の上限と指令の大きさより小さく、並進が 0 でないときだけ立つ。加速の途中・他の上限で抑えられているとき・止まりきったあと・回転だけ・OFF・早期 return は false。出力・action は変えない読み取り専用。#50） | 監視と画面表示の両方に使う |
| **`LocalizationHealth.msg`** | `Header header` / `bool ok` / `string reason`（`""` 正常／`stale` A: `map→odom` が凍結／`node_down` C: 推定ノード不在／`jump` B′: `map→odom` が比較周期に許容超で動いた／`restarted` D: 推定が計画なしに落ちて起き直った（`localization_unplanned_restart_hold_ms` の間。`restarting`・`global_localizing` より優先）／`restarting` O-e3: 計画的な推定器の再起動中（A・C・B′ を保留）／`restart_timeout` O-e3: 再起動が上限（`localization_restart_max_ms`）を超過／`low_confidence` B 用の予約。出さない） / `float32 transform_age_sec` / `bool node_present` | **`safety_monitor` の `localization` 監視の入力（WP-SAFE-05）。`reason` の文字列定義はこの .msg のコメントが正。優先順位は `node_down`・`stale` ＞ `restarted` ＞ `jump`（localization_health_core.py の docstring に理由を記載）** |
| **`WaitClearStatus.msg`** | `Header header` / `float32 distance_m` / `float32 remaining_sec` / `bool satisfied` / `string verdict`（`OK`/`WAITING`/`NOT_CLEAR`） | 退避待ちの表示 |
| **`RouteList.msg`** | `Header header` / `RouteInfo[] routes` | transient_local。トピック `/route/catalog` |
| **`LinkQuality.msg`** | `Header header` / `string link`（`esp32`/`lidar`/`ui`） / `float32 p50_ms` / `float32 p99_ms` / `float32 max_ms` / `uint32 window_sec` | タイムアウトの根拠を実測で持つ |
| **`ParamsStatus.msg`** | `Header header` / `uint16 placeholder_count` / `string[] placeholder_names` / `string digest` | ヘッダのバッジ源（§7） |
| **`PersonTargets.msg`** | `Header header` / `geometry_msgs/Point[] candidates` / `int32 selected_index` / `float32 confidence` / `bool is_lost` / `string lost_reason` | `PersonStatus` ＋候補一覧を 1 本に統合 |
| **`Pin.msg`** | `string id` / `string name` / `string kind`（`HOME`/`PANEL`） / `geometry_msgs/Pose pose` / `builtin_interfaces/Time registered_at` | 待機場所ピンと配電盤ピン |
| **`PinList.msg`** | `Header header` / `Pin[] pins` / `string map_instance_id`（`MapSessionStatus.instance_id` と同じ意味。ピン登録時点の地図の生存世代。`WS-9AL` で追加） | transient_local |
| **`RouteInfo.msg`** | `string id` / `string name` / `uint32 generation` / `float32 length_m` / `uint32 point_count` / `float32 start_yaw` / `builtin_interfaces/Time recorded_at` / `float32[] preview_x` / `float32[] preview_y`（形の絵。地図座標 m。始点から順。最大 40 点。同じ長さ。`/route/catalog`・`/route/trash` だけで、`/route/status` の `current` では空。D157） / `bool has_picture`（地図の画像＝`.pgm` と `.yaml` の両方がある `map` フレームの経路。有無だけで中身は読まない。`/route/catalog`・`/route/trash` だけで、`/route/status` の `current` では false） | 教示経路のメタ。一覧の並びは約束しない（画面が並べる） |
| **`MapPicture.msg`** | `uint8[] png`（空なら画像なし。グレースケール 8 bit。0＝壁・128＝分からない・255＝空き。上が +y） / `uint32 width` / `uint32 height` / `float32 resolution`（縮めた後の m/px） / `float32 origin_x` / `float32 origin_y`（画像の左下の角の地図座標。yaw は 0） | 地図の小さな絵（D157・D159）。縮めるときは壁を消さない（壁 ＞ 空き ＞ 不明） |
| **`MapVoxels.msg`** | `uint32 count` / `float32 resolution` / `uint8[] data`（zlib。x・y・z のマス番号 int16 → r・g・b。並びは [depthcamera](DetailedDesign-depthcamera.md) §11.1） |
| **`VenueMapInfo.msg`** | `Header header` / `bool exists`（保存した会場地図のファイルがあるか） / `builtin_interfaces/Time saved_at`（無ければ 0） / `string instance_id`（保存した地図の生存世代） / `uint32 pin_count`（`instance_id` と同じ世代の保存済みのピン。違えば 0） / `float32 view_rotation_deg` / `MapPicture picture`（長い辺は最大 400 px） | `/map_session/venue_map`（D159） |
| **`RouteStatus.msg`** | `Header header` / `string state` / `RouteInfo current` / `float32 recorded_m` / `float32 elapsed_sec`（記録側のみ。数えた経過時間 [s]。数えるのは記録が開いていて教示系の `REC` の間だけ。一時停止・`FINISH`・保存中・非常停止などは進めず値を保ち、`REC` に戻るとそこから足す。新しい記録は 0 から。記録を開いていないときは 0。#54） / `uint32 points` / `int32 target_index`（再生中の pure-pursuit 目標点の添字。記録中・未走行は -1。`demo-teach-replay` で追加） / `float32 start_yaw`（記録側のみ。記録開始時の向き [rad]。記録を開いていないときは 0。S-13 表示用。1b-7 S-13 で追加） / `bool saved`（記録側のみ。`finalize_route_file` 成功時だけ true。FSM の `SAVED` とは無関係。WS-9K-E2 で追加） / `bool arrived`（再生側のみ。経路の終端まで走り切ったときだけ true。`PAUSE` の原因が終端到達かフォルト/ジョグ/停止ボタンかを UI が区別するのに使う。WS-9P で追加） / `float32 cross_track_m`（再生側のみ。現在位置の経路からの横ずれ [m]。S-14 表示用） / `float32 cross_track_max_m`（再生側のみ。この再生での横ずれの最大値 [m]。停止しても残し `load_route` で 0 に戻す） / `string localize_quality`（再生側のみ。全域ローカライズの確度。`''` 未評価／`searching` 探索中／`high` 成立／`low_margin` 成立したが `m` 低／`failed` 不成立／`unknown` pgm 無しの旧経路。W-01 P2） / `float32 localize_score`（再生側のみ。最後の探索の `s`。W-01 P2） / `float32 localize_margin`（再生側のみ。最後の探索の `m`。W-01 P2） / `bool has_map`（再生側のみ。読み込んだ経路に保存地図があるか。1b-11 SG-B14） / `bool map_save_failed`（記録側のみ。保存時に地図の画像＝pgm/yaml が揃わなかったら true。S-13 の「保存しました」に警告を添える。A-21 で追加） / `bool at_end`（再生側のみ。読み込んでからまだ走り始めていない再生で、機体が走る向きの先の端にいる＝そのままでは再生できないとき true。記録側は常に false。#52・D130） / `bool reverse`（再生側のみ。いまの向き。true＝始点へ（逆再生）／false＝終点へ。`direction_decided` が false の間は意味を持たない。記録側は常に false。#52・D130） / `bool direction_decided`（再生側のみ。向きが決まったか。位置を探している間は false） / `string robot_end`（再生側のみ。走り始める前に端にいると判定しているとき `start`／`end`。それ以外は `""`） / `string arrived_end`（再生側のみ。`arrived` のとき、着いた端 `start`／`end`。向きを切り替えても変わらない） / `string direction_note`（再生側のみ。`""`／`ambiguous`＝始点側か終点側か確かめる／`opposite_failed`＝反対の端では位置が合わなかった）。D130 の 4 つは末尾に追加 / `float32 remaining_m`（再生側のみ。向かう端まで経路に沿った残り [m]。分からない間は負。着いたら 0。記録側は常に 0。D139 で末尾に追加） | S-12/S-13/S-14 の表示源 |
| **`MapSessionStatus.msg`** | `Header header` / `string slot`（`VENUE`/`ROUTE`） / `string session_id` / `string mode`（`UNLOADED`/`MAPPING`/`LOCALIZING`） / `bool dirty` / `string instance_id`（地図の生存世代を表す乱数トークン。まっさらな地図作成を始めるたび新規発行、読み直しに成功したら読み込んだ地図のものを継承。`WS-9AL` で追加） / `float32 view_rotation_deg`（会場地図の表示の向き。15° 刻み・度・[0, 360）。試験準備の「回す」で回した向きを会場地図と一緒に保存し、試験（当日）・再開した試験準備で出す（D118。slot:VENUE のときだけ有効）） / `bool route_map_lost`・`bool venue_map_lost`（自己位置推定が落ちて経路の地図・作っていた会場地図を失った。SM-3.1.2-166・-167。拒否の理由キーは `replay_map_lost`・`venue_mapping_lost`） | §6.4 |
| **`CheckStatus.msg`** | `Header header` / `string item` / `string result`（`OK`/`WARN`/`NG`/`UNKNOWN`） / `string detail` / `string next_screen` / `string basis_json`（判定の根拠。JSON 配列 `{key,value,threshold,unit,cmp,ok}`。最終判定のときだけ。ラベルは WebUI の i18n） | 始業点検 4 項目 |
| **`CalibStatus.msg`** | `Header header` / `string item` / `string step` / `string result` / `string preview_before` / `string preview_after` / `string detail` | 校正ウィザード |
| **`PanelProgress.msg`** | `Header header` / `string[] visited_ids`（着いたことのある配電盤。順番の並び） / `string last_id`（最後に着いた配電盤） / `string next_kind`（`PANEL`/`HOME`/`""`） / `string next_id` | `pin_registrar` → WebUI（latched）。「次の配電盤」は機体が決め、画面は表示して送るだけ（D126・D127） |
| **`FollowHold.msg`** | `Header header`（stamp は判定に使った時刻、frame は `base_link`） / `string reason`（`""`＝止まっていない ／ `obstacle`＝物で止まっている。塞がりが解けて待つ 0.5 秒も含む ／ `person_close`＝対象の人に近づいて止まっている） / `geometry_msgs/Point32[] points`（`obstacle` のとき、止めている物の点。x=前・y=左。近い順に 64 点まで。ほかは空） | `follow_runner` → WebUI（`/follow/hold`。D147・D148） |
| **`PinWarning.msg`** | `bool active` / `string kind` / `float32 nearest_m` / `float32 min_m` / `float32 retreat_x` / `float32 retreat_y` / `float32 retreat_yaw` / `bool retreat_ok`（退避後の座標が壁から離れるか。退避後が `min_m` 以上か、距離が地図の 1 マス以上増える場合だけ true。false のとき画面は「壁から離して登録」を出さない。#74 で末尾に追加） | `pin_registrar` → WebUI（latched）。登録座標が壁（global costmap の 253 帯）に近すぎるときの警告。`WS-9AB`（2026-09-10）で新設 |
| **`MeasureStatus.msg`** | `Header header` / `string interface_version` / `string mode` / `string state` / `bool working` / `bool link_ok` / `bool pose_valid` / `string map_instance_id` / `float64 x` / `float64 y` / `float64 yaw`（map フレーム） / `string pending_command_id` / `string pending_command` / `string pause_reason` / `bool blocked` / `bool reentry_required`（自己位置を見失ったあと入り直すまで true） / `float32 v_limit_mps` / `float32 w_limit_radps` | **本システム → 測定機能。**[measure](DetailedDesign-measure.md) §3.3。2026-11-04（fk 確認済み） |
| **`MeasureResult.msg`** | `Header header` / `string command_id` / `string command` / `string result`（`ARRIVED`/`DONE`/`CANCELLED`。`FAILED` は予約） / `string reason` | **受けた指示に必ず 1 回だけ出す**（[measure](DetailedDesign-measure.md) §3.2）。2026-11-04（案） |
| **`MeasureHeartbeat.msg`** | `Header header` / `string interface_version` / `string sender` / `uint32 seq` | **測定機能 → 本システム**の生存確認（[measure](DetailedDesign-measure.md) §3.4）。2026-11-04（案） |
| `WheelFeedback.msg` | 既存のまま | 実測と指令の両方に使う |

**廃止する msg**: `RobotMode.msg`（§2.1）／`PersonStatus.msg`（`PersonTargets` へ統合）／
`FollowStatus.msg`・`SearchStatus.msg`・`SummonStatus.msg`（`SystemState` ＋ 各機能の status へ統合）／
`WheelCommand.msg`（未使用）／`PanelArrival.msg`（`evt.arrived` へ）。

### 5.2 サービス

| サービス | 型 | 提供者 |
| --- | --- | --- |
| **`/system/trigger`** | `UiTrigger`: `string trigger` / `string arg_json` / `string requester` → `bool accepted` / `string reject_reason_key` / `string mode` / `string state` | `th_state` |
| `/system/set_flag` | `SetFlag`: `string flag` / `bool value` → `bool accepted` / `string reject_reason_key` | `th_state` |
| `/route/list` | `ListRoutes`: — → `RouteInfo[] routes` | `th_route` |
| `/route/save` | `SaveRoute`: `string name` → `bool success` / `RouteInfo info` / `string message` | `th_route` |
| `/route/delete` | `DeleteRoute`: `string id` → `bool success` / `string message` | `th_route` |
| `/route/restore` | `RestoreRoute`: `string id` → `bool success` / `string id` / `string message`（いちばん新しく消した経路が `id` と違えば断る。D158） | `th_route` |
| `/route/preview` | `GetRoutePreview`: `string id` → `bool success` / `string message` / `float32[] path_x` / `float32[] path_y`（最大 400 点） / `MapPicture picture`（最大 600 px）。ファイルを読むだけ（同じ名前のトピックとは別。D157） | `th_route` |
| `/route/export` | `TransferRoute`: `string id` / `string path` → `bool success` / `string message` | `th_route` |
| `/route/import` | `TransferRoute` | `th_route` |
| `/map_session/open` | `OpenMapSession`: `string slot` / `string session_id` / `string mode`（`save`／`reload`／`reset`／`resume`。`resume` は `VENUE` のみ＝試験準備の「続きから再開」） → `bool success` / `string message` | `th_route` |
| `/map_session/save` | `std_srvs/Trigger` | `th_route` |
| `/map_session/discard` | `std_srvs/Trigger` | `th_route` |
| `/onsite/two_point` | `TwoPointPress`: `string purpose`（`HOME`/`PANEL`/`SUMMON`） / `uint8 index`（1 or 2） → `bool accepted` / `string reject_reason_key` / `float32 yaw` / `bool has_point` / `float64 x` / `float64 y` | `th_onsite`。`x`・`y` は①で記録した点（map 座標）。①か②を受け付けたとき（壁の警告で保留した②も含む）に `has_point=true`（D156） |
| `/onsite/register_pin` | `RegisterPin`: `string kind` / `string name` / `string method`（`TWO_POINT`/`PLANE`/`ROBOT_POSE`） → `bool success` / `Pin pin` / `string message` | `th_onsite` |
| `/onsite/resolve_pin` | `ResolvePin`: `string action`（`place`/`retreat`/`cancel`） → `bool success` / `string message` | `th_onsite`。`PinWarning` が出ているピンの扱いを決める。`WS-9AB`（2026-09-10）で新設。`retreat` は退避後も離れない向き（壁と平行・後ろにも壁）のとき座標も警告も変えずに拒否する（#74）。登録し直し（`edit_pin` の `update_pose`）の警告では、`place`／`retreat` は新しいピンを作らず、そのピンの位置と向きを書き換える（D152） |
| `/onsite/edit_pin` | `EditPin`: `string id` / `string new_name` / **`bool is_delete`** → `bool success` / `string message` | `th_onsite`。**`delete` は C++ の予約語**で、rosidl が生成する C++ ヘッダがコンパイル不能になる（`WP-MSG-01` で実測）。`is_delete` に改名した。**SG-B16（1b-11）で再登録を追加**: `bool update_pose` / `float64 x` / `float64 y` / `float64 yaw`（map frame）。`update_pose=true` で同じ id のまま位置と向きを上書きする（`Spec-onsite.md` §2.3）。`new_name` が非空なら改名も同時に行う。**壁の扱いは新規の地図タップ登録と同じ**（D152。壁の上は拒否。壁に近ければ `success=false` で `PinWarning` を出し、`resolve_pin` で決めるまで何も変えない）。**R-5（2026-11-27 D60・D64）で順番変更を追加**: `int32 move`（-1: 前へ、1: 後へ）で 1 つずつ動かす操作と、`string[] order_ids`（空でなければ配電盤の並びをまとめて決める。押さなかった盤は現在の順のまま後ろへ）で並びを決める操作。順番は `pins.yaml` のリストの並び（`/onsite/pins` の配列の並び）として保存される |
| `/onsite/map_erase` | `EraseMapRegion`: `float32 x0,y0,x1,y1` / `bool undo` → `bool success` | `th_route` |
| `/opcheck/run_item` | `RunCheck`: `string item` → `bool started` / `string message` | `th_maintenance` |
| `/opcheck/answer` | `AnswerCheck`: `string item` / `bool ok` → `bool accepted` | `th_maintenance` |
| `/calib/start` | `StartCalib`: `string item` → `bool started` / `string message` | `th_maintenance` |
| `/calib/submit` | `SubmitCalib`: `string item` / `float64 measured` / `string arg_json` → `bool success` / `string preview_before` / `string preview_after` | `th_maintenance` |
| `/calib/apply` | `ApplyCalib`: `string item` → `bool success` / `string message` | `th_maintenance` |
| `/calib/rollback` | `RollbackCalib`: `string item` / `uint8 generation` → `bool success` | `th_maintenance` |
| `/params/get` | `GetParams`: `string[] names` → `string json` | `th_params` |
| `/params/set` | `SetParams`: `string json` → `bool success` / `string message` | `th_params` |
| `/params/save` | `std_srvs/Trigger` | `th_params` |
| `/shutdown/prepare` | `std_srvs/Trigger` → 未保存一覧 | `th_state` |
| `/shutdown/execute` | `std_srvs/Trigger` | `th_state` |
| **`/safety/clear_estop_ui`** | `std_srvs/Trigger` | **`safety_monitor`**。**UI に依存しない解除経路**（[safety](DetailedDesign-safety.md) §6.3.1 ／ `N-4`）。`/safety/estop_hw` が `false` かつ重大フォルトが無いときだけ受理し、**必ずログに残す**。**通常運用では使わない**——WebUI の解除ボタンが正規の経路である |
| **`/measure/command`** | `MeasureCommand`: `string command_id` / `string command`（`meas.*`） / `string map_instance_id` / `float64 x,y,yaw` / `float64 angle_rad` / `string side` / `float64 distance_m` / `float32 v_max_mps,w_max_radps,a_max_mps2,alpha_max_radps2` → `bool accepted` / `string reject_reason` / `string mode` / `string state` | **`th_state`**。**測定機能の指示はここからしか受けない**（§8.5。[measure](DetailedDesign-measure.md) §3.1）。2026-11-04（案） |
| **`/measure/check_arm_clearance`** | `CheckArmClearance`: `geometry_msgs/Polygon region` / `string[] sides`（`LEFT`/`RIGHT`/`CURRENT`） → `bool accepted` / `string reject_reason` / `string[] sides` / `string[] results`（`CLEAR`/`BLOCKED`/`UNKNOWN`） / `string[] unknown_reasons` / `builtin_interfaces/Time checked_at` | **`th_measure` の `measure_clearance`**（[measure](DetailedDesign-measure.md) §3.5）。2026-11-04（案）。2026-11-23（P4。サービスを持つ） |

**廃止・改名するサービス**:

| 現行 | 扱い |
| --- | --- |
| `/mode_manager/set_mode`（`SetMode.srv`） | **廃止** → `/system/trigger` |
| `/panel_navigator/go_to_panel`（`GoToPanel.srv`） | **廃止** → `ui.goto` |
| `/panel_navigator/complete_inspection`（`CompleteInspection.srv`） | **廃止** → `ui.working{on:false}` |
| `/config_manager/set_tunable_params`（`SetTunableParams.srv`） | **廃止** → `/params/set` |
| `/config_manager/save_tunable_params`（`SaveTunableParams.srv`） | **廃止** → `/params/save` |
| `/slam_control/*` | **廃止** → `/map_session/*` |
| `/safety/tablet_estop` | **改名** → `/safety/estop_ui`（端末はタブレットとは限らない） |
| `/summon_navigator/call` | **廃止** → `ui.goto{kind:SUMMON}` |

**これらは既存 WebUI（`useRosbridge.js`）が呼んでいる。**廃止と UI 改修は**同一の作業パケット**で行う
（片方だけ進めると設定パネルと地図作成が無言で壊れる）。

---

## 6. トピック

### 6.1 速度指令（**最重要**）

```
th_transit / th_onsite / th_route ──► /cmd_vel_behavior  (priority 20) ─┐
WebUI（ジョグ・手動走行）           ──► /cmd_vel_manual    (priority 30) ─┤
Nav2 controller_server              ──► /cmd_vel_nav       (priority 10) ─┤
                                                                          │
safety_monitor ──► /safety/estop      (lock 255) ────────────────────────┤ twist_mux
safety_monitor ──► /safety/fault_lock (lock 254) ────────────────────────┘
                                                                          │
                                                      /cmd_vel_muxed ─────┘
                                                            │
                                                   [ obstacle_limiter ]  ← /scan, /system/state, /cmd_vel_manual
                                                            │
                                                        /cmd_vel ──► esp32_bridge ──► ESP32
```

| トピック | 型 | 優先度 | タイムアウト | 発行者 |
| --- | --- | --- | --- | --- |
| **`/cmd_vel_manual_raw`** | `geometry_msgs/Twist` | — | — | **WebUI（rosbridge 直）。`jog_gate` の手前** |
| `/cmd_vel_manual` | `geometry_msgs/Twist` | **30** | `manual_joy_timeout`（現行 1.0 s） | **`jog_gate`**（通さないときは**沈黙する**。ゼロを撃たない） |
| `/cmd_vel_behavior` | `geometry_msgs/Twist` | **20** | `0.5 s` | 走行方式・試験場内の挙動ノード |
| `/cmd_vel_nav` | `geometry_msgs/Twist` | **10** | `0.5 s` | Nav2 `controller_server` |
| **`/cmd_vel_muxed`** | `geometry_msgs/Twist` | — | — | **`twist_mux`（`cmd_vel_out` の remap 先を変更）** |
| `/cmd_vel` | `geometry_msgs/Twist` | — | `cmd_vel_stale_ms` | **`obstacle_limiter`（唯一の発行者）** |

> **`/cmd_vel_retreat` は廃止する。**近接退避（`follow_planner_core` の `PREPARE` / `EVADING`）は
> `Spec-transit.md` §1.2「対象に近づいたとき: **停止する**」と食い違う。
> 退避も捜索旋回も新設計には無い。

**不変ルール（現行から変更）**: `/cmd_vel` を publish してよいのは **`obstacle_limiter` だけ**。
`twist_mux` も直接は出さない。

### 6.2 状態・安全

| トピック | 型 | QoS | レート |
| --- | --- | --- | --- |
| `/system/state` | `SystemState` | transient_local, depth 1, reliable | 10 Hz ＋ 変化時即時 |
| **`/system/fault_history`** | **`FaultHistory`** | **reliable, transient_local, depth 1** | **記録が変わるたび（発生・解消・outcome 確定）。継続中の継続時間は流し続けない（`started_at` から計算）。発行者は `fault_recorder`** |
| `/system/event` | `StateEvent` | reliable, depth 10 | 事象時 |
| `/system/effect` | `StateEffect` | reliable, depth 10 | 事象時（`demo-teach-replay` で新設。`state_manager` が self 以外の effect を配送） |
| `/system/params_status` | `ParamsStatus` | transient_local, depth 1 | 変化時 |
| `/system/dev_mode` | `std_msgs/String`（JSON。`dev_mode`／項目別の無視指定／実効状態） | transient_local, depth 1, reliable | 1 Hz（発行者は `connectivity_checker`。WP-DEV-01A。購読者は WebUI・`safety_monitor`・`obstacle_limiter`（2026-09-23）） |
| **`/system/link_status`** | **`std_msgs/String`（JSON。`items` に `esp32_feedback`／`esp32_loopback`／`lidar`／`nodes` の `ok`（本当の受信で判定。開発モードで外しても偽のまま）・`age_ms`（最後の受信からの経過。未受信は null）・`ignored`（開発モードの `link`）・`excluded`（`sim`）、`lidar` は `points`／`expected_points`、`nodes` は `missing`。ほかに `timeout_ms`・`estop_hw`（`seen`／`pressed`）・`depth_camera`（null／`state`（`ok`／`lost`）・`age_ms`。DC-6））** | **transient_local, depth 1, reliable** | **1 Hz（発行者は `connectivity_checker`。購読者は WebUI の S-00。Spec-webui.md §3.1 の機器別の行。2026-10-04）** |
| `/ui/active_screen` | `ActiveScreen` | reliable, depth 5 | 2 Hz（端末ごと） |
| `/safety/estop_hw` | `std_msgs/Bool` | reliable | 10 Hz |
| `/safety/estop_ui` | `std_msgs/Bool` | reliable | 押下・解除時＋2 Hz |
| `/safety/estop` | `std_msgs/Bool` | reliable | 10 Hz |
| `/safety/fault` | `FaultStatus` | reliable, depth 5 | 変化時 |
| **`/safety/active_faults`** | **`ActiveFaults`** | **reliable, transient_local, depth 1** | **変化時＋起動直後に空を 1 回（発行者は `safety_monitor`。記録用）** |
| `/safety/fault_lock` | `std_msgs/Bool` | reliable | 10 Hz |
| `/safety/limiter_status` | `LimiterStatus` | best_effort, depth 1 | **20 Hz**（heartbeat 兼用） |
| **`/safety/localization_health`** | **`LocalizationHealth`** | **reliable, depth 1** | **2 Hz（発行者は `localization_health`。WP-SAFE-05。比較周期 `jump_window_ms` に連動。止まったこと自体が異常の合図）** |
| **`/speaker/cue`** | **`std_msgs/String`（JSON。`cue`（`none`/`drive`/`blocked`/`warning`）／`enabled`／`volume`（0〜100）／`test`（試し鳴らし要求）／`rpi_ok`（再生側の応答）／`boot`（bool。起動完了＝`/system/state` の INIT から最初の IDLE の瞬間から 10 秒の間 true。ラズパイは立ち上がりで 1 回だけ `boot.wav` を鳴らす。#35。cue の種類は増やさない）／`slowing`（bool。障害物で減速している間 true。`LimiterStatus.slowing` に保ち〈true 0.3 秒・false 1.0 秒・途絶 1 秒で false〉を持たせた値で、`cue` が `drive`・`manual` のときだけ。ラズパイは `drive_slow.wav`・`manual_slow.wav` を鳴らし、無ければ普通の曲。cue の種類は増やさない。#50）。ラズパイには `th_system_msgs` が無いので `String` の JSON）** | **transient_local, depth 1, reliable** | **2 Hz（発行者は `speaker_announcer`。Spec-safety §11。購読者はラズパイの再生と WebUI）** |
| **`/speaker/status`** | **`std_msgs/String`（JSON。`cue`（再生中）／`volume`／`error`）** | **transient_local, depth 1, reliable** | **1 Hz（発行者はラズパイの再生。購読者は `speaker_announcer`（応答の有無）と WebUI）** |
| `/safety/link_quality` | `LinkQuality` | best_effort | 1 Hz |
| **`/safety/firmware_flags`** | `std_msgs/UInt8` | **transient_local, depth 1** | 変化時＋接続時（[hardware](DetailedDesign-hardware.md) §3.1） |
| **`/esp32/bridge_blocked`** | **`std_msgs/String`（JSON。`{"blocked": bool, "owner": string|null}`）** | **transient_local, depth 1, reliable** | **変化時。発行者は `esp32_bridge`。**中継（ラズパイ）が「別の PC が制御中」で 409 拒否したとき、制御中の PC のアドレスとともに「別の PC が制御中」を出す（Spec-safety.md §6.4。2026-11-19）。接続が通ったら `blocked: false` を出す。ESP32 切断と区別する |
| **`/esp32/cmd_alive`** | `std_msgs/Bool` | reliable, depth 10 | ESP32 の `ESTOP_HW` フレームごと（10 Hz）。**ESP32 自身が「速度指令を受け取れている」と報告した値**（flags bit1。bit2 が立つファームのときだけ出す）。発行者は `esp32_bridge`、購読者は `connectivity_checker`（疎通確認の「速度指令の折り返し」。2026-10-04） |
| **`/esp32/battery`** | `sensor_msgs/BatteryState` | reliable, depth 1 | **1 Hz**（[hardware](DetailedDesign-hardware.md) §3.3） |


**腕・昇降機の音の口（ROS の外。Spec-safety §11・F-68。2026-12-10）**: ラズパイの再生（`rpi_speaker_play.py`）が **UDP 8767**（`br0` の 192.168.5.1）で受ける。

| 向き | 中身（UTF-8 の JSON 1 つを 1 データグラム） | 周期・止め方 |
| --- | --- | --- |
| 送り手 → ラズパイ | `{"src": "arm", "on": true, "seq": 12}`（`src` は `arm` か `lift`） | 鳴らす間は 5 Hz 以上で `on:true` を送り続ける。やめるときは `on:false` を 1 回以上。**最後の `on:true` から 0.5 秒届かなければ止める** |
| ラズパイ → 送り手 | `{"src": 同上, "seq": 受けた seq, "playing": bool, "cue": いま鳴らしている音, "reason": 理由}`（理由は `""`・`muted`・`preempted`・`no_audio`） | 受けるたびに送り元のアドレス・ポートへ返す。`muted`＝S-50 で切られている、`preempted`＝優先の高い音を鳴らしている、`no_audio`＝再生できない |

音は `arm`（`arm.wav`）と `lift`（`lift.wav`）。`/speaker/status` の `cue` にも出す。S-50 の音量・入切は `/speaker/cue` で最後に受けた値を使う（未受信なら入・既定音量）。

### 6.3 知覚

| トピック | 型 | 備考 |
| --- | --- | --- |
| `/scan` | `sensor_msgs/LaserScan` | RaspberryPi4 から。**`obstacle_limiter` はこちらを使う**（§理由は [DetailedDesign-safety.md](DetailedDesign-safety.md) §4.3） |
| `/scan_filtered` | `sensor_msgs/LaserScan` | 死角マスク済み。costmap・人物追跡用（SLAM は `/scan_slam`。8-g P11） |
| `/scan_slam` | `sensor_msgs/LaserScan` | 地図作り専用（`slam_toolbox` の入力）。死角マスク済みで、**自律測定（AUTO_MEASURE）の間だけ**跳ね返りの無い光線（inf・NaN・`range_max` 超え。死角を除く）を `no_return_free_range_m` に置き換えたもの。発行者は `lidar_filter`（8-g P11。DetailedDesign-measure §6.9） |
| `/person/targets` | `PersonTargets` | 候補一覧＋選択中を 1 本に |
| **`/follow/trail`** | `nav_msgs/Path`（`odom`） | 追従で人の通った軌跡のうち機体の添字から先。発行者 `follow_runner`。reliable, depth 1, 5 Hz（DetailedDesign-transit §1.4.2。2026-12-18） |
| **`/follow/path`** | `nav_msgs/Path`（`base_link`） | 追従で機体がたどる経路（帯の中でずらした道を含む）。発行者 `follow_runner`。レーダーの描画用。reliable, depth 1, 5 Hz（同上） |
| **`/follow/hold`** | `FollowHold` | 追従が止まった理由と、止めている物の点。発行者 `follow_runner` だけ。reliable, depth 1（latched にしない）。`CONFIRM`／`RUN` の役の間 5 Hz、理由が変わったら待たずに出し、役から外れたら `reason=""` を 1 回出して黙る（DetailedDesign-transit §1.4.2） |
| **`/depth_camera/brake`** | `std_msgs/String`（JSON） | カメラだけが見つけた障害物の警告。発行者 `depth_brake` だけ。reliable。変わったときと 0.5 秒ごと。カメラが一度も見えなければ出さない（[depthcamera](DetailedDesign-depthcamera.md) §7.2） |
| **`/depth_map/status`** | `std_msgs/String`（JSON） | 障害物の 3D 地図の状態。発行者 `depth_map` だけ。transient_local・毎秒 1 回。画面は `colored`（色の付いた床のマスの数）だけを使う（[depthcamera](DetailedDesign-depthcamera.md) §5.4・§9.2） |
| **`/depth_map/picture`** | `MapPicture` | 真上から見たカメラの色の絵（RGBA の PNG）。発行者 `depth_map` だけ。transient_local（[depthcamera](DetailedDesign-depthcamera.md) §9.2） |
| **`/depth_map/voxels`** | `MapVoxels` | 3D 地図の記録した全部のマス（画面の「3D で見る」用。DC-10）。発行者 `depth_map`。transient_local。受け手がいる間だけ、変われば 3 秒ごと・変わらなくても 10 秒ごと |
| **`/robot/height`** | `std_msgs/Float32` | 機体の高さ [m]（障害物とみなす高さの上限。F-74）。発行者 `depth_map` だけ。transient_local・変わったときだけ。`depth_obstacles`・`depth_brake` が従う（[depthcamera](DetailedDesign-depthcamera.md) §10） |
| `/esp32/wheel_feedback` ／ `/esp32/wheel_cmd_speed` ／ `/esp32/imu_data` ／ `/esp32/imu_calib_status` | 既存のまま | |
| `/odom` ／ `/odometry/filtered` ／ `/tf` ／ `/map` ／ `/plan` | 既存のまま | |

### 6.4 機能別

| トピック | 型 |
| --- | --- |
| トピック | 型 | QoS |
| --- | --- | --- |
| `/route/status` | `RouteStatus` | reliable, depth 1, 2 Hz |
| `/route/preview` | `nav_msgs/Path`（`odom` フレーム） | reliable, depth 1, 2 Hz（記録中／再生中の経路点列。WebUI の経路プレビュー描画用。`demo-teach-replay` で新設） |
| **`/route/catalog`** | `RouteList` | **transient_local**, depth 1（サービス `/route/list` と同内容） |
| `/map_session/status` | `MapSessionStatus` | transient_local, depth 1 |
| **`/route/trash`** | `RouteList`（戻せる経路。新しく消した順。空になったことも配る。D158） | **transient_local**, depth 1 |
| **`/map_session/venue_map`** | `VenueMapInfo`（`slam_control` が発行。変わったときだけ。D159） | **transient_local**, depth 1 |
| **`/venue/map_view_rotation`** | **`std_msgs/Float32`（会場地図の表示の向き。度。WebUI→`slam_control`）** | **transient_local, depth 1, reliable（発行者は WebUI（S-20 の「回す」）。受信した向きを会場地図の付帯ファイル `map.view_rotation_deg` へ保存し、`MapSessionStatus.view_rotation_deg` で画面へ戻す。D118）** |
| **`/map_live`** | **`nav_msgs/OccupancyGrid`** | **transient_local, depth 1, reliable（`slam_toolbox` の出力。bringup が `/map` から remap する。購読するのは `map_freezer` だけ。Spec-onsite §4.0.2）** |
| **`/map`** | **`nav_msgs/OccupancyGrid`** | **transient_local, depth 1, reliable（発行者は `map_freezer`。地図更新 ON・PREP・教示・地図を開く前は `/map_live` をそのまま通し、地図を開いて地図更新 OFF の間は取っておいた写しを出し続ける（再配信 5 秒）。購読者 `map_downsampler`・`onsite_map_downsampler`・`pin_registrar`・Nav2 global_costmap の static layer・WebUI は付け替えない）** |
| **`/map_session/freeze_anchor`** | **`std_msgs/String`（JSON `{boot, seq, event}`。`event` は `opening`/`opened`/`saving`/`saved`/`save_failed`/`unloaded`）** | **transient_local, depth 20, reliable（発行者は `slam_control`。`opening`＝deserialize の直前、`opened`＝成功直後、`saving`＝保存の直前、`saved`＝保存と凍結の成功直後、`unloaded`＝地図作成開始・リセット・破棄・再起動検知・読み直し失敗。`map_freezer` が写しを取る契機に使う。`/map_session/status` は VENUE スロットだけなので経路地図を含められず、別に設けた）** |
| **`/slam_control/open_stage`** | **`std_msgs/String`** | **transient_local, depth 1, reliable（変化時。発行者は `slam_control`。地図を開く段: `restarting`=推定器の再起動中、`loading`=`deserialize_map` 呼び出し中、空文字=何もしていない。#81）** |
| **`/slam_control/estimator_restarting`** | **`std_msgs/Bool`** | **transient_local, depth 1, reliable（変化時＋起動時。発行者は `slam_control`。計画的な推定器の再起動中だけ `true`。O-e3）** |
| **`/slam_control/estimator_crashes`** | **`std_msgs/UInt32`** | **transient_local, depth 1, reliable（起動時の 0 と、増えるたび。発行者は `slam_control`。起動してから推定のプロセス〈`map_and_localization_slam_toolbox_node`〉が計画なしに居なくなった回数。`localization_health` が受け、増えたら `reason=restarted`。Spec-safety.md §3.5.0 の D）** |
| **`/replay_runner/localizing`** | **`std_msgs/Bool`** | **transient_local, depth 1, reliable（変化時＋探索開始時。発行者は `replay_runner`。全域ローカライズの探索（初期／widen／global）の最中だけ `true`。`localization_health` が受けて A・C・B′ を保留し `reason=global_localizing` で出す。上限は `localization_restart_max_ms` を流用。W-01 P5）** |
| `/onsite/pins` | `PinList` | transient_local, depth 1 |
| **`/onsite/panel_progress`** | **`PanelProgress`** | **transient_local, depth 1, reliable（変化時。発行者は `pin_registrar`。記録は `venue/panel_progress.yaml`。D126・D127）** |
| `/onsite/wait_clear` | `WaitClearStatus` | reliable, depth 1, 5 Hz |
| `/opcheck/status` | `CheckStatus` | reliable, depth 5 |
| **`/opcheck/auto_status`** | **`std_msgs/String`（JSON。`overall`（`OK`/`WARN`/`NG`/`CHECKING`）／`suppressed`（開発モードの `opcheck` で警告を消しているか）／`items`（`ESTOP`/`IMU`/`LIDAR` の `result`・`reason`）。判定そのものは止めない）** | **transient_local, depth 1, reliable。1 Hz（発行者は `opcheck_auto`）** |
| **`/opcheck/motor_hold`** | **`std_msgs/String`**（`NONE` / `FORWARD` / `BACK` / `LEFT` / `RIGHT`） | **reliable, depth 1。画面（S-30 のホールドボタン）→ `opcheck_runner`。押している間 100 ms 周期で送り続け、離したら `NONE`。`opcheck_deadman_timeout_s`（0.5 s）途絶で停止（デッドマン）。モーター確認（`MOTOR` 項目の実行中）以外では無視する。2026-09-25 追加（実装から写した）** |
| `/calib/status` | `CalibStatus` | reliable, depth 5 |
| `/leash/status` ／ `/line/status` | 各 status | reliable, depth 1 |
| **`/ui/jog_lease`** | `std_msgs/String`（`client_id`） | **best_effort**, depth 1, 5 Hz 以上 |
| **`/ui/manual_panel`** | `std_msgs/String`（`client_id`。閉じるときは空文字を 1 回） | **best_effort**, depth 1, **W-6 を開いている間 5 Hz**（A-15。**ジョグのリースとは別**: リースは自律の一時停止を起こすので、開いただけでは送らない。受信は `state_manager` が自動ブレーキの切替の許可にだけ使う） |
| **`/measure/status`** | `MeasureStatus` | **reliable, transient_local, depth 1。10 Hz ＋ 変化時。モードに関係なく出す**（[measure](DetailedDesign-measure.md) §3.3） |
| **`/measure/result`** | `MeasureResult` | reliable, depth 20。結果が出るたび（[measure](DetailedDesign-measure.md) §3.2） |
| **`/measure/heartbeat`** | `MeasureHeartbeat` | reliable, depth 1。**5 Hz（発行者は測定機能の機能側）**（[measure](DetailedDesign-measure.md) §3.4） |
| **`/measure/command_state`** | `std_msgs/String`（JSON） | **内部。`state_manager` → `measure_link`。**reliable, transient_local, depth 1。変わったとき（[measure](DetailedDesign-measure.md) §6.1。2026-11-23） |
| **`/measure/corner_status`** | `std_msgs/String`（JSON `{"clear": bool, "reason": str}`） | **内部。`measure_clearance` → `state_manager`。**5 Hz。1 秒届かなければ `clear=false` とみなす（[measure](DetailedDesign-measure.md) §6.2 P5b）。8-g P3（§6.4）では JSON に `free_forward_m`・`free_backward_m`（並進の「進む先」の空き距離。死角・古いスキャン・TF 無しは 0）を足す |

> **`/route/list` はサービス名。**トピック側は **`/route/catalog`** に改名した（名前の衝突を解いた）。

### 6.5 §6.1・§6.3 の QoS

| トピック | QoS |
| --- | --- |
| `/cmd_vel_manual` ／ `/cmd_vel_behavior` ／ `/cmd_vel_nav` ／ `/cmd_vel_muxed` ／ `/cmd_vel` | **reliable, depth 1**（twist_mux の既定に合わせる） |
| `/person/targets` | reliable, depth 1 |
| `/scan` ／ `/scan_filtered` | **SensorDataQoS**（best_effort） |
| `/scan_slam` | **reliable, depth 10**（`lidar_filter` の既定発行に合わせる。`/scan_filtered` と同じ） |
| `/map` | transient_local, depth 1 |

---

## 7. パラメータ

**数値は `th_params/config/registry.yaml` にしか書かない**（`DD-6` ／ [DetailedDesign-params.md](DetailedDesign-params.md)）。
ここでは**名前と分類だけ**を固定する。

### 7.1 速度

| 名前 | 単位 | 分類 | 適用先 |
| --- | --- | --- | --- |
| `v_max` | m/s | (b) | ゾーン `OUT` |
| `v_slow` | m/s | (b) | ゾーン `IN` |
| `v_reverse` | m/s | (b) | 後退（全モード共通の上限） |
| `v_jog_panel` | m/s | (b) | `AT_PANEL` のジョグ |
| `v_check` | m/s | (b) | `OPCHECK` のモーター確認 |
| `v_calib` | m/s | (b) | `CALIB` の自律走行・旋回 |
| `w_max` | rad/s | (b) | 角速度上限 |
| **`v_jog_max`** | m/s | (b) | **手動ジョグの前進上限**。`jog_gate` が `/cmd_vel_manual_raw` の比率に掛ける（W-07） |
| **`w_jog_max`** | rad/s | (b) | **手動ジョグの旋回上限**。`jog_gate` が `/cmd_vel_manual_raw` の比率に掛ける（W-07） |
| **`w_align_max`** | rad/s | (b) | **`d_floor` を割っている間の角速度上限**（safety L3。2026-11-10 に 0.45） |
| **`follow_cruise_mps`** | m/s | (b) | **追従の巡航速度**（実効は `min(follow_cruise_mps, v_max)`。WP-TRANSIT-03。暫定値・実機未確認） |
| **`follow_yaw_rate_rps`** | rad/s | (b) | **追従の旋回上限**（実効は `min(follow_yaw_rate_rps, w_max)`。WP-TRANSIT-03。暫定値・実機未確認） |
| **`turn_in_place_w_min_rps`** | rad/s | (b) | **その場旋回の速さの下限**（向き合わせ・校正。2026-11-10。`venue_navigator`／`calib_runner` が同じ値を使う） |
| **`calib_rotation_w_rps`** | rad/s | (b) | **校正 `ROTATION` の旋回の速さ（一定）**。終わりぎわも `turn_in_place_w_min_rps` を下回らない |
| `speed_preset_low` ／ `_mid` ／ `_high` | 比率 | given | UI プリセット。**上限に対する割合**。`consumers: [web_ui]` |
| `auto_brake_default_outdoor` ／ `auto_brake_default_indoor` | on/off | given | S-50 で変える自動ブレーキの既定（場外の手動系／場内）。`consumers: [state_manager]`。Spec-safety §2.1 |
| `camera_ui_url` | URL（文字列） | given | S-21 の「カメラ」ボタンが別タブで開く先（カメラ機能 hve-system の画面）。`consumers: [web_ui]`。S-50 で変えられる（http/https のみ）。Spec-onsite §7.2 / Spec-webui §3.15 |
| `measure_ui_port` | ポート番号 | given | S-60 の「測定機能の画面へ」が同じタブで移る先のポート（ホストは画面を開いているもの）。初期値 8091（fk `fk_web_port`）。`consumers: [web_ui]`。S-50 では変えない。[measure](DetailedDesign-measure.md) §6.2 |
| `drivetrain_ceiling_mps` | m/s | (b) | 出力上限 ÷ フィードフォワード係数 |
| **`v_max_headroom_ratio`** | — | given | `v_max` を天井の何割にするか（補正の余地を残す） |
| **`venue_clearance_m`** ／ **`blind_clearance_m`** ／ **`panel_clearance_m`** | m | (a)／方針値 | `v_slow`・`v_reverse` ／ `v_jog_panel` の逆算元（`blind_clearance_m` は現構成では未使用。2026-10-09） |

### 7.2 距離

| 名前 | 単位 | 分類 |
| --- | --- | --- |
| `brake_accel_mps2` | m/s² | **(c) 最優先の実測項目** |
| `brake_delay_s` | s | (b) |
| `obstacle_stop_distance_m` | m | (b) 導出（挙動ノード側 `d_behavior`） |
| `obstacle_floor_distance_m` | m | (b) 導出（リミッタ側 `d_floor`。**必ず `< obstacle_stop_distance_m`**） |
| `follow_stop_distance_m` | m | (b) 導出 |
| `clear_distance_m` | m | (b) |
| `two_point_spacing_m` ／ `two_point_min_spacing_m` | m | (b) |
| `intrusion_budget_m` | m | **(a)／方針値。**通信断で進んでよい距離の上限。**逆算元ではなく人が決める。**2026-08-24 決定: 0.50 m（`DetailedDesign-open.md` §4.1 `N-2` 解決） |
| `safety_margin_m` ／ `floor_margin_m` ／ `person_margin_m` | m | (b)。§7.5 |
| `hysteresis_ratio` ／ `hysteresis_band_m` | — / m | (b) |
| `body_width_m` ／ `body_length_m` ／ **`body_half_length_m`** | m | given（機体外形） |
| **`clear_margin_m`** | m | (b) | 退避待ちゲートの余裕 |
| `corridor_width_m` | m | **(a)**（`O-a4`） |
| `deviation_budget_m` | m | (b) 導出 |
| `nav_tolerance_m` ／ `nav_tolerance_deg` | m / deg | given（Nav2 の現行設定値） |
| `person_position_sigma_m` | m | **(c)**（`O-c3`） |
| `blocked_lookahead_m` | m | (b) |
| **`follow_lookahead_m`** | m | (b) | **軌跡に沿った先読み距離**（WP-TRANSIT-03。暫定値・実機未確認） |
| ~~`follow_decel_mps2`~~ | m/s² | (b) | **廃止**（2026-12-18。減速度は `follow_slow_from_front_m` と `follow_stop_from_front_m` の差から導く。DetailedDesign-transit §1.4） |
| **`follow_stop_from_front_m`** | m | (b) | **追従の停止距離（機体の前面から対象まで）**。1.0（2026-12-18 ユーザー決定）。中心どうしは `body_half_length_m` を足す。`follow_stop_distance_m` を下回らない（A2c） |
| **`follow_slow_from_front_m`** | m | (b) | **追従の減速を始める距離（機体の前面から対象まで）**。1.5（2026-12-18 ユーザー決定）。`follow_stop_from_front_m` より大きい |
| **`follow_band_margin_m`** | m | (b) | **帯の中で避けるときの中心の横ずれの上限（片側）**。0.1（2026-12-18 ユーザー決定。Spec-transit §0.3） |
| **`follow_avoid_clearance_m`** | m | (b) | **帯の中で避けるとき機体の形から空ける距離**。0.05（2026-12-18 ユーザー決定） |
| **`follow_band_step_m`** | m | (b) | **帯の中で避ける横ずれの候補の刻み・形を置く間隔**。0.02（暫定値） |
| **`follow_linear_accel_mps2`** | m/s² | (b) | **追従の前進ランプ**（WP-TRANSIT-03。暫定値・実機未確認） |
| **`follow_angular_accel_rps2`** | rad/s² | (b) | **追従の旋回ランプ**（WP-TRANSIT-03。暫定値・実機未確認） |
| **`follow_yaw_gain`** | 1/s | (b) | **方位差への角速度ゲイン**（WP-TRANSIT-03。暫定値・実機未確認） |
| **`follow_face_tolerance_rad`** | rad | (b) | **CONFIRM で対象を向いたとみなす許容角**（WP-TRANSIT-03。暫定値・実機未確認） |
| **`follow_resume_band_m`** | m | (b) | **近づいて止まったあと再開するまでの帯**（WP-TRANSIT-03。暫定値・実機未確認） |
| **`follow_trail_sample_interval_m`** | m | (b) | **対象の軌跡に点を足す最小間隔**（WP-TRANSIT-03。暫定値・実機未確認） |
| `align_tolerance_rad` | rad | (b) |
| `route_sample_interval_m` ／ `route_jump_m` | m | (b) |
| `replay_drift_m_per_100m` | m | **(c)**（`O-c4`） |
| **`link_gap_p99_ms`** | ms | **(c)**。実測済み（`measured`）。`value_by: [esp32, lidar]`（`WP-MEAS-04`。2026-08-21。`ui` は `ui_gap_p99_ms` へ分離） |
| **`ui_gap_p99_ms`** | ms | **(c)**。UI 受信ギャップの p99。2026-08-21 実測 4592.1ms だがスリープ／タイマー抑制の混入が疑われリンク品質として不採用。要再測定（`DetailedDesign-open.md` §4.1） |
| **`battery_endurance_min`** | 分 | **(c)**（`O-c7`。`WP-MEAS-05`） |
| **`battery_warn_v`** ／ **`battery_critical_v`** | V | given（[hardware](DetailedDesign-hardware.md) §3.3） |
| **`obstacle_cone_half_width_rad`** ／ **`obstacle_cone_half_width_reverse_rad`** | rad | (b)。**リミッタの判定コーン幅**（前方／後退で別値） |
| **`obstacle_min_points`** | count | (b)。障害物とみなすのに必要な点数。円錐内の n 番目に小さい距離を最近傍とする（WS-9P。ノイズ 1 点で止まらないため。Spec-safety.md §3.5.1・§3.5.2）|
| **`blind_angle_ranges`** | deg の平坦配列 | **(c)**。死角セクタ。**as-built は平坦配列 `[a0,a1, a2,a3, ...]`**（`lidar_filter._build_blind_ranges()` / `th_safety::flat_to_range_pairs()` が 2 個ずつ組にする。wp2 §5 の `list[[a0,a1]]` は設計時案）。2026-09-09 に上部構造（四隅の支柱）搭載後に実測し 4 セクタで `measured`（`registry.yaml` / `scripts/measure_blind_sectors.py`）。同日中に、支柱をかすめるグレージング角のビームが 90% persist 判定の境界で切り詰められ地図に点群が漏れる不具合を実機で発見し、各セクタを再実測して拡張（`MARGIN` 1.0→5.0deg・`NEAR_M` 既定 0.5→0.6m） |
| **`blind_calibrated`** | — | (b)。死角マスクが校正済みかどうかの明示フラグ。空配列と未校正を区別するために置く（`DetailedDesign-safety.md` §4.4） |
| **`normal_accel_mps2`** ／ **`normal_jerk_mps3`** ／ **`normal_angular_accel_rps2`** | m/s² / m/s³ / rad/s² | (b)。**`obstacle_limiter` が `/cmd_vel_muxed` の生値に掛ける通常時ランプ**（`DetailedDesign-safety.md` §7.1）。`normal_accel_mps2=0.4`、`normal_jerk_mps3=0.5` で前後速度は加速度・加加速度を制限した S 字にする。加加速度 0 以下なら直線ランプ。障害物ブレーキ・estop・fault_lock・stale 由来の停止はランプを経由せず即時。ESP32 ファーム側のランプとは別層。ジョグ解放後はWebUIが減速の尾の間リースとゼロ指令を継続する。角速度側は超信地旋回が遅くなるため `normal_angular_accel_rps2=0.0`（無制限）に撤去済み |
| `depth_min_height_m` ／ `depth_max_height_m` ／ `depth_max_range_m` ／ `depth_voxel_m` | m | (b) given（仮）。デプスカメラで障害物とみなす高さ・使う距離・マス（[depthcamera](DetailedDesign-depthcamera.md) §4） |
| `depth_map_max_height_m` | m | (b) given。3D 地図に記録する高さの上限。`depth_max_height_m`（機体の高さ）はこれを超えられない（同 §10） |
| `depth_tilt_fallback_deg` | deg | (b) given（仮）。床が見えないときに見込む傾き（同上） |
| `depth_map_rate_hz` ／ `depth_map_confirm_frames` ／ `depth_map_clear_frames` ／ `depth_map_clear_margin_m` | Hz・枚・枚・m | (b) given（仮）。障害物の 3D 地図に積む・覚える・消す条件（同 §5） |
| `depth_map_person_radius_m` | m | (b) given。**0（使わない。2026-12-25 ユーザー決定）**。人物検出の候補の周りを覚えない半径（同 §5.6） |
| `depth_stale_ms` | ms | (b) given（仮）。カメラの点がこれより古ければ、カメラでの判定をしない（同 §7） |
| `depth_lost_ms` | ms | (b) given（仮）。使えていたカメラの結果がこれだけ来なければ途絶とみなす（同 §8） |
| `depth_back_ms` | ms | (b) given（仮）。これだけ続けて来たら使えるとみなす（同 §8） |
| `depth_planning_enabled` | — | (b) given。3D 地図を経路計画に使うか。**既定 false**（同 §6） |

### 7.5 マージン 3 種の使い分け

| 名前 | 何に足すか | 分類 | なぜ分けるか |
| --- | --- | --- | --- |
| `safety_margin_m` | 挙動ノードの `obstacle_stop_distance_m` | (b) | 方式ごとの意味論を含む余裕 |
| **`floor_margin_m`** | リミッタの `obstacle_floor_distance_m` | (b) | **`safety_margin_m` より小さい。**A2 の成否を単独で決める |
| `person_margin_m` | `follow_stop_distance_m` | (b) | 人に対する余裕。障害物より大きく取る |

### 7.3 時間

| 名前 | 単位 | 分類 |
| --- | --- | --- |
| `tracker_lost_grace_ms` | ms | (c) |
| `auto_select_hold_s` | s | (b)。**`E-8`** の「数秒」 |
| `clear_hold_ms` ／ `clear_timeout_ms` | ms | (b) |
| `lidar_timeout_ms` ／ `esp32_timeout_ms` ／ `person_timeout_ms` | ms | (b) 導出 |
| **`person_startup_grace_ms`** | ms | (c) placeholder。**`tracker_enabled` の false→true エッジから `person` 判定を保留する猶予**（`safety_monitor`。DetailedDesign-safety.md §5.5.2） |
| **`person_report_only`** | — | given bool。true の間は `PERSON_TRACKER_LOST` が成立しても `FaultStatus`／`fault_lock` を出さず内部ログ＋カウンタのみ（`safety_monitor`。同 §5.5.5） |
| **`mux_liveness_grace_ms`** | ms | (b)。`MUX_DEAD` の生存確認（`twist_mux` が `/cmd_vel_muxed` の publisher から居なくなってこの時間で死とみなす。`safety_monitor`。`DetailedDesign-safety.md` §5.6） |
| **`measure_link_timeout_ms`** | ms | (b)。`/measure/heartbeat` の途絶とみなすまでの時間（[measure](DetailedDesign-measure.md) §3.4・§6.1。Spec-params §2 の「測定機能との通信が途絶えたとみなすまでの時間」）。初期値 1000（2026-11-23） |
| **`arm_clearance_scan_max_age_ms`** | ms | (b)。腕が振れる範囲の確認で、これより古いスキャンなら `UNKNOWN`（[measure](DetailedDesign-measure.md) §3.5）。**角が描く円の確認（`measure_clearance`。P5b）も同じ値で、古ければ `clear=false`**（2026-11-23）。2026-11-04（案） |
| **`arm_clearance_blind_near_m`** | m | (b)。腕が振れる範囲の確認で、`laser_link` の中心からこれ以内の部分の死角は判定から除く（8-g P4。§6.5。2026-11-23 ユーザー決定）。`consumers: [params_audit, measure_clearance]` |
| **`corner_clear_radius_m`** | m | (b)。発進・旋回の前の確認（角の円。`/measure/corner_status`）の半径。機体の中心から 0.689 m（外接 0.389 m ＋ 0.3 m。8-g P7。[measure](DetailedDesign-measure.md) §6.8。2026-11-25 ユーザー決定・fk 申し送り 25）。`consumers: [params_audit, measure_clearance]` |
| **`corner_inner_radius_m`** | m | (b)。二段の円の内側（角の円の確認。`/measure/corner_status` の `inner_clear`）の半径。機体の中心から 0.589 m（角が描く円 0.389 m ＋ 0.2 m。8-g P8。[measure](DetailedDesign-measure.md) §6.9。2026-12-02 ユーザー決定・fk 申し送り 28）。`consumers: [params_audit, measure_clearance]` |
| **`no_return_free_enabled`** | — | given bool。`/scan_slam` で跳ね返りの無い光線を空きとして書くか（8-g P11。§6.9）。`consumers: [params_audit, lidar_filter]` |
| **`no_return_free_range_m`** | m | (b)。`/scan_slam` で跳ね返りの無い光線を置き換える値。`slam_toolbox` の `max_laser_range`（実機 12.0・sim 10.0）より長い値で、端点を塞がりにせず空きだけを書かせる（8-g P11。§6.9）。`consumers: [params_audit, lidar_filter]` |
| **`adjust_timeout_ms`** | ms | (b)。`ADJUST` に入ってからこれで締め切る（8-g P3。§6.4。`state_manager` がタイマで `sys.adjust_timeout` を流す）。3000 以上 | 
| **`teach_save_timeout_ms`** | ms | (b)。教示の保存（`SAVING`／`SAVING_EXIT`）をこれで締め切る（`state_manager` がタイマで `sys.teach_save_timeout` を流す）。地図の保存の待ち（接続 1 秒＋応答 30 秒）より十分長くする。`consumers: [state_manager]` |
| **`adjust_translate_v_mps`** | m/s | (b)。`ADJUST` の前後並進の速さ（8-g P3。§6.4。新規 registry 値）。`consumers: [measure_adjuster]` | 
| **`adjust_translate_tolerance_m`** | m | (b)。`ADJUST` の前後並進の許容差（8-g P3。§6.4。新規 registry 値）。`consumers: [measure_adjuster]` |
| **`adjust_turn_tolerance_rad`** | rad | (b)。`ADJUST` の旋回の終わりの許容差（2026-12-09。§6.4。新規 registry 値。試験場内の向き合わせ `align_tolerance_rad` とは別）。`consumers: [measure_adjuster]` |
| **`adjust_turn_lead_s`** | s | (b)。`ADJUST` の旋回を odom の遅れの分だけ早く止める先読み（TH-AM-03。2026-12-09。§6.4。新規 registry 値。暫定 0.14）。`consumers: [measure_adjuster]` |
| **`adjust_turn_settle_ms`** | ms | (b)。`ADJUST` の旋回を止めてから指令 0 のまま確かめるまでの待ち（TH-AM-03。§6.4。新規 registry 値。暫定 300）。`consumers: [measure_adjuster]` |
| **`adjust_turn_correct_max`** | - | (b)。`ADJUST` の旋回の確かめで残りが許容差の外のとき同じ指示の中で回し直す回数の上限（TH-AM-03。§6.4。新規 registry 値。暫定 3）。`consumers: [measure_adjuster]` |
| **`mux_report_only`** | — | given bool。true の間は `MUX_DEAD` が成立しても `FaultStatus`／`fault_lock` を出さず内部ログ＋カウンタのみ（`safety_monitor`。同 §5.6） |
| **`controller_conflict_hold_ms`** | ms | (b)。`CONTROLLER_CONFLICT` の保持時間（`/cmd_vel` の publisher が 2 つ以上、または制御系ノードが同名で 2 つ以上いる状態がこの時間続いたら成立。DDS が落ちたノードの残骸を数秒見せ続けることがあるため、その見え方より長くする。`safety_monitor`。Spec-safety §6.4） |
| **`controller_conflict_report_only`** | — | given bool。true の間は `CONTROLLER_CONFLICT` が成立しても `FaultStatus`／`fault_lock` を出さず内部ログ＋カウンタのみ（`safety_monitor`。`mux_report_only` と同じ形） |
| **`muxed_stale_ms`** | ms | (b)。**リミッタ**が `/cmd_vel_muxed` の途絶を判定する |
| **`cmd_vel_stale_ms`** | ms | (b)。**`esp32_bridge`** が `/cmd_vel` の途絶を判定する（`< esp32_watchdog_ms`） |
| **`scan_stale_ms`** | ms | (b)。**リミッタ**が `/scan` の途絶を判定する。超えたら `action = STOP` |
| `jog_lease_ms` | ms | (b)。**`≥ manual_joy_timeout`** |
| **`manual_joy_timeout`** | s | given。**`twist_mux.yaml` の `manual_joy.timeout` と同一の値。registry から生成する** |
| **`estop_ui_lease_ms`** | ms | (b)。UI 非常停止の押下継続を判定する |
| `screen_stale_ms` | ms | (b) |
| **`state_stale_ms`** | ms | (b)。リミッタ／`jog_gate` が `/system/state` の途絶を判定する |
| **`lock_stale_ms`** | ms | (b)。`/safety/estop` `/safety/fault_lock` の途絶をロック扱いにする閾値（現行 0.5 s） |
| **`estop_ui_repeat_hz`** | Hz | given。UI 非常停止の押下継続の送信頻度 |
| **`limiter_dead_ms`** | ms | (b)。`/safety/limiter_status` の途絶（20 Hz の 5 周期） |
| **`localization_stale_ms`** | ms | (b)。**`localization_health` が `map→odom` の凍結（A）を判定する**。超えたら `ok=false`／`reason=stale` |
| **`localization_topic_timeout_ms`** | ms | (b)。**`safety_monitor` が `/safety/localization_health` の途絶を判定する**（1 Hz の 5 周期） |
| **`localization_warmup_ms`** | ms | (b)。**`localization_health` の起動猶予**。起動直後は推定ノードの discovery・初回 `map→odom` に時間がかかるため、この間は `ok=true` で出す。起動失敗（C）は猶予後に `node_down` で捕まえる |
| **`localization_expected_nodes`** | string[] | given。**自己位置推定のノード名**（`slam_toolbox`／`amcl`）。いずれも居なければ C（`node_down`） |
| **`jump_window_ms`** | ms | (b)。**B′ の比較周期。`localization_health` の publish 周期と同一**（比較は tick ごとに行う） |
| **`jump_translation_m`** | m | (b)。**B′ の並進許容**。比較周期のあいだの `map→odom` 移動がこれを超えたら `jump` |
| **`jump_rotation_rad`** | rad | (b)。**B′ の回転許容**（同上） |
| **`localization_restart_max_ms`** | ms | (b)。**計画的な再起動の上限。`slam_control` が示す再起動中がこれを超えたら故障（`restart_timeout`）。最長の立て直し 45 秒（`RESPAWN_WAIT_SEC`）の 2 倍。出発点。実機で詰める**（Spec-safety.md §3.5.0。O-e3） |
| **`localization_post_restart_grace_ms`** | ms | (b)。**再起動が終わってから最初の補正が届くまでの猶予。この間 A・C を保留する。出発点。実機で詰める**（Spec-safety.md §3.5.0。O-e3） |
| **`localization_unplanned_restart_hold_ms`** | ms | (b)。**推定が計画なしに落ちて起き直ったあと、`ok=false`／`reason=restarted` を出し続ける長さ**（Spec-safety.md §3.5.0 の D） |
| **`fault_outcome_window_ms`** | ms | (b)。**`fault_recorder`** が PAUSE／ESTOP への遷移をフォルトの結果とみなす窓 |
| **`fault_log_max_bytes`** | bytes | (b)。**`fault_recorder`** の履歴ファイルの上限。超えたら `.1` へ退避 |
| **`mux_dead_ms`** | ms | (b)。`MUX_DEAD` の判定（[wp2](DetailedDesign-wp2.md) `WP-SAFE-01` §4.1） |
| **`runaway_hold_ms`** | ms | (b)。`DRIVE_RUNAWAY` の保持時間 |
| **`runaway_feedback_stale_ms`** | ms | (b)。`DRIVE_RUNAWAY` の実測の鮮度しきい値。新鮮なときだけ判定し、古いあいだは凍結する（Spec-safety.md §3.5.3。W-06 の②） |
| **`critical_fault_hold_ms`** | ms | (b)。`LIMITER_DEAD` / `MUX_DEAD` / `STATE_INCONSISTENT` / **`LOCALIZATION_LOST`** の保持時間。監視ループ 1 周期の遅れで生じる単発の誤検知を消す（WS-9O。Spec-safety.md §3.5.1・§3.5.2）|
| **`link_quality_window_sec`** | s | given。分位点を取る窓（`WP-SAFE-00`） |
| **`behavior_cmd_timeout_s`** ／ **`nav_cmd_timeout_s`** | s | given。`twist_mux.yaml` の生成元（現行 0.5 s） |
| **`wheel_radius_scale`** | — | measured（校正の出力） |
| **`wheel_radius_scale_max_dev`** | — | given。A10 の閾値 |
| **`runaway_ratio`** ／ **`runaway_zero_threshold`** | — / m/s | (b)。`DRIVE_RUNAWAY` の乖離判定 |
| **`link_quality_regression_ratio`** | — | given。カメラ接続後の `/scan` p99 悪化の許容比（[hardware](DetailedDesign-hardware.md) §2.1） |
| `ui_active_window_s` | s | (b)。`Spec-safety.md` §6.2 の「使用中」（**旧 `tablet_active_window_s` から改名**） |
| `esp32_alive_timeout_ms` | ms | (b)。**起動時の疎通判定にだけ使う**（運用中は `esp32_timeout_ms`） |
| **`enabled_targets`** | string[] | given。`safety_monitor` の監視対象（**段階ごとに launch から渡す**。`O-7`） |
| **`scan_expected_points`** | — | given。起動時の疎通判定（`WP-STATE-03`） |
| **`required_nodes`** | string[] | given。同上 |
| **`esp32_watchdog_ms`** | ms | given。`esp32/src/config.h` の写し |
| **`esp32_ws_host`** | — | given。`esp32_bridge`（クライアント）の接続先＝ラズパイの `br0`。2026-11-19 に向きを逆にした（`Spec.md` §6.1・`Spec-safety.md` §6.4） |
| **`esp32_ws_port`** | — | given。ラズパイの `pi_serial_relay`（サーバー）の WebSocket 待ち受けポート。`esp32_bridge` はここへ接続しに行く。**旧記述の「実値は機体側の `esp32/src/wifi_credentials.h`」は廃止**（2026-09-05 に ESP32 の無線を廃止し、ポートは PC 側 `params.yaml` と中継の `--ws-port` の 2 つで揃える） |
| **`esp32_relay_idle_timeout_ms`** | ms | given。ラズパイの中継が制御 PC からの無通信で経路を手放すまでの時間（`Spec-safety.md` §6.4。2026-11-19） |
| **`link_wait_timeout_ms`** | ms | (b)。`sys.link_timeout` の契機 |
| `restart_max_count` ／ `restart_wait_ms` | — / ms | (c)。**`O-d4`。マニュアル側で決める**ので registry.yaml に placeholder として置く（`WP-STATE-03`） |
| `blocked_hold_ms` ／ `unblocked_hold_ms` | ms | (b) |
| **`follow_target_stale_ms`** | ms | (b) | **有効な対象データの途絶判定**（WP-TRANSIT-03。暫定値・実機未確認）。`person_tracker_bridge` が位置で選ぶときの候補の一覧の古さにも使う |
| **`follow_record_stale_ms`** | ms | (b) | **`/route/status` の途絶判定**（WP-TRANSIT-04。教示（追従）の REC で、最後の受信からこの時間以内かつ `points ≥ 1` のときだけ前進する。暫定値・実機未確認） |
| **`follow_control_period_ms`** | ms | (b) | **`follow_runner` の制御周期（20 Hz）**（WP-TRANSIT-03。暫定値・実機未確認） |
| `route_gap_timeout_ms` | ms | (b) |
| `calib_linear_distance_m` | m | (b)。校正 LINEAR の指定距離（SG-B21） |
| `calib_rotation_deg` | deg | (b)。校正 ROTATION の指定角度（SG-B21） |
| `calib_run_timeout_ms` | ms | (b)。校正の自律走行のタイムアウト（SG-B21） |
| `calib_blind_verify_frames` | 個 | (b)。校正 BLIND 検証で集める `/scan` フレーム数（SG-B21） |
| `calib_blind_verify_timeout_ms` | ms | (b)。校正 BLIND 検証で待つ上限（SG-B21） |
| `calib_state_stale_ms` | ms | (b)。校正の `/system/state` 途絶判定。`state_stale_ms`（リミッタ用）とは別物（SG-B21） |
| `calib_odom_stale_ms` | ms | (b)。校正の `/odom` 途絶判定（SG-B21） |
| `sample_period_ms` | ms | (b)。教示の記録周期（`route_recorder`。W-03） |
| `sample_min_dist_m` | m | (b)。教示の記録間隔（距離。W-03） |
| `sample_min_yaw_rad` | rad | (b)。教示の記録間隔（角度。W-03） |
| **`teach_stop_tail_max_ms`** | ms | (b)。教示（手動）で `REC` を抜けてから点を足し続ける区間の上限（`SM-3.1.2-165`。止まらない・実測が届かないとき）。`consumers: [route_recorder]` |
| **`teach_stop_settle_ms`** | ms | (b)。`/odom` の実測が止まりのままこの時間続いたら区間を終える |
| **`teach_stop_linear_mps`** ／ **`teach_stop_angular_rps`** | m/s ／ rad/s | (b)。これ未満を止まりとみなす |
| `status_period_ms` | ms | (b)。`route_recorder` / `replay_runner` の状態配信周期（W-03） |
| `autosave_period_ms` | ms | (b)。教示の自動保存間隔（W-03） |
| `preview_max_points` | — | (b)。教示プレビューの最大点数（W-03） |
| `pose_period_ms` | ms | (b)。`route_recorder` / `replay_runner` の pose 配信周期（W-03） |
| `odom_stale_ms` | ms | (b)。自己位置源の鮮度判定（`route_recorder` / `replay_runner` で同名・同値。W-03） |
| `control_period_ms` | ms | (b)。再生の制御周期（`replay_runner`。W-03） |
| `preview_heartbeat_ms` | ms | (b)。再生プレビューの配信間隔（W-03） |
| `lookahead_m` | m | (b)。再生の先読み距離（速度スケール最大端。W-03） |
| `cruise_speed_mps` | m/s | (b)。再生の巡航速度（速度スケール最大端。W-03） |
| `max_yaw_rate_rps` | rad/s | (b)。再生の最高旋回速度（W-03） |
| `replay_cruise_min_mps` | m/s | (b)。再生の巡航速度（速度スケール最小端。W-03） |
| `replay_yaw_min_rps` | rad/s | (b)。再生の旋回速度（速度スケール最小端。W-03） |
| `replay_lookahead_min_m` | m | (b)。再生の先読み距離（速度スケール最小端。W-03） |
| `replay_speed_default_ratio` | — | (b)。再生の速度スケール既定比率（W-03） |
| `arrive_dist_m` | m | (b)。再生の到着判定距離（W-03） |
| `yaw_tol_rad` | rad | (b)。再生の到着許容角度（W-03） |
| `linear_accel_mps2` | m/s2 | (b)。再生の加速度上限（W-03） |
| `angular_accel_rps2` | rad/s2 | (b)。再生の旋回加速度上限（W-03） |
| `localize_wait_s` | s | (b)。再生の自己位置推定待ち（W-03） |
| `localize_match_low` | ratio | (c)。全域ローカライズの確度 `s` の下限。未満で widen の引き金（`evt.localize_low`）。`replay_runner` が宣言し、既定値は `localize_core.LOCALIZE_DEFAULTS`（P0 の測定記録が根拠。W-01 P5 で registry 化。実スキャンでの詰めは P6 のため placeholder） |
| `localize_margin_low` | ratio | (c)。全域ローカライズのマージン `m` の警告下限。未満で `low_margin`（似た場所あり。READY へは進む）。同上 |
| `localize_margin_min` | ratio | (c)。全域ローカライズのマージン `m` の不成立下限。未満で LOCALIZE に留まる。同上 |
| `search_radius_m` | m | (b)。`load_route` 直後の初期探索の窓半径（経路始点中心）。`m_sep_m`（2.0 m）より狭いと `m` が効かないため広く取る（W-01 P5 で registry 化。出発点。P6 で詰める） |
| `widen_radius_m` | m | (b)。widen 再探索の窓半径（直前の最良候補中心）。初期探索より広い窓（W-01 P5 で registry 化。出発点。P6 で詰める） |
| `resume_max_dist_m` | m | (c)。確定姿勢からこの距離以内に経路の点が無ければ途中復帰しない上限（機体の向きは問わない。LOCALIZE に留まる。W-01 P4。W-01 P5 で registry 化。環境依存で逆算できないため placeholder。P6 で実測） |
| `resume_tie_m` | m | (b)。最近点との距離の差がこの値以内の点が複数あるときだけ、進行方向と機体の向きの差で途中復帰の点を選ぶ（行きと帰りが重なる経路の前後関係を解く。A-24。出発点 0.3。P6 で詰める） |
| `replay_end_near_m` | m | (b)。教示再生で「端にいる」とみなす距離。始点と終点がこの距離以内の経路は向きを切り替えない（D130。仮の値 1.0） |
| `replay_end_margin` | ratio | (b)。始点側と終点側の一致度の差がこれ未満なら「始点側か終点側か確かめてください」（D130。仮の値 0.10。実機未計測） |
| `factor` | — | (b)。地図間引きの縮小率（`map_downsampler`。W-03） |
| `publish_period_ms` | ms | (b)。地図間引きの配信間隔（W-03） |
| `occupied_threshold` | — | (b)。地図間引きの占有判定閾値（W-03） |
| `min_confidence` | — | (b)。ピン登録の対象確信度下限（W-13） |
| `pin_min_clearance_m` | m | (b)。待機場所（HOME）のピンの壁クリアランス下限（W-13・#33） |
| `pin_min_clearance_panel_m` | m | (b)。配電盤（PANEL）のピンの壁クリアランス下限（Spec-onsite §3.5・#33） |
| `pin_retreat_max_m` | m | (b)。壁に近いピン登録時の退避距離の上限（#33） |
| `pin_lethal_threshold` | — | (b)。ピン登録の壁判定占有値（W-13） |
| `pin_clearance_search_r_m` | m | (b)。ピン登録のクリアランス探索半径（W-13） |
| `align_kp` | — | (b)。盤前向き合わせの比例ゲイン（W-13） |
| `align_w_max_rps` | rad/s | (b)。盤前向き合わせの最高旋回速度（W-13） |
| `blocked_recheck_period_s` | s | (b)。経路ブロック再確認周期（W-13） |
| `collision_retry_max_s` | s | (b)。衝突で連続して打ち切られるときの走り直し間隔の上限（Spec-onsite §6.3） |
| `collision_retry_factor` | — | (b)。同、打ち切りごとに間隔へ掛ける倍率 |
| `arrival_xy_tol_m` | m | (b)。盤前到着の位置許容（W-13） |
| **`speaker_enabled`** | — | given。機体スピーカーの入切（Spec-safety §11。`speaker_announcer`） |
| **`speaker_volume`** | — | given。機体スピーカーの音量（0〜100。既定 60 は暫定。実機で決める。Spec-safety §11。`speaker_announcer`） |
| **`manual_chime_enabled`** | — | given。手動で走行している間（実際に動いている間）にも走行のメロディを鳴らすか（既定 ON。Spec-safety §11。`speaker_announcer`） |
| `tick_hz` | Hz | (b)。退避待ちゲートの tick レート（W-13） |
| `match_tol_m` | m | (b)。人物追跡の照合許容距離（W-13） |
| `target_confidence_min` | — | (b)。人物追跡の対象確信度下限（`state_manager` / `person_tracker_bridge` で同名・同値。W-13） |

**`muxed_stale_ms` と `cmd_vel_stale_ms` は別物である。**
前者はリミッタの入力（20 Hz 周期より少し長い）、後者は ESP32 の手前（`esp32_watchdog_ms` より短い）。
1 つの名前にすると片方が誤発火する。

### 7.4 許容範囲（校正）

`calib_linear_tolerance_ratio` ／ `calib_rotation_tolerance_deg` ／ `calib_blind_tolerance_deg` — 前 2 つは **(c)**。

**`calib_blind_tolerance_deg` だけは (b) given 5.0**（2026-10-01 ユーザー決定。始業点検の `opcheck_blind_tolerance_deg` と同じ値。Spec-checks.md §3.5）。

| 名前 | 単位 | 分類 | 適用先 |
| --- | --- | --- | --- |
| `blind_max_sector_deg` | deg | (b) given 30 | 死角マスク 1 区間の幅の上限（2026-10-01。Spec-checks.md §3.5）。`calib_runner` と `obstacle_limiter` が検査 |
| `blind_max_total_deg` | deg | (b) given 90 | 死角マスクの総幅の上限（同上） |
| `blind_max_sectors` | 個 | (b) given 8 | 死角マスクの区間数の上限（同上） |
| `blind_max_range_m` | m | (b) given 0.7 | 死角として除く距離の上限（LiDAR の中心から。0 以下なら距離で限らない。2026-12-17 #30。Spec-safety.md §2.3.1）。`lidar_filter`・`obstacle_limiter`・`calib_runner` が読む |

### 7.6 始業点検（OPCHECK）

| 名前 | 単位 | 分類 | 適用先 |
| --- | --- | --- | --- |
| `motor_deadband_mps` | m/s | (b) | OPCHECK のモーター追従判定。指令がこれ未満では判定しない |
| `motor_follow_min_ratio` | — | (b) | OPCHECK のモーター追従判定。|実測| ≥ |指令| × この比率 |
| `imu_bias_max_rad_s` | rad/s | (b) | OPCHECK の静止時ジャイロ |wz| 許容上限 |
| `imu_wz_implausible_rad_s` | rad/s | (b) | OPCHECK のジャイロ単位差し違え検知（esp32_bridge の |wz|>10 警告と同じ判定） |
| `opcheck_imu_window_s` | s | (b) | OPCHECK の IMU 静止観測窓（ジャイロ最大値・バイアス平均の区間） |
| `opcheck_deadman_timeout_s` | s | (b) | OPCHECK の /opcheck/motor_hold 途絶を「離し」扱いにする時間 |
| `opcheck_spin_w_rad_s` | rad/s | (b) | OPCHECK の超信地旋回角速度 |
| `opcheck_blind_tolerance_deg` | deg | (b) | OPCHECK の死角帯ズレ許容（設定 ↔ 1 フレーム推定） |
| `opcheck_blind_near_m` | m | (b) | OPCHECK の LiDAR 点検で写り込みとみなす距離（LiDAR の中心から。外接円のすぐ外まで。2026-12-17 #30。Spec-checks.md §2.4） |
| `opcheck_scan_coverage_gap_deg` | deg | (b) | OPCHECK の無効ビーム連続帯の許容幅（未満が合格。20.0 = 2026-10-13 決定） |
| `opcheck_estop_stale_ms` | ms | (b) | OPCHECK の `/safety/estop_hw` 途絶判定（SG-B21） |
| `opcheck_estop_release_timeout_ms` | ms | (b) | OPCHECK の ESTOP 項目の「押したまま」判定時間（SG-B21） |
| `opcheck_motor_too_brief_ms` | ms | (b) | OPCHECK の MOTOR 項目の「短すぎて測れていない」判定時間（SG-B21） |
| `opcheck_lidar_no_data_ms` | ms | (b) | OPCHECK の LIDAR 項目の「届いていない」判定時間（SG-B21） |

始業点検の合否判定のしきい値は `registry.yaml` を正とし、ここでは名前・単位・分類だけを固定する（§7 冒頭の `DD-6` と同じ流儀。`opcheck_*` 9 件は OPCHECK 専用の新しい挙動値、`motor_*` と `imu_*` は既存の校正・冗長値の流れを汲む）。

---

## 8. トリガと事象の名前

**入口が 3 本ある。名前空間の分離はそれ自体が安全境界である**
（`th_state` は挙動ノードからの `ui.*` を拒否し、UI からの `evt.*` を拒否する）。

| 入口 | 経路 | 誰が出すか |
| --- | --- | --- |
| `ui.*` | サービス `/system/trigger`。**ただし `ui.jog.hold` だけトピック `/ui/jog_lease`**（§8.4） | WebUI のみ |
| `evt.*` | トピック `/system/event` | 挙動ノードのみ |
| `fault.*` ／ `hw.*` | `th_state` が `/safety/fault` `/safety/estop*` を直接購読して内部生成 | `safety_monitor` のみ |
| **`sys.*`** | **`th_state` の内部タイマ。**外から入れられない | `th_state` 自身 |
| **`meas.*`** | **サービス `/measure/command` だけ**（§8.5） | **測定機能（fk-system）の機能側のみ**（2026-11-04。案） |

`sys.*` は 2 つだけ。

| 事象 | 契機 |
| --- | --- |
| `sys.jog_lease_expired` | 最後の `ui.jog.hold` から `jog_lease_ms` 経過 |
| `sys.link_timeout` | `INIT/CHECK` で `link_wait_timeout_ms` 経過 |

### 8.1 `ui.*`（WebUI 操作）

| トリガ | 出す画面 | 対応するボタン |
| --- | --- | --- |
| `ui.enter_mode` | S-01 | 走行方式・試験準備・始業点検・校正の各ボタン。`arg_json` に `{"mode": "..."}` |
| `ui.stop` | 全画面 | **停止**（操作カード左上） |
| `ui.confirm` | S-10 / S-12 | **確認**（操作カード中上） |
| `ui.run` | S-10 / S-12 / S-14 | **走行 / 再生**（操作カード右上）。ラベルは状態で変わるがトリガは 1 つ |
| `ui.save` | S-12 / S-13 / S-14 / S-20 | **保存**（操作カード左下） |
| `ui.finish` | 全画面 | **終了**（画面左上の操作バー） |
| `ui.discard` | W-4（教示の「終了」） | **破棄して終了**（二段階。2026-11-30 D112） |
| `ui.finish_cancel` | W-4（教示の「終了」） | **やめる**＝記録の一時停止へ戻る（D112。`T-TEACH-10`） |
| `ui.jog.hold` | 全走行方式 / S-20 / S-21 | 仮想スティック。**リースなので繰り返し送る**（§8.4） |
| `ui.select_target` | S-10 / S-12 / S-20 / S-21 | レーダー・地図の候補タップ。`arg_json` に `{"index": n, "x": X, "y": Y}`（x・y は `/person/targets` の候補の座標、base_link・m）。x・y があれば位置で選び番号は使わない。無ければ番号で選ぶ |
| `ui.route_select` | S-12 / S-13 / S-14 | 経路の選択。`{"id": "..."}`（教示は `{"new": true, "id": "..."}`）。再生の向きは指定しない（D130。付けてきても無視する） |
| `ui.replay_direction` | S-14 | 向きの切り替え。`{"reverse": bool}`（true＝始点へ）。`REPLAY` の `READY`／`PAUSE` だけ（SM-3.1.2-162）。`READY` で走り始める前に、端にいると判定した側へ向かう向きを選んだら反対の端で位置を探し直す（-163） |
| `ui.route_close` | S-14 | いま開いている経路の削除の確定（SM-3.1.2-160）。`REPLAY/PAUSE` のときだけ受け、再生を自動で終えて `ROUTE_SEL` へ戻す（機体は動かさない） |
| `ui.resume_yes` ／ `ui.resume_no` ／ `ui.resume_ack` | 異常ウィンドウ W-1 | はい／いいえ／確認 |
| `ui.abort` | S-21（退避待ち） / S-30（実行中の項目の中断） / S-40（校正） | **中止** |
| `ui.working` | S-21 | 停止命令（`WORKING`）の立て下ろし。`{"on": bool}`。`true` は「測定機能へ」、`false` は「停止を解く」（W-4 のあと）。旧「作業中」ボタン（2026-11-01 置き換え。[measure](DetailedDesign-measure.md) §6.3） |
| `ui.goto` | S-21 | 行き先の選択。`{"kind": "PANEL"|"HOME"|"SUMMON", "pin_id": "..."}` |
| `ui.register` | S-20 | 「人の位置で待機場所を登録」「人の位置で配電盤を登録」 |
| **`ui.cancel`** | S-20 | 人の位置で登録している途中の帯の **やめる**（ピンを立てずに `MAPPING` へ。`SM-3.1.2-147`） |
| `ui.return_home` | S-20 | 「1 ボタンで待機場所に戻す」 |
| `ui.map_edit` | S-20 | 地図修正へ入る |
| `ui.check_item` | S-30 | 点検項目の選択。`{"item": "..."}`。実行中に押すと今の項目を中断して切り替える（T-OPC-10） |
| `ui.calib_item` | S-40 | 校正項目の「開始」。`{"item": "..."}` |
| `ui.calib_next` | S-40 | ウィザードの次へ |
| `ui.reroute` | S-21 の状態の帯 | 「別の道を探す」 |
| `ui.localize_global` | S-14 | 「完全グローバルで探す」 |
| `ui.screen` | 全画面 | 画面遷移の宣言（ゾーン導出用。遷移は起こさない） |
| **`ui.carry_resume`** | W-2 | **「再開」**（押下前のモードの §6 復帰先へ戻る。走行中なら一時停止） |
| **`ui.estop.press` / `ui.estop.release`** | ヘッダ | **`safety_monitor` 経由**で `th_state` に届く（UI から直接ではない） |

### 8.2 `evt.*`（挙動ノードの事象）

| 事象 | 出すノード |
| --- | --- |
| `evt.link_ok` | `connectivity_checker`（必須 3 者が疎通） |
| `evt.arrived` | `panel_navigator` / `home_navigator` / `summon_navigator` |
| `evt.align_done` | 各 navigator |
| `evt.blocked` ／ `evt.unblocked` | 各 navigator |
| `evt.target_lost` | `person_tracker_bridge` |
| `evt.auto_selected` | `person_tracker_bridge`（`auto_select_hold_s` 成立） |
| `evt.clear_ok` ／ `evt.clear_timeout` | `wait_clear_gate` |
| `evt.localize_done` ／ `evt.localize_low` | `replay_runner` |
| `evt.plane_done` | `pin_registrar` |
| **`evt.two_point_done`** | `pin_registrar`（2 点指示の②が押された） |
| **`evt.unblocked`** | 各 navigator |
| `evt.register_ok` ／ `evt.register_rejected` | `pin_registrar` |
| **`evt.measure_link_ok` ／ `evt.measure_link_lost`** | **`measure_link`**（変化時と 1 Hz の出し直し。[measure](DetailedDesign-measure.md) §6.1） |
| **`evt.adjust_done`** | **`measure_adjuster`**（`ADJUST` の動きが終わった。`arg_json` に `command_id`。8-g P3。§6.4） |
| **`evt.adjust_failed`** | **`measure_adjuster`**（進まないと分かったとき。`arg_json` に `command_id`・`reason`。8-g P3。§6.4） |
| **`sys.adjust_timeout`** | **`state_manager`**（`ADJUST` が `adjust_timeout_ms` を超えたときにタイマで生成。8-g P3。§6.4） |
| **`evt.record_ready`** | `route_recorder`（教示（手動）の記録の用意ができた。`arg_json` は `{"prep_seq"}`。倒すまで 2 Hz で出し直す。**遷移表には流さず** `state_manager` が `record_preparing` を下ろす。`SM-3.1.2-012`） |
| `evt.record_broken` | `route_recorder`（記録の連続性が切れた → `IDLE` へ） |
| **`evt.route_saved`** ／ **`evt.route_saved_no_map`** ／ **`evt.route_save_failed`** | `route_recorder`（教示の保存の書き出しの結果。`_no_map` は経路は保存できたが地図の画像が揃わない。`_failed` は `arg_json` に `reason`。`SAVING*` の間は出し直す） |
| **`sys.teach_save_timeout`** | `state_manager`（`SAVING*` が `teach_save_timeout_ms` を超えたときにタイマで生成） |
| `evt.check_result` | `opcheck_runner`。`{"item":..., "result":...}` |
| `evt.nav_tf_stall` | `venue_navigator`（Nav2 TF 停滞の検知・記録だけ。follow_path の打ち切りの 3 回連続＋位置不動（20 cm 未満）＋`/tf` 新で発火。`/rosout` の進捗失敗は届けば arg の `progress_count` に載るだけで条件ではない。止める・再起動しない。FSM は無視） |
| `evt.calib_step_done` ／ `evt.calib_verify_ng` | `calib_runner` |
| `evt.unsaved.set` ／ `evt.unsaved.clear` | 記録を持つ全ノード |

> **`evt.target_reacquired` は作らない**（初版にあったが削除した）。
> 追跡が切れたら `T-FOLLOW-06` で `SELECT` へ落ち、**再開には人の選び直しが要る**。
> 自動で再捕捉して走行に戻す事象を用意すると、既存の
> `require_explicit_target_selection: true`（`leg_tracker_param.yaml`）と正面から衝突し、
> **別人を掴んだまま走り出す経路ができる。**
> 再捕捉したことの**表示**は `/person/targets` の中身で足りる（事象は要らない）。

### 8.3 `fault.*` ／ `hw.*`（`th_state` の内部生成）

| 事象 | 契機 |
| --- | --- |
| `fault.recoverable` ／ `fault.cleared` | `/safety/fault` の `severity == RECOVERABLE` |
| `fault.critical` | `severity == CRITICAL` |
| `hw.estop.press` ／ `hw.estop.release` | `/safety/estop_hw` の立ち上がり／立ち下がり |
| `ui.estop.press` ／ `ui.estop.release` | `/safety/estop_ui`。**`ui.*` だが UI の直接呼び出しではなく `safety_monitor` 経由**（安全チェーンを通す） |

### 8.4 ジョグは「押下／解放」ではなくリースである

**エッジ（`touch` / `release`）で表すと、WiFi の受信ギャップ（実測 0.5〜1.2 s）で
`release` が落ちたとき `jog_active` が永久にラッチする。**

| 項目 | 仕様 |
| --- | --- |
| UI | スティックに触れている間、`ui.jog.hold` を **5 Hz 以上**で送り続ける |
| `th_state` | 最後の受信から `jog_lease_ms` を超えたら `jog_active = false` |
| 制約 | **`jog_lease_ms ≥ /cmd_vel_manual` の twist_mux timeout（1.0 s）。**逆にすると「多重化はまだ手動を流しているのに FSM は解除済み」になる |

### 8.5 `meas.*`（測定機能の指示）

**`/measure/command` からしか受けない。**`/system/trigger` に来た `meas.*` と、`/measure/command` に来た `ui.*` は拒否する（[measure](DetailedDesign-measure.md) §5）。
受けるのは `AUTO_MEASURE` と `AT_PANEL` の `WORKING`・`ADJUST` だけ。
**`meas.` は `export_names.py` が拾う接頭辞に入れていない**ので `names.json` には出ない（WebUI は送らないため。意図どおり）。

| 指示 | Spec の名前 | 遷移 |
| --- | --- | --- |
| `meas.goal` | 目的地 | `SM-3.1.2-121` |
| `meas.reroute` | 経路の再計算 | `-122` |
| `meas.start` | 発進 | `-130` |
| `meas.stop` | 停止 | `-129` |
| `meas.abort` | 中止 | `-131` |
| `meas.finish` | 終了 | `-135` |
| `meas.turn` | 旋回 | `-127`・`-136` |
| `meas.translate` | 前後の並進（左右は 2026-11-15 に廃止） | `-127`・`-136` |
| `meas.set_limits` | 速度・加速度の上限 | — （状態は変えない。`AUTO_MEASURE` 全状態と `AT_PANEL`／`WORKING`・`ADJUST` で受け、8-g P5c） |
| `meas.done` | 測定を終えた | `-063` |

---

## 9. ファイル・ディレクトリ

### 9.1 リポジトリ内

| パス | 内容 |
| --- | --- |
| `th_ws/src/th_state/th_state/state_core.py` | **ROS2 非依存の純粋コア** |
| `th_ws/src/th_state/config/transitions.yaml` | **遷移表（`Spec-modes.md` §3.1 の転写）** |
| `th_ws/src/th_state/config/attributes.yaml` | モード別属性表（`Spec-modes.md` §6 の転写） |
| `th_ws/src/th_state/scripts/state_manager.py` | ROS2 ノード（コアを呼ぶだけ） |
| `th_ws/src/th_params/config/registry.yaml` | **全パラメータの唯一の置き場** |
| `th_ws/src/th_params/th_params/derive.py` | (b) の導出式（純粋関数） |
| `th_ws/src/th_params/scripts/params_audit.py` | 起動時監査ノード |
| `th_ws/src/th_safety/src/obstacle_limiter.cpp` | **新設** |
| `th_ws/src/th_safety/config/twist_mux.yaml` | 出力を `/cmd_vel_muxed` へ変更 |
| `th_ws/web_ui/src/screens/S00Connect.jsx` … `S50Settings.jsx` | 15 画面 |
| `th_ws/web_ui/src/shell/Header.jsx` ／ `OperationCard.jsx` ／ `Windows.jsx` | 共通シェル |
| `th_ws/src/th_testing/test/` | 全テスト（既存の置き場を踏襲） |

### 9.2 実行時データ（Docker ワークスペース内）

`Spec-params.md` §6 の「別の位置」を実体化する。**取り違え防止のため物理的に分ける。**

```
/root/th_data/
├── venue/                 試験場内地図（1 枚のみ保持）
│   ├── map.pgm / map.yaml / map.posegraph
│   └── pins.yaml          待機場所ピン・配電盤ピン
├── routes/                教示の経路と地図（経路ごと・新版＋旧版 1 世代）
│   └── <route_id>/
│       ├── current/       route.yaml / path.csv / map.pgm / map.yaml / map.posegraph
│       └── previous/      同じ構成
├── linemap/               ラインマップ（後回し）
├── calib/                 校正の補正値と履歴（3 世代）
│   ├── current.yaml
│   └── history/           001.yaml … 003.yaml
├── generated/             registry.yaml から生成した ROS2 パラメータ YAML
│   ├── <node>.yaml        起動のたび再生成
│   └── twist_mux.yaml     ← manual_joy.timeout の実体はここではなく registry
└── logs/                  開発モードで選択したログ
```

`docker-compose.yml` に `./data:/root/th_data` の bind mount を追加する
（`--rm` の使い捨てコンテナで消えないようにする。`dr_spaam_weights` と同じ流儀）。

---

## 10. 逆引き（仕様書 → この文書）

| 仕様書 | ここでの反映 |
| --- | --- |
| `Spec.md` §8（モード 18） | §2 |
| `Spec-modes.md` §2・§3（モードと状態） | §2・§3 |
| `Spec-modes.md` §7（ゾーン） / `F-19` | §4。**3 値化** |
| `Spec-modes.md` §8（ジョグ介入） / `U-4` | §3.1・§8.4。**リース式** |
| `Spec-webui.md` §2（画面 15） | §4 |
| `Spec-webui.md` §3.3（操作カード） / `U-15` | §8.1 |
| `Spec-webui.md` §8.1（表示名） / `U-18` | §2.2 |
| `Spec-safety.md` §1（安全チェーン） / `SD-6` | §6.1 |
| `Spec-safety.md` §3.5（フォルト 2 階級） / `F-20` | §5.1 `FaultStatus.severity` |
| `Spec-params.md` §2〜§5（パラメータ） | §7 |
| `Spec-params.md` §6（保存先） / `C-04`・`F-14` | §9.2 |
