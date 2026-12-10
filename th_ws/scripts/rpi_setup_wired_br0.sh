#!/bin/bash
# TH: ラズパイの eth0 をブリッジ br0（th-br0・192.168.5.1/24・shared）に入れ、
# PC↔ラズパイを有線 LAN ケーブルでつなげる（実演用。F-69 / Spec.md §6.1.1）。
# ラズパイ上で sudo bash で 1 回だけ流す。戻すときは rpi_wired_br0_revert.sh。
#
#   sudo bash rpi_setup_wired_br0.sh
#
# IP は変えない。br0 に 10.42.0.2/24 を追加アドレスとして足すだけで、eth0 の
# th-wired（10.42.0.2）を br0 のスレーブに付け替える。PC 側の有線プロファイル
# （th-wired-robot。pc_setup_wired.sh）が同じ 192.168.5.50 / 10.42.0.1 を持つので、
# DDS・esp32_bridge（192.168.5.1:8766）・時刻源（NTP=192.168.5.50）はそのまま通る。
#
# 【どの経路で流すか】有線の退路から流すのが推奨:
#   PC にケーブルを挿し（PC 側は th-wired-robot で 10.42.0.1）、ラズパイへ
#   `ssh mirs2602@10.42.0.2` で入ってから流す。
#   無線（AP 経由の 192.168.5.1 ssh）から流してもよいが、その場合も eth0 の付け替えの
#   一瞬だけ eth0 のアドレスが消える。AP の無線自体には触らないので無線の ssh が
#   切れることはない。
# 【切れたら何が起きるか】eth0 を br0 のスレーブに付け替える間（数秒）、eth0 の
#   10.42.0.2 がいったん消える。ssh が切れたら、有線なら `ssh mirs2602@10.42.0.2`
#   （付け替え後は br0 のアドレスとして戻る）、無線なら `ssh mirs2602@192.168.5.1`
#   で入り直す。途中で中断しても AP（br0 の無線側 192.168.5.1）は動き続けるので、
#   無線から入り直してこのスクリプトを再実行すればよい（冪等）。
# 前提: 2 バンド AP が導入済みで th-br0（192.168.5.1/24・shared）があること
#       （rpi_setup_dualband_ap.sh）。eth0 の接続名は th-wired。
set -e
ETH0_CON=th-wired
BR0_CON=th-br0

# th-br0 が無ければ dualband と同じ形で作る（IP は変えない）
nmcli con show "$BR0_CON" >/dev/null 2>&1 || nmcli con add type bridge ifname br0 con-name "$BR0_CON" \
  bridge.stp no ipv4.method shared ipv4.addresses 192.168.5.1/24 ipv6.method disabled connection.autoconnect yes
# 10.42.0.2/24 を追加アドレスとして足す（192.168.5.1/24 はそのまま）
nmcli con modify "$BR0_CON" ipv4.method shared ipv4.addresses 192.168.5.1/24,10.42.0.2/24

# eth0 の既存の接続を br0 のスレーブに付け替える（th-wired が無ければ eth0 用に作る）
nmcli con show "$ETH0_CON" >/dev/null 2>&1 || nmcli con add type ethernet ifname eth0 con-name "$ETH0_CON"
nmcli con modify "$ETH0_CON" \
  bridge.slave-type bridge bridge.controller br0 \
  ipv4.method disabled ipv6.method disabled \
  connection.autoconnect yes
nmcli con up "$BR0_CON"
nmcli con up "$ETH0_CON" || true
sleep 2
ip addr show br0 | grep -E 'inet (192\.168\.5\.1|10\.42\.0\.2)/' || {
  echo "br0 に 192.168.5.1 か 10.42.0.2 が載っていない。nmcli con show $BR0_CON を確かめること" >&2
  exit 1
}
echo setup-done
