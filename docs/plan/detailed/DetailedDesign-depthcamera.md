# デプスカメラの詳細設計

仕様は [Spec-safety.md](../spec/Spec-safety.md) §2.6・[Spec-onsite.md](../spec/Spec-onsite.md) §4.0.4。
作業の一覧は [ImplementationPlan.md](../ImplementationPlan.md) §6「デプスカメラ」。いまは DC-1 だけを書いてある。

## 1. DC-1 シミュレーションの深度カメラ

`gazebo.launch.py` の引数で足す。**既定（`depth_camera:=false`）では、URDF・トピック・ノードを今までと変えない**
（故障注入の試験と fk-system の sim が同じ launch を使うため）。

| 引数 | 既定 | 意味 |
| --- | --- | --- |
| `depth_camera` | `false` | 深度カメラを載せ、LiDAR の高さを実機に合わせる（§1.2） |
| `link_delay` | `auto` | 無線の遅れを入れるか。`auto` は `depth_camera` と同じ |
| `scan_delay_ms` ／ `cmd_delay_ms` ／ `depth_delay_ms` | 85 ／ 150 ／ 34 | §2 |
| `depth_drop_rate` | 0.0 | 深度の 1 枚が届かない割合（0〜1）。`ros2 param set /sim_link_delay depth_drop_rate 1.0` で走行中に途絶させられる |
| `depth_hole_ratio` | 0.0 | 深度の画素が測れない（0 になる）割合 |
| `depth_tilt_err_deg` | 0.0 | TF は変えずにカメラだけ傾ける角度（正＝上へ・負＝下へ）。**床の誤検知は負で起きる**（−2.5 で 3 m 先の床が +11.7 cm に見えた）。試す値は [usage §2.2](../depth-camera-usage.md) の 1.5・2.5・4.4 |

### 1.1 トピック

| Gazebo 側（sim だけ） | 利用側 | 型 |
| --- | --- | --- |
| `/sim/depth/image` | `/depth_camera/depth` | `Image`。**16UC1・mm・0 は測れない**（実機の送信と同じ形。Gazebo は 32FC1・m） |
| `/sim/depth/color` | `/depth_camera/color` | `Image`（rgb8） |
| `/sim/depth/camera_info` | `/depth_camera/camera_info` | `CameraInfo` |
| `/sim/scan` | `/scan` | `LaserScan`。`link_delay` のときだけ間に挟む |
| `/sim/cmd_vel` | （元は `/cmd_vel`） | `Twist`。`link_delay` のときだけ、駆動プラグインがこちらを読む |

- Gazebo の `camera_info` は画像の中心が 1 画素ずれている（106.5。正しくは 105.5）。見上げの角度の 0.5° に当たるので、`sim_link_delay` が直してから出す。
- 212×120・設定は 15 fps（開発 PC の Xvfb で実際は 13 fps）。`header.stamp` は**撮った・測った時刻のまま**（遅れて届くので、使う側は stamp の時刻の TF を引く）。
- `sim_link_delay`（`th_perception`）は `/cmd_vel` を**購読するだけ**。「`/cmd_vel` に出すのは `obstacle_limiter` だけ」の決まりは変わらない。

### 1.2 取り付けと高さ

| 項目 | `depth_camera:=true` | 既定 |
| --- | --- | --- |
| 床から `base_link` | 0.10 m（箱の半分。床に接する） | TF 上 0.0391 m（実際の床との差が約 6 cm ある） |
| LiDAR の床からの高さ | **0.32 m**（実機と同じ） | 約 0.22 m（0.18 m の箱の上を通るが、実機とは違う） |
| カメラ | 前面中央 x 0.25 m・床から 0.57 m・上向き 15.2°・縦向き | なし |

Gazebo のセンサは専用のリンク `depth_sensor_link` に載せ、傾きの誤差もここに入れる。**センサの `<pose>` は URDF→SDF の変換で捨てられる**ので使わない。

フレームは `depth_link`（機体の向きに見上げを足したもの）と `depth_optical_frame`（z 前・x 右・y 下。画像の `frame_id`）。

### 1.3 場面

`scenario:=depth_obstacles`（`depth_obstacles.world`。10×8 m）。動く人・障害物は出さない。

| 物 | 高さ | ねらい |
| --- | --- | --- |
| 机（脚 4 本） | 天板 0.70 m | 脚だけ LiDAR に写る |
| 壁からの張り出し（脚なし） | 0.90 m | LiDAR に何も写らない |
| 低い箱 | 0.18 m | LiDAR の面より下 |
| とても低い板 | 0.05 m | **障害物にしてはいけない**（10 cm 未満） |
| 高い梁 | 下端 2.30 m | **障害物にしてはいけない**（2.0 m 超） |

### 1.4 画面の無い環境

カメラは描画が要る。**`DISPLAY` が無いと深度のトピックが 1 つも出ず、エラーも出ない**ので、launch が起動時に `DISPLAY` を確かめて止める。
起動前の後始末（`prelaunch_guard`）は、自分を起動した包み側（`xvfb-run`）を止めない。
画面が無ければ `xvfb-run -a -s "-screen 0 1024x768x24" ros2 launch …` で起動する（イメージに `xvfb`・`xauth` を足す）。

## 2. 遅れの値と根拠

| 経路 | 値 | 根拠 |
| --- | --- | --- |
| LiDAR → PC | **85 ms** | **ユーザーの記憶（2026-12-25）。使える実測が無い。**2026-08-20 の `meas06` の約 7 秒は、ラズパイの時計ずれを含む |
| PC → 車輪 | **150 ms** | 記録と記憶が一致。[安全性の検証結果](../../安全性の検証結果.md) §1.3 の「約 0.15 秒」。元の `brake_1111.csv` では、指令が 0 になってから車輪の減速が PC に届くまで 154〜208 ms（6 回）。車輪の速度は 100 ms ごとにしか届かないので、最大 100 ms の待ちを含む |
| 車輪・IMU → PC | 入れない | 上の値が戻りも含むため。別に足すと二重になる |
| 深度 → PC | **34 ms** | 1/4 の画像の実測の最大（中央 4・95% 6 ms。[premises §6](../depth-camera-premises.md)）。**無線の分だけで、撮影とカメラの処理は未測定** |

遅れは一定の値。`*_jitter_ms`（既定 0）でばらつきを足せる。順番は入れ替えない。
時間は壁時計で数える（sim の時計は刻みが粗い）ので、sim が実時間より遅いと、sim の時間では遅れが短くなる。

## 3. DC-1 の合格条件

1. 既定の起動で、URDF の展開結果と起動するノードが変わらない。
2. `scenario:=depth_obstacles` で、深度から戻した点が天板・張り出し・箱の実際の位置と 5 cm 以内で合い、同じ物が `/scan` には出ない（机は脚だけ）。
3. `/scan`・深度の届く遅れと、指令から動き出すまでの遅れが §2 の値どおり。
4. `depth_drop_rate` を 1.0 にすると深度だけが止まり、0 に戻すと再び届く。

### 3.1 結果（2026-12-25・開発 PC のコンテナ。`th_ws/scripts/depth_camera/sim_check.py`）

| 条件 | 結果 |
| --- | --- |
| 1 | 展開後の URDF が変更前と一致。深度・`/sim/` のトピックと `sim_link_delay` は 0 |
| 2 | 机の天板・張り出し・低い箱・薄い板・梁とも、近くの点が全部 5 cm 以内。`/scan` に写るのは机の脚だけ。2〜5 m 先の床の高さは 0.0 cm |
| 3 | `/scan` 中央 91 ms・深度 37 ms。指令から車輪が動くまで 178〜206 ms（16 回。実機の記録は 154〜208 ms） |
| 4 | 1.0 で深度 0 枚・`/scan` は続く。0.0 で再び届く |

**ノイズの無い理想の深度での値**で、実物の D435 の精度ではない。

## 4. DC-2 深度から障害物を取り出す

純コア `th_perception/depth_obstacle_core.py`（numpy だけ）と、それを呼ぶノード `depth_obstacles`。
あとの作業（3D 地図・経路計画・自動ブレーキ）は、どれもこの結果を使う。

### 4.1 手順（1 枚ごと。前の枚の結果に頼らない）

1. 深度を、TF の取り付け位置で機体の座標（`base_footprint`。床が z=0）に戻す。
2. **床の面を映像から求め、傾き（前後・左右）と高さのずれを直す。**IMU は使わない（加減速で自身の誤差が乗るため）。
   - 傾きは ±6° まで、カメラの真下での高さのずれは 5 cm まで。**床より下に点が多く出る面は床ではない**（低い台を床と取り違えないため）。
   - 床の点が足りない、または前後・左右のどちらかの広がりが 0.3 m に満たなければ「床が見えない」とする（傾きが決まらないため）。
3. 高さ 10 cm〜2.0 m・水平距離 3 m までの点を残す。
   **床が見えないとき**（物の目の前など）は、傾きを直さず、下限を「距離 × tan 4.5°」だけ上げる。背の高い物は出し続け、床を障害物にしない。
4. 隣り合う画素に、ほぼ同じ距離の仲間が 2 つ以上無い点を捨てる（単一の点・物の縁に出る偽の点。[Spec-safety.md](../spec/Spec-safety.md) §2.5）。
5. 5 cm のマスごとに 1 点にまとめる。

傾きの符号は ROS と同じ（前に傾く＝下を向くと正）。

### 4.2 ノード

| 出力 | 型 | 内容 |
| --- | --- | --- |
| `/depth_camera/obstacles` | `PointCloud2`（x・y・z） | 障害物の点。`base_footprint`・stamp は撮った時刻。**無ければ 0 点の点群を出す**（「見て無かった」と「見ていない」を分ける） |
| `/depth_camera/status` | `String`（JSON） | 1 枚ごと。`floor_ok`・`pitch_deg`・`roll_deg`・`points`・`process_ms` |

- **カメラが無ければ何も出さず、異常にもしない。**
- 処理が間に合わないときは古い枚を捨て、いつも最新の 1 枚を使う。
- いまは sim（`depth_camera:=true`）でだけ起動する。実機の bringup へは DC-8 で入れる。
