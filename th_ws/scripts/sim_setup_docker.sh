#!/usr/bin/env bash
# sim_setup_docker.sh — WSL の Ubuntu に Docker Engine を入れる（root で動く）。
#
#   wsl -d Ubuntu -u root -- bash <path>/sim_setup_docker.sh <ユーザー名>
#
# root で動かす。何度動かしてもよい。既にある Docker の設定・コンテナ・像には
# 触らない（apt-get remove はしない。docker が既にあれば入れ直さない）。
# 引数のユーザーを docker グループへ入れる（引数が無い・root なら飛ばす）。
# systemd が動いていれば docker を有効にする。無ければ /etc/wsl.conf に
# [boot] systemd=true を足し、PC の再起動を求めて終了コード 3 で終わる。

set -e

err() { echo "エラー: $1" >&2; }

if [ "$(id -u)" -ne 0 ]; then
    err "root で実行してください（wsl -u root ...）"
    exit 1
fi

if [ ! -f /etc/os-release ]; then
    err "/etc/os-release がありません"
    exit 1
fi
# shellcheck disable=SC1091
. /etc/os-release
if [ "${ID:-}" != "ubuntu" ]; then
    err "Ubuntu ではありません（ID=${ID:-不明}）"
    exit 1
fi

# docker が既にあれば入れ直さない（設定・コンテナ・像にも触らない）。
if ! command -v docker >/dev/null 2>&1; then
    export DEBIAN_FRONTEND=noninteractive
    apt-get update
    apt-get install -y ca-certificates curl
    install -m 0755 -d /etc/apt/keyrings
    curl -fsSL https://download.docker.com/linux/ubuntu/gpg \
        -o /etc/apt/keyrings/docker.asc
    chmod a+r /etc/apt/keyrings/docker.asc
    ARCH="$(dpkg --print-architecture)"
    CODENAME="$(. /etc/os-release && echo "$VERSION_CODENAME")"
    echo "deb [arch=$ARCH signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $CODENAME stable" \
        > /etc/apt/sources.list.d/docker.list
    apt-get update
    apt-get install -y docker-ce docker-ce-cli containerd.io \
        docker-buildx-plugin docker-compose-plugin
fi

# 引数のユーザーを docker グループへ入れる（引数が無い・root なら飛ばす）。
TARGET_USER="${1:-}"
if [ -n "$TARGET_USER" ] && [ "$TARGET_USER" != "root" ]; then
    if id "$TARGET_USER" >/dev/null 2>&1; then
        usermod -aG docker "$TARGET_USER"
    else
        err "ユーザーが見つかりません: $TARGET_USER"
        exit 1
    fi
fi

# systemd が動いていれば docker を今すぐ有効にする。
if [ -d /run/systemd/system ]; then
    systemctl enable --now docker
    exit 0
fi

# systemd が無い（WSL の既定）: /etc/wsl.conf に [boot] systemd=true を足す。
# 既にある [boot] の節は二重にせず、ほかの設定を消さない。
if ! command -v python3 >/dev/null 2>&1; then
    err "python3 が見つかりません（/etc/wsl.conf を直せません）"
    exit 1
fi
python3 - /etc/wsl.conf <<'PY'
import os
import re
import sys

path = sys.argv[1]
lines = []
if os.path.exists(path):
    with open(path, encoding='utf-8') as f:
        lines = f.readlines()

boot = None
for i, line in enumerate(lines):
    if re.match(r'^\s*\[boot\]\s*$', line):
        boot = i
        break

if boot is None:
    if lines and not lines[-1].endswith('\n'):
        lines[-1] += '\n'
    lines.append('[boot]\n')
    lines.append('systemd=true\n')
else:
    end = len(lines)
    for i in range(boot + 1, len(lines)):
        if re.match(r'^\s*\[.*\]\s*$', lines[i]):
            end = i
            break
    done = False
    for i in range(boot + 1, end):
        if re.match(r'^\s*systemd\s*=\s*true\s*$', lines[i]):
            done = True
            break
        if re.match(r'^\s*systemd\s*=', lines[i]):
            # systemd=false などがあれば true に直す（同じ鍵を二重にしない）。
            lines[i] = 'systemd=true\n'
            done = True
            break
    if not done:
        if not lines[boot].endswith('\n'):
            lines[boot] += '\n'
        lines.insert(boot + 1, 'systemd=true\n')
    elif not lines[-1].endswith('\n'):
        lines[-1] += '\n'

with open(path, 'w', encoding='utf-8') as f:
    f.writelines(lines)
PY

echo "PC を再起動してください（WSL の systemd を有効にしました）"
exit 3
