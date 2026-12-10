#!/usr/bin/env bash
# PC の有線 NIC にロボット用の固定アドレスを持たせる（実演用。F-69 / Spec.md §6.1.1）。
# PC 上で sudo bash で 1 回だけ流す。ラズパイ側は rpi_setup_wired_br0.sh。
#
#   sudo bash pc_setup_wired.sh [デバイス名]
#
# 作る接続: th-wired-robot（192.168.5.50/24 + 退路 10.42.0.1/24・never-default・
# ignore-auto-dns・自動接続 yes）。IP は無線のときと同じ 192.168.5.50 なので、
# start.sh が有線のときロボット用無線接続を下ろす（同じアドレスの二重持ち防止）。
#
# デバイス名を省略したときは ethernet のデバイスを探す（USB 有線 NIC を優先し、
# 見つからなければその旨を出して止まる。grep の結果を目で確かめてから引数で渡すこと）。
#
# 「有線接続 1」との関係: Ubuntu の既定の有線接続（"有線接続 1" 等）は同じデバイスに
# 自動接続でぶら下がっていると、起動時に th-wired-robot と取り合いをする。
# そのため、このスクリプトは同じデバイスに紐づく他の接続の自動接続を切る
# （接続自体は消さない）。取り合いを避けるための処理で、戻すときは
# `nmcli con modify "有線接続 1" connection.autoconnect yes` でよい。
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo "sudo で実行する" >&2; exit 1; }
command -v nmcli >/dev/null || { echo "nmcli がない" >&2; exit 1; }

DEV="${1:-}"
if [ -z "$DEV" ]; then
  declare -a CANDS=()
  while IFS=: read -r d type rest; do
    [ "$type" = "ethernet" ] && CANDS+=("$d")
  done < <(nmcli -t -f DEVICE,TYPE dev)
  if [ "${#CANDS[@]}" -eq 0 ]; then
    echo "ethernet デバイスが見つからない。USB 有線 NIC を挿してから、デバイス名を引数で渡すこと" >&2
    exit 1
  fi
  # USB の有線 NIC を優先する（/sys の device が usb 配下にあるもの）
  DEV=""
  for d in "${CANDS[@]}"; do
    link="$(readlink -f "/sys/class/net/$d/device" 2>/dev/null || true)"
    case "$link" in *"/usb/"*) DEV="$d"; break ;; esac
  done
  [ -z "$DEV" ] && DEV="${CANDS[0]}"
  if [ "${#CANDS[@]}" -gt 1 ]; then
    echo "[pc] ethernet デバイスが複数ある: ${CANDS[*]}。USB の $DEV を選んだ。違うときはデバイス名を引数で渡し直すこと"
  fi
  echo "[pc] デバイス: $DEV"
fi
[ -d "/sys/class/net/$DEV" ] || { echo "デバイス $DEV がない" >&2; exit 1; }

CON=th-wired-robot
if nmcli con show "$CON" >/dev/null 2>&1; then
  nmcli con modify "$CON" connection.interface-name "$DEV"
else
  nmcli con add type ethernet ifname "$DEV" con-name "$CON"
fi
nmcli con modify "$CON" \
  ipv4.method manual \
  ipv4.addresses 192.168.5.50/24,10.42.0.1/24 \
  ipv4.never-default yes ipv4.ignore-auto-dns yes \
  ipv6.method disabled \
  connection.autoconnect yes

# 同じデバイスの他の接続（「有線接続 1」等）の自動接続を切る（取り合い防止。消さない）
while IFS= read -r name; do
  [ -z "$name" ] || [ "$name" = "$CON" ] && continue
  ifname="$(nmcli -g connection.interface-name con show "$name" 2>/dev/null || true)"
  [ "$ifname" = "$DEV" ] || continue
  echo "[pc] 自動接続の取り合いを避けるため切る: $name"
  nmcli con modify "$name" connection.autoconnect no
done < <(nmcli -t -f NAME con show)

echo "[pc] 完了。ケーブルを挿せば自動接続する。アドレス: $(nmcli -g ipv4.addresses con show "$CON")"
