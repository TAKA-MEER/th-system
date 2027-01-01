---
name: th-ros-code
description: th-system の ROS2 ノード・パラメータ・launch・メッセージを書く／直すときの落とし穴と場所の一覧。rclpy の declare_parameter、registry.yaml と生成 yaml、QoS、TF、twist_mux の設定、Nav2 の TF 停滞、pyserial、新しいスクリプトの実行権限を扱うときに読む。
---

# ROS2 の実装の落とし穴と場所

## rclpy・launch

- **rclpy の `declare_parameter` は既定値の型で決まり、params ファイルの INTEGER↔DOUBLE を変換しない。**registry の `value: 300` は生成 yaml に整数で載るので、ノード側で `300.0` と宣言すると**本番の bringup でだけ**起動時に `InvalidParameterTypeException` で落ちる（launch には `process has died` が 1 行出るだけ）。2026-10-02 に `opcheck_runner` がこれで起動せず、始業点検の MOTOR が指令を一切出さなかった。ノード試験は dict で上書きすると本番の経路を通らないので、**生成 yaml を先に渡してから dict で上書きする**。`test_maintenance_param_types.py` が保守系ノードの型を生成 yaml と突き合わせる。
- **rclpy(Humble) で `declare_parameter(name, [], descriptor)` は既定値 `[]` を `BYTE_ARRAY` と推論し、`descriptor.type` を無視する。** そのため非空の `DOUBLE_ARRAY` を params ファイルや `ros2 param set` で渡すと `InvalidParameterTypeException: expecting type 'BYTE_ARRAY'`（または `Wrong parameter type, expected 'Type.BYTE_ARRAY'`）で弾かれ、**ノードが起動失敗する**。C++ 側は `std::vector<double>{}` で型が確定するので踏まない。対処は `ParameterDescriptor(dynamic_typing=True)`（`type=` は付けない）。これで「空既定のまま override 無し」「非空 override で起動」「空→非空のライブ `set_parameters`」の 3 ケースすべて通る。2026-09-09 に `lidar_filter` の `blind_angle_ranges` を死角校正で非空にしたとき実機で起動失敗して発覚（`f5c347e` 以降）。空配列 override 自体を生成 yaml へ書かない対処（`params_generation.sanitize_node_params()`）は別問題（`rcl_yaml_param_parser` が空配列 override を扱えない）なので従来どおり残す。
- **launch の `Node(parameters=[生成 yaml, {'x': …}])` の辞書は、同じ項目が生成 yaml にあると rclpy のノードでは効かない。**辞書は `/**` で書かれ、ノード名つきの値が勝つ（2026-12-25。`depth_map` で実測）。生成 yaml に無い項目だけを辞書で渡すか、yaml の方を書き換える。
- **rclpy のノードで `self._clock`・`self._timers`・`self._parameters`・`self._context` などの名前を使わない。**`Node` の内部変数を上書きし、`create_timer` などで落ちて起動しない（2026-12-17 に `route_recorder` の初稿で発生。ホストの試験は全部緑で、ノードを起動する試験だけが見つけた）。
- **rclpy（Humble）でメッセージの `uint8[]`（`Image.data` など）に `bytes` を入れると、1 バイトずつ範囲を検査して 81 万バイトで約 0.5 秒かかる。**`array.array('B', ...)` で入れると検査を飛ばす（2026-12-23。ラズパイの深度の送信が 1.9fps に詰まり、直すと 30fps）。
- **センサのストリーム（`/scan` など）は必ず `qos_profile_sensor_data`（BEST_EFFORT）で購読する。**RELIABLE で購読すると 1 件も届かない。2026-09-01 に `/scan` は 10Hz 出ているのに `/scan_filtered` が無音になった（`lidar_filter` の RELIABLE 購読と、存在しないサブネットを指すユニキャストピアの FastDDS プロファイル。いまはマルチキャストで探索する）。経緯は `docs/network.md`「`/scan` は 10Hz 出ているのに `/scan_filtered` が無音」。

## TF・Nav2・設定・シリアル

- **`map`・`odom` の z=0 は床ではなく `base_link` の高さ**（EKF が `odom → base_link` を結ぶため、`map → base_footprint` の z は −0.10）。高さのある点を `map` に置くときは TF の z を使わず、x・y・向きだけで床を z=0 にする（2026-12-25。3D 地図が 10 cm 下がり、天板が消えて見えた）。
- **Nav2 の controller_server だけ `Transform data too old when converting from map to odom`（Transform time が固定）でその場旋回する不具合の真因は `ros-humble-tf2-ros 0.25.23` の ABBA デッドロック**（2026-10-14 に gdb で確定。0.25.24 で修正）。Dockerfile が `ros-humble-tf2*` を 0.25.24 以上に揃え、届かなければビルドを止める。古いイメージのコンテナは `dpkg -l | grep ros-humble-tf2` で確かめる。**このデッドロックで固まった launch は `kill -INT`（2 回）でも各ノードへの TERM でも抜けない**ので、自分で起こしたコンテナごと ID で止める（2026-12-10）。再発したらコンテナに `gdb` があるので `gdb -p <pid> -batch -ex "thread apply all bt 25"` でスタックを採る（コンテナは privileged）。
- **実際に効く twist_mux の設定は `th_safety/config/twist_mux.yaml` ではなく、`th_bringup/launch/params_generation.py` の `TWIST_MUX_STRUCTURE` から生成される `data/generated/twist_mux.yaml`。**静的な方を書き換えても挙動は変わらない（2026-09-28。故障注入 6 の変異チェックで判明）。
- **pyserial の `ser.read(size)` は `timeout` の間「`size` バイト溜まるまで」待ち続ける実装**であり、`size > 1` に有限 `timeout` を組み合わせると必ず `timeout` の粒度で足止めされる固定ポーリングになる。ESP32 側が 100ms 周期で送信しているのに `pi_serial_relay.py` が `ser.read(4096)` を `timeout=0.05` で呼んでいたところ、2 つの周期がビート（うなり）を起こして `/esp32/wheel_feedback` が毎周期バースト受信になった（2026-09-05 実機で発覚。教示再生のふらつき増加の原因だった）。低遅延・低ジッタが要る受信は `ser.read(1, timeout=None)`（無期限待ち）→即座に `ser.in_waiting` 分だけノンブロッキングで追い読み、の2段構えにする。

## git と実行権限

- **このリポジトリは `core.fileMode = false`。`chmod +x` しても git の index に反映されない。** 新しく実行するスクリプト（`install(PROGRAMS ...)` に載せるもの）を追加したら `git update-index --chmod=+x <path>` を明示的に叩くこと。忘れると **git 上は 100644 のまま**で、`colcon build` は成功しテストも通るのに、実機の launch だけが `executable '<name>' not found on the libexec directory` で落ちる。`--symlink-install` では install 先がソースへのシンボリックリンクになるため、CMake の `install(PROGRAMS)` が付けるはずの実行権限が効かず、ソース側の権限がそのまま runtime に出るのが理由。**エラー文言が「見つからない」なので権限だと気づけない**（2026-09-03 に `map_downsampler.py` で実際に踏んだ）。`test_installed_scripts_executable.py` が再発を止める。
- `th_ws/esp32/.vscode/extensions.json` は **`.gitignore` に載っているのに tracked** という状態で、内容もモードも index と一致しているのに `git status` に `M` が出続けることがある（index の stat キャッシュが NTFS 時代の古いサイズを持っているため）。`git diff` が空なのに `M` が消えないときはこれ。`git add -f <path>` で解消でき、内容が同じなので差分はステージされない。

## カスタムメッセージ型（th_system_msgs）

- `SystemState.msg` — 現行 FSM の状態（`/system/state`）。`mode`・`state` は文字列。ゾーン・非常停止・自動ブレーキ・速度上限・未保存の種別なども載る（各フィールドの意味は .msg のコメントが正）
- `RobotMode.msg` — 旧 FSM の mode (uint8)。定数 INIT=0, IDLE=1, FOLLOWING=2, MOVING_TO_PANEL=3, AT_PANEL=4, MANUAL=5, ESTOP=6, FOLLOWING_MAPLESS=7, SUMMONING=8
- `PersonStatus.msg` — `position`（ロボット base_link 基準の相対座標 m）, `confidence`, `is_lost`, `lost_reason`
- `FaultStatus.msg` — `active`, `fault_type`（`LIDAR_LOST` / `ESP32_DISCONNECTED` / `LIMITER_DEAD` / `DRIVE_RUNAWAY` など。一覧は .msg のコメント）, `severity`（`RECOVERABLE` / `CRITICAL`）
- `WheelFeedback.msg` — ESP32 から届く左右ホイール実速度(`/esp32/wheel_feedback`)。指令値側にも同型を再利用し `/esp32/wheel_cmd_speed`(esp32_bridge が `/cmd_vel` から計算)として発行、WebUI の速度表示カードで指令vs実測を比較する
- 状態 publish 3種（`FollowStatus` = `/follow/status`、`SearchStatus` = `/person/search_status`、`SummonStatus` = `/summon_navigator/status`）— 旧設計の追従・捜索・呼び寄せの内部状態。音声アナウンスと WebUI 表示のトリガ源。**state / reason / phase の文字列定義は各 .msg のコメントが正**なので、写像を書くときは必ずそちらを見る

## パラメータファイルの場所

**値の出どころは `th_params/config/registry.yaml`。**起動時に `params_generation.py` が registry に S-50 で保存した上書き（`th_ws/data/params/overrides.yaml`）と校正の結果を重ねて `th_ws/data/generated/<ノード名>.yaml` を書き、bringup はそれを下の静的な yaml の**後段に重ねる**（同じキーは生成物が勝つ）。値を変えるなら registry を直す。

| 対象 | 静的なファイル（土台） |
|------|---------|
| 旧設計の追従・盤移動・呼び寄せ | `th_bringup/config/planning_params.yaml` |
| オドメトリ融合（EKF） | `th_bringup/config/ekf_params.yaml`（IMU有効・既定） / `ekf_params_no_imu.yaml` |
| 人物トラッカー | `leg_detection_bringup/param/leg_tracker_param.yaml` |
| 安全監視（実機。タイムアウトは registry から導出） | `th_safety/config/safety_monitor.yaml`（監視周期と起動猶予だけ） |
| 安全タイムアウト（シミュ） | `th_bringup/config/safety_monitor_sim.yaml` |
| twist_mux 優先度 | **生成物だけ**（`params_generation.py` の `TWIST_MUX_STRUCTURE`。静的な `th_safety/config/twist_mux.yaml` は読まない） |
| Nav2（実機） | `th_bringup/config/nav2_params.yaml`（複写元。実際に読むのは生成物 `generated/nav2/nav2_params.yaml`） |
| Nav2（シミュ） | `th_bringup/config/nav2_params_sim.yaml` |
| LiDAR 死角 | registry の `blind_angle_ranges`（校正の結果で上書き）。`perception_params.yaml` には持たない |
| 配電盤 | 試験準備（PREP）で登録したピンが `th_ws/data/venue/pins.yaml`。`th_bringup/config/panels.yaml` は旧 `panel_navigator` 用 |
| ESP32 ブリッジ | `th_esp32_bridge/config/params.yaml` ＋ `th_bringup/config/calib.yaml`（校正後にあれば） |

Python スクリプトは `--symlink-install` によりシンボリックリンクで即時反映される。C++ パッケージを変更した場合は `colcon build` が必要。
