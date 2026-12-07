# ラズパイ AP 化（hostapd + dnsmasq 版・**使っていない最初の版**）

**現行のラズパイ AP は 1 つ上の [`rpi_setup_dualband_ap.sh`](../rpi_setup_dualband_ap.sh)（2026-10-21〜。
2.4GHz と 5GHz の 2 つの AP を hostapd で立て、NetworkManager のブリッジ `th-br0` に束ねる）です。**
手順と理由は [docs/network.md](../../../docs/network.md)「ラズパイ: 2 バンド AP の導入」。
その前（2026-08-20〜10-21）は [`rpi_setup_ap.sh`](../rpi_setup_ap.sh)（`nmcli` 版。2 バンドを戻すときの `th-rpi-ap` を作ったもの）でした。

このディレクトリは AP 選定の過程で最初に書いた hostapd + dnsmasq 版で、記録として残しています。

## こちらを実行してはいけない理由

| # | 理由 |
| --- | --- |
| **1** | **`apt-get install hostapd dnsmasq` を前提にしている。**ラズパイはインターネットに出られないので通りません（2 バンド化のときの hostapd は PC で取ってきて `dpkg -i` で入れた） |
| **2** | **現行の設定と衝突する。**`wlan0` を自分の hostapd と dnsmasq で使うので、現行の `hostapd@wlan0` と NetworkManager のブリッジ（DHCP の固定割り当てを含む）が動かなくなります |
| **3** | **シールド基板の ESP32 はシリアルログが読めず、繋がらないときの切り分けが極めて困難**です。昇降機の ESP32 と UnitV2 は 2.4GHz 側につながっているので、AP の設定を試すなら有線の退路（`th-wired`）をつないでから、現行のスクリプトで行ってください（PMF の扱いは [AP選定検証レポート](../../../docs/archive/AP選定検証レポート.md) §7.3 と、`rpi_setup_dualband_ap.sh` 冒頭の注意を参照） |

## それでも残す理由

**自動復旧の作り方がここにしかありません。**適用と同時に「15 分後にクライアントモードへ戻す」ジョブを
`systemd-run --on-active=15min` で予約し、疎通が取れたら `cancel_revert.sh` で取り消す、という組み立てです。

**遠隔で触れない機械のネットワーク設定を変えるときの型**として有効なので、
別の機器で同種の作業をするときに参照してください。

| ファイル | 内容 |
| --- | --- |
| `setup_rpi_ap.sh` | hostapd + dnsmasq で AP 化。**先に**復旧ジョブを予約する |
| `cancel_revert.sh` | 疎通が取れたあとに自動復旧の予約を取り消す |
| `revert_now.sh` | すぐクライアントモードへ戻す（手動復旧） |
