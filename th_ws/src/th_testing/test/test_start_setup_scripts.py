"""test_start_setup_scripts.py — start.sh / setup.sh の試験（ホスト専用）。

本物の実機・本物の th_robot コンテナに触れずに、本番の経路を縛る。
docker・ping・ssh・npx・npm・nmcli を偽物のコマンド（PATH の先頭に置いた
スクリプト）に差し替え、呼ばれた引数を記録させて検証する。ROS 不要。

ホスト専用のため CMakeLists.txt の ament_add_pytest_test には登録しない。
Docker の colcon test ではコンテナに th_ws/start.sh・setup.sh・web_ui/ が
マウントされず git も無いので、登録すると必ず落ちる。実行はホストで:
python3 -m pytest -p no:anyio src/th_testing/test/test_start_setup_scripts.py

対象: th_ws/start.sh（新設）、th_ws/setup.sh（改修）。
ブリーフ .briefs/brief-startsh.md §3 の必須項目 1〜8 に対応する。
1b-6 で 5 件追加し 26 件（§9: control_attempt の受け渡しと運用終了の印）。
"""
import os
import signal
import shutil
import stat
import subprocess
import time

import pytest

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", ".."))
TH_WS = os.path.join(REPO, "th_ws")
START_SH = os.path.join(TH_WS, "start.sh")
SETUP_SH = os.path.join(TH_WS, "setup.sh")
RPI_WIRED_SH = os.path.join(TH_WS, "scripts", "rpi_setup_wired_br0.sh")
RPI_WIRED_REVERT_SH = os.path.join(TH_WS, "scripts", "rpi_wired_br0_revert.sh")
RPI_DISPATCHER = os.path.join(TH_WS, "scripts", "rpi_nm_dispatcher_br0_fallback")
WEB_UI = os.path.join(TH_WS, "web_ui")


# ── 偽コマンド群 ────────────────────────────────────────────

FAKE_DOCKER = """#!/usr/bin/env bash
# 偽 docker。呼ばれた引数を $FAKE_LOG に残すだけ。
echo "docker $*" >> "$FAKE_LOG"
if [ "${1:-}" = "inspect" ]; then
    if [ "${FAKE_CONTAINER:-present}" = "missing" ]; then exit 1; fi
    case "$*" in
        *"-f"*)
            if [ "${FAKE_CONTAINER:-present}" = "stopped" ]; then echo "false"; else echo "true"; fi
            ;;
    esac
    exit 0
fi
if [ "${1:-}" = "exec" ]; then
    shift
    # $1 = コンテナ名
    shift
    if [ "${1:-}" = "ps" ]; then
        n=0
        if [ -f "$FAKE_PS_COUNT" ]; then n=$(cat "$FAKE_PS_COUNT"); fi
        n=$((n + 1)); echo "$n" > "$FAKE_PS_COUNT"
        if [ -n "${FAKE_PS_UNTIL_KILL:-}" ]; then
            # 他で動いている bringup のふり。kill -INT を受けたら消える。
            if [ -f "$FAKE_KILL_MARK" ]; then echo "PID COMMAND"; else printf '%s\\n' "$FAKE_PS_UNTIL_KILL"; fi
        elif [ -n "${FAKE_PS_ALWAYS:-}" ]; then
            printf '%s\\n' "$FAKE_PS_ALWAYS"
        elif [ -n "${FAKE_PS_LATER:-}" ] && [ "$n" -ge 2 ]; then
            if [ -f "$FAKE_KILL_MARK" ]; then
                k=$(cat "$FAKE_KILL_MARK"); l=${FAKE_PS_LINGER:-0}
                if [ $((n - k)) -le "$l" ]; then
                    printf '%s\\n' "$FAKE_PS_LATER"
                else
                    echo "PID COMMAND"
                fi
            else
                printf '%s\\n' "$FAKE_PS_LATER"
            fi
        else
            echo "PID COMMAND"
        fi
        exit 0
    fi
    case "$*" in
        *"kill -INT"*) cat "$FAKE_PS_COUNT" 2>/dev/null > "$FAKE_KILL_MARK"; exit 0 ;;
    esac
    case "$*" in
        *"ros2 launch"*)
            if [ "${FAKE_LAUNCH_MODE:-exit}" = "block" ]; then sleep 300; exit 0; fi
            # 1b-6 SG-B6: /shutdown/execute のふり（印ファイルを置いてから死ぬ）。
            if [ -n "${FAKE_LAUNCH_MARKER:-}" ]; then touch "$FAKE_LAUNCH_MARKER"; fi
            exit "${FAKE_LAUNCH_RC:-1}"
            ;;
    esac
    exit 0
fi
exit 0
"""

FAKE_SIMPLE = """#!/usr/bin/env bash
# 偽コマンド雛形。$FAKE_NAME で呼ばれた引数を記録し、$FAKE_RC で終了する。
echo "$FAKE_NAME $*" >> "$FAKE_LOG"
if [ "${FAKE_BLOCK:-0}" = "1" ]; then sleep 300; fi
exit "${FAKE_RC:-0}"
"""

FAKE_NPX = """#!/usr/bin/env bash
echo "npx $*" >> "$FAKE_LOG"
echo "$$" > "$FAKE_NPX_PID"
if [ "${FAKE_NPX_MODE:-block}" = "block" ]; then sleep 300; fi
exit "${FAKE_NPX_RC:-0}"
"""


# 偽 ss。FAKE_SS_PORT のポートだけ、FAKE_SS_PID が生きている間「使用中」と答える。
FAKE_SS = """#!/usr/bin/env bash
port="${*: -1}"; port="${port##*:}"
if [ "$port" = "${FAKE_SS_PORT:-}" ] && kill -0 "${FAKE_SS_PID:-0}" 2>/dev/null; then
    echo "LISTEN 0 511 0.0.0.0:$port 0.0.0.0:* users:((\\"node\\",pid=$FAKE_SS_PID,fd=20))"
fi
exit 0
"""


def _write(path, content):
    with open(path, "w", encoding="utf-8") as f:
        f.write(content)
    os.chmod(path, os.stat(path).st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


@pytest.fixture()
def fakebin(tmp_path):
    """偽コマンド群を置いたディレクトリ。env と一緒に使う。

    戻り値: (fakebin のパス, env 更新用の dict を作る関数)
    """
    bin_dir = tmp_path / "fakebin"
    bin_dir.mkdir()
    _write(str(bin_dir / "docker"), FAKE_DOCKER)
    for name in ("ping", "ssh", "npm", "nmcli"):
        _write(str(bin_dir / name), FAKE_SIMPLE.replace("$FAKE_NAME", name))
    _write(str(bin_dir / "npx"), FAKE_NPX)
    _write(str(bin_dir / "ss"), FAKE_SS)

    log = tmp_path / "calls.log"
    log.write_text("", encoding="utf-8")
    (tmp_path / "pscount").write_text("0", encoding="utf-8")

    def make_env(**overrides):
        env = dict(os.environ)
        env["PATH"] = str(bin_dir) + os.pathsep + env.get("PATH", "")
        env["FAKE_LOG"] = str(log)
        env["FAKE_PS_COUNT"] = str(tmp_path / "pscount")
        env["FAKE_KILL_MARK"] = str(tmp_path / "killmark")
        env["FAKE_NPX_PID"] = str(tmp_path / "npx.pid")
        env["STARTSH_RESTART_WAIT"] = "0"
        env["STARTSH_WEBUI_WAIT"] = "0"
        env.update({k: str(v) for k, v in overrides.items()})
        return env

    return bin_dir, make_env, log


@pytest.fixture()
def with_dist():
    """web_ui/dist/ を一時的に作る（start.sh の存在確認を通すため）。"""
    dist = os.path.join(WEB_UI, "dist")
    created = not os.path.isdir(dist)
    if created:
        os.makedirs(dist)
        with open(os.path.join(dist, ".startsh-test-keep"), "w", encoding="utf-8") as f:
            f.write("test fixture\n")
    yield dist
    if created:
        shutil.rmtree(dist, ignore_errors=True)


def _calls(log):
    with open(str(log), encoding="utf-8") as f:
        return [line.rstrip("\n") for line in f if line.strip()]


def _launch_execs(calls):
    return [c for c in calls if "ros2 launch" in c]


# ── 1. 既定の引数・追加・上書き ─────────────────────────────
#
# bringup は自分から正常終了しないため、FAKE_LAUNCH_RC=0 でも上限まで
# 立て直して非0で止まる（差し戻し A）。引数の検証は 1 回目の呼び出しで行う。

def test_default_launch_args(fakebin, with_dist):
    _, make_env, log = fakebin
    env = make_env(FAKE_LAUNCH_MODE="exit", FAKE_LAUNCH_RC="0",
                   STARTSH_RESTART_MAX="1")
    r = subprocess.run(["bash", START_SH], capture_output=True, text=True,
                       env=env, timeout=60)
    assert r.returncode != 0  # 上限（1 回）に達して止まる
    execs = _launch_execs(_calls(log))
    assert len(execs) == 1
    for want in ("lidar_source:=network", "use_stub:=false",
                 "enable_route_slam:=true", "stage:=4"):
        assert want in execs[0], execs[0]


def test_extra_launch_arg_appended(fakebin, with_dist):
    _, make_env, log = fakebin
    env = make_env(FAKE_LAUNCH_MODE="exit", FAKE_LAUNCH_RC="0",
                   STARTSH_RESTART_MAX="1")
    r = subprocess.run(["bash", START_SH, "stage:=1", "perception_start_delay:=3.0"],
                       capture_output=True, text=True, env=env, timeout=60)
    assert r.returncode != 0  # 上限（1 回）に達して止まる
    execs = _launch_execs(_calls(log))
    assert len(execs) == 1
    # 同じキーは渡した方が優先（既定の stage:=4 は消える）。別のキーは足される。
    assert "stage:=1" in execs[0]
    assert "stage:=4" not in execs[0]
    assert "perception_start_delay:=3.0" in execs[0]
    assert "lidar_source:=network" in execs[0]


def test_launch_arg_override_wins(fakebin, with_dist):
    _, make_env, log = fakebin
    env = make_env(FAKE_LAUNCH_MODE="exit", FAKE_LAUNCH_RC="0",
                   STARTSH_RESTART_MAX="1")
    r = subprocess.run(["bash", START_SH, "enable_route_slam:=false"],
                       capture_output=True, text=True, env=env, timeout=60)
    assert r.returncode != 0  # 上限（1 回）に達して止まる
    execs = _launch_execs(_calls(log))
    assert len(execs) == 1
    assert "enable_route_slam:=false" in execs[0]
    assert "enable_route_slam:=true" not in execs[0]


# ── 2. ping が届かないと何も触らずに止まる ──────────────────

def test_ping_failure_touches_nothing(fakebin, with_dist):
    _, make_env, log = fakebin
    env = make_env(FAKE_RC="1")  # 雛形コマンドは全部失敗。ping が最初に落ちる
    env["FAKE_LAUNCH_MODE"] = "exit"
    # ping だけ失敗させたいので、ssh 等は成功させる仕組みが要る。
    # 雛形は FAKE_RC を共有するため、ここでは ping の失敗＝先頭の関門で止まる
    # ことを見る。docker が呼ばれていないことが要点。
    r = subprocess.run(["bash", START_SH], capture_output=True, text=True,
                       env=env, timeout=60)
    assert r.returncode != 0
    calls = _calls(log)
    assert any(c.startswith("ping ") for c in calls)
    assert not any(c.startswith("docker ") for c in calls), calls
    assert "network.md" in (r.stdout + r.stderr)


# ── 3. 他で起動していたら、確認のうえ止めて引き継ぐ ──────────

OTHER_LAUNCH = "PID COMMAND\n1234 ros2 launch th_bringup bringup.launch.py lidar_source:=network"


def test_double_start_without_confirmation_stops_nothing(fakebin, with_dist):
    # 端末が無く --yes も無ければ確認できない → 何も起動せず何も止めない。
    _, make_env, log = fakebin
    env = make_env(FAKE_PS_ALWAYS=OTHER_LAUNCH)
    r = subprocess.run(["bash", START_SH], capture_output=True, text=True,
                       env=env, timeout=60, stdin=subprocess.DEVNULL)
    assert r.returncode != 0
    calls = _calls(log)
    assert not _launch_execs(calls), calls  # 起動しない
    assert not any("kill" in c for c in calls), calls  # 止めない
    assert "他で起動している" in (r.stdout + r.stderr)


def test_double_start_yes_stops_other_and_starts(fakebin, with_dist):
    # --yes: 他の bringup に INT を PID 指定で送り、止まったのを見届けて起動する。
    _, make_env, log = fakebin
    env = make_env(FAKE_PS_UNTIL_KILL=OTHER_LAUNCH, FAKE_LAUNCH_RC="0",
                   STARTSH_RESTART_MAX="1")
    r = subprocess.run(["bash", START_SH, "--yes"], capture_output=True, text=True,
                       env=env, timeout=60, stdin=subprocess.DEVNULL)
    calls = _calls(log)
    kills = [c for c in calls if "kill -INT 1234" in c]
    assert kills, calls  # PID 指定の INT
    assert not any("kill -KILL" in c or "kill -9" in c for c in calls), calls
    assert _launch_execs(calls), calls  # こちらで起動した
    assert calls.index(kills[0]) < calls.index(_launch_execs(calls)[0])
    assert "他で動いていたものが止まった" in (r.stdout + r.stderr)


def test_other_start_sh_is_terminated_via_pidfile(fakebin, with_dist, tmp_path):
    # pidfile に載った別の start.sh（cmdline に start.sh を含む）へ TERM を送る。
    _, make_env, log = fakebin
    other = tmp_path / "start.sh"  # cmdline に "start.sh" が出るダミー
    other.write_text("#!/usr/bin/env bash\ntrap 'exit 0' TERM\nwhile :; do sleep 1; done\n",
                     encoding="utf-8")
    # テストの子にすると終了後にゾンビで残り kill -0 が通ってしまう。親を切り離して起動する。
    out = subprocess.run(["bash", "-c", "bash '%s' >/dev/null 2>&1 </dev/null & echo $!" % other],
                         capture_output=True, text=True, check=True)
    pid = int(out.stdout.strip())
    pidfile = tmp_path / "start-sh.pid"
    pidfile.write_text(str(pid), encoding="utf-8")
    try:
        time.sleep(0.5)
        env = make_env(STARTSH_PIDFILE=pidfile, FAKE_LAUNCH_RC="0", STARTSH_RESTART_MAX="1")
        r = subprocess.run(["bash", START_SH, "--yes"], capture_output=True, text=True,
                           env=env, timeout=60, stdin=subprocess.DEVNULL)
        with pytest.raises(ProcessLookupError):
            os.kill(pid, 0)  # TERM で止まっている
        assert "別の start.sh" in (r.stdout + r.stderr)
        assert _launch_execs(_calls(log))
    finally:
        try:
            os.kill(pid, signal.SIGKILL)
        except ProcessLookupError:
            pass


# ── 4. 立て直しは上限どおり・上限で案内して止まる ────────────

def test_restart_until_limit(fakebin, with_dist):
    _, make_env, log = fakebin
    env = make_env(FAKE_LAUNCH_MODE="exit", FAKE_LAUNCH_RC="1",
                   STARTSH_RESTART_MAX="3")
    r = subprocess.run(["bash", START_SH], capture_output=True, text=True,
                       env=env, timeout=120)
    assert r.returncode != 0
    execs = _launch_execs(_calls(log))
    assert len(execs) == 3, execs  # 上限どおり（上限+1 ではない）
    out = r.stdout + r.stderr
    assert "再起動しています" in out
    assert "電源再投入" in out


def test_restart_even_on_zero_exit(fakebin, with_dist):
    # 差し戻し A: ros2 launch は SIGTERM での後始末で 0 を返しうる。
    # 操作者の停止でない限り、0 でも立て直す。
    _, make_env, log = fakebin
    env = make_env(FAKE_LAUNCH_MODE="exit", FAKE_LAUNCH_RC="0",
                   STARTSH_RESTART_MAX="3")
    r = subprocess.run(["bash", START_SH], capture_output=True, text=True,
                       env=env, timeout=120)
    assert r.returncode != 0
    execs = _launch_execs(_calls(log))
    assert len(execs) == 3, execs
    out = r.stdout + r.stderr
    assert "再起動しています" in out
    assert "電源再投入" in out


def test_sigint_before_first_launch_starts_nothing(fakebin, with_dist):
    # 差し戻し B（ループ先頭の確認）: 初回起動の前に止めたら、何も起動しない。
    # WebUI の生死確認の待ち時間中に INT を送る。
    _, make_env, log = fakebin
    env = make_env(FAKE_LAUNCH_MODE="exit", FAKE_LAUNCH_RC="1",
                   STARTSH_RESTART_MAX="3", STARTSH_WEBUI_WAIT="3")
    proc = subprocess.Popen(["bash", START_SH], stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, text=True, env=env,
                            start_new_session=True)
    try:
        deadline = time.time() + 20
        while time.time() < deadline:
            if any(c.startswith("npx ") for c in _calls(log)):
                break
            time.sleep(0.1)
        else:
            raise AssertionError("WebUI の配信が始まらなかった")
        time.sleep(0.5)  # WebUI の生死確認の待ち時間に入っているはず
        os.killpg(proc.pid, signal.SIGINT)
        out = proc.communicate(timeout=20)[0]
        assert proc.returncode == 0, out
    finally:
        if proc.poll() is None:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()
    assert not _launch_execs(_calls(log)), _calls(log)
    assert "bringup を起動します" not in out


def test_sigint_during_restart_wait_starts_only_once(fakebin, with_dist):
    # 差し戻し B: 立て直しの待ち時間中に Ctrl-C しても、もう一度起動しない。
    _, make_env, log = fakebin
    env = make_env(FAKE_LAUNCH_MODE="exit", FAKE_LAUNCH_RC="1",
                   STARTSH_RESTART_MAX="3", STARTSH_RESTART_WAIT="3")
    proc = subprocess.Popen(["bash", START_SH], stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, text=True, env=env,
                            start_new_session=True)
    try:
        deadline = time.time() + 20
        while time.time() < deadline:
            if any("ros2 launch" in c for c in _calls(log)):
                break
            time.sleep(0.1)
        else:
            raise AssertionError("launch が起動しなかった")
        time.sleep(0.5)  # 立て直しの待ち時間に入っているはず
        os.killpg(proc.pid, signal.SIGINT)
        out = proc.communicate(timeout=20)[0]
        assert proc.returncode == 0, out
    finally:
        if proc.poll() is None:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()
    # 待ち時間を過ぎても（3 秒＋余裕）2 回目の起動が無いこと
    time.sleep(4)
    execs = _launch_execs(_calls(log))
    assert len(execs) == 1, execs
    assert "再起動しています" not in out


def test_dist_missing_guides_to_build(fakebin):
    _, make_env, log = fakebin
    env = make_env()
    # with_dist を使わない＝本物の dist が無ければ案内が出る。
    # 環境に dist が実在する場合はスキップ（本番ビルド済みの環境）。
    if os.path.isdir(os.path.join(WEB_UI, "dist")):
        pytest.skip("web_ui/dist が実在するため")
    r = subprocess.run(["bash", START_SH], capture_output=True, text=True,
                       env=env, timeout=60)
    assert r.returncode != 0
    out = r.stdout + r.stderr
    assert "--build" in out or "setup.sh" in out
    assert not _launch_execs(_calls(log))


# ── 5. SIGINT は launch に INT を送り、WebUI も止める ────────

def test_webui_failure_stops_before_launch(fakebin, with_dist, tmp_path):
    # 差し戻し C: vite preview がすぐ死ぬ（ポート競合等）と、launch せず非0で止まる。
    _, make_env, log = fakebin
    webui_log = tmp_path / "webui.log"
    env = make_env(FAKE_NPX_MODE="once", FAKE_NPX_RC="1",
                   STARTSH_WEBUI_LOG=str(webui_log), STARTSH_WEBUI_WAIT="2")
    r = subprocess.run(["bash", START_SH], capture_output=True, text=True,
                       env=env, timeout=60)
    assert r.returncode != 0
    assert not _launch_execs(_calls(log)), _calls(log)  # bringup はまだ
    out = r.stdout + r.stderr
    assert "WebUI" in out
    assert str(webui_log) in out  # ログの置き場を案内する


def test_sigint_stops_launch_and_webui(fakebin, with_dist, tmp_path):
    _, make_env, log = fakebin
    env = make_env(FAKE_LAUNCH_MODE="block", FAKE_NPX_MODE="block",
                   FAKE_PS_LATER="PID COMMAND\n4242 ros2 launch th_bringup bringup.launch.py lidar_source:=network")
    proc = subprocess.Popen(["bash", START_SH], stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, text=True, env=env,
                            start_new_session=True)
    try:
        # launch の起動（偽 docker の block）が始まるまで待つ
        deadline = time.time() + 20
        while time.time() < deadline:
            if any("ros2 launch" in c for c in _calls(log)):
                break
            time.sleep(0.2)
        else:
            proc.kill()
            raise AssertionError("launch が起動しなかった:\n" + "\n".join(_calls(log)))
        # 端末の Ctrl-C と同じくグループ全体に INT を送る
        os.killpg(proc.pid, signal.SIGINT)
        out = proc.communicate(timeout=20)[0]
    finally:
        if proc.poll() is None:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()
    calls = _calls(log)
    assert any("kill -INT 4242" in c for c in calls), calls  # PID 指定で INT
    assert "再起動しています" not in out  # 操作者の停止なので立て直さない
    # WebUI（偽 npx の block）が止まっている
    npx_pid_file = tmp_path / "npx.pid"
    assert npx_pid_file.exists()
    npx_pid = int(npx_pid_file.read_text(encoding="utf-8").strip())
    with pytest.raises(OSError):
        os.kill(npx_pid, 0)


def _wait_for_launch_call(log, timeout=20):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if any("ros2 launch" in c for c in _calls(log)):
            return
        time.sleep(0.2)
    raise AssertionError("launch が起動しなかった:\n" + "\n".join(_calls(log)))


def test_sigint_waits_for_launch_exit(fakebin, with_dist):
    # 差し戻し D: INT 後、launch が消えるまで待ってから終わる（ps が複数回出る）。
    _, make_env, log = fakebin
    env = make_env(FAKE_LAUNCH_MODE="block", FAKE_NPX_MODE="block",
                   FAKE_PS_LATER="PID COMMAND\n4242 ros2 launch th_bringup bringup.launch.py lidar_source:=network",
                   FAKE_PS_LINGER="2")
    proc = subprocess.Popen(["bash", START_SH], stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, text=True, env=env,
                            start_new_session=True)
    try:
        _wait_for_launch_call(log)
        os.killpg(proc.pid, signal.SIGINT)
        out = proc.communicate(timeout=30)[0]
        assert proc.returncode == 0, out
    finally:
        if proc.poll() is None:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()
    ps_calls = [c for c in _calls(log) if "ps -eo pid,args" in c]
    assert len(ps_calls) >= 4, _calls(log)  # 確認＋INT 時の特定＋見届けの再確認
    assert "bringup が止まった" in out


def test_sigint_warns_when_launch_lingers(fakebin, with_dist):
    # 差し戻し D: 上限（STARTSH_STOP_WAIT）を過ぎても止まらなければ警告して
    # 終わる。強制終了はしない。
    _, make_env, log = fakebin
    env = make_env(FAKE_LAUNCH_MODE="block", FAKE_NPX_MODE="block",
                   FAKE_PS_LATER="PID COMMAND\n4242 ros2 launch th_bringup bringup.launch.py lidar_source:=network",
                   FAKE_PS_LINGER="99", STARTSH_STOP_WAIT="3")
    proc = subprocess.Popen(["bash", START_SH], stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, text=True, env=env,
                            start_new_session=True)
    try:
        _wait_for_launch_call(log)
        os.killpg(proc.pid, signal.SIGINT)
        # trap が INT→見届け（上限 3 秒）→警告→後片付けと進み、終わる
        out = proc.communicate(timeout=30)[0]
        assert proc.returncode == 0, out
    finally:
        if proc.poll() is None:
            os.killpg(proc.pid, signal.SIGKILL)
            out = proc.communicate(timeout=20)[0]
    assert "まだ止まっていない" in out
    assert "4242" in out
    calls = _calls(log)
    assert len(_launch_execs(calls)) == 1, calls  # 打ち直していない
    assert not any("kill -KILL" in c or "kill -9" in c for c in calls), calls


def test_no_dangerous_kill_patterns():
    with open(START_SH, encoding="utf-8") as f:
        body = f.read()
    assert "kill -9" not in body
    assert "pkill" not in body
    assert "pgrep" not in body


# ── 6. --dry-run は何も実行しない ────────────────────────────

def test_dry_run_calls_nothing(fakebin):
    _, make_env, log = fakebin
    env = make_env()
    for args in (["--dry-run"], ["--dry-run", "--build", "stage:=4"]):
        if os.path.exists(str(log)):
            os.remove(str(log))
            open(str(log), "w").close()
        r = subprocess.run(["bash", START_SH] + args, capture_output=True,
                           text=True, env=env, timeout=60)
        assert r.returncode == 0, r.stderr
        assert _calls(log) == [], args


# ── 7. setup.sh --dry-run は udev を触らず本番ビルドを含む ───

def test_setup_dry_run(fakebin):
    _, make_env, log = fakebin
    env = make_env()
    r = subprocess.run(["bash", SETUP_SH, "--dry-run"], capture_output=True,
                       text=True, env=env, timeout=60)
    assert r.returncode == 0, r.stderr
    assert _calls(log) == []
    assert "npm run build" in r.stdout


def test_setup_platformio_guidance():
    # 差し戻し E: pip での導入は案内しない（anyio が pytest を全滅させる）。
    with open(SETUP_SH, encoding="utf-8") as f:
        body = f.read()
    assert "pip install platformio" not in body
    assert "pipx install platformio" in body


def test_setup_does_not_touch_udev():
    with open(SETUP_SH, encoding="utf-8") as f:
        body = f.read()
    # udev ルールの導入コマンドが無いこと（説明のコメントに名前が出る分はよい）
    assert "udevadm" not in body
    assert "/etc/udev" not in body
    assert "sudo cp" not in body
    assert "npm run build" in body
    assert "npm ci" in body
    assert "colcon build" in body
    assert "./start.sh" in body


# ── 8. git 上で実行権限付き ──────────────────────────────────

def test_scripts_executable_in_git():
    r = subprocess.run(["git", "ls-files", "-s", "th_ws/start.sh", "th_ws/setup.sh"],
                       capture_output=True, text=True, cwd=REPO, timeout=30)
    assert r.returncode == 0
    lines = {line.rsplit(None, 1)[-1]: line.split()[0] for line in r.stdout.splitlines()}
    assert lines.get("th_ws/start.sh") == "100755", r.stdout
    assert lines.get("th_ws/setup.sh") == "100755", r.stdout


def test_scripts_have_shebang_and_syntax():
    for path in (START_SH, SETUP_SH):
        with open(path, encoding="utf-8") as f:
            assert f.readline().strip() == "#!/usr/bin/env bash"
        r = subprocess.run(["bash", "-n", path], capture_output=True, text=True,
                           timeout=30)
        assert r.returncode == 0, r.stderr


# ── 9. 1b-6: 起動回数の受け渡しと「運用の終了」の印 ────────────

def test_control_attempt_passed_per_attempt(fakebin, with_dist):
    # SG-B7: 起動ごとに control_attempt:=n（1 始まり）を bringup へ渡す。
    # connectivity_checker が S-00 の「制御系を再起動しています（n 回目）」に使う。
    _, make_env, log = fakebin
    env = make_env(FAKE_LAUNCH_MODE="exit", FAKE_LAUNCH_RC="1",
                   STARTSH_RESTART_MAX="3")
    r = subprocess.run(["bash", START_SH], capture_output=True, text=True,
                       env=env, timeout=120)
    assert r.returncode != 0
    execs = _launch_execs(_calls(log))
    assert len(execs) == 3, execs
    for i, call in enumerate(execs, start=1):
        assert f"control_attempt:={i}" in call, call


def test_control_attempt_user_override_wins(fakebin, with_dist):
    # 使用者が control_attempt を直接渡したらそちらを優先し、付け足さない。
    _, make_env, log = fakebin
    env = make_env(FAKE_LAUNCH_MODE="exit", FAKE_LAUNCH_RC="0",
                   STARTSH_RESTART_MAX="1")
    r = subprocess.run(["bash", START_SH, "control_attempt:=7"], capture_output=True,
                       text=True, env=env, timeout=60)
    assert r.returncode != 0
    execs = _launch_execs(_calls(log))
    assert len(execs) == 1, execs
    assert "control_attempt:=7" in execs[0], execs[0]
    assert "control_attempt:=1" not in execs[0], execs[0]


def test_stop_marker_stops_without_restart(fakebin, with_dist, tmp_path):
    # SG-B6: bringup が印ファイルを置いて死んだら（/shutdown/execute の実体）、
    # 立て直さずに正常終了する。印は消す。
    _, make_env, log = fakebin
    marker = tmp_path / "control_stop"
    env = make_env(FAKE_LAUNCH_MODE="exit", FAKE_LAUNCH_RC="1",
                   STARTSH_RESTART_MAX="3",
                   FAKE_LAUNCH_MARKER=str(marker),
                   STARTSH_STOP_MARKER=str(marker))
    r = subprocess.run(["bash", START_SH], capture_output=True, text=True,
                       env=env, timeout=120)
    assert r.returncode == 0, r.stdout + r.stderr
    execs = _launch_execs(_calls(log))
    assert len(execs) == 1, execs  # 立て直していない
    assert not marker.exists()  # 印は消費した
    out = r.stdout + r.stderr
    assert "運用の終了" in out
    assert "再起動しています" not in out


def test_stale_marker_cleaned_at_startup(fakebin, with_dist, tmp_path):
    # 前回の残骸（起動前に既にある印）は消してから始め、通常どおり起動する。
    _, make_env, log = fakebin
    marker = tmp_path / "control_stop"
    marker.write_text("shutdown\n", encoding="utf-8")
    env = make_env(FAKE_LAUNCH_MODE="exit", FAKE_LAUNCH_RC="1",
                   STARTSH_RESTART_MAX="1",
                   STARTSH_STOP_MARKER=str(marker))
    r = subprocess.run(["bash", START_SH], capture_output=True, text=True,
                       env=env, timeout=120)
    assert r.returncode != 0  # 印は起動前の残骸なので立て直しの対象（上限で止まる）
    assert len(_launch_execs(_calls(log))) == 1
    assert not marker.exists()
    assert "古い停止要求" in (r.stdout + r.stderr)


def test_stop_marker_path_in_dry_run(fakebin):
    # --dry-run の説明に印ファイルと control_attempt が出る（本番経路の文書化）。
    _, make_env, log = fakebin
    env = make_env()
    r = subprocess.run(["bash", START_SH, "--dry-run"], capture_output=True,
                       text=True, env=env, timeout=60)
    assert r.returncode == 0, r.stderr
    assert "control_attempt" in r.stdout
    assert _calls(log) == []


# ── 3b. ポートが他に取られている ────────────────────────────

def _squatter():
    out = subprocess.run(["bash", "-c", "sleep 300 >/dev/null 2>&1 </dev/null & echo $!"],
                         capture_output=True, text=True, check=True)
    return int(out.stdout.strip())


def _alive(pid):
    try:
        os.kill(pid, 0)
        with open("/proc/%d/stat" % pid) as f:
            return f.read().split()[2] != "Z"
    except (ProcessLookupError, FileNotFoundError):
        return False


def test_port_taken_without_confirmation_touches_nothing(fakebin, with_dist):
    _, make_env, log = fakebin
    pid = _squatter()
    try:
        env = make_env(FAKE_SS_PORT="5173", FAKE_SS_PID=pid)
        r = subprocess.run(["bash", START_SH], capture_output=True, text=True,
                           env=env, timeout=60, stdin=subprocess.DEVNULL)
        assert r.returncode != 0
        assert _alive(pid)
        assert not _launch_execs(_calls(log))
        assert "ポート 5173 が他に取られている" in (r.stdout + r.stderr)
    finally:
        if _alive(pid):
            os.kill(pid, signal.SIGKILL)


def test_port_taken_yes_terminates_holder_and_starts(fakebin, with_dist):
    _, make_env, log = fakebin
    pid = _squatter()
    try:
        env = make_env(FAKE_SS_PORT="5173", FAKE_SS_PID=pid, FAKE_LAUNCH_RC="0",
                       STARTSH_RESTART_MAX="1")
        r = subprocess.run(["bash", START_SH, "--yes"], capture_output=True, text=True,
                           env=env, timeout=60, stdin=subprocess.DEVNULL)
        assert not _alive(pid)
        assert "ポート 5173 を空けた" in (r.stdout + r.stderr)
        assert _launch_execs(_calls(log))
    finally:
        if _alive(pid):
            os.kill(pid, signal.SIGKILL)


# ── 10. 有線／無線の判定（F-69。ping の前に決める）──────────────────

FAKE_NMCLI = """#!/usr/bin/env bash
echo "nmcli $*" >> "$FAKE_LOG"
if [ "${FAKE_NMCLI_RC:-0}" != "0" ]; then exit "$FAKE_NMCLI_RC"; fi
case "$*" in
  *"DEVICE,CONNECTION"*" dev"*)
    if [ "${FAKE_WIRED:-0}" = "1" ]; then echo "enx00e04c123456:th-wired-robot";
    else echo "wlo1:SomeInternet"; fi ;;
  *"con show --active"*)
    if [ -n "${FAKE_ACTIVE_CONS:-}" ]; then printf '%s\\n' "$FAKE_ACTIVE_CONS" | tr ':' '\\n'; fi ;;
esac
exit 0
"""


def _install_fake_nmcli(bin_dir):
    _write(str(bin_dir / "nmcli"), FAKE_NMCLI)


def test_wired_downs_robot_wlan_only(fakebin, with_dist, tmp_path):
    bin_dir, make_env, log = fakebin
    _install_fake_nmcli(bin_dir)
    state = tmp_path / "wired-down.txt"
    env = make_env(FAKE_WIRED="1", STARTSH_WIRED_CARRIER="1",
                   STARTSH_WIRED_STATE=state,
                   FAKE_ACTIVE_CONS="th-wired-robot:th-rpi-5g-aic:SomeInternet",
                   FAKE_LAUNCH_RC="0", STARTSH_RESTART_MAX="1")
    r = subprocess.run(["bash", START_SH], capture_output=True, text=True,
                       env=env, timeout=60, stdin=subprocess.DEVNULL)
    calls = _calls(log)
    assert any(c == "nmcli con down th-rpi-5g-aic" for c in calls), calls
    assert not any("con down SomeInternet" in c for c in calls), calls
    assert not any("con down th-rpi-5g-wlo1" in c for c in calls), calls
    assert "有線で起動します" in (r.stdout + r.stderr)
    assert state.read_text(encoding="utf-8").split() == ["th-rpi-5g-aic"]
    assert _launch_execs(calls)


def test_wired_preserves_previous_down_record(fakebin, with_dist, tmp_path):
    # (1) 前回の記録がある状態で、今回下ろすものが無い有線起動でも記録が残る。
    # 続けて無線で起動すると上げ直されて記録が空になる。
    bin_dir, make_env, log = fakebin
    _install_fake_nmcli(bin_dir)
    state = tmp_path / "wired-down.txt"
    state.write_text("th-rpi-5g-aic\n", encoding="utf-8")
    env = make_env(FAKE_WIRED="1", STARTSH_WIRED_CARRIER="1",
                   STARTSH_WIRED_STATE=state,
                   FAKE_ACTIVE_CONS="th-wired-robot:SomeInternet",
                   FAKE_LAUNCH_RC="0", STARTSH_RESTART_MAX="1")
    r = subprocess.run(["bash", START_SH], capture_output=True, text=True,
                       env=env, timeout=60, stdin=subprocess.DEVNULL)
    assert r.returncode != 0  # 上限1回で止まる（起動自体はした）
    assert "有線で起動します" in (r.stdout + r.stderr)
    assert not any("con down th-rpi-5g-aic" in c for c in _calls(log)), _calls(log)
    assert state.read_text(encoding="utf-8").split() == ["th-rpi-5g-aic"]
    assert _launch_execs(_calls(log))
    # 続けて無線で起動する
    log.write_text("", encoding="utf-8")
    env2 = make_env(FAKE_WIRED="0", STARTSH_WIRED_CARRIER="0",
                    STARTSH_WIRED_STATE=state,
                    FAKE_LAUNCH_RC="0", STARTSH_RESTART_MAX="1")
    r2 = subprocess.run(["bash", START_SH], capture_output=True, text=True,
                        env=env2, timeout=60, stdin=subprocess.DEVNULL)
    calls2 = _calls(log)
    assert any(c == "nmcli con up th-rpi-5g-aic" for c in calls2), calls2
    assert state.read_text(encoding="utf-8") == ""
    assert _launch_execs(calls2)


def test_wired_warns_if_robot_wlan_still_active(fakebin, with_dist, tmp_path):
    # (3) 有線の分岐の最後に、ロボット用無線がまだ上がっていたら警告する（止めない）。
    # 偽 nmcli は con down 後も active 一覧を変えないので、まだ上がっている状態を再現する。
    bin_dir, make_env, log = fakebin
    _install_fake_nmcli(bin_dir)
    state = tmp_path / "wired-down.txt"
    env = make_env(FAKE_WIRED="1", STARTSH_WIRED_CARRIER="1",
                   STARTSH_WIRED_STATE=state,
                   FAKE_ACTIVE_CONS="th-wired-robot:th-rpi-5g-aic",
                   FAKE_LAUNCH_RC="0", STARTSH_RESTART_MAX="1")
    r = subprocess.run(["bash", START_SH], capture_output=True, text=True,
                       env=env, timeout=60, stdin=subprocess.DEVNULL)
    out = r.stdout + r.stderr
    assert "th-rpi-5g-aic を下ろせなかった。同じ 192.168.5.50 を無線と有線の2枚が持つかもしれない。" in out
    assert "有線で起動します" in out  # 警告だけで止めない
    assert _launch_execs(_calls(log))


def test_wireless_restores_only_previously_down(fakebin, with_dist, tmp_path):
    bin_dir, make_env, log = fakebin
    _install_fake_nmcli(bin_dir)
    state = tmp_path / "wired-down.txt"
    state.write_text("th-rpi-5g-aic\nSomeInternet\n", encoding="utf-8")
    env = make_env(FAKE_WIRED="0", STARTSH_WIRED_CARRIER="0",
                   STARTSH_WIRED_STATE=state,
                   FAKE_LAUNCH_RC="0", STARTSH_RESTART_MAX="1")
    r = subprocess.run(["bash", START_SH], capture_output=True, text=True,
                       env=env, timeout=60, stdin=subprocess.DEVNULL)
    calls = _calls(log)
    assert any(c == "nmcli con up th-rpi-5g-aic" for c in calls), calls
    assert not any("con up SomeInternet" in c for c in calls), calls
    assert not any("con up th-rpi-5g-wlo1" in c for c in calls), calls
    assert "無線で起動します" in (r.stdout + r.stderr)
    assert state.read_text(encoding="utf-8") == ""
    assert _launch_execs(calls)


def test_nmcli_failure_warns_and_continues(fakebin, with_dist, tmp_path):
    bin_dir, make_env, log = fakebin
    _install_fake_nmcli(bin_dir)
    state = tmp_path / "wired-down.txt"
    state.write_text("th-rpi-5g-aic\n", encoding="utf-8")
    env = make_env(FAKE_NMCLI_RC="1", STARTSH_WIRED_CARRIER="1",
                   STARTSH_WIRED_STATE=state,
                   FAKE_LAUNCH_RC="0", STARTSH_RESTART_MAX="1")
    r = subprocess.run(["bash", START_SH], capture_output=True, text=True,
                       env=env, timeout=60, stdin=subprocess.DEVNULL)
    out = r.stdout + r.stderr
    assert "警告" in out
    assert _launch_execs(_calls(log)), _calls(log)


# ── 11. ラズパイの有線 br0 導入/戻し（F-69 差し戻し。NM 1.36 の項目名）──────
# NM 1.36.6 には bridge.slave-type / bridge.controller が無い
# （connection.slave-type / connection.master が正。connection.controller は 1.46 から）。
# 既存の th-wired は中身を変えず自動接続だけ切り替え、スレーブは別接続 th-wired-br0 で作る。

FAKE_NMCLI_RPI = """#!/usr/bin/env bash
echo "nmcli $*" >> "$FAKE_LOG"
case "$*" in
  *"-g ipv4.addresses"*) printf '%s\\n' "${FAKE_BR0_ADDRS:-192.168.5.1/24}"; exit 0 ;;
esac
case "${2:-}" in
  show)
    printf '%s' "${FAKE_EXISTING:-}" | tr ':' '\\n' | grep -qx "${3:-}" ;;
  *) exit 0 ;;
esac
"""

FAKE_IP = """#!/usr/bin/env bash
echo "ip $*" >> "$FAKE_LOG"
case "$*" in
  *"addr show"*)
    echo "    inet 192.168.5.1/24 brd 192.168.5.255 scope global br0"
    echo "    inet 10.42.0.2/24 brd 10.42.0.255 scope global br0" ;;
esac
exit "${FAKE_IP_RC:-0}"
"""

FAKE_INSTALL = """#!/usr/bin/env bash
echo "install $*" >> "$FAKE_LOG"
exit 0
"""

FAKE_RM = """#!/usr/bin/env bash
echo "rm $*" >> "$FAKE_LOG"
exit 0
"""


def _install_rpi_nmcli_fakes(bin_dir):
    _write(str(bin_dir / "nmcli"), FAKE_NMCLI_RPI)
    _write(str(bin_dir / "ip"), FAKE_IP)
    _write(str(bin_dir / "install"), FAKE_INSTALL)
    _write(str(bin_dir / "rm"), FAKE_RM)
    _write(str(bin_dir / "sleep"), "#!/usr/bin/env bash\nexit 0\n")


def _assert_no_new_nm_bridge_props(calls):
    for c in calls:
        assert " bridge.slave-type" not in c, c
        assert " bridge.controller" not in c, c
        assert " connection.controller" not in c, c


def test_rpi_wired_setup_creates_slave_with_nm136_props(fakebin):
    bin_dir, make_env, log = fakebin
    _install_rpi_nmcli_fakes(bin_dir)
    env = make_env(FAKE_EXISTING="th-br0:th-wired")
    r = subprocess.run(["bash", RPI_WIRED_SH], capture_output=True, text=True,
                       env=env, timeout=60, stdin=subprocess.DEVNULL)
    assert r.returncode == 0, r.stdout + r.stderr
    calls = _calls(log)
    _assert_no_new_nm_bridge_props(calls)
    assert any(c == "nmcli con add type ethernet ifname eth0 con-name th-wired-br0 "
                    "connection.slave-type bridge connection.master br0 "
                    "connection.autoconnect yes" for c in calls), calls
    assert any(c == "nmcli con modify th-wired connection.autoconnect no" for c in calls), calls
    # 退路 10.42.0.2 は NM の設定（th-br0 の ipv4.addresses）には載せない。
    # shared のブリッジには載らなかったため、dispatcher を置いて ip addr replace で足す。
    assert not any("con modify th-br0" in c and "10.42.0.2" in c for c in calls), calls
    assert any(c.startswith("install -m 0755 -o root -g root ")
               and "rpi_nm_dispatcher_br0_fallback" in c
               and "/etc/NetworkManager/dispatcher.d/90-th-br0-fallback" in c
               for c in calls), calls
    assert any(c == "ip addr replace 10.42.0.2/24 dev br0" for c in calls), calls
    # th-br0 に 10.42.0.2 が無ければ modify も reapply も呼ばない（既存の th-br0 は上げ直さない）
    assert not any(c.startswith("nmcli con modify th-br0") for c in calls), calls
    assert not any(c == "nmcli device reapply br0" for c in calls), calls
    assert not any(c == "nmcli con up th-br0" for c in calls), calls
    down = [i for i, c in enumerate(calls) if c == "nmcli con down th-wired"]
    up = [i for i, c in enumerate(calls) if c == "nmcli con up th-wired-br0"]
    assert down and up and down[0] < up[0], calls


def test_rpi_wired_setup_idempotent_when_slave_exists(fakebin):
    bin_dir, make_env, log = fakebin
    _install_rpi_nmcli_fakes(bin_dir)
    env = make_env(FAKE_EXISTING="th-br0:th-wired:th-wired-br0")
    r = subprocess.run(["bash", RPI_WIRED_SH], capture_output=True, text=True,
                       env=env, timeout=60, stdin=subprocess.DEVNULL)
    assert r.returncode == 0, r.stdout + r.stderr
    calls = _calls(log)
    assert not any("con add" in c and "th-wired-br0" in c for c in calls), calls
    assert any(c == "nmcli con up th-wired-br0" for c in calls), calls


def test_rpi_wired_revert_restores_th_wired(fakebin):
    bin_dir, make_env, log = fakebin
    _install_rpi_nmcli_fakes(bin_dir)
    env = make_env(FAKE_EXISTING="th-br0:th-wired:th-wired-br0")
    r = subprocess.run(["bash", RPI_WIRED_REVERT_SH], capture_output=True, text=True,
                       env=env, timeout=60, stdin=subprocess.DEVNULL)
    assert r.returncode == 0, r.stdout + r.stderr
    calls = _calls(log)
    _assert_no_new_nm_bridge_props(calls)
    assert any(c == "nmcli con delete th-wired-br0" for c in calls), calls
    # dispatcher を消し、br0 に足していた 10.42.0.2 を ip addr del で消す
    assert any(c == "rm -f /etc/NetworkManager/dispatcher.d/90-th-br0-fallback" for c in calls), calls
    assert any(c == "ip addr del 10.42.0.2/24 dev br0" for c in calls), calls
    # th-br0 に 10.42.0.2 が無ければ modify も reapply も呼ばない（既存の th-br0 は上げ直さない）
    assert not any(c.startswith("nmcli con modify th-br0") for c in calls), calls
    assert not any(c == "nmcli device reapply br0" for c in calls), calls
    assert not any(c == "nmcli con up th-br0" for c in calls), calls
    assert any(c == "nmcli con modify th-wired connection.autoconnect yes" for c in calls), calls
    assert any(c == "nmcli con up th-wired" for c in calls), calls
    # th-wired の中身（アドレス等）は触らない
    assert not any("con modify th-wired" in c and "ipv4" in c for c in calls), calls


def test_rpi_wired_setup_created_br0_is_brought_up(fakebin):
    # th-br0 をこのスクリプトが新しく作ったときだけ con up してよい
    # （既存で稼働中の th-br0 は device reapply。上の試験で縛る）。
    bin_dir, make_env, log = fakebin
    _install_rpi_nmcli_fakes(bin_dir)
    env = make_env(FAKE_EXISTING="th-wired")
    r = subprocess.run(["bash", RPI_WIRED_SH], capture_output=True, text=True,
                       env=env, timeout=60, stdin=subprocess.DEVNULL)
    assert r.returncode == 0, r.stdout + r.stderr
    calls = _calls(log)
    assert any(c == "nmcli con up th-br0" for c in calls), calls
    assert not any(c == "nmcli device reapply br0" for c in calls), calls
    assert any(c == "ip addr replace 10.42.0.2/24 dev br0" for c in calls), calls


def test_rpi_wired_setup_removes_old_br0_fallback_addr(fakebin):
    # 前の版が th-br0 に 10.42.0.2 を書き込んでいた場合だけ戻して reapply する。
    bin_dir, make_env, log = fakebin
    _install_rpi_nmcli_fakes(bin_dir)
    env = make_env(FAKE_EXISTING="th-br0:th-wired",
                   FAKE_BR0_ADDRS="192.168.5.1/24,10.42.0.2/24")
    r = subprocess.run(["bash", RPI_WIRED_SH], capture_output=True, text=True,
                       env=env, timeout=60, stdin=subprocess.DEVNULL)
    assert r.returncode == 0, r.stdout + r.stderr
    calls = _calls(log)
    assert any(c == "nmcli con modify th-br0 ipv4.addresses 192.168.5.1/24" for c in calls), calls
    assert any(c == "nmcli device reapply br0" for c in calls), calls
    assert not any(c == "nmcli con up th-br0" for c in calls), calls
    assert any(c == "ip addr replace 10.42.0.2/24 dev br0" for c in calls), calls


def test_rpi_wired_revert_removes_old_br0_fallback_addr(fakebin):
    bin_dir, make_env, log = fakebin
    _install_rpi_nmcli_fakes(bin_dir)
    env = make_env(FAKE_EXISTING="th-br0:th-wired:th-wired-br0",
                   FAKE_BR0_ADDRS="192.168.5.1/24,10.42.0.2/24")
    r = subprocess.run(["bash", RPI_WIRED_REVERT_SH], capture_output=True, text=True,
                       env=env, timeout=60, stdin=subprocess.DEVNULL)
    assert r.returncode == 0, r.stdout + r.stderr
    calls = _calls(log)
    assert any(c == "nmcli con modify th-br0 ipv4.addresses 192.168.5.1/24" for c in calls), calls
    assert any(c == "nmcli device reapply br0" for c in calls), calls
    assert any(c == "ip addr del 10.42.0.2/24 dev br0" for c in calls), calls
    assert any(c == "rm -f /etc/NetworkManager/dispatcher.d/90-th-br0-fallback" for c in calls), calls
    assert not any(c == "nmcli con up th-br0" for c in calls), calls


def test_rpi_nm_dispatcher_br0_fallback(fakebin):
    # dispatcher 本体: br0 の up 等でだけ ip addr replace を呼び、失敗しても exit 0。
    bin_dir, make_env, log = fakebin
    _install_rpi_nmcli_fakes(bin_dir)
    replace = "ip addr replace 10.42.0.2/24 dev br0"
    for action in ("up", "reapply", "dhcp4-change", "connectivity-change"):
        log.write_text("", encoding="utf-8")
        r = subprocess.run(["bash", RPI_DISPATCHER, "br0", action],
                           capture_output=True, text=True, env=make_env(),
                           timeout=60, stdin=subprocess.DEVNULL)
        assert r.returncode == 0, (action, r.stdout + r.stderr)
        assert replace in _calls(log), (action, _calls(log))
    for iface, action in (("eth0", "up"), ("br0", "down"), ("br0", "pre-up")):
        log.write_text("", encoding="utf-8")
        r = subprocess.run(["bash", RPI_DISPATCHER, iface, action],
                           capture_output=True, text=True, env=make_env(),
                           timeout=60, stdin=subprocess.DEVNULL)
        assert r.returncode == 0, (iface, action, r.stdout + r.stderr)
        assert replace not in _calls(log), (iface, action, _calls(log))
    # ip が失敗しても 0 で終わる（NM を止めない）
    log.write_text("", encoding="utf-8")
    r = subprocess.run(["bash", RPI_DISPATCHER, "br0", "up"],
                       capture_output=True, text=True,
                       env=make_env(FAKE_IP_RC="1"),
                       timeout=60, stdin=subprocess.DEVNULL)
    assert r.returncode == 0, r.stdout + r.stderr
    assert replace in _calls(log), _calls(log)
