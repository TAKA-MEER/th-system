# テスト

[← README に戻る](../README.md)


## テスト構成一覧

**`th_ws/src/th_testing/test/` に 232 ファイル（2026-12-07 時点）。うち 121 ファイルは ROS2 環境が要り、
残りの 111 ファイルは ROS2 なしでホストの `python3 -m pytest` から直接走る。**
`colcon build` は数分かかるので、**まずホストで回して最後に Docker で 1 回通す**のが速い。

| 区分 | 数 | 実行方法 |
| --- | --- | --- |
| ROS2 不要（純コア・設定整合・静的検査） | 111 ファイル | ホストで `python3 -m pytest`（下記） |
| ROS2 必須（`launch_testing`・`rclpy`・ビルド済み `th_system_msgs`。2 本は numpy・websockets） | 121 ファイル | コンテナで `colcon test`（下記） |
| 故障注入（`fault_injection/` の 13 項目＋対照） | 14 本 | `colcon test` 経由。sim を起動する（下記） |
| C++ の純コア（`th_safety/test/` の gtest） | 9 本 | `colcon test --packages-select th_safety` |
| WebUI（`th_ws/web_ui`） | — | `npm run test:unit`（node）／ Playwright の e2e（下記） |

**ROS2 が要るファイルの一覧の正は [CLAUDE.md](../CLAUDE.md)「環境の癖・注意点」の「除外する 121 ファイル」**。
ROS が要る試験を足したら、そこにも足す（下のホストのコマンドはその行から `--ignore` を組み立てる）。

---

## ROS2 なしのテスト実行（ホスト・最速）

`*_core.py` 系のコアロジックは ROS2 に依存しない純粋な Python として実装してあるため、
ROS2 環境がなくてもテストできます（`state_core.py` / `route_replay_core.py` /
`venue_nav_core.py` / `serial_framer.py` など）。

```bash
# リポジトリルートから。ROS2 が要る 121 ファイル（CLAUDE.md の一覧）を除いて一括実行
# （Windows の Git Bash では python3 を python に読み替える）
python3 -m pytest th_ws/src/th_testing/test -q -p no:anyio $(
  grep '^ *除外する' CLAUDE.md | grep -oE '`test_[A-Za-z0-9_]+\.py`' | tr -d '`' |
  sed 's#^#--ignore=th_ws/src/th_testing/test/#')

# 個別ファイル / 一部の試験だけ
cd th_ws
python3 -m pytest src/th_testing/test/test_state_core.py -v
python3 -m pytest src/th_testing/test/test_transition_table.py -v -k "<試験名の一部>"
python3 -m pytest src/th_testing/test/test_scenario_configs.py -v   # シナリオプリセット整合性
```

**2026-12-07 に Windows ホストで回した結果は 2510 passed。**落ちたのは次の 2 種類で、比べるときは件数ではなく落ちたファイルの集合を見る:

| 種類 | ファイル（件数） |
| --- | --- |
| Windows に無い機能を使う（環境の差。回帰ではない） | `test_start_setup_scripts.py`（26。bash）・`test_prelaunch_guard.py`（1。`signal.SIGKILL`）・`test_wifi_check_core.py`（8。`os.geteuid`）・`test_rpi_rplidar_run.py`（8。シンボリックリンク。error）・`test_esp32_pid_ramp_windup.py`（1。g++） |
| `main` 側の不整合（環境に関係なく落ちる） | `test_transition_table.py` の `test_spec_rows_covered`（Spec-modes の行 SM-3.1.1-18・SM-3.1.2-132/140/141/142/145/146 が `transitions.yaml` に無い）・`test_w13_registry_driven.py`（3。`venue_navigator` の `nav_stall_abort_count` が `registry.yaml` に無い）・`test_drivetrain_ceiling.py` の `test_firmware_constants_unchanged`（ファームの `PID_KFF` が 280 → 250 に変わり、速度の天井の計算し直しが要る） |

> **全ファイルを `--continue-on-collection-errors` で回して済ませない。**ROS2 が要るファイルの大半が
> 取り込みの error になるうえ、import では落ちずに実行時に失敗するもの（`test_msg_definitions.py`・
> `test_pi_serial_relay_socket.py`。Windows には PTY も無い）が失敗に混ざり、回帰と見分けられなくなる。

> **`pip3 install platformio`（ESP32 ファームのビルド用）を同じ Python 環境に入れると、
> 依存の `anyio` が pytest プラグインとして自動登録され、pytest 6.2.5（2026-09 時点の開発機）と
> 非互換で全滅する**（`ModuleNotFoundError: No module named '_pytest.scope'`）。
> 上のコマンドの `-p no:anyio` はその回避（2026-09-05）。

> **Windows ホストでは `PYTHONIOENCODING=utf-8` を付けて回さない。**子プロセスが UTF-8 で書いた stderr を
> 親が cp932 で読めずに `None` になり、`test_params_launch.py`・`test_w01p5_localize_registry.py` の
> 2 件が嘘の失敗をする（2026-12-07）。

> Gazebo のシナリオ（`scenario:=narrow_room` 等）は自動試験ではなく、手で動かして目で確かめる
> （手順と合格基準は [simulation.md](simulation.md) の「シナリオプリセット」の表）。
> `test_scenario_configs.py` が見るのはプリセットの設定の整合だけ。

旧設計の追従（廃止対象）の純コアの試験 `test_follow_planner_logic.py`・`test_mapless_follow_logic.py` も
この中で走る。廃止対象なので書き足さない。

---

## ROS2 統合テストのビルドと実行

```bash
# コンテナの中で（/root/th_ws）。ビルドからテストまで同じシェルで通す
cd /root/th_ws
colcon build --symlink-install      # 全体。--packages-up-to th_testing では th_state・th_safety 等が入らない
source install/setup.bash

# 全統合テストを実行
colcon test --packages-select th_testing \
  --event-handlers console_direct+

# 結果確認（失敗したものしか並ばない。新しい試験が走ったかは Summary の総数の増分で見る）
colcon test-result --verbose
```

ホストから 1 回で回すなら（実機の bringup や他の sim と混線しないよう `ROS_DOMAIN_ID` を変える。割り当ては CLAUDE.md「環境の癖」）:

```bash
cd th_ws
docker compose run --rm -e ROS_DOMAIN_ID=79 th_robot bash -lc '
  cd /root/th_ws && colcon build --symlink-install && source install/setup.bash &&
  colcon test --packages-select th_testing --event-handlers console_direct+ ;
  colcon test-result --verbose'
```

> **`docker compose run --rm th_robot` は毎回新しいコンテナを作り、`build/` と
> `install/` はバインドマウントされていない**（マウントは `src` / `esp32` /
> `scripts` / `data` / `dr_spaam_weights` のみ）。そのため `colcon build` と
> `colcon test` を別々の `docker compose run` で実行すると、テスト側からビルド成果が
> 見えず `colcon test-result` が「0 tests」になる。**ビルドからテストまでを 1 回の
> `bash -lc` の中で通すこと。**

### 個別テストの単独実行

コンテナの中で `source install/setup.bash` の後に:

```bash
python3 -m pytest src/th_testing/test/test_state_manager_node.py -v    # state_manager ノード（launch_testing）
python3 -m pytest src/th_testing/test/test_safety_monitor.py -v        # safety_monitor のフォルト検知
python3 -m pytest src/th_testing/test/test_twist_mux_priority.py -v    # twist_mux の優先度とロック
```

### 故障注入（Spec-safety §9）

```bash
colcon test --packages-select th_testing --ctest-args -R fault_injection \
  --event-handlers console_direct+
```

sim を起動して 1 項目ずつ故障を入れる。**`fault_injection_04` / `08` / `10` は実機専用で意図的に赤、
`02` は `v_reverse` が実機計測待ち（`TBD_MEASURE`）で赤**（2026-10-05 時点の基準。負荷が高いと `11` と `control` も揺れる）。
Windows（WSL2）で回すときの設定と、落ちたときの切り分けは CLAUDE.md「環境の癖」。

---

## 旧設計のシナリオ試験（`test_simulation_scenarios.py`）

**既定でスキップされ（`TH_SKIP_SIM=1`）、`TH_SKIP_SIM=0` で回しても検証にならない。**Gazebo は起動せず、
旧 FSM の `mode_manager`・`safety_monitor`・`person_predictor`・`follow_planner` の 4 ノードだけを立てる。
costmap を流さないので `follow_planner` が自己位置を得られず、A-1（接近で退避）は赤になる。
A-2・A-3 は何も確かめないまま通る（見かけ緑）。検証の対象（近接退避・捜索旋回）は新設計で廃止済みで、
`WP-TRANSIT-01` でファイルごと消える見込み。詳しくはファイル冒頭の docstring。

---

## WebUI のテスト

```bash
cd th_ws/web_ui
npm run test:unit                         # 単体（node --test。test/unit/*.test.js）
CI=1 PW_PORT=4401 npx playwright test     # e2e（e2e/*.spec.js）。本番ビルドを作って配信してから回す
```

**e2e は必ず `CI=1` と `PW_PORT` を付ける**（付けないと既定の 4173 番で動いている他のサーバを使い回す。
並行で回すときは `PW_PORT` を人ごとに変える）。書き方は [th_ws/web_ui/README.md](../th_ws/web_ui/README.md)。

---

## 一括テスト実行スクリプトは使わない

`th_ws/scripts/run_tests.sh` は 2026-06 のままで古い。ビルドするのが 9 パッケージだけ（`th_state`・`th_params`・
`th_onsite`・`th_maintenance`・`th_measure` などが入らない）で、単体試験は `test_follow_planner_logic.py` しか回さない。
上の手順で回す。

---

## テスト追加のガイドライン

新しいロジックを追加する際は以下の構成に従ってください（**二層構造**）。

```txt
ロジック追加
  → <パッケージ>/<パッケージ>/<name>_core.py に ROS2 非依存の純粋関数/クラスとして実装
  → src/th_testing/test/test_<name>_core.py にテストを追加
  → src/th_testing/CMakeLists.txt の if(BUILD_TESTING) に ament_add_pytest_test で登録
  → ROS2 ノード(scripts/<name>.py)はコアロジックを呼び出して配線するだけにする
  → ノード側の呼び出しの数行は、launch_testing で本物のノードを起動して確かめる
     （ROS が要るので CLAUDE.md の一覧に足す）
```

実例: `state_core.py`（状態機械）／`route_replay_core.py`（再生の pure-pursuit）／`venue_nav_core.py`
（試験場内の移動）／`serial_framer.py`（シリアルエンベロープ）。
この構造により、ROS2 環境なしでホストから高速にテストできます。

> **CMakeLists.txt への登録を忘れると `test_cmake_test_registration.py` が落ちます**
> （テストファイルを足したのに `colcon test` で走らない事故を防ぐためのガード。C++ の gtest も対象）。

> **`launch_testing` を使うテスト（`generate_test_description()` を持つファイル）は、
> 本体が `unittest.TestCase` なので pytest のフィクスチャを一切受け取れません。**
> `conftest.py` が提供する値が要るときは、同じ解決ロジックをモジュールレベルで
> 呼ぶこと。CMake 側は `add_launch_test` ではなく `ament_add_pytest_test` で登録できます
> （`test_esp32_bridge_node.py` / `fault_injection` が実例）。

> **ノードの試験は本番と同じ生成 yaml を先に渡してから dict で上書きする**（dict だけで渡すと、
> registry の整数が生成 yaml に整数で載る本番の経路を通らず、型の食い違いを見逃す。CLAUDE.md「環境の癖」）。
