#!/bin/bash
# TH: rpi_setup_wired_br0.sh を取り消し、eth0（th-wired・10.42.0.2）を
# br0 の外の有線の退路に戻す。ラズパイ上で sudo 実行する。
#   sudo bash rpi_wired_br0_revert.sh
# 既定の th-wired は導入時も中身を変えていない（自動接続を止めただけ）ので、
# それを自動接続 yes に戻して上げるだけ。br0 の 192.168.5.1/24（AP）はそのまま。
# eth0 をスレーブから外す間、eth0 の 10.42.0.2 が数秒消える（無線 ssh は切れない）。
# 使う項目名は NM 1.36 のものだけ（connection.slave-type / connection.master の側）。
#
# 【br0 は上げ直さない】br0 の無線の2口（wlan0・wlx3897a478b19d）は hostapd が
# bridge=br0 で足している。動いている th-br0 を `nmcli con up` で上げ直すと
# NM が br0 を作り直し、hostapd の口が外れて AP が止まるおそれがある。
# そのためアドレス変更は modify のあと `device reapply` で反映する（上げ直さない）。
# reapply が失敗したらラズパイを再起動すれば設定どおりに上がる。
set -e
ETH0_CON=th-wired
SLAVE_CON=th-wired-br0
BR0_CON=th-br0

if nmcli con show "$SLAVE_CON" >/dev/null 2>&1; then
  nmcli con delete "$SLAVE_CON"
fi
nmcli con modify "$BR0_CON" ipv4.addresses 192.168.5.1/24
nmcli device reapply br0
nmcli con modify "$ETH0_CON" connection.autoconnect yes
nmcli con up "$ETH0_CON"
echo revert-done
