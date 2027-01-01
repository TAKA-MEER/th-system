---
name: th-testing
description: th-system の試験・ビルド・Docker／WSL 検証の手順と落とし穴。pytest・colcon build・colcon test・故障注入・docker compose run を回す前、試験が落ちて回帰か環境の差かを切り分けるとき、ROS_DOMAIN_ID を決めるときに読む。
---

# 試験・ビルド・Docker 検証

手順の全体は `docs/testing.md`。

## 開発環境

すべての ROS2 コマンドは Docker コンテナ内（または ROS2 Humble がインストールされた環境）で実行する。

Windows では Docker Desktop ではなく **WSL2 内の Docker Engine** でコンテナを起動する。`docker compose` はこの WSL2 側の Docker Engine に接続されるため、コマンドは WSL2 のシェル（または WSL2 統合が有効なターミナル）から実行すること。

```bash
# Linux（docker-compose.yml は th_ws/ にある）
cd th_ws
xhost +local:docker
docker compose run --rm th_robot bash

# Windows (WSL2)。画面を出さない試験は「環境の癖」の設定（DISPLAY を外すなど）で回す
cd th_ws
export DISPLAY=:0
docker compose run --rm th_robot bash
```

コンテナ内では `/root/th_ws` がワークスペースルート。

## ビルドとテスト

```bash
# フルビルド（初回・C++ 変更時）
cd /root/th_ws
colcon build --symlink-install
source install/setup.bash

# 特定パッケージのみ
colcon build --symlink-install --packages-select th_safety th_mode_manager

# 純粋単体テスト（ROS2 不要・最速。ホストでも走る。ROS が要るファイルは「環境の癖」の一覧）
python3 -m pytest src/th_testing/test/test_state_core.py -v
python3 -m pytest src/th_testing/test/test_transition_table.py -v -k "<試験名の一部>"

# ROS2 統合テスト（全体ビルドから同じシェルで。--packages-up-to では足りない）
colcon test --packages-select th_testing --event-handlers console_direct+
colcon test-result --verbose
```

`scripts/run_tests.sh` は古い（2026-06 のまま。ビルドするパッケージが足りず、単体試験は `test_follow_planner_logic.py` しか回さない）ので使わない。手順の詳細は `docs/testing.md`。

## ホストの試験

- **試験の多くはホストの `python3 -m pytest` でそのまま走る。**まずホストで回し、最後に Docker で 1 回通すのが速い。
  ROS が要る試験は `conftest.py` が import を見て自動で外す（`_host_collect.py`。外した数はヘッダに出る）。一覧の手入れは要らない。
  `rclpy` のある環境では何も外さない。import に表れない理由で外したいときだけ、ファイルに `TH_REQUIRES = ('rclpy',)` と書く。
- **つなぎ直しの待ちは 4 秒取る。**publisher を作り直す `launch_testing` では、相手に届き始めるまで約 3 秒かかることがある（DDS の発見。送る側の購読者数では分からない。2026-12-15）。
- `test_limiter_scurve_node.py` は受信開始の時刻で最初の値が揺れ、負荷が無くても 3 回に 1 回ほど落ちる（2026-11-10）。
- `test_manual_sim_scripts.py` は Windows ホストで、落ちる試験が回すたびに 1〜2 件入れ替わる（2027-01-02）。`test_depth_map_core.py` の `test_file_round_trip` も Windows では落ちる。
- **`pip3 install platformio` をホストの `python3 -m pytest` と同じ環境に入れると、依存の `anyio` が pytest プラグインとして自動登録され、`ModuleNotFoundError: No module named '_pytest.scope'` でテストが全滅する**（この環境の `pytest` は 6.2.5 で `anyio` の新しめのプラグインAPIと非互換）。`python3 -m pytest -p no:anyio ...` で回避できる。ESP32 ファームを `pio run` でビルドしたい場合に踏む（2026-09-05）。
- **`launch_testing` を使うテスト（`generate_test_description()` を持つファイル）は、本体が `unittest.TestCase` なので pytest のフィクスチャを一切受け取れない。** `conftest.py` が提供する値（`fault_params` 等）が要るときは、同じ解決ロジックをモジュールレベルで呼ぶこと。CMake 側は `add_launch_test` ではなく `ament_add_pytest_test` でそのまま登録できる（`esp32_bridge_node` / `fault_injection_12` が実例）。pytest の表示は `collected 1 item` になるが、junit には `TestCase` のメソッド数だけ結果が出る。
- `test_simulation_scenarios.py` は **Gazebo を起動しない**（`generate_test_description()` が立てるのは `mode_manager` / `safety_monitor` / `person_predictor` / `follow_planner` の 4 ノードだけ）。**既定でスキップする**（`TH_SKIP_SIM=1`）。検証しているのは新設計で廃止済みの as-built 挙動（近接退避・捜索旋回）で、段階 3 の `WP-TRANSIT-01` で `follow_planner` ごと削除される見込み。復活させる前に必ずファイル冒頭の docstring を読むこと（A2 / A3 のアサーションが無力である事実を含む）。

## Windows PC（WSL2）での Docker 検証

- **Windows PC（WSL2・`networkingMode=mirrored`）で Docker 検証するときの必須設定**（2026-10-06 に確定）。リポジトリを WSL 内（`~/project/th-system`）に置き、`wsl -d Ubuntu -- ...` から回す。
  - **`export FASTDDS_BUILTIN_TRANSPORTS=SHM`**: mirrored では DDS の UDP 探索が通らず、ノードを起動する試験が**ほぼ全滅する**（`/scan` を送ってもノードに届かず `LIDAR_LOST` が出る）。`ros2 topic echo` の単発確認は通るので気づきにくい。
  - **`unset DISPLAY` と `GAZEBO_MODEL_DATABASE_URI=`**: compose が `DISPLAY=:0` を入れるため、gzserver が X 接続に失敗した直後に `rcl node's context is invalid` で落ち、`fault_injection_*` が `sim_stack: 90.0秒以内に準備完了条件…` で error になる。
  - **空いているポートへの接続は拒否されず、約 130 秒待たされる**（2026-12-16）。空きの確認は接続でなく bind で行う。`docker run --ipc host` は共有メモリの取り合いで DDS が壊れた（`--shm-size` にする）。
  - **長く動かす sim は `--network host`＋SHM にせず、既定のブリッジ＋`-p` にする**（2026-12-16。`manual_sim`）。SHM だけだと slam_toolbox の再起動後に `deserialize_map` が返らず、会場地図が開けなかった（3/3）。ブリッジなら UDP の探索が通る。
  - **git-bash から `wsl -d Ubuntu -- bash -lc '...'` に渡すコマンドでは、シェル変数（`$w` など）が空に展開されることがある。**`rm -rf ~/verify/$w` が `~/verify/` ごと消した（2026-10-07）。変数を使う処理はスクリプトファイルに書き、`/mnt/c/...` から WSL へコピーして実行する。
  - **`wsl` コマンドが終わるとディストリビューションごと止まり、`docker compose run -d` のコンテナも消える。**デタッチではなく、フォアグラウンドの `wsl ... docker compose run --rm -T` を Bash の `run_in_background` で回す。
  - **WSL の時計が約 30 秒ごとに 0.8〜0.95 秒先へ飛ぶことがある**（2026-12-18 に計測。時計が 2.6% 遅く進み、まとめて直される）。`obstacle_limiter` は入力の途絶と見て一度 0 に止め、0 から加速し直すので、速度が戻るのを待つ試験（`test_auto_brake_limiter_node` など）が 21 回中 3 回落ちた。回帰ではない。落ちたら同じ試験を数回回し直す。
  - Windows ホストの pytest では、Windows に無い機能を使う試験が 44 件落ちる（環境の差であって回帰ではない。2026-12-07）: bash スクリプトを呼ぶ `test_start_setup_scripts.py`（26）、`signal.SIGKILL` の `test_prelaunch_guard.py`（1）、`os.geteuid` の `test_wifi_check_core.py`（8）、シンボリックリンクを作る `test_rpi_rplidar_run.py`（8。error）、g++ を呼ぶ `test_esp32_pid_ramp_windup.py`（1）。**`PYTHONIOENCODING=utf-8` を付けて回さない**（子プロセスの UTF-8 の stderr を cp932 で読めずに `None` になり、`test_params_launch.py`・`test_w01p5_localize_registry.py` が嘘の失敗をする）。
  - 上記の設定で回した `main`（`f71aa5d`）では、落ちたのが基準の 4 本（`fault_injection_02/04/08/10`）だけになった（06・11 も一度落ちたが、単独で回すと 2 回とも通った）。WSL の load average は使っていなくても 45 前後と表示されるので、負荷の判断には使わない。
- **Windows PC の WSL の `th_ws-th_robot` イメージは古く（2026-07 作成）`vision_msgs` が無いので、`colcon build` は `--packages-ignore multiple_sensor_person_tracking` を付けないと最初に落ちる**（2026-12-03）。試験に要るパッケージには影響しない。

## Docker とビルド

- **`docker-compose.yml` はリポジトリ直下ではなく `th_ws/` にある。** リポジトリルートから `docker compose run ...` を実行すると `no configuration file provided: not found` で即死する。必ず `th_ws/` から実行すること（コンテナ名が `th_ws-th_robot-run-*` になるのはこのため）。
- **`docker compose run --rm th_robot` は毎回新しいコンテナを作り、`build/` と `install/` はバインドマウントされていない**（マウントは `src` / `esp32` / `scripts` / `data` / `dr_spaam_weights` のみ）。そのため `colcon build` と `colcon test` を別々の `docker compose run` で実行すると、テスト側からビルド成果が見えず `colcon test-result` が「0 tests」になる。**ビルドからテストまでを 1 回の `bash -lc` の中で通すこと。**
- **検証スクリプトに `set -u` を書かない。** `source /opt/ros/humble/setup.bash` が `AMENT_TRACE_SETUP_FILES: unbound variable` で即死する。`docker compose run -d`（デタッチ）で踏むと**出力が一切残らないまま `--rm` でコンテナごと消える**ので、原因が分からない。同じスクリプトを非デタッチで走らせるとメッセージが出る。
- **数分かかる Docker 検証は `docker compose run -d`（デタッチ）で回し、結果を `/root/th_data/`（＝`th_ws/data/`）へ書かせる。** `colcon build` ＋ launch は 5 分前後かかり、バックグラウンドのシェルタスクが途中で打ち切られると `--rm` でコンテナごと出力が消える（実際に 3 回取り逃した）。デタッチしてバインドマウント経由で結果を受け取れば、タスクが止まっても残る。待つときは Monitor の until ループを使う。コンテナ側の最後に `chown -R 1000:1000 /root/th_data` を入れておくと、生成物が root 所有で残るのを防げる。
- **`colcon build --packages-up-to th_testing` では `th_state`・`th_safety`・`th_esp32_bridge` などがビルドされない**（`th_testing/package.xml` に依存が宣言されていない）。試験が `package 'th_safety' not found` で全メソッド落ちる。検証では全体を `colcon build --symlink-install` する（2026-09-28）。
- **コンテナ内で launch を起動すると `th_ws/data/generated/` が root 所有で書き換わる。**`th_ws/data` は `/root/th_data` にバインドマウントされており、`params_generation` の生成先（`/root/th_data/generated`）がそこに含まれる。生成物は tracked なので `git status` に `M` が並び、しかもホスト側ユーザでは `git checkout --` すら「許可がありません」で失敗する。`docker compose run --rm th_robot bash -lc 'chown -R 1000:1000 /root/th_data'` で所有権を戻してから復元する。**root 所有のまま `git merge` すると、途中まで作業ツリーを書き換えてから `unable to unlink ... 許可がありません` で止まり、マージは取り消されるのに書き換えたファイルは残る**（2026-11-16）。マージで生成物が変わるときは先に所有権を戻す。
- **git worktree を Docker で使うと root 所有のファイルが残り `git worktree remove` が Permission denied で失敗する。**`docker compose run --rm -v <worktree>:/mnt/wt th_robot bash -lc 'chown -R 1000:1000 /mnt/wt'` で戻してから消す。`remove` が「is not a working tree」と言うときは既に登録が外れているので `git worktree prune` で整理し、**ディレクトリの実体は別途消す**（2026-09-20）。
- **`main` を git worktree に出して基準を取るときは `docs/` の食い違いに注意。**`docker-compose.yml` の `../docs:/docs:ro` は**compose ファイルの位置基準**なので、`src` だけ worktree に差し替えると `src`=main / `docs`=作業ブランチ になり、`test_params_registry`（names.md と registry.yaml の照合）が嘘の失敗を出す。

## ドメインと混線・負荷

- **実機の bringup が `th_robot` で動いている間に `docker compose run` で試験を回すと、DDS で混線して関係ない試験が落ちる。**compose は `network_mode: host`・`ROS_DOMAIN_ID=10` なので、試験用コンテナも実機と同じドメインに入り、実機の `/scan`・`/safety/estop_hw` 等が試験に混ざる。`connectivity_checker_node`（`evt.link_ok が一度も出ない`）・`fault_injection_05`・`test_fault_detection` が落ち、1 本ずつ再実行しても直らない（2026-09-23）。**`docker compose run -e ROS_DOMAIN_ID=77 ...` のようにドメインを分ける**と全部通る。
- **この PC では fk の sim 一式（`sim_th`・`sim_fk`・`sim_hve`）が Docker で長時間動いていることがある。**エージェントが調べ物に立てたコンテナ（`th_ws-th_robot-run-*`）を止め忘れ、4 時間 CPU を使い続けて fk の sim で `LIMITER_DEAD`・Nav2 の起動のタイムアウトが出た（2026-12-03）。報告を受けたら `docker ps` でエージェントの worktree をマウントしたコンテナが残っていないか見て、ID を指定して止める。ブリーフには「立てたコンテナは全部 ID で止めてから報告」と書く。**ドメインの割り当て（2026-12-03 に fk と取り決め、12-09 に dg を追加）: fk の sim 一式 78・th のエージェントの試験 77・th の実装管理担当の検証 79・dg-system（観客向けの表示）の sim 80・人が操作する sim（`manual_sim`）81。**
- **試験用コンテナを並列で回すときは `ROS_DOMAIN_ID` を 1 つずつ変える。**既定のブリッジでもコンテナどうしは DDS で見えるので、同じ番号だと混線してノードを起動する試験がまとめて落ちる（2026-12-26 に 4 並列で約 100 本。番号を分けると全部通り、4 並列で約 23 分）。1 つのイメージにビルドしてから `ctest -I <n>,,4` で分ける。故障注入は別に 1 本ずつ回す。
- **`operator:=true depth_camera:=true` の sim は、それだけで CPU を約 6 コア使い切る**（2026-12-25）。距離や時間を測る確認を試験と同時に回すと、変異を入れていない物まで落ちたり、警告の出る距離が 10 cm 以上ずれたりする。測る間は sim だけにし、関係ないノードを止める。`localization_health` は止めない（`LOCALIZATION_LOST` で非常停止になる）。

## 結果の読み方

- **`colcon test` の失敗数だけを見て回帰と判断しない。比べるのは件数ではなく落ちたファイルの集合**。2026-10-05 時点の `main` で落ちるのは `fault_injection_02/04/08/10` の 4 本だけ（負荷が高いと `11`・`control` も揺れる。**`11` は負荷 7 前後でも続けて落ちることがある**ので、負荷 2 以下で 1 本だけ回し直して切り分ける。2026-10-05 にマージ前後の両方で 4 回落ち、負荷が下がると通った）。どれも試験のバグではない: 04/08/10 は実機専用で意図的に赤、02 は `v_reverse` が `TBD_MEASURE`（実機計測待ち）。**2026-12-24 時点では、ほかに `fault_injection_13` が単独でも落ちることが多く（sim の遅れと無関係な `LIMITER_DEAD` と見ているが未確定）、`01`・`03`・`06` は sim の準備が 90 秒で整わず 15 回中 6 回落ちた。**
- **`fault_injection_control` / `fault_injection_11` は負荷が高いと flaky**。`state_manager が 60.0秒以内に IDLE へ到達しなかった`（`connectivity_checker が evt.link_ok を一切出せない`）で落ちる。検証用コンテナを複数並行で回していると踏む（2026-09-20 に両方踏み、他を止めて再実行したらいずれも通った）。**落ちたらまず 1 本だけ再実行して切り分ける。**
- **`colcon test-result --verbose` は失敗したものしか列挙しない。**「新しい試験が走ったか」を `grep <試験名> test_result.txt` で確かめようとすると、**通っていても 0 件になって「走っていない」と誤判定する**（2026-09-20 に実際に誤判定しかけた）。**確かめるならテスト総数の増分を見る**（`Summary: N tests`）。
