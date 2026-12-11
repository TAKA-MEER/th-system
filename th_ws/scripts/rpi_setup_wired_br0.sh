#!/bin/bash
# TH: ラズパイの eth0 をブリッジ br0（th-br0・192.168.5.1/24・shared）に入れ、
# PC↔ラズパイを有線 LAN ケーブルでつなげる（実演用。F-69 / Spec.md §6.1.1）。
# ラズパイ上で sudo bash で 1 回だけ流す。戻すときは rpi_wired_br0_revert.sh。
#
#   sudo bash rpi_setup_wired_br0.sh
#
# IP は変えない。退路 10.42.0.2/24 は br0 の追加アドレスとし、eth0 用の接続を
# th-wired（10.42.0.2・退路）から th-wired-br0（br0 のスレーブ）へ切り替える。
# th-wired の中身は変えず自動接続だけ止めるので、戻すときはそのまま使える。
# PC 側の有線プロファイル（th-wired-robot。pc_setup_wired.sh）が同じ
# 192.168.5.50 / 10.42.0.1 を持つので、DDS・esp32_bridge（192.168.5.1:8766）・
# 時刻源（NTP=192.168.5.50）はそのまま通る。
#
# 【退路 10.42.0.2 の載せ方】ipv4.method shared のブリッジには NM の設定
# （ipv4.addresses）で 2つ目のアドレスが載らなかった（NM 1.36.6）。
# そのため NM の dispatcher（rpi_nm_dispatcher_br0_fallback を
# /etc/NetworkManager/dispatcher.d/90-th-br0-fallback に置く）が br0 の
# up 等で `ip addr replace 10.42.0.2/24 dev br0` を足す。
# 前の版が th-br0 に 10.42.0.2 を書き込んでいた場合は 192.168.5.1/24 だけに戻す。
#
# 【NetworkManager の版】このスクリプトが使うのは NM 1.36 の項目名だけ
# （connection.slave-type / connection.master）。bridge.slave-type /
# bridge.controller はこの版には無い（connection.controller は 1.46 から）。
#
# 【br0 は上げ直さない】br0 の無線の2口（wlan0・wlx3897a478b19d）は NM ではなく
# hostapd が bridge=br0 で足している。動いている th-br0 を `nmcli con up` で
# 上げ直すと NM が br0 を作り直し、hostapd の口が外れて AP が止まるおそれがある。
# そのため既存の th-br0 のアドレスを戻すときも modify のあと `device reapply` で
# 反映する（切断なしで IP だけ反映）。con up するのは、このスクリプトが th-br0 を
# 新しく作ったときだけ。
#
# 【どの経路で流すか】無線（192.168.5.1）から流すのを推奨:
#   br0 は上げ直さないので、無線の ssh は切れない。
# 【切れたら何が起きるか】th-wired を下ろした瞬間に、そのスクリプトを流している
#   10.42.0.2 の SSH が切れる（br0 の 10.42.0.2 は付け替えの後に dispatcher が足す）。
#   有線の退路から流すと途中で画面が止まる。Enter → `~` → `.` で抜け、
#   `ssh mirs2602@192.168.5.1`（無線）で入って `ip -br addr show br0` と
#   `nmcli -t -f NAME,DEVICE con show --active` を見る。
#   途中で中断しても AP（br0 の無線側 192.168.5.1）は動き続けるので、
#   無線から入り直して再実行すればよい（冪等）。
# 前提: 2 バンド AP が導入済みで th-br0（192.168.5.1/24・shared）があること
#       （rpi_setup_dualband_ap.sh）。eth0 の退路の接続名は th-wired（10.42.0.2）。
#       dispatcher 本体（rpi_nm_dispatcher_br0_fallback）はこのスクリプトと
#       同じフォルダから読む（ラズパイの ~/ へ 3 本 scp して送る）。
set -e
ETH0_CON=th-wired
SLAVE_CON=th-wired-br0
BR0_CON=th-br0
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
DISPATCHER_SRC="$SCRIPT_DIR/rpi_nm_dispatcher_br0_fallback"
DISPATCHER_DST=/etc/NetworkManager/dispatcher.d/90-th-br0-fallback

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

# 前の版が th-br0 の ipv4.addresses に 10.42.0.2 を書き込んでいた場合に備え、
# 192.168.5.1/24 だけに戻す（このときだけ device reapply。br0 は con up で上げ直さない）。
# 含まれていなければ modify も reapply もしない（shared のブリッジには
# 2つ目のアドレスが載らないので、退路は dispatcher が足す。後述）。
if nmcli -g ipv4.addresses con show "$BR0_CON" 2>/dev/null | grep -q '10\.42\.0\.2'; then
  nmcli con modify "$BR0_CON" ipv4.addresses 192.168.5.1/24
  nmcli device reapply br0
fi
if [ "$CREATED_BR0" -eq 1 ]; then
  nmcli con up "$BR0_CON"
fi

# 退路 10.42.0.2 は NM の dispatcher で足す（NM の設定には載らないため）。
install -m 0755 -o root -g root "$DISPATCHER_SRC" "$DISPATCHER_DST"
ip addr replace 10.42.0.2/24 dev br0

nmcli con down "$ETH0_CON" || true
nmcli con up "$SLAVE_CON"
sleep 2
# 最後の確認: 退路 10.42.0.2 が br0 に載っていることを必須にする（192.168.5.1 も含む）。
br0_addrs="$(ip addr show br0)"
if ! printf '%s\n' "$br0_addrs" | grep -q 'inet 192\.168\.5\.1/' \
   || ! printf '%s\n' "$br0_addrs" | grep -q 'inet 10\.42\.0\.2/'; then
  echo "br0 に 192.168.5.1 か 10.42.0.2 が載っていない。ip -br addr show br0 と nmcli -g ipv4.addresses con show $BR0_CON を確かめること" >&2
  exit 1
fi
echo setup-done
