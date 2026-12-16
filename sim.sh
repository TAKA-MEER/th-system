#!/usr/bin/env bash
# sim.sh — リポジトリ直下から manual sim を起動する（Linux／WSL 用）。
# 既定のシーン（panel_room）で起動し、ブラウザも 1 回だけ開く。
# 利用者が後ろに付けた --scene などはそのまま効く（後に来た値が勝つ）。
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd -P)"
exec "$SCRIPT_DIR/th_ws/scripts/manual_sim.sh" --scene default --open "$@"
