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
#   MANUAL_SIM_DEFAULT_SCENE=1  公開の既定シーン（報告に位置を書いてよい）
#   MANUAL_SIM_COMMIT      動かしているコミット（報告のフォームに書く）
#   MANUAL_SIM_LOG_NAME    ログの名前（同上）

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
# cp -a だけだとリポジトリから消したファイルが残るため、消えたものも反映する。
# mtime を保ち（copy2）、サイズと mtime が同じ物は写し直さない。
# 第3引数は消さない先頭ディレクトリ名（像に入っている外部パッケージ用）。
sync_tree() {
    local _py=""
    for _c in python3 python; do
        if command -v "$_c" >/dev/null 2>&1 \
                && "$_c" -c "import shutil" >/dev/null 2>&1; then
            _py="$_c"
            break
        fi
    done
    [ -n "$_py" ] || { echo "エラー: python3 が見つかりません" >&2; return 1; }
    "$_py" - "$1" "$2" "$3" <<'PY'
import os
import shutil
import sys

src, dest, preserve_csv = sys.argv[1:4]
preserve = {p for p in preserve_csv.split(',') if p}
os.makedirs(dest, exist_ok=True)
src_files = set()
for root, _dirs, files in os.walk(src):
    rel_root = os.path.relpath(root, src)
    for filename in files:
        rel = filename if rel_root == '.' else os.path.join(rel_root, filename)
        src_files.add(rel)
        src_path = os.path.join(src, rel)
        dest_path = os.path.join(dest, rel)
        try:
            src_stat = os.stat(src_path)
            dest_stat = os.stat(dest_path)
            if (src_stat.st_size == dest_stat.st_size
                    and src_stat.st_mtime_ns == dest_stat.st_mtime_ns):
                continue  # 変わっていない物は写し直さない。
        except OSError:
            pass
        os.makedirs(os.path.dirname(dest_path), exist_ok=True)
        shutil.copy2(src_path, dest_path)  # mtime を保つ。

# リポジトリから消えたファイルを反映する（preserve は消さない）。
for root, dirs, files in os.walk(dest, topdown=False):
    rel_root = os.path.relpath(root, dest)
    in_preserve = (rel_root != '.'
                   and rel_root.split(os.sep)[0] in preserve)
    if not in_preserve:
        for filename in files:
            rel = (filename if rel_root == '.'
                   else os.path.join(rel_root, filename))
            if rel not in src_files:
                os.remove(os.path.join(root, filename))
    for dirname in dirs:
        if rel_root == '.' and dirname in preserve:
            continue
        try:
            os.rmdir(os.path.join(root, dirname))
        except OSError:
            pass
PY
}

for d in src scripts sim_viewer; do
    [ -d "$SRC_ROOT/$d" ] || fail "$SRC_ROOT/$d がありません（マウントを確認してください）"
    mkdir -p "$WS/$d"
done
# 像に入っている外部パッケージ（sllidar_ros2・2d_lidar_person_detection）は
# リポジトリの src に無いため、同期の削除対象から外す。
sync_tree "$SRC_ROOT/src" "$WS/src" "sllidar_ros2,2d_lidar_person_detection"
sync_tree "$SRC_ROOT/scripts" "$WS/scripts" ""
sync_tree "$SRC_ROOT/sim_viewer" "$WS/sim_viewer" ""
mkdir -p "$WS/web_ui/dist"
if [ -d "$SRC_ROOT/web_ui/dist" ]; then
    sync_tree "$SRC_ROOT/web_ui/dist" "$WS/web_ui/dist" ""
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
# コンテナ内はブリッジ公開を受けるため 0.0.0.0 で待ち、公開範囲は
# manual_sim.sh の -p（--lan のときだけ 0.0.0.0）が決める。--lan は
# Origin 検査と config.json の lan にだけ効く（--bind では緩めない）。
SERVER_ARGS=(--scene-dir "$PREP_DIR" --web-dir "$WS/sim_viewer/web"
             --webui-dist "$WS/web_ui/dist" --bind 0.0.0.0)
if [ "${MANUAL_SIM_LAN:-0}" = "1" ]; then
    SERVER_ARGS+=(--lan)
fi
SERVER_ARGS+=(--commit "${MANUAL_SIM_COMMIT:-}"
              --log-name "${MANUAL_SIM_LOG_NAME:-}")
if [ "${MANUAL_SIM_DEFAULT_SCENE:-0}" = "1" ]; then
    SERVER_ARGS+=(--default-scene)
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
    trap - INT TERM HUP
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
    exit 130
}
trap cleanup INT TERM HUP

# どちらか先に落ちたらもう一方も止める（固まった画面を出し続けない）。
while kill -0 "$LAUNCH_PID" 2>/dev/null && kill -0 "$SERVER_PID" 2>/dev/null; do
    sleep 1
done

if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    wait "$SERVER_PID" 2>/dev/null
    SERVER_STATUS=$?
    echo "ビューアサーバが先に落ちたので launch を止めます（終了コード $SERVER_STATUS）" >&2
    kill -INT "$LAUNCH_PID" 2>/dev/null
    for _ in 1 2 3 4 5 6 7 8 9 10; do
        kill -0 "$LAUNCH_PID" 2>/dev/null || break
        sleep 1
    done
    kill -TERM "$LAUNCH_PID" 2>/dev/null
    wait "$LAUNCH_PID" 2>/dev/null
    if [ "$SERVER_STATUS" -eq 0 ]; then
        SERVER_STATUS=1
    fi
    exit "$SERVER_STATUS"
fi

wait "$LAUNCH_PID"
STATUS=$?
kill -TERM "$SERVER_PID" 2>/dev/null
wait "$SERVER_PID" 2>/dev/null
exit "$STATUS"
