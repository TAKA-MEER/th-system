# 保守・拡張 技術詳細 (アーキテクチャ)

[← README に戻る](../README.md)


## アーキテクチャ設計方針

本システムは以下の 3 つの原則に基づいて設計されています。

**安全レイヤーの独立性**: `twist_mux` が速度指令を一元的に調停し、最終段の
`obstacle_limiter` だけが `/cmd_vel` を出すことで、個々のノードの実装ミスが物理的な
動きに影響しないことをアーキテクチャで保証します。`safety_monitor` が FSM のモード遷移を
待たずに `twist_mux` をロックするため、フォルト検知から物理停止までにソフトウェア処理の
レイテンシが介在しません。

**テスト可能なコアロジック**: アルゴリズムを `*_core.py` / `*_core.hpp` として ROS2 非依存に
実装し、ノード側は配線だけを行う二層構造にしています（`route_replay_core.py`・
`state_core.py`・`serial_framer.py`・`obstacle_limiter_core.hpp`・`follow_planner_core.py` など）。
これにより ROS2 環境なしでロジックの単体テストが実行でき（ホストだけで 783 件。
[testing.md](testing.md)）、アルゴリズムの変更を安全に検証できます。

**パラメータ外部化**: 全ノードの調整値を YAML ファイルで管理し、コード変更なしにチューニングできます。特に追従距離・PID ゲイン・フォルトタイムアウトは現場検証後に頻繁に変更される値であるため、すべてパラメータ化されています。

---

## 速度指令の排他制御（twist_mux → obstacle_limiter）

速度指令は複数のノードから出ますが、`twist_mux` が一元的に調停し、**最終段の
`obstacle_limiter` だけが `/cmd_vel` を publish します**（`WP-SAFE-03`・2026-08-27）。

```txt
挙動系（th_planning の replay_runner 等）─→ /cmd_vel_behavior (priority 20) ─┐
Nav2 controller_server              ─→ /cmd_vel_nav      (priority 10) ─┤
WebUI の手動ジョグ（jog_gate 経由） ─→ /cmd_vel_manual   (priority 30) ─┤ twist_mux
                                                                        │
safety_monitor ─→ /safety/estop      (lock 255) ───────────────────────┤
safety_monitor ─→ /safety/fault_lock (lock 254) ───────────────────────┘
                                                                        │
                                                                  /cmd_vel_muxed
                                                                        ↓
/scan・/system/state・/cmd_vel_manual・/safety/estop・/safety/fault_lock →[ obstacle_limiter ]
                                                                        ↓
                                                                    /cmd_vel → ESP32
```

| 優先度 | 入力 | 出どころ |
| --- | --- | --- |
| lock 255 | `/safety/estop` | E-Stop 発動中は全入力を無視してゼロ出力 |
| lock 254 | `/safety/fault_lock` | `LIDAR_LOST` / `ESP32_DISCONNECTED` / 重大フォルト（`PERSON_TRACKER_LOST` は含めない。走行の物理安全とは無関係なため） |
| 30 | `/cmd_vel_manual` | 手動ジョグ（`jog_gate` が通した分だけ） |
| 20 | `/cmd_vel_behavior` | 挙動系ノード（教示再生の `replay_runner` など） |
| 10 | `/cmd_vel_nav` | Nav2 controller_server の通常出力 |

> **不変ルール**: `/cmd_vel` に直接 publish するノードを追加してはいけません。
> `obstacle_limiter` だけが `/cmd_vel` の publisher です。すべての速度指令は
> twist_mux → `/cmd_vel_muxed` → `obstacle_limiter` を経由します。Nav2 経由の移動は
> `/cmd_vel_nav`、それ以外の挙動系（点検・校正の走行を含む）は `/cmd_vel_behavior` を使います。

`obstacle_limiter` は **20Hz 固定で出し続け、沈黙しません**（沈黙＝停止ではなく、
下流から見て「指令が来ない」状態を作らないため）。判定ロジックは ROS2 非依存の
`th_safety/obstacle_limiter_core.hpp` にあり、ノード側は sub/pub/timer の配線だけを行います。
起動時に `base_link ← laser_link` の TF を有界リトライで取得します。
測定機能の速度・加速度の上限（8-g P5c・`DetailedDesign-measure.md` §6.6）は
`/system/state` の `measure_*_cap` 4 項目を受け、速度は即座クランプ、加速度は
通常時ランプの上限に `min` で効く（下げる方向にだけ。ロック・途絶・障害物の
停止はランプを通らない）。

各入力トピックのタイムアウト値は `th_safety/config/twist_mux.yaml` で変更します。

> **⚠ `/cmd_vel_retreat` は現在どこにも繋がっていません（2026-09-06）。**
> 旧設計では優先度 20 が `/cmd_vel_retreat`（`follow_planner` の近接退避・
> `person_predictor` の捜索旋回）でしたが、`WP-SAFE-03` で `/cmd_vel_behavior` に
> 置き換わりました。`follow_planner.py` / `follow_planner_mapless.py` /
> `person_predictor.py` は**いまだに `/cmd_vel_retreat` へ publish しており、
> twist_mux が購読していないため出力は無音で捨てられます**（トピックを `echo` すれば
> 値は見えるので紛らわしい）。3ノードとも新設計での廃止対象（`WP-TRANSIT-01`）です。

---

## 状態管理（現行は th_state。mode_manager は旧 FSM）

> **⚠ FSM は 2 つ併存しています（2026-09-06）。**
>
> | | `th_state`（`state_manager.py`） | `th_mode_manager`（`mode_manager.cpp`） |
> | --- | --- | --- |
> | 位置づけ | **現行**。教示再生デモはこちらで動く | 旧 9 モード体系。まだ起動している |
> | モード | 19 個（`INIT` / `IDLE` / `ESTOP` / `CARRY` / `FOLLOW` / `MANUAL` / **`TEACH_FOLLOW`** / **`TEACH_MANUAL`** / **`REPLAY`** / `LINE` / `LEASH` / `PREP` / `PANEL_NAV` / `AT_PANEL` / `SUMMON` / `HOME_NAV` / `AT_HOME` / `OPCHECK` / `CALIB`） | 9 個（`INIT`〜`FOLLOWING_MAPLESS`） |
> | 遷移の定義 | **YAML**（`transitions.yaml` / `attributes.yaml` / `mode_entry.yaml`）を純粋コア `th_state/state_core.py` が読む。`step()` は副作用なし | C++ の `isTransitionAllowed()` にハードコード |
> | テスト | `test_transition_table.py`（137 件）ほか。ROS2 不要 | `test_mode_transitions.py`（ROS2 必要） |
>
> **新しいモード・遷移を足すときは `th_state` 側の YAML を編集します。**
> 以下の `mode_manager` の記述は旧 FSM のもので、教示再生の遷移は説明していません
> （新 FSM の遷移表は `docs/plan/detailed/DetailedDesign-state.md` と
> `th_ws/src/th_state/config/*.yaml` が正）。

**運用入口のフォルト拒否（SM-3.1.1-19）**: `state_manager` は `/safety/active_faults` の現在集合を購読し、`IDLE` / `MANUAL` からのモード選択と `IDLE` / `AT_HOME` からの行き先選択を判定する。走行を止める回復フォルト（`LIDAR_LOST`・`ESP32_DISCONNECTED`。必須通信系統の断はこの 2 種で表れる）が残っていれば遷移を拒否し、`recoverable_fault_active` を返して W-1 を開く。W-1 の effect には残存フォルト名を含める。`PERSON_TRACKER_LOST` と、開発モードの `lidar_fault` が実効のときの `LIDAR_LOST` は数えない。物理非常停止を押したまま起動した場合は、`state_manager` がその間 `link_wait_timeout_ms` を数えず、解除後から疎通確認の時間を取り直すため、案内を保ったまま再起動ループを避ける。

### 測定機能（fk-system）との接続の芯（8-g P1）

`th_measure` の `measure_link` ノードが測定機能の生存確認と `/measure/status`
（reliable・transient_local・10 Hz）の発行を受け持つ。`/measure/heartbeat` のうち
`interface_version == "1"` のものだけを数え（純コア `th_measure/link_core.py`。
ROS 非依存）、`/system/event` へ `evt.measure_link_ok` ／ `evt.measure_link_lost`
（変化時と 1 Hz の出し直し）を出す。受け手は `state_manager`（最後の値を
ラッチし、3 秒どちらも来なければ途絶とみなす）。`state_manager` はサービス
`/measure/command`（`meas.*` のみ。判定順: `bad_argument` → `version_mismatch` →
`link_lost` → `state_not_accepting`）と `/measure/result` の発行（純コア
`th_state/measure_ledger.py` が 1 指示につき必ず 1 回だけ出す）、および内部トピック
`/measure/command_state` を受け持つ。P1 では遷移表（`transitions.yaml`）に
`meas.*` の行が無いため、すべての `meas.*` は `state_not_accepting` で拒否される。
正本は `docs/plan/detailed/DetailedDesign-measure.md` §3・§6.1。

**自律測定 `AUTO_MEASURE`（8-g P5a/P5b）**: `IDLE` から `ui.goto`（`kind: AUTO_MEASURE`）で入る。
入口は測定機能の生存を見て、途絶なら `measure_link_lost`、版違いなら `measure_version_mismatch`
で拒否する（`C-15-measure-link-*`）。入るときの effect `start_measure_map` で、`slam_control` が
会場地図・経路地図に触れずに `slam_toolbox` をまっさらな地図作成にする（`instance_id` が新しくなる。
`dirty` は立てない）。`map_freezer` はこのモードを凍結しない（`PASS_MODES`）。
`localization_health` はモード全体を監視する。状態は `WAIT`・`PAUSE` に P5b で
`NAV`・`ALIGN`・`BLOCKED` を足した（`ADJUST` は P3）。
受理する指示は `meas.goal`（`WAIT`→`NAV`。拒否の順: `localization_lost` →
`map_mismatch` → `corner_obstacle`。effect `measure_goal` で `venue_navigator` へ渡す）・
`meas.reroute`（`NAV`・`BLOCKED`→`NAV`。すぐ `DONE`）・`meas.start`（`PAUSE` から
止める前の状態へ。`NAV`・`BLOCKED`→`NAV`、`ALIGN`→`ALIGN`、それ以外→`WAIT`。
`NAV`・`ALIGN` へ戻るときは角の確認をし直す）・`meas.stop`（走行系→`PAUSE`。目的地は持つ）・
`meas.abort`（走行系・`PAUSE`→`WAIT`。目的地は `CANCELLED`（`aborted`））・
`meas.finish`（→`IDLE`）。`meas.set_limits` は P5c で受ける（`AUTO_MEASURE` の
全状態と `AT_PANEL`／`WORKING`・`ADJUST`。状態は変えない。8-g P5c）。
`PAUSE` からは `ui.resume_yes` では戻らず、`meas.start` だけで戻る。`/measure/command` は
受理の判定 → 台帳への記録 → 遷移の順に処理する。引数（`x`・`y`・`yaw`・
`map_instance_id` ほか）と `command_id` を遷移表の `arg` に渡す。
`venue_navigator` は試験場内と同じ駆動系を自律測定にも使う（目的地は `measure_goal` から。
会場地図の検査は見ない。`AUTO_MEASURE` だけ手前 1.5 m の `/map` が不明なら `BLOCKED`）。
`measure_clearance`（`th_measure`）が `/scan_filtered` と局所コストマップから
半径 `corner_clear_radius_m`（0.689 m。外接 0.389 m ＋ 0.3 m。8-g P7）の円の中の障害物を 5 Hz で `/measure/corner_status` に出す
（コストマップは致死のセルだけを数える。8-g P8（§6.9）から内側の円
（`corner_inner_radius_m` 0.589 m）の `inner_clear` と「間」にある物の方位
`ring_bearings_rad` も出す。`clear` の意味は変えない）
（`state_manager` は 1 秒届かなければ `clear=false` とみなす）。
同じノードが腕が振れる範囲の確認（`/measure/check_arm_clearance`。8-g P4）の
サービスも持つ。`/system/state` を購読して `AUTO_MEASURE`/`WAIT` と
`AT_PANEL`/`WORKING` だけで受け（`ADJUST` を含むほかは `state_not_accepting`。
拒否の順は `bad_argument` → `state_not_accepting`）、`region` を向きごとに
回して（`LEFT` +90°・`RIGHT` −90°・`CURRENT` 0°。機体の形 0.55 m 角の内側は
除く）判定を返す。判定順はスキャンの鮮度（`scan_stale`）→ 障害物
（`BLOCKED`）→ 死角（`blind_sector`）。状態は変えない（`state_manager` を
通さない）。正本は `DetailedDesign-measure.md` §3.5・§6.5。
`evt.measure_link_lost` は、ラッチの値が変わったときだけ遷移表へ流す
（`NAV`・`ALIGN`・`BLOCKED`→`PAUSE`。`pause_reason` は `measure_link`）。
自律測定中に `LOCALIZATION_LOST` を受けると、進行中の指示を
`CANCELLED`（`localization_lost`）で終え、`reentry_required` を立てる。`ESTOP`・`CARRY` を
挟んで自律測定へ戻る間は片付けない。それ以外のモードへ出たとき（`ESTOP` 経由で
`IDLE` へ出た場合を含む）に、残りの指示を `CANCELLED` にし、`reentry_required`
を下ろす（`state_manager` の `_measure_in_session`）。正本は `DetailedDesign-measure.md` §6.2。

**盤前の旋回・前後の並進 `ADJUST`（8-g P3）**: `measure_adjuster`（`th_measure`）が
effect `measure_adjust`（`{command_id, kind, angle_rad, side, distance_m}`）を受け、
`/system/state` が `ADJUST` の間だけ `/cmd_vel_behavior` に出す（Nav2 を使わない直接制御。
帰還は TF `odom→base_link`。旋回は始点からのヨーを巻き戻さずに積み上げ、並進は始点からの
進んだ距離で向きを保つ）。`meas.turn`／`meas.translate` は `AUTO_MEASURE`／`WAIT` と
`AT_PANEL`／`WORKING` で受け、拒否の順は `reentry_required` → `corner_obstacle` →
並進だけ `path_obstacle`（進む先の空きは `measure_clearance` が
`/measure/corner_status` の `free_forward_m`／`free_backward_m` に出す）。速度の上限は
状態 `ADJUST` で両モードとも `v_jog_panel`。締め切りは `state_manager` が
`adjust_timeout_ms` でタイマを切り `sys.adjust_timeout` を流す。終わったら
`evt.adjust_done` で `WAIT`／`WORKING` へ戻し、台帳に `DONE` を 1 回出す。
`ADJUST` を出たら進行中の旋回・並進は `CANCELLED`（理由は出た契機。
`evt.adjust_done` の `command_id` が進行中と違うものは捨てる）。
自律測定の `ADJUST` からは非常停止・手押しへ入ると戻り先は `PAUSE`（走行状態と同じ）。
停止命令の `ADJUST` では `meas.done`・停止を解く・行き先を拒否するので、閉じ込めは起きない。
正本は `DetailedDesign-measure.md` §6.4。

**速度・加速度の上限 `meas.set_limits`（8-g P5c）**: `state_manager` が
4 項目を測定の続きの間だけ持ち（`ESTOP`・`CARRY` を挟んでも持つ）、
`/system/state` の末尾 4 項目と `/measure/command_state` へ出す。続きでなく
なったら 0 に戻す。`obstacle_limiter` が速度は即座クランプ、加速度は
通常時ランプの上限に `min` で効かせ、`measure_link` が `/measure/status`
の `v_limit_mps`・`w_limit_radps` に本システムの上限との小さい方を出す。
正本は `DetailedDesign-measure.md` §6.6。

**自律測定の画面（8-g P5a-ui）**: S-01 の「測定」の「自律測定」から入れ、
S-60 に「測定機能の画面へ」（`measure_ui_port` を `/params/get` で読む）・
「自律測定を終了」（W-4 の腕の格納の確認を先に挟む）・「手動」が並ぶ。
W-1／W-2 の IDLE 抜け道にも同じ腕の確認を挟む（`SM-3.1.1-18`）。

**お立会試験の停止命令 `AT_PANEL`／`WORKING`（8-g P2）**: S-21 の「測定機能へ」が
`ui.working`（`{"on": true}`）で `IDLE_P`→`WORKING` に入る（測定機能の生存は
ガードにしない。止まる向きなので）。`WORKING` で受ける `meas.*` は測定機能の
「測定を終えた」`meas.done` だけ（`WORKING`→`IDLE_P`。すぐ `DONE`。ほかは
`state_not_accepting`。`IDLE_P`・`PAUSE` では従来どおりすべて拒否）。人の
「停止を解く」は既存の `ui.working`（`{"on": false}`）。ジョグは
`override_common` の拒否行（`C-01-working`）で `C-01` より先に
`working_in_progress` で落とす（`jog_active` が立たず `/cmd_vel` は 0 のまま）。
回復フォルト（`fault.recoverable`）は `override_common` の行で `WORKING` のまま
（effect `open_window`。`C-03` の `PAUSE` には落とさない）。W-1 の「確認」
（`ui.resume_ack`。ガード `fault_cleared`）は状態を変えずに受ける
（effect `close_window`）。測定機能との途絶（`evt.measure_link_lost`）は
`WORKING` では遷移しない。非常停止・手押しの解除は、押下前が `WORKING` なら
`AT_PANEL`／`WORKING` へ戻す（`C-09c-at-panel-working`・`C-11-at-panel-working`。
ふつうの `AT_PANEL` は従来どおり `IDLE_P`。`IDLE` へ抜ける行は変えない）。
`/system/state.working` の出す値は `guards.published_working` で決め、
`ESTOP`・`CARRY` の間も押下前が `AT_PANEL`／`WORKING` なら `true` を保つ
（行き先拒否のガード `is_working` は変えない。`/measure/status.working` は
その写し）。結果の台帳も `AT_PANEL`／`WORKING` を「測定の続き」として扱い、
そこから `ESTOP`・`CARRY` 以外へ出たら残りを `CANCELLED` にする
（`meas.done` なら `finished`、ほかは `mode_exit`）。正本は
`DetailedDesign-measure.md` §6.3。画面側（P2-ui）は別担当。

**待機場所の停止命令 `AT_HOME`／`WORKING`・`ADJUST`（2026-12-07 F-66）**: 「測定機能へ」は機体が止まっているとき（盤前・待機場所・ジョグ中・移動の一時停止中）なら盤前以外でも押せる。`AT_HOME` にも `WORKING`・`ADJUST` を持たせ、上記 AT_PANEL の規則（ジョグ拒否・行き先拒否・回復フォルトで `WORKING` のまま・途絶で `WORKING` のまま・旋回／前後の並進・`meas.done`／「停止を解く」→ `IDLE_H`）をそのまま効かせている。AT_PANEL の行は mostly `mode: [AT_PANEL, AT_HOME]` の列挙で共通化した。移動の一時停止中（`PANEL_NAV`・`SUMMON`・`HOME_NAV` の `PAUSE`）は「中断」と同じ片付け（`cancel_follow_path` ほか）で `AT_HOME`／`WORKING` へ移り、解けたら `IDLE_H`（移動の続きには戻らない）。非常停止・手押しの復帰行（`C-09c-at-home-working`・`C-11-at-home-working`）も盤前と同じく押下前が停止命令なら `WORKING` へ戻す。`AT_HOME` の `ADJUST` の速度上限は `attributes.yaml` の `adjust_speed_limit: v_jog_panel`（ジョグは従来どおり `v_slow`。`zones.mode_speed_limit` が読む）。`safety_monitor` の状態の一覧（`kModeStates`）にも `WORKING`・`ADJUST` を足してある（無いと入った瞬間 `STATE_INCONSISTENT` → ESTOP）。正本は `DetailedDesign-measure.md` §6.10。

**シミュレーション（Gazebo）で自律測定を通す（8-g P6）**: `gazebo.launch.py`（`sim:=true`）
でも `venue_navigator` を起動する（`bringup.launch.py` の `onsite_enabled` の下と同じ
生成 yaml。Nav2 の `FollowPath`／`ComputePathToPose`・`/map`・`/map_session/status`
（`slam_control`）は sim に既に揃っているため、足すのはそれだけ）。起動時の疎通は
開発モードを流用せず、既存の `connectivity_checker` の `sim` を広げる:
`should_emit_link_ok` が `sim` のとき `/safety/estop_hw` の受信済み（`estop_seen`）を
求めない（publisher の `esp32_bridge` は sim に居ない）。押されていると分かっている
（`hw_estop`）間は `sim` でも出さない。新しい起動引数・名前は作らない。
正本は `DetailedDesign-measure.md` §6.7。確認は `dev_mode` を入れずに
`measure_sim_fake.py`（`th_ws/scripts/`）で `ui.goto`→`meas.goal`→`ARRIVED` を見て行う。

### 遷移ルールの実装（旧 FSM）

`mode_manager` は `isTransitionAllowed()` 関数で遷移の許可・拒否を判定します。新しいモードを追加する場合はこの関数に遷移元/遷移先のペアを追加するだけで対応できます。

```cpp
// mode_manager.cpp の isTransitionAllowed() を参照
// 例: 新モード "AUTO_PATROL" を追加する場合
case RobotMode::IDLE:
    return to == RobotMode::FOLLOWING ||
           to == RobotMode::MANUAL    ||
           to == RobotMode::AUTO_PATROL;  // ← 追加
```

### 安全設計上の制約（変更禁止）

以下の遷移ルールは安全上の要件であり、変更してはいけません。

- `IDLE → FOLLOWING` および `IDLE → MANUAL` は外部からのサービス呼び出し（明示操作）のみで発生し、自動では遷移しない。ロボットが操作者の意図しないタイミングで動き出すことを防ぐための方針。
- `ESTOP` へはどのモードからも即座に遷移できる。`ESTOP` からは `IDLE` にのみ遷移できる。
- フォルト（`/safety/fault`）は `LIDAR_LOST`・`ESP32_DISCONNECTED` の場合、`FOLLOWING`・`MOVING_TO_PANEL`・`MANUAL`・`AT_PANEL`・`FOLLOWING_MAPLESS`・`SUMMONING` のいずれからでも `IDLE` へ強制遷移させる。`PERSON_TRACKER_LOST` は試験員位置に依存するモード（`FOLLOWING`・`FOLLOWING_MAPLESS`・`SUMMONING`）のみを対象とし、`MANUAL`・`MOVING_TO_PANEL`・`AT_PANEL` は人物データが無関係なため強制遷移させない（Spec-safety.md §3.5, 2026-07-24 決定）。`IDLE` 中のフォルトはモード変化を起こさない。

### heartbeat によるMANUAL自動解除

`manual_command_handler` はタブレット UI からの `/manual/heartbeat`（`std_msgs/Empty`、2 Hz）を監視します。既定 2.5 秒間（`heartbeat_timeout_sec`）受信がない場合は通信断と判断し、`/mode_manager/set_mode` を呼び出して `IDLE` へ遷移させます。これは想定外の切断（Wi-Fi 瞬断・ブラウザクラッシュ等）に対するフェイルセーフです。タブレットから意図的に `MANUAL` を終了した場合（「追従再開」ボタン押下）は、`FOLLOWING` へ直接遷移します。

（2026-07-24: 実機の WiFi(ESP32 AP)経由では `/scan`・`wheel_feedback`・`/person/status` と同様に heartbeat も 0.5〜1.2 秒程度の受信ギャップが時折発生することが判明したため、1.0 秒から 2.5 秒に緩和した。`safety_monitor.yaml` の同種タイムアウトと揃えている）

### パラメータ参照・保存（params_audit）— th_params（WP-PARAM-02・A-14）

`th_params` の `params_audit.py` が `/params/get`・`/params/set`・`/params/save`・`/system/params_status` を提供する（S-50 の速度プリセット・自動ブレーキの既定の窓口）。
`bringup.launch.py`・`gazebo.launch.py` の両方で常時起動する（A-14 以前は launch に書かれておらず S-50 が値を取得できなかった。`test_params_audit_launched_node.py` が bringup の記述から起動・応答を縛る）。

### 始業点検（OPCHECK）— th_maintenance / opcheck_runner（WP-MAINT-01）

新 FSM の `OPCHECK` モード（`LIST` → `RUNNING_CHECK` → `LIST`/`REPAIR`）を実際に動かす実行部。
`th_maintenance` パッケージの `opcheck_runner.py`（`bringup.launch.py` から段階1＝常時起動）が
`/system/state` を見て **`OPCHECK` のときだけ**動き、`ESTOP`（物理非常停止ボタン）・`MOTOR`
（エンコーダ追従）・`IMU`（生死・バイアス・校正状態）・`LIDAR`（死活・周期・全周カバレッジ・
死角マスクとのズレ）の 4 項目を判定する。判定の純粋関数は `th_maintenance/check_core.py`
（ROS2 非依存。`judge_estop` / `judge_motor_samples` / `judge_imu` / `judge_gyro_unit` /
`judge_lidar`）。しきい値は `registry.yaml` の WP-MAINT-01 ブロック（`names.md` §7.6）。

- `/system/effect` の自分宛て効果（`start_monitor` / `record_result` / `feed_check_input` /
  `abort_check`）で項目の開始・終了を進め、判定結果を `evt.check_result {"item","result"}`
  で `/system/event` へ返す（`state_manager.py` がこれを `T-OPC-02/03/04` のガードに渡す）。
- **MOTOR 項目は「押している間だけ」動く。**設計書に押下の伝え方が無かったため
  デッドマン方式で実装した: 画面（未実装。S-30）が `/opcheck/motor_hold`
  （`std_msgs/String`。`NONE`/`FORWARD`/`BACK`/`LEFT`/`RIGHT`）を周期送信し、
  `opcheck_deadman_timeout_s`（既定 0.5s）途絶えたら離し扱いで即座に `/cmd_vel_behavior`
  を 0 にする。速度指令は `/cmd_vel_behavior`（`/cmd_vel_manual` は使わない）。
- **ESTOP 項目の実行中は物理ボタンを押しても `CARRY` へ落ちない。**FSM 側
  （`guards.py` の `_checking_estop_item`、`transitions.yaml` の `T-OPC-05`）は元から
  在ったが、`state_manager.py` が `Context.check_item`/`check_result` を常に空文字で
  渡していたため一度も発火せず、ESTOP 項目中の物理ボタン押下が共通の `hw.estop.press`
  遷移に落ちて `CARRY` になっていた（2026-09-25 修正。`check_item` は `T-OPC-01`
  受理時に持ち回り、`OPCHECK` を抜けるか `LIST` に戻ったら空に戻す。`check_result` は
  持ち回らず `evt.check_result` のその場の引数から都度組み立てる）。
- フォルト・非常停止・`OPCHECK` 以外への遷移では `opcheck_runner` が即座に
  `/cmd_vel_behavior` を 0 にする。

---

## 教示再生（route_recorder / replay_runner）★現行デモの主機能

手動で走らせた経路を記録し（教示）、あとから同じ経路を自動で走る（再生）。
2026-09 現在のデモはこれが主機能で、`th_state` の `TEACH_MANUAL` / `REPLAY` モードで動く。

```txt
[教示] 手動ジョグ → /odom の姿勢を間引いて記録 → 「保存」で経路 JSON ＋ 地図を凍結保存
        route_recorder ← route_record_core（純粋コア）
        slam_control: mapping → localization へ切替（set_localization_mode）

[再生] 経路を選ぶ → slam_toolbox を作り直して地図を1回だけ読み直す → 始点へ自己位置合わせ
        → pure-pursuit で /cmd_vel_behavior へ (v, ω) を出す
        replay_runner ← route_replay_core（純粋コア）
```

| ノード / モジュール | 役割 |
| --- | --- |
| `th_planning/scripts/route_recorder.py` | `/system/effect` の `start_record` / `resume_record` / `finalize_route` を受け、`/odom` の姿勢を間引いて `th_data/routes/<id>.json` に保存。`/route/catalog`（latched）・`/route/status` を発行 |
| `th_planning/th_planning/route_record_core.py` | 記録の純粋コア（間引き・距離計算）。ROS2 非依存 |
| `th_planning/scripts/replay_runner.py` | `load_route` / `rotate_to_start_yaw` / `resume_path` を受け、pure-pursuit で `/cmd_vel_behavior`（priority 20）へ出力。到着で `evt.arrived` を返す |
| `th_planning/th_planning/route_replay_core.py` | 再生の純粋コア（pure-pursuit・逆再生・現在地合わせ）。ROS2 非依存 |
| `th_config_manager/scripts/slam_control.py` | 地図セッション（`/map_session/open`）。教示「保存」で地図を凍結し、再生の経路選択のたび `slam_toolbox` を作り直してから `deserialize_map` を **1 回だけ** 行う。会場地図の表示の向き（`/venue/map_view_rotation`）も受けて付帯ファイル `map.view_rotation_deg` へ保存し、`MapSessionStatus.view_rotation_deg` で返す（D118） |
| `th_config_manager/scripts/map_freezer.py` | `slam_toolbox` の出力（`/map_live`。bringup が `/map` から remap）を受けて `/map` を配信する。地図を開いて地図更新 OFF の間は開いた（または最後に保存した）地図の写しを出し続け、走って見えた物が表示・経路計画に混ざらないようにする（localization 中も slam_toolbox は直近スキャンを一時的に地図へ足すため）。ON・PREP・教示・地図を開く前は素通し。判定は `map_freezer_core.py`、写しを取る契機は `slam_control` が `/map_session/freeze_anchor` で出す。詳細は DetailedDesign-onsite §3.7.3.0 |
| `th_planning/scripts/map_downsampler.py` | WebUI へ送る地図の間引き（帯域対策） |

### 再生の pure-pursuit と速度スケール

`route_replay_core.pure_pursuit()` は、記録点列から `lookahead_m` 以上離れた最初の点を
目標にして `(v, ω)` を返す。

```txt
ω = clamp(2 · cruise · sin(alpha) / lookahead, ±max_yaw_rate)
v = cruise · max(0.2, cos(alpha))        # 旋回が大きいほど落とす
```

WebUI（S-14）の「再生速度」は `/replay/speed_scale`（`std_msgs/Float32`、比率 0..1）で
`scale_replay_params()` に渡り、**`cruise_speed_mps` / `max_yaw_rate_rps` / `lookahead_m` を
最小端〜最大端の間で線形補間する**（低速 ≈0.15 / 中速 ≈0.33 / 高速 ≈0.45 m/s）。

> **`lookahead_m` を速度と一緒にスケールする理由（2026-09-05）**: pure-pursuit の damping は
> 実質「`lookahead_m / cruise_speed_mps`（先読み時間）」で決まる。以前は `lookahead_m` を
> 速度に関わらず 0.40m 固定にしていたため、高速ほど先読み時間が短くなって応答が過敏になり
> （低速 0.40/0.15≈2.7s に対し高速 0.40/0.45≈0.9s）、**高速再生でふらついていた**。
> 高速側を 0.60m に引き上げて先読み時間を底上げした（`replay_lookahead_min_m` = 低速側 0.40m）。
> **この値は実測に基づく調整ではないので、実走行で詰めること**（Spec.md §5 SD-7）。

### 実機で踏んだ落とし穴（再発したらまずここを見る）

| 症状 | 原因 | 対策 |
| --- | --- | --- |
| 再生開始直後に逆方向へ旋回して壁へ | 別の起動セッションで記録した経路を再生していた（地図は起動ごとに作り直されるので座標が無意味） | 経路に地図セッション ID を付けて弾く（`WS-9K-B`） |
| 曲がり角で自己位置が外れる | 経路選択のたび同じ `slam_toolbox` に `deserialize_map` を打ち、地図コピーが積み上がっていた | reload のたび `slam_toolbox` を作り直してから 1 回だけ deserialize（`WS-9S`） |
| 廊下で位置がずれる | IMU（ジャイロ）未融合。クローラの超信地旋回でエンコーダだけでは yaw がずれる | `imu_enabled` の既定を `true` に（`WS-9V`） |
| 記録した経路が壁に埋まる | `slam_toolbox` のループ閉じ込みで、記録済み経路だけ補正前のフレームに取り残される | `do_loop_closing: false` |

試験の記録は [教示再生走行試験.md](教示再生走行試験.md) にある。

---

## 試験員追従ロジック（follow_planner_core / mapless_follow_core）

> **⚠ この節のロジックは現在ロボットを動かしていません（2026-09-06）。**
> 出力先の `/cmd_vel_retreat` が `twist_mux` から外れているためです
> （上記「速度指令の排他制御」参照）。Nav2 ゴールを出す経路（`FOLLOWING`）は
> `/cmd_vel_nav` を通るので生きていますが、近接退避・捜索旋回は届きません。
> 3ノードとも `WP-TRANSIT-01` での削除・作り直し対象です。

追従ロジックは2つの独立した実装があり、モードによって使い分けられます。

| | `follow_planner_core.py` | `mapless_follow_core.py` |
| --- | --- | --- |
| 使用モード | `FOLLOWING` / `MOVING_TO_PANEL` | `FOLLOWING_MAPLESS` |
| 目標地点の送出先 | Nav2 (`NavigateToPose`) | 直接 `(v, ω)` を `/cmd_vel_retreat` へ |
| 地図・costmap | 必要（`/local_costmap/costmap` + TF） | 不要（`/odom` TF と `/scan_filtered` のみ） |
| 近接時の挙動 | 地図上の最空きスペース方向へ退避 | 退避せずその場停止・離れたら再開 |

### 内部状態と優先順位（follow_planner_core）

`FollowPlannerCore.update()` は毎制御周期（10 Hz）に呼ばれ、試験員との距離のみに基づいて次の3状態を切り替えます（`followLogic.md` v2 設計）。

```txt
TRACKING（軌跡追従）   d ≥ d_prepare(既定3.0m)
      ↓ d < d_prepare
PREPARE（退避準備）     d_evade(既定2.0m) ≤ d < d_prepare
      ↓ d < d_evade
EVADING（退避）         d < d_evade
```

各状態の詳細は `follow_planner_core.py` の `FollowPlannerCore.update()` を参照してください。

### 状態遷移のヒステリシス（ハンチング防止）

`next_follow_state()` は復帰判定に `distance_hysteresis_m`（既定 0.2m）分の余裕を要求します。例えば `d_prepare=3.0m` の場合、距離が 3.0m を下回ると PREPARE に入りますが、TRACKING へ戻るには `d_prepare + distance_hysteresis_m = 3.2m` 以上必要です（EVADING⇔PREPARE も同様に `d_evade + distance_hysteresis_m` を要求）。現場でハンチングが観測された場合は `distance_hysteresis_m` を大きくしてください。

### 軌跡追従（TRACKING）

試験員の位置履歴（`trail`。ロボットが移動しても意味が変わらないよう絶対座標系=odom系で保持）を `lookback_distance`（既定 1.0m）だけ遡った点をそのまま Nav2 のゴールとして送ります。旧設計にあった通路幅判定・角度オフセット・LiDAR視野角制約は廃止されています。

### 退避方向探索（PREPARE）

退避方向は試験員の歩行方向に依存しません。`find_nearest_open_direction()` が `/local_costmap/costmap` を放射状（`evade_scan_directions`、既定16方向、`evade_scan_max_dist` まで走査）に調べ、`retreat_check_clearance`（既定0.5m）以上の自由空間を確保できる中で最も開けた方向を選びます。この方向は PREPARE 突入時に一度だけ計算され、EVADING に移るまで保持されます。

### 退避走行（EVADING）

PREPARE で決めた方向に `evade_route_length_m`（既定2.0m）先の点をゴールとし、Pure Pursuit（`pure_pursuit_control()`）で `retreat_speed` を上限速度として走行します。

---

## MAP不要軌跡追従ロジック（mapless_follow_core）

`FOLLOWING_MAPLESS` モードでは `MaplessFollowCore.update()` が Nav2 を使わず毎周期直接 `(v, ω)` を計算します。状態は TRACKING/STOPPED の2つのみで、近接時も退避行動は取りません。

```txt
TRACKING（追従中）
      ↓ d < stop_distance(既定1.0m)
STOPPED（停止中・退避せずその場停止）
      ↓ d ≥ resume_distance(既定1.3m)
TRACKING へ復帰
```

- **軌跡追従**: `follow_planner_core.py` の `update_trail`/`get_trail_goal`/`pure_pursuit_control`（絶対座標系での軌跡保持を含む）をそのまま再利用します。
- **進路上障害物チェック**: costmap ではなく `/scan_filtered` の生レンジ値を `is_path_blocked()` で直接走査します。軌跡ゴールへの進行方位を中心に `obstacle_check_half_width_deg`（既定20°）の範囲・`obstacle_check_distance_m`（既定1.0m）未満に有効なレンジ値があれば、試験員との距離に関わらず停止します。
- **フェイルセーフ**: TF（odom→base_link）が未確立、または `/scan_filtered` を一度も受信していない場合は安全側に倒して停止します（costmap 方式の「未受信時は自由とみなす」というフェイルオープンとは逆の設計です。他に障害物安全層が無いためです）。

---

## 安全設計の実装詳細

### フォルト検知のタイムライン

```txt
フォルト発生
  ↓ （check_period_ms 以内、デフォルト 100ms）
safety_monitor が途絶を検知
  ↓ （即時）
/safety/fault を発行
  ↓ （twist_mux がトピックを受信した次の制御周期、通常 10ms 以内）
twist_mux が /cmd_vel をゼロに固定（物理的な動きを停止）
  ↓ （mode_manager が /safety/fault を受信・処理）
mode_manager が IDLE へ遷移
  ↓ （タブレット UI が /robot/mode を受信）
UI にフォルト表示・操作要求
```

`twist_mux` によるモーター停止は `mode_manager` のモード遷移処理を待ちません。これにより、フォルト検知から物理停止までの時間は `check_period_ms`（100ms）+ twist_mux の処理時間（数 ms）のみです。

### フォルト履歴の記録（fault_recorder。Spec-safety §3.5.5）

`safety_monitor` は `/safety/fault` に**代表 1 件**しか出さず、複数同時や重大フォルト継続中の回復フォルトが見えない。そこで `active_faults_` が変わるたびに `/safety/active_faults`（`ActiveFaults`: 立っている種別と重大度。transient_local）を**出すだけ**で足してある（判定・`/safety/fault`・`fault_lock` は変えない）。`th_state/scripts/fault_recorder.py`（純コア `fault_history_core.py`）がこれと `/system/state` を購読し、種別ごとに開始・解消を取って `/system/fault_history`（直近 50 件・新しい順）を出し、`fault_log_dir`（既定 `/root/th_data/fault_log/`）の `fault_log.jsonl` へ追記する。1 件につき開始時と確定時（解消から `fault_outcome_window_ms` 後）の 2 行。`fault_log_max_bytes` を超えたら `.1` へ退避。書けなくてもノードは落ちない。記録だけで他ノードの挙動には影響しない。

### ESP32 側の二重フェイルセーフ

> **2026-09-05 追記**: ESP32↔PC間は WiFi(WebSocket直結)を廃止し、ESP32はラズパイへ
> シリアル直結、ラズパイの `pi_serial_relay` が PC の `esp32_bridge` へ接続する構成に
> 変更した（[network.md](network.md) 参照）。**`esp32_bridge.py` 自体・以下で説明する
> ウォッチドッグ／キープアライブ／ロック中ゼロ化の設計は無変更。** 以下の
> 「WiFi ジッタ」を根拠にした数値（WATCHDOG_MS=600ms 等）はその値を導いた当時の
> 実測に基づく歴史的記録として残すが、ESP32↔PC間の遅延要因としての WiFi は
> もう存在しない（ESP32↔ラズパイ間はシリアルで遅延がほぼ無視できる。
> PC↔ラズパイ間は `/scan` と同じ、実測で安定しているWiFi経路）。

ROS2 側の `safety_monitor` に加え、ESP32 ファームウェアにもウォッチドッグが実装されています。

```txt
ROS2 クラッシュ・USB 切断発生
  ↓ （同時に独立して動作）
[ESP32 側] wheel_cmd 受信が WATCHDOG_MS(600ms) 途絶
           → モーター強制停止（ハードウェアレベル）
[ROS2 側]  safety_monitor が wheel_feedback 途絶を esp32_timeout_ms(500ms) で検知
           → /safety/fault 発行 → twist_mux ロック
```

2026-08-05 に WATCHDOG_MS を 300ms → 600ms に緩和したため、通常の WS 切断（ESP32 が生きた
まま ROS2 側の受信が途絶えるケース）では safety_monitor（500ms）の方が ESP32 ローカル
ウォッチドッグ（600ms）より先に作動するようになった。ただし ESP32 ローカルウォッチドッグの
本質的な役割は「ROS2/PC プロセスそのものが丸ごと落ちた場合」の最終防波堤であり、その場合
safety_monitor 自身も道連れで停止し `/safety/fault` を発行できないため、両者の速さの比較は
意味を持たない。この場合に効くのは ESP32 ローカルウォッチドッグ（600ms）のみであり、いずれの
故障モードでも 600ms 以内に物理停止することは変わらず保証される。

**WHEEL_CMD キープアライブ（2026-08-05 追加）**: `esp32_bridge` は `/cmd_vel` のコールバック
受信時だけでなく、最新値を 20Hz のタイマーで ESP32 へ再送し続ける（`esp32_bridge.py` の
`_cb_cmd_vel_keepalive`）。実機ログで、ESP32-PC 間の WiFi ジッタ（`docs/network.md` 記載:
平常時でも 0.5〜1.2 秒）により WHEEL_CMD の到達間隔が 300ms を超え、直進走行中に
ウォッチドッグが誤発動して一瞬停止する事象を確認したため導入。ROS2/`esp32_bridge` が本当に
クラッシュすればこの再送タイマーごと停止するため、最終保証の性質は変わらない。

**ロック中の強制ゼロ化（2026-08-06 追加）**: `twist_mux` はロック作動中、優先度を持つ速度
トピック受信時に無出力（silent）になり得る実装であり、必ずしも `/cmd_vel` へゼロ Twist を
明示発行するとは限らない。上記キープアライブは「最後に受信した `/cmd_vel`」を再送し続ける
ため、ロック作動時に twist_mux が無出力のままだとロック前の非ゼロ指令が再送され続け、
ESP32 側ウォッチドッグも誤発動しない（＝停止しない）事象が起こり得る（手動ジョグで前進
入力を保持したまま E-Stop を発動した際に発覚）。このため `esp32_bridge` は `/safety/estop`
と `/safety/fault_lock` を直接購読し、いずれかが有効な間は `/cmd_vel` の内容によらずゼロ
速度を ESP32 へ送信する（`_send_wheel_cmd` 内でロック状態を確認）。twist_mux の出力仕様に
依存しない独立したロック適用層として動作する。

このときキープアライブが参照する `_last_cmd_vel`（最後に受信した `/cmd_vel`）自体も
ロック中は毎回ゼロへ書き換える。これを怠ると、ロック解除の瞬間にロック発動前の古い
非ゼロ指令がそのまま再送され、E-Stop 解除直後（IDLE 中）に前進指令が復活する事象が起きる
（`_cb_cmd_vel` が新しい `/cmd_vel` を受信するまで `_last_cmd_vel` が更新されないため。
2026-08-06 発覚・修正）。

さらに `/safety/estop` / `/safety/fault_lock` そのものが途絶した場合（`safety_monitor` の
クラッシュ等）も、`twist_mux.yaml` の `locks.*.timeout`(0.5s) と同じ考え方でフェイルセーフに
ロック扱いにする。単純な bool ラッチのままだと、safety_monitor が非ロック状態（`data: false`）
のまま停止した場合に「ロックされていない」状態が固定され、上記と同じ非ゼロ指令の再送が
別経路で再発する。`esp32_bridge` は `_cb_estop` / `_cb_fault_lock` 受信時刻を記録し、
`_send_wheel_cmd` で 0.5 秒（`twist_mux.yaml` と同値）を超えて更新が無ければロック扱いに
する（起動直後、両トピックとも未受信の間もロック扱い）。

**WATCHDOG_MS 300ms→600ms への緩和（2026-08-05 追加）**: キープアライブ導入後も実機で
ウォッチドッグ誤発動が残ることを確認した。WebSocket は TCP 上に乗っており、1 パケットの
ロスが再送(ACK待ち)完了までの間、後続パケットの受信をブロックする（Head-of-Line
blocking）ため、アプリ層の送信頻度を上げるだけでは TCP 再送タイムアウト（数百ms〜1秒
程度）に起因する詰まりを防げない。実測ジッタ（`docs/network.md`: 0.5〜1.2秒）を踏まえ、
`config.h` の `WATCHDOG_MS` を 600ms に緩和した。ファームウェア変更のため再フラッシュが
必要。

### E-Stop の集約

物理ボタンとタブレット UI の両方の E-Stop を `safety_monitor` が集約します。

```txt
[物理スイッチ] → GPIO34 → ESP32 → /safety/estop_hw → safety_monitor
                                                              ↓（OR）
[タブレット UI] → WebSocket → /safety/tablet_estop → safety_monitor
                                                              ↓
                                                    /safety/estop
                                                              ↓
                                              twist_mux lock（ゼロ強制）
                                              mode_manager → ESTOP
```

物理スイッチは電気的にモータードライバ電源を遮断するため、ROS2 の処理に依存しないハードウェア的な停止も同時に発動します。

---

## オドメトリとセンサフュージョン

### 差動駆動の運動学

`esp32_bridge` が実装するオドメトリ計算式です。

```txt
入力:
  v_L, v_R = 左右ホイールの実速度 [m/s]（ESP32 から wheel_feedback で取得）
  dt        = 前回更新からの経過時間 [s]

更新:
  v_center = (v_L + v_R) / 2
  omega    = (v_R - v_L) / wheel_base
  x   += v_center * cos(θ + omega * dt / 2) * dt
  y   += v_center * sin(θ + omega * dt / 2) * dt
  θ   += omega * dt
```

クローラーは超信地旋回時にスリップが発生しやすく、エンコーダ単体のオドメトリは誤差が蓄積します。SLAM Toolbox による自己位置補正（スキャンマッチング）がこのドリフトを抑制します。

### キャリブレーション手順の詳細

```txt
目標精度: 直進 2m で誤差 ±2cm 以内、旋回 360° で誤差 ±5° 以内

1. linear_calib.py を 3 回実行して平均を取る
   → 補正後の WHEEL_RADIUS_M(ESP32 ファームウェアのコンパイル時定数)が算出される。
     config.h を書き換えて esptool で再書き込みし、再起動後に再計測して検算する
     (wheel_radius は ROS 側パラメータではなくファーム定数が真の情報源のため)。
2. rotation_calib.py を 3 回実行して平均を取る（CCW/CW 両方向で行うと精度が上がる）
3. apply_calib.py で wheel_base を反映
   （esp32_bridge のランタイムパラメータへ即時反映 + th_bringup/config/calib.yaml に保存）
4. 改めて linear_calib.py / rotation_calib.py で確認 → 精度が目標に達するまで繰り返す

注意:
  wheel_radius(ファーム再書き込みが必要)と wheel_base(ROS 側で完結)は
  互いに影響するため、必ず直進 → 旋回の順でキャリブレーションすること。
  linear_calib.py / rotation_calib.py は /cmd_vel_manual(twist_mux 経由)へ publish し、
  /robot/mode が IDLE/MANUAL でない場合は安全のため自動的に中断する。
```

**`wheel_radius_scale`（WP-ESP32-02。O-d10 のギャップ解消。2026-09-25）**: 上記「1.」の
ファーム再書き込みは今も要る（`WHEEL_RADIUS_M` はファームの公称値のまま固定）が、
真の半径とのずれ `k = R_true / R_fw` を `esp32_bridge` のランタイムパラメータ
`wheel_radius_scale` として PC 側で吸収できるようになった（即時反映・再起動不要。
設計は [DetailedDesign-maintenance.md](plan/detailed/DetailedDesign-maintenance.md) §4）。

- 実装は `th_esp32_bridge/th_esp32_bridge/wheel_scale_core.py`（ROS 非依存の純粋関数）
  と `scripts/esp32_bridge.py` の呼び出し側。
- 指令（PC→ESP32、`WHEEL_CMD`）は `v_send = v_desired / k`。実測（ESP32→PC、
  `WHEEL_FEEDBACK`）は `v_actual = v_report × k` をオドメトリ積分・`/odom`・
  `/esp32/wheel_feedback` へ使う前にかける。`/esp32/wheel_cmd_speed` は変換前の
  値のまま発行する（後述「車輪速度の指令/実測比較」参照。WebUI で指令と実測を
  同じ真の単位で比べるため）。
- **A10**: `|wheel_radius_scale − 1| ≤ wheel_radius_scale_max_dev`（既定 0.10）。
  超える値は起動時に検査してノードを終了させ（`os._exit(1)`）、実行中の
  `ros2 param set` でも拒否する。10% を超えるずれは校正ではなく機械的な異常
  という判断（同 §4.3）。
- **calib_runner（校正ウィザードから `wheel_radius_scale` を書き込む導線）は別パケットで未実装。**
  現状は `ros2 param set /esp32_bridge wheel_radius_scale <k>` で手動投入するしかない
  （`registry.yaml` の `wheel_radius_scale` note 参照）。

### IMU (DSR1603 / BNO055) 追加

超信地旋回時のクローラースリップによる yaw ドリフトを抑えるため、ダイセン電子工業製 9軸デジタルコンパス **DSR1603**（センサIC: Bosch **BNO055**、3軸加速度+3軸ジャイロ+3軸地磁気のオンチップセンサフュージョン）を ESP32 に追加する。

**ハードウェア**

| 項目 | 値 |
| --- | --- |
| センサ | BNO055（I2C, 400kHz, address = 0x28） |
| 接続先 | ESP32 GPIO21 (SDA) / GPIO22 (SCL)（`config.h` の `IMU_SDA`/`IMU_SCL`） |
| 電源 | **3.3V** で駆動する（DSR1603 は 3.3〜5.0V 対応だが、外部 I2C バスのプルアップがモジュール供給電圧にプルアップされる回路のため、5V 駆動だと ESP32/ラズパイの非5V-トレラントな GPIO を破損しうる。必ず 3.3V 系統から給電する） |
| コネクタ | XH-4pin（VDD/SCL/SDA/GND）。付属ケーブルから ESP32 の該当 GPIO + 3.3V + GND に配線 |

**プロトコル**

ESP32 ⇔ esp32_bridge のフレーム定義自体は `th_ws/esp32/src/serial_link.h` ⇔ `th_esp32_bridge/th_esp32_bridge/ws_protocol.py` で、2026-09-05 のシリアル化前後で無変更（ESP32↔ラズパイ間はこのフレームを `serial_framer.py` のエンベロープで包んで運び、ラズパイ↔PC間は従来どおり WebSocket バイナリフレームで運ぶ。[network.md](network.md) 参照）。`IMU_DATA (0x04)` フレームを ESP32 → bridge 方向に追加し、クォータニオン(qw,qx,qy,qz)・角速度(wx,wy,wz)・線形加速度(ax,ay,az、重力除去済み)・キャリブレーション状態(sys/gyro/accel/magを2bitずつパックした1byte)を毎制御周期(100ms, 10Hz)送信する。BNO055 自体は最大100Hzサンプリングだが、EKF・オドメトリ更新も10Hzのため既存の制御ループに相乗りさせており、独立タイマーは追加していない。

bridge 側は `/esp32/imu_data`（`sensor_msgs/Imu`, frame_id=`imu_link`）と `/esp32/imu_calib_status`（`std_msgs/UInt8`）を発行する。

`WHEEL_FEEDBACK (0x02)` は 2026-08-06 に 9 → 13 byte へ拡張し、末尾に float32 の `dt_sec`（ESP32 が `velL = counts * distPerCount / dt` で速度を求めるのに使った制御周期）を追加した。bridge はこれをオドメトリの積分区間と `/odom` のヘッダスタンプの刻みに使う。到着時刻から推測すると、WiFi の遅延（0.5〜1.2 秒、`docs/network.md`）がそのまま yaw ドリフトになるため。**旧形式（9 byte）も引き続き受理する**ので、ファームウェア書き込み前の個体でも同じ bridge で動く（その場合は `feedback_period_ms` の公称値にフォールバックする）。

**フレーム間の TF と EKF の関係**

`odom → base_link` の TF を発行するのは `ekf_filter_node`（robot_localization）**だけ**で、`esp32_bridge` は `publish_tf: false`（`th_esp32_bridge/config/params.yaml`）にして `/odom` の発行のみを担当する。両方が発行すると TF ツリーが二重親になって壊れる。

この配線は 2026-08-06 に是正したもので、それ以前は EKF が `publish_tf: false`・`imu_enabled` 既定 `false` で、TF は `esp32_bridge` が生のエンコーダ値のまま発行していた。`/odometry/filtered` を購読するノードも 1 つも無かったため、**IMU を有効にしても補正が SLAM/Nav2 に一切届かない死んだ枝**になっていた。

EKF が融合するのは**ジャイロの `vyaw` のみ**で、`yaw`（絶対方位）は使わない（`ekf_params.yaml` の `imu0_config`）。BNO055 は Adafruit ライブラリ既定の NDOF モードで動くため orientation は地磁気参照の絶対方位になり、屋内の磁気擾乱でヨーが飛ぶ。`world_frame: odom` の EKF に入れると「局所的に連続でなめらか」という odom フレームの要件が壊れ、scan matching が破綻する。クローラのスリップで欠けているのは yaw の**変化量**なので、ジャイロ角速度だけで目的を達成できる。

副次効果として TF が EKF の `frequency`（30Hz）で定常発行されるようになる。`esp32_bridge` は `wheel_feedback` を受信した瞬間にしか TF を出せなかったため、WiFi 途絶中は TF ごと途切れて slam_toolbox がスキャンを捨てていた。

**キャリブレーション**

BNO055 の地磁気センサはロボットごとに8の字運動でのキャリブレーションが必要（DSR1603 マニュアル記載: 上下左右に8の字を描くように2回転）。`ros2 run th_calibration imu_calib_check.py` で `/esp32/imu_calib_status` を監視し、sys/gyro/accel/mag が全て 3(Fully calibrated) になるまで操作案内を表示する。

**有効化手順**

```bash
# 1. ESP32 ファームウェアを IMU 対応でビルド・書き込み（config.h の IMU_SDA/IMU_SCL は既定で有効）
#    DSR1603 未接続の個体でも Imu::init() が失敗を検出し、IMU_DATA 送信をスキップして起動する

# 2. ESP32 が /esp32/imu_data を発行することを確認
ros2 topic echo /esp32/imu_data

# 3. 8の字キャリブレーションを実施
ros2 run th_calibration imu_calib_check.py

# 4. IMU 融合は既定で有効（WS-9V / 2026-09-04）。true で ekf_params.yaml（imu0込み）、
#    false で ekf_params_no_imu.yaml（エンコーダのみ）を選択する。
#    ジャイロ単位未修正のファームの個体でだけ imu_enabled:=false にする。
ros2 launch th_bringup bringup.launch.py   # imu_enabled:=true が既定

# 5. EKF のチューニング
#    robot_localization のドキュメントを参照し
#    ekf_params.yaml の process_noise_covariance を実機データで調整
```

### 直進ドリフト補正 (2026-07-25 追加)

直進指令中(左右目標速度が等しい)に一方向へ逸れるクセ(タイヤ径公差・摩擦差等)を補正する機能。`th_ws/esp32/src/main.cpp` の `computeDriftCorrection()` が制御周期ごとに左右輪の目標速度へ小さな差動バイアスを加える(`rampLeft`/`rampRight` を PID へ渡す直前に加算するため、前進速度の合計には影響しない)。

- **基本方式(IMU検出時)**: 実測ヨーレート(`wz`, 目標=0)を使った PI 制御。定数は `config.h` の `DRIFT_KP_YAW`/`DRIFT_KI_YAW`/`DRIFT_ITERM_MAX_MPS`/`DRIFT_CORRECTION_MAX_MPS`。
- **フォールバック(IMU未検出時)**: `DRIFT_TRIM_MPS` の固定トリム値(既定 0.0 = 補正なし)。実機で直進走行させズレを見ながら調整する。
- **適用条件**: `|targetLeft - targetRight| < DRIFT_STRAIGHT_THRESHOLD_MPS` の間のみ適用。旋回指令中は無効化し積分もリセットする(意図した旋回に補正が干渉しないようにするため)。E-Stop/ウォッチドッグ発動時・WS切断時も積分をリセットする。

**⚠️ 符号の実機検証が必須**: BNO055 の `wz` の符号は実装向き・軸割り当てに依存し、コードだけからは断定できない。実機で直進コマンドを送り、ズレが改善するかを目視確認すること。悪化する場合は `config.h` の `DRIFT_IMU_SIGN` を反転(`+1.0f` ⇔ `-1.0f`)して再検証する。

### 車輪速度の指令/実測比較 (`/esp32/wheel_cmd_speed`, WebUI速度表示カード, 2026-07-25 追加)

`esp32_bridge` は `/cmd_vel` を差動駆動変換した左右目標速度(**wheel_radius_scale 適用前 = 上流が望んだ速度**)を `/esp32/wheel_cmd_speed`(`th_system_msgs/WheelFeedback` 型を指令値側に再利用)として発行する。WebUI の「車輪速度」カード(`web_ui/src/WheelSpeedView.jsx`)がこれと実測値 `/esp32/wheel_feedback`(こちらも wheel_radius_scale 適用後 = 真の単位)を左右輪ごとに直近15秒の時系列グラフで重畳表示し、PID の追従遅れ・定常偏差・振動を目視で確認できるようにしている。PID ゲイン自体(`config.h` の `PID_KP_*`/`PID_KI_*`/`PID_KD_*`)は現状コンパイル時定数のままで、WebUI からのライブ調整は未対応(将来検討)。**ESP32 へ実際に `WHEEL_CMD` で送る値は `/esp32/wheel_cmd_speed` をさらに `wheel_radius_scale` で割った値**(前述「キャリブレーション手順の詳細」の `wheel_radius_scale` 参照。2026-09-25 の WP-ESP32-02 以降、両者は等しくない)。

**ジャイロの単位（2026-08-06 修正、要再書き込み）**

`Adafruit_BNO055::getVector(VECTOR_GYROSCOPE)` は **dps（度/秒）** を返す。ライブラリの `begin()` 内で `UNIT_SEL` レジスタを書く処理はコメントアウトされており、BNO055 は電源投入時の既定単位（`GYR_Unit = 0 = dps`）のまま動く。`getVector()` の除数もそれに合わせた dps 用スケーリング（`/16.0`）で、Euler が `/16` = 度、加速度が `/100` = m/s² と 3 つとも既定単位で一貫している。

`esp32/src/imu.cpp` にはこれを「rad/s（ライブラリ仕様）」とする誤ったコメントがあり、値をそのまま rad/s として扱っていた（**57.3 倍**）。影響は 2 箇所:

1. **直進ドリフト補正の発振**（`main.cpp` の `computeDriftCorrection()`）。ループゲインは設計値 0.385 のはずが約 22 になり、実ヨーレート 0.012 rad/s 相当で既に `DRIFT_CORRECTION_MAX_MPS`（±0.1 m/s）へ飽和する。事実上常時飽和して `wz` の符号反転ごとに反転する bang-bang 振動になり、**直進時のみ左右に振動する**（旋回中は `goingStraight` が false でループが開くため出ない）。WebUI の速度グラフでは「指令付近で実測が振動」に見える — 指令側 `/esp32/wheel_cmd_speed` は esp32_bridge が `/cmd_vel` から計算する値で、ESP32 内部で足される補正量を含まないため。

   **ただしこれは DSR1603 が実装・初期化されている場合に限る。** `computeDriftCorrection()` は `imuPresent` が false なら `DRIFT_TRIM_MPS`（既定 0.0）を返すだけで何もしない。切り分けは ESP32 のシリアル（`/dev/ttyUSB1`, 115200）に毎 5 周期出ている `[DBG]` 行を直進走行中に見る:

   | 観測 | 結論 |
   | --- | --- |
   | `drift=0.0000` のまま | IMU 未実装。振動の原因は別。PID の速度域依存を疑う（直進 0.3 m/s に対し旋回は片輪 0.098 m/s と約 3 倍違い、`PID_KP` は左右で 210/120 と 1.75 倍非対称） |
   | `drift` が ±0.1000 を往復 | bang-bang 発振で確定 |
   | ほぼ直進中の `wz` が 20〜30 | dps で確定 |
   | ほぼ直進中の `wz` が 0.3〜0.5 | 既に rad/s。単位の前提が崩れるので再調査 |
2. **`/esp32/imu_data` の `angular_velocity`**。`sensor_msgs/Imu` は rad/s 規定なので、EKF が 57.3 倍のヨーレートを信じてオドメトリが壊れる。

`imu.cpp` で dps → rad/s に変換して修正した。**この修正を含むファームウェアが書き込まれていない個体では `imu_enabled:=false` で起動すること**（既定は true）。未修正のファームを検知できるよう、`esp32_bridge` は `|wz| > 10 rad/s` でエラーログを出す（低速域では dps の値も閾値を下回るため、気づくための警告であって保証ではない）。

**検証手順**（再書き込み後）:

```bash
# 1. 静止させてゼロ付近か
ros2 topic echo /esp32/imu_data --field angular_velocity.z
# 2. 手で 90 度ゆっくり回し、積分値が約 1.57 rad になるか
#    (dps のままなら約 90 になる)
# 3. 直進させて振動が消えたか、WebUI の速度グラフで確認
```

**残る要検証項目**: `config.h` の `DRIFT_IMU_SIGN` は「実機で必ず検証すること」とコメントされたまま未検証。単位を直した後で符号が逆だと、今度は正帰還になって直進中に一方向へ逸れ続ける。上記 3 で振動が消えても真っ直ぐ走らない場合はここを反転して再検証する。

**新しい失敗モード（要監視）**: `imu_enabled:=true` にすると、BNO055 のジャイロバイアスがオドメトリに乗る。`ekf_params.yaml` の `imu0` 側の `vyaw` 共分散（0.0025）は `odom0` 側（0.05）の 1/20 なので、EKF はジャイロを強く信頼する。キャリブレーション未実施でバイアスが残っていると、**静止中でも odom がじわじわ回り続ける**。従来は EKF の出力自体が使われていなかったためこの経路は存在しなかった。`ros2 run th_calibration imu_calib_check.py` で gyro が 3（Fully calibrated）になっていることを確認すること。

**`imu_enabled` の既定は `true`（WS-9V / 2026-09-04）。** ジャイロ単位修正（2026-08-06）・`imu0` 欠落修正（2026-09-02）が済み、実機で gyro が Fully calibrated・`/esp32/imu_data` が 10Hz で届くことを確認したうえで既定化した。動機: 特徴の少ない長い廊下の教示再生で L 字コーナーのクローラースリップ由来の yaw 誤差がそのまま伸び、slam_toolbox の localization（探索窓 ±0.25m）では窓の外に出て補正できなかった（実機 2026-09-04）。ジャイロ単位未修正のファームの個体で動かすときは `imu_enabled:=false`。DSR1603 未装着の個体でも `Imu::init()` が失敗を検出して `IMU_DATA` を送らないだけで、EKF は `odom0` のみで動作するので壊れない（＝既定 true でも安全）。

---

## LiDAR 死角の実測と更新

20mm 角アルミパイプ 4 本による死角は取り付け位置・角度によって変わります。現場環境で正確に実測し、パラメータを更新してください。

```bash
# 1. ロボットを静止させ RViz2 で /scan を表示
ros2 run rviz2 rviz2
# LaserScan を追加し Fixed Frame を "laser_link" に設定

# 2. アルミ角柱が映る角度帯を読み取る
#    RViz2 の "Measurement" ツールで角度を計測
#    または:
ros2 run tf2_ros tf2_echo base_link laser_link  # フレームオフセット確認

# 3. perception_params.yaml を更新
#    例: 角柱が 43°〜47°, 133°〜137°, 223°〜227°, 313°〜317° の場合
```

```yaml
# src/th_bringup/config/perception_params.yaml
lidar_filter:
  ros__parameters:
    blind_angle_ranges:
      - 43.0   # 右前 開始
      - 47.0   # 右前 終了
      - 133.0  # 右後 開始
      - 137.0  # 右後 終了
      - 223.0  # 左後 開始
      - 227.0  # 左後 終了
      - 313.0  # 左前 開始
      - 317.0  # 左前 終了
```

```bash
# 4. 反映（ランタイムで変更も可能）
ros2 param set /lidar_filter blind_angle_ranges "[43.0, 47.0, 133.0, 137.0, 223.0, 227.0, 313.0, 317.0]"
```

---

## 配電盤座標の登録

地図作成後に RViz2 で各配電盤の前面座標（ロボットが停止する位置）を取得し、`panels.yaml` に登録します。

```bash
# RViz2 で "2D Pose Estimate" ツールを使い配電盤前に位置を指定
# → TF ツールで map 座標系の値を読み取る
ros2 topic echo /amcl_pose   # または
ros2 run tf2_ros tf2_echo map base_link
```

```yaml
# src/th_bringup/config/panels.yaml
panels:
  - id: "panel_01"
    name: "第1配電盤"
    x: 3.42        # 実測値を入力
    y: -1.15
    yaw: 1.5708    # 配電盤に向く方向 (rad)
```

`yaw` の値: 配電盤が北壁なら 0、東壁なら -1.5708（-π/2）、南壁なら 3.1416（π）、西壁なら 1.5708（π/2）。

---

## person_tracker 本番実装（human_kenchi ベース）

`person_tracker` の本番実装には
[`TAKA-MEER/human_kenchi`](https://github.com/TAKA-MEER/human_kenchi)（`sobits_follower` から
2D-LiDAR のみの脚検出・追跡部分を抜き出したワークスペース）を採用している。
`use_stub:=false` で以下のパイプラインが起動する。

```txt
/scan_filtered (死角マスク済み)
  → dr_spaam_ros (DR-SPAAM 脚検出, human_kenchi/2d_lidar_person_detection)
  → PersonTracker (leg モード, human_kenchi/multiple_sensor_person_tracking)
  → sobits_follower/multiple_sensor_person_tracking/following_position
  → person_tracker_bridge.py (th_perception)
  → /person/status (th_system_msgs/PersonStatus)
```

`person_tracker_bridge.py` が `following_position.status`
（`0=NO_EXISTS` / `1=EXISTS_LEG`）を `PersonStatus.is_lost` に変換する薄い変換ノード。
`th_ws/src/th_perception/scripts/person_tracker_bridge.py` を参照。

### 人検出の起動/停止（tracker_enabled、既定 OFF。brief-tracker-default-off）

DR-SPAAM は CPU 推論の負荷が大きい（活性中は CPU 約 300%）ため、常時起動ではなく
`/system/state.tracker_enabled` フラグ（`th_state`、既定 `false`）で起動/停止する。

```txt
/system/state (tracker_enabled)
  → dr_spaam_lifecycle_controller.py (th_perception。新規ノード)
      /dr_spaam/dr_spaam_ros/{change_state,get_state} (lifecycle_msgs) を発行
  → dr_spaam_ros のライフサイクル: UNCONFIGURED → (launch起動時に auto_configure) →
     INACTIVE ⇄ ACTIVE（activate/deactivate をこのノードが駆動）
```

- **`leg_detection.launch.py`** は DR-SPAAM を `auto_configure=true` / `auto_activate=false`
  で起動する（モデル読み込みは起動時に済ませ、推論は始めない）。`person_tracker`
  （`PersonTracker`、lifecycle_manager 配下）は変更していない — 常時 ACTIVE のまま
  `/scan_filtered` を購読し続ける。
- **`dr_spaam_lifecycle_controller.py`**（新規。`bringup.launch.py` の perception_real 分岐に
  常駐）が `/system/state` を購読し、`tracker_enabled` に応じて DR-SPAAM を
  activate/deactivate する。変化に反応するだけでなく 1 秒周期（`reconcile_period_s`）で
  実際の lifecycle 状態と突き合わせて合わせ直す（起動遅延・DR-SPAAM の `respawn`・
  サービス呼び出しの一時失敗を取りこぼさないため）。判断ロジックは
  `dr_spaam_lifecycle_controller_core.py`（純粋関数、ROS2 非依存）に分離。
- **`tracker_enabled` の状態遷移**は `th_state/tracker_policy.py` に集約（`state_manager.py`
  へモード名リテラルを持ち込まない N-1 のため）:
  - `tracker_autostop(mode)`: Spec-modes.md §9「動かさない」モード群（INIT/IDLE/MANUAL/
    TEACH_MANUAL/REPLAY/LINE/LEASH/OPCHECK/CALIB）へ遷移したら自動で `false` にする。
    `ESTOP`/`CARRY` は対象外（直前の値を継続）。
  - `tracker_off_denied(mode, state)`: SUMMON（全状態）・PREP/REGISTER では
    `/system/set_flag tracker_enabled=false` を拒否する（Spec-modes.md §5.1。
    理由キー `tracker_required`）。追従（FOLLOW/TEACH_FOLLOW）の自動起動は未実装のため
    このゲートには含まれていない。
- **止まっている間は「見失った」扱いにしない**: `person_tracker_bridge.py` は
  `tracker_enabled=false` の間 `/person/status` と `/person/targets` を強制的に
  `is_lost=true` / `lost_reason="disabled"`（`PersonStatus.msg` コメントが値の正本）/
  `confidence=0.0` にし、候補を空にする（`apply_disabled()`、
  `person_tracker_bridge_core.py`）。`evt.target_lost` の発行・自動選択・
  `set_target`/`clear_selection` effect の PersonTracker への転送もこの間は止める。
  下流（`wait_clear_gate` の退避待ち・`pin_registrar`・`summon_navigator`）は
  `is_lost` を見て安全側に倒れるため、`lost_reason` の値による分岐は追加していない。
- **WebUI**（S-20/S-21 対象選択タブ）は `parts/TrackerControl.jsx` が
  「人検出を開始」（OFF 時）／「人検出を停止」＋起動状態（ON 時。候補 0 件の間は
  「起動中…」）を出す。実体は `/system/set_flag`（`ros/useSetFlag.js`）。
  `modes/trackerControlPolicy.js` が `tracker_off_denied` と同じポリシーをコピーして
  ボタンを事前無効化するが、安全の正本はサーバ（th_state）側。

### 自機回転補償（2026-08-06 追加）

`PersonTracker` は追跡状態（KF の位置・速度、`previous_target_`、ロスト時の最終位置・速度、
操作者が指定した cold-acquire シード）を `target_frame_` = `base_link` 相対で保持する。この
座標系はロボットと一緒に回るため、**静止した試験員でも自機が角速度 ω で旋回すれば見かけ上
ω·d で流れる**。DR-SPAAM は CPU 推論で約 2Hz（1フレーム約 0.5 秒）しかないため、旋回中は
1フレームあたり ω·d·0.5 だけ見かけ位置が飛び、対応付けゲート `leg_tracking_range`（1.10m）を
超えて対象を取り落としていた。

`compensateEgoMotion()`（`multiple_sensor_person_tracker_component.cpp`）が検出フレームごとに
`odom → base_link` の変化から剛体変換を求め、対応付けの前に追跡状態を現フレームへ移す。
KF 側は `KalmanFilter::applyFrameTransform(R, t)` が位置 `p'=Rp+t`・速度 `v'=Rv`・
共分散 `P'=JPJ^T`（`J=blockdiag(R,R)`）で状態を移す。TF が引けない場合とオドメトリの不連続
（2m/2rad 超）は補償を見送り、基準姿勢を破棄して次フレームから取り直す。

**ゲート半径を広げて対処してはいけない**（docs/architecture.md「人物追跡」）。机・椅子の脚へ乗り移る誤追跡
（2026-07-11 実機で確認）が再発する。旋回による見かけの移動は補償で消すのが正で、ゲートは
試験員の実移動量に対して設定する。

本補償は `odom` の品質に依存するため、上記「IMU (DSR1603 / BNO055) 追加」の EKF 融合と対で成立する。

なお同時に、`KalmanFilter` の状態遷移行列が生成時の `dt`（0.033s）で組まれたきり更新されず、
`compute(dt, ...)` の `dt` が Q にしか渡っていなかった不具合を修正した。約 2Hz の実測間隔
（0.5秒）を 0.033 秒のステップで説明することになり速度推定が約 15 倍に膨れ、
`FollowingPosition.velocity` を入力とする遮蔽復帰ロジック（速度依存の coast 時間・出現点の
外挿・速度整合による同一人物判定）がいずれも機能していなかった。

human_kenchi 自体の3パッケージ（`multiple_observation_kalman_filter` /
`multiple_sensor_person_tracking` / `leg_detection_bringup`）は
`th_ws/src/` に直接コミットしている（vendoring）。**human_kenchi はプライベートリポジトリ**
のため Dockerfile から `git clone` できず（認証情報が必要）、`sllidar_ros2` と同じ
外部依存パターンが使えなかったための対応。upstream の更新を取り込む場合は、
アクセス権のあるアカウントで手動 clone し、該当3パッケージのディレクトリを
上書きコミットすること。

DR-SPAAM（`TeamSOBITS/2d_lidar_person_detection`, 公開リポジトリ）は引き続き Dockerfile で
`git clone` して colcon ビルドに含めている（`sllidar_ros2` と同じパターン）。

### DR-SPAAM 重みファイルの配置（初回のみ）

DR-SPAAM の学習済み重み（`ckpt_jrdb_ann_ft_dr_spaam_e20.pth`, 実測 約 30 MB。配布元
フォルダには他モデルの重みも含めて複数ファイルがあるが、`weight_file` パラメータの
既定値であるこのファイルだけあれば動く）は配布元（Google Drive）の都合上 Docker
イメージには含めていない。以下の手順で手動配置する。

1. [重みファイルをダウンロード](https://drive.google.com/drive/folders/1Wl2nC8lJ6s9NI1xtWwmxeAUnuxDiiM4W)
2. リポジトリルートの `th_ws/dr_spaam_weights/` に置く（`.gitignore` 対象、コミット不要）
3. `docker-compose.yml` の bind mount によりコンテナ内
   `/root/th_ws/install/dr_spaam_ros/share/dr_spaam_ros/weights/` に自動反映される
   （`docker compose run --rm` の使い捨てコンテナでも消えない。実機検証で
   このマウント先パスが正しいことを確認済み）

> **既知の問題（対応済み）**: 配布されているチェックポイントは GPU (CUDA) 保存の
> ため、CPU 専用機（`use_gpu:false`）では素の `torch.load` が
> `Attempting to deserialize object on a CUDA device` で失敗する。Dockerfile 内で
> `dr_spaam/detector.py` に `sed` で `map_location` を明示するパッチを当てて回避済み
> （upstream 未対応のため、DR-SPAAM を再取得・再ビルドする際は要再適用）。

### 動作確認

```bash
ros2 launch th_bringup bringup.launch.py \
  map_yaml:=<地図パス> \
  use_stub:=false

# パイプライン各段の確認
ros2 topic hz /dr_spaam/dr_spaam_detections
ros2 topic echo sobits_follower/multiple_sensor_person_tracking/following_position
ros2 topic echo /person/status    # is_lost が適切に切り替わるか
ros2 topic hz /person/status      # 10 Hz 以上発行されているか
```

`use_stub:=true` の場合は上記パイプラインは一切起動せず、`person_tracker_stub.py` のみが
`/person/status` を発行する。

### person_tracker（脚検知）だけを素早く動作確認する

`bringup.launch.py` は Nav2 や ESP32 ブリッジ等も一括起動するため、脚検知パイプライン
だけを素早く確認したい場合は以下を個別に起動する（コンテナ内・実機 LiDAR 直結時の例。
ネットワーク LiDAR の場合は 1. を省略しラズパイ側の /scan を使う）:

```bash
source /opt/ros/humble/setup.bash && source /root/th_ws/install/setup.bash

# 1. LiDAR (直結時のみ)
ros2 run sllidar_ros2 sllidar_node --ros-args   -p serial_port:=/dev/ttyUSB0 -p serial_baudrate:=256000   -p frame_id:=laser_link -p angle_compensate:=true -p scan_mode:=Standard &

# 2. 死角フィルタ
ros2 run th_perception lidar_filter.py &

# 3. DR-SPAAM + PersonTracker（単一LiDARなのでTF不要、target_frame=laser_link）
ros2 launch leg_detection_bringup leg_detection.launch.py   scan_topic:=/scan_filtered target_frame:=laser_link   scan_frame:=laser_link odom_frame:=laser_link   use_rviz:=false autostart:=true &

# 4. /person/status へのブリッジ
ros2 run th_perception person_tracker_bridge.py &

# 5. 確認
ros2 topic hz /dr_spaam/dr_spaam_detections
ros2 topic echo /person/status --once

# 6. 可視化: rviz2 で LaserScan(/scan_filtered)・PoseArray(/dr_spaam/dr_spaam_detections)
#    を追加、Fixed Frame は laser_link
```

`target_frame:=base_link`（本番と同じ設定）で確認したい場合は `robot_state_publisher` 等で
`base_link → laser_link` の TF を先に流しておくこと。

### チューニング

障害物の陰に隠れた際の再取得挙動は `th_ws/src/leg_detection_bringup/param/leg_tracker_param.yaml`
で調整する。主要パラメータは human_kenchi の README を参照。LiDAR 死角（アルミ角柱）による誤検出が
出る場合は `perception_params.yaml` の `blind_angle_ranges` を先に見直すこと
（DR-SPAAM の入力は `/scan_filtered` のため死角マスクが有効）。

---

## カメラ昇降システムとの連携（TBD）

現状は `AT_PANEL` 到着通知（`/panel_navigator/arrived`）のみ実装しています。カメラ昇降システム側の設計が確定したら以下を追加実装します。

| 追加が必要な実装 | 対応ノード | 優先度 |
| --- | --- | --- |
| `/panel_navigator/arrived` のメッセージ内容確定 | `panel_navigator.py` | 高 |
| 昇降完了通知の受信 → `complete_inspection` サービス呼び出し | `panel_navigator.py` | 高 |
| `AT_PANEL → MANUAL` 中断時の同期確認（遷移前 OR 非同期通知の選択） | `mode_manager.cpp` + `panel_navigator.py` | 中 |
| `AT_PANEL` 中の近接警告（近接検知のみ、移動なし） | `safety_monitor.cpp` または新規ノード | 中 |

---

## 新しいモードの追加方法（旧 FSM `mode_manager` の手順）

> **⚠ 現行の FSM は `th_state` です（2026-09-06）。** 新しいモード・遷移を足すときは
> `th_ws/src/th_state/config/*.yaml`（`transitions.yaml` / `attributes.yaml` /
> `mode_entry.yaml`）を編集し、`test_transition_table.py` で検証します。
> C++ を触る必要はありません。以下は旧 `mode_manager` の手順で、記録として残します。

実例: `FOLLOWING_MAPLESS`（MAP不要の軌跡追従モード）を追加した際の手順です。

```txt
1. th_system_msgs/msg/RobotMode.msg に定数を追加
   uint8 AUTO_PATROL = 8   # FOLLOWING_MAPLESS(7) の次の空き番号を使う

2. mode_manager.cpp の isTransitionAllowed() に遷移ルールを追加
   （FOLLOWING_MAPLESS の実装例: IDLE/MANUAL からのみ遷移可、
    MOVING_TO_PANEL 等の地図前提の遷移は含めない）
   case RobotMode::IDLE:
     return to == RobotMode::FOLLOWING ||
            to == RobotMode::AUTO_PATROL;
   sub_fault_ のフォルト強制 IDLE 判定にも新モードを追加すること（安全上必須）。

3. 新ノード auto_patrol.py を th_planning/scripts/ に追加
   /robot/mode を購読し AUTO_PATROL 中のみ動作する
   （既存ノードは無条件起動のまま常時併存させ、RobotMode の排他性で
    衝突を防ぐ。follow_planner.py / follow_planner_mapless.py が同じ
    パターン）

4. th_planning/CMakeLists.txt の install(PROGRAMS ...) に追加
   th_bringup/launch/bringup.launch.py と gazebo.launch.py に
   ノードエントリを追加

5. th_testing/test/test_mode_transitions.py に遷移テストを追加

6. web_ui/src/App.jsx（MODE 定数・ボタン・modeColor）と
   web_ui/src/hooks/useRosbridge.js（MODE_NAMES）に追加
   ※ ボタンは「運用」タブのモード操作カードに置く。画面は
      運用 / 準備 / 診断の 3 タブ構成（Spec-webui.md §3（旧 3 タブ構成））で、
      緊急停止・モード表示・接続状態・音声クレジットは
      タブ外の常時表示ゾーンに固定されている
```

新しいモードは常に「ESTOP からは IDLE のみ経由で復帰」「IDLE への安全側遷移を持つ」「フォルト発生時は IDLE へ強制遷移する」という設計方針に従ってください。

---

## WebUI 設定画面 S-50（パラメータ調整）

Spec-webui.md §3.15 の完成形。タブレット WebUI の **S-50 設定画面**（`web_ui/src/screens/S50Settings.jsx`）
から `follow_planner_mapless` の数値パラメータ、`lidar_filter.blind_angle_ranges`、
`slam_toolbox` のスキャンマッチ関連（再生の自己位置推定。WS-9W）を確認・変更できる。

**画面の位置づけ（WS-9X）**: S-50 は FSM のモードではなく **IDLE のサブ画面**。
S-01 メインメニューの「保守・設定」カードの「設定」ボタンから開く。`main.jsx` の
`Screens()` が `settingsOpen` フラグを持ち、`screens/screenRouting.js` の
`resolveScreen()` が「本来 S-01 を出す」ときだけ `S50` に差し替える。動作系モード
（`MODE_TO_SCREEN` にヒット）に入ると `settingsOpen` は無視され、かつ `main.jsx` が
自動で畳む → 走行中に設定画面がかぶることは構造上あり得ない。
タブは **一般**（上記パラメータ調整）/ **表示**（文字サイズ・`localStorage`。
`parts/fontScale.js` が `#app` の `--fs-user` を切り替える）/ **開発モード**
（開発モード ON/OFF。`parts/devMode.js` ＋ `ros/useDevMode.js`）。
**状態の正本は ROS 側**（`connectivity_checker` のパラメータ）で、画面は
`/system/dev_mode`（JSON）を購読して表示し、トグルは
`/connectivity_checker/set_parameters` を直接呼ぶ。`localStorage` と `?dev=1` は
見た目の即時反映のために残している。ON にしただけでは通常運用と同じで、
**選んだ項目だけが外れる**（2026-09-23 改定。Spec-safety.md §10）。`link` を外すと
**機器が揃っていなくても起動時の確認を通せる**（`connectivity_checker` が `evt.link_ok` を出す）。
`lidar_fault`・`scan_stop` は `safety_monitor`・`obstacle_limiter` が `/system/dev_mode` を
購読して反映する（LiDAR 無しの手動走行用。AUTO は止めたまま）。S-00 からも設定に入れる。
起動引数は `dev_mode:=true dev_ignore:=link,...`、走行中の切替は `ros2 param set /connectivity_checker dev_mode true`。

> 旧 `SettingsPanel.jsx`（ヘッダー ⚙ のオーバーレイ）は、WebUI の画面構成ベース
> 再構成（コミット `bbb86f2`）で `App.jsx` ごと孤立し表示されなくなっていた。
> WS-9X で S-50 として作り直し、`App.jsx` / `SettingsPanel.jsx` / `MapView.jsx` /
> `WheelSpeedView.jsx` / `VoiceDevPanel.jsx` を削除した。

### 構成

```
[screens/S50Settings.jsx]  ── ros/useTunableParams.js (useSystemState() の ros を使う小さいフック)
  │ getTunableParams()  ─── rcl_interfaces/GetParameters を対象ノードへ直接呼び出し（読み取り専用）
  │                          /follow_planner_mapless/get_parameters, /lidar_filter/get_parameters,
  │                          /slam_toolbox/get_parameters
  │
  │ applyTunableParam() ─── th_system_msgs/SetTunableParams
  │ saveTunableParams() ─── th_system_msgs/SaveTunableParams
  └───────────────────────► /config_manager/{set,save}_tunable_params
                                       │
                              [config_manager ノード]  (th_config_manager パッケージ)
                              - /robot/mode を購読。IDLE/MANUAL 以外は拒否
                              - set: 対象ノードの標準 set_parameters へフォワード
                              - save: 対象ノードの get_parameters で現在値取得
                                → yaml_writer.update_ros_params_yaml() で YAML へ書き戻し
```

- rosbridge は `rosbridge_websocket` 単体起動で **rosapi は起動していない**ため、
  `ROSLIB.Param`（rosapi 依存）ではなく `rcl_interfaces/srv/{Get,Set}Parameters` を
  素の `ROSLIB.Service` で直接呼んでいる（`web_ui/src/ros/useTunableParams.js` の
  `getTunableParams`/`applyTunableParam`/`saveTunableParams`）。`ParameterValue` の
  JS 変換は `web_ui/src/ros/paramCodec.js` に切り出し、観客ビューが使う
  `useRosbridge.js` と共用する（WS-9X）。TEST_MODE（e2e）では 3 関数とも即 reject し、
  rosbridge へは一切繋がない。
- **実行時反映と YAML 保存は別操作**。`applyTunableParam` は対象ノードへ即座に反映するが
  再起動で失われる。`saveTunableParams` は対象ノードの現在値を取得して YAML に書き戻す
  （設定パネルの「YAML に保存」ボタン）。
- `follow_planner_mapless.py` と `lidar_filter.py` は起動時に一度だけパラメータを読み、
  内部状態（`MaplessFollowParams` データクラス / `_blind_ranges`）にキャッシュしている。
  そのため両ノードには `add_on_set_parameters_callback` を追加し、`set_parameters` が
  呼ばれた際に内部状態を再構築するようにしてある。**新しいノードをチューニング対象に
  追加する場合、同様のコールバックが無いとライブ反映が機能しない**点に注意。
- **`slam_toolbox`（WS-9W）はランタイムのパラメータコールバックを持たない**（Karto の
  マッパーは起動時に確定）。`set_parameters` は値を rclpy のストアに保持するだけで
  その場では効かないが、`saveTunableParams` が `get_parameters`（＝保持された新値）を
  読んで `slam_params.yaml` へ書き戻す。WS-9S で「この経路で進む」のたびに
  slam_toolbox を respawn して `--params-file slam_params.yaml` を読み直すので、
  「変更 →『YAML に保存』→ 経路を選び直す」で新しい値が効く。パネルにその旨を表示する。
- YAML への書き戻しは `ruamel.yaml` の round-trip モードを使い、既存のコメント・
  キー順序を保持する（`th_config_manager/th_config_manager/yaml_writer.py`）。
  インデント設定 `yaml.indent(mapping=2, sequence=4, offset=2)` は
  `planning_params.yaml` / `perception_params.yaml` の実際の書式に合わせて検証済み。
- 変更は `IDLE` / `MANUAL` モード中のみ許可する。`S50Settings.jsx` は該当モード以外で
  入力を disabled にするが、`config_manager` ノード側でも `/robot/mode` を見て同じ判定を
  行う（UI の見た目だけに頼らないサーバー側の安全ガード）。S-50 自体は S-01（IDLE）
  からしか開けないので通常は常に editable。

### 新しいチューニング可能パラメータを追加する手順

```txt
1. th_config_manager/th_config_manager/tunable_targets.py の TUNABLE_TARGETS に追記
   （対象ノード名・YAML パッケージ/パス・ros__parameters のブロックキー・パラメータ名）

2. 対象ノードに add_on_set_parameters_callback が無ければ追加する
   （follow_planner_mapless.py / lidar_filter.py の実装を参照。パラメータが
    起動時に一度だけ内部状態へコピーされている場合は必須。
    slam_toolbox のようにコールバックを持てないノードは「保存 → 再起動で反映」
    になる旨をパネルに表示する）

3. web_ui/src/screens/S50Settings.jsx にフォーム項目を追加
   （MAPLESS_FIELDS / SLAM_FIELDS 等のフィールド定義配列にラベル・単位・入力レンジを追記。
    名前は tunable_targets.py と一致させる。test_tunable_targets.py が両者の一致を固定する）
```

対象拡大（`follow_planner`・`person_predictor`・Nav2 パラメータ・`panels.yaml` 等）は
docs/voice-and-audience.md §2 の未確定事項を参照。

---

## WebUI 観客向け表示（デモ展示用）

docs/voice-and-audience.md §1 の完成形を実装したもの。`?view=audience` を付けて開くと、操作 UI の代わりに
観客向けの 2 ペイン表示（左=センサが見る世界 / 右=ロボットの判断）がマウントされる。

```
web_ui/src/
  main.jsx                    ?view=audience でツリーごと分岐 (App か AudienceView か)
  mapGeometry.js              worldToCanvas / baseToWorld — MapView と共有
  audience/
    AudienceView.jsx          2ペインのシェル・レイヤトグル・キー 1〜6
    WorldCanvas.jsx           点群 + 脚検出候補 + 追跡対象 + 地図 + 経路 + 軌跡
    JudgementPanel.jsx        モード・人の認識・追従状態・実況ログ
    captionSink.js            音を鳴らさず字幕ログを作る (voiceQueue の代替)
```

### 設計上、崩してはいけない点

- **`main.jsx` で分岐する（App 内で分岐しない）。** 操作 UI のジョグ用 `setInterval`・音声・
  heartbeat が観客画面では起動しないことを構造で保証している。
- **`useRosbridge(url, { readOnly: true })` を必ず渡す。** publish を止める。特に
  `/manual/heartbeat` が二重に流れると MANUAL のハートビート源が観客画面にも依存する。
- **`captionSink.js` から `voiceQueue.js` / `audioPlayer.js` を import しない。** 観客画面は
  ROS2 スタックのホスト機で動くため、ここから音が出ると docs/voice-and-audience.md §2.1/§2.2 の
  「ロボット側スピーカーは持たない」に反する。import しないこと自体が保証になっている。
- **地図が無いときはロボット中心表示へフォールバックする。** 主運用の FOLLOWING_MAPLESS は
  地図作成を開始するまで `/map` が流れない。`WorldCanvas.jsx` の `makeProjector()` が
  地図あり / なしの座標系差を吸収しているので、描画本体は分岐を持たない。

### 表示端末

ROS2 スタックのホスト機（現行構成では PC 側。ラズパイは LiDAR と ESP32 シリアルのみ）で
localhost 配信を開き、その映像出力をディスプレイへ回す。`useRosbridge` の既定 URL は
「ページを配信しているホストの 9090」なので、localhost 配信なら rosbridge 接続も localhost に
閉じ、ESP32 SoftAP の帯域を使わない。

`/map` は観客画面側のみ `throttle_rate: 2000` で購読し（`mapThrottleMs` オプション）、
描画は `requestAnimationFrame` で約 10fps に制限してホスト機の CPU を空けている。

---

## パラメータチューニングガイド

上記の WebUI 設定パネルで調整できるパラメータ（follow_planner_mapless の数値パラメータ全数、
lidar_filter.blind_angle_ranges、slam_toolbox のスキャンマッチ関連）は、以下の CLI 手順の
代わりにタブレットから直接変更できる。

### 追従ロジック — FOLLOWING（planning_params.yaml の `follow_planner`）

```txt
lookback_distance: 1.0m
  → 追従がロボットに近づきすぎる場合は大きく（1.5m 等）
  → 追従の反応が鈍い場合は小さく（0.7m 等）

d_prepare: 3.0m
d_evade: 2.0m
distance_hysteresis_m: 0.2m
  → d_prepare/d_evade の差が PREPARE 状態の距離帯の広さ
  → distance_hysteresis_m がハンチング防止幅。ハンチングが観測されたら大きく（0.4m 等）
  → 退避が早すぎる/遅すぎる場合は d_evade を調整

evade_scan_directions: 16
evade_scan_max_dist: 3.0m
retreat_check_clearance: 0.5m
  → 退避方向が不自然な場合は evade_scan_directions を増やして分解能を上げる
  → 狭所で退避不可（stop）が頻発する場合は retreat_check_clearance を小さく

retreat_speed: 0.15 m/s
  → 退避が遅すぎる/速すぎる場合に調整（通常追従速度の50〜70%が目安）
```

### MAP不要追従ロジック — FOLLOWING_MAPLESS（planning_params.yaml の `follow_planner_mapless`）

```txt
lookback_distance: 1.0m
  → follow_planner と同様の目安

stop_distance: 1.0m
resume_distance: 1.3m
  → 差（0.3m）がハンチング防止幅。頻繁に停止/再開を繰り返す場合は差を大きく
  → 停止が遅すぎる場合は stop_distance を大きく

obstacle_check_distance_m: 1.0m
obstacle_check_half_width_deg: 20.0°
  → 障害物での停止が頻発する場合（誤検知）は距離・角度幅を小さく
  → 停止が遅い（間に合わない）場合は obstacle_check_distance_m を大きく

v_max: 0.3 m/s
  → 走行速度の上限。現場の安全要件に応じて調整

max_linear_accel_mps2 / max_linear_decel_mps2
max_angular_accel_rad_s2
  → 急加減速・急旋回で機体が揺れる場合は小さく(滑らかになるが反応は遅くなる)
  → 追従が遅れて感じる場合は大きく(ただし機体の実際の加減速性能を超えないこと)
```

### フォルト検知タイムアウト（safety_monitor.yaml）

```txt
lidar_timeout_ms: 500ms
esp32_timeout_ms: 500ms
  → 電磁ノイズ・ジッタによる誤検知が多い場合は大きく（800ms 等）
  → 故障への反応が遅い場合は小さく（300ms 等）
  → ESP32 ウォッチドッグ(300ms)よりは必ず大きく設定すること

startup_grace_sec: 3s（シミュレーションでは safety_monitor_sim.yaml で 7s に上書き）
  → 起動直後のタイムアウト誤検知を抑制する猶予時間
  → Gazebo の spawn_delay(4.5s) + 初期化時間を考慮してシミュレーションでは大きく設定する
```

### ESP32 PID ゲイン（config.h）

```txt
初期値: Kp=80-100, Ki=30, Kd=8
チューニング手順:
  1. Ki=0, Kd=0 で Kp のみ調整 → 振動しない最大値を探す
  2. Ki を少しずつ増やして定常偏差を減らす
  3. Kd を増やして過渡応答を改善する
  4. 左右で別々に調整（旋回精度に影響する）
```

---

## トラブルシューティング

### ロボットが動かない

```bash
# 1. E-Stop が解除されているか確認
ros2 topic echo /safety/estop   # false であるべき

# 2. twist_mux の出力を確認
ros2 topic echo /cmd_vel        # ゼロでないか

# 3. ESP32 との通信を確認
ros2 topic hz /esp32/wheel_feedback  # 10 Hz 程度で来ているか

# 4. モードを確認
ros2 topic echo /robot/mode     # FOLLOWING/MANUAL であるべき
```

### 追従がぎこちない（ハンチング）

```bash
# デッドゾーンを広くする（FOLLOWING）
ros2 param set /follow_planner goal_deadzone_m 0.5

# 状態遷移のヒステリシス幅を広くする（FOLLOWING）
ros2 param set /follow_planner distance_hysteresis_m 0.4

# 停止/再開のヒステリシス幅を広くする（FOLLOWING_MAPLESS）
ros2 param set /follow_planner_mapless resume_distance 1.6
```

### LiDAR が誤認識する

```bash
# 死角フィルターのパラメータをランタイムで調整
ros2 param set /lidar_filter blind_angle_ranges \
  "[43.0, 47.0, 133.0, 137.0, 223.0, 227.0, 313.0, 317.0]"

# /scan と /scan_filtered を同時に RViz2 で比較
```

### ラズパイの CPU が足りない / LiDAR が遅い・落ちる

**まず `rplidar_node` の CPU を見ること。**このドライバは正常時でも
**1 コアの約 80 % を食う**（実測 2026-08-20・Raspberry Pi 4 Model B ＠1.5 GHz、
`scan_mode: Standard`）。「重いから壊れている」のではなく**平常運転がこれ**なので、
他の原因を探す前にこの前提を思い出すこと。

```bash
ssh mirs2602@192.168.5.1 'ps -o pid,etimes,time,pcpu,comm -p $(pgrep -f rplidar_ros/rplidar_node)'
# → %CPU 80 前後が「正常」。100 を超えていたら別の異常
```

**内訳（実測）**: ユーザ時間 14.2 % に対し**システム時間 67.2 %**。計算ではなく
**syscall で潰れている**。`strace -c` 3 秒で `futex` 22377 回・`read` 7026 回・
`ioctl` 7052 回＝**毎秒およそ 12000 回**。25.6 KB/s（256000 baud）を読むだけの
仕事としては 1〜2 桁多い。

| 症状 | 原因 |
| --- | --- |
| `read` 1 回が約 11 バイト | バッファリングせず小刻みに読んでいる |
| `ioctl` が `read` と 1 対 1 | 読む前に毎回 `FIONREAD` で残量を問い合わせている |
| `futex` が最多（毎秒 7459・うちエラー 2748） | SDK が読み取りスレッドからサンプル単位でイベント通知している |

**原因は Slamtec SDK / `rplidar_ros` の実装**であって設定ではない。`scan_mode` を
`DenseBoost` から `Standard` に落としてもこの値。直すなら upstream に手を入れるか、
`termios` の `VMIN`/`VTIME` でまとめ読みさせる方向になる。

**2026-08-20 時点では実害を確認していない**（ラズパイ AP ch1 で受信ギャップは
max 300 ms・跳ね 1 回まで改善している。詳細は
[AP選定検証レポート](archive/AP選定検証レポート.md) §7.1・§8.3、測定データは `th_ws/data/meas05/`）。**余裕を食っている
だけ**なので未着手。ただし Nav2・SLAM・教示再生などラズパイ側の負荷が増えたときは
**まずここを疑う**こと。4 コアのうち 1 コアが既に埋まっている。

### `pi_serial_relay` が頻繁に再接続する (2026-09-05 シリアル化後)

ESP32 はもう WiFi/WebSocket を持たない。再接続が起きているのはラズパイの
`pi_serial_relay` ⇔ PC の `esp32_bridge` 間（WebSocket）である。詳細な切り分け
手順は [network.md](network.md)「`pi_serial_relay` が WS に繋がらない」
「ESP32 と `pi_serial_relay` の間が繋がらない」参照。要点だけ:

```bash
# esp32_bridge 側の接続ログ
ros2 topic echo /rosout | grep esp32_bridge

# pi_serial_relay 側のログ (ラズパイで)
ssh mirs2602@192.168.5.1 'journalctl -u rpi-serial-relay -f'

# esp32_bridge の接続先 (esp32_ws_host/esp32_ws_port) がラズパイの
# pi_serial_relay の --ws-port と一致しているか、到達できるかを確認

# ウォッチドッグタイムアウトを確認 (無変更)
# config.h: WATCHDOG_MS が通信周期より十分大きいか確認
```

### Nav2 が経路を計画できない

```bash
# costmap を RViz2 で確認
ros2 run rviz2 rviz2
# /local_costmap/costmap と /global_costmap/costmap を表示

# ロボットの位置推定を確認
ros2 topic echo /odom | head -20

# SLAM のマッチング状態確認
ros2 topic echo /slam_toolbox/scan_matched
```
