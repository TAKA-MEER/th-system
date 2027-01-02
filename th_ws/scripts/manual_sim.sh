#!/usr/bin/env bash
# manual_sim.sh — 人が操作するシミュレーション（manual sim）の起動口。
#
#   th_ws/scripts/manual_sim.sh [--scene DIR] [--lan] [--image NAME]
#                               [--no-webui-build] [--dry-run] [--open]
#                               [--depth-camera off|on|avoid]
#
# --scene DIR は world.world と scene.json（robot.pose = [x, y, yaw]）と
# 任意の scene.glb を持つフォルダ。--scene default で panel_room を強制する。
# 無ければ環境変数 TH_SIM_SCENE_DIR、それも無ければ本体リポジトリの隣の
# fk-simulation の既定シーン（あれば）、最後に panel_room（機体 -4,-3,0）。
# コンテナ th_manual_sim（ROS_DOMAIN_ID=81）の中で launch とビューアを
# 起こす。詳しい使い方は docs/simulation.md「人が操作するシミュレーション」。
# --open は画面の準備ができた行（開く:）を見てブラウザを 1 回だけ開く。
# --depth-camera は最初から付ける深度カメラの選択（off/on/avoid・§7.1）。
# 画面からも後で切り替えられる（起動し直しになる）。

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd -P)"
TH_WS_DIR="$(dirname "$SCRIPT_DIR")"
REPO_ROOT="$(dirname "$TH_WS_DIR")"

SCENE_ARG=""
LAN=0
IMAGE="th-manual-sim:latest"
NO_WEBUI_BUILD=0
DRY_RUN=0
OPEN=0
RESET_DATA=0
WEBUI_DOCKER=0
DEPTH_MODE="off"
ORIGINAL_ARGS=("$@")

usage() {
    cat <<'EOF'
使い方: manual_sim.sh [--scene DIR] [--lan] [--image NAME] [--no-webui-build] [--dry-run] [--open] [--reset-data] [--webui-docker] [--depth-camera off|on|avoid]

  --scene DIR        シーンのフォルダ（world.world / scene.json / 任意で scene.glb）
                     default で既定の panel_room を強制する
  --lan              ビューアと WebUI を LAN にも出す（既定は localhost だけ）
  --image NAME       像の名前（既定 th-manual-sim:latest。無ければ Dockerfile から作る）
  --no-webui-build   WebUI の dist を作らない（Windows では cmd 側で作る）
  --dry-run          起動せず、実行するコマンドを表示するだけ
  --open             画面の準備ができたらブラウザを 1 回だけ開く
  --reset-data       起動の前にデータのボリューム th_manual_sim_data を消す
  --webui-docker     WebUI の dist を node のコンテナで作る
  --depth-camera VAL 最初から付ける深度カメラ（off/on/avoid。既定 off）
EOF
}

err() { echo "エラー: $1" >&2; }

while [ $# -gt 0 ]; do
    case "$1" in
        --scene)
            [ $# -ge 2 ] || { err "--scene の値がありません"; exit 2; }
            SCENE_ARG="$2"; shift 2 ;;
        --scene=*) SCENE_ARG="${1#--scene=}"; shift ;;
        --image)
            [ $# -ge 2 ] || { err "--image の値がありません"; exit 2; }
            IMAGE="$2"; shift 2 ;;
        --image=*) IMAGE="${1#--image=}"; shift ;;
        --lan) LAN=1; shift ;;
        --no-webui-build) NO_WEBUI_BUILD=1; shift ;;
        --dry-run) DRY_RUN=1; shift ;;
        --open) OPEN=1; shift ;;
        --reset-data) RESET_DATA=1; shift ;;
        --webui-docker) WEBUI_DOCKER=1; shift ;;
        --depth-camera)
            [ $# -ge 2 ] || { err "--depth-camera の値がありません"; exit 2; }
            DEPTH_MODE="$2"; shift 2 ;;
        --depth-camera=*) DEPTH_MODE="${1#--depth-camera=}"; shift ;;
        -h|--help) usage; exit 0 ;;
        *) err "知らない引数です: $1"; usage >&2; exit 2 ;;
    esac
done

[ -n "$IMAGE" ] || { err "--image が空です"; exit 2; }
case "$DEPTH_MODE" in
    off|on|avoid) ;;
    *) err "--depth-camera の値が不正です（off/on/avoid のいずれか）: $DEPTH_MODE"; exit 2 ;;
esac
# 深度カメラが使えるか（Xvfb のある像か・§7.4）。実走のときに確かめて決める。
DEPTH_AVAILABLE=1

# ── シーンの解決 ───────────────────────────────────────────────
STAGING_DIR=""
OUT_DIR=""
LOG_FILE=""
OUT_FILE=""
TMP_OUT=""
WATCH_PID=""
WATCH_FLAG=""
cleanup() {
    if [ -n "$STAGING_DIR" ] && [ -d "$STAGING_DIR" ]; then
        rm -rf "$STAGING_DIR"
    fi
    if [ -n "$OUT_DIR" ] && [ -d "$OUT_DIR" ]; then
        rm -rf "$OUT_DIR"
    fi
}
finish() {
    if [ -n "$WATCH_FLAG" ]; then
        : > "$WATCH_FLAG" 2>/dev/null || true
    fi
    if [ -n "$WATCH_PID" ]; then
        wait "$WATCH_PID" 2>/dev/null || true
        WATCH_PID=""
    fi
    cleanup
    if [ -n "$WATCH_FLAG" ]; then
        rm -f "$WATCH_FLAG" 2>/dev/null || true
    fi
    if [ -n "$TMP_OUT" ]; then
        rm -f "$TMP_OUT" 2>/dev/null || true
    fi
    if [ -n "$LOG_FILE" ]; then
        shown="$LOG_FILE"
        if grep -qi microsoft /proc/version 2>/dev/null \
                && command -v wslpath >/dev/null 2>&1; then
            shown="$(wslpath -w "$LOG_FILE" 2>/dev/null || echo "$LOG_FILE")"
        fi
        echo "ログ: $shown"
    fi
}
trap finish EXIT

FORCE_PANEL=0
FK_SCENE_DIR=""
if [ "$SCENE_ARG" = "default" ]; then
    FORCE_PANEL=1
    SCENE_DIR=""
elif [ -n "$SCENE_ARG" ]; then
    SCENE_DIR="$SCENE_ARG"
elif [ -n "${TH_SIM_SCENE_DIR:-}" ]; then
    SCENE_DIR="$TH_SIM_SCENE_DIR"
else
    SCENE_DIR=""
    # 既定の現場シーン: 本体リポジトリの隣の fk-simulation 配下にあれば使う
    # （フォルダの存在だけ確かめ、中身はここでは読まない）。
    GIT_COMMON_DIR="$(git -C "$REPO_ROOT" rev-parse \
        --path-format=absolute --git-common-dir 2>/dev/null || true)"
    if [ -n "$GIT_COMMON_DIR" ]; then
        MAIN_REPO_ROOT="$(dirname "$GIT_COMMON_DIR")"
        REPO_PARENT="$(dirname "$MAIN_REPO_ROOT")"
        FK_CANDIDATE="$REPO_PARENT/fk-simulation/scenes/site/out/site"
        if [ -d "$FK_CANDIDATE" ]; then
            FK_SCENE_DIR="$FK_CANDIDATE"
            SCENE_DIR="$FK_CANDIDATE"
        fi
    fi
fi
if [ -n "$FK_SCENE_DIR" ]; then
    echo "シーン: $FK_SCENE_DIR（既定の現場シーン）"
fi

DEFAULT_SCENE=0
if [ -z "$SCENE_DIR" ]; then
    DEFAULT_SCENE=1
    # th の既定シーン（panel_room_no_actor.world、機体 -4,-3,0）を一時フォルダへ寄せる。
    DEFAULT_WORLD="$TH_WS_DIR/src/th_bringup/worlds/panel_room_no_actor.world"
    [ -f "$DEFAULT_WORLD" ] || { err "既定のワールドが見つかりません: $DEFAULT_WORLD"; exit 1; }
    STAGING_DIR="$(mktemp -d "${TMPDIR:-/tmp}/manual_sim_scene.XXXXXXXX")" \
        || { err "一時フォルダを作れません"; exit 1; }
    cp "$DEFAULT_WORLD" "$STAGING_DIR/world.world"
    printf '{"robot": {"pose": [-4, -3, 0]}}\n' > "$STAGING_DIR/scene.json"
    SCENE_DIR="$STAGING_DIR"
else
    case "$SCENE_DIR" in
        /*|[A-Za-z]:/*) ;;
        *) SCENE_DIR="$(pwd -P)/$SCENE_DIR" ;;
    esac
    [ -d "$SCENE_DIR" ] || { err "シーンのフォルダがありません: $SCENE_DIR"; exit 1; }
    [ -f "$SCENE_DIR/world.world" ] \
        || { err "シーンに world.world がありません: $SCENE_DIR"; exit 1; }
    [ -f "$SCENE_DIR/scene.json" ] \
        || { err "シーンに scene.json がありません: $SCENE_DIR"; exit 1; }
fi

# robot.pose（[x, y, yaw]）を取り出す。
extract_robot_pose() {
    "$PYBIN" - "$1" <<'PY'
import json
import sys

path = sys.argv[1]
try:
    with open(path, encoding='utf-8') as f:
        data = json.load(f)
    pose = data['robot']['pose']
    values = [float(v) for v in pose[:3]]
    if len(values) != 3:
        raise ValueError('pose が3数ではありません')
except Exception as e:
    print(f'scene.json の robot.pose が読めません ({path}): {e}', file=sys.stderr)
    sys.exit(1)
print(' '.join(repr(v) for v in values))
PY
}

# scene.json を読む実物の Python（Windows の python3 スタブを避ける）。
PYBIN=""
for _py in python3 python; do
    if command -v "$_py" >/dev/null 2>&1 && "$_py" -c "import json" >/dev/null 2>&1; then
        PYBIN="$_py"
        break
    fi
done
if [ -z "$PYBIN" ]; then
    err "scene.json を読む python3 が見つかりません"
    exit 1
fi
ROBOT_POSE="$(extract_robot_pose "$SCENE_DIR/scene.json")" \
    || { err "scene.json の robot.pose を直してください: $SCENE_DIR/scene.json"; exit 1; }
# shellcheck disable=SC2086
set -- $ROBOT_POSE
ROBOT_X="${1:-0}"; ROBOT_Y="${2:-0}"; ROBOT_YAW="${3:-0}"

# ── 起動前の点検 ───────────────────────────────────────────────
# コンテナ th_manual_sim が起動中かどうかをポートより先に見る。
# ポートは接続ではなく bind で見る。接続による確認は WSL の
# mirrored ネットワークでは空きポートでも拒否されず長く待たされるため。
# Windows では SO_REUSEADDR だと塞がっていても bind が通ってしまうため、
# 排他オプション（SO_EXCLUSIVEADDRUSE）を使う。
# bind できないときは、Windows 側に残った TIME_WAIT の可能性があるため
# 最大150秒（5秒おきに）待つ。ただし 127.0.0.1 へ接続できたら本当に
# 使用中なので待たずに止まる。
# 点検ポートと待ち時間は環境変数で差し替えられる（試験用）:
#   TH_MANUAL_SIM_PORTS / TH_MANUAL_SIM_PORT_WAIT_SEC /
#   TH_MANUAL_SIM_PORT_WAIT_INTERVAL_SEC（既定 9090 5173 8090 8091 / 150 / 5）
if [ "$DRY_RUN" -eq 0 ]; then
    if command -v docker >/dev/null 2>&1; then
        if [ -n "$(docker ps -q -f name='^/th_manual_sim$' 2>/dev/null)" ]; then
            err "コンテナ th_manual_sim はすでに起動中です（ポートの占有と同じです）。先に止めてください"
            exit 1
        fi
    else
        err "docker が見つかりません"
        exit 1
    fi
    BIND_HOST="127.0.0.1"
    [ "$LAN" -eq 1 ] && BIND_HOST="0.0.0.0"
    OCCUPIED_PORT="$("$PYBIN" - "$BIND_HOST" <<'PY'
import os
import socket
import sys
import time

host = sys.argv[1]
try:
    ports = [int(v) for v in os.environ.get(
        'TH_MANUAL_SIM_PORTS', '9090 5173 8090 8091').split()]
    if not ports:
        ports = [9090, 5173, 8090, 8091]
except ValueError:
    ports = [9090, 5173, 8090, 8091]
try:
    wait_total = float(os.environ.get('TH_MANUAL_SIM_PORT_WAIT_SEC', '150'))
except ValueError:
    wait_total = 150.0
try:
    interval = float(os.environ.get(
        'TH_MANUAL_SIM_PORT_WAIT_INTERVAL_SEC', '5'))
except ValueError:
    interval = 5.0


def try_bind(port):
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        if os.name == 'nt':
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        else:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind((host, port))
        return True
    except OSError:
        return False
    finally:
        sock.close()


def connectable(port):
    try:
        conn = socket.create_connection(('127.0.0.1', port), timeout=1)
        conn.close()
        return True
    except OSError:
        return False


for port in ports:
    if try_bind(port):
        continue
    if connectable(port):
        print(port)
        sys.exit(1)
    print(f'前回の接続の後片付けを待っています（ポート {port}）',
          file=sys.stderr, flush=True)
    deadline = time.monotonic() + wait_total
    bound = False
    while time.monotonic() < deadline:
        time.sleep(min(interval, max(0.0, deadline - time.monotonic())))
        if try_bind(port):
            bound = True
            break
        if connectable(port):
            print(port)
            sys.exit(1)
    if not bound and try_bind(port):
        bound = True
    if not bound:
        print(port)
        sys.exit(1)
PY
)" || {
        err "ポート ${OCCUPIED_PORT:-?} はすでに使われています（別の manual sim か WebUI が起動中かもしれません）。先に止めてから起動してください"
        exit 1
    }
fi

# ── WebUI の dist（無ければ作る）──────────────────────────────
DIST_DIR="$TH_WS_DIR/web_ui/dist"
DIST_INDEX="$DIST_DIR/index.html"
needs_build=0
if [ ! -f "$DIST_INDEX" ]; then
    needs_build=1
elif [ -n "$(find "$TH_WS_DIR/web_ui/src" -type f -newer "$DIST_INDEX" -print -quit 2>/dev/null)" ]; then
    needs_build=1
elif [ -f "$TH_WS_DIR/web_ui/package-lock.json" ] \
        && [ "$TH_WS_DIR/web_ui/package-lock.json" -nt "$DIST_INDEX" ]; then
    needs_build=1
fi
# node_modules が無いか、package-lock.json より古ければ npm ci が要る。
needs_ci=0
if [ ! -d "$TH_WS_DIR/web_ui/node_modules" ]; then
    needs_ci=1
elif [ -f "$TH_WS_DIR/web_ui/package-lock.json" ] \
        && [ "$TH_WS_DIR/web_ui/package-lock.json" -nt "$TH_WS_DIR/web_ui/node_modules" ]; then
    needs_ci=1
fi

print_cmd() {
    printf '+'
    printf ' %q' "$@"
    printf '\n'
}

# --webui-docker があるか、npm が無いときは node のコンテナで作る。
USE_DOCKER_BUILD=0
if [ "$WEBUI_DOCKER" -eq 1 ]; then
    USE_DOCKER_BUILD=1
elif ! command -v npm >/dev/null 2>&1; then
    USE_DOCKER_BUILD=1
fi

if [ "$needs_build" -eq 1 ] && [ "$NO_WEBUI_BUILD" -eq 0 ]; then
    if [ "$DRY_RUN" -eq 1 ]; then
        if [ "$USE_DOCKER_BUILD" -eq 1 ]; then
            echo "+ docker run --rm -v \"$TH_WS_DIR/web_ui:/src:ro\" -v <一時フォルダ>:/out node:20-bookworm-slim bash -c '(写して npm ci && npm run build)'  # WebUI の dist をコンテナで作る"
        else
            if [ "$needs_ci" -eq 1 ]; then
                echo "+ (cd \"$TH_WS_DIR/web_ui\" && npm ci)  # node_modules を用意する"
            fi
            echo "+ (cd \"$TH_WS_DIR/web_ui\" && npm run build)  # WebUI の dist を作る"
        fi
    elif [ "$USE_DOCKER_BUILD" -eq 1 ]; then
        echo "WebUI をコンテナ（node:20-bookworm-slim）で作ります…"
        OUT_DIR="$(mktemp -d "$TH_WS_DIR/web_ui/.dist.XXXXXXXX" 2>/dev/null || true)"
        if [ -z "$OUT_DIR" ]; then
            err "WebUI の一時フォルダを作れません"
            exit 1
        fi
        # 読み取り専用の写しから /work へ写し（node_modules・dist は写さない）、
        # ビルドできたときだけ /out へ出す。失敗したら前の dist を残す。
        if ! docker run --rm \
                -e HOST_UID="$(id -u)" -e HOST_GID="$(id -g)" \
                -v "$TH_WS_DIR/web_ui:/src:ro" \
                -v "$OUT_DIR:/out" \
                node:20-bookworm-slim \
                bash -c '
                    set -e
                    mkdir -p /work
                    cd /src
                    tar --exclude=./node_modules --exclude=./dist -cf - . \
                        | (cd /work && tar -xf -)
                    cd /work
                    npm ci
                    npm run build
                    cp -a /work/dist/. /out/
                    chown -R "$HOST_UID:$HOST_GID" /out
                '; then
            rm -rf "$OUT_DIR"
            OUT_DIR=""
            err "WebUI のビルドが失敗しました（前の dist を残します）"
            exit 1
        fi
        rm -rf "$DIST_DIR"
        mv "$OUT_DIR" "$DIST_DIR" \
            || { err "WebUI の dist を入れ替えられません"; exit 1; }
        OUT_DIR=""
        echo "WebUI の dist を作りました"
    else
        command -v npm >/dev/null 2>&1 \
            || { err "npm が見つかりません（WebUI をビルドできません）"; exit 1; }
        if [ "$needs_ci" -eq 1 ]; then
            echo "依存関係を入れ直します（npm ci）…"
            (cd "$TH_WS_DIR/web_ui" && npm ci) \
                || { err "npm ci が失敗しました"; exit 1; }
        fi
        echo "WebUI をビルドします…"
        (cd "$TH_WS_DIR/web_ui" && npm run build) \
            || { err "WebUI のビルドが失敗しました"; exit 1; }
    fi
elif [ "$needs_build" -eq 1 ]; then
    echo "注意: WebUI の dist が無いか古いですが、--no-webui-build のため作りません" >&2
fi
if [ "$DRY_RUN" -eq 0 ] && [ ! -f "$DIST_INDEX" ]; then
    err "WebUI の dist がありません: $DIST_INDEX（--no-webui-build を外してビルドしてください）"
    exit 1
fi

# ── 像（無ければ Dockerfile から作る）──────────────────────────
DOCKERFILE="$TH_WS_DIR/Dockerfile"
if [ "$DRY_RUN" -eq 1 ]; then
    echo "+ docker build --network host -t $IMAGE - < $DOCKERFILE  # 像が無ければ作る"
elif ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
    echo "像 $IMAGE が無いため作ります（時間がかかります）…"
    docker build --network host -t "$IMAGE" - < "$DOCKERFILE" \
        || { err "像のビルドが失敗しました"; exit 1; }
fi

# ── データの初期化（--reset-data）──────────────────────────────
# WebUI と像の用意が済んだ後、コンテナを起動する直前に、名前付き
# ボリューム th_manual_sim_data を消す（地図・経路・配電盤の登録が
# 初期状態に戻る）。th_manual_sim_ws は消さない。ボリュームが無ければ
# 何もしない。
if [ "$RESET_DATA" -eq 1 ]; then
    if [ "$DRY_RUN" -eq 1 ]; then
        echo "+ docker volume rm th_manual_sim_data  # データのボリュームを消す"
    elif docker volume inspect th_manual_sim_data >/dev/null 2>&1; then
        docker volume rm th_manual_sim_data >/dev/null \
            || { err "データのボリューム th_manual_sim_data を消せません（使っているコンテナが無いか確認してください）"; exit 1; }
        echo "データのボリューム th_manual_sim_data を消しました"
    fi
fi

# ── 前のイメージへの Xvfb の補い（§7.4）────────────────────────
# 2026-12-25 より前に作った像には Xvfb が無く、深度カメラの描画ができない。
# 起動前に確かめ、無ければその像の上に xvfb・xauth だけを足す（全部は
# 作り直さない）。入れられなければカメラなしで起動し、画面の切り替えは
# 使えない（理由を出す）。--dry-run では像を確認せず、使える前提で表示する。
if [ "$DRY_RUN" -eq 0 ]; then
    if docker run --rm --entrypoint sh "$IMAGE" \
            -c 'command -v Xvfb >/dev/null 2>&1' >/dev/null 2>&1; then
        DEPTH_AVAILABLE=1
    else
        echo "像 $IMAGE に Xvfb が無いため、xvfb・xauth だけを足します…"
        XVFB_IMAGE="${IMAGE}-xvfb"
        if printf 'FROM %s\nRUN apt-get update && apt-get install -y --no-install-recommends xvfb xauth && rm -rf /var/lib/apt/lists/*\n' "$IMAGE" \
                | docker build --network host -t "$XVFB_IMAGE" - >/dev/null 2>&1; then
            IMAGE="$XVFB_IMAGE"
            DEPTH_AVAILABLE=1
        else
            echo "注意: Xvfb を入れられなかったため深度カメラなしで起動します（画面のカメラの選択は使えません）" >&2
            DEPTH_AVAILABLE=0
            DEPTH_MODE="off"
        fi
    fi
fi

# ── コンテナの起動 ─────────────────────────────────────────────
# 値の無い -e（COMMIT・LOG_NAME）は、ログを作ったあとに export した値が渡る。
# ネットワークは既定のブリッジでポートだけ公開する（--network host と
# SHM だけの DDS では slam_toolbox の再起動後に deserialize_map が
# 返らなくなり会場地図が開けなかった。実測。fix6-1）。
LAN_FLAG=0
[ "$LAN" -eq 1 ] && LAN_FLAG=1
PUBLISH_HOST="127.0.0.1"
[ "$LAN" -eq 1 ] && PUBLISH_HOST="0.0.0.0"
PORT_PUBLISH=()
for port in 9090 5173 8090 8091; do
    PORT_PUBLISH+=(-p "$PUBLISH_HOST:$port:$port")
done
DOCKER_RUN=(
    docker run --rm --name th_manual_sim --shm-size 1g
    "${PORT_PUBLISH[@]}"
    -e ROS_DOMAIN_ID=81
    -e GAZEBO_MODEL_DATABASE_URI=
    -e "MANUAL_SIM_LAN=$LAN_FLAG"
    -e "MANUAL_SIM_ROBOT_X=$ROBOT_X"
    -e "MANUAL_SIM_ROBOT_Y=$ROBOT_Y"
    -e "MANUAL_SIM_ROBOT_YAW=$ROBOT_YAW"
    -e "MANUAL_SIM_DEFAULT_SCENE=$DEFAULT_SCENE"
    -e "MANUAL_SIM_DEPTH_MODE=$DEPTH_MODE"
    -e "MANUAL_SIM_DEPTH_AVAILABLE=$DEPTH_AVAILABLE"
    -e MANUAL_SIM_COMMIT
    -e MANUAL_SIM_LOG_NAME
    -v "$TH_WS_DIR/src:/manual_src/src:ro"
    -v "$TH_WS_DIR/scripts:/manual_src/scripts:ro"
    -v "$TH_WS_DIR/sim_viewer:/manual_src/sim_viewer:ro"
    -v "$DIST_DIR:/manual_src/web_ui/dist:ro"
    -v "$SCENE_DIR:/scene:ro"
    -v th_manual_sim_ws:/root/th_ws
    -v th_manual_sim_data:/root/th_data
    "$IMAGE"
    bash /manual_src/sim_viewer/container_entry.sh
)

if [ "$DRY_RUN" -eq 1 ]; then
    print_cmd "${DOCKER_RUN[@]}"
    exit 0
fi

# ── ログと画面出力 ─────────────────────────────────────────────
# 実走のたびにログを作り、画面と同じ内容を書く。docker の出力は
# ログ（作れなければ一時ファイル）へ書き、監視プロセスが画面へ流す。
# ログの置き場が作れなくても起動する（注意を出すだけ）。
# 監視は --open のとき、出力に「開く: <URL>」が現れたら一度だけ
# ブラウザを開く（接続で空きを確かめない。mirrored の WSL では
# 空きポートへの接続が長く待たされるため）。
LOG_DIR="${TH_SIM_LOG_DIR:-$TH_WS_DIR/sim_logs}"
LOG_STAMP="$(date '+%Y%m%d-%H%M%S')"
if mkdir -p "$LOG_DIR" 2>/dev/null; then
    candidate="$LOG_DIR/$LOG_STAMP.log"
    if : >> "$candidate" 2>/dev/null; then
        LOG_FILE="$candidate"
    fi
fi
if [ -n "$LOG_FILE" ]; then
    OUT_FILE="$LOG_FILE"
else
    echo "注意: ログの置き場を作れません: $LOG_DIR" >&2
    TMP_OUT="$(mktemp "${TMPDIR:-/tmp}/manual_sim_out.XXXXXXXX" 2>/dev/null || true)"
    OUT_FILE="$TMP_OUT"
fi

COMMIT="$(git -c safe.directory='*' -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null || true)"
[ -n "$COMMIT" ] || COMMIT="不明"
# 画面の「バグ報告」に書き込む（container_entry.sh → sim_view_server.py）。
export MANUAL_SIM_COMMIT="$COMMIT"
export MANUAL_SIM_LOG_NAME="${LOG_FILE##*/}"

if [ -n "$OUT_FILE" ]; then
    {
        echo "日時: $(date '+%Y-%m-%d %H:%M:%S')"
        echo "コミット: $COMMIT"
        echo "引数: ${ORIGINAL_ARGS[*]}"
        echo "---"
    } >> "$OUT_FILE"
    WATCH_FLAG="${TMPDIR:-/tmp}/manual_sim_done.$$.$RANDOM"
    "$PYBIN" - "$OUT_FILE" "$WATCH_FLAG" "$OPEN" <<'PY' &
import os
import re
import subprocess
import sys
import time

path, flag, open_flag = sys.argv[1], sys.argv[2], sys.argv[3] == '1'
pos = 0
opened = False


def emit(data):
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()


def open_browser(url):
    command = os.environ.get('TH_SIM_OPEN_CMD')
    if command:
        argv = [command, url]
    else:
        try:
            with open('/proc/version', encoding='utf-8', errors='replace') as f:
                version = f.read().lower()
        except OSError:
            version = ''
        if 'microsoft' in version:
            argv = ['powershell.exe', '-NoProfile', '-Command',
                    "Start-Process '%s'" % url.replace("'", "''")]
        else:
            argv = ['xdg-open', url]
    try:
        subprocess.Popen(argv, stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL)
    except OSError as e:
        print(f'ブラウザを開けませんでした: {url} ({e})',
              file=sys.stderr, flush=True)


def read_new():
    global pos
    try:
        with open(path, 'rb') as f:
            f.seek(pos)
            data = f.read()
            pos = f.tell()
    except OSError:
        return b''
    return data


def check_line(line):
    global opened
    if not open_flag or opened:
        return
    match = re.search(r'開く:\s*(https?://\S+)',
                      line.decode('utf-8', errors='replace'))
    if match:
        opened = True
        open_browser(match.group(1))


def check_lines(buf):
    while True:
        idx = buf.find(b'\n')
        if idx < 0:
            return buf
        check_line(buf[:idx + 1])
        buf = buf[idx + 1:]


buf = b''
while True:
    chunk = read_new()
    if chunk:
        emit(chunk)
        buf = check_lines(buf + chunk)
    if os.path.exists(flag):
        chunk = read_new()
        if chunk:
            emit(chunk)
            buf += chunk
        buf = check_lines(buf)
        if buf:
            check_line(buf)
        break
    time.sleep(0.1)
PY
    WATCH_PID=$!
fi

if [ -n "$OUT_FILE" ]; then
    echo "起動します（Ctrl-C で止まります）…" >> "$OUT_FILE"
    "${DOCKER_RUN[@]}" >> "$OUT_FILE" 2>&1 &
else
    echo "起動します（Ctrl-C で止まります）…"
    "${DOCKER_RUN[@]}" &
fi
DOCKER_PID=$!

forward_stop() {
    trap - INT TERM HUP
    kill -INT "$DOCKER_PID" 2>/dev/null
    for _ in 1 2 3 4 5 6 7 8 9 10; do
        kill -0 "$DOCKER_PID" 2>/dev/null || break
        sleep 1
    done
    kill -TERM "$DOCKER_PID" 2>/dev/null
    wait "$DOCKER_PID" 2>/dev/null
    # まだ残っていればコンテナを止める（端末の窓を閉じたときの SIGHUP を含む）。
    if command -v docker >/dev/null 2>&1 \
            && [ -n "$(docker ps -q -f name='^/th_manual_sim$' 2>/dev/null)" ]; then
        docker stop th_manual_sim >/dev/null 2>&1 || true
    fi
    exit 130
}
trap forward_stop INT TERM HUP

wait "$DOCKER_PID"
STATUS=$?
trap - INT TERM HUP
exit "$STATUS"
