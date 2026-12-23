#!/usr/bin/env bash
# ラズパイに「時計の基準を自動で選ぶサービス」を入れる（要 sudo・ラズパイ上で実行）
#   PC から scp しておく（同じフォルダに 4 ファイル）:
#     rpi_time_source_core.py rpi_time_source.py rpi-time-source.service rpi_install_time_source.sh
#   sudo bash rpi_install_time_source.sh
#
# やること:
#   1. core と実行部を /home/mirs2602/ へ（所有者 mirs2602・0644）
#   2. unit を /etc/systemd/system/ へ（既にあればバックアップ）
#   3. daemon-reload → enable → restart
#   4. /etc/systemd/timesyncd.conf に RootDistanceMaxSec=30 が無ければ警告（書き換えない）
# /etc/systemd/timesyncd.conf の NTP=192.168.5.50 は予備として残す。
# 試験用に、置き先と systemctl は環境変数で差し替えられる（実機では使わない）。
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { [ -n "${TS_INSTALL_NOROOT:-}" ] || { echo "sudo で実行する" >&2; exit 1; }; }

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOME_DIR="${TS_HOME_DIR:-/home/mirs2602}"
OWNER="${TS_OWNER:-mirs2602}"
UNIT_DIR="${TS_UNIT_DIR:-/etc/systemd/system}"
TIMESYNCD_CONF="${TS_TIMESYNCD_CONF:-/etc/systemd/timesyncd.conf}"
SYSTEMCTL="${TS_SYSTEMCTL:-systemctl}"
UNIT=rpi-time-source.service

for f in rpi_time_source_core.py rpi_time_source.py "$UNIT"; do
  [ -f "$HERE/$f" ] || { echo "$HERE/$f が無い（scp し忘れ）" >&2; exit 1; }
done

echo "[rpi] 1. $HOME_DIR へ core と実行部を置く"
for f in rpi_time_source_core.py rpi_time_source.py; do
  install -m 0644 -o "$OWNER" "$HERE/$f" "$HOME_DIR/$f" 2>/dev/null \
    || { install -m 0644 "$HERE/$f" "$HOME_DIR/$f"; chown "$OWNER" "$HOME_DIR/$f" 2>/dev/null || true; }
  echo "[rpi]    $HOME_DIR/$f"
done

echo "[rpi] 2. $UNIT_DIR/$UNIT を置く"
if [ -f "$UNIT_DIR/$UNIT" ]; then
  BACKUP="$UNIT_DIR/$UNIT.bak.$(date +%Y%m%d_%H%M%S)"
  cp -a "$UNIT_DIR/$UNIT" "$BACKUP"
  echo "[rpi]    バックアップ: $BACKUP"
fi
install -m 0644 "$HERE/$UNIT" "$UNIT_DIR/$UNIT"

echo "[rpi] 3. 有効化して起動（入れ直しでも新しいコードで動くよう restart する）"
"$SYSTEMCTL" daemon-reload
# enable --now は、既に動いているサービスを再起動しない（古いコードのまま動き続ける）
"$SYSTEMCTL" enable rpi-time-source
"$SYSTEMCTL" restart rpi-time-source

echo "[rpi] 4. timesyncd.conf の確認"
if ! grep -Eq '^[[:space:]]*RootDistanceMaxSec=30' "$TIMESYNCD_CONF" 2>/dev/null; then
  echo "[rpi] 警告: $TIMESYNCD_CONF に RootDistanceMaxSec=30 が無い。" >&2
  echo "[rpi]       PC の時刻の申告が悲観的だと 'Server has too large root distance' で拒否される。" >&2
  echo "[rpi]       書き換えはしない。docs/setup.md 4 節を見て手で足す。" >&2
fi

cat <<MSG
[rpi] === 導入完了 ===
状態の確認:
  systemctl status rpi-time-source
  journalctl -u rpi-time-source -n 20
  cat /run/systemd/timesyncd.conf.d/50-th-time-source.conf
  timedatectl timesync-status        # Server: が選ばれた相手
元に戻す手順:
  sudo systemctl disable --now rpi-time-source
  sudo rm $UNIT_DIR/$UNIT
  sudo rm -f /run/systemd/timesyncd.conf.d/50-th-time-source.conf
  sudo systemctl daemon-reload
  sudo systemctl restart systemd-timesyncd
MSG
