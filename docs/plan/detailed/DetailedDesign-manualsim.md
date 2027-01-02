# 人が操作するシミュレーション（manual sim）

2026-12-16 ユーザー指示: **現場再現シミュレーション環境で、人が操作してロボットの動作を確認できるようにする。
画面でロボットの実際の動きを見られるようにし、十分な速さで反応させる。**
実機の挙動は変えないので `spec/` は変わらない。使い方は [simulation.md](../../simulation.md)「人が操作するシミュレーション」。

---

## 0. 結論

| 項目 | 決まり |
| --- | --- |
| 操作 | **実機と同じ WebUI** を使う。sim 専用の操縦口は作らない（ジョグは `jog_gate` → `twist_mux` → `obstacle_limiter` の本物の経路を通る） |
| 見る | **ブラウザの 3D 画面（sim ビューア）**。Gazebo の真の位置を描く。1 つの画面に 3D と WebUI を並べる。Gazebo の画面（`gzclient`）は使わない（WSL では描画が遅く、X の設定も要る） |
| 現場 | fk-system の生成器が作ったシーンのフォルダ（`world.world`・`scene.json`・あれば `scene.glb`）を**起動の引数で受ける**。現場再現版は非公開リポジトリにあり、**中身（配置・寸法・名前・見た目）をこのリポジトリに写さない**。シーンを渡さなければ th の `panel_room_no_actor.world` |
| 人・障害物 | 3D 画面の床をクリックして、人を歩かせる・箱を置く／消す（追従走行・障害物停止・呼び寄せの確認用） |
| 実機との分離 | コンテナ `th_manual_sim`・`ROS_DOMAIN_ID` 81・データは名前付きボリューム。`th_robot` コンテナと `th_ws/data` には触らない |

## 1. 反応の目標

| 測るもの | 目標 |
| --- | --- |
| 実時間に対する sim の速さ（RTF） | 0.95 以上 |
| 旋回の指令（rosbridge へ送った時刻）→ ビューアに届く真の向きが 0.005 rad 動くまで | 中央値 200 ms 以下・最大 400 ms 以下 |
| 並進の指令 → 配信される cmd（/cmd_vel）が 0 でなくなるまで | 中央値 200 ms 以下・最大 400 ms 以下 |

並進で 2 mm 動くまでの時間は参考値として出すだけにする（ロボット自身の
加速度制限で遅れゼロでも 0.3〜0.4 秒かかるため、目標にはしない）。
| ビューアへの位置の配信 | 40 Hz 以上（画面は補間して描く） |

機体の加速度の制限（S 字の加減速）は本物の挙動なので、速く見せるために外さない。

## 2. 構成

```
ブラウザ http://localhost:8090/ ─┬─ 3D（three.js）◀─ ws :8091 ─ sim_view_server ◀─ /gazebo/model_states・/scan・/cmd_vel・/system/state
                                 └─ WebUI（iframe :5173）◀▶ rosbridge :9090 ◀▶ 本物の state_manager・jog_gate・…
                                      床クリック ─ ws ─▶ sim_view_server ─▶ /gazebo/set_entity_state（人・箱）
```

| 部品 | 置き場 | 役割 |
| --- | --- | --- |
| 起動 | `th_ws/scripts/manual_sim.sh`（Linux／WSL）・`th_ws/manual_sim.cmd`（Windows。WSL の `.sh` を呼ぶだけ） | 引数の確認・WebUI のビルド・コンテナの起動。前景で動き、Ctrl-C で全部止まる |
| ふだんの入口 | 直下の `sim.cmd`（Windows）・`sim.sh`（Linux）。初回の Docker の導入は `th_ws/scripts/sim_setup_docker.sh` | WSL と Docker の有無を確かめ（無ければ聞いてから入れる）、`--scene default --open` を付けて上の起動を呼ぶ。説明書は [シミュレーションの始め方.md](../../シミュレーションの始め方.md) |
| コンテナの中 | `th_ws/sim_viewer/container_entry.sh` | `src` をボリュームへ写す → `colcon build` → ワールドの前処理 → launch とサーバ |
| ワールドの前処理 | `th_ws/sim_viewer/world_prep.py`（ROS 非依存） | §3 |
| 中継サーバ | `th_ws/sim_viewer/sim_view_server.py`（配線）・`sim_view_core.py`（ROS 非依存） | §4 |
| 画面 | `th_ws/sim_viewer/web/`（ビルド不要の ES modules。three.js は `web/vendor/` に同梱） | §5 |
| launch | `gazebo.launch.py` の引数 `operator:=true` | §6 |

## 3. ワールドの前処理

元のファイルは変えず、写しを作る。**標準ライブラリだけで書く。**

- `gazebo_ros_state` を名前空間 `/gazebo`・`update_rate` 50 にそろえる（無ければ足す。fk の生成物は名前空間なし）。
- モデル `inspector`（人）が無ければ足す。脚 2 本（半径 0.06・左右 ±0.1・高さ 1.0）に当たり判定、胴は見た目だけ。`static`。既にあれば触らない。
- 置いておく箱 `sim_box_1`〜`sim_box_6`（0.3×0.3×0.6・`static`）を床下（z = -5）に足す。置く操作は移動だけにする（生成より速い）。
- 当たり判定の形（箱・円柱）を位置・向き・色つきで `primitives.json` へ書く（`.glb` が無いときの描画・人の衝突判定・遮蔽に使う）。`pose` は model → link → collision の順に合成する。`<include>`・メッシュは対象外で、飛ばした数をログに出す。
- 人の遮蔽の線分: 高さ 1.0 m 以上の箱ごとに対角線 2 本（凸四角形を分ける直線は必ず対角線のどちらかと交わる）。`gazebo_person_relay` の `occlusion_segments` の形で `occlusion.json` へ。

## 4. 中継サーバ

- HTTP: 8090（ビューアと `primitives.json`・`scene.glb`・`config.json`）・5173（WebUI の `dist`）。WebSocket: 8091。
- **待ち受けは `--bind` で決める**（既定 127.0.0.1。コンテナ内ではブリッジ公開を受けるため 0.0.0.0）。公開の範囲は `manual_sim.sh` の `-p` が決め、`--lan` なしでは 127.0.0.1 だけに公開する。`--lan` は Origin の検査と `config.json` の lan にだけ効き、`--bind` では緩めない（ホストネットワーク＋SHM だけの DDS では slam_toolbox 再起動後に deserialize_map が返らなかった実測のため）。
- WebSocket は `Origin` のホストがページと同じもの（localhost／127.0.0.1、`--lan` のときは自分の Host）だけを受ける。
- `config.json` は `bounds`・`lan` と、報告（§5）に書く `commit`・`log`（ログの名前）・`default_scene`。値は `manual_sim.sh` → `container_entry.sh` → サーバの引数で渡る。
- 送信は最新値だけ。遅い相手には溜めずに捨てる（溜めると遅れが積もる）。

| 向き | 形（JSON） |
| --- | --- |
| → 画面 50 Hz | `{"type":"pose","t":sim秒,"robot":[x,y,yaw],"person":[x,y,yaw],"person_hidden":false,"boxes":[[id,x,y],…],"cmd":[v,w],"vel":[v,w]}`（`person_hidden` は「人を消す」中は true） |
| → 画面 10 Hz | `{"type":"scan","t":…,"pose":[x,y,yaw],"a0":…,"da":…,"r":[…]}`（無効は `null`。`pose` はスキャン時の機体） |
| → 画面 変化時＋1 Hz | `{"type":"status","mode":…,"state":…,"estop":…,"rtf":…}` |
| ← 画面 | `person_goto {x,y,speed}`・`person_stop`・`person_place {x,y}`・`person_hide`（人を床下へ退かす。#89）・`box_put {x,y}`・`box_remove {id}`・`box_clear` |

- 人は目的地へまっすぐ歩く。壁・箱（半径 0.25 の円で判定）と機体の手前で止まる。経路探索はしない。速さは 0.1〜2.0 m/s に丸める。
- 受けた値は有限の数か・シーンの範囲内かを確かめる。壊れた入力で落ちない。機体のすぐ上（0.5 m 以内）には人も箱も置かない。
- 移動の送信は 50 Hz まで。動いていないときは送らない。

## 5. 画面

- 左に 3D、右に WebUI。境目をドラッグして幅を変える。WebUI は別タブでも開ける。
- 視点: 追いかける（既定）・真上・自由。`scene.glb` があれば描き、無ければ `primitives.json` の形を描く。`.glb` は Z が上のまま書き出してある。
- **自由の視点は、見る中心も動かせる**（2026-12-19 ユーザー決定・#89）。左ドラッグで回す・ホイールで寄る／引くのは今のまま、右ドラッグ（または Shift＋左ドラッグ）で中心を床に沿って平行に動かす。動かした中心は機体に付いて回らず、「機体に戻す」で機体の上へ戻す。押したまま画面の外で離してもドラッグを終える（#87）。
- 機体は URDF の寸法（0.5×0.5×0.2）と前の向きの印。人・箱・LiDAR の点（切替）・通った跡。
- **描画は 2 つの受信の間を補間する。遅らせるのは受信 2 回分（約 40 ms）まで。**途切れたら最後の位置で止め、「映像が止まっています」を出す（動いているように見せない）。
- 上の帯: モードと状態・指令と実際の速度・RTF。RTF が 0.9 を切ったら色を変える。
- 床の操作: 「人を歩かせる」「人を置く」「箱を置く」「箱を消す」を選んでクリック。何もしないときは「操作しない」を選ぶ（2026-12-19 #89。旧「床をクリック」「視点のみ」の札は意味が伝わらなかった）。
  - **ボタンは役割ごとに色と形で分ける**: 視点の 3 つ・床の操作・一度押すだけの操作（「人を消す」「箱を全部消す」「機体に戻す」）・表示の切り替え（「LiDAR の点」）。札は「クリックで:」のように、押したあと何が起きるかが分かる言葉にする。
  - **人を歩かせた行き先に印を出す**。着いた・止まった・置き直した・消したら印を消す。
  - **「人を消す」**: 人を部屋の外（床下）へ退かし、追従や障害物の確認を人なしで試せるようにする。「人を置く」で戻す。
- **報告: 上の帯の右端の「バグ報告」「機能提案」**（2026-12-17 ユーザー指示。中身は `web/report.js`）。
  - GitHub の Issue フォーム（`3-sim-bug.yml`・`2-spec-change.yml`）を、`context` の欄に状況を書き込んだ URL で別の窓に開く。**送信は人がする。**画面は鍵もトークンも持たない。
  - バグ報告の状況: 日時・コミット・モードと直近 6 件の移り変わり・機体と人と箱の位置・指令と実際の速度・RTF・ログの名前。機能提案は日時・コミット・モードだけ。
  - **位置とログの名前は、公開の既定シーンと分かっているときだけ書く**（現場のシーンは非公開で、Issue は誰でも読める）。分からないときは書かない。
  - 選択式の欄は URL で埋まらない（2026-12-17 に確認）。「どこで起きたか」を選ばずに済むよう、sim 用のフォームを分けた。欄の id を変えたら `report.test.mjs` が落ちる。

## 6. launch（`operator:=true`）

既定は `false` で、**これまでの使い方（fk・dg の sim、故障注入）では何も変わらない**。`true` のとき、実機の `bringup.launch.py` と同じ定義で足す:

| 足すもの | 理由 |
| --- | --- |
| `jog_gate` | **今の sim には無く、WebUI のスティックで機体が動かない** |
| `map_downsampler`・`onsite_map_downsampler` | WebUI の地図（`/route/map_view`・`/onsite/map_view`） |
| `route_recorder`・`replay_runner`（`use_map_frame`・同じ `map_session_id`） | 教示・再生。**今まで sim で試せなかった** |
| `map_freezer` と slam_toolbox の `/map` → `/map_live` | 実機と同じ地図の凍結 |
| `slam_control` の `startup_mapping: true` | `start.sh`（`enable_route_slam:=true`）と同じ |
| gazebo_ros へ `params_file`（`publish_rate: 50.0`） | /clock を既定 10 Hz から上げて sim 時刻の刻みを細かくする。200 Hz は Python ノードの CPU が上がるだけで反応は同じだった（実測）ため 50 Hz |

ほかに `person_motion:=auto|none`（`none` で `person_mover` を起動しない。二重に動かさない）、
`person_occlusion_file:=<path>`（§3 の線分を `gazebo_person_relay` へ渡す）。

## 7. 画面から深度カメラを付ける（2027-01-02 ユーザー指示）

**3D 画面のボタンで深度カメラを付け外しし、その場で働きを確かめられるようにする。**カメラの中身（ノード・遅れ・値）は [DetailedDesign-depthcamera.md](DetailedDesign-depthcamera.md) のまま変えず、起動の引数を渡すだけにする。

### 7.1 選べるもの

| 札 | 値 | launch へ渡すもの |
| --- | --- | --- |
| なし（既定） | `off` | 何も足さない（今までと同じ） |
| 付ける | `on` | `depth_camera:=true depth_planning:=false`（検出・3D 地図・警告だけ。実機の既定と同じ） |
| 付けて避ける | `avoid` | `depth_camera:=true depth_planning:=true`（経路計画でも避ける） |

- カメラは機体の形（URDF）に入るので、**切り替えは sim の起動し直しになる**。押したら確認を出し、機体・人・物が最初の位置に戻ること、保存した地図と経路は残ることを知らせる。
- 付けると、LiDAR の高さが実機と同じ 0.32 m になり、無線の遅れも入る（`link_delay:=auto`）。操作の反応が約 0.15 秒遅くなるのは正しい動き。
- 最初から付けるときは `sim.cmd --depth-camera on`（`off`／`on`／`avoid`）。

### 7.2 起動し直し

| 段 | すること |
| --- | --- |
| 画面 → サーバ | `{"type":"depth_mode","mode":…}`。3 つの値以外・いまと同じ値・使えないとき（§7.4）は捨てる |
| サーバ | 値を `--depth-request-file` へ書き、終了コード **75** で終わる（ほかの終わり方と区別する） |
| `container_entry.sh` | 75 なら launch を止めて子（`gzserver` など）が消えるのを待ち、新しい値で launch とサーバを起動し直す。**ビルドと前処理はしない**。75 以外は今までどおり全部止める |
| 画面 | 「起動し直しています」を出し、`status` の `depth_mode` が頼んだ値になり `mode` も届いたら、ページを読み込み直す。120 秒で来なければ、黒い窓を見るよう案内する |

描画には仮想画面が要る。`container_entry.sh` が `Xvfb` を 1 つ起こして `DISPLAY` を渡す（`xvfb-run` で包むと、止める合図が launch に届かない）。

### 7.3 見えるもの・置けるもの

- **「カメラの点」**: `/depth_camera/obstacles`（機体の座標）を、**撮った時刻の機体の位置**で部屋の座標に直して描く。5 Hz まで・2000 点まで。LiDAR の点とは色を分ける。カメラがあるときだけ札を出し、既定で入れる。
  `{"type":"depth","t":…,"p":[[x,y,z],…]}`。点が 0 個でも送る（消えたことが分かるように）。
- 上の帯に「カメラ: 障害物 N 点」。2 秒来なければ「カメラ: 途絶」。
- **LiDAR に写らない物**: 「低い箱を置く」（`sim_low_1`〜`3`。0.4×0.4×0.18）・「机を置く」（`sim_desk_1`〜`2`。天板 1.0×0.6・上面 0.70・厚さ 0.04、脚 4 本 0.05 角）。今の箱（高さ 0.6）は LiDAR に写るので、カメラの確認にならない。今の箱と同じく床下に用意して動かす。カメラなしでも置ける（付けたときとの違いを見るため）。消すのは今の「箱を消す」「箱を全部消す」（札は「物を消す」「物を全部消す」に変える）。
- 機体の中心から、低い箱は 0.5 m・机は 1.0 m 以内には置けない。

### 7.4 前のイメージ

2026-12-25 より前に作ったイメージには `Xvfb` が無い。`manual_sim.sh` が起動前に確かめ、無ければ**そのイメージの上に `xvfb`・`xauth` だけを足す**（全部は作り直さない）。入れられなければ sim はカメラなしで起動し、ボタンは押せない形にして理由を出す。

## 8. sim で確かめられないこと

駆動用 ESP32・昇降機・始業点検・校正・物理非常停止・人検出（人の位置は真値）・実機の滑りと死角。
深度カメラは理想の深度（ノイズなし）で、実物の D435 の精度・誤検知は分からない。
**sim で動いたことを実機で確認したことにしない。**
