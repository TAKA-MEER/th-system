# Gazebo シミュレーション

[← README に戻る](../README.md)


## 概要

> **⚠ この文書の大半（追従のシナリオ・`panel_shuttle`・Step 4 以降）は、「人物追従」が主機能だった頃
> （〜2026-07）の旧設計の記録です。**旧 FSM の `mode_manager` を CLI で切り替える手順で、現行の画面と
> 状態機械（`state_manager`）の流れではありません。人物追従を作り直す作業で配線され次第、この文書も更新します
> （2026-09-06 追記、2026-12-07 改訂）。
>
> - **いまの sim で通せるもの**: `gazebo.launch.py` は旧設計のノードに加えて、現行の `state_manager`・
>   `venue_navigator`・`slam_control`・`measure_link`／`measure_clearance`／`measure_adjuster`・rosbridge も
>   起動する。WebUI を sim につないで操作でき、自律測定も sim で通る（確かめ方は
>   [architecture.md](architecture.md)「シミュレーション（Gazebo）で自律測定を通す（8-g P6）」）
> - **試験場内の流れ（前日 PREP → 当日 `PANEL_NAV` → `AT_PANEL` → `HOME_NAV` → `AT_HOME`）も sim で通せる。**
>   `gazebo.launch.py` は `pin_registrar`・`wait_clear_gate` も起動し、sim の会場データは
>   起動引数 `venue_dir`（既定 `/root/th_data/sim/venue`＝ホストの `th_ws/data/sim/venue/`、
>   gitignore 済み）へ置くので実機の `th_ws/data/venue/` は上書きしない。WebUI なしで回す代役は
>   `th_ws/scripts/onsite_sim_flow.py`（下記）。実機の `bringup.launch.py` は変えていない
> - **教示再生は「人が操作するシミュレーション」で試せる。** 既定の sim では
>   `route_recorder` / `replay_runner` を起動しないが、`gazebo.launch.py` の
>   `operator:=true`（下記の manual sim が使う）で実機と同じ定義で起動する。
>   実機での確認（[使い方.md](使い方.md)）とは別に、sim で試したことにする
> - **旧 FSM の追従（`FOLLOWING`＝モード 2、`FOLLOWING_MAPLESS`＝モード 7）では、いまは機体が走らない。**
>   下の追従の手順・合格基準は、いまは確かめられない（[architecture.md](architecture.md)「速度指令の排他制御」参照）。
>   - モード 7 の `follow_planner_mapless` は速度指令をすべて、`follow_planner` / `person_predictor` は
>     退避・捜索旋回を `/cmd_vel_retreat` に出すが、`WP-SAFE-03`（2026-08-27）以降 `twist_mux` はこれを
>     購読していない。トピックを `echo` すれば値は見える
>   - モード 2 の追従（と `panel_navigator` の盤移動）は Nav2 経由で `twist_mux` を通るが、`mode_manager` を
>     CLI で切り替えても現行の `state_manager` は `IDLE` のままで、速度上限が `stop` になる。`obstacle_limiter` は
>     Nav2 の指令も含めて並進をこの上限で 0 に絞る（角速度は上限の対象外なので、その場で回ることはある。
>     2026-12-07 にコードで確認。sim で動かしての確認はしていない）
> - 速度指令は現在 `twist_mux` → `/cmd_vel_muxed` → **`obstacle_limiter`** →
>   `/cmd_vel` を通る。`obstacle_limiter` は Gazebo でも起動する
> - **`sim:=false`（早見表の 6）は今の実機では使わない。**PC に USB でつないだ LiDAR（`/dev/lidar`）を前提に
>   `sllidar_node` を起動するが、実機の LiDAR はラズパイにある。実機は `start.sh`（`bringup.launch.py`）で
>   起動する（[使い方.md](使い方.md) §1-2）

試験場内の流れの代役（Gazebo を起動した別のシェルから。開発モードは使わない）:

**像 `th_ws-th_robot` が古いと `ros-humble-tf2-ros` が 0.25.23 のままで、`controller_server` が「Transform data too old」で固まり `PANEL_NAV/BLOCKED` から抜けない**（tf2 のデッドロック。CLAUDE.md「環境の癖」）。
開発 PC の像は 2026-12-10 に作り直して 0.25.24 になった。別の PC で古い像を使うときは、launch の前にコンテナの中で `apt-get update && apt-get install -y --only-upgrade $(dpkg-query -W -f='${Package}\n' 'ros-humble-tf2*')` を通し、`dpkg -l | grep ros-humble-tf2` で 0.25.24 以上を確かめる（2026-12-10 に dg-system が踏み、これで 2 回完走した）。

```bash
mkdir -p /root/th_data/sim
ros2 launch th_bringup gazebo.launch.py gui:=false rviz:=false obstacle:=false  # 別のシェルで
python3 /root/th_ws/scripts/onsite_sim_flow.py --timeout 600        # 前日＋当日を通す
python3 /root/th_ws/scripts/onsite_sim_flow.py --skip-prep --timeout 400  # 保存済みで当日だけ
```

`obstacle:=false` は、追従の回避検証用のランダム移動障害物（wanderer）を止めるため。
動かしたままだと、作成中の会場地図にその影が残って当日の経路が塞がれる
（`PANEL_NAV/BLOCKED` で止まる）。

代役は WebUI（S-20／S-21）と同じ口だけを使う: `ui.enter_mode`／`ui.save`／`ui.finish`／
`ui.goto`、`set_mapping`、`reset_pins`、待機場所は機体姿勢（`ROBOT_POSE`）、配電盤は
地図タップ（`MAP_TAP`）で前方 `--panel-dist`（既定 2.0 m）に登録し、`/map_session/open`
（reload）で会場地図を開いて `select_pin` → `PANEL_NAV` → `AT_PANEL` → `HOME_NAV` →
`AT_HOME` まで流す。最後に JSON 1 行（モードの列・`/onsite/panel_goal` の panel_id の列・
`/cmd_vel` の最大値）を出す。終了コード 0 が完走。

追従走行（`FOLLOW`）の通し（画面と人物トラッカーの代役。手順は `th_ws/scripts/follow_sim_flow.py` の冒頭）:
向く → L 字の追従 → 接近停止と再開 → 箱の手前で停止 → 走行中と一時停止中の見失い、を順に流し、
真の位置から測った値を場面ごとに出す。終了コード 0 が全場面の合格。
**人の位置は Gazebo から直接渡すので、LiDAR での人の検出の良し悪しは確かめられない。**

教示（追従）（`TEACH_FOLLOW`）の通し（手順は `th_ws/scripts/teach_follow_sim_flow.py` の冒頭。`route_recorder` は自分で起動する）:
対象なしの拒否 → 向く → 記録しながら L 字の追従 → 見失って一時停止 → 選び直し → 再開 → 保存、を流し、
保存した経路を機体の真の跡と比べる。

実機（ESP32・RPLIDAR S1）がなくても、Gazebo Classic 上で動きを目で確かめられます。
`scenario:=<name>` でワールド・地図・試験員の動き・スポーン位置・障害物・
プランナパラメータを一括切替できます（下記「シナリオプリセット」参照）。

```txt
シミュレーション(sim:=true): Gazebo が /odom・/scan を発行する（sllidar_node・esp32_bridge は起動しない）
旧来の実機モード(sim:=false): sllidar_node（PC の USB の LiDAR）+ esp32_bridge（ラズパイの
              pi_serial_relay の :8766 へ接続しに行く）が起動する。今の実機では使わない（上の注記）
共通:         mode_manager・state_manager・venue_navigator・follow_planner・twist_mux・
              obstacle_limiter・Nav2・rosbridge 等は同一ノードが動く
教示再生:     route_recorder / replay_runner は既定の sim では起動しない。
              operator:=true（manual sim）では実機と同じ定義で起動する
```

---

## 人が操作するシミュレーション（manual sim）

実機と同じ WebUI を本物の経路（`jog_gate` → `twist_mux` → `obstacle_limiter`）で操作し、
左の 3D 画面で Gazebo の真の位置を見る起動口。詳細設計は
[DetailedDesign-manualsim.md](plan/detailed/DetailedDesign-manualsim.md)。

**ふだんはリポジトリ直下の `sim.cmd`（Linux は `sim.sh`）を開く。**手順は
[シミュレーションの始め方.md](シミュレーションの始め方.md)。WSL と Docker の有無を確かめ、
公開のシーン（`--scene default`）で下の起動口を呼び、準備ができたらブラウザを開く。
下の起動口を直接呼ぶのは、現場のシーンを使うときと引数を細かく変えるとき。

```bat
rem Windows（WSL の Ubuntu に渡す。配布先は TH_WSL_DISTRO で変更可）
th_ws\manual_sim.cmd
th_ws\manual_sim.cmd --scene <シーンのフォルダ> --lan
```

```bash
# Linux / WSL
th_ws/scripts/manual_sim.sh [--scene DIR] [--lan] [--image NAME] [--no-webui-build]
                            [--depth-camera off|on|avoid]
```

- シーンは `world.world` と `scene.json`（`robot.pose` = [x, y, yaw]）と任意で
  `scene.glb` を持つフォルダを `--scene` で渡す。無ければ環境変数
  `TH_SIM_SCENE_DIR`、それも無ければ本体リポジトリの隣の
  `fk-simulation/scenes/site/out/site`（あれば既定で使い、使ったフォルダを名指しで表示する）、
  無ければ th の `panel_room_no_actor.world`（機体 -4,-3,0）。`--scene default` で panel_room を強制する。
  **現場のシーンの画像・ログは公開の Issue に貼らない。**
- `--open` は準備ができたらブラウザを開く。`--reset-data` は起動の前に地図・経路・配電盤の登録を消す。
  `--webui-docker` は WebUI を Node 入りのコンテナで作る（npm が無ければ自動でこちらになる）。
- 実走のたびに `th_ws/sim_logs/<日時>.log` へ画面と同じ出力とコミットを残す（gitignore 済み）。
  Windows で作った git worktree では、WSL の git が読めずコミットが「不明」になる。
- 初回は像 `th-manual-sim:latest` を作るため時間がかかる。起動して
  「開く: http://localhost:8090/」が出たらその URL を開く（左が 3D、右が WebUI。
  境目をドラッグすると幅が変わる）。止めるのは Ctrl-C。
  コンテナは既定ブリッジで 9090・5173・8090・8091 を 127.0.0.1 だけに公開する
  （`--lan` のときだけ 0.0.0.0）。/clock は 50 Hz（200 Hz は CPU が上がるだけで
  反応は同じだったため避ける）。
- 操作は実機の WebUI と同じ（MANUAL に入ってスティック）。ツールバーは役割ごとに色と形で分かれている。
  視点は「追いかける／真上／自由」。自由視点では左ドラッグで回し、ホイールで寄る／引く。
  右ドラッグ（または Shift＋左ドラッグ）で見る中心を床に沿って動かす（動かした中心は機体に付いて回らない）。
  「機体に戻す」で中心を機体の上へ戻す。
  「クリックで:」の札で「操作しない」「人を歩かせる」「人を置く」「箱を置く」「箱を消す」を選び、床をクリックする
  （追従走行・障害物停止・呼び寄せの確認用）。「人を歩かせる」で指した所には床の上に輪の印が出て、
  着いたり止まったり置き直したり消したりすると消える。人は機体と、部屋の壁や物の手前で止まり、画面の下に理由が出る。
  近くにいても離れる向きには歩ける。「箱を置く」で置いた箱では止まらず、人が通り抜ける。
  「人を消す」は人を床下へ退かして見えなくする（追従や障害物の確認を人なしで試せる）。「人を置く」で戻す。
  「物を全部消す」「LiDAR の点」は一度押す・切り替えるだけで効く。
- 深度カメラは左の画面の「深度カメラ:」で付け外しできる（なし／付ける／付けて避ける）。
  切り替えると確認が出て、sim が起動し直す（機体・人・物は最初の位置に戻る。保存した地図と
  経路は残る）。最初から付けるなら `--depth-camera on`（または `avoid`）。
  「付ける」でも経路計画には使わず、検出・3D 地図・警告だけが働く。「付けて避ける」で
  経路計画でも避ける。付けると LiDAR の高さが実機と同じ 0.32 m になり、無線の遅れが入る
  （操作の反応が約 0.15 秒遅くなるのは正しい動き）。
  上の帯の「カメラ: 障害物 N 点」で見えていて、2 秒来なければ「カメラ: 途絶」になる。
  「カメラの点」（既定で入る）で点を見られる（橙色。LiDAR の点は水色）。
  「低い箱を置く」（高さ 0.18 m）と「机を置く」（天板の上面 0.70 m）は LiDAR には写らない物で、
  カメラがないときでも置ける。消すのは「物を消す」「物を全部消す」（箱・低い箱・机の全部）。
  机は機体の中心から 1.0 m 以内には置けない。古い像で Xvfb が無いときは起動前に足される
  （入れられなければカメラなしで起動し、カメラの選択は押せない）。
- 上の帯の「バグ報告」「機能提案」は、その時の状況を書き込んだ GitHub の Issue フォームを開く。
  現場のシーンでは、位置とログの名前は書き込まない。
- 反応の測り方（ホストで。websockets が要る）:

  ```bash
  python3 th_ws/sim_viewer/probe.py
  ```

  目標は RTF 0.95 以上・旋回の向きが動き始めるまでと並進の cmd が出るまでが
  中央値 200 ms 以下／最大 400 ms 以下・配信 40 Hz 以上（並進で 2 mm 動くまでは参考値）。
  結果は JSON 1 行で、満たさなければ終了コード 1。

**sim で確かめられないこと**: 駆動用 ESP32・昇降機・始業点検・校正・物理非常停止・
人検出（人の位置は真値のため）・実機の滑りと死角。WebUI の手動走行の車輪の速度・出力・
エンコーダと車速の欄は「—」のまま（`/esp32/wheel_feedback` を sim は出さない。
速度は上の帯の「実際」を見る）。**sim で動いたことを実機で確認したことにしない。**

よくある問題:

| 症状 | 確かめること |
| --- | --- |
| 起動前に止まる（ポート使用中） | 9090・5173・8090・8091 のどれか、または `th_manual_sim` コンテナが起動中。相手のプロセスは自動では止めないので、先に止める |
| 「映像が止まっています」 | 配信が止まっている。上の帯の RTF と、起動した manual sim のログ（Gazebo が追いついているか）を見る |
| 「人を歩かせる」を押しても動かない | 3D 画面に停止理由が表示される。機体や壁の近くからは、離れる向きの床をクリックする |
| sim で「測定機能へ」を開くとエラーになる | sim に測定機能の画面は無い。案内ページの「操作画面へ戻る」から WebUI に戻る |
| WebUI の dist が無いと出る | 初回は npm でビルドされる（Windows は cmd 側の node）。`--no-webui-build` を付けたまま dist が無い場合は外す |
| 機体が動かない | WebUI が MANUAL に入っているか（上の帯のモード）、向かいに壁・箱が無いか。在席とリースは iframe 内の WebUI が出す |

---

## 深度カメラと無線の遅れ

`gazebo.launch.py` の引数で深度カメラと無線の遅れを有効にできる。**既定（`depth_camera:=false link_delay:=auto`）では、展開後の URDF・起動するノード・トピックは従来と 1 つも変わらない。**

| 引数 | 既定 | 意味 |
| --- | --- | --- |
| `depth_camera` | `false` | 深度カメラを載せ、LiDAR 高さを実機と同じ床から 0.32 m に合わせる |
| `link_delay` | `auto` | 無線の遅れを入れるか（`auto` / `true` / `false`。`auto` は `depth_camera` と同じ） |
| `depth_planning` | `auto` | 3D 地図の障害物を経路計画に使うか（`auto` / `true` / `false`。`auto` は registry の `depth_planning_enabled`＝既定は切。`depth_camera:=false` なら常に切） |
| `scan_delay_ms` | `85.0` | LiDAR → PC の片道遅延 [ms] |
| `cmd_delay_ms` | `150.0` | PC → 車輪の片道遅延 [ms] |
| `depth_delay_ms` | `34.0` | 深度画像 → PC の片道遅延 [ms] |
| `depth_drop_rate` | `0.0` | 深度の 1 枚が届かない割合（0.0〜1.0） |
| `depth_hole_ratio` | `0.0` | 深度画素が欠損（0）になる割合（0.0〜1.0） |
| `depth_tilt_err_deg` | `0.0` | TF は変えずにカメラだけ傾ける角度 [deg]（正＝上へ・負＝下へ。床の誤検知を試すときは負） |

各遅延の値の出どころと根拠は [DetailedDesign-depthcamera.md §2](plan/detailed/DetailedDesign-depthcamera.md#2-遅れの値と根拠) を参照。

起動例（画面の無い環境では `xvfb-run` を使う。未設定または死んだ `DISPLAY` では起動時に止まる）:

```bash
xvfb-run -a -s "-screen 0 1024x768x24" ros2 launch th_bringup gazebo.launch.py \
  scenario:=depth_obstacles depth_camera:=true gui:=false rviz:=false

# 別の端末で、位置・遅れ・途絶が設計どおりか測る（約 40 秒）
python3 /root/th_ws/scripts/depth_camera/sim_check.py
# 取り出した障害物の点（/depth_camera/obstacles）が、置いた物の位置と合うか測る（約 25 秒。--drive で走りながら）
python3 /root/th_ws/scripts/depth_camera/obstacle_check.py
```

`depth_camera:=true` のときは、深度から障害物の点を取り出す `depth_obstacles` も起動する（[DetailedDesign-depthcamera.md §4](plan/detailed/DetailedDesign-depthcamera.md)）。点はまだ走行には使っていない。
障害物の 3D 地図 `depth_map`（同 §5）も起動し、会場地図と同じ `venue_dir` に `map.depth.npz` を保存する。通しの確認は `map_check.py`（`operator:=true` で起動し、使い方はファイルの先頭）。
経路計画に使う確認は `plan_check.py`（`depth_planning:=true operator:=true` で起動。切との比較は `depth_planning:=false` で起動して `--off`）。
カメラだけが見つけた障害物の警告の確認は `brake_check.py`（`operator:=true` で起動し、先に launch の `depth_brake` だけを止める。CPU を使い切ると警告が遅れて出るので、追従・教示・Nav2 など関係ないノードも止めて測る。`localization_health` は残す）。
カメラの途絶（自律系の一時停止と、LiDAR だけでの再開）の確認は `lost_check.py`（`operator:=true` で起動。短い経路を教示して再生し、`ros2 param set /sim_link_delay depth_drop_rate 1.0` と同じ方法で映像を切る）。
地図の下に敷くカメラの色の確認は `color_check.py`（準備は `map_check.py` と同じ。床に赤い紙を置いて位置を測る）。
機体の高さ（障害物とみなす高さの上限）を走らせたまま変える確認は `height_check.py`（起動は `plan_check.py` と同じ。変えるのは `ros2 param set /depth_map depth_max_height_m 3.0`）。

2026-12-25 より前に作ったイメージには `xvfb` が無い。`docker compose build` で作り直すか、コンテナの中で `apt-get install xvfb xauth` を行う。

---

## 起動コマンド早見表

```bash
# 1. SLAM で地図を作りながらシミュレーション（最初はこれ）
ros2 launch th_bringup gazebo.launch.py

# 2. 既存地図でナビゲーション＋追従シミュレーション
ros2 launch th_bringup gazebo.launch.py \
  slam:=false map_yaml:=/root/th_ws/src/th_bringup/maps/th_map.yaml

# 3. walk.dae がない環境（cylinder モデルで代替）
ros2 launch th_bringup gazebo.launch.py \
  world:=$(ros2 pkg prefix th_bringup)/share/th_bringup/worlds/panel_room_no_actor.world

# 4. URDF だけ RViz2 で確認
ros2 launch th_description display.launch.py

# 5. キーボード手動操作（別ターミナルで実行）
ros2 launch th_bringup teleop.launch.py           # /cmd_vel_nav 経由（state_manager が IDLE のままだと並進は 0。冒頭の注記）
ros2 launch th_bringup teleop.launch.py direct:=true  # /cmd_vel 直接（予備。安全チェーンを迂回する）

# 6. 旧来の実機モード（Gazebo なし。今の実機では使わない。上の注記）
ros2 launch th_bringup gazebo.launch.py sim:=false \
  map_yaml:=/root/th_ws/src/th_bringup/maps/th_map.yaml

# 7. シナリオプリセットで起動（推奨）
ros2 launch th_bringup gazebo.launch.py scenario:=narrow_room
```

---

## シナリオプリセット

`config/scenarios/<name>.yaml` に定義されたプリセットを `scenario:=<name>` で
一括ロードする。**優先順位: CLI 明示指定 > シナリオプリセット > 従来デフォルト**
（`scenario` 未指定なら従来どおり panel_room + patrol + wanderer）。

| シナリオ | 目的 | 起動 / モード切替 | 期待動作・合格基準 |
| --- | --- | --- | --- |
| `narrow_room` | 狭所追従（実機の現行狭所パラメータ検証） | `scenario:=narrow_room` → モード 7 | 幅 1.2m の L 字通路 + 0.9m 狭窄部を壁接触なしで追従。0.5m 未満で停止・0.7m 超で再開 |
| `wide_area` | 広所向けパラメータ (stop 1.0 / resume 1.3 / obstacle 1.0) の先行検証 | `scenario:=wide_area` → モード 7 | 約 1.0m で停止・約 1.3m で再開。`ros2 param get /follow_planner_mapless stop_distance` が 1.0 |
| `cluttered` | 什器（机脚・椅子脚・柱）環境での追従観察 | `scenario:=cluttered` → モード 7 → 2 | 机脚の間を追従。脚と人物の混同挙動を観察・記録（診断用途）。モード 2 で wanderer を回避 |
| `lost_reacquire` | 人物ロスト → 捜索 → 再捕捉 | `scenario:=lost_reacquire` → モード 7 | 遮蔽板通過 約 1 秒で `/person/status` の `is_lost: true` → 捜索 → 再出現で再捕捉 |
| `panel_shuttle` | 試験場での一連の運用フロー（旧設計。当時の Spec.md §9 の流れ） | `scenario:=panel_shuttle`（下記の手順参照） | mapless追従→IDLE待機(捕捉継続・速度ゼロ)→配電盤巡回→mapless帰還が一通り成立する |

> **追従（モード 7・モード 2）を使うので、どの行もいまは機体が走らず、期待動作を確かめられない**（冒頭の注記）。

モード切替コマンド（起動 10 秒後・Nav2 active 後）:

```bash
ros2 service call /mode_manager/set_mode th_system_msgs/srv/SetMode \
  "{requested_mode: 7, requester: 'cli'}"     # 7=FOLLOWING_MAPLESS, 2=FOLLOWING
```

### panel_shuttle: 旧設計の一連フロー検証

当時の Spec.md §9 の運用（保管場所⇔試験場は mapless 追従、試験場内は
IDLE 待機、配電盤へは要請時のみ移動）を一通りなぞる手順。**現行の [Spec.md](plan/spec/Spec.md) §9 は
ピン・待機場所・`state_manager` を使う流れで、これとは別物。**いまはどの手順でも機体は走らない（冒頭の注記）。`panel_shuttle` は
試験員(inspector)が起動直後にスポーン地点(保管場所想定)から通路を抜けて
配電盤前エリア(試験場想定)まで自動で歩くよう経路を組んである。

```bash
# 0. 起動（起動直後は IDLE。試験員は保管場所→試験場へ歩き始める）
ros2 launch th_bringup gazebo.launch.py scenario:=panel_shuttle

# 1. mapless 追従で試験場へ移動（試験員のあとを追う）
ros2 service call /mode_manager/set_mode th_system_msgs/srv/SetMode \
  "{requested_mode: 7, requester: 'cli'}"

# 2. 試験員が配電盤エリアで静止したら IDLE へ（試験場内の既定状態）
ros2 service call /mode_manager/set_mode th_system_msgs/srv/SetMode \
  "{requested_mode: 1, requester: 'cli'}"
# → この間 /person/status が更新され続け、/cmd_vel が常にゼロであることを確認
#   (旧設計の想定: 人の捕捉は続けたまま、機体は動かない)
ros2 topic echo /person/status
ros2 topic echo /cmd_vel

# 3. 配電盤ごとに「移動要請 → 作業完了 → IDLE」を panel_01/02/03 で繰り返す
#    (panel_navigator が MOVING_TO_PANEL → AT_PANEL → IDLE を自動遷移させる)
ros2 service call /panel_navigator/go_to_panel \
  th_system_msgs/srv/GoToPanel "{panel_id: 'panel_01'}"
# 到着(AT_PANEL)を確認したら:
ros2 service call /panel_navigator/complete_inspection \
  th_system_msgs/srv/CompleteInspection "{panel_id: 'panel_01'}"
# panel_02, panel_03 も同様に繰り返す

# 4. 全配電盤の点検完了後、再び mapless 追従で保管場所へ帰還
ros2 service call /mode_manager/set_mode th_system_msgs/srv/SetMode \
  "{requested_mode: 7, requester: 'cli'}"
```

合格基準: 各ステップでモード遷移が `mode_manager` に拒否されないこと、ステップ2で
`/cmd_vel` がゼロのまま `/person/status` が更新され続けること、各配電盤に
`arrival_threshold_m`(0.3m)以内で到達すること、最後に試験員に追従して
スポーン地点付近まで戻れること。

### プリセット YAML スキーマ

```yaml
scenario:
  description: "..."
  recommended_mode: 7            # 起動ログに set_mode コマンドを表示
  world: narrow_room.world       # worlds/ 相対 (必須)
  slam: true                     # false のとき map_yaml が必須
  map_yaml: ""                   # maps/ 相対
  robot_spawn: {x: 0.0, y: 0.0, yaw: 0.0}
  person:
    pattern: waypoints           # waypoints | patrol | approach | static
    waypoints: [x1, y1, pause1, x2, y2, pause2, ...]   # flat リスト
    move_speed: 0.4
  relay:
    max_detect_range: 8.0
    occlusion_check: false       # true で遮蔽(LOS)判定を有効化
    occlusion_segments: []       # flat [x1,y1,x2,y2,...] world 座標の壁線分
  obstacle:
    enabled: false
    bounds: {x_min: -4.0, x_max: 4.0, y_min: -3.0, y_max: 3.0}
    move_speed: 0.5
  planning_overrides:            # planning_params.yaml の後に dict で上書き
    follow_planner_mapless: {stop_distance: 1.0, ...}
```

整合性は純粋 pytest で検証できる（ワールド・地図の参照切れ、配列長など）:

```bash
python3 -m pytest src/th_testing/test/test_scenario_configs.py -v
```

### 遮蔽（LOS）チェックの仕組み

`lost_reacquire` では `gazebo_person_relay.py` がロボット→人物の視線と
`occlusion_segments`（遮蔽板の壁線分）の交差を判定し、遮られている間は位置更新を
止める。`lost_timeout_sec`（1.0 秒）経過で自然に `is_lost: true` となり、
人物が再び見えると自動で再捕捉する。`is_lost` が見えている状態から見失いに変わった瞬間に
`evt.target_lost` を 1 回だけ出す（実機の `person_tracker_bridge` と同じ意味）。
**ワールドの遮蔽板を動かしたら、シナリオ YAML の `occlusion_segments` も必ず同期**
させること（`lost_reacquire.world` のヘッダコメントに端点座標一覧あり）。

### wide_area 用地図の生成

`wide_area` プリセットは `maps/wide_area_map.yaml` を参照する。未生成の場合は:

```bash
# 1. SLAM モードで起動し、テレオペで柱を全て通る一周を走行
ros2 launch th_bringup gazebo.launch.py scenario:=wide_area slam:=true
ros2 launch th_bringup teleop.launch.py direct:=true   # 別ターミナル

# 2. 地図を保存する（maps/ は .gitignore で全部除外されるのでコミットされない。使う PC ごとに作る）
ros2 run nav2_map_server map_saver_cli \
  -f /root/th_ws/src/th_bringup/maps/wide_area_map \
  --ros-args -p use_sim_time:=true -p save_map_timeout:=10000.0
```

narrow_room / cluttered / lost_reacquire は保存した地図を使わない
（モード 7 は mapless、モード 2 の検証は `slam:=true` のライブ地図で行い、
ワールド編集と地図の乖離を防ぐ）。

---

## Step by Step：初回シミュレーション実行手順

### Step 1: Docker コンテナで起動

**Linux ホストの場合:**

```bash
xhost +local:docker            # X11 転送を許可
docker compose run --rm th_robot bash
```

**Windows (WSL2) の場合:**

```bash
# VcXsrv や X410 などの X サーバーを起動してから
export DISPLAY=:0
docker compose run --rm th_robot bash
```

> **補足:** 現行構成では LiDAR はラズパイ側に接続するため、`docker-compose.yml` の
> `devices:` (`/dev/lidar`) はコメントアウト済み。PC に LiDAR を USB 直結する場合のみ
> コメントを解除する。

### Step 2: ビルド

```bash
# コンテナ内
cd /root/th_ws
colcon build --symlink-install   # コンテナを作るたび・C++ を変えたとき
source install/setup.bash
```

> **新しいコンテナではこのビルドが毎回要る。**イメージに入っているのは外部依存（sllidar_ros2・DR-SPAAM）のビルドだけで、このリポジトリのパッケージはマウントした `src/` から組む（`build/`・`install/` はマウントされないので、`docker compose run --rm` のたびに消える）。同じコンテナの中なら、Python スクリプトの変更は `--symlink-install` で即時反映され、C++ パッケージ（`th_safety` など）を変えたときだけ組み直す。

### Step 3: SLAM で地図を作成

```bash
# ターミナル 1: シミュレーション起動（初回は SLAM モード）
ros2 launch th_bringup gazebo.launch.py

# ターミナル 2: クローラーテレオペ（別 xterm ウィンドウが開く）
ros2 launch th_bringup teleop.launch.py direct:=true
```

xterm ウィンドウをクリックしてフォーカスを与えてからキー操作:

| キー | 動作 |
| --- | --- |
| `w` | 直進前進 |
| `s` | 直進後退 |
| `q` / `e` | 超信地旋回 左 / 右（その場旋回） |
| `a` / `d` | 緩旋回前進 左 / 右（円弧走行） |
| `z` / `c` | 緩旋回後退 左 / 右（円弧走行） |
| `x` / Space | 停止 |
| `+` / `-` | 並進速度を ±0.05 m/s |
| `[` / `]` | 旋回速度を ±0.1 rad/s |

RViz2 で `/map` に地図が表示されたら部屋全体を走り回り、地図を保存:

```bash
# ターミナル 3
ros2 run nav2_map_server map_saver_cli \
  -f /root/th_ws/src/th_bringup/maps/th_map \
  --ros-args -p use_sim_time:=true -p save_map_timeout:=10000.0
```

### Step 4: 追従動作の確認

> **⚠ いまは機体が走らない**（冒頭の注記。旧 FSM を CLI で切り替えても `state_manager` は `IDLE` のままで、速度上限が `stop`）。以下は当時の確認手順の記録。

```bash
# ターミナル 1: 地図ありで起動（AMCL 自己位置推定）
ros2 launch th_bringup gazebo.launch.py \
  slam:=false map_yaml:=/root/th_ws/src/th_bringup/maps/th_map.yaml
```

起動から約 10 秒後（Nav2 が active になってから）、モードを FOLLOWING に切替:

```bash
# ターミナル 2
ros2 service call /mode_manager/set_mode th_system_msgs/srv/SetMode \
  "{requested_mode: 2, requester: 'cli'}"
```

Gazebo ウィンドウで Inspector（試験員役）が移動し、ロボットが追従することを確認する。Inspector は Gazebo 起動 1 秒後から配電盤前を往復し始める。

> FOLLOWING モード中に手動操作したい場合は `requested_mode: 5` (MANUAL) に切替え、別ターミナルで `ros2 launch th_bringup teleop.launch.py` を実行する。

### Step 5: MAP不要の軌跡追従モード（FOLLOWING_MAPLESS）の確認

> **⚠ いまは機体が動かない**（冒頭の注記。`follow_planner_mapless` の出力 `/cmd_vel_retreat` を twist_mux が購読していない）。以下は当時の確認手順の記録。

`follow_planner_mapless.py` は Nav2・SLAM 占有格子を一切使わず、`/odom`（ホイールオドメトリ）と `/scan_filtered`（死角マスク済み生 LiDAR スキャン）だけで動く追従モード。地図読み込み・AMCL・Nav2 のゴール計画が不要なため、**地図を作る前でも検証できる**。

`RobotMode.msg` に `FOLLOWING_MAPLESS` 定数を追加しているため、検証前に **`th_system_msgs` を含むフルビルドが必須**:

```bash
cd /root/th_ws
colcon build --symlink-install
source install/setup.bash
```

起動（SLAM/地図の有無に関わらず動作確認できる。Nav2 自体はこの起動コマンドで引き続き立ち上がるが、`follow_planner_mapless` はそれを一切参照しない）:

```bash
ros2 launch th_bringup gazebo.launch.py
```

FOLLOWING_MAPLESS へ切替（CLI から）:

```bash
ros2 service call /mode_manager/set_mode th_system_msgs/srv/SetMode \
  "{requested_mode: 7, requester: 'cli'}"
```

（作り直す前の画面には「軌跡追従(マップ不要)」ボタンがあった。今の画面には無い）

確認項目:

| 確認項目 | 方法 | 期待動作 |
| --- | --- | --- |
| 軌跡追従 | Inspector（または `person_mover.py --pattern:=patrol`）を移動させる | Nav2 にゴールを送らず、`/cmd_vel_retreat` に直接速度指令が出て試験員の軌跡を遡って追従する |
| 接近時は退避せず停止 | `person_mover.py --ros-args -p pattern:=approach -p approach_dist:=0.6` 等で `stop_distance`（現行設定 0.5m・狭所向け）以内に接近させる | 後退・旋回せず、その場で停止する（`/cmd_vel_retreat` がゼロ） |
| 停止後の追従再開 | 接近させた後、`resume_distance`（現行設定 0.7m）以上離す | 自動的に追従を再開する（オペレータ操作不要） |
| 進路上障害物での停止 | ロボットの進行方位上（軌跡ゴールへのベアリング方向）に障害物モデルを置く | 試験員との距離に関わらずその場で停止する |
| フェイルセーフ | `/scan_filtered` を止める（`lidar_filter` ノードを kill 等） | スキャン未受信になった時点で停止する（安全側） |

停止理由はログで確認できる:

```bash
ros2 topic echo /rosout | grep follow_planner_mapless
# "停止中（理由: person_close/obstacle_ahead/no_pose/no_scan）" または "追従再開" が出力される
```

`/cmd_vel_retreat` を直接確認する場合:

```bash
ros2 topic echo /cmd_vel_retreat
```

> **⚠ このトピックは現在どこにも繋がっていない（2026-09-06）。** `twist_mux` は
> `WP-SAFE-03` 以降 `/cmd_vel_behavior`(20) / `/cmd_vel_nav`(10) / `/cmd_vel_manual`(30)
> しか購読しないため、ここに値が出ていても**機体は退避しない**。「値は出るのに動かない」
> のが現在の正常な状態で、故障ではない。実際に機体が受け取る最終指令を見るなら
> `ros2 topic echo /cmd_vel`（`obstacle_limiter` の出力）を見ること。

> `planning_params.yaml` の `follow_planner_mapless` は現在 **狭所向け設定
> (stop 0.5 / resume 0.7 / obstacle 0.45 / lookback 0.5)**。広所向け設定
> (stop 1.0 / resume 1.3 / obstacle 1.0 / lookback 1.0) は `scenario:=wide_area`
> の `planning_overrides` として適用される。

`bringup.launch.py` は `use_stub:=true` のときだけ旧 FOLLOW 系のノードを起動する（`start.sh` の既定では起動しない）。起動しても同じ理由で機体は動かない。

---

## ワールド環境の構成

```txt
panel_room_no_actor.world（デフォルト / panel_shuttle）
  部屋サイズ: 10m × 8m、配電盤 3 台（北壁・青い箱）、幅 1.4m の仕切り通路
  試験員:     cylinder モデル（person_mover.py で自動移動）

narrow_room.world（narrow_room）
  8×6m。幅 1.2m の L 字通路 + 幅 0.9m の狭窄部

wide_area.world（wide_area）
  20×16m ホール。非対称配置の柱 7 本 + 壁アルコーブ（SLAM/AMCL の特徴用）

cluttered.world（cluttered）
  10×8m。机 3（脚のみ collision）・椅子 4・柱 2。LiDAR には細い脚だけ映る

lost_reacquire.world（lost_reacquire）
  12×8m。自立遮蔽板 3 枚（occlusion_segments と同期必須）

panel_room.world（旧 actor 版・保守のみ）
  試験員:     Gazebo Actor（walk.dae アニメーション付き人物）
```

ワールドを追加する際の必須構成（`gazebo_ros_state` プラグイン等）は
`th_bringup/worlds/README.md` を参照。

---

## 試験員（Actor/Cylinder）の制御

試験員は cylinder モデル `inspector` を `person_mover.py` が動かす方式が標準
（シナリオプリセットの `person:` セクションで自動設定される）。
手動で動かし直す場合:

```bash
# 巡回パターン（配電盤前を往復）
ros2 run th_perception person_mover.py --ros-args -p pattern:=patrol

# 接近パターン（接近停止ロジックのテスト）
ros2 run th_perception person_mover.py --ros-args \
  -p pattern:=approach -p approach_dist:=0.6

# 静止パターン（静止時再配置のテスト）
ros2 run th_perception person_mover.py --ros-args -p pattern:=static

# 任意経路（flat [x, y, pause_sec, ...]。pattern より優先される）
ros2 run th_perception person_mover.py --ros-args \
  -p waypoints:="[1.0, -1.0, 2.0, 4.0, -1.0, 3.0]"
```

旧 actor 版（`panel_room.world`）はウェイポイントを world ファイルの
`<trajectory>` セクションで編集する。新規シナリオでは使用しない。

---

## 確認できるシナリオ

| シナリオ | 設定 | RViz2 で見るもの |
| --- | --- | --- |
| 通常追従 | `pattern:=patrol` | ロボットが試験員の後ろ 1.5m を追従 |
| ~~近接退避~~ | `pattern:=approach` | ~~0.8m 以内で `/cmd_vel_retreat` が発行され後退~~ **現在は後退しない**（`/cmd_vel_retreat` が twist_mux から外れているため。トピックには値が出る） |
| 狭路真後ろ追従 | 仕切り壁の通路を通る | 角度オフセットが 0° になる |
| 静止再配置 | `pattern:=static` | 2 秒後に試験員の側面〜背面に移動 |
| 試験場の一連フロー | `scenario:=panel_shuttle`(手順は上記参照) | mapless追従→IDLE待機→配電盤巡回→mapless帰還(当時の Spec.md §9) |
| E-Stop | タブレット UI の非常停止 | ロボットが即時停止し ESTOP モードへ |
| MAP不要軌跡追従 | `FOLLOWING_MAPLESS` へ切替 + `pattern:=approach` | 地図・Nav2 なしで追従、接近時は退避せず停止(詳細は Step 5 参照) |
| 狭所追従 | `scenario:=narrow_room` + モード 7 | 幅 1.2m 通路を壁接触なしで追従 |
| 広所追従 | `scenario:=wide_area` + モード 7 | 広所パラメータ (1.0/1.3) で停止・再開 |
| 什器環境 | `scenario:=cluttered` + モード 7→2 | 机脚の間を追従、wanderer 回避 |
| ロスト再捕捉 | `scenario:=lost_reacquire` + モード 7 | 遮蔽で is_lost → 捜索 → 再捕捉 |

> E-Stop 以外の行はどれも追従（モード 2・モード 7）を使うので、いまは機体が走らず確かめられない（冒頭の注記）。

---

## RViz2 の見方

起動時に表示される `th_sim.rviz` レイアウト:

| 表示 | 説明 |
| --- | --- |
| 赤い点群 | `/scan`（生スキャン、アルミ角柱の死角含む） |
| 緑の点群 | `/scan_filtered`（死角マスク済み、Nav2 が使用するもの） |
| グレーの地図 | SLAM で作成中の `/map` |
| 薄い色のオーバーレイ | ローカル costmap（Nav2 の障害物回避に使用） |
| 青い線 | Nav2 の計画経路 |
| 黄色い球 | 試験員の予測位置（`/person/predicted_position`） |
| ロボットモデル | URDF から生成された 3D モデル |

---

## よくある問題と対処

### Gazebo が起動しない（画面が出ない）

```bash
# X11 転送を確認
echo $DISPLAY           # :0 や :1 が表示されるべき
xhost +local:docker     # ホスト側で実行

# Docker 内で確認
glxinfo | head -5       # OpenGL が使えるか確認
```

### ロボットが Gazebo でスポーンされない

```bash
# spawn を手動で再実行
ros2 run gazebo_ros spawn_entity.py \
  -topic /robot_description -entity th_robot -x -4 -y -3 -Y 0
```

### walk.dae が見つからない（Actor エラー）

`panel_room_no_actor.world` に切り替えてください:

```bash
ros2 launch th_bringup gazebo.launch.py \
  world:=$(ros2 pkg prefix th_bringup)/share/th_bringup/worlds/panel_room_no_actor.world
```

### /scan が来ない（LiDAR プラグインが動かない）

```bash
# Gazebo プラグインのロードを確認
ros2 topic list | grep scan
# → /scan が表示されなければ URDF の gazebo_plugins.xacro を確認

# LiDAR の可視化を ON にして Gazebo で確認
# (gazebo_plugins.xacro の <visualize>false</visualize> を true に変更)
```

### 試験員の位置が /person/status に来ない

```bash
# Gazebo のモデル状態を確認
ros2 topic echo /gazebo/model_states | grep -A5 inspector

# リレーノードのログを確認
ros2 node info /gazebo_person_relay
```
