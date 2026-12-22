# ネットワーク構成と復旧手順 (ラズパイ AP)

[← README に戻る](../README.md)

> **2026-09-02 に実機で全面的に確認・書き直した。** それ以前のこのファイルは
> 「ESP32 を AP にする」構成を前提にしていたが、**その構成はもう使っていない。**
> 192.168.4.x の IP・`th-esp32-ap` という SSID が出てくる記述を見かけたら古い。
>
> **2026-09-05 追記: ESP32 は無線を一切使わなくなった。** 第4回3階教示再生走行
> 試験で ESP32 の WiFi 通信エラーが頻発し教示中に衝突を繰り返したため、
> ESP32↔PC 間の無線 WebSocket を廃止し、**ESP32 はラズパイへ USB-UART で直結**、
> ラズパイ上の `pi_serial_relay` が代わりに WiFi 経由で PC の `esp32_bridge` と
> 接続する構成に変更した（[Spec.md](plan/spec/Spec.md) §6.1「ESP32 は無線を使わない」）。
> これまでの WiFi 対策の積み重ね（本ファイルの以下の記述）にもかかわらず ESP32 の切断は
> ほぼランダムに発生しており、過去の「改善した」という判断は検証run間のブレを誤認していた
> 可能性が高いと判断した。
>
> **2026-11-19 に接続の向きをさらに逆にした。**ラズパイの `pi_serial_relay` が
> **WebSocket サーバーとして待ち受け**、PC の `esp32_bridge` がクライアントとして
> 接続しにいく（[Spec-safety.md](plan/spec/Spec-safety.md) §6.4）。これでどの PC からでも
> 制御できるが、同時に制御するのは**先に接続した 1 台だけ**（他は 409 で断られる）。
>
> **以下の「PC↔ラズパイ」に関する記述は今も有効**（`/scan` に加えてこの区間で
> ESP32 のデータも運ぶようになった）。**「ESP32↔PC」に関する記述（WS 直結・
> `wifi_credentials.h` 等）は歴史的経緯として残すが、もう実体が無い。**

## 構成の全体像

**ラズパイを WiFi AP にし、PC をそのクライアントとして接続する**構成。
ESP32（駆動用）はラズパイに USB-UART で直結し、無線区間には出てこない。

> **2026-10-21 から AP は 2 バンド。**ラズパイの内蔵無線（2.4GHz）と、ラズパイに挿した
> Elecom WDC-433SU2M2（5GHz）の 2 つの AP を `br0` で 1 つのネットワーク（192.168.5.0/24）に
> 束ねている。**PC は 5GHz 側、UnitV2（カメラ）と昇降機の ESP32 は 2.4GHz 側**につなぐ。
> IP は以前と同じなので、`pi_serial_relay` も UnitV2・昇降機 ESP32 も設定を変えていない。
> 導入手順は「ラズパイ: 2 バンド AP の導入」。

```txt
ラズパイ (AP + LiDAR 配信 + pi_serial_relay)   br0 = 192.168.5.1/24（DHCP もここ）+ 10.42.0.2/24（有線の退路。dispatcher が足す）
  ├── wlan0 (内蔵 brcmfmac)    SSID: th-rpi-ap  2.4GHz ch1・20MHz   … UnitV2・昇降機 ESP32
  ├── wlx3897a478b19d (Elecom) SSID: th-rpi-5g  5GHz ch44+48・40MHz … PC だけ（屋内専用）
  ├── eth0                     10.42.0.2（有線の退路 th-wired。有線導入後は br0 のスレーブ（th-wired-br0）。退路は dispatcher が br0 に足す）
  └── USB-UART ── ESP32 (駆動用)                 (WiFi 不使用。シリアル直結のみ)

PC (Ubuntu, ROS2 コンテナ)   192.168.5.50   固定IP
  屋内: AIC8800 ドングル wlx6c1ff789d5d4 → th-rpi-5g（ロボット専用。挿せば自動でつながる）
  屋外: 内蔵 Intel wlo1 → th-rpi-ap（2.4GHz。ap_band_switch.sh outdoor）
  実演で無線が混むとき: USB 有線 NIC → LAN ケーブル → ラズパイ eth0（br0 配下。同 IP）
  esp32_bridge がラズパイの :8766 へ接続しに行く / rosbridge :9090

PC のインターネットは別系統（屋内のみ）:
  内蔵 Intel wlo1  DHCP  保存済みの Wi-Fi（NCT-WL-ST など）に自動接続  ← 既定経路
```

RPLIDAR S1 → ラズパイの `rplidar_ros` → `/scan` (`ROS_DOMAIN_ID=10`)。
ラズパイ側は systemd で自動起動する（ESP32 用の `pi_serial_relay` も同様。後述）。

### なぜこの構成なのか

- **UnitV2 の映像は、AP が 1 つだと同じチャネルを 2 回通る**（UnitV2→ラズパイ、ラズパイ→PC）。
  2.4GHz・20MHz・1 ストリームの上限は約 28Mbps なので、映像に使えるのは実効でその半分だった。
  PC を 5GHz に分けると、映像は 2.4GHz と 5GHz を 1 回ずつ通るだけになる。
- UnitV2 と昇降機の ESP32 は 2.4GHz にしか対応していないので、内蔵無線は 2.4GHz のまま残す。
- 2026-10-21 の実測（同じ位置。bringup 停止中）:

  | 区間 | 上り | 下り | 備考 |
  | --- | --- | --- | --- |
  | 旧: PC↔内蔵 2.4GHz | 約 28 Mbps | 約 28 Mbps | RTT 1.5ms |
  | 新: PC↔内蔵 2.4GHz（hostapd） | 約 35 Mbps | 約 44 Mbps | RTT 平均 3.6ms。UnitV2 の映像の上限はここ（UnitV2 自身の無線はこれより遅いかもしれない） |
  | 新: PC↔Elecom 5GHz（40MHz） | **約 95 Mbps** | **約 59 Mbps** | リンク 135Mbit/s |
  | 新: 同上・PC のインターネットに負荷 | 約 77 Mbps | 約 34 Mbps | インターネット側が 5GHz ch36 のとき |
  | **新: PC の AIC8800↔Elecom 5GHz**（いまの屋内構成） | 約 48〜63 Mbps | **約 76 Mbps** | 5 分 ロス 0%・平均 1.2ms・最大 71ms。内蔵 wlo1 は ch36 でインターネット中 |
  | 参考: PC の AIC8800↔内蔵 2.4GHz | 約 9〜10 Mbps | 約 12〜14 Mbps | 2 分 ロス 0.5%・平均 38ms・最大 185ms。**使わない** |

- PC の中で 5GHz の無線が 2 枚並ぶ（ロボット ch44+48・インターネット ch36）ので、インターネットに
  負荷をかけると下りが落ちることがある。それでも旧構成より速い。

### PC 側の NetworkManager プロファイル（設定済み）

**屋内ではロボット回線＝AIC8800、インターネット＝内蔵 wlo1**（2026-10-21）。AIC8800 は 2.4GHz が苦手だが
5GHz では内蔵より遅延が小さかったので、ロボットを使うときに挿すロボット専用のドングルにした。
内蔵 wlo1 は保存済みの Wi-Fi に自由につながってよい（ロボット AP が消えても回線を奪い合わない）。

| デバイス | 接続名 | 接続先 | IP | 自動接続 |
| --- | --- | --- | --- | --- |
| `wlx6c1ff789d5d4`（AIC8800・aic8800 の DKMS） | `th-rpi-5g-aic` | `th-rpi-5g` | **固定 192.168.5.50/24**・`never-default`・powersave 無効 | **有効**（優先度 20・`autoconnect-retries 0`。挿して約 4 秒、AP が戻って約 3 秒でつながる） |
| `wlo1`（内蔵 Intel） | `th-rpi-ap-wlo1` | `th-rpi-ap`（2.4GHz） | 同上 | 無効（屋外モードで `ap_band_switch.sh` が有効にする） |
| `wlo1`（内蔵 Intel） | `th-rpi-5g-wlo1` | `th-rpi-5g` | 同上 | 無効（AIC8800 が無いときの予備。手で `nmcli connection up`） |
| `wlo1`（内蔵 Intel） | `NCT-WL-ST` ほか保存済みの Wi-Fi | — | DHCP・**既定経路** | 有効 |
| USB 有線 NIC | `th-wired-robot` | 有線（ラズパイ `br0`） | **固定 192.168.5.50/24 + 10.42.0.1/24**・`never-default`・ignore-auto-dns | 有効（「実演で有線を使うとき」参照） |

- **ロボット AP に 2 枚同時につながないこと**（どちらも 192.168.5.50 なので IP が重なる）。切り替えは
  `ap_band_switch.sh` に任せる。AIC8800 に紐づいたインターネット用のプロファイル（`NCT-WL-ST 1`・
  `SPW_X11_mkhtm 1`）と旧 `th-rpi-ap`（AIC8800 に束縛）は `autoconnect no` にした（AIC8800 がロボット AP
  以外を拾わないように。旧 `th-rpi-ap` は wlo1 と同じ .50 を名乗って IP を奪ったことがある）。
- `nmcli device connect wlo1` は `autoconnect no` のロボット用プロファイルを選び直すことがある（IP が重なった）。
  wlo1 をインターネットに戻すときは `nmcli device set wlo1 autoconnect yes` で NM に選ばせる。

- **固定 IP にしている理由**: ラズパイの時計は PC（`NTP=192.168.5.50`）を時刻源にしているため
  （**現状残っている**。「ラズパイ: 時計の基準の導入」の `rpi-time-source` を入れると、制御中の PC など `192.168.5.50` 以外も時刻源に選ぶので、固定でなくても時計は合うようになる。ただし `NTP=192.168.5.50` は予備として残す）。2026-11-19 までは「ラズパイの
  `pi_serial_relay` が `192.168.5.50` 決め打ちで接続しに行く」理由もあったが、向きを逆にしたため
  中継側の理由は消えた（中継は待ち受けで、IP を決め打ちにしない）。
- `never-default` を付けているのは、ロボット AP（インターネットなし）が既定経路を
  奪わないようにするため。
- Ubuntu は `/etc/NetworkManager/conf.d/*powersave*` で `wifi.powersave = 3`（省電力ON）が
  既定。ロボット用接続だけ `802-11-wireless.powersave 2` で無効化してある。

```bash
nmcli -f NAME,DEVICE,STATE connection show --active   # どちらが上がっているか
ip -br addr | grep 192.168.5.50                       # 192.168.5.50 を持つのが 1 枚だけか
ip route | head -3                                    # default が内蔵 wlo1（インターネット）側か
nmcli -t -f DEVICE,CONNECTION dev | grep -E '^wl'     # 屋内: AIC8800 が th-rpi-5g-aic
```

### ロボット回線に使ってはいけないアダプタ

**AIC8800 系 USB ドングル（`wlx6c1ff789d5d4`）を 2.4GHz のロボット回線に使わないこと。**
（5GHz では問題ない。2026-10-21 に測り直して屋内のロボット専用にした。上の表）
2026-09-02 の対照実験（同じ AP・同じ ch1・同じ部屋・同じ時刻）:

| 条件 | 上り | 下り | ロス | avg RTT | max RTT |
| --- | --- | --- | --- | --- | --- |
| AIC8800 ドングル単独 | 3.35 Mbps | 6.71 Mbps | 18% | 151 ms | 970 ms |
| **内蔵 Intel `wlo1` 単独** | **28.6 Mbps** | **31.9 Mbps** | **0%** | **2.2 ms** | **11 ms** |

内蔵カードは**混雑した ch1 のまま** ロス 0% / RTT 2.2ms を出す。
→ **ch1 の混雑は律速ではない。チャネル移設（ch6 等）は無意味。**

### 通信の性質（実機検証で確立した前提）

| 事項 | 内容 |
| --- | --- |
| WS 接続 | `esp32_bridge`（PC）が `pi_serial_relay`（ラズパイのサーバー :8766）へ接続しに行くクライアント。ESP32 自身は WS を持たない。切断時は `esp32_bridge` 側が 1 秒間隔で再接続し続ける（`th_esp32_bridge/scripts/esp32_bridge.py`。中継は `th_ws/scripts/pi_serial_relay.py`） |
| シリアル区間の完全性 | ESP32↔ラズパイ間は `serial_framer.py`（sync+len+CRC8 のエンベロープ）で境界と破損検知を行う。ブート時 ASCII バナー等が混ざっても resync して後続フレームを拾う |
| 多重接続 | **先着 1 台。**中継は制御中の接続がある間、新しい接続を 409 で断る（制御中の PC のアドレスを `X-Controlling-PC` 見出しと本文に入れる）。制御 PC から無通信が 1.5 秒を超えたら手放す（半開き TCP でも空く）。断られた PC は `/esp32/bridge_blocked` で「別の PC が制御中」と表示される（Spec-safety §6.4） |
| PC↔ラズパイの実測 | 3 分ソークでロス **0%**、`/scan_filtered` **10.07Hz・最大ギャップ 0.12s・標準偏差 0.006s**（2026-09-02。ESP32 のデータもこの経路に相乗りする） |
| DDS ディスカバリ | 現行 AP では**マルチキャストで正常に動く**。PC 側はユニキャストピア設定を使わない（後述の落とし穴を参照）。ラズパイの `~/fastdds_peers.xml` は、名乗り先にマルチキャスト `239.255.0.1`（どの PC にも届く）と `192.168.5.50` の両方を書く |
| `/scan` の QoS | センサストリームなので**必ず `qos_profile_sensor_data`（BEST_EFFORT）で購読する。** RELIABLE で購読すると 1 件も届かない |

---

## 復旧手順（症状別）

### PC が AP に繋がらない / `ping 192.168.5.1` が通らない

```bash
nmcli connection up th-rpi-5g-aic      # 屋内（AIC8800 を挿す）。無ければ th-rpi-5g-wlo1
ping -c3 192.168.5.1
```

- `th-rpi-5g` が見えない（`nmcli dev wifi list ifname wlx6c1ff789d5d4`）: ラズパイの 5GHz 側が落ちている。
  有線（`ssh mirs2602@10.42.0.2`）で入り、`systemctl status hostapd@wlx3897a478b19d`・
  `lsmod | grep 8821au`・`iw reg get`（`country JP` か）を見る。急ぐなら予備の
  `nmcli connection up th-rpi-ap-wlo1`（2.4GHz。映像の帯域は旧構成と同じに戻る）。
- デバイスが見えない: `nmcli device status` で `wlo1` が `unavailable` なら
  `nmcli radio wifi on` / `rfkill list`。
- IP が 192.168.5.50 でない: プロファイルが別のもの（旧 `th-rpi-ap` 等）で上がっている。
  `nmcli -f NAME,DEVICE connection show --active` で確認して張り直す。
- **PC が 2.4GHz を 2 枚同時に使う状態にしないこと**（内蔵をモバイルホットスポットに
  するなど）。機内共存干渉でロボット回線が劣化する。
- UnitV2・昇降機 ESP32 が繋がらない: 2.4GHz 側。`systemctl status hostapd@wlan0` と
  `sudo iw dev wlan0 station dump`。
- **wlo1 をロボット回線にしているとき（屋外モード・AIC8800 が無いとき）にロボット AP が消えると、
  wlo1 が保存済みの別の Wi-Fi（学校の `NCT-WL-ST` など）へ移り、AP が戻っても戻ってこない**
  （2026-10-21 に 2 回発生）。`nmcli -t -f DEVICE,CONNECTION dev | grep wlo1` で確かめて手で戻す。
  屋内で AIC8800 を使っていればこの問題は起きない（AIC8800 にはロボット用しか自動接続が無い）。
- 2 バンド構成そのものを疑うときは、ラズパイで `sudo bash rpi_dualband_ap_revert.sh` で旧構成
  （NM の `th-rpi-ap` 単独）に戻せる。PC は `th-rpi-ap-wlo1` を `autoconnect yes` に戻す。

### `esp32_bridge` が WS に繋がらない（中継に「接続」ログが出ない）

中継は待ち受け（サーバー）側になったので、見る位置が変わった。

1. ラズパイ側で `pi_serial_relay` が動いているか: `systemctl status rpi-serial-relay`
   （`ss -tlnp | grep 8766` でラズパイが LISTEN しているかも確かめる）
2. PC からラズパイへ到達できるか: `ping -c3 192.168.5.1`
3. PC 側で `esp32_bridge` が動いているか（**古い `esp32_bridge` が生き残っている**と
   接続先を奪い合う。次項の実例参照）
4. PC 側で実際に繋ぎにいっている相手を見る: `ss -tnp | grep 8766`
   → ここに出る IP がラズパイ（192.168.5.1）のはず
5. 「別の PC が制御中」で断られているか: `ros2 topic echo /esp32/bridge_blocked --once`
   に `blocked: true` と制御中の PC のアドレスが出る。その PC の `esp32_bridge` が
   接続を切る（または無通信 1.5 秒で中継が手放す）まで待つ
6. `pi_serial_relay` のログ (`journalctl -u rpi-serial-relay -f`) で `--ws-port` が
   正しいか確認する

### ESP32 と `pi_serial_relay` の間が繋がらない（`wheel_feedback` が全く来ない）

1. ラズパイで ESP32 が見えているか: `ls -l /dev/serial/by-id/`
   （**RPLIDAR も同じ機構の USB-UART。`/dev/ttyUSB0` のような列挙順依存の指定は
   ある日 LiDAR と入れ替わる。** 必ず `by-id` のシリアル番号込みパスで指定する）
2. `journalctl -u rpi-serial-relay` の `ESP32 のポート = ...` がそのパスか（ESP32 交換直後は、LiDAR 以外の USB-UART がちょうど 1 つ見えているか）
3. `journalctl -u rpi-serial-relay -f` で `制御 PC が接続しました` は出ているのに
   フィードバックが来ない場合、ESP32 側が起動していない/焼き込み前の可能性
   （`docs/esp32.md` の書き込み確認バナー参照）

> **シリアルポートを開くと DTR/RTS 自動リセット回路で ESP32 が再起動する。**
> `pi_serial_relay.py` は `open()` 前に DTR/RTS を明示的に落として開くことで
> これを避けている（ラッパー `rpi_serial_relay_run.sh` の `stty -hupcl` も参照）。
> 手元でシリアルモニタ（`pio device monitor` 等）を別途開くと、そのツール自身が
> DTR/RTS を上げて再起動を誘発しうるので、走行中・`pi_serial_relay` 稼働中は
> 開かないこと。

### `/scan` がコンテナに届かない（`LIDAR_LOST` が消えない）

1. ラズパイ側でノードが生きているか: `ssh` して `systemctl status rplidar`、
   ローカルで `ros2 topic hz /scan`
2. **ラズパイのネットワークを切り替えた直後はノード再起動が必要**
   （FastDDS は起動時の IP に固着する）: `sudo systemctl restart rplidar`
3. `ROS_DOMAIN_ID=10` の一致（環境変数はプロセス起動時にのみ読まれる）
4. マルチキャスト疎通: コンテナ側 `ros2 multicast receive` / ラズパイ側 `ros2 multicast send`
5. **時刻ズレ**: `/scan` は届いているのに SLAM が捨てる場合はこれ
   （`Message Filter dropping message` が症状）
6. **bringup のたびに「たまに」届かない（USB を挿し直すと直る）**: ラズパイの UDP 受信バッファあふれ
   （2026-11-19 に特定）。bringup が約 40 ノードを一度に起動すると相手探し（SEDP）が殺到し、
   既定 212 KB の受信バッファから**受信の約 8 割を捨てていた**（`/proc/net/snmp` の `RcvbufErrors`。
   1 回の bringup で +68,616 件、`rplidar_node` の 9912 番だけで +41,615 件）。`/scan` の購読者の
   知らせが運よく残れば届き、残らなければ届かない。LiDAR の USB は無関係で、挿し直しで直るのは配信が
   作り直されて混雑の後に相手探しをやり直すため。**対策（導入済み）**: `/etc/sysctl.d/90-th-udp-buffers.conf`
   （正本 `th_ws/scripts/rpi_sysctl_90-th-udp-buffers.conf`。`rmem_max` 8 MB・`rmem_default` 4 MB）と、
   `~/fastdds_peers.xml` の `receiveBufferSize` 4 MB（正本 `th_ws/scripts/rpi_fastdds_peers.xml`。
   `rplidar`・`rpi_speaker` の両サービスが読む）。確かめ方:
   ```bash
   ssh mirs2602@192.168.5.1 'grep -A1 "^Udp:" /proc/net/snmp'   # bringup の前後で RcvbufErrors が増えないこと
   ssh mirs2602@192.168.5.1 'ss -uampn | grep -A1 rplidar_node' # skmem の rb が 33554432（2026-12-11 から）、d（捨てた数）が増えないこと
   ```
   **2026-12-11 追記: 8 MB では足りなかった。**有線（100 Mbps）で bringup を 6 回起動し直して測ると、毎回
   約 15 万件（LiDAR の相手探しの受け口 9912 番だけで 5〜7 万件）を捨てていた。6 回とも届いたが、
   同じ日に 1 回、届かない回があった。受信バッファを 32 MB（`rmem_max` 32 MB・`receiveBufferSize` 16 MB を
   kernel が 2 倍）に広げたが、**5 回測っても捨てる数は変わらなかった**（11 万〜16 万件・9912 番で 4.5 万〜8 万件）。
   あふれは一時的なものではなく、`rplidar_node` の受信の処理が届く速さに追いつかないため。根本の対策は
   ラズパイが相手にする参加者を減らすこと（未着手。名乗り先のマルチキャストは、どの PC も相手にするためのもので、
   複数の PC で ROS を動かすと、その分だけ参加者は増える）。**届かないときに LiDAR のノードを `kill`・`systemctl restart` しない**
   （LiDAR 本体が応答しなくなり `SL_RESULT_OPERATION_TIMEOUT` を繰り返した。USB の挿し直しで戻る）。
   戻すのは `start.sh` の起動し直しか LiDAR の USB の挿し直し。測り方は bringup の前後で `/proc/net/snmp` の
   `RcvbufErrors` と、9912 番の `skmem` の `d` の差を見る。

### `/scan` は 10Hz 出ているのに `/scan_filtered` が無音

2026-09-01 に踏んだ複合バグ。**点群表示も slam_toolbox の地図生成も動かないのに
`ros2 topic hz /scan` は正常**、という紛らわしい症状になる。原因は 2 つ:

1. **`bringup.launch.py` が `lidar_filter` に渡していた `FASTRTPS_DEFAULT_PROFILES_FILE`
   （`config/fastdds_profile.xml`）のユニキャスト初期ピアが `192.168.4.2` 固定だった。**
   ネットワークが 192.168.5.x へ移ったことで**存在しないサブネット**を指すようになり、
   これが逆にディスカバリを壊していた。→ `additional_env` を外し、マルチキャスト
   ディスカバリに戻した（現行 AP では正常）。別 AP で不安定なら
   `fastdds_profile.xml` の `<address>` を現ラズパイ IP に直して再度渡す。
2. **`lidar_filter` の `/scan` 購読が既定 QoS（RELIABLE）だった。**
   センサストリームは `qos_profile_sensor_data`（BEST_EFFORT）で購読する。

### 全体が不調（CLI が topic を見つけない・ノード間が部分的に不通）

**ノードを `kill -9` で落とすことを繰り返すと、コンテナ内の DDS ディスカバリが壊れる。**
症状は「ノードは起動しログも出ているのに、他プロセスからサービス/トピックが一切
見つからない」。

```bash
docker exec th_robot bash -lc 'ls /dev/shm | wc -l'   # ROS プロセス 0 なのに大量なら該当
docker restart th_robot                               # /dev/shm の掃除だけでは直らないことがある
```

デバッグ用ノードは必ず `kill -TERM` で落とすこと。

---

## プロセスを止めるときの落とし穴（実際に何度も踏んでいる）

- **`pkill -TERM -f "ros2 launch ..."` は launch 親しか殺さず、子ノードは生き残る。**
  「止めたはずなのにポートが埋まっている」「修正したのに古い挙動のまま」はこれ。
  古い `esp32_bridge` が残って rosbridge が 9090 を奪った実例がある
  （8766 はラズパイ側の中継が持つので、PC 側の競合ではない）。
  `ps -eo pid,args` で ROS 関連を拾って **PID 指定で TERM** すること。
- **`pkill -f <パターン>` は自分のシェルを殺す。** `docker exec th_robot bash -lc '... pkill -f X ...'`
  ではパターンが `-lc` の引数文字列全体にマッチする。ホスト側でも同じ
  （`pkill -f vite` で exit 144 になり後続コマンドが実行されなかった）。**PID 指定で止める。**
- **`th_robot` コンテナはユーザーが実機作業中のセッションであることがある。**
  何かを止める前に `docker exec th_robot ps -eo pid,etimes,args` で稼働中のプロセスを
  確認し、自分が起動したものだけを止めること。

---

## ラズパイ: rplidar の自動復帰の導入（USB 抜き差し対策）

実機 2026-10-13: LiDAR の USB を抜いて挿し直すと `/scan` が戻らず `LIDAR_LOST` が 982 秒続いた
（`rplidar_node` が抜く前のデバイスを握ったまま、エラーも終了もしないため `Restart=always` が働かない）。
`th_ws/scripts/rpi_rplidar_run.sh` が by-id のリンクを 1 秒ごとに見張り、変わったら `rplidar_node` を
止めて終了する → systemd が立て直す。**挿し直しから約 10 秒以内に `/scan` が戻る**（Spec-safety §3.5.6）。
**導入は人が行う**（ラズパイは非対話 ssh の `sudo` が使えない）。

1. スクリプトとユニットをラズパイへ送る（PC 側）:
   ```bash
   scp th_ws/scripts/rpi_rplidar_run.sh th_ws/scripts/rplidar.service mirs2602@192.168.5.1:~/
   ```
2. ラズパイにログインして（`ssh mirs2602@192.168.5.1`）、現行ユニットを控えてから入れ替える:
   ```bash
   chmod +x ~/rpi_rplidar_run.sh
   systemctl cat rplidar > ~/rplidar.service.bak      # 戻す用。Environment 行が新ユニットと同じか見比べる
   sudo cp ~/rplidar.service /etc/systemd/system/rplidar.service
   sudo systemctl daemon-reload && sudo systemctl restart rplidar.service
   ```
3. 確認: ラズパイで `journalctl -u rplidar.service -f` を見ながら LiDAR の USB を抜いて挿す。
   `デバイスが変わった` → `起動:` のログが出て、**約 10 秒以内に** PC 側で `ros2 topic hz /scan` が戻る
   （画面の `LIDAR_LOST` が解消する）。by-id のパスが違う個体は `rpi_rplidar_run.sh` の
   `DEV_DEFAULT`（または unit に `Environment=RPLIDAR_DEVICE=...`）を直す。
4. 戻し方: `sudo cp ~/rplidar.service.bak /etc/systemd/system/rplidar.service`（`systemctl cat` の先頭の
   `# /etc/...` 行は消してから）→ `sudo systemctl daemon-reload && sudo systemctl restart rplidar.service`。
   元の `ExecStart` は `rplidar.service`（リポジトリ）のコメントにも残してある。

注意: `rpi_set_scan_mode.sh`（scan_mode の切り替え）は `ExecStart=` 行を置き換える作りで、この新ユニットに
使うとスクリプト経由でなくなる。scan_mode を変えるときは `rpi_rplidar_run.sh` の既定コマンドを直す。

ESP32 の `pi_serial_relay` は同じ問題を持たない見込み（`serial.SerialException` で終了して systemd に
立て直させる作り。実機での抜き差しは未確認）。

---

## ラズパイ: スピーカー再生の導入

機体（ラズパイ）の 3.5 mm 端子のスピーカーで周囲に報知する（Spec-safety §11）。
PC 側の `speaker_announcer`（bringup で起動）が `/speaker/cue`（2 Hz）で「いま鳴らすもの」
を出し、ラズパイの `rpi_speaker_play.py` が wav をループ再生する。**導入は人が行う**
（ラズパイは非対話 ssh の `sudo` が使えない）。
腕・昇降機の音（申し送り 34・F-68）は PC を通さず、腕・昇降機それぞれの制御器
（ESP32）がラズパイの **UDP 8767** へ直接送る（下の「腕・昇降機の音（UDP 8767）」）。

1. 再生スクリプト・音源・ユニットをラズパイへ送る（PC 側）:
   ```bash
   scp th_ws/scripts/rpi_speaker_play.py th_ws/scripts/rpi_speaker_logic.py \
       th_ws/scripts/rpi_speaker.service mirs2602@192.168.5.1:~/
   ssh mirs2602@192.168.5.1 'mkdir -p ~/speaker_wavs'
   scp th_ws/audio/speaker/*.wav mirs2602@192.168.5.1:~/speaker_wavs/
   ```
   音源は `th_ws/scripts/make_speaker_chimes.py` が作る（`manual.wav` は D119 の手動の
   メロディ。ほかの音と調・リズムを変えてある。再生成するときは
   `python3 th_ws/scripts/make_speaker_chimes.py`）。PC 側の判定の変更は
   `th_ws/src/th_state/scripts/speaker_announcer.py`（bringup の `speaker_announcer`。
   入力が変わった瞬間に送る。D119）で、ラズパイへ送るものは上の 2 本のスクリプトと
   9 本の wav（`drive`・`manual`・`blocked`・`warning`・`arm`・`lift`・`boot`・
   `drive_slow`・`manual_slow`）だけ。
   **`boot.wav` は起動完了の音（#35。1 回だけ鳴らす）。ラズパイの `rpi_speaker_play.py`・
   `rpi_speaker_logic.py` と wav を入れ替えるまで、起動完了の音は鳴らない**
   （ほかの音は今までどおり鳴る。古い再生側は `/speaker/cue` の `boot` 欄を読まないだけ）。
   **`drive_slow.wav`・`manual_slow.wav` は障害物で減速している間の音（#50。走行・手動の
   同じ曲を 3 半音下げ・1/0.7 倍の長さにしたもの）。ラズパイのスクリプト 2 本と wav を
   入れ替えるまで、減速中も普通の曲が鳴る**（古い再生側は `/speaker/cue` の `slowing`
   欄を読まない。新しい再生側でも slow の wav だけ無ければ普通の曲を鳴らし、error は立てない）。
2. ラズパイにログインして（`ssh mirs2602@192.168.5.1`）、現行ユニットを控えてから入れ替える:
   ```bash
   chmod +x ~/rpi_speaker_play.py
   paplay ~/speaker_wavs/drive.wav    # 音が出ること（出なければ下の切り分け）
   sudo cp ~/rpi_speaker.service /etc/systemd/system/rpi_speaker.service
   sudo systemctl daemon-reload && sudo systemctl enable --now rpi_speaker.service
   ```
   `FASTRTPS_DEFAULT_PROFILES_FILE` は実機の現行ユニット（`systemctl cat rplidar`）と
   見比べて、違う行があれば現行に合わせる（`rpi_speaker.service` の雛形の注意書き）。
3. 確認: PC 側で `ros2 topic hz /speaker/status` が 1 Hz 出る。画面（S-50 → 一般 →
   「スピーカー」）で「試しに鳴らす」を押して音が出る。走らせると「再生中: drive」になる。
   腕・昇降機の音の確認は下の手順（UDP 8767）で行う。
4. 戻し方・止め方: `sudo systemctl disable --now rpi_speaker.service`（走行は止まらない。
   報知は安全装置ではないため）。`paplay` で鳴らないときの切り分け:
   - PulseAudio はデスクトップ自動ログインのセッション（uid 1000）が前提。
     自動ログインが無効・セッションが無いと `paplay` は届かない。
     そのときはユニットの `ExecStart` の `--backend pulse` を `--backend alsa` に変える
     （`aplay`＋`amixer -c 0 set Headphone N%` で鳴らす）。
     `pactl info` でサーバに繋がるかも見られる（ユーザーセッションの PulseAudio が要る）。
   - それでも鳴らなければ 3.5 mm 端子の挿し・`alsamixer` のミュート（`MM`）を見る。

### 腕・昇降機の音（UDP 8767。申し送り 34・F-68）

腕を起こす・格納する間と昇降機が上下する間、制御器（ESP32）がラズパイへ直接
「鳴らして」と送る（形の正本は [DetailedDesign-names.md](plan/detailed/DetailedDesign-names.md)
§6.2 末尾「腕・昇降機の音の口」）。再生ノードの `--udp-port`（既定 8767、bind は
`0.0.0.0`。雛形ユニットは明示してある。0 で無効）で受け、受信した瞬間に再生を
切り替え、送り元へ返事を返す。標準ライブラリだけを使う。

| 向き | 中身（UTF-8 の JSON 1 つを 1 データグラム） |
| --- | --- |
| 送り手 → ラズパイ | `{"src": "arm", "on": true, "seq": 12}`（`src` は `arm` か `lift`）。鳴らす間は 5 Hz 以上で `on:true` を送り続け、やめるときは `on:false` を 1 回以上送る。**最後の `on:true` から 0.5 秒届かなければ止める** |
| ラズパイ → 送り手 | `{"src": 同上, "seq": 受けた seq, "playing": bool, "cue": いま鳴らしている音, "reason": 理由}`。理由は `""`（鳴っている）・`muted`（S-50 で切られている）・`preempted`（優先の高い音を鳴らしている。このとき `playing:false`）・`no_audio`（wav が無い・再生できない） |

- 同時に鳴らすのは 1 つ。優先は 接近警告（`warning`）→ `arm` → `lift` → `blocked` → `drive`・`manual`。
- 音量と入切は `/speaker/cue` で最後に受けた値を使う（PC が途絶しても最後の値。一度も
  受けていなければ入・音量 60）。`enabled=false` なら arm/lift も鳴らず、返事は `muted`。
  「手動でも鳴らす」が OFF でも切れない（入切とは別）。
- PC の cue が途絶（1 秒）しても arm/lift は止めない。`/speaker/status` の `cue` にも
  `arm` / `lift` が出る（画面の S-50 では「再生中: 腕」「再生中: 昇降機」と出る）。
- 鳴らなくても腕・昇降機は止めない（報知は安全装置ではない）。返事の `reason` で
  送り手側の画面に「音が出ません（理由）」と出せる。

ESP32 が付く前の疎通確認は、PC からラズパイへ UDP を投げて返事を見る（PC が
`br0`（192.168.5.1）へ届く場所にあること。届かなければ ESP32 の作業の前にネットワーク側を見る）:

```bash
python3 -c "
import socket, json
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.settimeout(2)
for on, seq in [(True, 1), (False, 2)]:
    s.sendto(json.dumps({'src': 'arm', 'on': on, 'seq': seq}).encode(), ('192.168.5.1', 8767))
    print(s.recvfrom(4096)[0].decode())
"
# 1 行目: {"src": "arm", "seq": 1, "playing": true, "cue": "arm", "reason": ""}   （arm.wav がループする）
# 2 行目: {"src": "arm", "seq": 2, "playing": false, "cue": "none", "reason": ""}  （止まる）
```

返事が来なければ再生ノードが動いていない（`systemctl status rpi_speaker`）かポートが
違う（`--udp-port`）。`playing:false` で `reason` が `muted` なら S-50 のスピーカーが
OFF、`no_audio` なら `~/speaker_wavs/` に wav が無い（上の手順 1 の `scp` をやり直す）。
ESP32 側は同じ形をそのアドレス・ポートへ送り、返事の `playing` で「鳴っているか」を見る。

---

## ラズパイ: pi_serial_relay の導入

**2026-09-05 に実機へ導入済み**（ESP32 をラズパイへ挿し替え → ファーム書き込み →
`pi_serial_relay` を systemd 登録 → `/esp32/wheel_feedback` が約100ms±20msで届くことを確認）。
現在の実機の状態:

| 項目 | 値 |
| --- | --- |
| ESP32 のポート | `/dev/serial/by-id/usb-Silicon_Labs_CP2102_USB_to_UART_Bridge_Controller_0001-if00-port0`（`/dev/ttyUSB1`） |
| RPLIDAR のポート | `/dev/serial/by-id/usb-Silicon_Labs_CP2102_USB_to_UART_Bridge_0b443775f827c8419a0592b44475a0a2-if00-port0`（`/dev/ttyUSB0`） |
| サービス | `rpi-serial-relay.service`（`enable` 済み・`Restart=always`） |
| Python ライブラリ | `~/pi_relay_env/site-packages`（`PYTHONPATH` で読ませる。下記の理由で pip 不可） |

> **【解消・2026-09-07】** `rplidar.service` を by-id 指定へ修正済み（上表の値）。
> 修正前は `/dev/ttyUSB0` 直指定のままだった（2026-09-06 時点の第5回試験時も未実施
> だったが、たまたま列挙順が保たれていて問題は出なかった。[教示再生走行試験.md](教示再生走行試験.md) §6.3）。

以下は**新しい機体・新しいラズパイへ導入し直すとき**の手順:

0. **(必須・最初に1回)** `rplidar.service` が `/dev/ttyUSB0` のような列挙順依存の
   パスのままになっていないか確認する:
   ```bash
   ssh mirs2602@192.168.5.1 'systemctl cat rplidar | grep serial_port'
   ```
   `/dev/ttyUSB0` 等になっていたら、ESP32 を挿した瞬間に列挙順が入れ替わって
   LiDAR と ESP32 を取り違える恐れがある。`docs/setup.md` §6-1 の手順で
   `/dev/serial/by-id/...` を指定する形に直してから先へ進む。
1. ESP32 の USB を PC からラズパイへ挿し替え、by-id パスを確認する:
   ```bash
   ssh mirs2602@192.168.5.1 'ls -l /dev/serial/by-id/'
   ```
   RPLIDAR（既存の CP2102）とは別のエントリが増えているはずなので、それが
   ESP32 のパス（例: `usb-...-if00-port0`）。**このパスを控える。**
2. 中継スクリプトと必要ライブラリをラズパイへ配置する。**このラズパイは
   `ip route` に default gateway が無くインターネットに出られない
   （2026-09-05 確認）ので `pip3` は使えない（そもそも `pip3` コマンド自体が
   入っていない）。開発機（インターネットに出られる側）で wheel を落として
   展開したものを scp で送る:**
   ```bash
   # 開発機側: 対象アーキテクチャ(ラズパイ=aarch64)向けにwheelを取得
   pip3 install --user platformio   # 未導入なら(pio run に必要)。pipも同梱される
   mkdir -p /tmp/pi_relay_wheels && cd /tmp/pi_relay_wheels
   pip3 download --no-deps --platform manylinux2014_aarch64 \
     --python-version 310 --implementation cp --only-binary=:all: \
     pyserial websockets
   mkdir -p site-packages
   for f in *.whl; do python3 -m zipfile -e "$f" site-packages/; done
   tar czf site-packages.tgz -C site-packages .

   # ラズパイへ転送・展開
   scp site-packages.tgz mirs2602@192.168.5.1:~/pi_relay_env.tgz
   ssh mirs2602@192.168.5.1 '
     mkdir -p ~/pi_relay_env/site-packages
     tar xzf ~/pi_relay_env.tgz -C ~/pi_relay_env/site-packages
     PYTHONPATH=~/pi_relay_env/site-packages python3 -c "import serial, websockets; print(\"OK\", serial.VERSION, websockets.__version__)"
   '

   # 中継スクリプト本体（2026-11-19 から relay_gate.py＝先着 1 台の判定も一緒に送る）
   scp th_ws/src/th_esp32_bridge/th_esp32_bridge/serial_framer.py \
       th_ws/scripts/pi_serial_relay.py \
       th_ws/scripts/relay_gate.py \
       mirs2602@192.168.5.1:~/
   ```
   `websockets` は 13 以降で `import websockets` だけでは `websockets.exceptions`
   が生えない（遅延import）。`pi_serial_relay.py` は明示的に
   `import websockets.exceptions` しているので問題ないが、手元で対話的に
   確認する際は注意（2026-09-05 実機で踏んだ）。
   `serial_framer.py` はラズパイへの**ベタコピー**（`th_ws/src/th_esp32_bridge/`
   側の正本を変更したら、その都度この scp をやり直すこと。忘れると片方だけ
   古いままになり、症状は「通信が全滅」という分かりにくい形で出る）。
   `relay_gate.py` も同じベタコピー（`th_ws/scripts/` の正本を変更したら scp し直す）。
   2026-11-19 から中継は **WebSocket サーバー**（待ち受け）になった。`--ws-host` は
   接続先ではなく bind アドレス（既定 `0.0.0.0`）として使う。ラッパー
   `rpi_serial_relay_run.sh` の既定引数は `--ws-port 8766` だけなので、通常は
   追加の設定は要らない。

   `mirs2602` が `dialout` グループに入っているか確認する（入っていないと
   `pi_serial_relay.py` の `open()` もラッパーの `stty` も
   permission denied で失敗し、症状は「サービスが起動しない」としか出ない）:
   ```bash
   ssh mirs2602@192.168.5.1 'groups | grep -q dialout && echo OK || \
     (sudo usermod -aG dialout mirs2602 && echo "追加した。再ログインが必要")'
   ```
> **接続の向きを逆にした更新（2026-11-19）の導入手順（sudo が要る）。2026-11-19 17:37 に導入済み**（旧版の控えはラズパイの `~/relay_backup_20261119/`。戻すときはそこから 3 ファイルを `~` へ戻して `sudo systemctl restart rpi-serial-relay`。PC 側も旧版のコードに戻すこと）。
> エージェントはラズパイへ導入しない。やることは次の3つだけ:
> 1. 新しい 3 ファイル（`pi_serial_relay.py`・`relay_gate.py`・`serial_framer.py`）と
>    ラッパー `rpi_serial_relay_run.sh` を上の scp で `~` へ送る。
> 2. `sudo cp /tmp/rpi-serial-relay.service /etc/systemd/system/` が済んでいれば
>    unit の編集は要らない（`ExecStart` はラッパー経由のまま）。`sudo systemctl daemon-reload`
>    のあと `sudo systemctl restart rpi-serial-relay`。
> 3. `journalctl -u rpi-serial-relay -f` に `WebSocket サーバーを待ち受けます` と
>    出ること、および PC 側の `esp32_bridge` のログに `ESP32 接続（中継 ws://192.168.5.1:8766）`
>    が出て `ros2 topic hz /esp32/wheel_feedback` が約 100 ms で並ぶことを確認する。
> ラズパイの `websockets` は wheel 取得時に版を固定していない。`pi_serial_relay.py` は
> 16.1.1（ラズパイ・コンテナとも確認済み）の asyncio 実装専用。版を入れ替えたら
> 上の 3. の動作確認を必ず行うこと。

3. ラッパーと systemd unit を配置する。**ESP32 の by-id パスは unit に書かない**
   （`rpi_serial_relay_run.sh` が `/dev/serial/by-id/` のうち LiDAR 以外の USB-UART を
   ESP32 として自動で選ぶ。ESP32 を交換しても編集は要らない。LiDAR を交換したときだけ、
   `rplidar.service` と一緒にラッパー内の LiDAR ID を直す）:
   ```bash
   scp th_ws/scripts/rpi_serial_relay_run.sh th_ws/scripts/rpi-serial-relay.service mirs2602@192.168.5.1:/tmp/
   ssh mirs2602@192.168.5.1 '
     cp /tmp/rpi_serial_relay_run.sh ~/ && chmod +x ~/rpi_serial_relay_run.sh
     sudo cp /tmp/rpi-serial-relay.service /etc/systemd/system/
     sudo systemctl daemon-reload
     sudo systemctl enable --now rpi-serial-relay
     systemctl status rpi-serial-relay --no-pager
   '
   ```
   起動ログに `rpi_serial_relay_run: ESP32 のポート = ...` が出る。候補が 0 個なら 60 秒待って
   終了、2 個以上なら取り違え防止のため起動せず候補を列挙して終了する（`Restart=always` で再試行）。

   > **2026-12-21 から、実機は自動選択ではなく駆動用 ESP32 の ID を固定している。**昇降機 ESP32 も
   > ラズパイに USB でつなぎ、候補が 2 個になって中継が起動しなくなったため。固定はラズパイの
   > `/etc/systemd/system/rpi-serial-relay.service.d/port.conf` の `RELAY_SERIAL_PORT`（by-id のパス）で行う。
   > **駆動用 ESP32 を交換したら、このファイルの ID を直して** `sudo systemctl daemon-reload` と
   > `sudo systemctl restart rpi-serial-relay` を実行する。
   > ID（末尾）: 駆動用 = `80763483d099ef11b77f117161ce3355`、昇降機 = `2220e2ce0324ed11ac9e8ee8f9a97352`。
4. **導入直後に必ず確認すること（advisor 指摘・2026-09-05）**: `pi_serial_relay`
   の起動・再起動のたびに ESP32 が誤って再リセットされていないか。ESP32 の
   起動バナーは電源投入直後の一度しか出ないはずなので、`journalctl -u
   rpi-serial-relay --since "5 min ago"` を見ながらサービスを
   `sudo systemctl restart rpi-serial-relay` し、その直後の `wheel_feedback` が
   途切れず続く（＝ESP32 が再起動していない）ことを確認する。再起動している
   兆候があれば `stty -F <path> -hupcl` が効いているか、ケーブル/ドライバの
   自動リセット回路の仕様を疑う。
5. `ros2 topic hz /esp32/wheel_feedback`（PC 側コンテナ内）が安定して出続けることを
   確認する。**約100ms間隔（標準偏差 0.003〜0.01s 程度）で並ぶのが正常。**
   2件がほぼ同時に届いた直後に約200msの空白、というバーストが**毎周期**続く場合は
   異常で、下記のいずれかを疑う。

### 導入時に実際に踏んだこと（2026-09-05）

| 症状 | 原因 | 対処 |
| --- | --- | --- |
| `wheel_feedback` が毎周期バーストする（標準偏差 0.04〜0.08s） | `pi_serial_relay` の `ser.read` が固定50msポーリングになっており、ESP32 の100ms送信周期とビート（うなり）を起こしていた。pyserial の `read(size)` は「timeout の間 size バイト溜まるまで待つ」実装なので、`size > 1` に有限 timeout を付けると必ず timeout の粒度で足止めされる | `read(1, timeout=None)` で1バイト待ち → `in_waiting` 分をまとめて読む2段構えに変更（[`ad3960d`](https://github.com/TAKA-MEER/th-system/commit/ad3960d)）。**教示再生のふらつきの直接原因だった** |
| サービスが起動しない | （旧構成）unit に固定した by-id が ESP32 交換で消えた（2026-10-14）。ラッパーの自動選択では起きないが、2026-12-21 から実機は ID を固定しているので、交換したら `port.conf` を直す（手順 3）。固定が無いまま USB-UART を増やすと「候補が 2 個」で起動しない | `journalctl -u rpi-serial-relay` でラッパーの「候補が 0／複数」メッセージを見る。`ls -l /dev/serial/by-id/` で LiDAR 以外が 1 つか確認 |
| `pip3: command not found` | ラズパイに `pip3` が無く、`ip route` に default gateway も無い（インターネット非接続） | 上記の wheel 手配り方式（手順2） |

ESP32 の誤リセット（ラッパーの `stty -hupcl` と `open()` 前の DTR/RTS 落としが
効いているか）は、サービス再起動時に `/safety/fault_lock` が `false` のまま
・`wheel_feedback` が途切れないことで確認した（2026-09-05）。

---

## ラズパイ: 時計の基準の導入

**まだ実機に入れていない（#34）。**導入すると、ラズパイの時計の基準（NTP サーバ）を
① 機体を制御している PC ② `192.168.5.50` ③ 同じネットワークのほかの PC の順に自動で選ぶ。
時計を合わせるのは `systemd-timesyncd` で、サービスは `/run` の drop-in に基準を書いて
`systemd-timesyncd` を再起動するだけ。方針の背景は
[DetailedDesign-hardware.md](plan/detailed/DetailedDesign-hardware.md) §2.3、挙動は
[Spec-safety.md](plan/spec/Spec-safety.md) §6.4。

### 置くファイル

| ファイル（リポジトリ `th_ws/scripts/`） | 置き先（ラズパイ） |
| --- | --- |
| `rpi_time_source_core.py`・`rpi_time_source.py` | `/home/mirs2602/`（0644） |
| `rpi-time-source.service` | `/etc/systemd/system/` |
| `/run/systemd/timesyncd.conf.d/50-th-time-source.conf` | サービスが書く（`/run` なので再起動で消える） |

`rpi-time-source.service` は **`time-sync.target` を `After`・`Before`・`Wants` のどれにも書かない**。
時刻が合うのを待つと、時刻を合わせる基準を決める側が永遠に始まらないため。

### 導入

PC から送って、ラズパイの上で 1 回実行する（`sudo` は対話の SSH で）。

```bash
# PC
scp th_ws/scripts/rpi_time_source_core.py th_ws/scripts/rpi_time_source.py \
    th_ws/scripts/rpi-time-source.service th_ws/scripts/rpi_install_time_source.sh \
    mirs2602@192.168.5.1:/tmp/
ssh -t mirs2602@192.168.5.1 'cd /tmp && sudo bash rpi_install_time_source.sh'
```

`rpi_install_time_source.sh` は 3 つのファイルを置き（既に unit があればバックアップ）、
`daemon-reload` → `enable` → `restart` する（`enable --now` は動いているサービスを再起動しないので、入れ直しでも新しいコードで動くよう `restart` にしてある）。`/etc/systemd/timesyncd.conf` に
`RootDistanceMaxSec=30` が無ければ警告だけ出す（書き換えない）。
**`/etc` の `NTP=192.168.5.50` は予備として残す。**

導入前に確かめたいときは、ラズパイで `sudo python3 /tmp/rpi_time_source.py --once --dry-run`
（調べた結果を 1 行出すだけ。書き込みも再起動もしない）。

### 確かめ方

```bash
# ラズパイ
systemctl status rpi-time-source          # active (running)
journalctl -u rpi-time-source -n 20       # 基準が変わったとき・使える相手が居ないときだけ 1 行出る
cat /run/systemd/timesyncd.conf.d/50-th-time-source.conf   # NTP=<選ばれた相手>
timedatectl timesync-status               # Server: が選ばれた相手
```

**替えてから 60 秒を過ぎて起きた時計の飛びは、自動では再起動しない。**`/scan` が来ないときは `sudo systemctl restart rplidar`。

制御中の PC（8766 につながっている相手）が 2 周期続けて見えて、その PC が時刻を返すなら
`Server` がその PC になる。基準を替えて時計が 1 秒以上飛んだら、60 秒の間に 1 回だけ
`rplidar.service`・`rpi_speaker.service` を `try-restart` する（動いていなければ何もしない）。

### 戻し方

```bash
# ラズパイ
sudo systemctl disable --now rpi-time-source
sudo rm /etc/systemd/system/rpi-time-source.service
sudo rm -f /run/systemd/timesyncd.conf.d/50-th-time-source.conf
sudo systemctl daemon-reload
sudo systemctl restart systemd-timesyncd   # /etc の NTP=192.168.5.50 に戻る
```

---

## ラズパイ: 2 バンド AP の導入

2026-10-21 に導入した。構成と理由は冒頭の「構成の全体像」。**作業の前に有線の退路
（PC の USB-LAN ↔ ラズパイ eth0、`ssh mirs2602@10.42.0.2`）をつなぐこと。**無線の設定を
誤ると機体に触れなくなる。ラズパイはインターネットに出られないので、要るものは PC で
取ってきて `scp` する。

1. **USB 無線ドングルの抜き差しはラズパイの電源を切ってから。**動いている最中に挿したら
   USB が固まり、ラズパイごと応答しなくなった（2026-10-21、PLANEX で発生）。
2. **8821au ドライバをビルドする**（Elecom WDC-433SU2M2 は Linux 標準のドライバに無い）。
   PC にある DKMS のソース `/usr/src/rtl8821au-5.12.5.2` を `tar` でラズパイの `~/src/` へ送り、
   `make -j4`（約 8 分。ヘッダ `linux-headers-$(uname -r)` と build-essential はラズパイに入っている）。
   ```bash
   sudo install -D -m 644 8821au.ko /lib/modules/$(uname -r)/updates/8821au.ko && sudo depmod -a
   # /etc/modprobe.d/8821au.conf
   options 8821au rtw_country_code=JP rtw_led_ctrl=1 rtw_power_mgnt=0 rtw_ips_mode=0
   # /etc/modprobe.d/cfg80211.conf
   options cfg80211 ieee80211_regdom=JP
   ```
   **カーネルが変わったらビルドし直す**（`/lib/modules/<版>/updates/` に置いたものは別の版では読まれない）。
3. **`iw` と `hostapd` を入れる**。PC で ports.ubuntu.com の jammy arm64 版を取って `sudo dpkg -i`
   （2026-10-21 は `iw_5.16-1build1`・`hostapd_2.10-6ubuntu2.4`。依存はラズパイに揃っていた）。
4. ラズパイで `sudo bash rpi_setup_dualband_ap.sh`（[`th_ws/scripts/`](../th_ws/scripts/rpi_setup_dualband_ap.sh)）。
   hostapd を AP ごとに `hostapd@wlan0`・`hostapd@wlx3897a478b19d` で起動し、2 つの無線を NM の
   管理から外し、NM のブリッジ `th-br0`（192.168.5.1/24・shared）に束ねる。SSID・パスワード・ch は
   旧 `th-rpi-ap` と同じ。DHCP は昇降機 ESP32（.142）・UnitV2（.129）・PC（.50）を MAC で固定している（`/etc/NetworkManager/dnsmasq-shared.d/th-reserve.conf`）。
   旧 NM の `th-rpi-ap` は `autoconnect no` で残す（戻すときに使う）。
5. PC に `th-rpi-5g-aic`（AIC8800）と予備の `th-rpi-5g-wlo1` を作り、`th-rpi-ap-wlo1` を
   `autoconnect no` にする（上の「PC 側の NetworkManager プロファイル」）。
6. 確かめること: PC（5GHz）から昇降機 ESP32（`ping 192.168.5.142`）が通る（2 つの AP が 1 つの
   ネットワークになっている証拠）／`iw dev wlx3897a478b19d info` が `channel 48 … width: 40 MHz`／
   `iw reg get` が `country JP`／コンテナで `ros2 topic hz /scan` が 10Hz／ラズパイを再起動しても
   全部戻る。戻すときは `sudo bash rpi_dualband_ap_revert.sh`。
7. **内蔵無線の名前を `wlan0` に固定する**（2026-12-11 追加）。起動のときに 8821au と名前を取り合い、内蔵無線が
   `wlan1` になって `hostapd@wlan0`（2.4GHz の AP）が「No such device」で起動しないことがあった。
   [`th_ws/scripts/rpi_10-th-wlan0.link`](../th_ws/scripts/rpi_10-th-wlan0.link)（内蔵無線の MAC `dc:a6:32:8e:fb:f9` を `wlan0` に）を
   `scp` で送り、`sudo install -m 0644 ~/rpi_10-th-wlan0.link /etc/systemd/network/10-th-wlan0.link` で置く（2026-12-11 導入済み）。
   症状の見分け方: `ip -br link` に `wlan0` が無く `wlan1` がある・`ls /sys/class/net/br0/brif` に `wlan0` が無い。
   **`sudo reboot` がシャットダウンの途中で固まったことがある**（ping は通るが SSH・8766 が拒否のまま。2026-12-11）。数分戻らなければ電源を入れ直す。

### 屋外で使うとき（電波法）

**5GHz の W52（ch36〜48）は、登録局でない限り屋外で使えない**（免許不要の無線 LAN として使えるのは屋内だけ。
W53 も屋内専用。W56 は屋外可だが DFS が必須で、走行中にレーダーを検知すると通信が止まるので使わない）。
屋外では **5GHz の AP を止め、PC も内蔵 2.4GHz の `th-rpi-ap`（ch1）につなぐ**。映像と PC が同じ
チャネルを分け合うので、映像の帯域は 2 バンド化の前と同じに戻る。2.4GHz は屋外でも使える。

```bash
cd th_ws/scripts
bash ap_band_switch.sh outdoor   # PC で実行。ラズパイの sudo パスワードを聞かれる
bash ap_band_switch.sh indoor    # 屋内に戻す
bash ap_band_switch.sh status
```

- ラズパイ側は `~/rpi_ap_band.sh`（`hostapd@wlx3897a478b19d` の enable/disable）。モードはラズパイを
  再起動しても残る。PC 側は、屋外では AIC8800 を外して wlo1 を `th-rpi-ap-wlo1` へ、屋内では
  wlo1 をインターネットに戻して AIC8800 を `th-rpi-5g-aic` へつなぐ（AIC8800 が無ければ wlo1 を 5GHz へ）。
  屋外モードの間は PC のインターネットが無い。
- 切り替え中は PC↔ラズパイの無線が数秒〜1 分切れる。**bringup 中にやらない。**
- Elecom を 2.4GHz の別チャネルの AP にする案は使えない。**WDC-433SU2M2 は 5GHz 専用**で、ドライバは
  2.4GHz 対応と表示し hostapd も `AP-ENABLED` を出すのに、電波が出ない（2026-10-21 に ch11 で確認）。

### 導入時に実際に踏んだこと（2026-10-21）

| 症状 | 原因 | 対処 |
| --- | --- | --- |
| 5GHz の AP が `Failed to start AP functionality` | 規制ドメインが `00`（world）。5GHz で自分から電波を出せない | `cfg80211.conf` で JP（すぐ試すなら `sudo iw reg set JP`） |
| 5GHz の ping が平均 70〜100ms | 8821au ドライバ独自の省電力 | `rtw_power_mgnt=0 rtw_ips_mode=0` |
| NM の AP だと 20MHz にしかならない | NM 1.36 の AP は幅を指定できない | hostapd の `ht_capab=[HT40-]`（ch48 指定で 44+48 の 40MHz。ドライバを読み直すと主チャネルの表示が 44 になることがあるが同じ帯域） |
| 2.4GHz 側に誰も繋がれない（`denied association (code=38)`） | hostapd に `ieee80211w=0` を明示すると brcmfmac のファームウェアが拒否する | 内蔵側の設定からその行を消す（Elecom 側は書いてあっても繋がる） |
| ラズパイ再起動後、PC が 2.4GHz を拾って 5GHz に戻らない | 5GHz の AP の起動が遅い。予備の 2.4GHz が自動接続だった | 予備を `autoconnect no`、5GHz 側を `autoconnect-retries 0` |
| 再起動後に `rplidar.service` が起動しない | `time-sync.target` 待ち。ラズパイの時刻源は PC（`NTP=192.168.5.50`、PC の chrony）で、PC に届くまで待ち続ける | PC が AP につながれば同期して起動する。`timedatectl` の `System clock synchronized` を見る。`rpi-time-source` を入れると、`192.168.5.50` 以外の PC（制御中の PC など）が時刻を配っていればそれで合う。基準を替えて時計が飛んだら `rplidar`・`rpi_speaker` を自動で再起動する |
| PLANEX GW-USValue-EZ（RTL8188CUS）を 2.4GHz の AP にした | 約 15〜20Mbps しか出ず、カーネルに UBSAN（`rtl8192cu/trx.c:502`）が出た | 不採用。映像の上限が旧構成と変わらない |

---

## 実演で有線を使うとき（F-69）

発表の実演で観客のスマートフォン等のせいで無線が通じにくいとき、PC↔ラズパイを
LAN ケーブルでつなげる（[Spec.md](plan/spec/Spec.md) §6.1.1）。IP は変えず経路だけ替える:
ラズパイの `eth0` を `br0`（`th-br0`・192.168.5.1/24・shared）に入れ、PC 側に
192.168.5.50 を持たせる。無線↔有線の自動切り替えはしない（人がケーブルを挿して切り替える）。

**導入（1 回だけ）**:

1. ラズパイ: ラズパイにはリポジトリが無いので、先に PC からスクリプトを送る
   （ケーブルをつなぎ、PC が退路の `10.42.0.1` を持っている状態で）:
   ```bash
   scp th_ws/scripts/rpi_setup_wired_br0.sh th_ws/scripts/rpi_wired_br0_revert.sh th_ws/scripts/rpi_nm_dispatcher_br0_fallback mirs2602@10.42.0.2:~/
   ssh mirs2602@192.168.5.1
   sudo bash ~/rpi_setup_wired_br0.sh
   ```
   （eth0 が `br0` のスレーブになり、退路 `10.42.0.2/24` は NM の dispatcher
   （`/etc/NetworkManager/dispatcher.d/90-th-br0-fallback`）が `br0` に足す。
   `ipv4.method shared` のブリッジには NM の設定（`ipv4.addresses`）で 2つ目の
   アドレスが載らないため。）
   **無線（`192.168.5.1`）から流すのを推奨する**（`br0` は上げ直さないので無線の SSH は切れない）。
   **`th-wired` を下ろした瞬間に、そのスクリプトを流している `10.42.0.2` の SSH が切れる。**
   有線の退路から流すと途中で画面が止まる。Enter → `~` → `.` で抜け、
   `ssh mirs2602@192.168.5.1`（無線）で入って `ip -br addr show br0` と
   `nmcli -t -f NAME,DEVICE con show --active` を見る。
   順番の注意: PC 側の `th-wired-robot`（手順2）をまだ作っていないときの退路
   `10.42.0.2` へは、既存の「有線接続 1」等の有線接続が持つ `10.42.0.1` で入る。
   先に手順2を流すと `10.42.0.1` は `th-wired-robot` が持つようになる。どちらの順でも
   同じ退路アドレスで入れるので、手順1と2の順序は自由。
2. PC: `sudo bash th_ws/scripts/pc_setup_wired.sh`（USB 有線 NIC に `th-wired-robot` を作る）。
   同じデバイスの「有線接続 1」等の自動接続は取り合い防止で切られる（接続自体は消えない）。

**毎回**: ケーブルを挿して `./start.sh` を起動するだけ。有線リンクが上がっていれば
`start.sh` がロボット用無線接続（`th-rpi-5g-aic` ほか3つ）を下ろして「有線で起動します」と出す
（同じ 192.168.5.50 の二重持ち防止。何を下ろしたかは `~/.local/state/th-system/` に残る）。
ケーブルを抜いて起動すれば、前回下ろした無線接続だけ上げ直して「無線で起動します」になる。
操作は PC の画面だけで行う（タブレットは使わない）。ケーブルの取り回し（踏む・巻き込む・引っ張る）
は人が受け持つ。ケーブルが抜けたら無線の断と同じ扱い（止まる。自動で無線へ移らない）。
**有線の間は画面右上のネットワークのメニューからロボットの Wi-Fi（`th-rpi-5g` など）をつながない。**
つなぐと PC が無線と有線の両方で同じ `192.168.5.50` を持つ。つないでしまったら
`nmcli con down th-rpi-5g-aic`（または `start.sh` を起動し直す）。

**確かめ方**: `bash th_ws/scripts/ap_band_switch.sh status`（有線の行）／S-00 の図で
PC→ラズパイの線に「有線（LAN ケーブル）」と出て箱の名前が「ラズパイ（Wi-Fi AP）」に
なっていること／`ip route get 192.168.5.1` の出口が有線 NIC になっていること。

**戻し方**: 通常はケーブルを抜いて `start.sh` を打ち直すだけ。導入自体を取り消すときは
ラズパイで `sudo bash rpi_wired_br0_revert.sh`、PC で `nmcli con delete th-wired-robot`。

---

## 参考

### 周りの Wi-Fi・チャネルの混み具合を調べる

[`th_ws/scripts/wifi_check/README.md`](../th_ws/scripts/wifi_check/README.md) の道具で、周囲の AP とチャネルごとの見え方を確認できます。
会場の下見にも、機体との通信が不安定なときの切り分けにも使えます。
NetworkManager の一覧を表示するもので、チャネル変更や通信速度の測定はしません。測定結果は保存しません。
sudo で実行すると `wpa_cli scan_results` から実測 dBm を取得できます（詳細と確認コマンドは上記 README を参照）。

| 知りたいこと | 参照 |
| --- | --- |
| 初回セットアップ | [docs/setup.md](setup.md) |
| ESP32 ファーム・書き込み | [docs/esp32.md](esp32.md) |
| 実機の動かし方 | [docs/使い方.md](使い方.md) |
| 開発中に踏んだ環境の癖の一覧 | [CLAUDE.md](../CLAUDE.md)「環境の癖・注意点」 |
