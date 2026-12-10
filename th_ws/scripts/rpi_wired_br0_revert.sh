#!/bin/bash
# TH: rpi_setup_wired_br0.sh を取り消し、eth0（th-wired・10.42.0.2）を
# br0 の外の有線の退路に戻す。ラズパイ上で sudo 実行する。
#   sudo bash rpi_wired_br0_revert.sh
# br0 の 192.168.5.1/24（AP）はそのまま。10.42.0.2/24 だけ br0 から外す。
# eth0 をスレーブから外す間、eth0 の 10.42.0.2 が数秒消える（無線 ssh は切れない）。
set -e
ETH0_CON=th-wired
BR0_CON=th-br0

nmcli con modify "$BR0_CON" ipv4.addresses 192.168.5.1/24
nmcli con modify "$ETH0_CON" \
  bridge.slave-type "" bridge.controller "" \
  ipv4.method manual ipv4.addresses 10.42.0.2/24 ipv6.method auto \
  connection.autoconnect yes
nmcli con up "$BR0_CON" || true
nmcli con up "$ETH0_CON"
echo revert-done
