# TH システム — 配電盤上部確認ロボット 移動機構

配電盤の上部を確認するロボットのうち、**移動に関わるすべて**を受け持つ。保管場所と試験場の往復（教示・教示再生）、
試験場内の地図作成と配電盤の登録、配電盤の前への移動、始業点検・校正、異常時の停止までを含む。
試験員はタブレットの WebUI だけで操作する。測定機能（fk-system。別リポジトリ）の指示で動く自律測定も受け持つ。

ESP32(モーター制御)+ ラズパイ(Wi-Fi AP・LiDAR・ESP32 の中継)+ PC(ROS2 Humble / Docker)の 3 台構成。
ESP32はラズパイへUSB-UARTで直結し、WiFiは使わない(2026-09-05〜)。

```txt
ラズパイ (Wi-Fi AP + LiDAR配信 + pi_serial_relay)   192.168.5.1
  │  SSID th-rpi-5g (5GHz)    … PC 用（屋内のみ）
  │  SSID th-rpi-ap (2.4GHz)  … UnitV2（カメラ）・昇降機の ESP32 用。屋外では PC もこちら
  ├── USB-UART ── ESP32 (駆動用)   (WiFi不使用。シリアル直結のみ)
  └── RPLIDAR S1 → rplidar_ros → /scan (ROS_DOMAIN_ID=10, frame_id=laser_link)

PC (Ubuntu + Docker)   192.168.5.50 固定（ラズパイの時刻源）
  屋内: USB ドングル AIC8800 → th-rpi-5g（ロボット専用）／ 内蔵 Intel wlo1 → インターネット
  屋外: 内蔵 Intel wlo1 → th-rpi-ap（ap_band_switch.sh outdoor。インターネットは切れる）
  esp32_bridge がラズパイの :8766 へ接続しに行く（先着 1 台。他の PC は 409 で断られる）
```

> **屋内のロボット回線は AIC8800 ドングル（5GHz）。**このドングルは 2.4GHz では使わない
> （ロス 18% / RTT 最大 970ms で ESP32 が切れ続けた）。5GHz は電波法で屋外では使えないので、
> 屋外では内蔵 Intel で 2.4GHz につなぐ。
>
> 構成の詳細・切り替え・復旧手順は [docs/network.md](docs/network.md)。


| レイヤー         | 実装                                                         |
| ------------------ | -------------------------------------------------------------- |
| ハードウェア制御 | ESP32 (PlatformIO + シリアル直結, PID+FF 速度制御)           |
| ラズパイ中継     | `pi_serial_relay` (シリアル ⇔ WS サーバー :8766)             |
| ROS2 ブリッジ    | `th_esp32_bridge` (WS クライアント・オドメトリ)              |
| 安全管理         | `th_safety` (safety_monitor・**obstacle_limiter**・jog_gate) + `twist_mux` |
| 状態管理         | `th_state` (state_manager。**現行の FSM**) ／ `th_mode_manager` (旧 9 モード FSM。併存中) |
| 教示・教示再生   | `th_planning` (route_recorder / replay_runner) + `th_config_manager` (slam_control) |
| 試験場内         | `th_onsite` (pin_registrar / venue_navigator)                |
| 始業点検・校正   | `th_maintenance` (opcheck_runner / calib_runner)             |
| 測定機能との接続 | `th_measure` (measure_link / measure_clearance / measure_adjuster) |
| 認識             | `th_perception` + DR-SPAAM 脚検知 (human_kenchi)             |
| パラメータ       | `th_params` (registry.yaml から生成・監査)                   |
| ナビゲーション   | Nav2 + SLAM Toolbox + robot_localization                     |
| UI               | React + rosbridge WebSocket                                  |

> 人物追従の旧実装（`th_planning` の `follow_planner` 系）は `/cmd_vel_retreat` へ publish しており、
> **`twist_mux` がもう購読していないため、退避・捜索の出力は捨てられる**。旧 FSM を追従に切り替えても `state_manager` は
> `IDLE` のままで速度上限が `stop` なので、機体は進まない（[docs/architecture.md](docs/architecture.md)）。

---

## 毎回の起動手順

前提: 初回セットアップ([docs/setup.md](docs/setup.md))済み。**手順の正は [docs/使い方.md](docs/使い方.md) §1・§2**（ここは要約）。

```bash
# ① 機体（ESP32・ラズパイ）の電源 ON。屋内は PC に AIC8800 ドングルを挿す（数秒で th-rpi-5g につながる）
nmcli -t -f DEVICE,CONNECTION dev | grep wlx6c1ff789d5d4   # th-rpi-5g-aic ならつながっている
ping -c3 192.168.5.1                   # ラズパイ (AP 兼 LiDAR 兼 ESP32中継)
# 屋外では 5GHz を使えない: bash th_ws/scripts/ap_band_switch.sh outdoor（屋内に戻ったら indoor）

# ② th_ws/ にて起動（ラズパイの確認 → コンテナ → bringup → WebUI の配信を 1 コマンドで）
cd th_ws
./start.sh                     # 既定は stage:=4（教示再生も試験場内デモもこれで動く）
./start.sh stage:=1            # 教示再生だけの軽い起動
# 止めるときは Ctrl-C（launch に INT を送って子ノードごと止める）
```

> Windows + WSL2 の PC で動かす場合（本線ではない）は
> [docs/setup.md 付録 A](docs/setup.md#付録-a-windows--wsl2-の-pc-で動かす場合)。

タブレットは `http://192.168.5.50:5173` を開く（`start.sh` が表示する）。
**S-00「接続確認」で必須の機器がすべて ✓ になり、「メインメニューへ」が押せれば正常。**
起動直後の `[FAULT]` は 1〜2 分で `[FAULT CLEARED]` になる。コマンドで確かめるなら
`ros2 topic echo /system/state --once` が `mode: IDLE`（[docs/使い方.md §2](docs/使い方.md#2-起動後の健全性確認)）。
モードはタブレットのメインメニューで切り替える。
`start.sh` を使わない切り分け用の手作業手順は
[docs/使い方.md §1-4](docs/使い方.md#1-4-startsh-を使わずに起動する不具合の切り分け用)。

うまくいかない時の早見表:


| 症状                                     | 対処                                                                                            |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| AP に繋がらない / ping 不可              | ラズパイの起動直後なら 1 分待つ（5GHz の AP が上がるまで）→ ドングルを挿し直す →[docs/network.md](docs/network.md)「復旧手順」 |
| LIDAR_LOST が消えない                    | ラズパイの rplidar 再起動・時刻ズレ確認 →[docs/network.md](docs/network.md)                    |
| ESP32_DISCONNECTED が消えない            | ラズパイの `rpi-serial-relay` が動いているか、別の PC の制御系が先に繋いでいないか（409）→[docs/network.md](docs/network.md) |
| CLI がトピックを見つけない・部分的に不通 | `docker restart th_robot` してから `./start.sh` をやり直す                                     |
| 地図が生成されない/ノイズだらけ          | PC の時刻ズレ →[docs/setup.md §4](docs/setup.md#4-pc-時刻同期ラズパイへ時刻を配る)            |
| それ以外                                 | [docs/使い方.md §7「困ったとき」](docs/使い方.md#7-困ったとき)                                 |

---

## ドキュメント目次


| やりたいこと                                             | ドキュメント                                          |
| ---------------------------------------------------------- | ------------------------------------------------------- |
| **実機を動かす（起動・手動走行・教示・再生・試験場内・点検・校正・困ったとき）** | **[docs/使い方.md](docs/使い方.md)**（図解版は [docs/manual/](docs/manual/README.md)） |
| **次の実機試験で何を確かめるか**（貯め置き）            | **[docs/試験項目.md](docs/試験項目.md)**              |
| これまでの実機試験の記録                                 | [教示再生走行試験](docs/教示再生走行試験.md)・[試験場内動作試験](docs/試験場内動作試験.md)・[試験項目アーカイブ](docs/試験項目アーカイブ/README.md) |
| 安全性の検証結果（確認期の実機試験。安全性の証明の材料）   | [docs/安全性の検証結果.md](docs/安全性の検証結果.md)  |
| システムの完成形（仕様書）                               | [docs/plan/spec/README.md](docs/plan/spec/README.md)  |
| バグ報告・要望・仕様変更の提案をしたい                  | [GitHub Issues](https://github.com/TAKA-MEER/th-system/issues/new/choose)（誰でも読めるので機密は書かない） |
| 実装の進め方と進み具合                                   | [docs/plan/ImplementationPlan.md](docs/plan/ImplementationPlan.md) |
| 新しい PC/ラズパイ/ESP32 で環境を作る                    | [docs/setup.md](docs/setup.md)                        |
| ネットワークの仕組み・通信トラブルの復旧                 | [docs/network.md](docs/network.md)                    |
| ESP32 ファームの書き込み・PID チューニング               | [docs/esp32.md](docs/esp32.md)                        |
| **自分の PC のシミュレーションで動かして、不具合を探す** | **[docs/シミュレーションの始め方.md](docs/シミュレーションの始め方.md)**（`sim.cmd` を開くだけ） |
| Gazebo シミュレーションで検証する                        | [docs/simulation.md](docs/simulation.md)              |
| テストを実行する・追加する                               | [docs/testing.md](docs/testing.md)                    |
| 内部設計・パラメータ調整・機能追加                       | [docs/architecture.md](docs/architecture.md)          |
| 音声アナウンス・観客向け表示                             | [docs/voice-and-audience.md](docs/voice-and-audience.md) |
| 音声アナウンスのクレジット・利用条件                     | [docs/voice-credits.md](docs/voice-credits.md)        |
| 音声の話者を聞き比べて選ぶ                               | [docs/voice-audition/](docs/voice-audition/README.md) |
| 陳腐化した資料（旧 VISION.md・旧 operation.md など）     | [docs/archive/](docs/archive/README.md)               |

---

## クレジット

音声アナウンスの音声合成に **VOICEVOX Nemo**（[https://voicevox.hiroshiba.jp/nemo/](https://voicevox.hiroshiba.jp/nemo/)）を使用しています。

利用条件・遵守事項の詳細は [docs/voice-credits.md](docs/voice-credits.md) を参照してください。

---

## モードとフォルト

モードは現行の FSM（`th_state` の `state_manager`。`/system/state`）の 18 モード。
一覧と画面の表示名は [Spec-webui.md §8.1](docs/plan/spec/Spec-webui.md#81-モードの表示名この表が正)、
遷移は [Spec-modes.md](docs/plan/spec/Spec-modes.md)。
フォルトが出たときの画面と対処は [docs/使い方.md §3-5](docs/使い方.md#3-5-非常停止の窓と異常の窓が出たら)・
[§7](docs/使い方.md#7-困ったとき)、フォルトの定義と止め方は [Spec-safety.md](docs/plan/spec/Spec-safety.md)。

フォルトを検知すると `safety_monitor` が `twist_mux` をロックし（下位の速度指令を捨てて黙らせる）、
`obstacle_limiter` と `esp32_bridge` が 0 を送って止める（検知から 100ms 以内）。
最後の保証は ESP32 のウォッチドッグ（速度指令が 600ms 途絶えたら止まる）。

---

## ディレクトリ構成

```txt
th-system/
├── README.md                     # 本書 (毎回の起動手順・目次)
├── CLAUDE.md / AGENTS.md         # 開発エージェント向けの作業規則
├── PRODUCT.md                    # WebUI の設計作業のための要約
├── docs/                         # 詳細ドキュメント (上記目次。陳腐化した資料は docs/archive/)
└── th_ws/
    ├── Dockerfile / docker-compose.yml / setup.sh / start.sh
    ├── esp32/                    # ESP32 ファームウェア (PlatformIO)
    ├── udev/ / scripts/ / data/ / audio/ / dr_spaam_weights/
    ├── src/                      # ROS2 ワークスペース
    │   ├── th_system_msgs/       # カスタム型 (SystemState・FaultStatus・RouteStatus・Pin・WheelFeedback など)
    │   ├── th_esp32_bridge/      # ESP32 ↔ ROS2 (ラズパイの中継へ WebSocket で接続・オドメトリ)
    │   ├── th_safety/            # safety_monitor・obstacle_limiter・jog_gate（twist_mux の設定は th_bringup の params_generation.py が生成）
    │   ├── th_state/             # state_manager (現行 FSM)・connectivity_checker・fault_recorder・speaker_announcer
    │   ├── th_mode_manager/      # 旧 9 モード FSM (併存中)
    │   ├── th_config_manager/    # config_manager・slam_control (地図セッション)・map_freezer
    │   ├── th_params/            # registry.yaml → 各ノードのパラメータ生成・監査
    │   ├── th_perception/        # lidar_filter・person_tracker_bridge・person_predictor・stub
    │   ├── th_planning/          # route_recorder・replay_runner（教示再生）・panel_navigator・
    │   │   │                     # summon_navigator・follow_planner(_mapless)（旧設計）・teleop
    │   │   └── th_planning/      # ROS2 非依存のコアロジック (pytest 対象)
    │   ├── th_onsite/            # pin_registrar・venue_navigator・wait_clear_gate（試験場内）
    │   ├── th_maintenance/       # opcheck_runner・opcheck_auto（始業点検）・calib_runner（校正）
    │   ├── th_measure/           # measure_link・measure_clearance・measure_adjuster（測定機能との接続）
    │   ├── th_calibration/       # オドメトリキャリブツール
    │   ├── th_description/       # URDF (base_link→laser_link 等の TF)
    │   ├── th_bringup/           # launch・地図・パラメータ YAML
    │   ├── multiple_*/ leg_detection_bringup/   # vendored (human_kenchi)
    │   └── th_testing/           # 単体・統合テスト
    └── web_ui/                   # React タブレット UI (roslib ローカル同梱)
```
