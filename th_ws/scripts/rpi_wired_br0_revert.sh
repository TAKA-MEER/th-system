#!/bin/bash
# TH: rpi_setup_wired_br0.sh を取り消し、eth0（th-wired・10.42.0.2）を
# br0 の外の有線の退路に戻す。ラズパイ上で sudo 実行する。
#   sudo bash rpi_wired_br0_revert.sh
# 既定の th-wired は導入時も中身を変えていない（自動接続を止めただけ）ので、
# それを自動接続 yes に戻して上げるだけ。br0 の 192.168.5.1/24（AP）はそのまま。
# eth0 をスレーブから外す間、eth0 の 10.42.0.2 が数秒消える（無線 ssh は切れない）。
# 退路 10.42.0.2 を br0 に足していた dispatcher（90-th-br0-fallback）は消し、
# br0 に残る 10.42.0.2 は ip addr del で消す。
# 使う項目名は NM 1.36 のものだけ（connection.slave-type / connection.master の側）。
#
# 【br0 は上げ直さない】br0 の無線の2口（wlan0・wlx3897a478b19d）は hostapd が
# bridge=br0 で足している。動いている th-br0 を `nmcli con up` で上げ直すと
# NM が br0 を作り直し、hostapd の口が外れて AP が止まるおそれがある。
# そのため th-br0 のアドレスを戻すときだけ modify のあと `device reapply` で
# 反映する（上げ直さない）。
set -e
ETH0_CON=th-wired
SLAVE_CON=th-wired-br0
BR0_CON=th-br0
DISPATCHER_DST=/etc/NetworkManager/dispatcher.d/90-th-br0-fallback

if nmcli con show "$SLAVE_CON" >/dev/null 2>&1; then
  nmcli con delete "$SLAVE_CON"
fi
# dispatcherで足していた退路を消す（本体と br0 上のアドレスの両方）
rm -f "$DISPATCHER_DST"
ip addr del 10.42.0.2/24 dev br0 || true
# 前の版が th-br0 に 10.42.0.2 を書き込んでいた場合だけ 192.168.5.1/24 だけに戻す
if nmcli -g ipv4.addresses con show "$BR0_CON" 2>/dev/null | grep -q '10\.42\.0\.2'; then
  nmcli con modify "$BR0_CON" ipv4.addresses 192.168.5.1/24
  nmcli device reapply br0
fi
nmcli con modify "$ETH0_CON" connection.autoconnect yes
nmcli con up "$ETH0_CON"
echo revert-done
