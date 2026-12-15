#!/usr/bin/env bash
# container_entry.sh — manual sim コンテナの中の入口。
#
# manual_sim.sh がマウントした読み取り専用の写し (/manual_src) を
# 名前付きボリュームのワークスペース (/root/th_ws) へ写し、ビルドして、
# ワールドの前処理 → launch とビューアサーバを起こす。
# Ctrl-C（INT）/ 終了要求（TERM）が来たら launch へ INT を転送し、残れば TERM。
#
# 環境変数:
#   MANUAL_SIM_LAN=1       サーバを 0.0.0.0 でも待つ
#   MANUAL_SIM_ROBOT_X     機体の初期位置 x（scene.json から manual_sim.sh が渡す）
#   MANUAL_SIM_ROBOT_Y     機体の初期位置 y
#   MANUAL_SIM_ROBOT_YAW   機体の初期位置 yaw

set -o pipefail

SRC_ROOT="${MANUAL_SIM_SRC_ROOT:-/manual_src}"
SCENE_DIR="${MANUAL_SIM_SCENE_DIR:-/scene}"
WS="/root/th_ws"
PREP_DIR="/root/th_data/sim_prepared"

fail() {
    echo "エラー: $1" >&2
    exit 1
}

# ── ソースをボリュームへ写す ───────────────────────────────────
for d in src scripts sim_viewer; do
    [ -d "$SRC_ROOT/$d" ] || fail "$SRC_ROOT/$d がありません（マウントを確認してください）"
    mkdir -p "$WS/$d"
    cp -a "$SRC_ROOT/$d/." "$WS/$d/"
done
mkdir -p "$WS/web_ui/dist"
if [ -d "$SRC_ROOT/web_ui/dist" ]; then
    cp -a "$SRC_ROOT/web_ui/dist/." "$WS/web_ui/dist/"
fi

[ -f "$SCENE_DIR/world.world" ] \
    || fail "$SCENE_DIR/world.world がありません（シーンを指定し直してください）"
[ -f "$SCENE_DIR/scene.json" ] \
    || fail "$SCENE_DIR/scene.json がありません（シーンを指定し直してください）"

# ── ビルド ─────────────────────────────────────────────────────
# shellcheck disable=SC1091
source /opt/ros/humble/setup.bash || fail "ROS2 の setup.bash が読めません"
cd "$WS" || fail "$WS へ移動できません"
echo "ビルド中（数分かかることがあります）…"
colcon build --symlink-install || fail "colcon build が失敗しました"
# shellcheck disable=SC1091
source "$WS/install/setup.bash" || fail "ワークスペースの setup.bash が読めません"

# ── ワールドの前処理 ──────────────────────────────────────────
mkdir -p "$PREP_DIR"
python3 "$WS/sim_viewer/world_prep.py" \
    --world "$SCENE_DIR/world.world" \
    --out-dir "$PREP_DIR" || fail "world_prep が失敗しました"
if [ -f "$SCENE_DIR/scene.glb" ]; then
    cp "$SCENE_DIR/scene.glb" "$PREP_DIR/scene.glb"
else
    rm -f "$PREP_DIR/scene.glb"
fi

ROBOT_X="${MANUAL_SIM_ROBOT_X:-0}"
ROBOT_Y="${MANUAL_SIM_ROBOT_Y:-0}"
ROBOT_YAW="${MANUAL_SIM_ROBOT_YAW:-0}"

# ── 起動（launch とビューアサーバ）────────────────────────────
SERVER_ARGS=(--scene-dir "$PREP_DIR" --web-dir "$WS/sim_viewer/web"
             --webui-dist "$WS/web_ui/dist")
if [ "${MANUAL_SIM_LAN:-0}" = "1" ]; then
    SERVER_ARGS+=(--lan)
fi

python3 "$WS/sim_viewer/sim_view_server.py" "${SERVER_ARGS[@]}" \
    --ros-args -p use_sim_time:=true &
SERVER_PID=$!

ros2 launch th_bringup gazebo.launch.py \
    operator:=true \
    gui:=false \
    rviz:=false \
    obstacle:=false \
    person_motion:=none \
    "person_occlusion_file:=$PREP_DIR/occlusion.json" \
    "world:=$PREP_DIR/world.world" \
    "robot_x:=$ROBOT_X" \
    "robot_y:=$ROBOT_Y" \
    "robot_yaw:=$ROBOT_YAW" &
LAUNCH_PID=$!

cleanup() {
    trap - INT TERM
    echo "終了します（launch へ INT を送ります）…"
    kill -INT "$LAUNCH_PID" 2>/dev/null
    # launch の子ノードまで止まる猶予を持たせ、残れば TERM。
    for _ in 1 2 3 4 5 6 7 8 9 10; do
        kill -0 "$LAUNCH_PID" 2>/dev/null || break
        sleep 1
    done
    kill -TERM "$LAUNCH_PID" 2>/dev/null
    kill -TERM "$SERVER_PID" 2>/dev/null
    wait "$LAUNCH_PID" 2>/dev/null
    wait "$SERVER_PID" 2>/dev/null
}
trap cleanup INT TERM

wait "$LAUNCH_PID"
STATUS=$?
kill -TERM "$SERVER_PID" 2>/dev/null
wait "$SERVER_PID" 2>/dev/null
exit "$STATUS"
