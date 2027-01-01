---
name: th-real-robot
description: th-system の実機（th_robot コンテナ・ラズパイ・ESP32・LiDAR・Wi-Fi の AP）を触るときの注意と構成。実機で bringup を起動・停止する、ノードを止める、実機で計測する、ネットワークや SSH を調べる、ESP32 に書き込む前に読む。
---

# 実機・ネットワーク

操作手順は `docs/使い方.md`、ネットワークの詳細と復旧は `docs/network.md`。

## 起動と停止

- **`th_robot` コンテナはユーザーが実機作業中のセッションであることがある。** デバッグ用にノードを起動・停止する前に必ず `docker exec th_robot ps -eo pid,etimes,args` で稼働中のプロセスを確認し、自分が起動したものだけを PID 指定で止めること（実際に `rotation_calib.py` が 50 分間走っている最中に遭遇した）。
- **実機で `bringup.launch.py` を直接起動するときは `lidar_source:=network` を必ず付ける**（`start.sh` は付けて起動する）。launch の既定は `local`（PC に USB 直結の LiDAR を前提に `sllidar_node` を起動する）で、実機の LiDAR はラズパイにあるため付けないと PC 側の `sllidar_node` が `code: 80008004` で落ちる。**`/scan` は DDS でラズパイから届くので `link_ok` は出てしまい、気づきにくい**（2026-09-21 に踏んだ）。`docs/使い方.md` §2。
- **`th_robot` コンテナの `install/` は古いままのことがある**（2026-09-21 時点で 9/3 のまま。新しい `.msg` が入っていないと起動できない）。実機で起動する前に、`docker exec th_robot` で `colcon build --symlink-install` を通す（待機中のコンテナなら可。約 1〜3 分）。`./start.sh --build` でも通せる（WebUI の本番ビルドも行う）。
- **`pkill -TERM -f "ros2 launch ..."` は launch 親しか殺さず、子ノードは生き残る。** 「止めたはずなのにポートが埋まっている」「修正したのに古い挙動のまま」はこれ。実際に古い `esp32_bridge` が残って新 bringup の 8766（当時は PC 側で待ち受けていた）/ rosbridge の 9090 を奪い、検証を 1 周無駄にした。`ps -eo pid,args` で ROS 関連を拾って **PID 指定で TERM** すること（`kill -9` は DDS discovery を壊すので使わない）。
- `docker exec th_robot bash -lc '... pkill -f <pattern> ...'`（`kill $(pgrep -f ...)` も同じ）は、パターンがこのシェル自身のコマンドライン（`-lc` の引数文字列全体）にマッチして**自分を殺す**。出力が一切出ず exit 143 になったらこれを疑う。**ホストの `pkill -f` も同じ**（`pkill -f vite` で exit 144 になり、後続の `rm` が実行されなかった）。スクリプトをファイルに書いてから実行するか、PID 指定で止める。
- **ノードを `kill -9` で落とすことを繰り返すと、コンテナ内の DDS discovery が壊れる。** 症状は「ノードは起動しログも出ているのに、他プロセスからサービス/トピックが一切見つからない」。`ls /dev/shm | wc -l` で `fastrtps_*` の残骸が溜まっているか確認する（ROS プロセスが 0 なのに大量にあれば該当）。`/dev/shm` の掃除だけでは直らないことがあり、その場合はコンテナ再起動が必要。デバッグ用ノードは `kill -TERM` で落とすこと。
- 長時間動くノード（`component_container_mt` 等）を `docker exec` から `&` で起動すると、シェル終了時に道連れになる。`setsid ... > log 2>&1 < /dev/null &` で切り離す。
- **実機をスクリプト（`/cmd_vel_manual_raw` など）で走らせるときも、WebUI の画面をどこかで開いておく。**開いている画面が無いと `zone: NA`・`speed_limit: stop` になり、指令が通っても `/cmd_vel` は 0 のまま（安全側の設計。2026-10-26 に ESP32 の書き込み後に踏んだ）。ESP32 の書き込みや通信断のあとは MANUAL が `PAUSE` に落ちるので、`/ui/jog_lease` を送るか画面で触れて `RUN` に戻す。

## 調べる・計測する

- `ros2 node list` はデーモンキャッシュの影響で新規ノードが反映されないことがある。`ros2 node list --no-daemon`（または `ros2 daemon stop` 後に再実行）で確実に最新状態を取得する。
  **ただし `--no-daemon` でも生きているノードを取りこぼすことがある。**「一覧に出ない」だけで死んだと判断しないこと。launch のログに `process has died` が無いか、当該ノードの起動 INFO が出ているかを併せて見る（`lidar_filter` が正常起動しているのに一覧に出ず、誤って「修正が効いていない」と判断しかけた）。
- **実機の計測は購読だけのスクリプトで行い、計測中に別の `docker exec` で ROS コマンドを叩かない。**`ros2 topic echo` や `ros2 node list --no-daemon` の負荷で、計測対象の受信ギャップが実際に悪化した（2026-09-21。同じ 10 分で操作ありは最大 480 ms、操作なしの 15 分は最大 361 ms）。実機の bringup を止めるときは `kill -INT <ros2 launch の PID>`（Ctrl-C 相当）で子ノードごと止まる。
- **別コンテナ（`--network host`）から `th_robot` のトピックを購読すると、一覧には出るのに 0 件しか届かない。**`th_robot` の IPC が private（共有不可）で、同じホストと見なした FastDDS が共有メモリで送るため。受ける側を UDP だけにする（`th_ws/scripts/vibe_measure/fastdds_udp.xml` を `FASTRTPS_DEFAULT_PROFILES_FILE` で渡す。2026-10-26）。

## ラズパイとネットワーク

- **ラズパイ (`mirs2602@192.168.5.1`) には `pip3` が無く、`ip route` に default gateway も無いためインターネットに出られない。** Python ライブラリが要る場合は、開発機で `pip3 download --platform manylinux2014_aarch64 --python-version 310 --implementation cp --only-binary=:all: <pkg>` して wheel を展開し、`PYTHONPATH` で読ませる（`docs/network.md`「ラズパイ: pi_serial_relay の導入」に実例）。`sudo` もパスワードが必要で非対話 SSH からは実行できない（systemd unit のインストール等は対話セッションでやる必要がある）。
- **実機のネットワークは「ラズパイが AP」。2026-10-21 から 2 バンド**（詳細・導入手順・復旧は `docs/network.md`。192.168.4.x や `th-esp32-ap` が出てくる記述は古い）。ラズパイの内蔵無線（2.4GHz）と、ラズパイに挿した Elecom WDC-433SU2M2（5GHz・外部ドライバ 8821au）を hostapd で別々に立て、`br0` で 1 つのネットワークに束ねている:

  | 機器 | IP | 役割 |
  |---|---|---|
  | ラズパイ `br0` | `192.168.5.1` | `wlan0`＝SSID `th-rpi-ap`（2.4GHz ch1。UnitV2 カメラ・昇降機 ESP32 用）／`wlx3897a478b19d`＝SSID `th-rpi-5g`（5GHz ch48・40MHz。PC 専用）。`/scan` 配信元・`pi_serial_relay`（駆動用 ESP32 はシリアル直結で無線を使わない。中継は WebSocket サーバー `:8766` で、PC の `esp32_bridge` が接続しに行く。先着 1 台で、他は 409。2026-11-19〜） |
  | ラズパイ `eth0` | `10.42.0.2` | 有線の退路（`th-wired`）。**AP の設定を触る前に必ずつなぐ**（PC 側は USB-LAN の 10.42.0.1）。有線の導入後は eth0 は br0 のスレーブ（`th-wired-br0`）。退路 10.42.0.2 は dispatcher が br0 に足す（`ipv4.method shared` のブリッジには NM の設定で 2つ目のアドレスが載らない） |
  | PC の AIC8800 `wlx6c1ff789d5d4` | `192.168.5.50` 固定 | **屋内のロボット専用**。`th-rpi-5g-aic`（`never-default`・powersave 無効・優先度 20・`autoconnect-retries 0`）。挿せば自動接続。ラズパイの時刻源（`NTP=192.168.5.50`）なので DHCP にしない。**5GHz では内蔵より遅延が小さい**（5 分ロス 0%・平均 1.2ms、2026-10-21）が、**2.4GHz では使えない**（2026-09-02 にロス 18%・最大 970ms、10-21 も平均 38ms） |
  | PC 内蔵 Intel `wlo1` | DHCP／`192.168.5.50` | 屋内はインターネット用（保存済みの Wi-Fi に自動接続）。屋外モードでは `th-rpi-ap-wlo1`（2.4GHz）でロボット回線。予備の `th-rpi-5g-wlo1` は autoconnect no。**ロボット AP に 2 枚同時につながない**（IP が重なる）。`nmcli device connect wlo1` は autoconnect no のロボット用を選び直すので使わない |

  - **UnitV2 と昇降機 ESP32 は 2.4GHz 専用**なので内蔵無線は 2.4GHz のまま。PC を 5GHz に分けたのは、AP が 1 つだと UnitV2 の映像が同じチャネルを 2 回通って帯域が半分になるため。PC↔ラズパイは約 28 → 上り 95／下り 59 Mbps、2.4GHz 側（hostapd）は上り 35／下り 44 Mbps（2026-10-21・机上）。
  - **ラズパイの規制ドメインが `00` だと 5GHz の AP が起動しない**（`/etc/modprobe.d/cfg80211.conf` で JP）。**hostapd の内蔵側に `ieee80211w=0` を書くと brcmfmac が接続を status 38 で拒否する。**8821au は `rtw_power_mgnt=0` にしないと RTT が平均 70〜100ms になる。**ラズパイのカーネルを変えたら 8821au をビルドし直す**（`~/src/rtl8821au-5.12.5.2`）。
  - **5GHz の W52 は電波法で屋外不可**（登録局を除く）。屋外では `th_ws/scripts/ap_band_switch.sh outdoor`（PC で実行）で 5GHz の AP を止め、PC も 2.4GHz の `th-rpi-ap` へ。WDC-433SU2M2 は 5GHz 専用（2.4GHz の AP にすると `AP-ENABLED` なのに電波が出ない）。
  - **`wlo1` をロボット回線にしているときにロボット AP が消えると、保存済みの学校 Wi-Fi 等へ移り、AP が戻っても戻らない。**屋内で AIC8800 を使えば起きない。
  - **USB 無線ドングルはラズパイの電源を切ってから抜き差しする**（動作中に挿したら USB が固まりラズパイごと応答しなくなった）。
  - **ラズパイの内蔵無線が起動時に `wlan1` になり、2.4GHz の AP（`hostapd@wlan0`）が起動しないことがある**（2026-12-11。8821au と名前を取り合う）。`/etc/systemd/network/10-th-wlan0.link`（MAC で `wlan0` に固定。正本は `th_ws/scripts/rpi_10-th-wlan0.link`）で防ぐ。**`sudo reboot` がシャットダウンの途中で固まることがある**（ping は通るのに SSH が拒否のまま。同日。原因はログが途切れて不明）。数分戻らなければ電源を入れ直す。
  - ラズパイの時刻源は PC の chrony（`NTP=192.168.5.50`）。PC が AP に繋がるまで `time-sync.target` 待ちで `rplidar.service` が起動しない。
  - PC が 2.4GHz 無線を 2 枚同時に使う状態は機内共存干渉を招くので避ける。PC の中で 5GHz が 2 枚（ロボット ch48・インターネット ch36）だと、インターネットに負荷をかけたとき下りが 59 → 34 Mbps に落ちる。
  - 切り分けの定石: `ping` の「ロス」は RTT が数秒に伸びると過大に出る。**TCP スループット（`dd | ssh 'cat >/dev/null'`）で測る。**USB ドングルのドライバの自己申告値（`Link Quality` 等）は信用しない。
