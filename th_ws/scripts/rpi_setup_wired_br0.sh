#!/bin/bash
# TH: ラズパイの eth0 をブリッジ br0（th-br0・192.168.5.1/24・shared）に入れ、
# PC↔ラズパイを有線 LAN ケーブルでつなげる（実演用。F-69 / Spec.md §6.1.1）。
# ラズパイ上で sudo bash で 1 回だけ流す。戻すときは rpi_wired_br0_revert.sh。
#
#   sudo bash rpi_setup_wired_br0.sh
#
# IP は変えない。br0 に 10.42.0.2/24 を追加アドレスとして足し、eth0 用の接続を
# th-wired（10.42.0.2・退路）から th-wired-br0（br0 のスレーブ）へ切り替える。
# th-wired の中身は変えず自動接続だけ止めるので、戻すときはそのまま使える。
# PC 側の有線プロファイル（th-wired-robot。pc_setup_wired.sh）が同じ
# 192.168.5.50 / 10.42.0.1 を持つので、DDS・esp32_bridge（192.168.5.1:8766）・
# 時刻源（NTP=192.168.5.50）はそのまま通る。
#
# 【NetworkManager の版】このスクリプトが使うのは NM 1.36 の項目名だけ
# （connection.slave-type / connection.master）。bridge.slave-type /
# bridge.controller はこの版には無い（connection.controller は 1.46 から）。
#
# 【br0 は上げ直さない】br0 の無線の2口（wlan0・wlx3897a478b19d）は NM ではなく
# hostapd が bridge=br0 で足している。動いている th-br0 を `nmcli con up` で
# 上げ直すと NM が br0 を作り直し、hostapd の口が外れて AP が止まるおそれがある。
# そのため既存の th-br0 のアドレス変更は modify のあと `device reapply` で反映する
# （切断なしで IP だけ反映）。con up するのは、このスクリプトが th-br0 を
# 新しく作ったときだけ。reapply が失敗したらラズパイを再起動すれば設定どおりに上がる。
#
# 【どの経路で流すか】有線の退路から流すのが推奨:
#   PC にケーブルを挿し（PC 側は th-wired-robot で 10.42.0.1）、ラズパイへ
#   `ssh mirs2602@10.42.0.2` で入ってから流す。
#   無線（AP 経由の 192.168.5.1 ssh）から流してもよい。AP の無線自体には触らないので
#   無線の ssh が切れることはない。
# 【切れたら何が起きるか】th-wired を下ろして th-wired-br0 を上げる間（数秒）、
#   eth0 の 10.42.0.2 がいったん消える。ssh が切れたら、有線なら
#   `ssh mirs2602@10.42.0.2`（付け替え後は br0 のアドレスとして戻る）、
#   無線なら `ssh mirs2602@192.168.5.1` で入り直す。途中で中断しても AP（br0 の
#   無線側 192.168.5.1）は動き続けるので、無線から入り直して再実行すればよい（冪等）。
# 前提: 2 バンド AP が導入済みで th-br0（192.168.5.1/24・shared）があること
#       （rpi_setup_dualband_ap.sh）。eth0 の退路の接続名は th-wired（10.42.0.2）。
set -e
ETH0_CON=th-wired
SLAVE_CON=th-wired-br0
BR0_CON=th-br0

# th-br0 が無ければ dualband と同じ形で作る（IP は変えない）
CREATED_BR0=0
if ! nmcli con show "$BR0_CON" >/dev/null 2>&1; then
  nmcli con add type bridge ifname br0 con-name "$BR0_CON" \
    bridge.stp no ipv4.method shared ipv4.addresses 192.168.5.1/24 ipv6.method disabled connection.autoconnect yes
  CREATED_BR0=1
fi

# eth0 を br0 のスレーブにする接続 th-wired-br0 を作る（すでにあれば作らない）
nmcli con show "$SLAVE_CON" >/dev/null 2>&1 || nmcli con add type ethernet ifname eth0 con-name "$SLAVE_CON" \
  connection.slave-type bridge connection.master br0 connection.autoconnect yes

# 退路の th-wired は中身を変えず自動接続だけ止める（戻すときに autoconnect yes に戻す）
if nmcli con show "$ETH0_CON" >/dev/null 2>&1; then
  nmcli con modify "$ETH0_CON" connection.autoconnect no
fi

# br0 に 10.42.0.2/24 を追加する（192.168.5.1/24 はそのまま）。
# 既存の th-br0 は上げ直さず reapply で反映する（hostapd の口を外さないため）。
# con up するのは、このスクリプトが新しく作ったときだけ。
nmcli con modify "$BR0_CON" ipv4.method shared ipv4.addresses 192.168.5.1/24,10.42.0.2/24
if [ "$CREATED_BR0" -eq 1 ]; then
  nmcli con up "$BR0_CON"
else
  nmcli device reapply br0
fi
nmcli con down "$ETH0_CON" || true
nmcli con up "$SLAVE_CON"
sleep 2
ip addr show br0 | grep -E 'inet (192\.168\.5\.1|10\.42\.0\.2)/' || {
  echo "br0 に 192.168.5.1 か 10.42.0.2 が載っていない。nmcli con show $BR0_CON を確かめること" >&2
  exit 1
}
echo setup-done
